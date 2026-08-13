/**
 * UI Components for Spacebone Item Creator
 * Provides the user interface for item creation
 * 
 * @author Folken Games
 * @version 1.0.0
 */

import { ArtGenerator } from '../api/art-generator.js';
import { SfxGenerator } from '../api/sfx-generator.js';
import { ReviewDialog } from './review-dialog.js';
import { SpaceboneProgress } from './progress-bar.js';

export class SpaceboneUI {
    constructor() {
        this.moduleId = 'folken-games-spacebone';
        this.isDialogOpen = false;
        this.weaponsByType = {};
        this.armorsByType = {};
        this._activeTab = 'npc';
        this._dialogHtml = null;
    }

    /**
     * Add the actor creator button to the actors sidebar
     * @param {Application} app - The ActorDirectory application
     * @param {jQuery} html - The rendered HTML
     */
    addActorCreatorButton(app, html) {
        // Only show for GMs
        if (!game.user.isGM) return;

        // Show in both PF1 and PF2e
        const systemId = game.system?.id;
        if (systemId !== 'pf1' && systemId !== 'pf2e') return;

        // Handle both v13+ (raw DOM) and legacy (jQuery) - match item directory pattern
        if (game.release.generation >= 13) {
            // For v13+, html is a raw DOM element
            const footer = html.querySelector('.directory-footer');
            if (!footer) {
                console.warn('Spacebone | Could not find .directory-footer in ActorDirectory');
                return;
            }

            // Check if button already exists
            if (footer.querySelector('#spaceboneActorButton')) return;
            
            const section = document.createElement('section');
            footer.append(section);
            section.classList.add('spacebone-generator', 'button-div');
            
            const spaceboneButton = document.createElement('button');
            spaceboneButton.type = 'button';
            spaceboneButton.classList.add('create-entity', 'spaceboneButton');
            spaceboneButton.id = 'spaceboneActorButton';
            section.append(spaceboneButton);
            spaceboneButton.addEventListener('click', () => this.openActorCreatorDialog());
            const icon = document.createElement('i');
            icon.classList.add('fas', 'fa-skull'); // Skull icon for Spacebone!
            spaceboneButton.appendChild(icon);
            const innerText = document.createTextNode('Spacebone');
            spaceboneButton.appendChild(innerText);
        }
        else {
            // For legacy versions, html is a jQuery object
            if (html.find('#spaceboneActorButton').length > 0) return;
            
            const spaceboneButton = $("<button id='spaceboneActorButton' class='create-entity spaceboneButton'><i class='fas fa-skull'></i>Spacebone</button>");
            html.find(".directory-footer").append(spaceboneButton);
            spaceboneButton.click(() => this.openActorCreatorDialog());
        }
    }

    /**
     * Open the actor creator dialog (tabbed: Create NPC, Clone Actor, Create Ship)
     */
    /**
     * "Create Gang" — one prompt in, 2-4 varied gang members out
     * (see docs/TOBIAS-NPC-CONVENTIONS.md, Target UX).
     */
    async openGangCreatorDialog() {
        if (!this.isAPIConfigured()) {
            ui.notifications.warn('Please configure your LLM API settings in module settings first.');
            return;
        }
        const content = `
          <div class="spacebone-gang-dialog">
            <div class="form-group">
              <label for="sb-gang-prompt"><b>Describe the gang</b> (who they are, where, how they fight)</label>
              <textarea id="sb-gang-prompt" rows="4" style="width:100%;"
                placeholder="e.g. a gang of ruffians from Port Peril who rob visiting pirates in dark alleys — street thugs, not sailors"></textarea>
            </div>
            <div style="display:flex;gap:.75rem;">
              <div class="form-group"><label>Members</label>
                <select id="sb-gang-count"><option>2</option><option selected>3</option><option>4</option></select>
              </div>
              <div class="form-group"><label>Min level</label>
                <input type="number" id="sb-gang-min" value="7" min="1" max="20" style="width:4em;"/></div>
              <div class="form-group"><label>Max level</label>
                <input type="number" id="sb-gang-max" value="10" min="1" max="20" style="width:4em;"/></div>
            </div>
            <p class="notes" style="opacity:.8;">Members are cloned from your nearest existing NPCs (keeping custom skills, gear sounds and template classes) and re-themed. Art is generated per member when AI art is enabled.</p>
            <p id="sb-gang-status" style="display:none;font-style:italic;"></p>
          </div>`;
        new Dialog({
            title: 'Spacebone — Create Gang',
            content,
            buttons: {
                create: {
                    icon: '<i class="fas fa-users"></i>', label: 'Create Gang',
                    callback: async (html) => {
                        const spec = {
                            prompt: html.find('#sb-gang-prompt').val().trim(),
                            count: Number(html.find('#sb-gang-count').val()),
                            minLevel: Number(html.find('#sb-gang-min').val()) || 1,
                            maxLevel: Number(html.find('#sb-gang-max').val()) || 20,
                        };
                        if (!spec.prompt) { ui.notifications.warn('Describe the gang first.'); return; }
                        ui.notifications.info('Generating gang — this takes a minute (LLM + art per member)…');
                        const PHASE_LABELS = { generating: 'writing the character', building: 'building the actor', art: 'painting the portrait' };
                        SpaceboneProgress.show('Spacebone: generating gang…');
                        try {
                            const res = await globalThis.Spacebone.createGang(spec, (i, phase) => {
                                console.log(`Spacebone Gang | member ${i + 1}: ${phase}`);
                                SpaceboneProgress.update(`Spacebone gang: member ${i + 1} of ${spec.count} — ${PHASE_LABELS[phase] ?? phase}…`);
                            });
                            if (res?.members?.length) {
                                ui.notifications.info(`Gang created: ${res.members.length} member(s) in folder "${res.folder?.name}".`);
                                if (res.notes?.length) console.log('Spacebone Gang | notes:\n' + res.notes.join('\n'));
                            } else {
                                ui.notifications.error('Gang creation produced no members — see console.');
                            }
                        } catch (e) {
                            console.error('Spacebone Gang | failed', e);
                            ui.notifications.error(`Gang creation failed: ${e.message}`);
                        } finally {
                            SpaceboneProgress.hide();
                        }
                    },
                },
                cancel: { icon: '<i class="fas fa-times"></i>', label: 'Cancel' },
            },
            default: 'create',
        }, { width: 520 }).render(true);
    }

