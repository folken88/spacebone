/**
 * Item Factory for Spacebone Item Creator
 * Converts LLM-generated data into proper PF1 FoundryVTT items
 * 
 * @author Folken Games
 * @version 1.0.0
 */

import { SPECIAL_MATERIALS, applyMaterialToItem, calculateMaterialCost } from '../data/materials.js';
import {
    EQUIPMENT_BASE_PREFERENCES,
    EQUIPMENT_FALLBACK_PACK,
    CONSUMABLE_BASE_PREFERENCES,
    CONSUMABLE_PACKS_TO_TRY
} from '../data/compendium-bases.js';
import { normalizeChangeTarget, normalizeModifierType } from '../data/pf1-item-schema.js';
import { matchCanonicalWeaponAbilities, getWeaponAbilityById } from '../data/pf1-weapon-abilities.js';

export class ItemFactory {
    constructor() {
        this.moduleId = 'folken-games-spacebone';
    }

    /**
     * Create a PF1 item from LLM-generated data
     * @param {Object} itemData - Raw item data from LLM
     * @returns {Promise<Object>} PF1-formatted item data
     */
    async createPF1Item(itemData) {
        try {
            let pf1Data;

            // Always try compendium base first for all item types (weapon, armor, equipment, consumable)
            pf1Data = await this.getBaseItemFromCompendium(itemData);
            if (pf1Data) {
                // Clone-then-modify: apply LLM data onto compendium base
                this.applyLLMDataToBase(pf1Data, itemData);
            } else if (itemData.type === 'spell') {
                // NEVER hand-author a spell document shape — a spell's validity
                // lives in its actions/components structure, which only a real
                // cloned spell carries. No base means no spell.
                throw new Error('Spell generation requires the pf1.spells compendium, which was not found or was empty.');
            } else {
                // Fallback to custom creation only when no suitable base found
                pf1Data = this.buildCustomItem(itemData);
            }

            // Normalize legacy trait shapes BEFORE validation — harvested/cloned
            // documents can carry v10-era object traits that crash the sheet
            // only when it is opened (see normalizeTraitArrays).
            this.normalizeTraitArrays(pf1Data);

            // Validate the created item data
            this.validateItemData(pf1Data);
            
            if (game.settings.get(this.moduleId, 'debugMode')) {
                console.log('Spacebone | Created PF1 item data:', pf1Data);
            }

            return pf1Data;

        } catch (error) {
            console.error('Spacebone | Error creating PF1 item:', error);
            throw error;
        }
    }

    /**
     * Get a base item from PF1 compendiums (weapon, armor, equipment, or consumable).
     * @param {Object} itemData - LLM generated item data
     * @returns {Promise<Object|null>} Base item from compendium or null
     */
    async getBaseItemFromCompendium(itemData) {
        try {
            if (itemData.type === 'weapon' || itemData.type === 'armor' || itemData.type === 'shield') {
                return await this._getBaseWeaponOrArmor(itemData);
            }
            if (itemData.type === 'spell') {
                return await this._getBaseSpell(itemData);
            }
            if (itemData.type === 'equipment') {
                return await this._getBaseEquipment(itemData);
            }
            if (itemData.type === 'consumable') {
                return await this._getBaseConsumable(itemData);
            }
            if (itemData.type === 'loot') {
                return await this._getBaseLootAmmo(itemData);
            }
            return null;
        } catch (error) {
            console.error('Spacebone | Error loading base item from compendium:', error);
            return null;
        }
    }

    /**
     * Get a base loot/ammo item from pf1.weapons-and-ammo (non-siege ammo only).
     * Siege ammo (extraType "siege") has no compendium base; build from scratch.
     * @param {Object} itemData - LLM item data (type "loot", subType "ammo")
     * @returns {Promise<Object|null>} Base item or null
     */
    async _getBaseLootAmmo(itemData) {
        const extraType = (itemData.extraType || itemData.system?.extraType || '').toLowerCase();
        if (extraType === 'siege') return null;
        const subType = (itemData.subType || '').toLowerCase();
        if (subType !== 'ammo') return null;
        const pack = game.packs.get('pf1.weapons-and-ammo');
        if (!pack) return null;
        const index = await pack.getDocuments();
        const lootItems = index.filter(o => o.type === 'loot');
        if (lootItems.length === 0) return null;
        const nameLower = (itemData.name || '').toLowerCase();
        let base = lootItems.find(o => nameLower && o.name.toLowerCase().includes(nameLower.slice(0, 12)));
        if (!base) base = lootItems.find(o => o.name.toLowerCase().includes('arrow')) || lootItems.find(o => o.name.toLowerCase().includes('bolt')) || lootItems[0];
        if (base) {
            console.log(`Spacebone | Found ammo base: ${base.name} from pf1.weapons-and-ammo`);
            return base.toObject();
        }
        return null;
    }

    /**
     * Clone base for a generated SPELL: the nearest real spell in pf1.spells
     * by school + level (name similarity as tiebreak). A real spell document
     * carries every valid field shape (components, ranges, actions, learnedAt),
     * so we mutate flavor instead of authoring structure.
     */
    async _getBaseSpell(itemData) {
        const pack = game.packs.get('pf1.spells');
        if (!pack) { console.warn('Spacebone | pf1.spells compendium not found'); return null; }
        const index = await pack.getIndex({ fields: ['type', 'system.school', 'system.level'] });
        const school = this.mapSpellSchool(itemData.school || itemData.subType);
        const level = Number.isFinite(itemData.spellLevel) ? Math.max(0, Math.min(9, itemData.spellLevel)) : 1;

        let candidates = index.filter(e => e.type === 'spell'
            && e.system?.school === school && e.system?.level === level);
        if (!candidates.length) candidates = index.filter(e => e.type === 'spell' && e.system?.level === level);
        if (!candidates.length) candidates = index.filter(e => e.type === 'spell');
        if (!candidates.length) return null;

        // Name-similarity tiebreak: shared words with the target name.
        const targetWords = new Set(String(itemData.name || '').toLowerCase().split(/\W+/).filter(Boolean));
        let best = candidates[0], bestScore = -1;
        for (const c of candidates) {
            const score = String(c.name).toLowerCase().split(/\W+/)
                .reduce((s, w) => s + (targetWords.has(w) ? 1 : 0), 0);
            if (score > bestScore) { best = c; bestScore = score; }
        }
        const doc = await pack.getDocument(best._id);
        console.log(`Spacebone | Spell base: "${doc.name}" (school ${school}, level ${level}) from pf1.spells`);
        return doc.toObject();
    }

