/* Faces: Kai and every agent drawn as one vector rig (head, hair, ears, brows, eyes, mouth, a prop),
   so a face stays sharp at any size and changes expression by swapping three small layers. Kai's
   head is also the logo. The expression follows what the agent is doing (activity, from
   src/core/activity.ts): a magnifier while searching, a test tube while testing, a sweat drop when
   stuck. No inline styles: colours are SVG presentation attributes, animation is in face.css. */
'use strict';
(() => {
  const INK = '#282021';
  const BLUSH = '#ff8ca8';

  /** Each character: hair colour and shape, ear style, eye colour, outfit, a signature detail. */
  const CAST = {
    kai: { name: 'Kai', hair: '#3d302e', hairHi: '#8e6c57', eyes: '#d99a46', skin: '#f4c398', outfit: '#302825', ears: 'none', style: 'fringe', detail: 'tailcoat' },
    claude: { name: 'Claude', hair: '#e8875c', hairHi: '#f6bb91', eyes: '#c9622f', skin: '#ffe6d6', outfit: '#5a3326', ears: 'none', style: 'wave', detail: 'star' },
    codex: { name: 'Codex', hair: '#3c4a66', hairHi: '#7890b8', eyes: '#8fb8ff', skin: '#f6d7c2', outfit: '#1d2433', ears: 'none', style: 'side', detail: 'glasses' },
    opencode: { name: 'OpenCode', hair: '#2fbf86', hairHi: '#86ecc0', eyes: '#1f8f63', skin: '#ffe6d6', outfit: '#27392f', ears: 'none', style: 'spiky', detail: 'headset' },
    hermes: { name: 'Hermes', hair: '#9b74f0', hairHi: '#cdb6ff', eyes: '#7a4fe0', skin: '#ffe6d6', outfit: '#392b48', ears: 'none', style: 'side', detail: 'star' },
    gemini: { name: 'Gemini', hair: '#5ab8f0', hairHi: '#aee0ff', eyes: '#3a7be0', skin: '#ffe9dc', outfit: '#1f3550', ears: 'none', style: 'buns', detail: 'headset' },
    aider: { name: 'Aider', hair: '#e0b23a', hairHi: '#ffe08a', eyes: '#a87a12', skin: '#f6d0b0', outfit: '#3d3214', ears: 'none', style: 'side', detail: 'pencil' },
    goose: { name: 'Goose', hair: '#eeeef2', hairHi: '#ffffff', eyes: '#e0902a', skin: '#ffe6d6', outfit: '#384050', ears: 'none', style: 'fluff', detail: 'beanie' },
    qwen: { name: 'Qwen', hair: '#6f5bd8', hairHi: '#b3a6ff', eyes: '#d06bd8', skin: '#ffe6d6', outfit: '#343047', ears: 'none', style: 'wave', detail: 'earring' },
    grok: { name: 'Grok Build', hair: '#302f35', hairHi: '#a99b94', eyes: '#d59b68', skin: '#d49d7c', outfit: '#27282b', ears: 'none', style: 'spiky', detail: 'earring' },
    other: { name: 'Agent', hair: '#c09a74', hairHi: '#e8cfb2', eyes: '#6b4a2c', skin: '#ffe6d6', outfit: '#3a3a46', ears: 'none', style: 'fringe', detail: 'scarf' },
  };

  /** Activity (and plan status) to expression. */
  const FOR_ACTIVITY = { search: 'search', read: 'read', edit: 'focus', test: 'test', run: 'focus', web: 'web', think: 'think', ask: 'ask', error: 'stuck', done: 'cheer' };
  const EXPRESSIONS = ['idle', 'happy', 'think', 'focus', 'search', 'read', 'test', 'web', 'ask', 'stuck', 'error', 'cheer', 'sleepy', 'love', 'surprised', 'skeptical', 'relieved', 'weary', 'blink', 'speak', 'speakSoft'];

  const mix = (hex, k) => '#' + [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16); return Math.round(k >= 0 ? v + (255 - v) * k : v * (1 + k)).toString(16).padStart(2, '0'); }).join('');

  // ---------- layers (viewBox 0 0 128 128, head centre 64,68, radius 38) ----------
  function ears(c) {
    const d = mix(c.hair, -0.45), inner = mix(c.hair, 0.25);
    if (c.ears === 'cat') return `<path d="M30 46 24 12l30 20z" fill="${d}"/><path d="M33 40l-4-19 15 11z" fill="${BLUSH}" opacity=".7"/><path d="M98 46l6-34-30 20z" fill="${d}"/><path d="M95 40l4-19-15 11z" fill="${BLUSH}" opacity=".7"/>`;
    if (c.ears === 'fox') return `<path d="M28 50 20 10l34 22z" fill="${c.hair}"/><path d="M30 42l-5-24 18 13z" fill="#fff6ee"/><path d="M100 50l8-40-34 22z" fill="${c.hair}"/><path d="M98 42l5-24-18 13z" fill="#fff6ee"/>`;
    if (c.ears === 'wing') return `<path d="M24 62c-14-4-20-16-16-26 6 6 12 6 18 4-6 6-6 14-2 22z" fill="#fff" stroke="${inner}" stroke-width="2"/><path d="M104 62c14-4 20-16 16-26-6 6-12 6-18 4 6 6 6 14 2 22z" fill="#fff" stroke="${inner}" stroke-width="2"/>`;
    return '';
  }
  function backHair(c) {
    const d = mix(c.hair, -0.18);
    if (c.style === 'wave') return `<path d="M24 70c-4-34 14-50 40-50s44 16 40 50c-2 18-6 30-10 36-2-14-4-22-4-30H38c0 8-2 16-4 30-4-6-8-18-10-36z" fill="${d}"/>`;
    if (c.style === 'buns') return `<circle cx="30" cy="34" r="13" fill="${d}"/><circle cx="98" cy="34" r="13" fill="${d}"/>`;
    if (c.style === 'fringe') return `<path d="M26 72c-2-30 14-48 38-48s40 18 38 48l-4 20H30z" fill="${d}"/>`;
    return '';
  }
  function frontHair(c) {
    if (c.originalHair || (c.detail === 'tailcoat' && c.originalHair === undefined)) return `<path d="M19 68 26 42 38 29 57 24Q59 15 34 18 57 2 82 10L75 25 92 31 104 47 109 65 97 57 96 49 83 45 72 54 64 77 55 63 42 61 30 76 33 59Z" fill="${c.hair}"/><path d="M31 55q15-21 32-23" fill="none" stroke="${c.hairHi}" stroke-width="3.5"/>`;
    const hi = `<path d="M46 34q12-7 26-4" stroke="${c.hairHi}" stroke-width="3.5" fill="none" stroke-linecap="round" opacity=".85"/>`;
    if (c.style === 'none') return '';
    const ahoge = c.ahoge ? `<path d="M64 26c-4-12 4-20 14-18-8 3-10 9-8 16z" fill="${c.hair}"/>` : '';
    const shape = {
      fringe: `<path d="M26 66c-2-28 14-44 38-44s40 16 38 44c-4-8-8-12-12-14l-2 10-8-14-6 12-10-16-10 16-6-12-8 14-2-10c-4 2-8 6-12 14z" fill="${c.hair}"/>`,
      wave: `<path d="M26 64c-2-26 14-42 38-42s40 16 38 42c-10-4-18-14-22-22-8 12-30 20-54 22z" fill="${c.hair}"/>`,
      side: `<path d="M26 62c0-26 16-40 38-40s38 14 38 40c-6-10-14-16-24-18 2 6 0 10-4 12 0-8-6-12-14-14-10 0-24 8-34 20z" fill="${c.hair}"/>`,
      spiky: `<path d="M26 62c-4-26 12-42 38-42s42 16 38 42l-8-12-4 10-8-16-6 12-8-18-6 16-8-14-6 14-8-10z" fill="${c.hair}"/><path d="M64 22l-4-14 10 8 8-10v14z" fill="${c.hair}"/>`,
      tails: `<path d="M38 28Q14 23 14 49l-1 39 18-15 5-21M90 28q24-5 24 21l1 39-18-15-5-21" fill="${c.hair}"/><path d="M25 60q0-35 39-35t39 35q-26-2-40-16-14 14-38 16" fill="${c.hair}"/>`,
      buns: `<path d="M28 60c0-24 16-38 36-38s36 14 36 38c-8-8-18-12-28-12l-8 8-8-8c-10 0-20 4-28 12z" fill="${c.hair}"/>`,
      fluff: `${[[34, 44], [46, 32], [64, 27], [82, 32], [94, 44]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="14" fill="${c.hair}"/>`).join('')}`,
    }[c.style] || '';
    return shape + hi + ahoge;
  }
  function head(c) {
    if (c.detail === 'tailcoat' && (!c.shape || c.shape === 'boxy')) return `<path d="M28 62 39 43 90 43 101 63 98 83 86 101 65 106 47 101 31 83Z" fill="${c.skin}"/>`;
    const outline = {
      round: 'M26 68C26 40 41 32 64 32s38 8 38 36-17 39-38 39-38-11-38-39Z',
      bean: 'M26 67Q28 38 63 34q34 0 38 30l-6 23Q83 105 62 107L43 97 28 84Z',
      tall: 'M29 61Q29 36 64 32q35 4 35 29l-6 26-13 16-16 6-19-8-13-17Z',
    }[c.shape] || 'M26 63 36 43 63 36 92 44 102 64 98 82 86 99 64 107 43 99 30 82Z';
    return `<path d="${outline}" fill="${c.skin}" stroke="${mix(c.skin, -0.34)}" stroke-width="1.5"/><path d="M32 79q32 26 64 0l-9 16-23 9-20-8z" fill="${mix(c.skin, -0.10)}" opacity=".5"/>`;
  }
  function body(c) {
    return `<path d="M30 128c0-16 14-24 34-24s34 8 34 24z" fill="${c.outfit}"/><path d="M54 104h20l-10 10z" fill="${mix(c.outfit, 0.35)}"/>`;
  }
  function blush(on = true) {
    return on ? `<ellipse cx="40" cy="84" rx="7" ry="4" fill="${BLUSH}" opacity=".55"/><ellipse cx="88" cy="84" rx="7" ry="4" fill="${BLUSH}" opacity=".55"/>` : '';
  }

  /** Brows, eyes and mouth for one expression. */
  function face(c, e) {
    const iris = (x, look = 0, up = 0) => `<g class="f-eye"><ellipse cx="${x}" cy="74" rx="8" ry="10" fill="${INK}"/><ellipse cx="${x + look}" cy="${76 + up}" rx="6" ry="7.5" fill="${c.eyes}"/><ellipse cx="${x + look}" cy="${78 + up}" rx="3.4" ry="4.2" fill="${mix(c.eyes, -0.45)}"/><circle cx="${x - 2.5 + look}" cy="${71 + up}" r="2.6" fill="#fff"/><circle cx="${x + 3 + look}" cy="${80 + up}" r="1.2" fill="#fff" opacity=".8"/></g>`;
    const open = (look = 0, up = 0) => c.eyeStyle === 'dot'
      ? `<circle cx="48" cy="75" r="4.5" fill="${INK}"/><circle cx="80" cy="75" r="4.5" fill="${INK}"/>`
      : iris(48, look, up + (c.eyeStyle === 'sleepy' ? 2 : 0)) + iris(80, look, up + (c.eyeStyle === 'sleepy' ? 2 : 0)) + (c.eyeStyle === 'spark' ? '<path d="M48 69v9m-4-4h8m28-5v9m-4-4h8" stroke="#fff" stroke-width="1.5"/>' : '');
    const arc = (dy = 0) => `<path d="M40 ${76 + dy}q8-8 16 0M72 ${76 + dy}q8-8 16 0" stroke="${INK}" stroke-width="3.2" fill="none" stroke-linecap="round"/>`;
    const flat = `<path d="M41 76h14M73 76h14" stroke="${INK}" stroke-width="3.2" stroke-linecap="round"/>`;
    const brow = (l, r) => `<path d="${l}" stroke="${mix(c.hair, -0.4)}" stroke-width="3" fill="none" stroke-linecap="round"/><path d="${r}" stroke="${mix(c.hair, -0.4)}" stroke-width="3" fill="none" stroke-linecap="round"/>`;
    const browUp = brow('M41 60q7-4 14-1', 'M73 59q7-3 14 1');
    const browFlat = brow('M41 61h14', 'M73 61h14');
    const browWorry = brow('M41 58q7 2 14 6', 'M73 64q7-4 14-6');
    const browFocus = brow('M41 59q7 1 14 5', 'M73 64q7-4 14-5');
    const browThink = brow('M41 61h14', 'M73 57q7-3 14 0');
    const m = {
      smile: `<path d="M57 92q7 6 14 0" stroke="${INK}" stroke-width="2.6" fill="none" stroke-linecap="round"/>`,
      grin: `<path d="M55 90q9 12 18 0z" fill="${INK}"/><path d="M58 94q6 4 12 0" fill="#ff7d93"/>`,
      flat: `<path d="M58 93h12" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/>`,
      o: `<ellipse cx="64" cy="93" rx="4" ry="5" fill="${INK}"/>`,
      small: `<path d="M60 93q4 3 8 0" stroke="${INK}" stroke-width="2.4" fill="none" stroke-linecap="round"/>`,
      wobble: `<path d="M56 94q3-3 6 0t6 0 6 0" stroke="${INK}" stroke-width="2.4" fill="none" stroke-linecap="round"/>`,
      sad: `<path d="M57 96q7-6 14 0" stroke="${INK}" stroke-width="2.6" fill="none" stroke-linecap="round"/>`,
      cat: `<path d="M56 91q4 4 8 0 4 4 8 0" stroke="${INK}" stroke-width="2.4" fill="none" stroke-linecap="round"/>`,
      side: `<path d="M60 93q6 1 10-3" stroke="${INK}" stroke-width="2.6" fill="none" stroke-linecap="round"/>`,
    };
    const heart = (x) => `<path d="M${x} 80c-8-6-10-12-5-15 3-2 5 0 5 2 0-2 2-4 5-2 5 3 3 9-5 15z" fill="#ff5d86"/>`;
    const spiral = (x) => `<path d="M${x} 75a3 3 0 1 1 3 3 6 6 0 1 1-6-6 9 9 0 1 1 9 9" stroke="${INK}" stroke-width="2.2" fill="none"/>`;
    switch (e) {
      case 'happy': return browUp + arc() + m.grin + blush();
      case 'cheer': return browUp + arc(-1) + m.grin + blush();
      case 'think': return browThink + open(3, -3) + m.side + blush();
      case 'focus': return browFocus + open(0, 2) + m.flat + blush(false);
      case 'search': return browUp + open(-3, 1) + m.o + blush(false);
      case 'read': return browFlat + open(0, 4) + m.small + blush(false);
      case 'test': return browFocus + open(4, 0) + m.small + blush(false);
      case 'web': return browUp + open(-2, -3) + m.cat + blush();
      case 'ask': return browWorry + open(0, -2) + m.o + blush();
      case 'stuck': return browWorry + open(0, 1) + m.wobble + blush(false);
      case 'error': return browWorry + `<g>${spiral(44)}${spiral(76)}</g>` + m.sad;
      case 'sleepy': return browFlat + `<path d="M40 74q8 7 16 0m16 0q8 7 16 0" fill="none" stroke="${INK}" stroke-width="3.6" stroke-linecap="round"/>` + m.o;
      case 'blink': return browFlat + flat + m.smile;
      case 'speak': return browUp + open() + m.o;
      case 'speakSoft': return browUp + open() + m.grin;
      case 'love': return browUp + heart(48) + heart(80) + m.cat + blush();
      case 'skeptical': return brow('M40 64l15 2', 'M73 54l13-5') + open(-3) + m.side;
      case 'relieved': return browFlat + iris(48, 1, 2) + `<path d="M72 74q7-4 15-4" stroke="${INK}" stroke-width="3.5" fill="none"/>` + m.smile;
      case 'weary': return browWorry + open(0, 4) + flat + m.sad;
      case 'surprised': return browUp + open(0, 0) + m.o + blush();
      default: return browUp + open() + m.smile + blush();
    }
  }

  /** A prop beside the face that says what is happening, readable even at avatar size. */
  function prop(e) {
    switch (e) {
      case 'search': return `<g class="f-prop f-bob"><circle cx="104" cy="96" r="11" fill="#e8f6ff" fill-opacity=".6" stroke="${INK}" stroke-width="3.5"/><path d="M112 104l9 9" stroke="${INK}" stroke-width="5" stroke-linecap="round"/></g>`;
      case 'read': return `<g class="f-prop"><path d="M86 108l18-6 18 6v14l-18-6-18 6z" fill="#fff" stroke="${INK}" stroke-width="2.2" stroke-linejoin="round"/><path d="M104 102v14" stroke="${INK}" stroke-width="2"/></g>`;
      case 'test': return `<g class="f-prop f-bob"><path d="M102 86h12M104 86v22a4 4 0 0 0 8 0V86" stroke="${INK}" stroke-width="2.6" fill="#fff" stroke-linejoin="round"/><path d="M104.5 98h7v10a3.5 3.5 0 0 1-7 0z" fill="#5fe0a0"/></g>`;
      case 'web': return `<g class="f-prop f-spin"><circle cx="106" cy="98" r="12" fill="#bfe6ff" stroke="${INK}" stroke-width="2.4"/><path d="M94 98h24M106 86c-6 8-6 16 0 24M106 86c6 8 6 16 0 24" stroke="${INK}" stroke-width="1.8" fill="none"/></g>`;
      case 'think': return `<g class="f-prop"><circle cx="104" cy="40" r="3" fill="#fff" opacity=".8"/><circle cx="112" cy="30" r="5" fill="#fff" opacity=".85"/><ellipse cx="114" cy="14" rx="12" ry="9" fill="#fff"/><path d="M109 14h2M114 14h2M119 14h2" stroke="${INK}" stroke-width="2.4" stroke-linecap="round"/></g>`;
      case 'ask': return `<g class="f-prop f-bob"><path d="M104 22a9 9 0 1 1 12 8c-3 1-4 3-4 6" stroke="#ffc14d" stroke-width="5" fill="none" stroke-linecap="round"/><circle cx="112" cy="44" r="3" fill="#ffc14d"/></g>`;
      case 'stuck': return `<g class="f-prop"><path d="M100 46c-4 6-4 10 0 12 4-2 4-6 0-12z" fill="#8fd0ff" stroke="${INK}" stroke-width="1.6"/></g>`;
      case 'error': return `<g class="f-prop"><path d="M106 18l3 9h9l-7 6 3 9-8-5-8 5 3-9-7-6h9z" fill="#ff6b6b"/></g>`;
      case 'cheer': return `<g class="f-prop f-twinkle"><path d="M104 20l3 7 7 3-7 3-3 7-3-7-7-3 7-3z" fill="#ffd54d"/><path d="M20 30l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#ffd54d"/></g>`;
      case 'sleepy': return `<g class="f-prop f-float"><text x="100" y="34" font-family="ui-rounded, system-ui, sans-serif" font-weight="800" font-size="16" fill="#b9c3ff">z</text><text x="110" y="20" font-family="ui-rounded, system-ui, sans-serif" font-weight="800" font-size="12" fill="#b9c3ff">z</text></g>`;
      case 'focus': return `<g class="f-prop"><rect x="92" y="100" width="30" height="20" rx="3" fill="#1d2433" stroke="${INK}" stroke-width="2"/><path d="M97 107l4 3-4 3M104 114h8" stroke="#5fe0a0" stroke-width="2" fill="none" stroke-linecap="round"/></g>`;
      default: return '';
    }
  }

  /** The character's own extra: glasses, headset, beanie, a star clip. */
  function detail(c) {
    switch (c.detail) {
      case 'glasses': return `<g fill="#fff" fill-opacity=".15" stroke="${INK}" stroke-width="2.4"><rect x="36" y="64" width="24" height="20" rx="7"/><rect x="68" y="64" width="24" height="20" rx="7"/></g><path d="M60 72h8" stroke="${INK}" stroke-width="2.4"/>`;
      case 'tailcoat': return '<path d="M26 94 52 106 64 128 40 114 27 122 36 108ZM105 92 75 105 64 128 90 113 103 120 94 106Z" fill="#f2dfbb" stroke="#392923" stroke-width="1.5"/><path d="M84 105l12-5-6 8-10 3Z" fill="#bd792d"/>';
      case 'headset': return `<path d="M24 70a40 40 0 0 1 80 0" stroke="#22272e" stroke-width="5" fill="none"/><rect x="18" y="64" width="11" height="20" rx="5" fill="#22272e"/><rect x="99" y="64" width="11" height="20" rx="5" fill="#22272e"/><path d="M24 84q4 14 22 14" stroke="#22272e" stroke-width="3" fill="none"/>`;
      case 'beanie': return `<path d="M28 52c0-22 16-34 36-34s36 12 36 34z" fill="#e0563c"/><rect x="26" y="48" width="76" height="10" rx="5" fill="#c4452f"/><circle cx="64" cy="16" r="7" fill="#ffe0d6"/>`;
      case 'star': return `<path d="M88 36l2.5 6 6.5.5-5 4 1.5 6.5-5.5-3.5-5.5 3.5 1.5-6.5-5-4 6.5-.5z" fill="#ffd54d" stroke="${INK}" stroke-width="1.2"/>`;
      case 'earring': return '<path d="M98 77l5 9-5 8-5-8Z" fill="#d9a763" stroke="#342824" stroke-width="1.6"/>';
      case 'scarf': return `<path d="M42 97 67 103 84 96l4 10-15 8-8 13H53l8-17-22-5Z" fill="${mix(c.outfit, .35)}" stroke="${INK}" stroke-width="1.5"/>`;
      case 'sprout': return '<path d="M65 26Q61 9 48 13q1 13 17 13m0 0Q65 7 80 7q1 13-15 19" fill="#6a926a" stroke="#344b34" stroke-width="2"/>';
      case 'flower': return '<path d="M86 30c-9-10 6-15 8-7 7-7 15 4 8 8 7 7-4 15-9 8-5 5-13-4-7-9Z" fill="#e9aeaa"/><circle cx="93" cy="31" r="4" fill="#9b623b"/>';
      case 'pencil': return `<path d="M92 34l18-14 4 4-18 14-6 2z" fill="#ffd54d" stroke="${INK}" stroke-width="1.6" stroke-linejoin="round"/>`;
      default: return '';
    }
  }

  /**
   * One face as an SVG string.
   * who: a cast key (kai, claude, codex…) or a custom mascot object from mascot.js (its colours are used).
   * opts.expr: an expression name; opts.activity: an activity name (picks the expression);
   * opts.bust: draw shoulders too; opts.label: accessible name (otherwise decorative).
   */
  function character(who) {
    const custom = who && typeof who === 'object' && who.kind !== 'kai' ? who : null;
    const color = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value || '') ? value : fallback;
    return custom ? {
      ...CAST.kai, shape: custom.body, eyeStyle: custom.eyes, originalHair: custom.name === 'Kai' && custom.hair === 'spiky',
      hair: color(custom.colors?.hair, CAST.kai.hair),
      hairHi: mix(color(custom.colors?.hair, CAST.kai.hair), .33),
      eyes: color(custom.colors?.eyes, CAST.kai.eyes),
      skin: color(custom.colors?.skin, CAST.kai.skin),
      outfit: color(custom.colors?.outfit, CAST.kai.outfit),
      ears: custom.accessory === 'cat-ears' ? 'cat' : 'none',
      style: { spiky: 'spiky', bob: 'fringe', bun: 'buns', curls: 'fluff', long: 'wave', twintails: 'tails', none: 'none' }[custom.hair] || 'fringe',
      detail: custom.name === 'Kai' && custom.accessory === 'none' ? 'tailcoat' : ['glasses', 'headset', 'scarf', 'sprout', 'beanie', 'flower'].includes(custom.accessory) ? custom.accessory : undefined,
    } : CAST[typeof who === 'object' ? 'kai' : who] || CAST.other;
  }
  function svg(who = 'kai', opts = {}) {
    const c = character(who);
    const expr = EXPRESSIONS.includes(opts.expr) ? opts.expr : FOR_ACTIVITY[opts.activity] || (c.eyeStyle === 'sleepy' ? 'sleepy' : 'idle');
    const label = opts.label ? ` role="img" aria-label="${String(opts.label).replace(/[<>"&]/g, '')}"` : ' aria-hidden="true"';
    const vb = '0 0 128 128';
    return `<svg class="face-svg" data-expr="${expr}" viewBox="${vb}"${label}>`
      + `<g class="f-body">${opts.bust ? body(c) : ''}</g>`
      + `<g class="f-head">${ears(c)}${backHair(c)}${head(c)}<g class="f-face">${face(c, expr)}</g>${frontHair(c)}${detail(c)}</g>`
      + prop(expr)
      + '</svg>';
  }

  function portraitLayers(who, expr) {
    const c = character(who);
    return { body: body(c), back: ears(c) + backHair(c), head: head(c),
      expression: face(c, expr) + prop(expr), hair: frontHair(c), accessory: detail(c) };
  }

  /** Replace el's content with a face; cheap to call often (skips when nothing changed). */
  function paint(el, who, opts = {}) {
    if (!el) return;
    const key = `${typeof who === 'object' ? JSON.stringify(who) : who}|${opts.expr || ''}|${opts.activity || ''}|${opts.bust ? 1 : 0}`;
    if (el.dataset.faceKey === key) return;
    el.dataset.faceKey = key;
    el.innerHTML = svg(who, opts);
  }

  const illustrated = new Set('kai claude codex opencode hermes you gemini aider goose qwen grok other'.split(' '));
  const portrait = (id) => `/studio/character-${illustrated.has(id) ? id : 'other'}.webp`;
  window.kaizenFace = { svg, paint, portrait, portraitLayers, CAST, EXPRESSIONS, FOR_ACTIVITY, castOf: (h) => (h && CAST[h] ? h : 'other') };
})();
