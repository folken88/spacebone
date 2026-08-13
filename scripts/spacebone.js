/**
 * Spacebone Item Creator for FoundryVTT
 * AI-powered item creation assistant for Pathfinder 1e and 2e
 * 
 * @author Folken Games
 * @version 1.0.0
 */

import { SpaceboneAPI } from './api/llm-interface.js';
import { ItemFactory } from './factories/item-factory.js';
import { ShipFactory } from './factories/ship-factory.js';
import { SpaceboneUI } from './ui/spacebone-ui.js';
import { FolderManager } from './utils/folder-manager.js';
import { MCPHelper } from './utils/mcp-helper.js';


/**
 * Main Spacebone module class
 */
class Spacebone {
    static ID = 'folken-games-spacebone';
    static NAME = 'Spacebone Item Creator';
    
    static api = null;
    static itemFactory = null;
    static shipFactory = null;
    static tableFactory = null;
    static cloneFactory = null;
    static pf2ItemFactory = null;
    static pf1ActorFactory = null;
    static pf2ActorFactory = null;
    static ui = null;
    static folderManager = null;
    static mcpHelper = null;
    
    /**
     * Get the active game system ID
     * @returns {string} System ID (e.g., 'pf1', 'pf2e')
     */
    static getSystemId() {
        try {
            return game.system?.id || 'pf1';
        } catch (error) {
            console.warn(`${this.NAME} | Error detecting system, defaulting to PF1:`, error);
            return 'pf1';
        }
    }
    
    /**
     * Check if current system is PF2e
     * @returns {boolean} True if PF2e system
     */
    static isPF2e() {
        return this.getSystemId() === 'pf2e';
    }
    
    /**
     * Check if current system is PF1
     * @returns {boolean} True if PF1 system
     */
    static isPF1() {
        return this.getSystemId() === 'pf1';
    }