    async openActorCreatorDialog() {
        if (this.isDialogOpen) return;

        if (!this.isAPIConfigured()) {
            ui.notifications.warn('Please configure your LLM API settings in module settings first.');
            return;
        }

        this.isDialogOpen = true;
        const hasShipCombat = game.modules.get('ship-combat-pf1')?.active ?? false;

        const dialog = new Dialog({
            title: 'Spacebone AI Creator',
            content: await this.getActorDialogHTML(hasShipCombat),
            buttons: {
                create: {
                    icon: '<i class="fas fa-magic"></i>',
                    label: 'Create',
                    callback: (html) => this.handleTabbedCreation(html)
                },
                cancel: {
                    icon: '<i class="fas fa-times"></i>',
                    label: 'Cancel',
                    callback: () => this.isDialogOpen = false
                }
            },
            default: 'create',
            close: () => this.isDialogOpen = false,
            render: (html) => this.enhanceActorDialog(html, hasShipCombat)
        }, {
            width: 740,
            height: 620,
            resizable: true,
            classes: ['spacebone-dialog']
        });

        dialog.render(true);
    }

    /**
     * Get the tabbed actor dialog HTML
     * @param {boolean} hasShipCombat - Whether ship-combat-pf1 is active
     * @returns {Promise<string>} Dialog HTML
     */
    async getActorDialogHTML(hasShipCombat = false) {
        // Build actor options for clone dropdown
        const actors = game.actors.filter(a => a.type === 'npc' || a.type === 'character');
        const actorOptions = actors.sort((a, b) => a.name.localeCompare(b.name))
            .map(a => `<option value="${a.id}">${a.name} (${a.type})</option>`).join('\n');

        const shipTab = hasShipCombat ? `
            <div class="spacebone-tab" data-tab="ship" style="display:none;">
                <div class="prompt-section glass-panel">
                    <h3><i class="fas fa-ship"></i> Create Ship</h3>
                    <div class="form-group">
                        <label for="ship-prompt">Describe the ship:</label>
                        <textarea id="ship-prompt" rows="3" placeholder="e.g., 'a Chelish frigate with heavy armament' or 'a fast Andoran brig with Liberty Guns'"></textarea>
                        <div class="example-text">
                            <small>Classes: skiff, sloop, brig, frigate, galleon, man-o-war. Factions: chelish, andoran, taldor, shackles, bronze.</small>
                        </div>
                    </div>
                </div>
            </div>` : '';

        const shipTabBtn = hasShipCombat ? `<button class="spacebone-tab-btn" data-tab="ship"><i class="fas fa-ship"></i> Create Ship</button>` : '';

        return `
            <div class="spacebone-creator">
                <div class="spacebone-header">
                    <i class="fas fa-skull spacebone-main-icon"></i>
                    <h2>Spacebone AI Creator</h2>
                </div>

                <div class="spacebone-tabs">
                    <button class="spacebone-tab-btn active" data-tab="npc"><i class="fas fa-user"></i> Create NPC</button>
                    <button class="spacebone-tab-btn" data-tab="clone"><i class="fas fa-clone"></i> Clone Actor</button>
                    ${shipTabBtn}
                </div>

                <!-- Create NPC Tab -->
                <div class="spacebone-tab active" data-tab="npc">
                    <div class="prompt-section glass-panel">
                        <h3><i class="fas fa-magic"></i> AI Actor Prompt</h3>
                        <div class="form-group">
                            <label for="actor-prompt">Describe the character:</label>
                            <textarea id="actor-prompt" rows="3" placeholder="e.g., 'a level 7 half-elf magus from Osirion who favors the estoc'"></textarea>
                            <div class="example-text">
                                <small>Tier keywords: "villain/boss" = 25pt, default = 20pt, "jabroni/mook" = 15pt. Max HP, high magic.</small>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Clone Actor Tab -->
                <div class="spacebone-tab" data-tab="clone" style="display:none;">
                    <div class="prompt-section glass-panel">
                        <h3><i class="fas fa-clone"></i> Clone & Mutate Actor</h3>
                        <div class="form-group">
                            <label for="clone-source">Source Actor:</label>
                            <select id="clone-source">${actorOptions}</select>
                        </div>
                        <div class="form-group">
                            <label for="clone-prompt">Changes to apply:</label>
                            <textarea id="clone-prompt" rows="3" placeholder="e.g., 'make this a tiefling from south shackles' or 'female elf devotee of Calistria'"></textarea>
                            <div class="example-text">
                                <small>The clone keeps the source's class, level, feats, and equipment. Only specified traits change.</small>
                            </div>
                        </div>
                    </div>
                </div>

                ${shipTab}

                <div class="spacebone-status">
                    <div id="creation-status" class="status-hidden">
                        <i class="fas fa-spinner fa-spin"></i>
                        <span id="creation-status-text">Creating...</span>
                    </div>
                </div>
            </div>
        `;
    }

    /**
     * Enhance the tabbed actor dialog after rendering
     * @param {jQuery} html - The dialog HTML
     * @param {boolean} hasShipCombat - Whether ship-combat-pf1 is active
     */
    enhanceActorDialog(html, hasShipCombat = false) {
        // Store reference to live DOM
        this._dialogHtml = html;
        this._activeTab = 'npc';

        // Tab switching — store active tab on the instance
        const self = this;
        html.find('.spacebone-tab-btn').on('click', function() {
            const tab = $(this).data('tab');
            self._activeTab = tab;
            console.log(`Spacebone UI | Tab switched to: "${tab}"`);
            html.find('.spacebone-tab-btn').removeClass('active');
            $(this).addClass('active');
            html.find('.spacebone-tab').hide();
            html.find(`.spacebone-tab[data-tab="${tab}"]`).show();
        });

        // Auto-resize textareas
        html.find('textarea').on('input', function() {
            this.style.height = 'auto';
            this.style.height = (this.scrollHeight) + 'px';
        });

        // Focus first textarea
        html.find('#actor-prompt').focus();

        // Ctrl+Enter to submit
        html.find('textarea').on('keydown', (event) => {
            if (event.ctrlKey && event.key === 'Enter') {
                html.closest('.dialog').find('[data-button="create"]').click();
            }
        });
    }

