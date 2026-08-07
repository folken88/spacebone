/**
 * ArtGenerator — item art via OpenRouter image models.
 * -----------------------------------------------------------------
 * Pure generation + storage; no UI. The review dialog owns presentation.
 *
 * OpenRouter image generation rides the chat-completions endpoint with
 * modalities ["image","text"]; the image returns as a base64 data URL in
 * choices[0].message.images[0].image_url.url. Default model is set in
 * module settings (artModel) so swaps need no code change.
 */

const MODULE_ID = 'folken-games-spacebone';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const TIMEOUT_MS = 60000;

export class ArtGenerator {

    static get enabled() {
        return game.settings.get(MODULE_ID, 'artEnabled')
            && !!game.settings.get(MODULE_ID, 'artApiKey');
    }

    /**
     * Build the image prompt from item data + world style settings + per-run notes.
     * Kept as its own method so the review dialog can show/edit what will be sent.
     */
    static buildPrompt(itemData, artNotes = '') {
        const style = game.settings.get(MODULE_ID, 'artStylePrompt') || '';
        const setting = game.settings.get(MODULE_ID, 'settingDescription') || '';
        const avoid = game.settings.get(MODULE_ID, 'artAvoid') || '';

        const parts = [
            'Illustration of a single fantasy RPG item, centered, on a plain dark neutral background, no text, no watermark, no border.',
            `Item: ${itemData.name || 'item'} — a ${itemData.subType || itemData.type || 'object'}.`,
            itemData.description ? `Appearance: ${String(itemData.description).slice(0, 600)}` : '',
            setting ? `Setting: ${setting}` : '',
            style ? `Art style: ${style}` : '',
            artNotes ? `Additional direction: ${artNotes}` : '',
            avoid ? `Avoid: ${avoid}` : '',
        ];
        return parts.filter(Boolean).join('\n');
    }

    /**
     * Generate one image. Returns { dataUrl, prompt, model } or throws.
     * dataUrl is a base64 data: URL kept in memory until the GM accepts.
     */
    static async generate(itemData, artNotes = '') {
        const apiKey = game.settings.get(MODULE_ID, 'artApiKey');
        if (!apiKey) throw new Error('No OpenRouter API key set (module settings).');
        const model = game.settings.get(MODULE_ID, 'artModel') || 'google/gemini-2.5-flash-image';
        const prompt = this.buildPrompt(itemData, artNotes);

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
        let resp;
        try {
            resp = await fetch(OPENROUTER_URL, {
                method: 'POST',
                signal: controller.signal,
                headers: {
                    'Authorization': `Bearer ${apiKey}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    model,
                    modalities: ['image', 'text'],
                    messages: [{ role: 'user', content: prompt }],
                }),
            });
        } finally {
            clearTimeout(timer);
        }

        if (!resp.ok) {
            const body = await resp.text().catch(() => '');
            if (resp.status === 401) throw new Error('API key issue — OpenRouter rejected the key.');
            if (resp.status === 429) throw new Error('Rate limit from OpenRouter — wait a moment.');
            throw new Error(`OpenRouter error ${resp.status}: ${body.slice(0, 200)}`);
        }

        const json = await resp.json();
        const images = json?.choices?.[0]?.message?.images;
        const dataUrl = images?.[0]?.image_url?.url;
        if (!dataUrl || !dataUrl.startsWith('data:image/')) {
            throw new Error(`Model "${model}" returned no image — it may not support image output.`);
        }
        return { dataUrl, prompt, model };
    }

    /**
     * Upload a data: URL into Foundry storage.
     * Returns the server path usable as item.img.
     */
    static async store(dataUrl, itemName) {
        const [head, b64] = dataUrl.split(',');
        const mime = head.match(/^data:([^;]+);/)?.[1] || 'image/png';
        const ext = mime.split('/')[1].replace('jpeg', 'jpg');
        const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
        const slug = (itemName || 'item').slugify ? itemName.slugify({ strict: true })
            : String(itemName || 'item').toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const filename = `${slug}-${Date.now()}.${ext}`;
        const dir = await this._ensureDir('art');
        const file = new File([bytes], filename, { type: mime });
        const FP = foundry.applications?.apps?.FilePicker?.implementation ?? FilePicker;
        const result = await FP.upload('data', dir, file, {}, { notify: false });
        if (!result?.path) throw new Error('Upload failed — check server storage permissions.');
        await logGeneratedAsset({ kind: 'art', path: result.path, item: itemName });
        return result.path;
    }

    static async _ensureDir(sub) {
        return ensureGeneratedDir(sub);
    }
}

/** Shared: Data/spacebone-generated/<world-id>/<sub>, created on demand. */
export async function ensureGeneratedDir(sub) {
    const FP = foundry.applications?.apps?.FilePicker?.implementation ?? FilePicker;
    const root = 'spacebone-generated';
    const worldDir = `${root}/${game.world.id}`;
    const dir = `${worldDir}/${sub}`;
    for (const d of [root, worldDir, dir]) {
        try { await FP.createDirectory('data', d); }
        catch (e) { if (!String(e).includes('EEXIST') && !String(e?.message).includes('EEXIST')) { /* exists or created */ } }
    }
    return dir;
}

/** Shared: append to the generatedAssets world-setting log (capped). */
export async function logGeneratedAsset(entry) {
    try {
        const log = game.settings.get(MODULE_ID, 'generatedAssets') || [];
        log.push({ ...entry, ts: Date.now() });
        while (log.length > 500) log.shift();
        await game.settings.set(MODULE_ID, 'generatedAssets', log);
    } catch (e) {
        console.warn('Spacebone | could not record generated asset', e);
    }
}