    /**
     * Initialize the Spacebone module
     */
    static async initialize() {
        console.log(`${this.NAME} | Initializing...`);
        
        // Initialize core components
        this.api = new SpaceboneAPI();
        
        // Initialize PF1 factory (always available for backward compatibility)
        this.itemFactory = new ItemFactory();

        // Initialize ship factory (only if ship-combat-pf1 is active)
        if (ShipFactory.isShipCombatActive()) {
            this.shipFactory = new ShipFactory();
            console.log(`${this.NAME} | Ship Combat PF1 detected — ship generation enabled`);
        }

        // Initialize table factory (dynamic import)
        try {
            const { TableFactory } = await import('./factories/table-factory.js');
            this.tableFactory = new TableFactory();
        } catch (error) {
            console.warn(`${this.NAME} | Failed to load table factory:`, error);
        }

        // Initialize clone factory (dynamic import)
        try {
            const { PF1CloneFactory } = await import('./factories/pf1-clone-factory.js');
            this.cloneFactory = new PF1CloneFactory();
        } catch (error) {
            console.warn(`${this.NAME} | Failed to load clone factory:`, error);
        }
        
        // Initialize PF1 actor factory (only for PF1)
        this.pf1ActorFactory = null;
        if (this.isPF1()) {
            try {
                const { PF1ActorFactory } = await import('./factories/pf1-actor-factory.js');
                this.pf1ActorFactory = new PF1ActorFactory();
            } catch (error) {
                console.warn(`${this.NAME} | Failed to load/initialize PF1 actor factory:`, error);
                this.pf1ActorFactory = null;
            }
        }
        
        // Initialize PF2e factory (only if needed, with error handling)
        // Use dynamic import to prevent breaking PF1 if PF2 factory has issues
        this.pf2ItemFactory = null;
        try {
            const { PF2ItemFactory } = await import('./factories/pf2-item-factory.js');
            this.pf2ItemFactory = new PF2ItemFactory();
        } catch (error) {
            console.warn(`${this.NAME} | Failed to load/initialize PF2e factory (PF1 will still work):`, error);
            this.pf2ItemFactory = null;
        }

        // Try to initialize PF2e actor factory (only for PF2e)
        this.pf2ActorFactory = null;
        if (this.isPF2e()) {
            try {
                const { PF2ActorFactory } = await import('./factories/pf2-actor-factory.js');
                this.pf2ActorFactory = new PF2ActorFactory();
            } catch (error) {
                console.warn(`${this.NAME} | Failed to load/initialize PF2e actor factory:`, error);
                this.pf2ActorFactory = null;
            }
        }
        
        this.ui = new SpaceboneUI();
        this.folderManager = new FolderManager();
        this.mcpHelper = new MCPHelper();
        
        // Test MCP connection on initialization
        this.mcpHelper.testConnection().then(connected => {
            if (connected) {
                console.log(`${this.NAME} | MCP connection available for testing and verification`);
            } else {
                console.warn(`${this.NAME} | MCP connection not available - direct FoundryVTT API will be used`);
            }
        });
        
        // Log detected system
        const systemId = this.getSystemId();
        console.log(`${this.NAME} | Detected system: ${systemId}`);
        
        // Warn if PF2e is detected but factory failed to initialize
        if (this.isPF2e() && !this.pf2ItemFactory) {
            console.warn(`${this.NAME} | PF2e system detected but PF2e factory unavailable. PF2e item creation may not work.`);
        }
        
        // Register settings
        this.registerSettings();
        
        // Initialize API with current settings
        await this.api.initialize();
        
        // Setup hooks
        this.setupHooks();
        
        // Expose analysis function for debugging/learning PF2e items
        if (this.pf2ItemFactory) {
            globalThis.Spacebone.analyzePF2Item = async (itemName, itemType = 'weapon') => {
                return await this.pf2ItemFactory.analyzePF2Item(itemName, itemType);
            };
            console.log(`${this.NAME} | PF2e item analysis function available: Spacebone.analyzePF2Item(itemName, itemType)`);
        }
        
        // Expose MCP helper for testing and verification
        if (this.mcpHelper) {
            globalThis.Spacebone.mcp = this.mcpHelper;
            globalThis.Spacebone.verifyActor = async (actor, expectedData) => {
                return await this.mcpHelper.verifyActor(actor, expectedData);
            };
            globalThis.Spacebone.verifyItem = async (item, expectedData) => {
                return await this.mcpHelper.verifyItem(item, expectedData);
            };
            globalThis.Spacebone.queryFoundry = async (query, params) => {
                return await this.mcpHelper.queryFoundryData(query, params);
            };
            console.log(`${this.NAME} | MCP helper available: Spacebone.mcp, Spacebone.verifyActor(), Spacebone.verifyItem(), Spacebone.queryFoundry()`);
        }
        
        console.log(`${this.NAME} | Initialization complete`);
    }

    /**
     * Art + SFX generation settings (see docs/superpowers/specs/2026-07-30-art-sfx-design.md)
     */
    static registerArtSfxSettings() {
        const S = (key, data) => game.settings.register(this.ID, key, { scope: 'world', ...data });

        S('artEnabled', {
            name: 'Enable AI Item Art', config: true, type: Boolean, default: false,
            hint: 'Generate art for created items via OpenRouter and set it as the item image. Needs the OpenRouter key below.',
        });
        S('artApiKey', {
            name: 'OpenRouter API Key (art)', config: true, type: String, default: '',
            hint: 'Used only for image generation. Stored in this world; never leaves it except to call OpenRouter.',
        });
        S('artModel', {
            name: 'Art Model', config: true, type: String, default: 'google/gemini-2.5-flash-image',
            hint: 'OpenRouter model id with image output support.',
        });
        S('artStylePrompt', {
            name: 'Art Style', config: true, type: String, default: '',
            hint: 'Appended to every art prompt, e.g. "oil-painting fantasy, muted palette, painterly".',
        });
        S('settingDescription', {
            name: 'Setting Description (art)', config: true, type: String, default: '',
            hint: 'World flavor for art prompts, e.g. "golden age of sail, Pathfinder Shackles pirate setting".',
        });
        S('artAvoid', {
            name: 'Art: Things to Avoid', config: true, type: String, default: '',
            hint: 'Appended as "Avoid: …", e.g. "cartoonish style, anime, modern objects".',
        });
        S('sfxEnabled', {
            name: 'Enable AI Sound Effects', config: true, type: Boolean, default: false,
            hint: 'Generate candidate sound effects for created items via ElevenLabs; you audition and pick one.',
        });
        S('sfxApiKey', {
            name: 'ElevenLabs API Key (sfx)', config: true, type: String, default: '',
        });
        S('sfxVariants', {
            name: 'Sound Effect Candidates', config: true, type: Number, default: 2,
            range: { min: 1, max: 4, step: 1 },
            hint: 'How many clips to generate per item (each costs ElevenLabs credits).',
        });
        S('sfxMaestroTrack', {
            name: 'Wire Sound as Maestro Item Track', config: true, type: Boolean, default: true,
            hint: 'If Maestro (Forked) is active, the chosen sound auto-plays when the item is rolled.',
        });
        S('generatedAssets', { config: false, type: Array, default: [] });
    }

