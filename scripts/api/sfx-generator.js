/**
 * SfxGenerator — item sound effects via the ElevenLabs sound-generation API.
 * -----------------------------------------------------------------
 * Pure generation + storage; no UI. The review dialog owns audition/selection.
 *
 * The API returns ONE mp3 per call, so "pick between N options" (the
 * ElevenLabs web-UI flow Tobias wants) is N parallel calls — each costs
 * credits, so the variant count is a setting (default 2, max 4).
 */

import { ensureGeneratedDir, logGeneratedAsset } from './art-generator.js';

const MODULE_ID = 'folken-games-spacebone';
const ELEVENLABS_URL = 'https://api.elevenlabs.io/v1/sound-generation';
const TIMEOUT_MS = 60000;

export class SfxGenerator {

    static get enabled() {
        return game.settings.get(MODULE_ID, 'sfxEnabled')
            && !!game.settings.get(MODULE_ID, 'sfxApiKey');
    }

    /**
     * Build a short sound-design prompt from the item.
     * Sounds describe the item being USED, not ambience.
     */
    static buildPrompt(itemData, sfxNotes = '') {
        const bits = [];
        const type = (itemData.type || '').toLowerCase();
        const name = itemData.name || 'item';
        if (type === 'spell') bits.push(`spell casting sound effect for "${name}": arcane energy release`);
        else if (type === 'weapon') bits.push(`weapon sound effect for "${name}": a strike or swing with impact`);
        else if (type === 'armor' || type === 'shield') bits.push(`armor sound effect for "${name}": being donned or struck`);
        else if (type === 'consumable') bits.push(`sound effect for using the consumable "${name}"`);
        else bits.push(`magical item activation sound effect for "${name}"`);
        if (itemData.mechanical?.effects) bits.push(`character: ${String(itemData.mechanical.effects).slice(0, 200)}`);
        if (sfxNotes) bits.push(`direction: ${sfxNotes}`);
        bits.push('short, single event, no music, no voice');
        return bits.join('. ');
    }

    /**
     * Generate N candidate clips. Returns array of
     * { dataUrl, prompt, index } — failures return { error, index } so the
     * dialog can show partial results (one bad call must not kill the batch).
     */
    static async generate(itemData, sfxNotes = '') {
        const apiKey = game.settings.get(MODULE_ID, 'sfxApiKey');
        if (!apiKey) throw new Error('No ElevenLabs API key set (module settings).');
        const n = Math.max(1, Math.min(4, Number(game.settings.get(MODULE_ID, 'sfxVariants')) || 2));
        const prompt = this.buildPrompt(itemData, sfxNotes);

        const calls = Array.from({ length: n }, (_, i) => this._one(apiKey, prompt, i));
        return Promise.all(calls);
    }

    static async _one(apiKey, prompt, index) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
        try {
            const resp = await fetch(ELEVENLABS_URL, {
                method: 'POST',
                signal: controller.signal,
                headers: {
                    'xi-api-key': apiKey,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ text: prompt }),
            });
            if (!resp.ok) {
                const body = await resp.text().catch(() => '');
                if (resp.status === 401) return { error: 'API key issue — ElevenLabs rejected the key.', index };
                if (resp.status === 429) return { error: 'Rate limit from ElevenLabs.', index };
                return { error: `ElevenLabs error ${resp.status}: ${body.slice(0, 150)}`, index };
            }
            const buf = await resp.arrayBuffer();
            const b64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
            return { dataUrl: `data:audio/mpeg;base64,${b64}`, prompt, index };
        } catch (e) {
            return { error: e.name === 'AbortError' ? 'Timed out after 60s.' : String(e.message || e), index };
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * Upload the chosen clip. Returns the server path.
     */
    static async store(dataUrl, itemName) {
        const b64 = dataUrl.split(',')[1];
        const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
        const slug = String(itemName || 'item').toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const filename = `${slug}-${Date.now()}.mp3`;
        const dir = await ensureGeneratedDir('sfx');
        const file = new File([bytes], filename, { type: 'audio/mpeg' });
        const FP = foundry.applications?.apps?.FilePicker?.implementation ?? FilePicker;
        const result = await FP.upload('data', dir, file, {}, { notify: false });
        if (!result?.path) throw new Error('Upload failed — check server storage permissions.');
        await logGeneratedAsset({ kind: 'sfx', path: result.path, item: itemName });
        return result.path;
    }

    /**
     * If Maestro (our fork) is active, wire the sound as the item's Item Track
     * so it auto-plays when the item is rolled. Maestro plays a PlaylistSound
     * by (playlistId, trackId) — a raw file path won't do — so the clip is
     * added to a "Spacebone SFX" playlist (created on first use) and the
     * item's maestro flags point at that entry.
     */
    static async attachMaestroTrack(item, sfxPath) {
        if (!game.settings.get(MODULE_ID, 'sfxMaestroTrack')) return false;
        if (!game.modules.get('maestro')?.active) return false;
        try {
            let playlist = game.playlists.contents.find(p => p.name === 'Spacebone SFX');
            if (!playlist) playlist = await Playlist.create({ name: 'Spacebone SFX', mode: -1 });
            const [sound] = await playlist.createEmbeddedDocuments('PlaylistSound',
                [{ name: item.name, path: sfxPath, repeat: false, volume: 0.8 }]);
            await item.update({
                'flags.maestro.playlist': playlist.id,
                'flags.maestro.track': sound.id,
            });
            return true;
        } catch (e) {
            console.warn('Spacebone | could not set Maestro item track', e);
            return false;
        }
    }
}
