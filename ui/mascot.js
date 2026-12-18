/* Kai’s Dot appearance. The legacy mascot endpoint keeps saved colors compatible. */
'use strict';
(() => {
  const HEX = /^#[0-9a-f]{6}$/i;
  const KAI = { kind: 'kai', name: 'Kai', body: 'boxy', hair: 'spiky', eyes: 'big', accessory: 'none', colors: { hair: '#3d302e', skin: '#f4c398', outfit: '#302825', eyes: '#d99a46' } };
  function svg(m, opts = {}) {
    const library = window.noctisPortraitLayers;
    if (!library) return '';
    const hair = library.hair[m.hair] || library.hair.spiky;
    const eye = library.expression[m.eyes] || library.expression.big;
    const expr = opts.expr || 'idle';
    const colorSteps = {
      hair: [0, -.18, -.4, -.45, .25, .33],
      skin: [0, -.34, -.1, -.06],
      eyes: [0, -.45],
      outfit: [0, .35],
    };
    const shade = (color, amount) => '#' + [1, 3, 5].map((i) => {
      const c = Number.parseInt(color.slice(i, i + 2), 16);
      return Math.round(amount < 0 ? c * (1 + amount) : c + (255 - c) * amount).toString(16).padStart(2, '0');
    }).join('');
    const palette = new Map();
    for (const [part, steps] of Object.entries(colorSteps)) {
      const color = HEX.test(m.colors[part]) ? m.colors[part] : KAI.colors[part];
      for (const step of steps) palette.set(shade(library.colors[part], step), shade(color, step));
    }
    const svg = [library.body, hair[0], library.head[m.body] || library.head.boxy, eye[expr] || eye.idle, hair[1], library.accessory[m.accessory] || library.accessory.none]
      .join('').replace(/#[a-f0-9]{6}/gi, (color) => palette.get(color) || color);
    return `<svg class="face-svg" viewBox="0 0 128 128" data-expr="${expr}" role="img" aria-label="Kai’s illustrated portrait">${svg}</svg>`;
  }

  let current = KAI;
  const listeners = new Set();
  const api = (p, o) => (window.kaizenTeam ? window.kaizenTeam.api(p, o) : Promise.reject(new Error('not ready')));

  function avatar(el, m = current) {
    if (!el) return;
    if (m.kind === 'kai') {
      el.replaceChildren();
      el.removeAttribute('data-face-key');
      el.insertAdjacentHTML('beforeend', '<span class="dot-original face" data-char="kai"></span>');
    } else el.innerHTML = svg(m);
  }
  async function load() {
    try { const j = await api('/api/mascot'); current = j.mascot || KAI; } catch { /* offline or older server */ }
    listeners.forEach((f) => f(current));
    return current;
  }

  // ---------- builder ----------
  let draft = null;
  let expression = 'idle';
  const poses = { idle: 'At rest', speakSoft: 'Speaking softly', speak: 'Speaking', blink: 'Blinking', think: 'Thinking', cheer: 'Cheering', focus: 'Focused', skeptical: 'Skeptical', stuck: 'Sad', surprised: 'Surprised', happy: 'Laughing', sleepy: 'Tired' };
  const originalCells = {
    idle: ['speech', 0, 0], speakSoft: ['speech', 1, 0], speak: ['speech', 2, 0],
    blink: ['speech', 0, 1], think: ['speech', 1, 1], cheer: ['speech', 2, 1],
    focus: ['reactions', 0, 0], skeptical: ['reactions', 1, 0], stuck: ['reactions', 2, 0],
    surprised: ['reactions', 0, 1], happy: ['reactions', 1, 1], sleepy: ['reactions', 2, 1],
  };

  function renderBuilder() {
    const b = document.getElementById('mascot-body');
    const cell = draft.kind === 'kai' && originalCells[expression];
    const art = cell
      ? `<span class="dot-original face portrait-cell-${cell[1]}-${cell[2]}" data-char="kai" data-atlas="${cell[0]}" data-expression="${expression}" role="img" aria-label="Kai’s original anime portrait"></span>`
      : svg(draft, { label: 'Kai portrait preview', expr: expression });
    b.innerHTML = `<div class="mb">
      <div class="mb-preview"><div class="mb-stage" id="mb-stage">${art}</div>
        <label class="setup-field">Preview expression <select id="portrait-expression">${Object.entries(poses).map(([key, label]) => `<option value="${key}" ${key === expression ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
        <p class="note">This is Kai’s illustrated portrait. Office characters use their own 3D designs.</p></div>
    </div>`;
    b.querySelector('#portrait-expression').addEventListener('change', (event) => {
      expression = event.target.value;
      renderBuilder();
      b.querySelector('#portrait-expression').focus();
    });
  }
  function open() {
    draft = { ...KAI, ...current, name: 'Kai', colors: { ...current.colors } };
    expression = 'idle';
    if (draft.kind === 'kai') draft.name = 'Kai';
    document.getElementById('mascot-msg').textContent = '';
    renderBuilder();
    const d = document.getElementById('mascot-sheet');
    if (!d.open) d.showModal();
  }
  async function restoreOriginal() {
    const msg = document.getElementById('mascot-msg');
    try {
      const j = await api('/api/mascot', { method: 'POST', body: JSON.stringify(KAI) });
      current = j.mascot;
      listeners.forEach((f) => f(current));
      draft = current;
      renderBuilder();
      msg.textContent = 'Original appearance restored.';
    } catch (err) { msg.textContent = err.message; }
  }
  function wire() {
    document.getElementById('open-mascot')?.addEventListener('click', open);
    document.getElementById('mascot-kai')?.addEventListener('click', restoreOriginal);
    listeners.add((m) => {
      avatar(document.getElementById('me-avatar'), m);
      window.kaizenMap?.render();
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();

  window.kaizenMascot = { svg, avatar, load, open, get current() { return current; }, onChange: (f) => listeners.add(f), KAI };
})();