    /**
     * Register module settings
     */
    static registerSettings() {
        this.registerArtSfxSettings();

        // LLM API Configuration (v2.0)
        game.settings.register(this.ID, 'apiProvider', {
            name: 'spacebone.settings.apiProvider.name',
            hint: 'spacebone.settings.apiProvider.hint',
            scope: 'world',
            config: true,
            type: String,
                choices: {
                    'anthropic': 'Anthropic Claude (Recommended)',
                    'openai': 'OpenAI GPT',
                    'openrouter': 'OpenRouter (any model — works when OpenAI blocks browser CORS)',
                    'gemini': 'Google Gemini',
                    'local': 'Local LLM (Ollama/LM Studio)'
                },
            default: 'anthropic',
            onChange: async (newProvider) => {
                // Auto-update endpoint and model when provider changes
                if (this.api && this.api.providerManager) {
                    console.log(`${this.NAME} | Provider changed to: ${newProvider}`);
                    
                    // Get default config for new provider
                    const ProviderClass = this.api.providerManager._providerClasses.get(newProvider);
                    if (ProviderClass) {
                        const defaultConfig = ProviderClass.getDefaultConfig();
                        
                        // Update endpoint
                        await game.settings.set(this.ID, 'apiEndpoint', defaultConfig.endpoint);
                        console.log(`${this.NAME} | Updated endpoint to: ${defaultConfig.endpoint}`);
                        
                        // Update model
                        await game.settings.set(this.ID, 'model', defaultConfig.model);
                        console.log(`${this.NAME} | Updated model to: ${defaultConfig.model}`);
                        
                        // Show notification
                        ui.notifications.info(`Spacebone: Updated to ${ProviderClass.getDisplayName()} - endpoint and model auto-configured`);
                    }
                }
            }
        });

        game.settings.register(this.ID, 'apiKey', {
            name: 'spacebone.settings.apiKey.name',
            hint: 'spacebone.settings.apiKey.hint',
            scope: 'world',
            config: true,
            type: String,
            default: '',
            onChange: async (newApiKey) => {
                if (newApiKey && this.api && this.api.providerManager) {
                    console.log(`${this.NAME} | API key changed, testing connection and fetching models...`);
                    try {
                        // Re-initialize the provider with new key
                        await this.api.providerManager.initializeFromSettings();
                        
                        // Test connection and fetch models
                        const provider = this.api.providerManager.getCurrentProvider();
                        if (provider && typeof provider.getAvailableModelsFromAPI === 'function') {
                            await provider.getAvailableModelsFromAPI();
                            ui.notifications.info('API key validated and models refreshed');
                        } else {
                            ui.notifications.info('API key updated');
                        }
                    } catch (error) {
                        console.error(`${this.NAME} | Failed to validate API key:`, error);
                        ui.notifications.warn('API key may be invalid - please check your settings');
                    }
                }
            }
        });

        game.settings.register(this.ID, 'apiEndpoint', {
            name: 'spacebone.settings.apiEndpoint.name',
            hint: 'spacebone.settings.apiEndpoint.hint',
            scope: 'world',
            config: true,
            type: String,
            default: 'https://api.anthropic.com/v1/messages'
        });

        game.settings.register(this.ID, 'model', {
            name: 'spacebone.settings.model.name',
            hint: 'spacebone.settings.model.hint',
            scope: 'world',
            config: true,
            type: String,
            default: 'claude-haiku-4-5-20251001'
        });

        // Item Creation Settings
        game.settings.register(this.ID, 'folderName', {
            name: 'spacebone.settings.folderName.name',
            hint: 'spacebone.settings.folderName.hint',
            scope: 'world',
            config: true,
            type: String,
            default: 'Spacebone Items'
        });

        game.settings.register(this.ID, 'debugMode', {
            name: 'spacebone.settings.debugMode.name',
            hint: 'spacebone.settings.debugMode.hint',
            scope: 'world',
            config: true,
            type: Boolean,
            default: true
        });

        // Add a button in the settings to open the item creator
        game.settings.register(this.ID, 'openItemCreatorButton', {
            name: 'spacebone.settings.openItemCreator.name',
            hint: 'spacebone.settings.openItemCreator.hint',
            scope: 'client',
            config: true,
            type: Boolean,
            default: false,
            onChange: (value) => {
                if (value && game.user.isGM) {
                    // Reset the setting and open the dialog
                    game.settings.set(this.ID, 'openItemCreatorButton', false);
                    if (this.ui) {
                        this.ui.openItemCreatorDialog();
                    }
                }
            }
        });
    }

