/**
 * ReviewDialog — the accept/re-roll gate between generation and Item.create.
 * -----------------------------------------------------------------
 * Shows the generated stats, the art candidate, and the sfx candidates;
 * lets the GM re-roll any of the three (with an optional adjustment note)
 * before anything touches the world. Resolves with:
 *   { action: 'create', sfxIndex }        — make the item
 *   { action: 'reroll-item'|'reroll-art'|'reroll-sfx', note }
 *   { action: 'cancel' }
 * The orchestrator (spacebone-ui) owns the loop; this class only renders
 * one round and reports the GM's decision.
 */

export class ReviewDialog {

    /**
     * @param {Object} p
     * @param {Object} p.llmData        raw LLM item data (name, description, mechanical…)
     * @param {Object} p.artResult      { dataUrl } | { error } | null (disabled)
     * @param {Array}  p.sfxResults    [{ dataUrl, index } | { error, index }] | null
     */
    static show({ llmData, artResult, sfxResults }) {
        return new Promise((resolve) => {
            let resolved = false;
            const done = (v) => { if (!resolved) { resolved = true; resolve(v); } };

            const dialog = new Dialog({
                title: `Review: ${llmData.name || 'Generated Item'}`,
                content: this._html(llmData, artResult, sfxResults),
                buttons: {
                    create: {
                        icon: '<i class="fas fa-check"></i>',
                        label: 'Create Item',
                        callback: (html) => {
                            const sel = html.find('input[name="sb-sfx-pick"]:checked').val();
                            done({ action: 'create', sfxIndex: sel === undefined || sel === 'none' ? null : Number(sel) });
                        },
                    },
                    cancel: {
                        icon: '<i class="fas fa-times"></i>',
                        label: 'Cancel',
                        callback: () => done({ action: 'cancel' }),
                    },
                },
                default: 'create',
                close: () => done({ action: 'cancel' }),
                render: (html) => {
                    const note = () => html.find('#sb-adjust-note').val().trim();
                    html.find('[data-sb-reroll]').on('click', (ev) => {
                        ev.preventDefault();
                        const kind = ev.currentTarget.dataset.sbReroll;
                        done({ action: `reroll-${kind}`, note: note() });
                        dialog.close();
                    });
                },
            }, { width: 560, classes: ['dialog', 'spacebone-review'] });
            dialog.render(true);
        });
    }

    static _esc(s) {
        return String(s ?? '').replace(/[&<>"']/g, c =>
            ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    static _html(llmData, artResult, sfxResults) {
        const esc = this._esc.bind(this);

        const statsBlock = `
          <div class="sb-review-stats" style="max-height:180px;overflow-y:auto;border:1px solid #7773;border-radius:4px;padding:.5rem;margin-bottom:.5rem;">
            <b>${esc(llmData.name)}</b> — ${esc(llmData.type)}${llmData.subType ? ` (${esc(llmData.subType)})` : ''},
            ${esc(llmData.price ?? '?')} gp
            <p style="margin:.4rem 0;">${esc(String(llmData.description || '').slice(0, 500))}</p>
            ${llmData.mechanical?.effects ? `<p style="margin:.2rem 0;"><i>Effects:</i> ${esc(String(llmData.mechanical.effects).slice(0, 300))}</p>` : ''}
            <button type="button" data-sb-reroll="item" style="width:auto;"><i class="fas fa-dice"></i> Re-roll Stats</button>
          </div>`;

        let artBlock = '';
        if (artResult) {
            artBlock = `
              <div class="sb-review-art" style="border:1px solid #7773;border-radius:4px;padding:.5rem;margin-bottom:.5rem;text-align:center;">
                ${artResult.dataUrl
                    ? `<img src="${artResult.dataUrl}" alt="generated art" style="max-width:100%;max-height:220px;border-radius:4px;"/>`
                    : `<p style="color:#c66;">Art failed: ${esc(artResult.error || 'unknown error')}</p>`}
                <div><button type="button" data-sb-reroll="art" style="width:auto;"><i class="fas fa-dice"></i> Re-roll Art</button></div>
              </div>`;
        }

        let sfxBlock = '';
        if (sfxResults && sfxResults.length) {
            const rows = sfxResults.map((r) => r.dataUrl
                ? `<label style="display:flex;align-items:center;gap:.5rem;margin:.25rem 0;">
                     <input type="radio" name="sb-sfx-pick" value="${r.index}" ${r.index === 0 ? 'checked' : ''}/>
                     Option ${r.index + 1}
                     <audio controls preload="auto" src="${r.dataUrl}" style="height:28px;flex:1;"></audio>
                   </label>`
                : `<p style="color:#c66;margin:.25rem 0;">Option ${r.index + 1} failed: ${this._esc(r.error)}</p>`
            ).join('');
            sfxBlock = `
              <div class="sb-review-sfx" style="border:1px solid #7773;border-radius:4px;padding:.5rem;margin-bottom:.5rem;">
                <b>Sound effect</b> — pick one (or none):
                ${rows}
                <label style="display:flex;align-items:center;gap:.5rem;margin:.25rem 0;">
                  <input type="radio" name="sb-sfx-pick" value="none"/> No sound
                </label>
                <button type="button" data-sb-reroll="sfx" style="width:auto;"><i class="fas fa-dice"></i> Re-roll Sounds</button>
              </div>`;
        }

        return `
          <div class="spacebone-review-body">
            ${statsBlock}
            ${artBlock}
            ${sfxBlock}
            <div class="form-group" style="margin-top:.25rem;">
              <label for="sb-adjust-note">Adjustment notes (used by whichever Re-roll you click)</label>
              <input type="text" id="sb-adjust-note" placeholder="e.g. make it bronze and barnacle-crusted, less cartoonish"/>
            </div>
          </div>`;
    }
}
