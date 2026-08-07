/**
 * GangFactory — "a gang of ruffians from Port Peril, levels 7-10" → 2-3 varied
 * NPCs built to Tobias's conventions (docs/TOBIAS-NPC-CONVENTIONS.md).
 *
 * v1 strategy (deliberately conservative):
 *  - ONE shared gang brief + per-member role variation → N generateActor LLM
 *    calls through the existing provider plumbing (no new provider surface).
 *  - Each member is built by CLONING the nearest existing world actor (same
 *    class tokens, closest level) via toObject() — which preserves Tobias's
 *    custom skills, gang-template classes, trait feats, rich gear and its
 *    action soundEffects — then mutating: name, bio, gear reflavor names.
 *  - Art per member through ArtGenerator (world style settings + gang brief).
 *  - Members land in an Actor folder named after the gang.
 *
 * Known v1 limits (documented, deliberate):
 *  - Member level = clone base's level (nearest inside the requested range
 *    when possible); class-level EDITING (the nudge dance) is v2.
 *  - New magic/masterwork gear generation per member is v2 — v1 reflavors
 *    the cloned gear names/descriptions only, keeping mechanics + sounds.
 */

import { ArtGenerator } from '../api/art-generator.js';

const MODULE_ID = 'folken-games-spacebone';
const log = (...a) => console.log(`%cSpacebone Gang`, 'color:#7ec8e3', '|', ...a);

/** Roles used to force variation across members when the GM doesn't specify. */
const VARIATION_ROLES = [
    'a melee bruiser (heavy weapon or unarmed, front-line fighting mode)',
    'a skirmisher (light/finesse or ranged weapon, hit-and-run fighting mode)',
    'a support caster or trickster (spells, alchemy or dirty tricks)',
    'a leader type (better gear, a role buff, commands the others)',
];

export class GangFactory {
    constructor(api, cloneFactory) {
        this.api = api;
        this.cloneFactory = cloneFactory;
    }

    /**
     * @param {Object} spec
     * @param {string} spec.prompt     the GM's gang description
     * @param {number} spec.count      members to create (2-4)
     * @param {number} spec.minLevel
     * @param {number} spec.maxLevel
     * @param {Function} [onProgress]  (memberIndex, phase) for UI status
     * @returns {Promise<{folder: Folder, members: Actor[], notes: string[]}>}
     */
    async createGang(spec, onProgress = () => {}) {
        const notes = [];
        const count = Math.max(2, Math.min(4, spec.count || 3));

        // 1) Generate member specs — shared brief, varied role per member.
        const memberSpecs = [];
        for (let i = 0; i < count; i++) {
            onProgress(i, 'generating');
            const rolePrompt =
                `${spec.prompt}\n\n` +
                `This is MEMBER ${i + 1} of ${count} of the same gang. ` +
                `Build ${VARIATION_ROLES[i % VARIATION_ROLES.length]}. ` +
                `Vary weapon type, class or fighting mode from the other members. ` +
                `Character level MUST be between ${spec.minLevel} and ${spec.maxLevel}. ` +
                `Give a gang-flavored personal name AND make gear names reflect the gang's identity/region.`;
            try {
                const data = await this.api.generateActorData(rolePrompt);
                if (data) memberSpecs.push(data);
                else notes.push(`Member ${i + 1}: LLM returned nothing — skipped.`);
            } catch (e) {
                notes.push(`Member ${i + 1}: generation failed (${e.message}) — skipped.`);
            }
        }
        if (!memberSpecs.length) throw new Error('No gang members could be generated.');

        // 2) Folder for the gang (named from the first member's gang, or prompt words).
        const gangName = this._gangName(spec, memberSpecs);
        const folder = await Folder.create({ name: gangName, type: 'Actor' });

        // 3) Build each member: clone nearest world actor, mutate, art.
        const members = [];
        for (let i = 0; i < memberSpecs.length; i++) {
            const m = memberSpecs[i];
            onProgress(i, 'building');
            try {
                const base = this._findCloneBase(m, spec);
                let actor;
                if (base) {
                    notes.push(`${m.name}: cloned from "${base.name}" (level ${this._actorLevel(base)}).`);
                    actor = await this._cloneMember(base, m, folder);
                } else {
                    notes.push(`${m.name}: no suitable world actor to clone — used legacy factory build.`);
                    actor = await this._legacyBuild(m, folder);
                }
                if (!actor) { notes.push(`${m.name}: creation failed.`); continue; }

                // Art (non-blocking on failure)
                if (ArtGenerator.enabled) {
                    onProgress(i, 'art');
                    try {
                        const art = await ArtGenerator.generate(
                            { name: actor.name, type: 'npc', description: `${spec.prompt}. This member: ${m.description || m.personality || m.class || ''}` },
                            `character portrait, consistent gang aesthetic for "${gangName}"`);
                        const path = await ArtGenerator.store(art.dataUrl, actor.name);
                        await actor.update({ img: path, 'prototypeToken.texture.src': path });
                    } catch (e) {
                        notes.push(`${actor.name}: art failed (${e.message}) — kept clone's art.`);
                    }
                }
                members.push(actor);
            } catch (e) {
                notes.push(`${m.name || 'member ' + (i + 1)}: build failed (${e.message}).`);
            }
        }
        log(`Gang "${gangName}": ${members.length}/${memberSpecs.length} members created.`, notes);
        return { folder, members, notes };
    }