    /**
     * Setup FoundryVTT hooks
     */
    static setupHooks() {
        console.log(`${this.NAME} | Setting up hooks, ui instance:`, this.ui);
        
        // Handle socket events for multiplayer support
        Hooks.on('ready', () => {
            game.socket.on(`module.${this.ID}`, this.handleSocketEvent.bind(this));
        });
    }

    /**
     * Handle socket events for multiplayer functionality
     * @param {Object} data - Socket event data
     */
    static handleSocketEvent(data) {
        if (this.getSetting('debugMode')) {
            console.log(`${this.NAME} | Socket event received:`, data);
        }
    }

    /**
     * Get a module setting value
     * @param {string} settingName - Name of the setting
     * @returns {any} Setting value
     */
    static getSetting(settingName) {
        return game.settings.get(this.ID, settingName);
    }

    /**
     * Generate item data WITHOUT creating the document — the review/re-roll
     * flow's first half. Returns { llmData, systemItemData } or null.
     * (createItem below remains the one-shot path for backward compatibility.)
     */
    static async generateItemPreview(prompt) {
        const llmData = await this.api.generateItemData(prompt);
        if (!llmData) {
            ui.notifications.error('Failed to generate item data from LLM');
            return null;
        }
        let systemItemData;
        if (this.isPF2e() && this.pf2ItemFactory) {
            try {
                systemItemData = await this.pf2ItemFactory.createPF2Item(llmData);
            } catch (error) {
                console.error(`${this.NAME} | PF2e factory error, falling back to PF1:`, error);
                systemItemData = await this.itemFactory.createPF1Item(llmData);
            }
        } else {
            systemItemData = await this.itemFactory.createPF1Item(llmData);
        }
        if (!systemItemData) {
            ui.notifications.error('Failed to convert item data to system format');
            return null;
        }
        return { llmData, systemItemData };
    }

    /**
     * Second half of the review flow: create the document from already-built
     * system data, optionally with generated art and metadata flags.
     * @param {Object} systemItemData - factory output (valid Item.create data)
     * @param {Object} [extras] - { img, artMeta, sfxMeta }
     */
    static async finalizeItem(systemItemData, extras = {}) {
        if (extras.img) {
            systemItemData.img = extras.img;
            // House convention (docs/TOBIAS-NPC-CONVENTIONS.md #12): embed the
            // art inside the description so players can view it full-size.
            const desc = systemItemData.system?.description;
            if (desc && typeof desc.value === 'string' && !desc.value.includes(extras.img)) {
                desc.value += `<p><img src="${extras.img}" alt="${systemItemData.name}" /></p>`;
            }
        }
        systemItemData.flags = systemItemData.flags || {};
        systemItemData.flags[this.ID] = systemItemData.flags[this.ID] || {};
        if (extras.artMeta) systemItemData.flags[this.ID].art = extras.artMeta;
        if (extras.sfxMeta) systemItemData.flags[this.ID].sfx = extras.sfxMeta;
        // House convention #11: PF1 plays a sound per ACTION via
        // system.actions[].soundEffect — put the chosen clip there so the
        // sheet's Sound Effect field is populated and the attack audibly
        // fires (sighted immersion + blind-player cue), not just Maestro.
        if (extras.sfxMeta?.path && Array.isArray(systemItemData.system?.actions)) {
            for (const action of systemItemData.system.actions) {
                if (action && !action.soundEffect) action.soundEffect = extras.sfxMeta.path;
            }
        }
        const item = await Item.create(systemItemData);
        if (item) ui.notifications.info(`Created item: ${item.name}`);
        return item;
    }

