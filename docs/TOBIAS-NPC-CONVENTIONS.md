# Tobias's NPC/PC Construction Conventions

Source: live survey of f1 Shackles actors via MCP bridge, 2026-08-08, guided by
Tobias ("check out the boali cursed, charau-ka, and cursed sailors"). Sampled:
Bronze Fleet Marine, Sahuagin Shaman, Kael Broadwake (PC-style), Captain Elliot
Thrune (boss), Cursed Captain, Boali Stormcaller. These rules are the design
contract for the actor factory rebuild (plan item A3): generated actors must
look like they were hand-built by Tobias.

## The rules

1. **NPCs are built like PCs.** Race item + REAL class items with levels +
   class features as feat items ("Bravery", "Panache", "Bonus Feats (FGT)") +
   the PF1 "Added Ability Scores" tracker feat (HD ability increases as
   `untypedPerm` changes on that item — never edits to base scores).

2. **Gang template class.** Every gang/faction has a custom class item that
   carries its shared nature at level 1 — "Boali Cursed Undead" 1, "Sahuagin
   (Aquatic)" 1 — with its trait feats alongside (Darkvision, Undead Traits).
   Every member of the gang carries this class + trait set.

3. **Rank tiers on one skeleton.** A gang is several actors on ascending
   class levels with consistent naming: Able/Ordinary/Officer/Captain
   (naval, incl. real enlisted grades "E4/e5"), Warrior/Stepper/Mancer/Drood
   (Charau-Ka). Higher ranks add levels, feats, gear quality — same bones.

4. **Multiclass texture.** Even grunts multiclass ("Seaman 1 / Swashbuckler 7",
   "Sailor 1 / Wizard 12") — a career class ("Seaman"/"Sailor", custom) plus
   the combat identity. Bosses go deep in the identity class.

5. **Faction-branded gear.** Weapons/armor get faction names: "Bronze Fleet
   Cutlass", "Chelish Navy Pattern Heavy Crossbow", "Chelish Captain's Saber",
   "Trusty Cutlass", "Raincloak of Woven Palm", "Ancestor-Cord". Mechanically
   standard-or-magic items with reflavored names/descriptions. Ammo tracked as
   loot ("Firearm Bullet" x19). Everything wearable is `equipped: true`.

6. **Casters are fully loaded.** Complete spell items at every level they cast,
   AND their self-buff spells duplicated as toggleable BUFF items (Shield, Ice
   Armor, Cat's Grace, Expeditious Retreat, Fly, Haste, Mirror Image on the
   Stormcaller). Homebrew spells appear alongside real ones ("Soulburn Ray",
   "Soul Drain Haste (Slow)"). Role buffs exist too ("Captain" on Thrune).
   [Matches the poker "enemy parity" philosophy — enemies can do everything.]

7. **Natural/special attacks are attack items**, flavor-named: "Claws",
   "Punch Manly".

8. **Custom world skills** exist (keys seen: ckg, kmt, ahp; "Seamanship" via
   Skill Focus). The factory must PRESERVE these when cloning and never strip
   unknown skill keys.

9. **Per-gang custom art.** Every actor has an image; gangs get their own art
   line. (Spacebone's ArtGenerator will supply portrait + token for new
   actors/gangs using the world style settings.)

10. **Spacebone items are already canon** — Cursed Captain wears the generated
    "Buccaneer's Best Friend". Generated gear belongs in generated NPCs.

11. **Items carry custom SOUNDS** (verified on Bronze Fleet Cutlass): PF1's
    action-level `system.actions[].soundEffect` points into the world's
    `audio/effects/` library (e.g. "audio/effects/sword_draw2_ring.mp3").
    Dual purpose per Tobias: sighted immersion AND blind players (Josh)
    hearing that an attack is happening. CLONED gear keeps its sound for
    free — never strip actions. NEW generated gear should get a sound
    (reuse from audio/effects/ by keyword, or ElevenLabs-generate one).

12. **Item descriptions are rich**: lore paragraphs + inline `<img>` of the
    item's art inside the description + numbered special-property lists +
    matching contextNotes/conditionals for the mechanics ("Recycled Edge:
    +2 grapple" as both prose and a cmb contextNote). Unidentified names set
    ("cutlass"), masterwork flagged, faction tag in `system.tag`.

## Target UX (Tobias, 2026-08-08, verbatim intent)

"A gang of ruffians from Port Peril in the 7-10th level range who roam the
street robbing visiting pirates … not good sailors, just street thugs who
jump you in dark alleys" → 2-3 NPCs appear with variation in weapon type /
class / fighting mode, decent per-gang art, gear REUSED from the local area
or new masterwork/magic gear appropriate to region + level, sounds on
weapons/spells. Template actors are an implementation detail, not the UX.

## What this means for the factory (A3 design)

- **Clone source hierarchy:** (1) an actor in THIS world (same gang → nearest
  rank; or user-picked template), (2) another of Tobias's actors with the
  right shape (caster vs martial), (3) compendium bestiary only as last resort.
  His world IS the template library.
- **Gang generation flow:** "make me a Kiptup Sniper" → find gang-mates by
  name prefix ("Kiptup ...") → clone nearest rank → LLM mutates: rename, level
  nudge (their level-set gotcha: nudge to N-1 then N), gear reflavor, feat/spell
  swaps from packs, keep gang template class + trait feats intact.
- **New gang flow:** clone the structurally-nearest existing gang line, create
  the gang template class by cloning+renaming an existing one ("Boali Cursed
  Undead" → "Reef Ghoul Risen"), generate art for the line.
- **PC flow:** same skeleton (his PCs and NPCs share construction); type
  `character` + ownership prompt.
- Buff mirroring: when the LLM gives a caster self-buff spells, auto-create
  matching buff items (clone the spell's buff from pf1 packs when one exists).
- NEVER strip: custom skills, unknown flags on HIS template actors' system
  data, custom class items. Mutate additively.