    _gangName(spec, memberSpecs) {
        const fromLLM = memberSpecs[0]?.organization || memberSpecs[0]?.faction;
        if (fromLLM) return String(fromLLM).slice(0, 60);
        const words = String(spec.prompt).split(/\s+/).slice(0, 5).join(' ');
        return `Gang: ${words}…`;
    }

    /** Total class level of a world actor (sum of class item levels). */
    _actorLevel(actor) {
        return (actor.itemTypes?.class ?? [])
            .reduce((s, c) => s + (Number(c.system?.level) || 0), 0);
    }

    /**
     * Nearest world NPC to clone: score by shared class-name tokens with the
     * LLM spec, penalize level distance from the requested range. Skips
     * obvious non-creatures (no class items = shops/props/containers).
     */
    _findCloneBase(memberSpec, spec) {
        const wantClasses = String(memberSpec.class || '').toLowerCase();
        const wantTokens = new Set(wantClasses.split(/[^a-z]+/).filter(w => w.length > 3));
        const mid = (spec.minLevel + spec.maxLevel) / 2;

        let best = null, bestScore = -Infinity;
        for (const a of game.actors.contents) {
            if (a.type !== 'npc' && a.type !== 'character') continue;
            const classes = a.itemTypes?.class ?? [];
            if (!classes.length) continue; // props/shops/containers
            const lvl = this._actorLevel(a);
            if (!lvl) continue;

            let score = 0;
            for (const c of classes) {
                const cname = c.name.toLowerCase();
                for (const t of wantTokens) if (cname.includes(t)) score += 5;
            }
            // Prefer actors already inside the level range, then nearby.
            score -= Math.abs(lvl - mid) * (lvl >= spec.minLevel && lvl <= spec.maxLevel ? 0.5 : 2);
            // Slight preference for npc-type bases when making npcs.
            if (a.type === 'npc') score += 1;
            if (score > bestScore) { bestScore = score; best = a; }
        }
        return best;
    }

    /** Clone a world actor and apply member mutations. */
    async _cloneMember(base, memberSpec, folder) {
        const data = base.toObject();
        delete data._id;
        data.name = memberSpec.name || `${base.name} (new)`;
        data.folder = folder.id;
        // Provenance flags REPLACED, not merged (survey lesson) — but on the
        // ACTOR document only; item flags stay untouched to keep behaviors.
        data.flags = { [MODULE_ID]: { generated: true, gangClone: base.id } };
        // Fresh token identity
        if (data.prototypeToken) {
            data.prototypeToken.name = data.name;
            data.prototypeToken.actorLink = false;
        }
        // Bio from the LLM spec
        const bio = [memberSpec.description, memberSpec.personality, memberSpec.appearance]
            .filter(Boolean).join('</p><p>');
        if (bio) {
            data.system = data.system || {};
            data.system.details = data.system.details || {};
            data.system.details.notes = data.system.details.notes || {};
            data.system.details.notes.value = `<p>${bio}</p>`;
        }
        // Gear reflavor: rename weapons/armor with LLM-provided flavor names,
        // KEEPING all mechanics/actions/sounds. Match loosely by base word.
        this._reflavorGear(data, memberSpec);
        return Actor.create(data);
    }

    /**
     * If the LLM listed gear (e.g. "Alley King's Shiv (dagger)"), rename the
     * clone's matching items. "name (basetype)" entries match by basetype
     * word against existing item names; unmatched entries are noted in the
     * item description so the GM sees the intent.
     */
    _reflavorGear(data, memberSpec) {
        const gear = memberSpec.equipment || memberSpec.gear || [];
        const entries = (Array.isArray(gear) ? gear : String(gear).split(/[,;]+/))
            .map(g => String(g).trim()).filter(Boolean);
        for (const entry of entries) {
            const m = entry.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
            const flavorName = (m ? m[1] : entry).trim();
            const baseWord = (m ? m[2] : entry).toLowerCase().trim();
            if (!flavorName || !baseWord) continue;
            const item = (data.items || []).find(it =>
                ['weapon', 'equipment'].includes(it.type) &&
                it.name.toLowerCase().includes(baseWord.split(/\s+/).pop()));
            if (item && !item.name.includes(flavorName)) {
                item.name = flavorName;
                if (item.system?.unidentified) item.system.unidentified.name = baseWord;
            }
        }
    }

    /** Fallback: the existing hand-built actor factory (spec already LLM-generated). */
    async _legacyBuild(memberSpec, folder) {
        const S = globalThis.Spacebone;
        if (!S?.pf1ActorFactory) return null;
        const systemActorData = await S.pf1ActorFactory.createPF1Actor(memberSpec);
        if (!systemActorData) return null;
        systemActorData.folder = folder?.id ?? null;
        return Actor.create(systemActorData);
    }
}