    /**
     * Create an item using LLM assistance
     * @param {string} prompt - User prompt for item creation
     * @returns {Promise<Item|null>} Created item or null if failed
     */
    static async createItem(prompt) {
        try {
            if (this.getSetting('debugMode')) {
                console.log(`${this.NAME} | Creating item with prompt:`, prompt);
            }

            // Generate item data using LLM
            const itemData = await this.api.generateItemData(prompt);
            
            if (!itemData) {
                ui.notifications.error('Failed to generate item data from LLM');
                return null;
            }

            // Route to appropriate factory based on system
            let systemItemData;
            const systemId = this.getSystemId();
            
            if (this.isPF2e()) {
                // Try PF2e factory if available
                if (this.pf2ItemFactory) {
                    try {
                        systemItemData = await this.pf2ItemFactory.createPF2Item(itemData);
                        
                        if (!systemItemData) {
                            ui.notifications.error('Failed to convert item data to PF2e format');
                            return null;
                        }
                    } catch (error) {
                        console.error(`${this.NAME} | PF2e factory error, falling back to PF1:`, error);
                        ui.notifications.warn('PF2e item creation failed, attempting PF1 format instead');
                        // Fall through to PF1 as fallback
                        systemItemData = await this.itemFactory.createPF1Item(itemData);
                        
                        if (!systemItemData) {
                            ui.notifications.error('Failed to convert item data to PF1 format');
                            return null;
                        }
                    }
                } else {
                    // PF2e factory not available, fall back to PF1
                    console.warn(`${this.NAME} | PF2e factory not available, using PF1 factory as fallback`);
                    ui.notifications.warn('PF2e factory unavailable, creating item in PF1 format');
                    systemItemData = await this.itemFactory.createPF1Item(itemData);
                    
                    if (!systemItemData) {
                        ui.notifications.error('Failed to convert item data to PF1 format');
                        return null;
                    }
                }
            } else {
                // Default to PF1 (backward compatibility - this is the original behavior)
                systemItemData = await this.itemFactory.createPF1Item(itemData);
                
                if (!systemItemData) {
                    ui.notifications.error('Failed to convert item data to PF1 format');
                    return null;
                }
            }

            // Create the item directly in the world (no folder requirement)
            const item = await Item.create(systemItemData);

            if (item) {
                ui.notifications.info(`Created item: ${item.name}`);
                if (this.getSetting('debugMode')) {
                    console.log(`${this.NAME} | Created item:`, item);
                }
            }

            return item;

        } catch (error) {
            console.error(`${this.NAME} | Error creating item:`, error);
            ui.notifications.error('An error occurred while creating the item');
            return null;
        }
    }

    /**
     * Create a themed gang of 2-4 varied NPCs from one prompt (PF1 only).
     * See docs/TOBIAS-NPC-CONVENTIONS.md — members are cloned from the
     * nearest existing world actors and mutated, so house conventions
     * (custom skills, template classes, gear sounds) survive intact.
     */
    static async createGang(spec, onProgress) {
        if (!this.isPF1()) {
            ui.notifications.warn('Gang creation is PF1-only for now.');
            return null;
        }
        const { GangFactory } = await import('./factories/gang-factory.js');
        const factory = new GangFactory(this.api, this.cloneFactory);
        return factory.createGang(spec, onProgress);
    }