    /**
     * Handle creation from the tabbed dialog
     * @param {jQuery} html - The dialog HTML
     */
    async handleTabbedCreation(html) {
        // Use stored tab state — the callback html is a fresh render that loses tab state
        const activeTab = this._activeTab;
        const liveHtml = this._dialogHtml || html;

        console.log(`Spacebone UI | handleTabbedCreation — activeTab: "${activeTab}"`);

        const statusEl = liveHtml.find('#creation-status');
        const statusText = liveHtml.find('#creation-status-text');

        statusEl.removeClass('status-hidden').addClass('status-visible');
        liveHtml.closest('.dialog').find('[data-button="create"]').prop('disabled', true);

        try {
            let result = null;

            if (activeTab === 'npc') {
                const prompt = liveHtml.find('#actor-prompt').val()?.trim();
                if (!prompt) { ui.notifications.warn('Please enter a description.'); throw new Error('empty'); }
                console.log(`Spacebone UI | Creating NPC: "${prompt}"`);
                statusText.text('Generating NPC...');
                result = await globalThis.Spacebone.createActor(prompt);
            } else if (activeTab === 'clone') {
                const sourceId = liveHtml.find('#clone-source').val();
                const prompt = liveHtml.find('#clone-prompt').val()?.trim();
                console.log(`Spacebone UI | Cloning — source: "${sourceId}", prompt: "${prompt}"`);
                if (!sourceId) { ui.notifications.warn('Please select a source actor.'); throw new Error('empty'); }
                if (!prompt) { ui.notifications.warn('Please describe the changes.'); throw new Error('empty'); }
                statusText.text('Cloning actor...');
                result = await globalThis.Spacebone.cloneActor(sourceId, prompt);
            } else if (activeTab === 'ship') {
                const prompt = liveHtml.find('#ship-prompt').val()?.trim();
                if (!prompt) { ui.notifications.warn('Please describe the ship.'); throw new Error('empty'); }
                console.log(`Spacebone UI | Creating ship: "${prompt}"`);
                statusText.text('Generating ship...');
                result = await globalThis.Spacebone.createShip(prompt);
            } else {
                console.warn(`Spacebone UI | Unknown tab: "${activeTab}"`);
            }

            this.isDialogOpen = false;
            if (result) {
                ui.notifications.info(`Created: <strong>${result.name}</strong>`);
            }
        } catch (error) {
            if (error.message !== 'empty') {
                console.error('Spacebone UI | Error in creation:', error);
                ui.notifications.error('Failed to create. Check the console for details.');
            }
            liveHtml.closest('.dialog').find('[data-button="create"]').prop('disabled', false);
            statusEl.removeClass('status-visible').addClass('status-hidden');
            this.isDialogOpen = false;
            return false;
        }
    }

    /**
     * Open the roll table creator dialog
     */
    async openTableCreatorDialog() {
        if (this.isDialogOpen) return;

        if (!this.isAPIConfigured()) {
            ui.notifications.warn('Please configure your LLM API settings in module settings first.');
            return;
        }

        this.isDialogOpen = true;

        const dialog = new Dialog({
            title: 'Spacebone AI Roll Table Creator',
            content: `
                <div class="spacebone-creator">
                    <div class="spacebone-header">
                        <i class="fas fa-skull spacebone-main-icon"></i>
                        <h2>Spacebone Roll Table Creator</h2>
                    </div>
                    <div class="prompt-section glass-panel">
                        <h3><i class="fas fa-dice-d20"></i> AI Table Prompt</h3>
                        <div class="form-group">
                            <label for="table-prompt">Describe the roll table:</label>
                            <textarea id="table-prompt" rows="3" placeholder="e.g., '20-entry Fever Sea random encounter table' or 'd6 table of pirate ship names'"></textarea>
                            <div class="example-text">
                                <small>Specify the die formula (d6, d20, d100) and number of entries. Works for encounters, loot, names, weather, events, etc.</small>
                            </div>
                        </div>
                    </div>
                    <div class="spacebone-status">
                        <div id="creation-status" class="status-hidden">
                            <i class="fas fa-spinner fa-spin"></i>
                            <span>Creating table...</span>
                        </div>
                    </div>
                </div>
            `,
            buttons: {
                create: {
                    icon: '<i class="fas fa-dice-d20"></i>',
                    label: 'Create Table',
                    callback: async (html) => {
                        const prompt = html.find('#table-prompt').val().trim();
                        if (!prompt) { ui.notifications.warn('Please enter a table description.'); return false; }

                        html.find('#creation-status').removeClass('status-hidden').addClass('status-visible');
                        html.closest('.dialog').find('[data-button="create"]').prop('disabled', true);

                        try {
                            const table = await globalThis.Spacebone.createRollTable(prompt);
                            this.isDialogOpen = false;
                            if (table) ui.notifications.info(`Created table: <strong>${table.name}</strong>`);
                        } catch (error) {
                            console.error('Spacebone | Error creating table:', error);
                            ui.notifications.error('Failed to create table.');
                            html.closest('.dialog').find('[data-button="create"]').prop('disabled', false);
                            html.find('#creation-status').removeClass('status-visible').addClass('status-hidden');
                            this.isDialogOpen = false;
                            return false;
                        }
                    }
                },
                cancel: {
                    icon: '<i class="fas fa-times"></i>',
                    label: 'Cancel',
                    callback: () => this.isDialogOpen = false
                }
            },
            default: 'create',
            close: () => this.isDialogOpen = false,
            render: (html) => {
                html.find('#table-prompt').focus();
                html.find('textarea').on('keydown', (event) => {
                    if (event.ctrlKey && event.key === 'Enter') {
                        html.closest('.dialog').find('[data-button="create"]').click();
                    }
                });
            }
        }, {
            width: 720,
            height: 480,
            resizable: true,
            classes: ['spacebone-dialog']
        });

        dialog.render(true);
    }

    /**
     * Add the item creator button to the items sidebar
     * @param {Application} app - The ItemDirectory application
     * @param {jQuery} html - The rendered HTML
     */
    addItemCreatorButton(app, html) {
        // Only show for GMs (like pf1-magic-item-gen)
        if (!game.user.isGM) return;

        // Check if button already exists
        if (html.find('#spaceboneButton').length > 0) return;

        // Copy pf1-magic-item-gen code exactly
        if (game.release.generation >= 13) {
            const footer = html[0].querySelector('.directory-footer');
            const section = document.createElement('section');
            footer.append(section);
            section.classList.add('spacebone-generator', 'button-div');
            
            const spaceboneButton = document.createElement('button');
            spaceboneButton.type = 'button';
            spaceboneButton.classList.add('create-entity', 'spaceboneButton');
            spaceboneButton.id = 'spaceboneButton';
            section.append(spaceboneButton);
            spaceboneButton.addEventListener('click', () => this.openItemCreatorDialog());
            const icon = document.createElement('i');
            icon.classList.add('fas', 'fa-skull'); // Skull icon for Spacebone!
            spaceboneButton.appendChild(icon);
            const innerText = document.createTextNode('Spacebone');
            spaceboneButton.appendChild(innerText);
        }
        else {
            const spaceboneButton = $("<button id='spaceboneButton' class='create-entity spaceboneButton'><i class='fas fa-skull'></i>Spacebone</button>");
            html.find(".directory-footer").append(spaceboneButton);
            spaceboneButton.click(() => this.openItemCreatorDialog());
        }
    }

