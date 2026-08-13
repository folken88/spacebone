/**
 * SpaceboneProgress — a 50%-transparent activity bar across the bottom of
 * the canvas (anchored just above the macro hotbar) shown while generation
 * runs, naming the phase it's waiting on ("Generating item stats…",
 * "Painting art…"). Requested by Tobias 2026-08-13.
 *
 * Singleton, pointer-transparent, self-styling (injects its own <style>
 * once). Phase-based indeterminate shimmer — the pipeline has no reliable
 * percentages, so honesty over fake numbers.
 */

export class SpaceboneProgress {
    static _el = null;

    static _ensureStyles() {
        if (document.getElementById('spacebone-progress-style')) return;
        const style = document.createElement('style');
        style.id = 'spacebone-progress-style';
        style.textContent = `
          #spacebone-progress {
            position: fixed;
            left: 50%;
            transform: translateX(-50%);
            bottom: 84px; /* just above the macro hotbar */
            width: min(720px, 60vw);
            z-index: 68;  /* above canvas, below dialogs/notifications */
            pointer-events: none;
            background: rgba(15, 15, 25, 0.5);
            border: 1px solid rgba(255, 255, 255, 0.25);
            border-radius: 6px;
            padding: 6px 14px 8px;
            color: #eee;
            font-family: Signika, sans-serif;
            font-size: 13px;
            text-shadow: 0 1px 2px #000;
            backdrop-filter: blur(2px);
          }
          #spacebone-progress .sb-progress-label { display: block; text-align: center; margin-bottom: 4px; }
          #spacebone-progress .sb-progress-track {
            height: 5px; border-radius: 3px; overflow: hidden;
            background: rgba(255,255,255,0.15);
          }
          #spacebone-progress .sb-progress-fill {
            height: 100%; width: 40%;
            border-radius: 3px;
            background: linear-gradient(90deg, rgba(126,200,227,.2), rgba(126,200,227,.9), rgba(126,200,227,.2));
            animation: sb-progress-slide 1.6s ease-in-out infinite;
          }
          @keyframes sb-progress-slide {
            0%   { margin-left: -40%; }
            100% { margin-left: 100%; }
          }`;
        document.head.appendChild(style);
    }

    /** Show the bar (creating it if needed) with the given phase text. */
    static show(text) {
        this._ensureStyles();
        if (!this._el) {
            this._el = document.createElement('div');
            this._el.id = 'spacebone-progress';
            this._el.innerHTML = `
              <span class="sb-progress-label"></span>
              <div class="sb-progress-track"><div class="sb-progress-fill"></div></div>`;
            document.body.appendChild(this._el);
        }
        this.update(text);
    }

    /** Update the phase text (shows the bar if hidden). */
    static update(text) {
        if (!this._el) return this.show(text);
        const label = this._el.querySelector('.sb-progress-label');
        if (label) label.textContent = text ?? '';
    }

    static hide() {
        this._el?.remove();
        this._el = null;
    }
}
