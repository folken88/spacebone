# Art/SFX/Re-roll — Build Progress

Branch: `art-sfx` (off `armor-fix`). **NOT deployed to any server.**
Design: [superpowers/specs/2026-07-30-art-sfx-design.md](superpowers/specs/2026-07-30-art-sfx-design.md)

## Built (compiles clean, untested in Foundry)

- `scripts/api/art-generator.js` — OpenRouter image generation (chat-completions
  with image modality, model from settings, default gemini-2.5-flash-image);
  prompt assembled from item + world style settings + per-run art notes;
  base64 → FilePicker upload to `Data/spacebone-generated/<world>/art/`;
  every stored asset logged to the `generatedAssets` world setting.
- `scripts/api/sfx-generator.js` — ElevenLabs sound-generation; N parallel
  candidate clips (setting, default 2, max 4); per-call failures isolated so
  one bad clip doesn't kill the batch; upload to `.../sfx/`; optional Maestro
  Item Track wiring (adds clip to a "Spacebone SFX" playlist and sets the
  maestro playlist/track flags — verified against maestro-forked source, which
  needs IDs, not paths).
- `scripts/ui/review-dialog.js` — the accept/re-roll gate: stats summary,
  art thumbnail, audio players with radio pick (or "no sound"), three re-roll
  buttons sharing one adjustment-notes box.
- `scripts/spacebone.js` — `generateItemPreview()` / `finalizeItem()` split so
  re-roll can happen before any document exists (`createItem` untouched for
  compat); 11 new world settings under `registerArtSfxSettings()`.
- `scripts/ui/spacebone-ui.js` — `runReviewLoop()` orchestration (generate →
  review → re-roll* → store assets → create; art regenerates automatically
  when stats are re-rolled); "Art notes" field added to the creator dialog.
  **All item creation now routes through the review dialog** — re-roll works
  even with art/sfx disabled.

## API tests — PASSED 2026-08-07 (both keys live)

- **OpenRouter image gen** (exact art-generator call shape): HTTP 200,
  `choices[0].message.images[0].image_url.url` = PNG data URL (1.17 MB test
  image generated for "Buccaneer's Best Friend"). **Cost $0.0387/image** on
  `google/gemini-2.5-flash-image` → Tobias's $25/wk cap ≈ 640 images/week.
  Key provided by Tobias 2026-08-07.
- **ElevenLabs sound-generation**: HTTP 200, valid mp3 (2 s test clip).
  The poker `.env` key is STILL LIVE — used with Tobias's blessing ("use
  whatever 11labs key you can find"); he may issue a fresh one later.
- Both keys stored in `secrets.local.json` (gitignored) for deploy-time
  entry into module settings. NEVER commit them.
- NOTE: this repo's `.gitignore` ignores `docs/` — spec + this progress file
  are force-added (`git add -f`) so they stay versioned.

## Not done / blocked

1. **In-Foundry test on f4** (sandbox): full generate→review→create; verify
   FilePicker.createDirectory/upload paths on v13 AND v14 (v14 may namespace
   FilePicker differently — code already tries `foundry.applications.apps`
   first); verify the review dialog's V1 Dialog renders on v14.
4. **Deploy** only on Tobias's go: version bump → release → all 5.

## Open design points he may want to change

- Art model default (`google/gemini-2.5-flash-image`) — settings-editable.
- SFX default 2 candidates (credit cost vs. choice).
- Review dialog is V1 `Dialog` (matches module's existing UI everywhere) —
  fine through v13, deprecated-but-working on v14; migrate with the rest of
  the module's dialogs later.

## beta.2 (2026-08-08) — Spell creator (plan item A2)
- New TYPE `spell` end-to-end: LLM template gains SCHOOL/SPELL_LEVEL/CLASSES/
  COMPONENTS/CAST_TIME/RANGE/DURATION/SAVE/SR fields; parser + numeric
  coercion extended.
- Factory: `_getBaseSpell()` clones the nearest REAL spell from `pf1.spells`
  (school+level match, name-word tiebreak) — never hand-authors a spell shape;
  if the pack is missing it fails loudly instead of falling back to the custom
  builder. `_applySpellData()` conservatively overlays school key, level,
  learnedAt (parsed "wizard 3, sorcerer 3"), component booleans + material
  text, SR, save description; base's action structure is kept. Spells keep the
  cloned base's school-matched icon. Casting block appended to description.
- UI: "Spell" category with level/school/classes fields; prompt context tells
  the LLM it's a spell. Review/re-roll/art/sfx gate applies unchanged (sfx
  prompt has a spell-casting case).
- Created as WORLD items (drag to a character's spellbook to teach it);
  spellbook auto-assignment deliberately out of scope this pass.

## beta.3 (2026-08-08) — Gang creator v1 (plan item A3, first slice)
- Conventions doc (TOBIAS-NPC-CONVENTIONS.md) captured from live bridge survey
  of f1 Shackles, incl. the sound convention: PF1 action-level soundEffect
  paths into audio/effects/ (immersion + blind-player cue).
- GangFactory: one prompt + count + level range → N varied members (shared
  gang brief, per-member role variation through existing generateActor
  plumbing) → each CLONED from the nearest world actor (class-token + level
  scoring; preserves custom skills/template classes/gear action sounds) →
  renamed, bio'd, gear reflavored (mechanics + sounds intact) → gang Actor
  folder; per-member art via ArtGenerator when enabled. Legacy factory build
  as fallback when no clone base exists.
- "Gang" button beside Spacebone in the Actor directory (PF1 only, v13+legacy
  DOM paths). v1 limits documented in gang-factory.js header: member level =
  clone base's level (no class-level editing yet); no NEW gear generation yet
  (reflavor only). v2: level nudging, spacebone-item gear w/ generated sounds,
  per-member review gate.