    /**
     * Open the item creator dialog
     */
    async openItemCreatorDialog() {
        if (this.isDialogOpen) return;

        // Check if API is configured
        if (!this.isAPIConfigured()) {
            ui.notifications.warn('Please configure your LLM API settings in module settings first.');
            return;
        }

        this.isDialogOpen = true;

        // Pre-load item data if not already loaded
        if (!this.allWeapons || !this.allArmor) {
            ui.notifications.info('Loading item data from compendiums...');
            await this.loadItemData();
        }

        const dialog = new Dialog({
            title: 'Spacebone AI Item Creator',
            content: await this.getDialogHTML(),
            buttons: {
                create: {
                    icon: '<i class="fas fa-magic"></i>',
                    label: 'Create Item',
                    callback: (html) => this.handleItemCreation(html)
                },
                cancel: {
                    icon: '<i class="fas fa-times"></i>',
                    label: 'Cancel',
                    callback: () => this.isDialogOpen = false
                }
            },
            default: 'create',
            close: () => this.isDialogOpen = false,
            render: (html) => this.enhanceDialog(html)
        }, {
            width: 720,
            height: 580,
            resizable: true,
            classes: ['spacebone-dialog']
        });

        dialog.render(true);
    }

    /**
     * Get the dialog HTML content
     * @returns {Promise<string>} Dialog HTML
     */
    async getDialogHTML() {
        return `
            <div class="spacebone-creator">
                <!-- Header with Icon -->
                <div class="spacebone-header">
                    <i class="fas fa-skull spacebone-main-icon"></i>
                    <h2>Spacebone AI Item Creator</h2>
                </div>
                
                <!-- AI Prompt Section -->
                <div class="prompt-section glass-panel">
                    <h3><i class="fas fa-magic"></i> AI Item Prompt</h3>
                    <div class="form-group">
                        <label for="item-prompt">Describe the item you want to create:</label>
                        <textarea id="item-prompt" name="item-prompt" rows="3" placeholder="Describe the magical item you want to create..."></textarea>
                        <div class="example-text">
                            <small><em>Example:</em> "a level 5 magic longsword from Cheliax" or "a ring of protection +2"</small>
                        </div>
                    </div>
                </div>

                <!-- Item Configuration Section -->
                <div class="config-section glass-panel">
                    <h3><i class="fas fa-cog"></i> Item Configuration</h3>
                    
                    <div class="form-group">
                        <label for="item-prompt">AI will auto-detect most settings, but you can override them below:</label>
                    </div>

                <div class="form-row">
                    <div class="form-group">
                        <label for="item-level">Item Level:</label>
                        <select id="item-level" name="item-level">
                            <option value="">Auto (from prompt)</option>
                            ${this.generateLevelOptions()}
                        </select>
                    </div>
                    
                    <div class="form-group">
                        <label for="item-category">Item Category:</label>
                        <select id="item-category" name="item-category">
                            <option value="">Auto (from prompt)</option>
                            <option value="weapon">Weapon</option>
                            <option value="armor">Armor/Shield</option>
                            <option value="equipment">Equipment</option>
                            <option value="consumable">Consumable</option>
                            <option value="loot">Treasure/Loot</option>
                            <option value="spell">Spell</option>
                        </select>
                    </div>
                </div>

                <div class="form-row weapon-specific" style="display: none;">
                    <div class="form-group">
                        <label for="weapon-type">Weapon Type:</label>
                        <select id="weapon-type" name="weapon-type">
                            <option value="">Any Weapon</option>
                            <option value="axe">Axes</option>
                            <option value="blade-heavy">Heavy Blades</option>
                            <option value="blade-light">Light Blades</option>
                            <option value="bow">Bows</option>
                            <option value="close">Close Weapons</option>
                            <option value="crossbow">Crossbows</option>
                            <option value="double">Double Weapons</option>
                            <option value="flails">Flails</option>
                            <option value="hammer">Hammers</option>
                            <option value="monk">Monk Weapons</option>
                            <option value="natural">Natural Weapons</option>
                            <option value="polearm">Polearms</option>
                            <option value="spear">Spears</option>
                            <option value="thrown">Thrown Weapons</option>
                        </select>
                    </div>
                    
                    <div class="form-group">
                        <label for="weapon-subtype">Specific Weapon:</label>
                        <select id="weapon-subtype" name="weapon-subtype">
                            <option value="">Any from type</option>
                        </select>
                    </div>
                </div>

                <div class="form-row armor-specific" style="display: none;">
                    <div class="form-group">
                        <label for="armor-type">Armor Type:</label>
                        <select id="armor-type" name="armor-type">
                            <option value="">Any Armor</option>
                            <option value="light">Light Armor</option>
                            <option value="medium">Medium Armor</option>
                            <option value="heavy">Heavy Armor</option>
                            <option value="shield">Shields</option>
                        </select>
                    </div>
                    
                    <div class="form-group">
                        <label for="armor-subtype">Specific Armor:</label>
                        <select id="armor-subtype" name="armor-subtype">
                            <option value="">Any from type</option>
                        </select>
                    </div>
                </div>

                <div class="form-row equipment-specific" style="display: none;">
                    <div class="form-group">
                        <label for="equipment-type">Equipment Type:</label>
                        <select id="equipment-type" name="equipment-type">
                            <option value="">Wondrous Item</option>
                            <option value="wondrous">Wondrous Item</option>
                            <option value="ring">Ring</option>
                            <option value="rod">Rod</option>
                            <option value="staff">Staff</option>
                            <option value="wand">Wand</option>
                        </select>
                    </div>
                    
                    <div class="form-group">
                        <label for="equipment-slot">Equipment Slot:</label>
                        <select id="equipment-slot" name="equipment-slot">
                            <option value="">Auto</option>
                            <option value="none">Slotless</option>
                            <option value="head">Head</option>
                            <option value="headband">Headband</option>
                            <option value="eyes">Eyes</option>
                            <option value="neck">Neck</option>
                            <option value="shoulders">Shoulders</option>
                            <option value="chest">Chest</option>
                            <option value="body">Body</option>
                            <option value="belt">Belt</option>
                            <option value="wrists">Wrists</option>
                            <option value="hands">Hands</option>
                            <option value="ring">Ring</option>
                            <option value="feet">Feet</option>
                        </select>
                    </div>
                </div>

                <div class="form-group">
                    <label for="flavor-region">Flavor/Region (optional):</label>
                    <select id="flavor-region" name="flavor-region">
                        <option value="">Generic/Universal</option>
                        <option value="alkenstar">Alkenstar (Firearms & Technology)</option>
                        <option value="cheliax">Cheliax (Infernal & Noble)</option>
                        <option value="varisia">Varisia (Frontier & Ancient)</option>
                        <option value="osirion">Osirion (Desert & Pharaonic)</option>
                        <option value="ustalav">Ustalav (Gothic Horror)</option>
                        <option value="tian-xia">Tian Xia (Oriental)</option>
                        <option value="mwangi">Mwangi Expanse (Jungle & Tribal)</option>
                        <option value="numeria">Numeria (Technological Ruins)</option>
                        <option value="worldwound">Worldwound (Demonic Corruption)</option>
                        <option value="shackles">Shackles (Pirate)</option>
                        <option value="linnorm-kings">Linnorm Kingdoms (Viking)</option>
                        <option value="brevoy">Brevoy (Noble Houses)</option>
                        <option value="river-kingdoms">River Kingdoms (Bandit Lords)</option>
                        <option value="mendev">Mendev (Crusader)</option>
                        <option value="qadira">Qadira (Trade & Genies)</option>
                    </select>
                </div>

                <div class="form-group category-specific spell-controls" style="display:none;">
                    <label for="spell-level">Spell Level:</label>
                    <select id="spell-level" name="spell-level">
                        <option value="">Auto</option>
                        ${Array.from({ length: 10 }, (_, i) => `<option value="${i}">${i === 0 ? '0 (cantrip/orison)' : i}</option>`).join('')}
                    </select>
                    <label for="spell-school">School:</label>
                    <select id="spell-school" name="spell-school">
                        <option value="">Auto (from prompt)</option>
                        ${['abjuration', 'conjuration', 'divination', 'enchantment', 'evocation', 'illusion', 'necromancy', 'transmutation', 'universal']
                            .map(s => `<option value="${s}">${s[0].toUpperCase()}${s.slice(1)}</option>`).join('')}
                    </select>
                    <label for="spell-classes">Classes (optional):</label>
                    <input type="text" id="spell-classes" name="spell-classes" placeholder="e.g. wizard 3, sorcerer 3, magus 3"/>
                </div>

                <div class="form-group" id="sb-art-notes-group">
                    <label for="sb-art-notes">Art notes (optional):</label>
                    <input type="text" id="sb-art-notes" name="sb-art-notes"
                        placeholder="e.g. weathered bronze, glowing runes, match the ship's-deck aesthetic"/>
                </div>


                <div class="spacebone-status">
                    <div id="creation-status" class="status-hidden">
                        <i class="fas fa-spinner fa-spin"></i>
                        <span>Creating item...</span>
                    </div>
                </div>
            </div>
        `;
    }

