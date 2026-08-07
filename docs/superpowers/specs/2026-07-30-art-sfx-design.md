# Spacebone: Generated Art, Sound Effects, and Re-roll — Design

**Status:** approved-in-principle by Tobias 2026-07-30 ("just start planning and
building these components"); built on branch `art-sfx`; NOT deployed. He will
review this spec async and can redirect any decision marked (D).

## Goal

When the GM generates an item, Spacebone should also be able to:
1. **Generate art** for it (OpenRouter image models), import it into Foundry's
   data storage, and use it as the item's image — reusable afterward.
2. **Generate a sound effect** (ElevenLabs) with multiple candidates the GM
   auditions and picks from, stored alongside the art.
3. **Re-roll** any part (item stats, art, sound) before anything is created,
   with an optional adjustment note.
4. Be **steered by style fields** so art matches the world's look (setting
   description, art style, things to avoid) plus a per-run notes field.

## Constraints (from Tobias)

- OpenRouter key: he'll paste it later; $25/week cap on his side. Key entry via
  module settings (world scope), never committed.
- ElevenLabs for SFX; quality expectations modest; the pick-from-N flow is the
  web-UI behavior he wants replicated (API returns one clip per call, so N
  parallel calls make N candidates; default 2, max 4 (D) — each call costs
  credits).
- No server restarts / no deploys until he says go.

## Architecture

Three new self-contained units + one UI change + settings. LLM item generation
pipeline is untouched; art/sfx bolt on after it.

```
scripts/api/art-generator.js      ArtGenerator  — prompt build + OpenRouter call
                                                  + FilePicker upload; no UI
scripts/api/sfx-generator.js      SfxGenerator  — ElevenLabs sound-generation
                                                  xN variants + upload; no UI
scripts/ui/review-dialog.js       ReviewDialog  — post-generation review panel:
                                                  stats summary, art thumbnail,
                                                  sfx audition, re-roll buttons
spacebone.js                      generateItemPreview()/finalizeItem() split
                                                  (createItem stays for compat)
```

### Data flow

```
GM fills creator dialog (existing fields + NEW "art notes" field)
  → Spacebone.generateItemPreview(prompt)         [LLM + factory, NO Item.create]
  → if art enabled:  ArtGenerator.generate(itemData, artNotes)   → temp b64
  → if sfx enabled:  SfxGenerator.generate(itemData, N variants) → temp b64[]
  → ReviewDialog shows all three, with:
       [Create Item]  [Re-roll Stats]  [Re-roll Art]  [Re-roll Sound]
       one "adjustment notes" box appended to whichever re-roll is clicked
       sfx radio buttons + <audio> players to pick the winner
  → Create: upload art + chosen sfx via FilePicker to
       Data/spacebone-generated/<world-id>/{art,sfx}/<slug>-<n>.{webp,mp3}
     then finalizeItem(): Item.create with img = uploaded path and flags:
       flags["folken-games-spacebone"].art  = {path, prompt, model}
       flags["folken-games-spacebone"].sfx  = {path, prompt}
```

### Art: OpenRouter (D: model default)

- Endpoint: `POST https://openrouter.ai/api/v1/chat/completions` with
  `modalities: ["image", "text"]`; image comes back base64 in
  `choices[0].message.images[0].image_url.url` (data URL).
- Default model `google/gemini-2.5-flash-image` (fast, cheap, good at objects);
  model id is a settings field so we can swap without code.
- Prompt = fixed frame ("single item illustration, centered, plain dark
  background, no text…") + item name/type/description + world style settings +
  per-run art notes. Negative/avoid list appended as "Avoid: …".
- Output normalized to webp? No — store what we get (png) as-is (D: simplest;
  poker-asset-policy's webp rule is for the poker app, not Foundry).

### SFX: ElevenLabs

- Endpoint: `POST https://api.elevenlabs.io/v1/sound-generation`
  (`xi-api-key` header) → one mp3 per call; `duration_seconds` 1–22, we default
  auto; `prompt` from item type + mechanical effects ("metallic sword ring with
  a fiery whoosh").
- N parallel calls (setting `sfxVariants`, default 2, max 4) → N candidates in
  the review dialog with audio players; GM picks one (or none).
- Optional (D, default on when maestro active): also write the chosen sound to
  Maestro's Item Track flag so it auto-plays when the item is rolled — uses our
  own maestro fork, zero extra code beyond setting the flag.

### Storage / reuse

- Files land in `Data/spacebone-generated/<world-id>/art|sfx/`; folder created
  via FilePicker.createDirectory on first use. Files persist independently of
  items, so art can be re-picked with Foundry's normal file picker later.
- Every generation (even discarded re-rolls' final pick) records
  `{path, prompt, item, ts}` into world setting `generatedAssets` (JSON log,
  capped at 500 entries) — the future "asset library browser" reads this; the
  browser itself is OUT of scope now (YAGNI).

### Settings added (all world-scoped)

| key | type | default | notes |
|---|---|---|---|
| artEnabled | bool | false | master switch; off until key entered |
| artApiKey | string | "" | OpenRouter key (secret-style field) |
| artModel | string | google/gemini-2.5-flash-image | editable |
| artStylePrompt | string | "" | e.g. "oil-painting fantasy, muted palette" |
| settingDescription | string | "" | e.g. "golden-age-of-sail Pathfinder" |
| artAvoid | string | "" | appended as Avoid: |
| sfxEnabled | bool | false | |
| sfxApiKey | string | "" | ElevenLabs key |
| sfxVariants | number | 2 | 1–4 |
| sfxMaestroTrack | bool | true | set Maestro Item Track flag if maestro active |

### Error handling

- Art/sfx failures NEVER block item creation — review dialog shows the error in
  that slot with its own Retry; Create proceeds with default icon / no sound.
- Rate-limit and key errors surfaced with the same friendly mapping the LLM path
  uses. All API calls have a 60 s timeout via AbortController.

### Testing plan

- Shell-test both endpoints with real keys before any Foundry wiring is trusted
  (OpenRouter pending key from Tobias; ElevenLabs pending fresh key — the poker
  key may be stale per surgery-hub notes).
- On f4 (sandbox) once Tobias green-lights deploy: full generate→review→create
  under v14, then f1 under v13.

## Out of scope (explicitly)

Asset library browser UI; art for actors/ships/tables (same generators will
plug in later — functions take generic {name, type, description}); PF2e sfx
mapping beyond item type; batch generation.
