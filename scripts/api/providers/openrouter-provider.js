/**
 * OpenRouter provider — OpenAI-compatible chat completions via openrouter.ai.
 *
 * Exists because api.openai.com refuses browser CORS from a Foundry origin
 * (seen live 2026-08-09: "No 'Access-Control-Allow-Origin' header"), while
 * OpenRouter explicitly supports browser calls. Same request/response wire
 * format as OpenAI, so this subclasses OpenAIProvider and only changes
 * identity, endpoint, model list, and validation. One key can also serve the
 * art generator (both are OpenRouter).
 */

import { OpenAIProvider } from './openai-provider.js';

export class OpenRouterProvider extends OpenAIProvider {
    constructor(config) {
        super(config);
        this.config.endpoint = config?.endpoint || 'https://openrouter.ai/api/v1/chat/completions';
        this.config.model = config?.model || 'anthropic/claude-sonnet-4.5';
    }

    validateConfiguration() {
        if (!this.config.apiKey) {
            this.debug('No API key provided');
            return false;
        }
        if (!this.config.endpoint.includes('openrouter.ai')) {
            this.debug('Invalid OpenRouter endpoint');
            return false;
        }
        // Any model id is permitted — OpenRouter routes hundreds; the list
        // below is suggestions, not a whitelist.
        return true;
    }

    static getDisplayName() { return 'OpenRouter (any model)'; }

    static getId() { return 'openrouter'; }

    static getDefaultConfig() {
        return {
            endpoint: 'https://openrouter.ai/api/v1/chat/completions',
            model: 'anthropic/claude-sonnet-4.5',
        };
    }

    static getAvailableModels() {
        return [
            { id: 'anthropic/claude-sonnet-4.5', name: 'Claude Sonnet 4.5 (recommended)' },
            { id: 'anthropic/claude-haiku-4.5', name: 'Claude Haiku 4.5 (fast/cheap)' },
            { id: 'openai/gpt-4o', name: 'GPT-4o' },
            { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
            { id: 'meta-llama/llama-3.3-70b-instruct', name: 'Llama 3.3 70B' },
        ];
    }

    /** OpenRouter lists models on a public endpoint. */
    async getAvailableModelsFromAPI() {
        try {
            const resp = await fetch('https://openrouter.ai/api/v1/models', {
                headers: { 'Authorization': `Bearer ${this.config.apiKey}` },
            });
            if (!resp.ok) return this.constructor.getAvailableModels();
            const json = await resp.json();
            const models = (json?.data ?? [])
                .filter(m => !m.id.includes('image') && !m.id.includes('audio'))
                .slice(0, 100)
                .map(m => ({ id: m.id, name: m.name || m.id }));
            return models.length ? models : this.constructor.getAvailableModels();
        } catch (_e) {
            return this.constructor.getAvailableModels();
        }
    }
}