    /**
     * Generate level options for item levels 1-25
     * @returns {string} HTML option elements
     */
    generateLevelOptions() {
        let options = '';
        for (let i = 1; i <= 25; i++) {
            const enhancement = this.getLevelToEnhancement(i);
            const priceRange = this.getLevelToPriceRange(i);
            options += `<option value="${i}">Level ${i} (${enhancement}, ${priceRange})</option>`;
        }
        return options;
    }

    /**
     * Convert item level to expected enhancement bonus
     * @param {number} level - Item level
     * @returns {string} Enhancement description
     */
    getLevelToEnhancement(level) {
        if (level <= 2) return "Masterwork";
        if (level <= 4) return "+1";
        if (level <= 7) return "+1-2";
        if (level <= 10) return "+2-3";
        if (level <= 13) return "+3-4";
        if (level <= 16) return "+4-5";
        if (level <= 19) return "+5-6";
        if (level <= 22) return "+6-7";
        return "+7-8";
    }

    /**
     * Convert item level to expected price range
     * @param {number} level - Item level
     * @returns {string} Price range description
     */
    getLevelToPriceRange(level) {
        if (level <= 2) return "100-400 gp";
        if (level <= 4) return "400-2K gp";
        if (level <= 7) return "2K-8K gp";
        if (level <= 10) return "8K-18K gp";
        if (level <= 13) return "18K-32K gp";
        if (level <= 16) return "32K-72K gp";
        if (level <= 19) return "72K-128K gp";
        if (level <= 22) return "128K-200K gp";
        return "200K+ gp";
    }

    /**
     * Load weapon and armor data from compendiums (mirroring pf1-magic-item-gen approach)
     * @returns {Promise<void>}
     */
    async loadItemData() {
        try {
            // Load weapons from pf1.weapons-and-ammo compendium
            const weaponPack = game.packs.get("pf1.weapons-and-ammo");
            if (weaponPack) {
                let weaponIndex = await weaponPack.getDocuments();
                weaponIndex.sort((a,b) => {
                    if (a.name < b.name) return -1;
                    if (a.name > b.name) return 1;
                    return 0;
                });
                
                // Separate by weapon subtype
                this.allWeapons = weaponIndex.filter(o => o.type === "weapon");
                this.meleeWeapons = this.allWeapons.filter(o => o.system.weaponSubtype !== "ranged");
                this.rangedWeapons = this.allWeapons.filter(o => o.system.weaponSubtype === "ranged");
                this.ammunition = weaponIndex.filter(o => o.type === "loot");
                
                // Categorize weapons by detailed types
                this.weaponsByType = this.categorizeWeapons(this.allWeapons);
            }

            // Load armor from pf1.armors-and-shields compendium
            const armorPack = game.packs.get("pf1.armors-and-shields");
            if (armorPack) {
                let armorIndex = await armorPack.getDocuments();
                armorIndex.sort((a,b) => {
                    if (a.name < b.name) return -1;
                    if (a.name > b.name) return 1;
                    return 0;
                });
                
                // Separate by armor type
                this.allArmor = armorIndex.filter(o => o.type === "equipment");
                this.armor = this.allArmor.filter(o => o.system.subType === "armor");
                this.shields = this.allArmor.filter(o => o.system.subType === "shield");
                
                // Categorize armor by detailed types
                this.armorsByType = this.categorizeArmor(this.allArmor);
            }

            if (game.settings.get(this.moduleId, 'debugMode')) {
                console.log('Spacebone | Loaded item data:', {
                    weapons: this.allWeapons?.length || 0,
                    armor: this.allArmor?.length || 0
                });
            }
        } catch (error) {
            console.warn('Spacebone | Could not load compendium data:', error);
        }
    }