    /**
     * Overlay LLM spell data onto a cloned real spell's system tree.
     * Conservative by design: touch only fields we have data for, keep the
     * base's action/activation structure (cast time, ranges and saves live in
     * actions in modern PF1 — a real spell's actions are already valid).
     */
    _applySpellData(sys, itemData) {
        sys.school = this.mapSpellSchool(itemData.school || itemData.subType);
        if (Number.isFinite(itemData.spellLevel)) {
            sys.level = Math.max(0, Math.min(9, itemData.spellLevel));
        }
        // "wizard 3, sorcerer 3" → learnedAt.class = { wizard: 3, sorcerer: 3 }
        if (itemData.classes) {
            const cls = {};
            for (const part of String(itemData.classes).split(/[,;]+/)) {
                const m = part.trim().match(/^(.+?)\s+(\d)$/);
                if (m) cls[m[1].trim().toLowerCase().replace(/\s+/g, '')] = Number(m[2]);
            }
            if (Object.keys(cls).length) {
                sys.learnedAt = sys.learnedAt || {};
                sys.learnedAt.class = cls;
            }
        }
        // "V, S, M (a pinch of salt)" → component booleans + material text
        if (itemData.components && sys.components && typeof sys.components === 'object') {
            const c = itemData.components.toUpperCase();
            sys.components.verbal = /\bV\b/.test(c);
            sys.components.somatic = /\bS\b/.test(c);
            sys.components.material = /\bM\b/.test(c);
            sys.components.focus = /\bF\b/.test(c) && !/\bDF\b/.test(c);
            const mat = itemData.components.match(/M\s*\(([^)]+)\)/i);
            if (mat) {
                sys.materials = sys.materials || {};
                sys.materials.value = mat[1].trim();
            }
        }
        if (typeof itemData.sr === 'boolean') sys.sr = itemData.sr;
        // Human-readable casting details appended to the description by
        // formatDescription; also keep short fields when the schema has them.
        if (itemData.save && sys.save && typeof sys.save === 'object' && 'description' in sys.save) {
            sys.save.description = itemData.save;
        }
    }

    /** Full school name (or fragment) → PF1 school key. */
    mapSpellSchool(name) {
        const n = String(name || '').toLowerCase();
        const MAP = {
            abjuration: 'abj', conjuration: 'con', divination: 'div',
            enchantment: 'enc', evocation: 'evo', illusion: 'ill',
            necromancy: 'nec', transmutation: 'trs', universal: 'uni',
        };
        for (const [full, key] of Object.entries(MAP)) {
            if (n.includes(full) || n === key) return key;
        }
        return 'evo';
    }

    async _getBaseWeaponOrArmor(itemData) {
        const packName = itemData.type === 'weapon' ? 'pf1.weapons-and-ammo' : 'pf1.armors-and-shields';
        const pack = game.packs.get(packName);
        if (!pack) {
            console.warn(`Spacebone | Compendium ${packName} not found`);
            return null;
        }
        const index = await pack.getDocuments();
        const subType = (itemData.subType || '').toLowerCase();
        // PF1 has no 'armor'/'shield' DOCUMENT type — compendium armor and shields are
        // type 'equipment'. Comparing against the LLM's label ('armor') matched nothing,
        // so armor silently fell through to the custom builder (which then emitted the
        // invalid document type and Item.create threw a validation error).
        const docType = itemData.type === 'weapon' ? 'weapon' : 'equipment';
        const matchingItems = index.filter(item => {
            if (item.type !== docType) return false;
            const itemName = item.name.toLowerCase();
            return itemName.includes(subType) || subType.includes(itemName) ||
                item.system.baseTypes?.some(bt => bt.toLowerCase() === subType);
        });
        // Prefer exact subtype name match (e.g. "Longsword" for subType "longsword") over variants like "Dueling Sword"
        let baseItem = matchingItems.find(item => {
            const itemName = item.name.toLowerCase();
            const exactMatch = itemName === subType || itemName === subType + ' ';
            return exactMatch && !itemName.includes('dwarven') && !itemName.includes('elven') &&
                !itemName.includes('orcish') && !itemName.includes('pelletbow') && !itemName.includes('repeating');
        });
        if (!baseItem) {
            baseItem = matchingItems.find(item => {
                const itemName = item.name.toLowerCase();
                return !itemName.includes('dwarven') && !itemName.includes('elven') &&
                    !itemName.includes('orcish') && !itemName.includes('pelletbow') && !itemName.includes('repeating');
            });
        }
        if (!baseItem && matchingItems.length > 0) baseItem = matchingItems[0];
        if (baseItem) {
            console.log(`Spacebone | Found base item: ${baseItem.name} for ${itemData.subType}`);
            return baseItem.toObject();
        }
        return null;
    }

    async _getBaseEquipment(itemData) {
        const subType = (itemData.subType || 'wondrous').toLowerCase();
        const slot = (itemData.slot || this.getEquipmentSlot(itemData.subType, itemData.name)).toLowerCase();
        const preferredName = EQUIPMENT_BASE_PREFERENCES.bySubType[subType] ||
            EQUIPMENT_BASE_PREFERENCES.bySlot[slot] ||
            EQUIPMENT_BASE_PREFERENCES.bySubType.wondrous;
        for (const packName of [EQUIPMENT_BASE_PREFERENCES.pack, EQUIPMENT_FALLBACK_PACK]) {
            const pack = game.packs.get(packName);
            if (!pack) continue;
            const index = await pack.getDocuments();
            const equipment = index.filter(item => item.type === 'equipment');
            let base = equipment.find(item => item.name === preferredName);
            if (!base && preferredName) {
                base = equipment.find(item => item.name.toLowerCase().includes(preferredName.toLowerCase().slice(0, 15)));
            }
            if (!base && (subType === 'wondrous' || subType === 'ring' || subType === 'headband')) {
                base = equipment.find(item => item.system?.slot === slot || item.system?.subType === subType) || equipment[0];
            }
            if (base) {
                console.log(`Spacebone | Found equipment base: ${base.name} from ${packName}`);
                return base.toObject();
            }
        }
        return null;
    }

    async _getBaseConsumable(itemData) {
        const subType = (itemData.subType || 'potion').toLowerCase();
        const preferredName = CONSUMABLE_BASE_PREFERENCES.bySubType[subType] || CONSUMABLE_BASE_PREFERENCES.bySubType.potion;
        for (const packName of CONSUMABLE_PACKS_TO_TRY) {
            const pack = game.packs.get(packName);
            if (!pack) continue;
            const index = await pack.getDocuments();
            const consumables = index.filter(item => item.type === 'consumable');
            let base = consumables.find(item => item.name === preferredName);
            if (!base) {
                base = consumables.find(item => item.name.toLowerCase().includes(preferredName.toLowerCase().slice(0, 20)));
            }
            if (!base) {
                base = consumables.find(item => (item.system?.consumableType || item.system?.subType || '').toLowerCase() === subType) || consumables[0];
            }
            if (base) {
                console.log(`Spacebone | Found consumable base: ${base.name} from ${packName}`);
                return base.toObject();
            }
        }
        return null;
    }

    /**
     * Apply LLM-generated data onto a compendium base (clone-then-modify).
     * Handles all types: weapon, armor, equipment, consumable.
     * Applies description, cost, weight, hardness, hp, materials, damage, enhancement,
     * changes, contextNotes (conditional modifiers), actions (spell activations), uses (charges/communal).
     * @param {Object} baseItem - Base item from compendium (will be mutated)
     * @param {Object} itemData - LLM generated item data
     */
    applyLLMDataToBase(baseItem, itemData) {
        // REPLACE flags wholesale — a cloned document's flags belong to its
        // source (other modules' control data, pack bookkeeping) and merging
        // them onto a generated item silently inherits behavior we don't own.
        baseItem.flags = {
            [this.moduleId]: { generated: true, sourceBase: baseItem.name },
        };
        delete baseItem._id;
        baseItem.name = itemData.name || baseItem.name;
        // Spells keep the cloned base's icon (school-matched); items get ours.
        baseItem.img = (itemData.type === 'spell' ? baseItem.img : this.getDefaultIcon(itemData.type, itemData.subType, itemData.name)) || baseItem.img;

        const sys = baseItem.system;
        if (!sys) return;

        if (itemData.type === 'equipment') {
            sys.slot = this.getEquipmentSlot(itemData.subType, itemData.name);
            if ((itemData.subType || '').toLowerCase() === 'tattoo') {
                sys.subType = 'wondrous';
                sys.slot = 'slotless';
            }
        }
        if (itemData.type === 'loot' && baseItem.type === 'loot') {
            if (itemData.subType != null) sys.subType = itemData.subType;
            if (itemData.extraType != null) sys.extraType = itemData.extraType;
        }
        if (itemData.type === 'spell' && baseItem.type === 'spell') {
            this._applySpellData(sys, itemData);
        }

        sys.description = {
            value: this.formatDescription(itemData),
            chat: sys.description?.chat ?? "",
            unidentified: sys.description?.unidentified ?? ""
        };

        if (itemData.price != null) sys.price = itemData.price;
        if (itemData.weight != null) {
            if (typeof sys.weight === 'object' && sys.weight !== null) sys.weight.value = itemData.weight;
            else sys.weight = { value: itemData.weight };
        }
        if (itemData.size != null) {
            sys.size = String(itemData.size).toLowerCase().replace(/\s+/g, '');
        }
        if (itemData.hardness != null) {
            sys.hardness = sys.hardness || { base: 0, total: 0 };
            sys.hardness.base = itemData.hardness;
            sys.hardness.total = typeof sys.hardness.total === 'number' ? sys.hardness.total : itemData.hardness;
        }
        if (itemData.hp != null) {
            sys.hp = sys.hp || { base: 0, offset: 0, max: 0, value: 0 };
            sys.hp.base = itemData.hp;
            sys.hp.value = itemData.hp;
            sys.hp.max = sys.hp.max != null ? sys.hp.max : itemData.hp;
            if (sys.hp.offset == null) sys.hp.offset = 0;
        }

        const isRequestedMasterwork = itemData.name && itemData.name.toLowerCase().includes('masterwork');
        const hasEnhancement = itemData.enhancement && itemData.enhancement > 0;
        const hasMagicalEffects = itemData.mechanical?.effects && String(itemData.mechanical.effects).trim() !== '';
        if (isRequestedMasterwork || hasEnhancement || hasMagicalEffects) {
            sys.masterwork = true;
        }

        if (hasEnhancement) {
            if (itemData.type === 'weapon') {
                sys.enh = itemData.enhancement;
                if (sys.material?.addon && !sys.material.addon.includes('magic')) sys.material.addon.push('magic');
            } else if (itemData.type === 'armor' && sys.armor) {
                sys.armor.enh = itemData.enhancement;
                if (sys.armor.material) {
                    sys.armor.material.addon = sys.armor.material.addon || [];
                    if (!sys.armor.material.addon.includes('magic')) sys.armor.material.addon.push('magic');
                }
            }
            // PF1: magic items are sturdier (pf1-magic-item-gen: +10 hp, +2 hardness per enhancement)
            const enh = Number(itemData.enhancement) || 0;
            if (enh > 0 && (itemData.type === 'weapon' || itemData.type === 'armor')) {
                if (sys.hp) {
                    const baseHp = typeof sys.hp.base === 'number' ? sys.hp.base : (sys.hp.max ?? 0);
                    sys.hp.base = baseHp + 10 * enh;
                    sys.hp.max = (sys.hp.max ?? baseHp) + 10 * enh;
                    sys.hp.value = (sys.hp.value ?? sys.hp.max) + 10 * enh;
                }
                const hard = sys.hardness;
                if (hard != null) {
                    const baseHard = typeof hard === 'object' && hard.base != null ? hard.base : (typeof hard === 'number' ? hard : 0);
                    const totalHard = typeof hard === 'object' && hard.total != null ? hard.total : baseHard;
                    sys.hardness = { base: baseHard + 2 * enh, total: totalHard + 2 * enh };
                }
            }
        }
        if (hasMagicalEffects || hasEnhancement) {
            if (itemData.type === 'armor' && sys.armor?.material) {
                if (!sys.armor.material.addon.includes('magic')) sys.armor.material.addon.push('magic');
            } else if (sys.material?.addon && !sys.material.addon.includes('magic')) {
                sys.material.addon.push('magic');
            }
        }

        if (itemData.type === 'weapon') {
            const sub = (itemData.subType || '').toLowerCase();
            const nameLower = (itemData.name || '').toLowerCase();
            if (sub === 'siege' || nameLower.includes('cannon')) {
                sys.baseTypes = ['Cannon'];
                sys.weaponSubtype = sys.weaponSubtype || 'direct';
                sys.ammo = sys.ammo || {};
                sys.ammo.type = 'siege';
                if (!Array.isArray(sys.tags)) sys.tags = [];
                if (!sys.tags.some(t => String(t).startsWith('reload:'))) sys.tags.push('reload:3');
            }
            if (itemData.damage) {
                this.applyWeaponDamage(baseItem, itemData.damage);
            }
            if (itemData.mechanical?.effects) {
                const level = itemData.level != null ? Number(itemData.level) : 0;
                const enhancement = itemData.enhancement != null ? Number(itemData.enhancement) : 0;
                const canonicalIds = matchCanonicalWeaponAbilities(itemData.mechanical.effects, level, enhancement);
                if (canonicalIds.length > 0) {
                    this.applyCanonicalWeaponAbilities(baseItem, canonicalIds);
                } else {
                    this.addSpecialWeaponAbilities(baseItem, itemData.mechanical.effects);
                }
            }
        }
        if (itemData.type === 'armor' && itemData.armor && sys.armor) {
            if (itemData.armor.value != null) sys.armor.value = itemData.armor.value;
            if (itemData.armor.dex != null) sys.armor.dex = itemData.armor.dex;
            if (itemData.armor.check != null) sys.armor.check = itemData.armor.check;
            if (itemData.armor.spell != null) sys.armor.spell = itemData.armor.spell;
            if (itemData.armor.type != null) sys.armor.type = itemData.armor.type;
        }

        const detectedMaterial = this.detectMaterial(itemData);
        if (detectedMaterial) {
            applyMaterialToItem(baseItem, detectedMaterial);
            const materialCost = calculateMaterialCost(detectedMaterial, baseItem);
            sys.price = (sys.price || 0) + materialCost;
        }

        if (itemData.casterLevel != null) sys.cl = itemData.casterLevel;
        if (itemData.aura) {
            sys.aura = {
                custom: !!itemData.auraCustom,
                school: this.extractAuraSchool(itemData.aura) || 'universal',
                strength: this.extractAuraStrength(itemData.aura) || 'faint'
            };
        }
        if (itemData.requirements != null) sys.requirements = itemData.requirements;
        if (itemData.creationCost != null) sys.creationCost = itemData.creationCost;

        if (Array.isArray(itemData.changes) && itemData.changes.length > 0) {
            const baseChanges = Array.isArray(sys.changes) ? sys.changes : [];
            sys.changes = baseChanges.concat(this.buildChangesData(itemData.changes));
        } else {
            this.addBonusesAndEffects(baseItem, itemData);
        }
        if (Array.isArray(itemData.contextNotes) && itemData.contextNotes.length > 0) {
            const baseNotes = Array.isArray(sys.contextNotes) ? sys.contextNotes : [];
            sys.contextNotes = baseNotes.concat(this.buildContextNotes(itemData.contextNotes));
        }
        if (Array.isArray(itemData.actions) && itemData.actions.length > 0) {
            const baseActions = sys.actions || [];
            sys.actions = itemData.actions.map((a, i) => {
                const base = baseActions[i];
                const merged = { _id: a._id || this.generateRandomId(), ...a };
                if (base) {
                    if (merged.conditionals == null && Array.isArray(base.conditionals)) merged.conditionals = base.conditionals;
                    if (merged.attackName == null && base.attackName) merged.attackName = base.attackName;
                    if (merged.extraAttacks && base.extraAttacks?.formula?.label != null && merged.extraAttacks.formula?.label == null) {
                        merged.extraAttacks = { ...merged.extraAttacks, formula: { ...merged.extraAttacks.formula, label: base.extraAttacks.formula.label } };
                    }
                }
                return merged;
            });
        }
        if (itemData.uses && typeof itemData.uses === 'object') {
            sys.uses = sys.uses || { value: null, per: '', autoDeductChargesCost: '', maxFormula: '', rechargeFormula: '' };
            if (itemData.uses.value != null) sys.uses.value = itemData.uses.value;
            if (itemData.uses.max != null) sys.uses.max = itemData.uses.max;
            if (itemData.uses.per != null) sys.uses.per = String(itemData.uses.per);
            if (itemData.uses.maxFormula != null) sys.uses.maxFormula = String(itemData.uses.maxFormula);
            if (itemData.uses.rechargeFormula != null) sys.uses.rechargeFormula = String(itemData.uses.rechargeFormula);
            if (itemData.uses.autoDeductChargesCost != null) {
                sys.uses.autoDeductChargesCost = String(itemData.uses.autoDeductChargesCost);
                if (itemData.uses.autoDeductCharges !== false) sys.uses.autoDeductCharges = true;
            }
            if (itemData.uses.pricePerUse != null) sys.uses.pricePerUse = itemData.uses.pricePerUse;
        }

        if (itemData.spellLikeAbilities?.length) {
            this.addSpellActions(baseItem, itemData);
        }

        // Ensure unidentified block for when item is not identified (name; price optional)
        sys.unidentified = sys.unidentified || {};
        const unidentifiedLabel = this.getUnidentifiedLabel(itemData, baseItem);
        if (sys.unidentified.name == null || sys.unidentified.name === '') {
            sys.unidentified.name = unidentifiedLabel;
        }
        if (sys.price != null && sys.unidentified.price == null) {
            sys.unidentified.price = sys.price;
        }

        baseItem.flags = baseItem.flags || {};
        baseItem.flags[this.moduleId] = {
            generated: true,
            version: "1.0.0",
            originalData: itemData
        };
    }

    /**
     * Apply canonical PF1 weapon abilities from registry (Phase 3A).
     * Used when user/LLM intent matches known abilities (e.g. "flaming" + level 15 → Flaming Burst).
     * @param {Object} baseItem - Base weapon item (mutated)
     * @param {string[]} abilityIds - Canonical ability ids from matchCanonicalWeaponAbilities
     */
    applyCanonicalWeaponAbilities(baseItem, abilityIds) {
        if (!baseItem?.system?.actions?.length) return;
        const attackAction = baseItem.system.actions.find(a => a.actionType === 'mwak' || a.actionType === 'rwak') || baseItem.system.actions[0];
        if (!attackAction?.damage) return;
        attackAction.damage.parts = attackAction.damage.parts || [];
        attackAction.damage.critParts = attackAction.damage.critParts || [];
        const seenTypes = new Set();
        for (const id of abilityIds) {
            const ability = getWeaponAbilityById(id);
            if (!ability || seenTypes.has(ability.type)) continue;
            seenTypes.add(ability.type);
            attackAction.damage.parts.push({ formula: ability.formula, types: [ability.type] });
            if (ability.critFormula) {
                attackAction.damage.critParts.push({ formula: ability.critFormula, types: [ability.type] });
            }
            if (game.settings.get(this.moduleId, 'debugMode')) {
                console.log(`Spacebone | Applied canonical ability: ${ability.output} (${ability.formula} ${ability.type}${ability.critFormula ? ' + ' + ability.critFormula + ' on crit' : ''})`);
            }
        }
    }

    /**
     * Add special weapon abilities to the weapon's attack actions (fallback when no canonical match).
     * @param {Object} baseItem - Base weapon item
     * @param {string} mechanicalEffects - Description of mechanical effects
     */
    addSpecialWeaponAbilities(baseItem, mechanicalEffects) {
        if (!baseItem.system.actions || baseItem.system.actions.length === 0) {
            return; // No attack action to modify
        }

        const attackAction = baseItem.system.actions[0];
        if (!attackAction.damage || !attackAction.damage.parts) {
            return; // No damage structure to modify
        }

        // Define special abilities and their damage effects
        const specialAbilities = {
            'flaming': { formula: '1d6', type: 'fire' },
            'frost': { formula: '1d6', type: 'cold' },
            'shock': { formula: '1d6', type: 'electricity' },
            'corrosive': { formula: '1d6', type: 'acid' },
            'thundering': { formula: '1d8', type: 'sonic' },
            'holy': { formula: '2d6', type: 'positive' },
            'unholy': { formula: '2d6', type: 'negative' },
            'anarchic': { formula: '2d6', type: 'chaotic' },
            'axiomatic': { formula: '2d6', type: 'lawful' },
            'vicious': { formula: '2d6', type: 'untyped' },
            'wounding': { formula: '1', type: 'bleed' },
        };

        // Define burst abilities and their critical damage effects
        const burstAbilities = {
            'flaming burst': { normalFormula: '1d6', critFormula: '1d10', type: 'fire' },
            'icy burst': { normalFormula: '1d6', critFormula: '1d10', type: 'cold' },
            'shocking burst': { normalFormula: '1d6', critFormula: '1d10', type: 'electricity' },
            'corrosive burst': { normalFormula: '1d6', critFormula: '1d10', type: 'acid' },
            'thundering burst': { normalFormula: '1d8', critFormula: '1d10', type: 'sonic' },
        };

        const effects = mechanicalEffects.toLowerCase();
        let damageAdded = false;

        // Initialize critParts if it doesn't exist
        if (!attackAction.damage.critParts) {
            attackAction.damage.critParts = [];
        }

        // Check for burst abilities first (more specific)
        for (const [abilityName, abilityData] of Object.entries(burstAbilities)) {
            if (effects.includes(abilityName)) {
                // Add normal damage
                attackAction.damage.parts.push({
                    formula: abilityData.normalFormula,
                    types: [abilityData.type]
                });
                // Add critical damage
                attackAction.damage.critParts.push({
                    formula: abilityData.critFormula,
                    types: [abilityData.type]
                });
                damageAdded = true;
                console.log(`Spacebone | Added ${abilityName} ability: ${abilityData.normalFormula} ${abilityData.type} damage + ${abilityData.critFormula} on crit`);
            }
        }

        // Check for regular special abilities (only if no burst version was found)
        for (const [abilityName, abilityData] of Object.entries(specialAbilities)) {
            if (effects.includes(abilityName) && !effects.includes(abilityName + ' burst')) {
                // Add this damage type to the attack
                attackAction.damage.parts.push({
                    formula: abilityData.formula,
                    types: [abilityData.type]
                });
                damageAdded = true;
                console.log(`Spacebone | Added ${abilityName} ability: ${abilityData.formula} ${abilityData.type} damage`);
            }
        }

        // Look for custom damage descriptions like "1d6 fire damage" or "additional 2d4 cold damage"
        const customDamageRegex = /(?:additional\s+)?(\d+d\d+|\d+)\s+(fire|cold|electricity|acid|sonic|force|positive|negative|lawful|chaotic|good|evil|slashing|piercing|bludgeoning|untyped)\s+damage/gi;
        let match;
        
        while ((match = customDamageRegex.exec(mechanicalEffects)) !== null) {
            const formula = match[1];
            const damageType = match[2].toLowerCase();
            
            // Avoid duplicating abilities we already added
            const alreadyHasType = attackAction.damage.parts.some(part => 
                part.types && part.types.includes(damageType)
            );
            
            if (!alreadyHasType) {
                attackAction.damage.parts.push({
                    formula: formula,
                    types: [damageType]
                });
                damageAdded = true;
                console.log(`Spacebone | Added custom damage: ${formula} ${damageType} damage`);
            }
        }

        // Look for critical-specific damage like "1d10 fire damage on critical hits"
        const critDamageRegex = /(?:additional\s+)?(\d+d\d+|\d+)\s+(fire|cold|electricity|acid|sonic|force|positive|negative|lawful|chaotic|good|evil|slashing|piercing|bludgeoning|untyped)\s+damage\s+(?:on\s+)?(?:critical\s+hits?|crits?)/gi;
        let critMatch;
        
        while ((critMatch = critDamageRegex.exec(mechanicalEffects)) !== null) {
            const formula = critMatch[1];
            const damageType = critMatch[2].toLowerCase();
            
            // Avoid duplicating critical damage we already added
            const alreadyHasCritType = attackAction.damage.critParts.some(part => 
                part.types && part.types.includes(damageType)
            );
            
            if (!alreadyHasCritType) {
                attackAction.damage.critParts.push({
                    formula: formula,
                    types: [damageType]
                });
                damageAdded = true;
                console.log(`Spacebone | Added custom critical damage: ${formula} ${damageType} damage on crit`);
            }
        }

        if (damageAdded) {
            console.log(`Spacebone | Enhanced weapon with special abilities. Total damage parts: ${attackAction.damage.parts.length}`);
        }
    }

    /**
     * Apply LLM-specified damage (die, crit, damageType) to the weapon's first attack action.
     * @param {Object} baseItem - Base weapon item (system.actions)
     * @param {Object} damage - { die?: string, crit?: string, damageType?: string }
     */
    applyWeaponDamage(baseItem, damage) {
        if (!baseItem?.system?.actions?.length) return;
        const attackAction = baseItem.system.actions.find(a => a.actionType === 'mwak' || a.actionType === 'rwak') || baseItem.system.actions[0];
        if (!attackAction) return;
        attackAction.damage = attackAction.damage || { parts: [], critParts: [] };
        const parts = attackAction.damage.parts;
        const rawType = (damage.damageType || 'slashing').toString().trim();
        const isAll = rawType.toLowerCase() === 'all';
        const damageType = isAll ? 'ALL' : rawType.toLowerCase();
        const typesArray = isAll ? ['ALL'] : [damageType];
        if (damage.die) {
            const match = String(damage.die).trim().match(/^(\d+)d(\d+)$/i);
            if (match) {
                const dice = parseInt(match[1], 10);
                const sides = parseInt(match[2], 10);
                const formula = `sizeRoll(${dice}, ${sides}, @size)`;
                if (parts.length > 0) {
                    parts[0] = { formula, types: typesArray };
                } else {
                    parts.push({ formula, types: typesArray });
                }
            }
        } else if (damage.damageType && parts.length > 0) {
            parts[0].types = typesArray;
        }
        if (damage.crit && attackAction.ability) {
            const rangeMult = String(damage.crit).match(/(\d+)\s*[-–]\s*20\s*\/\s*x(\d+)/i);
            const multOnly = String(damage.crit).match(/20\s*\/\s*x(\d+)/i);
            if (rangeMult) {
                attackAction.ability.critRange = parseInt(rangeMult[1], 10);
                attackAction.ability.critMult = parseInt(rangeMult[2], 10) || 2;
            } else if (multOnly) {
                attackAction.ability.critRange = 20;
                attackAction.ability.critMult = parseInt(multOnly[1], 10) || 2;
            }
        }
    }

    /**
     * Detect special material from item data
     * @param {Object} itemData - LLM generated item data
     * @returns {string|null} Material ID or null if none detected
     */
    detectMaterial(itemData) {
        // Check explicit material field first
        if (itemData.material && itemData.material.toLowerCase() !== 'standard') {
            const materialLower = itemData.material.toLowerCase();
            const materialKeywords = {
                'mithral': ['mithral', 'mithril'],
                'adamantine': ['adamantine'],
                'cold_iron': ['cold iron', 'coldiron'],
                'silver': ['silver', 'alchemical silver'],
                'darkwood': ['darkwood', 'dark wood'],
                'dragonhide': ['dragonhide', 'dragon hide', 'dragon scale'],
                'skymetal': ['skymetal', 'sky metal', 'numerian'],
                'sea_steel': ['sea-steel', 'sea steel', 'seasteel'],
                'living_steel': ['living steel', 'livingsteel'],
                'bone': ['bone', 'skeletal'],
                'obsidian': ['obsidian', 'volcanic glass']
            };

            for (const [materialId, keywords] of Object.entries(materialKeywords)) {
                if (keywords.some(keyword => materialLower.includes(keyword))) {
                    console.log(`Spacebone | Detected material from MATERIAL field: ${materialId}`);
                    return materialId;
                }
            }
        }

        // Combine all text sources for material detection
        const searchText = [
            itemData.name || '',
            itemData.description || '',
            itemData.mechanical?.effects || '',
            itemData.subType || ''
        ].join(' ').toLowerCase();

        // Check for each material keyword
        const materialKeywords = {
            'mithral': ['mithral', 'mithril'],
            'adamantine': ['adamantine', 'adamantine'],
            'cold_iron': ['cold iron', 'coldiron'],
            'silver': ['silver', 'silvered', 'alchemical silver'],
            'darkwood': ['darkwood', 'dark wood'],
            'dragonhide': ['dragonhide', 'dragon hide', 'dragon scale'],
            'skymetal': ['skymetal', 'sky metal', 'numerian'],
            'sea_steel': ['sea-steel', 'sea steel', 'seasteel'],
            'living_steel': ['living steel', 'livingsteel'],
            'bone': ['bone', 'skeletal'],
            'obsidian': ['obsidian', 'volcanic glass']
        };

        for (const [materialId, keywords] of Object.entries(materialKeywords)) {
            if (keywords.some(keyword => searchText.includes(keyword))) {
                console.log(`Spacebone | Detected material: ${materialId} from text containing: ${keywords.find(k => searchText.includes(k))}`);
                return materialId;
            }
        }

        return null;
    }

    /**
     * Add bonuses and contextual effects to items based on LLM data
     * @param {Object} itemData - The item to modify
     * @param {Object} llmData - LLM generated data
     */
    addBonusesAndEffects(itemData, llmData) {
        // Initialize arrays if they don't exist
        itemData.system.changes = itemData.system.changes || [];
        itemData.system.contextNotes = itemData.system.contextNotes || [];

        // Parse mechanical effects for bonuses
        if (llmData.mechanical?.effects) {
            this.parseBonusesFromText(itemData, llmData.mechanical.effects, llmData.name);
        }

        // Parse description for additional bonuses
        if (llmData.description) {
            this.parseBonusesFromText(itemData, llmData.description, llmData.name);
        }

        // Add spell-like abilities as actions
        if (llmData.spellLikeAbilities && llmData.spellLikeAbilities.length > 0) {
            this.addSpellActions(itemData, llmData);
        }
    }

    /**
     * Parse text for bonus patterns and add appropriate changes/contextNotes
     * @param {Object} itemData - Item to modify
     * @param {string} text - Text to parse
     * @param {string} itemName - Item name for context notes
     */
    parseBonusesFromText(itemData, text, itemName) {
        const textLower = text.toLowerCase();

        // Patterns for different types of bonuses
        const bonusPatterns = [
            // Ability scores: "+2 wisdom", "+4 to charisma"
            { 
                regex: /\+(\d+)\s+(?:to\s+)?(?:enhancement\s+)?(?:bonus\s+to\s+)?(strength|dexterity|constitution|intelligence|wisdom|charisma|str|dex|con|int|wis|cha)/gi,
                handler: (match, bonus, ability) => this.addAbilityBonus(itemData, ability, parseInt(bonus))
            },
            
            // Saving throws: "+3 to all saves", "+2 fortitude save"
            {
                regex: /\+(\d+)\s+(?:to\s+)?(?:all\s+)?(?:saving\s+throws?|saves?|fortitude|reflex|will)/gi,
                handler: (match, bonus) => this.addSaveBonus(itemData, parseInt(bonus), match.toLowerCase())
            },

            // AC bonuses: "+4 armor bonus to AC", "+2 natural armor"
            {
                regex: /\+(\d+)\s+(?:armor\s+bonus\s+to\s+ac|natural\s+armor|ac|armor\s+class)/gi,
                handler: (match, bonus) => this.addACBonus(itemData, parseInt(bonus), 'armor')
            },

            // Touch AC: "+4 to touch AC"
            {
                regex: /\+(\d+)\s+(?:to\s+)?touch\s+ac/gi,
                handler: (match, bonus) => this.addTouchACBonus(itemData, parseInt(bonus))
            },

            // Skills: "+5 stealth", "+10 climb", "+3 to diplomacy"
            {
                regex: /\+(\d+)\s+(?:to\s+)?(?:bonus\s+(?:on|to)\s+)?(acrobatics|appraise|bluff|climb|craft|diplomacy|disable device|disguise|escape artist|fly|handle animal|heal|intimidate|knowledge|linguistics|perception|perform|profession|ride|sense motive|sleight of hand|spellcraft|stealth|survival|swim|use magic device)/gi,
                handler: (match, bonus, skill) => this.addSkillBonus(itemData, skill, parseInt(bonus), itemName)
            },

            // Conditional bonuses: "+5 stealth in forests", "+3 vs undead"
            {
                regex: /\+(\d+)\s+(?:to\s+)?(\w+)\s+(?:in|when|against|vs\.?)\s+([^.!?]+)/gi,
                handler: (match, bonus, skill, condition) => this.addContextualBonus(itemData, skill, parseInt(bonus), condition.trim(), itemName)
            },

            // Speed bonuses: "+20 climb speed", "swim speed 30"
            {
                regex: /(?:\+(\d+)\s+)?(?:(climb|swim|fly|burrow)\s+speed)\s+(?:of\s+)?(\d+)?/gi,
                handler: (match, bonus, speedType, baseSpeed) => this.addSpeedBonus(itemData, speedType, parseInt(bonus || baseSpeed || 0))
            }
        ];

        // Apply each pattern
        bonusPatterns.forEach(pattern => {
            let match;
            while ((match = pattern.regex.exec(text)) !== null) {
                try {
                    pattern.handler(match, ...match.slice(1));
                } catch (error) {
                    console.warn(`Spacebone | Error parsing bonus "${match[0]}":`, error);
                }
            }
        });
    }

    /**
     * Add ability score bonus
     */
    addAbilityBonus(itemData, ability, bonus) {
        const abilityMap = {
            'strength': 'str', 'str': 'str',
            'dexterity': 'dex', 'dex': 'dex', 
            'constitution': 'con', 'con': 'con',
            'intelligence': 'int', 'int': 'int',
            'wisdom': 'wis', 'wis': 'wis',
            'charisma': 'cha', 'cha': 'cha'
        };

        const target = abilityMap[ability.toLowerCase()];
        if (target) {
            itemData.system.changes.push({
                _id: this.generateRandomId(),
                formula: bonus.toString(),
                target: target,
                type: 'enh',
                operator: 'add',
                priority: 0
            });
            console.log(`Spacebone | Added ${target} +${bonus} enhancement bonus`);
        }
    }

    /**
     * Add saving throw bonus
     */
    addSaveBonus(itemData, bonus, matchText) {
        let target = 'allSavingThrows';
        
        if (matchText.includes('fortitude')) target = 'fort';
        else if (matchText.includes('reflex')) target = 'ref';
        else if (matchText.includes('will')) target = 'will';

        itemData.system.changes.push({
            _id: this.generateRandomId(),
            formula: bonus.toString(),
            target: target,
            type: 'resist',
            operator: 'add',
            priority: 0
        });
        console.log(`Spacebone | Added ${target} +${bonus} resistance bonus`);
    }

    /**
     * Add AC bonus
     */
    addACBonus(itemData, bonus, bonusType) {
        itemData.system.changes.push({
            _id: this.generateRandomId(),
            formula: bonus.toString(),
            target: 'ac',
            type: bonusType === 'natural' ? 'natural' : 'armor',
            operator: 'add',
            priority: 0
        });
        console.log(`Spacebone | Added AC +${bonus} ${bonusType} bonus`);
    }

    /**
     * Add Touch AC bonus
     */
    addTouchACBonus(itemData, bonus) {
        itemData.system.changes.push({
            _id: this.generateRandomId(),
            formula: bonus.toString(),
            target: 'tac',
            type: 'sacred',
            operator: 'add',
            priority: 0
        });
        console.log(`Spacebone | Added Touch AC +${bonus} sacred bonus`);
    }

    /**
     * Add skill bonus
     */
    addSkillBonus(itemData, skill, bonus, itemName) {
        const skillMap = {
            'acrobatics': 'acr', 'appraise': 'apr', 'bluff': 'blu', 'climb': 'clm',
            'craft': 'crf', 'diplomacy': 'dip', 'disable device': 'dis', 'disguise': 'dis',
            'escape artist': 'esc', 'fly': 'fly', 'handle animal': 'han', 'heal': 'hea',
            'intimidate': 'int', 'knowledge': 'kno', 'linguistics': 'lin', 'perception': 'per',
            'perform': 'prf', 'profession': 'pro', 'ride': 'rid', 'sense motive': 'sen',
            'sleight of hand': 'slt', 'spellcraft': 'spl', 'stealth': 'ste', 'survival': 'sur',
            'swim': 'swm', 'use magic device': 'umd'
        };

        const target = skillMap[skill.toLowerCase()];
        if (target) {
            itemData.system.changes.push({
                _id: this.generateRandomId(),
                formula: bonus.toString(),
                target: `skill.${target}`,
                type: 'competence',
                operator: 'add',
                priority: 0
            });
            console.log(`Spacebone | Added ${skill} +${bonus} competence bonus`);
        }
    }

    /**
     * Add contextual bonus (shows as context note)
     */
    addContextualBonus(itemData, skill, bonus, condition, itemName) {
        const skillMap = {
            'stealth': 'skill.ste', 'diplomacy': 'skill.dip', 'intimidate': 'skill.int',
            'perception': 'skill.per', 'survival': 'skill.sur', 'climb': 'skill.clm',
            'swim': 'skill.swm', 'sleight of hand': 'skill.slt', 'bluff': 'skill.blu',
            'sense motive': 'skill.sen', 'acrobatics': 'skill.acr'
        };

        const target = skillMap[skill.toLowerCase()] || 'misc';
        
        itemData.system.contextNotes.push({
            text: `${itemName}: +${bonus} ${skill} ${condition}`,
            target: target
        });
        console.log(`Spacebone | Added contextual bonus: +${bonus} ${skill} ${condition}`);
    }

    /**
     * Add speed bonus
     */
    addSpeedBonus(itemData, speedType, speed) {
        const speedTarget = `${speedType}Speed`;
        
        itemData.system.changes.push({
            _id: this.generateRandomId(),
            formula: speed.toString(),
            target: speedTarget,
            type: 'enh',
            operator: 'add',
            priority: 0
        });
        console.log(`Spacebone | Added ${speedType} speed +${speed}`);
    }

    /**
     * Generate a random ID for changes
     */
    generateRandomId() {
        return Math.random().toString(36).substring(2, 10);
    }

    /**
     * Add spell-like abilities as actions. Only adds Use actions when the LLM specified
     * a real spell/ability (not placeholders like "Use" or "Leave blank") and we can
     * populate damage/save/description. Skips blank Use actions entirely.
     * @param {Object} itemData - Item to modify
     * @param {Object} llmData - LLM generated data
     */
    addSpellActions(itemData, llmData) {
        itemData.system.actions = itemData.system.actions || [];

        const rawAbilities = llmData.spellLikeAbilities || [];
        const parsedAbilities = rawAbilities.map(a => this._normalizeSpellAbility(a)).filter(Boolean);
        const placeholderNames = new Set(['use', 'n/a', '—', 'leave blank', '']);
        const realAbilities = parsedAbilities.filter(a => {
            const name = (a.name || '').trim().toLowerCase();
            return name && !placeholderNames.has(name) && !name.startsWith('leave blank');
        });

        const addedAbilities = [];
        for (const spellAbility of realAbilities) {
            const spellData = this.getSpellData(spellAbility.name);
            const hasData = spellData.damage || spellData.allowsSave || (spellData.template && spellData.template.type);
            const hasDescription = spellAbility.description && String(spellAbility.description).trim().length > 30;
            if (!hasData && !hasDescription) {
                if (game.settings.get(this.moduleId, 'debugMode')) {
                    console.log(`Spacebone | Skipping spell ability "${spellAbility.name}" - no spell data and no description (avoids blank Use action)`);
                }
                continue;
            }

            const spellAction = this.createSpellAction(spellAbility, llmData.casterLevel || 1);
            if (spellAction) {
                if (llmData.type === 'consumable') {
                    spellAction.name = this.getConsumableActionName(llmData.subType);
                    spellAction.ammo = { cost: 1 };
                }
                itemData.system.actions.push(spellAction);
                addedAbilities.push(spellAbility);
                console.log(`Spacebone | Added spell action: ${spellAbility.name} (${spellAbility.uses || '1/day'})`);
            }
        }

        if (llmData.type === 'consumable') {
            this.setupConsumableUses(itemData, llmData);
        } else if (addedAbilities.length > 0) {
            this.updateItemUses(itemData, addedAbilities);
        }
    }

    /**
     * Normalize spell ability: accept object or pipe-separated string from JSON path.
     * @param {Object|string} raw - Spell ability object or "NAME: X | USES: Y" string
     * @returns {Object|null} { name, uses, activation, description } or null
     */
    _normalizeSpellAbility(raw) {
        if (!raw) return null;
        if (typeof raw === 'object' && raw.name) return raw;
        if (typeof raw !== 'string' || !raw.trim()) return null;
        const parts = raw.split('|').map(p => p.trim());
        const ability = {};
        for (const part of parts) {
            if (part.startsWith('NAME:')) ability.name = part.substring(5).trim();
            else if (part.startsWith('ACTIVATION:')) ability.activation = part.substring(11).trim();
            else if (part.startsWith('USES:')) ability.uses = part.substring(5).trim();
            else if (part.startsWith('CASTER_LEVEL:')) ability.casterLevel = parseInt(part.substring(13).trim(), 10) || undefined;
            else if (part.startsWith('DESCRIPTION:')) ability.description = part.substring(12).trim();
            else if (part.startsWith('SCALE_WITH:') || part.startsWith('USES_SCALE_WITH:')) {
                const key = part.startsWith('SCALE_WITH:') ? 'SCALE_WITH:' : 'USES_SCALE_WITH:';
                const val = part.substring(key.length).trim().toUpperCase();
                if (['WIS', 'INT', 'CHA'].includes(val)) ability.usesScaleWith = val.toLowerCase();
            }
        }
        return ability.name ? ability : null;
    }

    /**
     * Create a spell action from spell ability data
     * @param {Object} spellAbility - Spell ability data
     * @param {number} casterLevel - Item's caster level
     * @returns {Object} Action object
     */
    createSpellAction(spellAbility, casterLevel) {
        const spellName = spellAbility.name;
        const spellData = this.getSpellData(spellName);
        
        // Parse uses (e.g., "3/day", "1/day", "at-will")
        const usesData = this.parseSpellUses(spellAbility.uses || '1/day');
        
        // Parse activation (e.g., "standard action", "command word")
        const activationData = this.parseActivation(spellAbility.activation || 'standard action');

        // Calculate save DC if spell allows save
        const saveDC = this.calculateSaveDC(spellData, casterLevel, spellAbility);

        const action = {
            _id: this.generateRandomId(),
            name: "Use", // Use generic name like in sample
            actionType: spellData.actionType || 'other',
            activation: {
                type: activationData.type,
                cost: activationData.cost,
                unchained: {
                    cost: activationData.unchainedCost || 2, // Default unchained cost
                    type: activationData.unchainedType || "action"
                }
            },
            area: spellData.area || '',
            duration: spellData.duration || { units: 'inst' },
            range: spellData.range || { units: 'personal' },
            uses: {}, // Uses handled at item level, not action level
            ability: {
                critRange: 20,
                critMult: 2
            },
            powerAttack: {
                damageBonus: 2,
                critMultiplier: 1
            },
            ammo: { type: "none" }
        };

        // Add save information if the spell allows a save
        if (spellData.allowsSave) {
            action.save = {
                dc: saveDC > 0 ? saveDC.toString() : "", // Empty string if no DC calculated
                type: spellData.saveType || 'ref',
                description: spellData.saveDescription || 'see spell description',
                harmless: false
            };
        }

        // Add damage information for damage spells
        if (spellData.damage) {
            action.damage = this.createSpellDamage(spellData, casterLevel);
        }

        // Add measure template for area spells
        if (spellData.template) {
            action.measureTemplate = spellData.template;
        }

        return action;
    }

    /**
     * Get spell data for common spells
     * @param {string} spellName - Name of the spell
     * @returns {Object} Spell data
     */
    getSpellData(spellName) {
        const spellDatabase = {
            'fireball': {
                icon: "systems/pf1/icons/spells/fire-ball-fire-2.jpg",
                actionType: 'spellsave',
                allowsSave: true,
                saveType: 'ref',
                saveDescription: 'Reflex half',
                damage: { formula: '1d6', type: 'fire', perLevel: true, maxLevel: 10 },
                range: { units: "long" },
                area: "20-ft.-radius spread",
                duration: { units: 'inst' },
                template: { type: "circle", size: "20", color: null, texture: null }
            },
            'lightning bolt': {
                icon: "systems/pf1/icons/spells/lightning-bolt.jpg",
                actionType: 'spellsave',
                allowsSave: true,
                saveType: 'ref',
                saveDescription: 'Reflex half',
                damage: { formula: '1d6', type: 'electricity', perLevel: true, maxLevel: 10 },
                range: { value: "120", units: "ft" },
                area: "120-ft. line",
                duration: { units: 'inst' },
                template: { type: "ray", size: "120", color: "#1e90ff" }
            },
            'cure light wounds': {
                icon: "systems/pf1/icons/spells/cure-light-wounds.jpg",
                actionType: 'heal',
                allowsSave: false,
                damage: { formula: '1d8', type: 'healing', perLevel: true, maxLevel: 5, bonus: 1 },
                range: { value: "touch", units: "touch" },
                duration: { units: 'inst' }
            },
            'entangle': {
                icon: "systems/pf1/icons/spells/entangle.jpg",
                actionType: 'spellsave',
                allowsSave: true,
                saveType: 'ref',
                saveDescription: 'Reflex partial; see text',
                range: { value: "long", units: "long" },
                area: "plants in a 40-ft.-radius spread",
                duration: { value: "1 min./level", units: "spec", dismiss: true },
                template: { type: "circle", size: "40", color: "#228b22" }
            },
            'feather fall': {
                icon: "systems/pf1/icons/spells/feather-fall.jpg",
                actionType: 'other',
                allowsSave: false,
                range: { value: "close", units: "close" },
                duration: { value: "until landing or 1 round/level", units: "spec" }
            },
            'magic missile': {
                icon: "systems/pf1/icons/spells/magic-missile.jpg",
                actionType: 'damage',
                allowsSave: false,
                damage: { formula: '1d4', type: 'force', missiles: true, bonus: 1 },
                range: { value: "medium", units: "medium" },
                duration: { units: 'inst' }
            },
            'holy smite': {
                icon: "systems/pf1/icons/spells/holy-smite.jpg",
                actionType: 'spellsave',
                allowsSave: true,
                saveType: 'will',
                saveDescription: 'Will partial; blinds 1 round',
                damage: { formula: '1d8', type: 'positive', perLevel: true, maxLevel: 5, bonus: 0 },
                range: { value: "medium", units: "medium" },
                area: "20-ft.-radius burst",
                duration: { units: 'inst' },
                template: { type: "circle", size: "20", color: null, texture: null }
            },
            'frigid touch': {
                icon: "systems/pf1/icons/spells/frigid-touch.jpg",
                actionType: 'spellsave',
                allowsSave: true,
                saveType: 'fort',
                saveDescription: 'Fortitude partial; staggered 1 round',
                damage: { formula: '4d6', type: 'cold', perLevel: false },
                range: { value: "touch", units: "touch" },
                duration: { units: 'inst' }
            },
            'silence': {
                icon: "systems/pf1/icons/spells/silence.jpg",
                actionType: 'other',
                allowsSave: false,
                range: { value: "long", units: "long" },
                area: "20-ft.-radius emanation",
                duration: { value: "1 round/level", units: "spec", dismiss: true },
                template: { type: "circle", size: "20", color: null, texture: null }
            }
        };

        return spellDatabase[spellName.toLowerCase()] || {
            icon: "systems/pf1/icons/spells/generic.jpg",
            actionType: 'other',
            allowsSave: false,
            range: { units: 'personal' },
            duration: { units: 'inst' },
            template: { type: "circle", size: "5", color: null, texture: null }
        };
    }

    /**
     * Parse spell uses string (e.g., "3/day", "at-will")
     * @param {string} usesString - Uses string
     * @returns {Object} Uses data
     */
    parseSpellUses(usesString) {
        const usesLower = usesString.toLowerCase();
        
        if (usesLower.includes('at-will') || usesLower.includes('unlimited')) {
            return {};
        }

        const match = usesString.match(/(\d+)\/(\w+)/);
        if (match) {
            const count = parseInt(match[1]);
            const period = match[2];
            
            return {
                autoDeductChargesCost: "1",
                self: {
                    value: count,
                    maxFormula: count.toString(),
                    per: period
                }
            };
        }

        // Default to 1/day
        return {
            autoDeductChargesCost: "1", 
            self: {
                value: 1,
                maxFormula: "1",
                per: "day"
            }
        };
    }

    /**
     * Parse activation string
     * @param {string} activationString - Activation string
     * @returns {Object} Activation data
     */
    parseActivation(activationString) {
        const actLower = activationString.toLowerCase();
        
        if (actLower.includes('immediate')) {
            return { cost: 1, type: 'immediate' };
        } else if (actLower.includes('swift')) {
            return { cost: 1, type: 'swift' };
        } else if (actLower.includes('move')) {
            return { cost: 1, type: 'move' };
        } else if (actLower.includes('full')) {
            return { cost: 1, type: 'full' };
        } else if (actLower.includes('command')) {
            return { cost: 1, type: 'standard' };
        } else {
            return { cost: 1, type: 'standard' };
        }
    }

    /**
     * Calculate save DC for spell
     * @param {Object} spellData - Spell data
     * @param {number} casterLevel - Caster level
     * @param {Object} spellAbility - Spell ability data
     * @returns {number} Save DC
     */
    calculateSaveDC(spellData, casterLevel, spellAbility) {
        if (!spellData.allowsSave) return 0;

        // Check if DC is explicitly provided in description
        const dcMatch = spellAbility.description?.match(/DC\s+(\d+)/i);
        if (dcMatch) {
            return parseInt(dcMatch[1]);
        }

        // Estimate spell level based on caster level and damage
        let spellLevel = 1;
        if (spellData.damage?.perLevel) {
            spellLevel = Math.min(Math.floor(casterLevel / 2), 9);
        }

        // Basic DC calculation: 10 + spell level + ability modifier (assume 4 for magic items)
        return 10 + spellLevel + 4;
    }

    /**
     * Create damage data for spell
     * @param {Object} spellData - Spell data
     * @param {number} casterLevel - Caster level
     * @returns {Object} Damage data
     */
    createSpellDamage(spellData, casterLevel) {
        const damage = spellData.damage;
        let formula = damage.formula;
        
        if (damage.perLevel) {
            const level = Math.min(casterLevel, damage.maxLevel || 20);
            formula = `${level}${damage.formula}`;
        }
        
        if (damage.bonus) {
            formula += ` + ${damage.bonus}`;
        }

        if (damage.missiles) {
            // Magic missile special case
            const missiles = Math.min(Math.floor(casterLevel / 2) + 1, 5);
            formula = `${missiles}d4 + ${missiles}`;
        }

        return {
            parts: [{
                formula: formula,
                types: [damage.type]
            }]
        };
    }

    /**
     * Update item uses based on spell abilities. If any ability has usesScaleWith (WIS/INT/CHA),
     * maxFormula is set to scale with that stat (e.g. 1/day base + up to 3 extra from modifier).
     * @param {Object} itemData - Item data
     * @param {Array} spellAbilities - Spell abilities (may have usesScaleWith)
     */
    updateItemUses(itemData, spellAbilities) {
        let mostRestrictive = null;
        let scaleStat = null;

        spellAbilities.forEach(ability => {
            if (!ability.uses || typeof ability.uses !== 'string' || ability.uses.toLowerCase().includes('at-will')) return;

            const match = ability.uses.match(/(\d+)\/(\w+)/);
            if (match) {
                const count = parseInt(match[1], 10);
                const period = match[2].toLowerCase();
                if (!mostRestrictive || count < mostRestrictive.count) {
                    mostRestrictive = { count, period };
                    scaleStat = ability.usesScaleWith || null;
                }
            }
        });

        const count = mostRestrictive?.count ?? 0;
        const period = mostRestrictive?.period ?? '';
        let maxFormula = count > 0 ? String(count) : '';

        if (count > 0 && scaleStat && ['wis', 'int', 'cha'].includes(scaleStat)) {
            maxFormula = `${count} + min(3, max(0, @abilities.${scaleStat}.mod))`;
        }

        itemData.system.uses = {
            value: count > 0 ? count : null,
            per: period,
            autoDeductChargesCost: count > 0 ? '1' : '',
            maxFormula: maxFormula,
            rechargeFormula: ''
        };
    }

    /**
     * Build a custom item from scratch (fallback method)
     * @param {Object} itemData - LLM generated item data
     * @returns {Object} Custom item data
     */
    buildCustomItem(itemData) {
        const systemData = this.buildSystemData(itemData);
        
        // Set equipment slot for PF1 system
        if (itemData.type === 'equipment') {
            systemData.slot = this.getEquipmentSlot(itemData.subType, itemData.name);
        }
        
        // Handle masterwork and enhancement following pf1-magic-item-gen pattern
        const isRequestedMasterwork = itemData.name && itemData.name.toLowerCase().includes('masterwork');
        const hasEnhancement = itemData.enhancement && itemData.enhancement > 0;
        const hasMagicalEffects = itemData.mechanical?.effects && itemData.mechanical.effects.trim() !== '';
        
        // Set masterwork status
        if (isRequestedMasterwork || hasEnhancement || hasMagicalEffects) {
            systemData.masterwork = true;
        }
        
        // Add enhancement bonus for weapons/armor
        if (hasEnhancement) {
            if (itemData.type === 'weapon') {
                systemData.enh = itemData.enhancement;
                systemData.masterwork = true;
                if (!systemData.material.addon.includes('magic')) {
                    systemData.material.addon.push('magic');
                }
            } else if (itemData.type === 'armor') {
                // Use proper PF1 armor enhancement path
                systemData.armor = systemData.armor || {};
                systemData.armor.enh = itemData.enhancement;
                systemData.masterwork = true;
                systemData.armor.material = systemData.armor.material || { addon: [] };
                if (!systemData.armor.material.addon.includes('magic')) {
                    systemData.armor.material.addon.push('magic');
                }
            }
        }
        
        if (itemData.type === 'armor') {
            delete systemData.held;
            delete systemData.hands;
        }

        const customItem = {
            name: itemData.name,
            type: this.mapItemType(itemData.type),
            img: this.getDefaultIcon(itemData.type, itemData.subType, itemData.name),
            system: systemData,
            flags: {
                [this.moduleId]: {
                    generated: true,
                    version: "1.0.0",
                    originalData: itemData
                }
            }
        };

        // Detect and apply special materials
        const detectedMaterial = this.detectMaterial(itemData);
        if (detectedMaterial) {
            applyMaterialToItem(customItem, detectedMaterial);
            // Update price with material cost
            const materialCost = calculateMaterialCost(detectedMaterial, customItem);
            customItem.system.price = (customItem.system.price || 0) + materialCost;
        }

        // Add bonuses and contextual effects
        this.addBonusesAndEffects(customItem, itemData);

        return customItem;
    }

    /**
     * Map generic item type to PF1 item type
     * @param {string} type - Generic item type
     * @returns {string} PF1 item type
     */
    mapItemType(type) {
        // Maps the LLM's item-type label to a valid PF1 DOCUMENT type. 'armor' and
        // 'shield' are not document types in PF1 — they are 'equipment' with
        // system.subType 'armor'/'shield' (set in buildSystemData).
        const typeMap = {
            'equipment': 'equipment',
            'weapon': 'weapon',
            'armor': 'equipment',
            'shield': 'equipment',
            'consumable': 'consumable',
            'loot': 'loot',
            'spell': 'spell'
        };

        return typeMap[type] || 'equipment';
    }

    /**
     * Get default icon for item type
     * @param {string} type - Item type
     * @param {string} subType - Item subtype
     * @returns {string} Icon path
     */
    getDefaultIcon(type, subType, itemName = '') {
        // Comprehensive PF1 system icon mapping using actual system icons
        const iconMap = {
            'weapon': {
                // Swords
                'longsword': 'systems/pf1/icons/items/weapons/longsword.png',
                'shortsword': 'systems/pf1/icons/items/weapons/sword-short.PNG',
                'greatsword': 'systems/pf1/icons/items/weapons/greatsword.PNG',
                'scimitar': 'systems/pf1/icons/items/weapons/scimitar.PNG',
                'rapier': 'systems/pf1/icons/items/weapons/rapier.PNG',
                'falchion': 'systems/pf1/icons/items/weapons/falchion.PNG',
                'katana': 'systems/pf1/icons/items/weapons/katana.png',
                'cutlass': 'systems/pf1/icons/items/weapons/cutlass.PNG',
                'bastard sword': 'systems/pf1/icons/items/weapons/sword-bastard.PNG',
                'two-bladed sword': 'systems/pf1/icons/items/weapons/sword-two-bladed.png',
                
                // Axes
                'greataxe': 'modules/folken-games-spacebone/art/images/icon_axe_simple.webp',
                'battleaxe': 'modules/folken-games-spacebone/art/images/icon_axe_simple.webp',
                'handaxe': 'modules/folken-games-spacebone/art/images/icon_axe_simple.webp',
                'throwing axe': 'modules/folken-games-spacebone/art/images/icon_axe_simple.webp',
                'dwarven waraxe': 'modules/folken-games-spacebone/art/images/icon_axe_simple.webp',
                
                // Hammers & Maces
                'warhammer': 'modules/folken-games-spacebone/art/images/icon_hammer_simple.webp',
                'light hammer': 'modules/folken-games-spacebone/art/images/icon_hammer_simple.webp',
                'heavy mace': 'modules/folken-games-spacebone/art/images/icon_hammer_simple.webp',
                'light mace': 'modules/folken-games-spacebone/art/images/icon_hammer_simple.webp',
                'morningstar': 'modules/folken-games-spacebone/art/images/icon_hammer_simple.webp',
                'club': 'systems/pf1/icons/items/weapons/club.PNG',
                'greatclub': 'systems/pf1/icons/items/weapons/greatclub.png',
                
                // Spears & Polearms
                'spear': 'modules/folken-games-spacebone/art/images/icon_spear_simple.webp',
                'longspear': 'modules/folken-games-spacebone/art/images/icon_spear_simple.webp',
                'shortspear': 'modules/folken-games-spacebone/art/images/icon_spear_simple.webp',
                'javelin': 'modules/folken-games-spacebone/art/images/icon_spear_simple.webp',
                'lance': 'modules/folken-games-spacebone/art/images/icon_spear_simple.webp',
                'trident': 'modules/folken-games-spacebone/art/images/icon_spear_simple.webp',
                'halberd': 'modules/folken-games-spacebone/art/images/icon_spear_simple.webp',
                'glaive': 'modules/folken-games-spacebone/art/images/icon_spear_simple.webp',
                
                // Bows & Ranged
                'longbow': 'systems/pf1/icons/items/weapons/longbow.PNG',
                'shortbow': 'systems/pf1/icons/items/weapons/shortbow.PNG',
                'heavy crossbow': 'systems/pf1/icons/items/weapons/crossbow-heavy.PNG',
                'light crossbow': 'systems/pf1/icons/items/weapons/crossbow-light.PNG',
                'hand crossbow': 'systems/pf1/icons/items/weapons/crossbow-hand.PNG',
                'sling': 'systems/pf1/icons/items/weapons/sling.png',
                
                // Daggers & Light Blades
                'dagger': 'modules/folken-games-spacebone/art/images/icon_dagger_simple.webp',
                'kukri': 'modules/folken-games-spacebone/art/images/icon_dagger_simple.webp',
                'punching dagger': 'modules/folken-games-spacebone/art/images/icon_dagger_simple.webp',
                
                // Exotic & Special
                'whip': 'systems/pf1/icons/items/weapons/whip.png',
                'net': 'systems/pf1/icons/items/weapons/net.png',
                'quarterstaff': 'systems/pf1/icons/items/weapons/quarterstaff.png',
                'scythe': 'systems/pf1/icons/items/weapons/scythe.PNG',
                'sickle': 'systems/pf1/icons/items/weapons/sickle.png',
                'kama': 'systems/pf1/icons/items/weapons/kama.png',
                'nunchaku': 'systems/pf1/icons/items/weapons/nunchaku.png',
                'sai': 'systems/pf1/icons/items/weapons/sai.png',
                
                // Flails
                'heavy flail': 'systems/pf1/icons/items/weapons/flail-heavy.png',
                'light flail': 'systems/pf1/icons/items/weapons/flail-light.PNG',
                'dire flail': 'systems/pf1/icons/items/weapons/flail-dire.png',
                
                // Picks
                'heavy pick': 'systems/pf1/icons/items/weapons/pick-heavy.png',
                'light pick': 'systems/pf1/icons/items/weapons/pick-light.PNG',
                
                // Siege Weapons & Cannons
                'siege': 'modules/folken-games-spacebone/art/images/icon_cannon_simple.webp',
                'cannon': 'modules/folken-games-spacebone/art/images/icon_cannon_simple.webp',
                'ballista': 'modules/folken-games-spacebone/art/images/icon_cannon_simple.webp',
                'catapult': 'modules/folken-games-spacebone/art/images/icon_cannon_simple.webp',
                'trebuchet': 'modules/folken-games-spacebone/art/images/icon_cannon_simple.webp',
                
                // Default weapon
                'default': 'modules/folken-games-spacebone/art/images/icon_sword_simple.webp'
            },
            
            'armor': {
                // Light Armor
                'padded': 'systems/pf1/icons/items/armor/padded.png',
                'leather': 'systems/pf1/icons/items/armor/leather.PNG',
                'studded leather': 'systems/pf1/icons/items/armor/studded-leather.PNG',
                'chain shirt': 'systems/pf1/icons/items/armor/chain-shirt.png',
                
                // Medium Armor
                'hide': 'systems/pf1/icons/items/armor/hide-armor.PNG',
                'scale mail': 'systems/pf1/icons/items/armor/scale-mail.png',
                'chainmail': 'systems/pf1/icons/items/armor/chain-mail.png',
                'breastplate': 'systems/pf1/icons/items/armor/breastplate.PNG',
                
                // Heavy Armor
                'splint mail': 'systems/pf1/icons/items/armor/splint-mail.png',
                'banded mail': 'systems/pf1/icons/items/armor/banded-mail.PNG',
                'half plate': 'systems/pf1/icons/items/armor/half-plate.png',
                'full plate': 'systems/pf1/icons/items/armor/fullplate.PNG',
                
                // Shields
                'buckler': 'systems/pf1/icons/items/armor/buckler.PNG',
                'light shield': 'systems/pf1/icons/items/armor/shield-light-wood.png',
                'light metal shield': 'systems/pf1/icons/items/armor/shield-light-metal.png',
                'light wooden shield': 'systems/pf1/icons/items/armor/shield-light-wood.png',
                'heavy shield': 'systems/pf1/icons/items/armor/shield-heavy-wood.png',
                'heavy metal shield': 'systems/pf1/icons/items/armor/shield-heavy-metal.png',
                'heavy wooden shield': 'systems/pf1/icons/items/armor/shield-heavy-wood.png',
                'heavy steel shield': 'systems/pf1/icons/items/armor/shield-heavy-metal.png',
                'tower shield': 'systems/pf1/icons/items/armor/shield-tower.PNG',
                
                // Default armor
                'default': 'modules/folken-games-spacebone/art/images/icon_armor_simple.webp'
            },
            
            'equipment': {
                // Wondrous Items
                'wondrous': 'systems/pf1/icons/items/inventory/bag-simple.jpg',
                'wondrous item': 'systems/pf1/icons/items/inventory/bag-simple.jpg',
                
                // Jewelry & Worn Items
                'ring': 'systems/pf1/icons/items/jewelry/ring-gold.jpg',
                'amulet': 'systems/pf1/icons/items/jewelry/amulet-blue.jpg',
                'necklace': 'systems/pf1/icons/items/jewelry/necklace-teeth.jpg',
                'pendant': 'systems/pf1/icons/items/jewelry/pendant-blue.jpg',
                'circlet': 'systems/pf1/icons/items/jewelry/ring-silver.jpg',
                'crown': 'systems/pf1/icons/items/jewelry/ring-gold.jpg',
                'tiara': 'systems/pf1/icons/items/jewelry/ring-silver.jpg',
                'diadem': 'systems/pf1/icons/items/jewelry/ring-gold.jpg',
                
                // Head Slot Items
                'headband': 'systems/pf1/icons/items/jewelry/ring-silver.jpg',
                'hat': 'systems/pf1/icons/items/equipment/helmet-steel.jpg',
                'cap': 'systems/pf1/icons/items/equipment/helmet-steel.jpg',
                'helm': 'systems/pf1/icons/items/equipment/helmet-steel.jpg',
                'hood': 'systems/pf1/icons/items/equipment/cloak-plain.jpg',
                'mask': 'systems/pf1/icons/items/equipment/helmet-steel.jpg',
                
                // Magic Items
                'rod': 'systems/pf1/icons/items/inventory/rod-star.jpg',
                'staff': 'systems/pf1/icons/items/inventory/staff-simple.jpg',
                'wand': 'systems/pf1/icons/items/inventory/wand-star.jpg',
                'orb': 'systems/pf1/icons/items/inventory/crystal-ball.jpg',
                'crystal': 'systems/pf1/icons/items/inventory/crystal-ball.jpg',
                'tome': 'systems/pf1/icons/items/inventory/book-red.jpg',
                'book': 'systems/pf1/icons/items/inventory/book-red.jpg',
                'manual': 'systems/pf1/icons/items/inventory/book-red.jpg',
                'scroll case': 'systems/pf1/icons/items/inventory/scroll-bound.jpg',
                
                // Clothing & Equipment
                'belt': 'systems/pf1/icons/items/equipment/belt-plain.jpg',
                'sash': 'systems/pf1/icons/items/equipment/belt-plain.jpg',
                'boots': 'systems/pf1/icons/items/equipment/boots-leather.jpg',
                'shoes': 'systems/pf1/icons/items/equipment/boots-leather.jpg',
                'slippers': 'systems/pf1/icons/items/equipment/boots-leather.jpg',
                'cloak': 'systems/pf1/icons/items/equipment/cloak-plain.jpg',
                'cape': 'systems/pf1/icons/items/equipment/cloak-plain.jpg',
                'mantle': 'systems/pf1/icons/items/equipment/cloak-plain.jpg',
                'robe': 'systems/pf1/icons/items/equipment/cloak-plain.jpg',
                'vest': 'systems/pf1/icons/items/equipment/cloak-plain.jpg',
                'gloves': 'systems/pf1/icons/items/equipment/gloves.jpg',
                'gauntlets': 'systems/pf1/icons/items/equipment/gloves.jpg',
                'bracers': 'systems/pf1/icons/items/equipment/bracers-leather.jpg',
                'armbands': 'systems/pf1/icons/items/equipment/bracers-leather.jpg',
                'helmet': 'systems/pf1/icons/items/equipment/helmet-steel.jpg',
                
                // Tools & Instruments
                'lens': 'systems/pf1/icons/items/inventory/crystal-ball.jpg',
                'goggles': 'systems/pf1/icons/items/equipment/helmet-steel.jpg',
                'glasses': 'systems/pf1/icons/items/equipment/helmet-steel.jpg',
                'instrument': 'systems/pf1/icons/items/inventory/lute.jpg',
                'horn': 'systems/pf1/icons/items/inventory/horn.jpg',
                'flute': 'systems/pf1/icons/items/inventory/lute.jpg',
                'harp': 'systems/pf1/icons/items/inventory/lute.jpg',
                'drum': 'systems/pf1/icons/items/inventory/lute.jpg',
                
                // Containers
                'bag': 'systems/pf1/icons/items/inventory/bag-simple.jpg',
                'pouch': 'systems/pf1/icons/items/inventory/bag-simple.jpg',
                'sack': 'systems/pf1/icons/items/inventory/bag-simple.jpg',
                'quiver': 'systems/pf1/icons/items/weapons/arrow.PNG',
                'case': 'systems/pf1/icons/items/inventory/scroll-bound.jpg',
                'chest': 'systems/pf1/icons/items/inventory/bag-simple.jpg',
                'box': 'systems/pf1/icons/items/inventory/bag-simple.jpg',
                
                // Default equipment
                'default': 'modules/folken-games-spacebone/art/images/icon_spacebone.webp'
            },
            
            'consumable': {
                'potion': 'modules/folken-games-spacebone/art/images/icon_potion_simple.webp',
                'scroll': 'modules/folken-games-spacebone/art/images/icon_scroll_simple.webp',
                'wand': 'systems/pf1/icons/items/inventory/wand-star.jpg',
                'default': 'modules/folken-games-spacebone/art/images/icon_potion_simple.webp'
            },
            
            'loot': {
                'gem': 'systems/pf1/icons/items/inventory/gem-01.jpg',
                'art': 'systems/pf1/icons/items/inventory/ornament-gold.jpg',
                'trade': 'systems/pf1/icons/items/inventory/ingot-steel.jpg',
                'ammo': 'modules/folken-games-spacebone/art/images/icon_ammunition_ammo_simple.webp',
                'default': 'modules/folken-games-spacebone/art/images/icon_ammunition_ammo_simple.webp'
            },
            
            'spell': {
                'default': 'modules/folken-games-spacebone/art/images/icon_spell_lightning_simple.webp'
            }
        };

        // Normalize subType for lookup
        const normalizedSubType = subType ? subType.toLowerCase() : '';
        const normalizedName = itemName ? itemName.toLowerCase() : '';
        
        // Try specific subtype first
        if (iconMap[type] && iconMap[type][normalizedSubType]) {
            return iconMap[type][normalizedSubType];
        }
        
        // Smart name matching - look for keywords in item name
        if (iconMap[type] && normalizedName) {
            for (const [keyword, iconPath] of Object.entries(iconMap[type])) {
                if (keyword !== 'default' && normalizedName.includes(keyword)) {
                    console.log(`Spacebone | Smart icon match: "${normalizedName}" contains "${keyword}" -> ${iconPath}`);
                    return iconPath;
                }
            }
        }
        
        // Additional smart matching for common patterns
        if (normalizedName) {
            // Circlets, crowns, and head items
            if (normalizedName.includes('circlet') || normalizedName.includes('crown') || 
                normalizedName.includes('tiara') || normalizedName.includes('diadem')) {
                return 'systems/pf1/icons/items/jewelry/ring-silver.jpg';
            }
            
            // Cloaks and outer garments
            if (normalizedName.includes('cloak') || normalizedName.includes('cape') || 
                normalizedName.includes('mantle') || normalizedName.includes('robe')) {
                return 'systems/pf1/icons/items/equipment/cloak-plain.jpg';
            }
            
            // Boots and footwear
            if (normalizedName.includes('boots') || normalizedName.includes('shoes') || 
                normalizedName.includes('slippers')) {
                return 'systems/pf1/icons/items/equipment/boots-leather.jpg';
            }
            
            // Gloves and hand items
            if (normalizedName.includes('gloves') || normalizedName.includes('gauntlets') || 
                normalizedName.includes('bracers')) {
                return 'systems/pf1/icons/items/equipment/gloves.jpg';
            }
            
            // Belts and waist items
            if (normalizedName.includes('belt') || normalizedName.includes('sash') || 
                normalizedName.includes('girdle')) {
                return 'systems/pf1/icons/items/equipment/belt-plain.jpg';
            }
            
            // Magic items
            if (normalizedName.includes('rod') || normalizedName.includes('staff') || 
                normalizedName.includes('wand')) {
                return iconMap.equipment.rod || 'systems/pf1/icons/items/inventory/rod-star.jpg';
            }
            
            // Books and tomes
            if (normalizedName.includes('book') || normalizedName.includes('tome') || 
                normalizedName.includes('manual') || normalizedName.includes('grimoire')) {
                return 'systems/pf1/icons/items/inventory/book-red.jpg';
            }
            
            // Orbs and crystals
            if (normalizedName.includes('orb') || normalizedName.includes('crystal') || 
                normalizedName.includes('sphere')) {
                return 'systems/pf1/icons/items/inventory/crystal-ball.jpg';
            }
        }
        
        // Fall back to type default, then global default
        if (iconMap[type] && iconMap[type]['default']) {
            return iconMap[type]['default'];
        }
        
        // Final fallback
        return 'modules/folken-games-spacebone/art/images/icon_spacebone.webp';
    }

    /**
     * Get the label to show when item is unidentified (per learnings: tattoo, augment, badge, card, cannon, siege ammo).
     * @param {Object} itemData - LLM item data
     * @param {Object} baseItem - Base item (for fallback name)
     * @returns {string} Generic label or item name
     */
    getUnidentifiedLabel(itemData, baseItem) {
        const sub = (itemData.subType || '').toLowerCase();
        const extra = (itemData.extraType || itemData.system?.extraType || '').toLowerCase();
        const name = (itemData.name || baseItem?.name || '').toLowerCase();
        if (sub === 'tattoo' || name.includes('tattoo')) return 'tattoo';
        if (sub === 'other' && (name.includes('augment') || name.includes('implant'))) return 'augment';
        if (name.includes('badge')) return 'badge';
        if (name.includes('card')) return 'card';
        if (itemData.type === 'weapon' && (sub === 'siege' || name.includes('cannon'))) return 'cannon';
        if (itemData.type === 'loot' && extra === 'siege') return 'cannonball';
        return baseItem?.name ?? itemData.name ?? 'item';
    }

    /**
     * Get appropriate equipment slot for PF1 system
     * @param {string} subType - Item subtype
     * @param {string} itemName - Item name for smart matching
     * @returns {string} PF1 equipment slot
     */
    getEquipmentSlot(subType, itemName = '') {
        const normalizedSubType = subType ? subType.toLowerCase() : '';
        const normalizedName = itemName ? itemName.toLowerCase() : '';
        
        // Direct subtype mapping
        const slotMap = {
            // Head slot items
            'headband': 'head',
            'circlet': 'head',
            'crown': 'head',
            'tiara': 'head',
            'diadem': 'head',
            'hat': 'head',
            'cap': 'head',
            'helm': 'head',
            'helmet': 'head',
            'hood': 'head',
            'mask': 'head',
            
            // Neck slot items
            'amulet': 'neck',
            'necklace': 'neck',
            'pendant': 'neck',
            'collar': 'neck',
            'torque': 'neck',
            
            // Ring slot items
            'ring': 'ring',
            
            // Body slot items (armor/robes)
            'robe': 'body',
            'vest': 'body',
            'shirt': 'body',
            'tunic': 'body',
            
            // Shoulders slot items
            'cloak': 'shoulders',
            'cape': 'shoulders',
            'mantle': 'shoulders',
            
            // Chest slot items
            'brooch': 'chest',
            'medallion': 'chest',
            
            // Belt slot items
            'belt': 'belt',
            'sash': 'belt',
            'girdle': 'belt',
            
            // Feet slot items
            'boots': 'feet',
            'shoes': 'feet',
            'slippers': 'feet',
            'sandals': 'feet',
            
            // Hands slot items
            'gloves': 'hands',
            'gauntlets': 'hands',
            'mitts': 'hands',
            
            // Wrists slot items
            'bracers': 'wrists',
            'armbands': 'wrists',
            'cuffs': 'wrists',
            'vambraces': 'wrists',
            
            // Slotless equipment (PF1 uses "slotless" per learnings)
            'wondrous': 'slotless',
            'wondrous item': 'slotless',
            'rod': 'slotless',
            'staff': 'slotless',
            'wand': 'slotless',
            'orb': 'slotless',
            'crystal': 'slotless',
            'tome': 'slotless',
            'book': 'slotless',
            'manual': 'slotless',
            'instrument': 'slotless',
            'lens': 'slotless',
            'other': 'slotless',
            'tattoo': 'slotless',
            'goggles': 'eyes',
            'glasses': 'eyes'
        };
        
        // Try direct subtype mapping first
        if (slotMap[normalizedSubType]) {
            return slotMap[normalizedSubType];
        }
        
        // Smart name matching for slot assignment
        if (normalizedName) {
            // Head slot detection
            if (normalizedName.includes('circlet') || normalizedName.includes('crown') || 
                normalizedName.includes('tiara') || normalizedName.includes('diadem') ||
                normalizedName.includes('headband') || normalizedName.includes('helmet') ||
                normalizedName.includes('hat') || normalizedName.includes('cap') ||
                normalizedName.includes('hood') || normalizedName.includes('mask')) {
                return 'head';
            }
            
            // Neck slot detection
            if (normalizedName.includes('amulet') || normalizedName.includes('necklace') || 
                normalizedName.includes('pendant') || normalizedName.includes('collar') ||
                normalizedName.includes('torque')) {
                return 'neck';
            }
            
            // Ring slot detection
            if (normalizedName.includes('ring')) {
                return 'ring';
            }
            
            // Shoulders slot detection
            if (normalizedName.includes('cloak') || normalizedName.includes('cape') || 
                normalizedName.includes('mantle')) {
                return 'shoulders';
            }
            
            // Belt slot detection
            if (normalizedName.includes('belt') || normalizedName.includes('sash') || 
                normalizedName.includes('girdle')) {
                return 'belt';
            }
            
            // Feet slot detection
            if (normalizedName.includes('boots') || normalizedName.includes('shoes') || 
                normalizedName.includes('slippers') || normalizedName.includes('sandals')) {
                return 'feet';
            }
            
            // Hands slot detection
            if (normalizedName.includes('gloves') || normalizedName.includes('gauntlets') || 
                normalizedName.includes('mitts')) {
                return 'hands';
            }
            
            // Wrists slot detection
            if (normalizedName.includes('bracers') || normalizedName.includes('armbands') || 
                normalizedName.includes('cuffs') || normalizedName.includes('vambraces')) {
                return 'wrists';
            }
            
            // Body slot detection
            if (normalizedName.includes('robe') || normalizedName.includes('vest') || 
                normalizedName.includes('shirt') || normalizedName.includes('tunic')) {
                return 'body';
            }
            
            // Eyes slot detection
            if (normalizedName.includes('goggles') || normalizedName.includes('glasses') || 
                normalizedName.includes('monocle') || normalizedName.includes('eyepatch')) {
                return 'eyes';
            }
            
            // Slotless items (badges, cards, implants, tattoos)
            if (normalizedName.includes('badge') || normalizedName.includes('card') || normalizedName.includes('tattoo') || normalizedName.includes('augment')) {
                return 'slotless';
            }
            if (normalizedName.includes('rod') || normalizedName.includes('staff') || 
                normalizedName.includes('wand') || normalizedName.includes('orb') ||
                normalizedName.includes('crystal') || normalizedName.includes('tome') ||
                normalizedName.includes('book') || normalizedName.includes('manual') ||
                normalizedName.includes('instrument') || normalizedName.includes('horn') ||
                normalizedName.includes('lens')) {
                return 'slotless';
            }
        }
        
        // Default to slotless for unknown equipment
        return 'slotless';
    }

    /**
     * Build PF1 system data from item data based on pf1-magic-item-gen structure
     * @param {Object} itemData - Raw item data
     * @returns {Object} PF1 system data
     */
    buildSystemData(itemData) {
        const systemData = {
            description: {
                value: this.formatDescription(itemData),
                chat: "",
                unidentified: ""
            },
            price: itemData.price || 0,
            weight: {
                value: itemData.weight || 0
            },
            identified: true,
            masterwork: itemData.masterwork || false,
            quantity: 1,
            hp: {
                max: 10,
                value: 10
            },
            hardness: 10,
            material: {
                normal: {
                    value: "",
                    custom: false
                },
                addon: []
            },
            unidentified: {
                name: itemData.name,
                price: itemData.price || 0
            }
        };

        // Add equipment-specific data (slot, subType, equipped for all equipment)
        if (itemData.type === 'equipment' || itemData.type === 'armor' || itemData.type === 'shield') {
            systemData.equipped = false;
            // PF1 requires system.subType to be the equipment CATEGORY ('armor'/'shield'/
            // 'wondrous'/'clothing'/'other'); the specific kind ("breastplate") belongs in
            // baseTypes, and the weight class in equipmentSubtype. A raw kind in subType
            // produces an item that crashes tooltips and cannot be dragged onto actors.
            // The LLM may label armor either as type 'armor', or as type 'equipment' with
            // the kind in subType — detect both.
            const kind = (itemData.subType || '').toLowerCase();
            const isArmorKind = itemData.type === 'armor' || itemData.type === 'shield' || this.isArmorOrShieldKind(kind);
            if (isArmorKind) {
                const armorInfo = this.getArmorInfo(kind);
                // LLM said 'shield' but the kind lookup didn't recognize it → still a shield
                const cat = (itemData.type === 'shield' && !armorInfo.type) ? 'shield'
                    : (armorInfo.type || 'light'); // light | medium | heavy | shield
                systemData.subType = cat === 'shield' ? 'shield' : 'armor';
                systemData.equipmentSubtype = cat === 'shield' ? this.getShieldSubtype(kind) : `${cat}Armor`;
                systemData.slot = cat === 'shield' ? 'shield' : 'armor';
                systemData.baseTypes = [this.titleCaseWords(itemData.subType || 'Armor')];
                systemData.armor = this.buildArmorData(itemData);
                systemData.spellFailure = armorInfo.arcaneSpellFailure || 0;
                if (itemData.enhancement) {
                    systemData.armor.enh = itemData.enhancement;
                }
            } else {
                // Non-armor equipment: clamp subType to a valid PF1 category
                const validCats = ['wondrous', 'clothing', 'other'];
                systemData.subType = validCats.includes(kind) ? kind : 'wondrous';
                systemData.slot = itemData.slot || 'slotless';
            }
        }

        // Add weapon-specific data
        if (itemData.type === 'weapon') {
            const weaponData = this.buildWeaponData(itemData);
            Object.assign(systemData, weaponData);
            
            // Add weapon actions
            systemData.actions = this.buildWeaponActions(itemData);
        }

        // Add consumable-specific data
        if (itemData.type === 'consumable') {
            systemData.consumableType = itemData.subType || 'potion';
            systemData.uses = this.buildUsesData(itemData);
        }

        // Add loot-specific data (ammo, siege ammo)
        if (itemData.type === 'loot') {
            systemData.subType = itemData.subType || 'ammo';
            systemData.extraType = itemData.extraType ?? (itemData.system?.extraType) ?? '';
            if (systemData.extraType === 'siege') {
                systemData.weight.value = itemData.weight ?? itemData.caliber ?? 9;
                systemData.tags = Array.isArray(itemData.tags) ? itemData.tags : (itemData.ammoWeight != null ? [`ammo-weight:${itemData.ammoWeight}`] : []);
                systemData.unidentified.name = 'cannonball';
            }
        }

        // Add activation data
        if (itemData.activation) {
            systemData.activation = this.buildActivationData(itemData.activation);
        }

        // Add changes (mechanical effects)
        if (itemData.changes && itemData.changes.length > 0) {
            systemData.changes = this.buildChangesData(itemData.changes);
        }

        // Add context notes
        if (itemData.contextNotes && itemData.contextNotes.length > 0) {
            systemData.contextNotes = this.buildContextNotes(itemData.contextNotes);
        }

        // Add magic item data
        if (itemData.casterLevel) {
            systemData.cl = itemData.casterLevel;
            systemData.aura = {
                school: this.extractAuraSchool(itemData.aura),
                strength: this.extractAuraStrength(itemData.aura),
                custom: false
            };
            
            // Mark as magical
            systemData.material.addon.push('magic');
        }

        // Add creation requirements and costs
        if (itemData.requirements) {
            systemData.requirements = itemData.requirements;
        }

        if (itemData.creationCost) {
            systemData.creationCost = itemData.creationCost;
        }

        // Add size data
        systemData.size = itemData.size || 'med';

        return systemData;
    }

    /**
     * Format item description with proper HTML
     * @param {Object} itemData - Item data
     * @returns {string} Formatted description
     */
    formatDescription(itemData) {
        let description = `<p>${itemData.description}</p>`;

        // Spell casting block (fields only spells carry)
        if (itemData.type === 'spell') {
            const rows = [
                itemData.classes ? `<strong>Level:</strong> ${itemData.classes}` : null,
                itemData.castTime ? `<strong>Casting Time:</strong> ${itemData.castTime}` : null,
                itemData.components ? `<strong>Components:</strong> ${itemData.components}` : null,
                itemData.spellRange ? `<strong>Range:</strong> ${itemData.spellRange}` : null,
                itemData.duration ? `<strong>Duration:</strong> ${itemData.duration}` : null,
                itemData.save ? `<strong>Saving Throw:</strong> ${itemData.save}` : null,
                itemData.sr != null ? `<strong>Spell Resistance:</strong> ${itemData.sr ? 'yes' : 'no'}` : null,
            ].filter(Boolean);
            if (rows.length) description += `<p>${rows.join('<br>')}</p>`;
            if (itemData.mechanical?.effects) {
                description += `<p>${itemData.mechanical.effects}</p>`;
            }
        }

        // Add aura information
        if (itemData.aura) {
            description += `<p><strong>Aura:</strong> ${itemData.aura}</p>`;
        }

        // Add caster level
        if (itemData.casterLevel) {
            description += `<p><strong>Caster Level:</strong> ${itemData.casterLevel}</p>`;
        }

        // Add requirements
        if (itemData.requirements) {
            description += `<p><strong>Requirements:</strong> ${itemData.requirements}</p>`;
        }

        // Add creation cost
        if (itemData.creationCost) {
            description += `<p><strong>Creation Cost:</strong> ${itemData.creationCost} gp</p>`;
        }

        return description;
    }

    /**
     * Build armor data for equipment, matching PF1's real schema:
     * armor: { value, dex, acp, enh, material } — ACP is stored POSITIVE, and arcane
     * spell failure lives at system.spellFailure (top level), not inside armor.
     * @param {Object} itemData - Item data
     * @returns {Object} Armor data
     */
    buildArmorData(itemData) {
        const kind = (itemData.subType || '').toLowerCase();
        const armorInfo = this.getArmorInfo(kind);

        // Base material heuristic (real PF1 items carry one: breastplate=steel, hide=leather…)
        let baseMaterial = 'steel';
        if (/leather|hide|padded/.test(kind)) baseMaterial = 'leather';
        else if (/wood/.test(kind)) baseMaterial = 'wood';

        return {
            value: armorInfo.value || 0,
            dex: armorInfo.maxDex ?? null,
            acp: Math.abs(armorInfo.armorCheckPenalty || 0),
            enh: 0,
            material: {
                base: { value: baseMaterial, custom: false },
                normal: { value: '', custom: false },
                addon: []
            }
        };
    }

    /**
     * True when the given kind names a known armor or shield — catches armor the LLM
     * labeled as type 'equipment' with the kind in subType (e.g. "breastplate").
     * @param {string} kind - lowercased subType from the LLM
     * @returns {boolean}
     */
    isArmorOrShieldKind(kind) {
        if (!kind) return false;
        const known = [
            'padded', 'leather', 'studded leather', 'chain shirt',
            'hide', 'scale mail', 'chainmail', 'breastplate',
            'splint mail', 'banded mail', 'half plate', 'full plate',
            'buckler', 'light shield', 'light metal shield', 'light wooden shield',
            'heavy shield', 'heavy metal shield', 'heavy wooden shield', 'heavy steel shield',
            'tower shield'
        ];
        if (known.includes(kind)) return true;
        return /\b(armor|mail|plate|shield|buckler)\b/.test(kind);
    }

    /**
     * Map a shield kind to PF1's equipmentSubtype for shields.
     * @param {string} kind - lowercased subType
     * @returns {string} lightShield | heavyShield | towerShield | other
     */
    getShieldSubtype(kind) {
        const k = kind || '';
        if (k.includes('tower')) return 'towerShield';
        if (k.includes('buckler')) return 'other';
        if (k.includes('light')) return 'lightShield';
        return 'heavyShield';
    }

    /**
     * Title-case each word ("studded leather" → "Studded Leather") for baseTypes.
     * @param {string} s
     * @returns {string}
     */
    titleCaseWords(s) {
        return String(s || '').replace(/\w\S*/g, t => t.charAt(0).toUpperCase() + t.slice(1).toLowerCase());
    }

    /**
     * Build weapon-specific system data
     * @param {Object} itemData - Raw item data
     * @returns {Object} Weapon system data
     */
    buildWeaponData(itemData) {
        const weaponInfo = this.getWeaponInfo(itemData.subType);
        const isCannon = weaponInfo.baseType === 'Cannon';
        const data = {
            weaponSubtype: weaponInfo.category || 'melee',
            proficient: true,
            held: weaponInfo.hands === 2 ? '2h' : (weaponInfo.hands === 1.5 ? '1h' : '1h'),
            hands: weaponInfo.hands || 1,
            subType: isCannon ? 'siege' : (weaponInfo.proficiency || 'martial'),
            baseTypes: [weaponInfo.baseType || itemData.subType],
            weaponGroups: weaponInfo.groups || [],
            enh: itemData.enhancement || 0,
            material: {
                base: { value: "steel", custom: false },
                normal: { value: "", custom: false },
                addon: itemData.enhancement > 0 ? ["magic"] : []
            }
        };
        if (isCannon) {
            data.ammo = { type: 'siege' };
            data.tags = ['reload:3'];
        }
        return data;
    }

    /**
     * Build weapon actions (attack mechanics)
     * @param {Object} itemData - Raw item data
     * @returns {Array} Weapon actions array
     */
    buildWeaponActions(itemData) {
        const weaponInfo = this.getWeaponInfo(itemData.subType);
        const actionType = weaponInfo.actionType || "mwak";
        return [{
            _id: this.generateActionId(),
            ability: {
                attack: "_default",
                critMult: weaponInfo.critMult || 2,
                damage: "str"
            },
            actionType,
            activation: {
                type: "attack",
                unchained: { type: "attack" }
            },
            damage: {
                parts: [{
                    formula: `sizeRoll(${weaponInfo.damage.dice}, ${weaponInfo.damage.sides}, @size)`,
                    types: [weaponInfo.damageType || "slashing"]
                }]
            },
            duration: { units: "inst" },
            extraAttacks: { type: "standard" },
            name: "Attack",
            range: {
                units: weaponInfo.range || "melee",
                value: weaponInfo.rangeValue || "0"
            }
        }];
    }

    /**
     * Get weapon mechanical information
     * @param {string} weaponType - Weapon type/subtype
     * @returns {Object} Weapon mechanics data
     */
    getWeaponInfo(weaponType) {
        const weaponData = {
            // Two-Handed Weapons
            'greataxe': {
                damage: { dice: 1, sides: 12 },
                critMult: 3,
                damageType: 'slashing',
                hands: 2,
                category: '2h',
                proficiency: 'martial',
                baseType: 'Greataxe',
                groups: ['axes']
            },
            'greatsword': {
                damage: { dice: 2, sides: 6 },
                critMult: 2,
                damageType: 'slashing',
                hands: 2,
                category: '2h',
                proficiency: 'martial',
                baseType: 'Greatsword',
                groups: ['heavy blades']
            },
            'greatclub': {
                damage: { dice: 1, sides: 10 },
                critMult: 2,
                damageType: 'bludgeoning',
                hands: 2,
                category: '2h',
                proficiency: 'martial',
                baseType: 'Greatclub',
                groups: ['clubs']
            },
            
            // One-Handed Weapons
            'longsword': {
                damage: { dice: 1, sides: 8 },
                critMult: 2,
                damageType: 'slashing',
                hands: 1,
                category: 'melee',
                proficiency: 'martial',
                baseType: 'Longsword',
                groups: ['heavy blades']
            },
            'battleaxe': {
                damage: { dice: 1, sides: 8 },
                critMult: 3,
                damageType: 'slashing',
                hands: 1,
                category: 'melee',
                proficiency: 'martial',
                baseType: 'Battleaxe',
                groups: ['axes']
            },
            'scimitar': {
                damage: { dice: 1, sides: 6 },
                critMult: 2,
                damageType: 'slashing',
                hands: 1,
                category: 'melee',
                proficiency: 'martial',
                baseType: 'Scimitar',
                groups: ['heavy blades']
            },
            'rapier': {
                damage: { dice: 1, sides: 6 },
                critMult: 2,
                damageType: 'piercing',
                hands: 1,
                category: 'melee',
                proficiency: 'martial',
                baseType: 'Rapier',
                groups: ['light blades']
            },
            'warhammer': {
                damage: { dice: 1, sides: 8 },
                critMult: 3,
                damageType: 'bludgeoning',
                hands: 1,
                category: 'melee',
                proficiency: 'martial',
                baseType: 'Warhammer',
                groups: ['hammers']
            },
            
            // Light Weapons
            'dagger': {
                damage: { dice: 1, sides: 4 },
                critMult: 2,
                damageType: 'piercing',
                hands: 1,
                category: 'light',
                proficiency: 'simple',
                baseType: 'Dagger',
                groups: ['light blades']
            },
            'shortsword': {
                damage: { dice: 1, sides: 6 },
                critMult: 2,
                damageType: 'piercing',
                hands: 1,
                category: 'light',
                proficiency: 'martial',
                baseType: 'Short sword',
                groups: ['light blades']
            },
            
            // Ranged Weapons
            'longbow': {
                damage: { dice: 1, sides: 8 },
                critMult: 3,
                damageType: 'piercing',
                hands: 2,
                category: 'ranged',
                proficiency: 'martial',
                baseType: 'Longbow',
                groups: ['bows'],
                range: 'ft',
                rangeValue: '100'
            },
            'shortbow': {
                damage: { dice: 1, sides: 6 },
                critMult: 3,
                damageType: 'piercing',
                hands: 2,
                category: 'ranged',
                proficiency: 'martial',
                baseType: 'Shortbow',
                groups: ['bows'],
                range: 'ft',
                rangeValue: '60'
            },
            // Siege / cannon (ship-combat; baseType Cannon, ammo siege)
            'siege': {
                damage: { dice: 4, sides: 6 },
                critMult: 2,
                damageType: 'bludgeoning',
                hands: 1,
                category: 'direct',
                proficiency: 'martial',
                baseType: 'Cannon',
                groups: [],
                range: 'ft',
                rangeValue: '200',
                actionType: 'rwak'
            },
            'cannon': {
                damage: { dice: 4, sides: 6 },
                critMult: 2,
                damageType: 'bludgeoning',
                hands: 1,
                category: 'direct',
                proficiency: 'martial',
                baseType: 'Cannon',
                groups: [],
                range: 'ft',
                rangeValue: '200',
                actionType: 'rwak'
            }
        };

        // Normalize the weapon type for lookup
        const normalizedType = weaponType.toLowerCase();
        
        // Return specific weapon data or default to longsword-like stats
        return weaponData[normalizedType] || {
            damage: { dice: 1, sides: 8 },
            critMult: 2,
            damageType: 'slashing',
            hands: 1,
            category: 'melee',
            proficiency: 'martial',
            baseType: weaponType,
            groups: []
        };
    }

    /**
     * Get armor mechanical information
     * @param {string} armorType - Armor type/subtype
     * @returns {Object} Armor mechanics data
     */
    getArmorInfo(armorType) {
        const armorData = {
            // Light Armor
            'padded': {
                value: 1,
                maxDex: 8,
                armorCheckPenalty: 0,
                arcaneSpellFailure: 5,
                type: 'light'
            },
            'leather': {
                value: 2,
                maxDex: 6,
                armorCheckPenalty: 0,
                arcaneSpellFailure: 10,
                type: 'light'
            },
            'studded leather': {
                value: 3,
                maxDex: 5,
                armorCheckPenalty: -1,
                arcaneSpellFailure: 15,
                type: 'light'
            },
            'chain shirt': {
                value: 4,
                maxDex: 4,
                armorCheckPenalty: -2,
                arcaneSpellFailure: 20,
                type: 'light'
            },
            
            // Medium Armor
            'hide': {
                value: 3,
                maxDex: 4,
                armorCheckPenalty: -3,
                arcaneSpellFailure: 20,
                type: 'medium'
            },
            'scale mail': {
                value: 4,
                maxDex: 3,
                armorCheckPenalty: -4,
                arcaneSpellFailure: 25,
                type: 'medium'
            },
            'chainmail': {
                value: 5,
                maxDex: 2,
                armorCheckPenalty: -5,
                arcaneSpellFailure: 30,
                type: 'medium'
            },
            'breastplate': {
                value: 5,
                maxDex: 3,
                armorCheckPenalty: -4,
                arcaneSpellFailure: 25,
                type: 'medium'
            },
            
            // Heavy Armor
            'splint mail': {
                value: 6,
                maxDex: 0,
                armorCheckPenalty: -7,
                arcaneSpellFailure: 40,
                type: 'heavy'
            },
            'banded mail': {
                value: 6,
                maxDex: 1,
                armorCheckPenalty: -6,
                arcaneSpellFailure: 35,
                type: 'heavy'
            },
            'half plate': {
                value: 7,
                maxDex: 0,
                armorCheckPenalty: -7,
                arcaneSpellFailure: 40,
                type: 'heavy'
            },
            'full plate': {
                value: 8,
                maxDex: 1,
                armorCheckPenalty: -6,
                arcaneSpellFailure: 35,
                type: 'heavy'
            },
            
            // Shields
            'buckler': {
                value: 1,
                maxDex: null,
                armorCheckPenalty: -1,
                arcaneSpellFailure: 5,
                type: 'shield'
            },
            'light shield': {
                value: 1,
                maxDex: null,
                armorCheckPenalty: -1,
                arcaneSpellFailure: 5,
                type: 'shield'
            },
            'light metal shield': {
                value: 1,
                maxDex: null,
                armorCheckPenalty: -1,
                arcaneSpellFailure: 5,
                type: 'shield'
            },
            'light wooden shield': {
                value: 1,
                maxDex: null,
                armorCheckPenalty: -1,
                arcaneSpellFailure: 5,
                type: 'shield'
            },
            'heavy shield': {
                value: 2,
                maxDex: null,
                armorCheckPenalty: -2,
                arcaneSpellFailure: 15,
                type: 'shield'
            },
            'heavy metal shield': {
                value: 2,
                maxDex: null,
                armorCheckPenalty: -2,
                arcaneSpellFailure: 15,
                type: 'shield'
            },
            'heavy wooden shield': {
                value: 2,
                maxDex: null,
                armorCheckPenalty: -2,
                arcaneSpellFailure: 15,
                type: 'shield'
            },
            'heavy steel shield': {
                value: 2,
                maxDex: null,
                armorCheckPenalty: -2,
                arcaneSpellFailure: 15,
                type: 'shield'
            },
            'tower shield': {
                value: 4,
                maxDex: 2,
                armorCheckPenalty: -10,
                arcaneSpellFailure: 50,
                type: 'shield'
            }
        };

        // Normalize the armor type for lookup
        const normalizedType = armorType ? armorType.toLowerCase() : '';
        
        // Return specific armor data or default to chain shirt stats
        return armorData[normalizedType] || {
            value: 4,
            maxDex: 4,
            armorCheckPenalty: -2,
            arcaneSpellFailure: 20,
            type: 'light'
        };
    }

    /**
     * Generate a unique action ID
     * @returns {string} Random action ID
     */
    generateActionId() {
        return Math.random().toString(36).substring(2, 18);
    }

    /**
     * Build activation data
     * @param {Object} activation - Activation data
     * @returns {Object} PF1 activation data
     */
    buildActivationData(activation) {
        return {
            cost: activation.cost || 1,
            type: activation.type || 'standard',
            condition: activation.condition || ''
        };
    }

    /**
     * Build uses data for consumables (PF1 shape from live items).
     * @param {Object} itemData - Item data
     * @returns {Object} PF1 uses data (value, per, autoDeductChargesCost, maxFormula, rechargeFormula, etc.)
     */
    buildUsesData(itemData) {
        const empty = {
            value: null,
            per: '',
            autoDeductChargesCost: '',
            maxFormula: '',
            rechargeFormula: '',
            pricePerUse: 0
        };
        if (!itemData.uses) return empty;
        const u = itemData.uses;
        const max = u.max ?? u.value ?? 0;
        return {
            value: u.value ?? max,
            max: max,
            per: u.per != null ? String(u.per) : '',
            autoDeductChargesCost: u.autoDeductChargesCost != null ? String(u.autoDeductChargesCost) : (max ? '1' : ''),
            maxFormula: u.maxFormula != null ? String(u.maxFormula) : '',
            rechargeFormula: u.rechargeFormula != null ? String(u.rechargeFormula) : '',
            pricePerUse: u.pricePerUse ?? 0,
            autoDeductCharges: !!u.autoDeductCharges || (max > 0 && u.autoDeductCharges !== false)
        };
    }

    /**
     * Build changes data for mechanical effects (PF1 shape from live items).
     * Supports multiple entries per item (no single-change limit; merge preserves all).
     * PF1 expects: _id, formula, target, type (modifier type), operator "add", priority, value.
     * @param {Array} changes - Changes array (formula, target, modifier/type, priority)
     * @returns {Array} PF1 changes data
     */
    buildChangesData(changes) {
        return changes.map(change => ({
            _id: change._id || this.generateRandomId(),
            formula: String(change.formula ?? "0").trim(),
            target: normalizeChangeTarget(change.target || change.subTarget || "misc"),
            type: normalizeModifierType(change.modifier || change.type || "untyped"),
            operator: "add",
            priority: Number(change.priority) || 0,
            value: 0
        }));
    }

    /**
     * Build context notes. Supports multiple entries per item (no single-note limit).
     * @param {Array} notes - Context notes array
     * @returns {Array} PF1 context notes
     */
    buildContextNotes(notes) {
        return notes.map(note => ({
            text: note.text || "",
            target: note.target || "misc"
        }));
    }

    /**
     * Extract aura school from aura string
     * @param {string} aura - Aura string
     * @returns {string} School name
     */
    extractAuraSchool(aura) {
        if (!aura) return '';
        const lowerAura = aura.toLowerCase();
        if (lowerAura.includes('misc')) return 'misc';
        const schoolMap = {
            'abjuration': 'abj',
            'conjuration': 'con',
            'divination': 'div',
            'enchantment': 'enc',
            'evocation': 'evo',
            'illusion': 'ill',
            'necromancy': 'nec',
            'transmutation': 'trs'
        };
        for (const [fullName, abbreviation] of Object.entries(schoolMap)) {
            if (lowerAura.includes(fullName)) {
                return abbreviation;
            }
        }
        return '';
    }

    /**
     * Extract aura strength from aura string
     * @param {string} aura - Aura string
     * @returns {string} Strength level
     */
    extractAuraStrength(aura) {
        if (!aura) return '';
        
        const strengths = ['faint', 'moderate', 'strong', 'overwhelming'];
        const lowerAura = aura.toLowerCase();
        return strengths.find(strength => lowerAura.includes(strength)) || 'moderate';
    }

    /**
     * Validate item data before creation
     * @param {Object} itemData - Item data to validate
     * @throws {Error} If validation fails
     */
    /**
     * PF1 v11 stores these item trait fields as BARE ARRAYS. v10-era exports
     * (and some compendium clones) carry object shapes instead — {base:[...]},
     * {value:[...], custom:"a;b"}, {standard:[...]} — which PF1's prepareData
     * leaves untouched, so the item LOOKS fine and only detonates when its
     * sheet opens ("a.standard is not iterable"). Same late-detonating bug
     * class as our armor-subType crash. Flatten every known trait field to a
     * bare string array. (Technique from pf1e_random_char_generator's
     * normalization pass — the exact field list is theirs.)
     */
    normalizeTraitArrays(itemData) {
        const TRAIT_FIELDS = [
            'weaponGroups', 'weaponProf', 'armorProf', 'languages',
            'descriptors', 'subschool', 'creatureTypes', 'creatureSubtypes',
        ];
        const sys = itemData?.system;
        if (!sys) return itemData;
        for (const f of TRAIT_FIELDS) {
            const v = sys[f];
            if (v == null || Array.isArray(v)) continue;
            if (typeof v === 'object') {
                const out = [];
                for (const key of ['base', 'value', 'standard']) {
                    if (Array.isArray(v[key])) out.push(...v[key]);
                }
                if (typeof v.custom === 'string' && v.custom.trim()) {
                    out.push(...v.custom.split(';').map(s => s.trim()).filter(Boolean));
                } else if (Array.isArray(v.custom)) {
                    out.push(...v.custom);
                }
                sys[f] = [...new Set(out)];
            } else if (typeof v === 'string') {
                sys[f] = v.trim() ? [v.trim()] : [];
            }
        }
        return itemData;
    }

    validateItemData(itemData) {
        if (!itemData.name) {
            throw new Error('Item name is required');
        }

        if (!itemData.type) {
            throw new Error('Item type is required');
        }

        if (!itemData.system) {
            throw new Error('Item system data is required');
        }

        // Validate price
        if (itemData.system.price < 0) {
            throw new Error('Item price cannot be negative');
        }

        // Validate weight (PF1 uses { value: N })
        const w = itemData.system.weight;
        const weightVal = typeof w === 'object' && w && 'value' in w ? w.value : w;
        if (typeof weightVal === 'number' && weightVal < 0) {
            throw new Error('Item weight cannot be negative');
        }

        // Ensure non-armor items never have armor AC (e.g. value 4 on wondrous/rings)
        const isArmor = itemData.type === 'armor';
        if (!isArmor && itemData.system.armor) {
            delete itemData.system.armor;
            if (game.settings.get(this.moduleId, 'debugMode')) {
                console.log('Spacebone | Stripped armor data from non-armor item:', itemData.name);
            }
        }
    }

    /**
     * Get the appropriate action name for consumables
     * @param {string} subType - Consumable subtype (potion, scroll, wand)
     * @returns {string} Action name
     */
    getConsumableActionName(subType) {
        switch (subType) {
            case 'potion':
                return 'Drink';
            case 'scroll':
                return 'Read';
            case 'wand':
                return 'Use';
            default:
                return 'Use';
        }
    }

    /**
     * Setup uses data for consumables
     * @param {Object} itemData - Item data
     * @param {Object} llmData - LLM data
     */
    setupConsumableUses(itemData, llmData) {
        if (!itemData.system.uses) {
            itemData.system.uses = {};
        }

        switch (llmData.subType) {
            case 'potion':
                itemData.system.uses = {
                    value: null,
                    per: 'single',
                    autoDeductChargesCost: '',
                    maxFormula: '',
                    rechargeFormula: '',
                    pricePerUse: 0
                };
                break;
            case 'scroll':
                itemData.system.uses = {
                    value: null,
                    per: 'single',
                    autoDeductChargesCost: '',
                    maxFormula: '',
                    rechargeFormula: '',
                    pricePerUse: 0
                };
                break;
            case 'wand':
                itemData.system.uses = {
                    value: 50,
                    per: 'charges',
                    autoDeductChargesCost: '',
                    maxFormula: '50',
                    rechargeFormula: '',
                    pricePerUse: Math.floor((llmData.price || 0) / 50),
                    max: 50
                };
                break;
            default:
                itemData.system.uses = {
                    value: 1,
                    per: 'single',
                    autoDeductChargesCost: '',
                    maxFormula: '1',
                    rechargeFormula: '',
                    pricePerUse: 0
                };
        }

        // Set subtype for consumables
        itemData.system.subType = llmData.subType || 'potion';
    }
}