    /**
     * Create an actor from a user prompt (supports both PF1 and PF2e)
     * @param {string} prompt - User's actor description
     * @returns {Promise<Actor|null>} Created actor or null if failed
     */
    static async createActor(prompt) {
        try {
            const systemId = this.getSystemId();

            if (!this.api) {
                ui.notifications.error('Spacebone API not initialized.');
                return null;
            }

            // Generate actor data from LLM
            const actorData = await this.api.generateActorData(prompt.trim());
            
            if (!actorData) {
                ui.notifications.error('Failed to generate actor data from LLM');
                return null;
            }

            let systemActorData;

            if (this.isPF2e()) {
                // PF2e actor creation
                if (!this.pf2ActorFactory) {
                    ui.notifications.error('PF2e actor factory not available.');
                    return null;
                }

                systemActorData = await this.pf2ActorFactory.createPF2Actor(actorData);
                
                if (!systemActorData) {
                    ui.notifications.error('Failed to convert actor data to PF2e format');
                    return null;
                }
            } else if (this.isPF1()) {
                // PF1 actor creation
                if (!this.pf1ActorFactory) {
                    ui.notifications.error('PF1 actor factory not available.');
                    return null;
                }

                systemActorData = await this.pf1ActorFactory.createPF1Actor(actorData);
                
                if (!systemActorData) {
                    ui.notifications.error('Failed to convert actor data to PF1 format');
                    return null;
                }
            } else {
                ui.notifications.warn('Actor creation is currently only supported for Pathfinder 1e and 2e.');
                return null;
            }

            // Create the actor in FoundryVTT
            const actor = await Actor.create(systemActorData, { renderSheet: true });
            
            if (actor) {
                console.log(`${this.NAME} | Created actor: ${actor.name}`);
                
                // Verify actor creation if MCP helper is available
                if (this.mcpHelper) {
                    const verification = await this.mcpHelper.verifyActor(actor);
                    if (!verification.valid) {
                        console.warn(`${this.NAME} | Actor verification issues:`, verification.issues);
                    } else {
                        console.log(`${this.NAME} | Actor verified successfully:`, verification.details);
                    }
                }
            }

            return actor;

        } catch (error) {
            console.error(`${this.NAME} | Error creating actor:`, error);
            ui.notifications.error(`Failed to create actor: ${error.message}`);
            return null;
        }
    }
    /**
     * Create a ship from a user prompt
     * @param {string} prompt - Ship description
     * @returns {Promise<Actor|null>} Created ship actor
     */
    static async createShip(prompt) {
        try {
            if (!this.shipFactory) {
                ui.notifications.error('Ship factory not available. Is ship-combat-pf1 module active?');
                return null;
            }

            const shipData = await this.api.generateShipData(prompt);
            if (!shipData) {
                ui.notifications.error('Failed to generate ship data from LLM');
                return null;
            }

            return await this.shipFactory.createShip(shipData);
        } catch (error) {
            console.error(`${this.NAME} | Error creating ship:`, error);
            ui.notifications.error(`Failed to create ship: ${error.message}`);
            return null;
        }
    }