    /**
     * Categorize weapons by type using PF1 weapon groups and names
     * @param {Array} weapons - Array of weapon items
     * @returns {Object} Categorized weapons
     */
    categorizeWeapons(weapons) {
        const categories = {
            'all': weapons,
            'melee': [],
            'ranged': [],
            'axe': [],
            'blade-heavy': [],
            'blade-light': [],
            'bow': [],
            'close': [],
            'crossbow': [],
            'double': [],
            'flails': [],
            'hammer': [],
            'monk': [],
            'natural': [],
            'polearm': [],
            'spear': [],
            'thrown': [],
            'simple': [],
            'martial': [],
            'exotic': []
        };

        weapons.forEach(weapon => {
            const name = weapon.name.toLowerCase();
            const weaponSubtype = weapon.system.weaponSubtype;
            const proficiency = weapon.system.proficiency;
            
            // Basic categorization
            if (weaponSubtype === 'ranged') {
                categories['ranged'].push(weapon);
            } else {
                categories['melee'].push(weapon);
            }
            
            // Proficiency categorization
            if (proficiency === 'sim') categories['simple'].push(weapon);
            else if (proficiency === 'mar') categories['martial'].push(weapon);
            else if (proficiency === 'exo') categories['exotic'].push(weapon);
            
            // Detailed weapon type categorization
            if (name.includes('axe') || name.includes('hatchet')) {
                categories['axe'].push(weapon);
            } else if (name.includes('greatsword') || name.includes('bastard') || name.includes('falchion') || 
                       name.includes('scimitar') || name.includes('longsword') || name.includes('two-handed sword')) {
                categories['blade-heavy'].push(weapon);
            } else if (name.includes('dagger') || name.includes('rapier') || name.includes('short sword') || 
                       name.includes('shortsword') || name.includes('kukri') || name.includes('sickle')) {
                categories['blade-light'].push(weapon);
            } else if ((name.includes('bow') && !name.includes('cross')) || name.includes('longbow') || 
                       name.includes('shortbow')) {
                categories['bow'].push(weapon);
            } else if (name.includes('crossbow')) {
                categories['crossbow'].push(weapon);
            } else if (name.includes('flail') || name.includes('whip') || name.includes('chain')) {
                categories['flails'].push(weapon);
            } else if (name.includes('hammer') || name.includes('mace') || name.includes('club') || 
                       name.includes('morningstar') || name.includes('warhammer')) {
                categories['hammer'].push(weapon);
            } else if (name.includes('spear') || name.includes('javelin') || name.includes('trident') || 
                       name.includes('lance')) {
                categories['spear'].push(weapon);
            } else if (name.includes('glaive') || name.includes('halberd') || name.includes('bardiche') || 
                       name.includes('fauchard') || name.includes('guisarme')) {
                categories['polearm'].push(weapon);
            } else if (name.includes('dart') || name.includes('shuriken') || name.includes('throwing')) {
                categories['thrown'].push(weapon);
            } else if (name.includes('kama') || name.includes('nunchaku') || name.includes('sai') || 
                       name.includes('quarterstaff') || name.includes('monk')) {
                categories['monk'].push(weapon);
            } else if (name.includes('gauntlet') || name.includes('unarmed') || name.includes('bite') || 
                       name.includes('claw') || name.includes('natural')) {
                categories['natural'].push(weapon);
            } else if (weapon.system.weaponData?.twoHanded || name.includes('double')) {
                categories['double'].push(weapon);
            } else {
                // Close weapons or default categorization
                categories['close'].push(weapon);
            }
        });

        return categories;
    }

    /**
     * Categorize armor by type using PF1 armor categories
     * @param {Array} armors - Array of armor items
     * @returns {Object} Categorized armor
     */
    categorizeArmor(armors) {
        const categories = {
            'all': armors,
            'armor': [],
            'shield': [],
            'light': [],
            'medium': [],
            'heavy': []
        };

        armors.forEach(armor => {
            const subType = armor.system.subType;
            
            if (subType === 'shield') {
                categories['shield'].push(armor);
            } else if (subType === 'armor') {
                categories['armor'].push(armor);
                
                // Further categorize by armor type
                const armorType = armor.system.armor?.type;
                if (armorType && categories[armorType]) {
                    categories[armorType].push(armor);
                } else {
                    // Fallback: categorize by name if type isn't set
                    const name = armor.name.toLowerCase();
                    if (name.includes('padded') || name.includes('leather') || name.includes('studded') || 
                        name.includes('chain shirt') || name.includes('light')) {
                        categories['light'].push(armor);
                    } else if (name.includes('hide') || name.includes('scale mail') || name.includes('chainmail') || 
                               name.includes('breastplate') || name.includes('medium')) {
                        categories['medium'].push(armor);
                    } else if (name.includes('splint') || name.includes('banded') || name.includes('half plate') || 
                               name.includes('full plate') || name.includes('heavy')) {
                        categories['heavy'].push(armor);
                    }
                }
            }
        });

        return categories;
    }

    /**
     * Enhance the dialog after rendering
     * @param {jQuery} html - The dialog HTML
     */
    enhanceDialog(html) {
        // Load item data from compendiums
        this.loadItemData();

        // Since we removed the example buttons, we can focus on core functionality

        // Handle category selection changes
        html.find('#item-category').on('change', (event) => {
            const category = $(event.target).val();
            this.toggleCategorySpecificControls(html, category);
        });

        // Handle weapon type selection changes
        html.find('#weapon-type').on('change', (event) => {
            const weaponType = $(event.target).val();
            this.populateWeaponSubtypes(html, weaponType);
        });

        // Handle armor type selection changes
        html.find('#armor-type').on('change', (event) => {
            const armorType = $(event.target).val();
            this.populateArmorSubtypes(html, armorType);
        });

        // Auto-resize textarea
        const textarea = html.find('#item-prompt');
        textarea.on('input', function() {
            this.style.height = 'auto';
            this.style.height = (this.scrollHeight) + 'px';
        });

        // Focus on the textarea
        textarea.focus();

        // Handle Enter key (Ctrl+Enter to submit)
        textarea.on('keydown', (event) => {
            if (event.ctrlKey && event.key === 'Enter') {
                html.closest('.dialog').find('[data-button="create"]').click();
            }
        });
    }

    /**
     * Toggle category-specific form controls
     * @param {jQuery} html - The dialog HTML
     * @param {string} category - Selected category
     */
    toggleCategorySpecificControls(html, category) {
        // Hide all category-specific controls
        html.find('.weapon-specific, .armor-specific, .equipment-specific, .spell-controls').hide();

        // Show relevant controls
        if (category === 'weapon') {
            html.find('.weapon-specific').show();
        } else if (category === 'armor') {
            html.find('.armor-specific').show();
        } else if (category === 'equipment') {
            html.find('.equipment-specific').show();
        } else if (category === 'spell') {
            html.find('.spell-controls').show();
        }
    }

    /**
     * Populate weapon subtype options based on weapon type selection
     * @param {jQuery} html - The dialog HTML
     * @param {string} weaponType - Selected weapon type
     */
    populateWeaponSubtypes(html, weaponType) {
        const select = html.find('#weapon-subtype');
        select.empty().append('<option value="">Any from type</option>');
        
        let weaponsToShow = [];
        
        if (weaponType && this.weaponsByType && this.weaponsByType[weaponType]) {
            weaponsToShow = this.weaponsByType[weaponType];
        } else if (weaponType === 'all' && this.allWeapons) {
            weaponsToShow = this.allWeapons;
        } else if (weaponType === 'melee' && this.meleeWeapons) {
            weaponsToShow = this.meleeWeapons;
        } else if (weaponType === 'ranged' && this.rangedWeapons) {
            weaponsToShow = this.rangedWeapons;
        }
        
        if (weaponsToShow.length > 0) {
            weaponsToShow.forEach(weapon => {
                select.append(`<option value="${weapon.name}" data-id="${weapon.id}">${weapon.name}</option>`);
            });
            
            if (game.settings.get(this.moduleId, 'debugMode')) {
                console.log(`Spacebone | Populated ${weaponsToShow.length} weapons for type: ${weaponType}`);
            }
        }
    }

    /**
     * Populate armor subtype options based on armor type selection
     * @param {jQuery} html - The dialog HTML
     * @param {string} armorType - Selected armor type
     */
    populateArmorSubtypes(html, armorType) {
        const select = html.find('#armor-subtype');
        select.empty().append('<option value="">Any from type</option>');
        
        let armorsToShow = [];
        
        if (armorType && this.armorsByType && this.armorsByType[armorType]) {
            armorsToShow = this.armorsByType[armorType];
        } else if (armorType === 'all' && this.allArmor) {
            armorsToShow = this.allArmor;
        } else if (armorType === 'armor' && this.armor) {
            armorsToShow = this.armor;
        } else if (armorType === 'shield' && this.shields) {
            armorsToShow = this.shields;
        }
        
        if (armorsToShow.length > 0) {
            armorsToShow.forEach(armor => {
                select.append(`<option value="${armor.name}" data-id="${armor.id}">${armor.name}</option>`);
            });
            
            if (game.settings.get(this.moduleId, 'debugMode')) {
                console.log(`Spacebone | Populated ${armorsToShow.length} armors for type: ${armorType}`);
            }
        }
    }

    /**
     * Handle item creation from dialog
     * @param {jQuery} html - The dialog HTML
     */
    async handleItemCreation(html) {
        const prompt = html.find('#item-prompt').val().trim();
        
        if (!prompt) {
            ui.notifications.warn('Please enter a description for the item you want to create.');
            return;
        }

        // Gather all form data
        const formData = {
            level: html.find('#item-level').val(),
            category: html.find('#item-category').val(),
            weaponType: html.find('#weapon-type').val(),
            weaponSubtype: html.find('#weapon-subtype').val(),
            armorType: html.find('#armor-type').val(),
            armorSubtype: html.find('#armor-subtype').val(),
            equipmentType: html.find('#equipment-type').val(),
            equipmentSlot: html.find('#equipment-slot').val(),
            flavorRegion: html.find('#flavor-region').val(),
            spellLevel: html.find('#spell-level').val(),
            spellSchool: html.find('#spell-school').val(),
            spellClasses: html.find('#spell-classes').val()?.trim() || '',
            artNotes: html.find('#sb-art-notes').val()?.trim() || ''
        };

        // Show status
        const statusEl = html.find('#creation-status');
        statusEl.removeClass('status-hidden').addClass('status-visible');
        
        // Disable the create button
        html.closest('.dialog').find('[data-button="create"]').prop('disabled', true);

        try {
            // Build enhanced prompt with all context
            const enhancedPrompt = this.buildEnhancedPrompt(prompt, formData);

            // Generate → review → (re-roll)* → create
            const item = await this.runReviewLoop(enhancedPrompt, formData.artNotes);

            this.isDialogOpen = false;

            if (item) {
                // Optionally open the item sheet
                if (game.settings.get(this.moduleId, 'debugMode')) {
                    item.sheet.render(true);
                }
            }

        } catch (error) {
            console.error('Spacebone | Error in item creation:', error);
            const userMsg = error.message.includes('template format')
                ? 'The AI returned an invalid format. Try a simpler description or switch to a more capable model in settings.'
                : error.message.includes('API key')
                    ? 'API key issue — check your key in module settings.'
                    : error.message.includes('Rate limit')
                        ? 'Rate limited — wait a moment and try again.'
                        : `Failed to create item: ${error.message}`;
            ui.notifications.error(userMsg);
            
            // Re-enable the create button
            html.closest('.dialog').find('[data-button="create"]').prop('disabled', false);
            statusEl.removeClass('status-visible').addClass('status-hidden');

            // Don't close dialog on error
            this.isDialogOpen = false;
            return false;
        }
    }

    /**
     * Generate → review → (re-roll)* → create.
     * Every generated piece (stats, art, sfx) can be independently re-rolled
     * from the review dialog before the item document exists. Art/SFX
     * failures never block creation — their slots show the error and the GM
     * can retry or proceed without.
     * @returns {Promise<Item|null>}
     */
    async runReviewLoop(enhancedPrompt, artNotes = '') {
        const S = globalThis.Spacebone;
        try {

        SpaceboneProgress.show('Spacebone: generating item stats…');
        let preview = await S.generateItemPreview(enhancedPrompt);
        if (!preview) return null;

        let artResult = null;
        let sfxResults = null;
        const genArt = async (note) => {
            if (!ArtGenerator.enabled) return null;
            try { return await ArtGenerator.generate(preview.llmData, [artNotes, note].filter(Boolean).join('; ')); }
            catch (e) { return { error: String(e.message || e) }; }
        };
        const genSfx = async (note) => {
            if (!SfxGenerator.enabled) return null;
            try { return await SfxGenerator.generate(preview.llmData, note || ''); }
            catch (e) { return [{ error: String(e.message || e), index: 0 }]; }
        };

        const artOn = ArtGenerator.enabled, sfxOn = SfxGenerator.enabled;
        if (artOn || sfxOn) {
            SpaceboneProgress.update(`Spacebone: ${[artOn && 'painting art', sfxOn && 'generating sounds'].filter(Boolean).join(' + ')}…`);
        }
        [artResult, sfxResults] = await Promise.all([genArt(), genSfx()]);
        SpaceboneProgress.hide(); // review is the GM's turn — no busy bar

        // Review loop: re-rolls regenerate one piece and re-open the dialog.
        for (let round = 0; round < 20; round++) {
            const decision = await ReviewDialog.show({
                llmData: preview.llmData, artResult, sfxResults,
            });

            if (decision.action === 'cancel') return null;

            if (decision.action === 'reroll-item') {
                SpaceboneProgress.show('Spacebone: re-rolling item stats…');
                const p = decision.note ? `${enhancedPrompt}\n\nADJUSTMENT (GM re-roll): ${decision.note}` : enhancedPrompt;
                const next = await S.generateItemPreview(p);
                if (next) {
                    preview = next;
                    // New stats can invalidate old art/sfx prompts — regenerate both.
                    SpaceboneProgress.update('Spacebone: regenerating art + sounds for the new stats…');
                    [artResult, sfxResults] = await Promise.all([genArt(decision.note), genSfx(decision.note)]);
                }
                SpaceboneProgress.hide();
                continue;
            }
            if (decision.action === 'reroll-art') {
                SpaceboneProgress.show('Spacebone: re-rolling art…');
                artResult = await genArt(decision.note);
                SpaceboneProgress.hide();
                continue;
            }
            if (decision.action === 'reroll-sfx') {
                SpaceboneProgress.show('Spacebone: re-rolling sound candidates…');
                sfxResults = await genSfx(decision.note);
                SpaceboneProgress.hide();
                continue;
            }

            // action === 'create': persist accepted assets, then the item.
            SpaceboneProgress.show('Spacebone: saving art & sound, creating the item…');
            const extras = {};
            if (artResult?.dataUrl) {
                try {
                    extras.img = await ArtGenerator.store(artResult.dataUrl, preview.llmData.name);
                    extras.artMeta = { path: extras.img, prompt: artResult.prompt, model: artResult.model };
                } catch (e) {
                    ui.notifications.warn(`Art upload failed (item created without it): ${e.message}`);
                }
            }
            let chosenSfx = null;
            if (decision.sfxIndex != null && sfxResults) {
                chosenSfx = sfxResults.find(r => r.index === decision.sfxIndex && r.dataUrl);
            }
            if (chosenSfx) {
                try {
                    const path = await SfxGenerator.store(chosenSfx.dataUrl, preview.llmData.name);
                    extras.sfxMeta = { path, prompt: chosenSfx.prompt };
                } catch (e) {
                    ui.notifications.warn(`Sound upload failed (item created without it): ${e.message}`);
                }
            }

            const item = await S.finalizeItem(preview.systemItemData, extras);
            if (item && extras.sfxMeta) await SfxGenerator.attachMaestroTrack(item, extras.sfxMeta.path);
            return item;
        }
        ui.notifications.warn('Review loop hit its round limit — nothing created.');
        return null;

        } finally {
            SpaceboneProgress.hide();
        }
    }