    /**
     * Clone an existing actor with mutations
     * @param {string} sourceActorId - ID of the actor to clone
     * @param {string} prompt - Description of changes to apply
     * @returns {Promise<Actor|null>} Created actor
     */
    static async cloneActor(sourceActorId, prompt) {
        try {
            console.log(`${this.NAME} | cloneActor called — sourceId: "${sourceActorId}", prompt: "${prompt}"`);
            console.log(`${this.NAME} | cloneFactory available: ${!!this.cloneFactory}`);

            if (!this.cloneFactory) {
                ui.notifications.error('Clone factory not available.');
                return null;
            }

            const sourceActor = game.actors.get(sourceActorId);
            if (!sourceActor) {
                ui.notifications.error('Source actor not found.');
                return null;
            }

            // Build a summary of the source actor for the LLM
            const sourceItems = sourceActor.items.map(i => `${i.type}: ${i.name}`);
            const sourceRace = sourceActor.items.find(i => i.type === 'race')?.name || 'Unknown';
            const sourceClass = sourceActor.items.find(i => i.type === 'class')?.name || 'Unknown';
            const sourceSummary = `Name: ${sourceActor.name}\nRace: ${sourceRace}\nClass: ${sourceClass}\nLevel: ${sourceActor.system?.details?.level?.value || 'unknown'}\nAlignment: ${sourceActor.system?.details?.alignment || 'unknown'}`;

            const context = { sourceActorSummary: sourceSummary };
            const mutations = await this.api.generateCloneData(prompt, context);

            if (!mutations) {
                ui.notifications.error('Failed to generate clone mutations from LLM');
                return null;
            }

            // If the user specified a name in quotes, force it
            const nameMatch = prompt.match(/['"]([^'"]+)['"]/);
            if (nameMatch) {
                console.log(`${this.NAME} | User specified name in quotes: "${nameMatch[1]}" — overriding LLM name "${mutations.name}"`);
                mutations.name = nameMatch[1];
            }

            // If "named X" pattern, extract the name
            if (!nameMatch) {
                const namedMatch = prompt.match(/named\s+(\S+(?:\s+\S+)?)/i);
                if (namedMatch) {
                    console.log(`${this.NAME} | User specified "named ${namedMatch[1]}" — overriding LLM name "${mutations.name}"`);
                    mutations.name = namedMatch[1].replace(/['"]/g, '');
                }
            }

            console.log(`${this.NAME} | Final mutations:`, mutations);

            return await this.cloneFactory.cloneAndMutate(sourceActorId, mutations);
        } catch (error) {
            console.error(`${this.NAME} | Error cloning actor:`, error);
            ui.notifications.error(`Failed to clone actor: ${error.message}`);
            return null;
        }
    }

    /**
     * Create a roll table from a user prompt
     * @param {string} prompt - Table description
     * @returns {Promise<RollTable|null>} Created table
     */
    static async createRollTable(prompt) {
        try {
            if (!this.tableFactory) {
                ui.notifications.error('Table factory not available.');
                return null;
            }

            const tableData = await this.api.generateTableData(prompt);
            if (!tableData) {
                ui.notifications.error('Failed to generate table data from LLM');
                return null;
            }

            return await this.tableFactory.createTable(tableData);
        } catch (error) {
            console.error(`${this.NAME} | Error creating roll table:`, error);
            ui.notifications.error(`Failed to create roll table: ${error.message}`);
            return null;
        }
    }
}

// Hook registration for RollTableDirectory
Hooks.on("renderRollTableDirectory", (app, html, data) => {
    if (!game.user.isGM) return;

    if (game.release.generation >= 13) {
        const footer = html.querySelector('.directory-footer');
        if (!footer || footer.querySelector('#spaceboneTableButton')) return;

        const section = document.createElement('section');
        footer.append(section);
        section.classList.add('spacebone-generator', 'button-div');

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.classList.add('create-entity', 'spaceboneButton');
        btn.id = 'spaceboneTableButton';
        section.append(btn);
        btn.addEventListener('click', () => {
            if (Spacebone.ui) Spacebone.ui.openTableCreatorDialog();
        });
        const icon = document.createElement('i');
        icon.classList.add('fas', 'fa-skull');
        btn.appendChild(icon);
        btn.appendChild(document.createTextNode('Spacebone'));
    } else {
        if (html.find('#spaceboneTableButton').length > 0) return;
        const btn = $("<button id='spaceboneTableButton' class='create-entity spaceboneButton'><i class='fas fa-skull'></i>Spacebone</button>");
        html.find(".directory-footer").append(btn);
        btn.click(() => { if (Spacebone.ui) Spacebone.ui.openTableCreatorDialog(); });
    }
});

// Hook registration for ActorDirectory - match item directory pattern exactly
Hooks.on("renderActorDirectory", (app, html, data) => {
    // Only show for GMs
    if (!game.user.isGM) return;

    // Show in both PF1 and PF2e
    const systemId = game.system?.id;
    if (systemId !== 'pf1' && systemId !== 'pf2e') return;

    // Copy item directory pattern exactly
    if (game.release.generation >= 13) {
        // For v13+, html is a raw DOM element
        const footer = html.querySelector('.directory-footer');
        if (!footer) return;
        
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
        spaceboneButton.addEventListener('click', () => {
            if (Spacebone.ui) {
                Spacebone.ui.openActorCreatorDialog();
            }
        });
        const icon = document.createElement('i');
        icon.classList.add('fas', 'fa-skull'); // Skull icon for Spacebone!
        spaceboneButton.appendChild(icon);
        const innerText = document.createTextNode('Spacebone');
        spaceboneButton.appendChild(innerText);

        // Gang button (PF1 only)
        if (game.system.id === 'pf1' && !footer.querySelector('#spaceboneGangButton')) {
            const gangButton = document.createElement('button');
            gangButton.type = 'button';
            gangButton.classList.add('create-entity', 'spaceboneButton');
            gangButton.id = 'spaceboneGangButton';
            section.append(gangButton);
            gangButton.addEventListener('click', () => Spacebone.ui?.openGangCreatorDialog());
            const gicon = document.createElement('i');
            gicon.classList.add('fas', 'fa-users');
            gangButton.appendChild(gicon);
            gangButton.appendChild(document.createTextNode('Gang'));
        }
    }
    else {
        // For legacy versions, html is a jQuery object
        if (html.find('#spaceboneActorButton').length > 0) return;

        const spaceboneButton = $("<button id='spaceboneActorButton' class='create-entity spaceboneButton'><i class='fas fa-skull'></i>Spacebone</button>");
        html.find(".directory-footer").append(spaceboneButton);
        spaceboneButton.click(() => {
            if (Spacebone.ui) {
                Spacebone.ui.openActorCreatorDialog();
            }
        });
        if (game.system.id === 'pf1') {
            const gangButton = $("<button id='spaceboneGangButton' class='create-entity spaceboneButton'><i class='fas fa-users'></i>Gang</button>");
            html.find(".directory-footer").append(gangButton);
            gangButton.click(() => Spacebone.ui?.openGangCreatorDialog());
        }
    }
});

// Hook registration exactly like pf1-magic-item-gen
Hooks.on("renderItemDirectory", (app, html, data) => {
    // Only show for GMs
    if (!game.user.isGM) return;

    // Copy pf1-magic-item-gen code exactly
    if (game.release.generation >= 13) {
        // For v13+, html is a raw DOM element
        const footer = html.querySelector('.directory-footer');
        if (!footer) return;
        
        // Check if button already exists
        if (footer.querySelector('#spaceboneButton')) return;
        
        const section = document.createElement('section');
        footer.append(section);
        section.classList.add('spacebone-generator', 'button-div');
        
        const spaceboneButton = document.createElement('button');
        spaceboneButton.type = 'button';
        spaceboneButton.classList.add('create-entity', 'spaceboneButton');
        spaceboneButton.id = 'spaceboneButton';
        section.append(spaceboneButton);
        spaceboneButton.addEventListener('click', () => {
            if (Spacebone.ui) {
                Spacebone.ui.openItemCreatorDialog();
            }
        });
        const icon = document.createElement('i');
        icon.classList.add('fas', 'fa-skull'); // Skull icon for Spacebone!
        spaceboneButton.appendChild(icon);
        const innerText = document.createTextNode('Spacebone');
        spaceboneButton.appendChild(innerText);
    }
    else {
        // For legacy versions, html is a jQuery object
        if (html.find('#spaceboneButton').length > 0) return;
        
        const spaceboneButton = $("<button id='spaceboneButton' class='create-entity spaceboneButton'><i class='fas fa-skull'></i>Spacebone</button>");
        html.find(".directory-footer").append(spaceboneButton);
        spaceboneButton.click(() => {
            if (Spacebone.ui) {
                Spacebone.ui.openItemCreatorDialog();
            }
        });
    }
});

// Initialize module when ready
Hooks.once('ready', async () => {
    // Only initialize for GMs
    if (game.user.isGM) {
        await Spacebone.initialize();
    }
});

// Make Spacebone available globally for console access and other modules
globalThis.Spacebone = Spacebone;