    /**
     * Build enhanced prompt with form context
     * @param {string} basePrompt - Base user prompt
     * @param {Object} formData - Form selection data
     * @returns {string} Enhanced prompt with context
     */
    buildEnhancedPrompt(basePrompt, formData) {
        let enhancedPrompt = basePrompt;
        const contextParts = [];

        // Add level guidance
        if (formData.level) {
            const level = parseInt(formData.level);
            const enhancement = this.getLevelToEnhancement(level);
            const priceRange = this.getLevelToPriceRange(level);
            contextParts.push(`Target Level: ${level} (${enhancement}, ${priceRange})`);
        }

        // Add category specifics
        if (formData.category) {
            contextParts.push(`Item Category: ${formData.category}`);
            
            if (formData.category === 'weapon') {
                if (formData.weaponType) {
                    contextParts.push(`Weapon Type: ${formData.weaponType}`);
                }
                if (formData.weaponSubtype) {
                    contextParts.push(`Specific Weapon: ${formData.weaponSubtype}`);
                }
            } else if (formData.category === 'armor') {
                if (formData.armorType) {
                    contextParts.push(`Armor Type: ${formData.armorType}`);
                }
                if (formData.armorSubtype) {
                    contextParts.push(`Specific Armor: ${formData.armorSubtype}`);
                }
            } else if (formData.category === 'spell') {
                contextParts.push('Create a SPELL (TYPE: spell), not an item.');
                if (formData.spellLevel !== '' && formData.spellLevel != null) {
                    contextParts.push(`Spell Level: ${formData.spellLevel}`);
                }
                if (formData.spellSchool) {
                    contextParts.push(`School: ${formData.spellSchool}`);
                }
                if (formData.spellClasses) {
                    contextParts.push(`Classes: ${formData.spellClasses}`);
                }
            } else if (formData.category === 'equipment') {
                if (formData.equipmentType) {
                    contextParts.push(`Equipment Type: ${formData.equipmentType}`);
                }
                if (formData.equipmentSlot) {
                    contextParts.push(`Equipment Slot: ${formData.equipmentSlot}`);
                }
            }
        }

        // Add regional flavor
        if (formData.flavorRegion) {
            const flavorDescriptions = {
                'alkenstar': 'technological, firearm-focused, industrial aesthetic',
                'cheliax': 'infernal, noble, diabolic contracts and hellish themes',
                'varisia': 'frontier, ancient Thassilonian ruins, varied cultural influences',
                'osirion': 'desert, pharaonic, ancient Egyptian-inspired themes',
                'ustalav': 'gothic horror, haunted, dark and foreboding',
                'tian-xia': 'oriental, martial arts, honor-based culture',
                'mwangi': 'jungle, tribal, nature-based mysticism',
                'numeria': 'technological ruins, alien artifacts, post-apocalyptic sci-fi',
                'worldwound': 'demonic corruption, chaotic evil, planar invasion themes',
                'shackles': 'pirate, nautical, free-spirited seafaring culture',
                'linnorm-kings': 'viking, northern barbarian, runic magic',
                'brevoy': 'noble houses, political intrigue, chivalric traditions',
                'river-kingdoms': 'bandit lords, frontier justice, lawless territories',
                'mendev': 'crusader, holy warrior, righteous battle against evil',
                'qadira': 'trade empire, genie magic, merchant princes'
            };
            
            const flavorDesc = flavorDescriptions[formData.flavorRegion] || formData.flavorRegion;
            contextParts.push(`Regional Flavor: ${formData.flavorRegion} (${flavorDesc})`);
        }

        // Combine all context
        if (contextParts.length > 0) {
            enhancedPrompt += '\\n\\nAdditional Context:\\n' + contextParts.map(part => `• ${part}`).join('\\n');
        }

        return enhancedPrompt;
    }

    /**
     * Check if API is properly configured
     * @returns {boolean} True if API is configured
     */
    isAPIConfigured() {
        const provider = game.settings.get(this.moduleId, 'apiProvider');
        const apiKey = game.settings.get(this.moduleId, 'apiKey');
        const endpoint = game.settings.get(this.moduleId, 'apiEndpoint');

        if (provider === 'local') {
            return !!endpoint;
        }

        return !!(apiKey && endpoint);
    }

    /**
     * Show a quick item creation notification
     * @param {string} itemName - Name of the created item
     */
    showItemCreatedNotification(itemName) {
        const notification = $(`
            <div class="spacebone-notification">
                <i class="fas fa-magic"></i>
                <span>Created: ${itemName}</span>
            </div>
        `);

        $('body').append(notification);
        
        setTimeout(() => {
            notification.fadeOut(500, () => notification.remove());
        }, 3000);
    }
}
