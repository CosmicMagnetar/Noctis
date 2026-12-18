/* The office: an isometric studio at night, drawn on a canvas in a 1536 x 1024 virtual space.
   Each agent walks to the station that matches what it is doing right now (search shelf, reading
   nook, test bench, globe for the web, whiteboard for thinking, its own desk for writing code),
   and its face (face.js) shows the matching expression.
   Earlier: a painted anime studio at night. Kai manages from the middle of the rug; every agent
   has its own character and desk, in the plan or waiting for work. Poses follow the real state of
   each part (typing, thinking, asking, celebrating, stuck). Rain, lamp dust, laptop glow and the
   work orbs between Kai and the desks are drawn on one canvas. Click anyone for their panel, or call
   them (call.js). All sizes and positions go through the CSSOM: no inline styles. */
'use strict';
(() => {
  const T = () => window.kaizenTeam;
  const $ = (id) => document.getElementById(id);
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const HUE = { kai: '#d99a46', grok: '#d59b68', claude: '#ff9a6b', codex: '#8fb8ff', opencode: '#4fe0a0', hermes: '#b98bff', gemini: '#7fd0ff', aider: '#e0b23a', goose: '#eeeef2', qwen: '#b3a6ff', other: '#f0cfa0' };
  const charOf = (h) => (h && HUE[h] ? h : 'other');

  // The painting is 1536 x 1024. Windows and whiteboard are named in its own pixels.
  const IMG = { w: 1536, h: 1024 };
  // Isometric room: grid (i along the right wall, j along the left wall) 0..N, to virtual pixels.
  const N = 10, TW = 48, TH = 24, OX = 768, OY = 330, WALL = 270;
  const iso = (i, j) => [OX + (i - j) * TW, OY + (i + j) * TH];
  // Windows on the right wall: [x0, top, x1, bottom, slope]; the wall rises 0.5 px per px to the right.
  const WINDOWS = [[2.2, 3.6], [4.4, 5.8], [6.6, 8.0]].map(([a, b]) => { const [x0, y0] = iso(a, 0); const [x1] = iso(b, 0); return [x0, y0 - 230, x1, y0 - 90, TH / TW]; });
  // The whiteboard on the left wall, corners clockwise from top left.
  const BOARD = [iso(0, 6.6), iso(0, 2.6), iso(0, 2.6), iso(0, 6.6)].map(([x, y], k) => [x, y - (k < 2 ? 228 : 96)]);
  const LAMPS = [iso(3, 3), iso(6, 4), iso(4, 7)].map(([x, y]) => [x, y - 300]);
  /** Where each activity happens, in grid units. Desks are per seat. */
  const STATION = { search: [8.4, 1.6], read: [1.6, 1.6], test: [8.6, 6.4], web: [6.2, 8.6], think: [1.4, 4.6], ask: [5.6, 6.2], kai: [5, 5.2] };
  const DESKS = [[3, 2.6], [6.4, 2.6], [2.4, 6.8], [7.2, 4.4], [3.6, 8.6], [4.8, 1.6], [1.4, 8.8], [8.8, 8.9]];
  const POSE = { type: 0, blink: 1, think: 2, talk: 3, stuck: 4, cheer: 5 };

  // ---------- state ----------
  let built = false;
  const units = new Map(); // id -> element
  const bubbleTimers = new Map();
  let openId = '';
  let pollTimer = 0;
  let view = { s: 1, x: 0, y: 0, w: 1, h: 1 };
  let idle = []; // installed agents, at their desks even without a plan
  let asks = new Map(); // part id -> { askId, question }: questions agents escalated to you
  let askTimer = 0;

  function build() {
    const o = $('office');
    if (!o || built) return Boolean(o);
    built = true;
    o.innerHTML = `<div class="o-stage" id="o-stage">
      <canvas class="o-room o-iso" id="o-room" aria-hidden="true"></canvas>
      <div class="o-board" id="o-board" aria-label="Whiteboard"></div>
      <canvas class="o-fx back" id="o-fx-back" aria-hidden="true"></canvas>
      <div class="o-people" id="o-people"></div>
      <canvas class="o-fx" id="o-fx" aria-hidden="true"></canvas>
      <p class="o-empty" id="o-empty"></p>
      <div class="o-renderer"><span id="o-renderer-status" role="status">Office view</span></div>
      <div class="o-hud" id="o-hud" aria-live="polite"></div>
    </div>`;
    o.addEventListener('click', (e) => {
      const call = e.target.closest('[data-call]');
      if (call) { e.stopPropagation(); return startCall(call.dataset.call); }
      const hb = e.target.closest('[data-hud]');
      if (hb) { e.stopPropagation(); return hb.dataset.hud === 'review' ? reviewPlan() : asks.size && openPanel([...asks.keys()][0]); }
      const u = e.target.closest('[data-who]');
      if (u) openPanel(u.dataset.who);
    });
    $('agent-panel')?.addEventListener('click', onPanelClick);
    $('agent-panel')?.addEventListener('submit', onAsk);
    $('agent-panel')?.addEventListener('submit', onAnswer);
    pollAsks();
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && openId && !document.body.classList.contains('in-call')) closePanel(); });
    new ResizeObserver(() => { layout(); render(); }).observe(o);
    o.addEventListener('pointermove', (e) => {
      if (reduce.matches || e.pointerType === 'touch') return;
      const r = o.getBoundingClientRect();
      aim = [(e.clientX - r.left) / r.width - 0.5, (e.clientY - r.top) / r.height - 0.5];
    });
    o.addEventListener('pointerleave', () => { aim = [0, 0]; });
    loadIdle();
    requestAnimationFrame(frame);
    return true;
  }
  async function loadIdle() {
    try {
      const d = await T().agents();
      idle = d.filter((c) => c.installed && c.id !== 'ollama').map((c) => ({ id: c.id, name: c.name })).slice(0, 6);
      render();
    } catch { /* the office still shows Kai */ }
  }

  // ---------- layout: cover the stage with the painting, keep the floor in view ----------
  function layout() {
    const o = $('o-stage');
    if (!o) return;
    const w = o.clientWidth;
    const h = o.clientHeight;
    if (!w || !h) return;
    // Fit the whole room (the floor diamond spans x 288..1248, walls rise to y 60): contain, not cover.
    // In a narrow stage the floor matters more than the wall corners, so zoom in and crop them.
    const narrow = w < 620;
    o.toggleAttribute('data-narrow', narrow);
    const s = Math.min(w / (narrow ? 880 : 1040), h / 820);
    view = { s, w, h, x: w / 2 - OX * s, y: h / 2 - 470 * s };
    const roomEl = $('o-room');
    const room = roomEl.style;
    room.setProperty('width', IMG.w * s + 'px');
    room.setProperty('height', IMG.h * s + 'px');
    room.setProperty('left', view.x + 'px');
    room.setProperty('top', view.y + 'px');
    const dpr = Math.min(devicePixelRatio || 1, 2);
    roomEl.width = Math.round(IMG.w * s * dpr);
    roomEl.height = Math.round(IMG.h * s * dpr);
    const rg = roomEl.getContext('2d');
    rg.setTransform(s * dpr, 0, 0, s * dpr, 0, 0);
    drawRoom(rg);
    for (const id of ['o-fx', 'o-fx-back']) {
      const c = $(id);
      const d = Math.min(devicePixelRatio || 1, 2);
      c.width = w * d;
      c.height = h * d;
      c.getContext('2d').setTransform(d, 0, 0, d, 0, 0);
    }
    const b = $('o-board');
    // On a narrow screen the whiteboard is cropped away; the plan list is one tap off.
    b.hidden = view.w < 520;
    b.style.setProperty('transform', quad(420, 300, BOARD.map(([x, y]) => [view.x + x * s, view.y + y * s])));
  }
  // ---------- the isometric room, drawn once per resize ----------
  function poly(g, pts, fill, stroke) {
    g.beginPath();
    pts.forEach(([x, y], k) => (k ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    if (fill) { g.fillStyle = fill; g.fill(); }
    if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1.5; g.stroke(); }
  }
  /** A box standing on the floor: grid position (i, j), size (w, d) in tiles, height h in px. */
  function box(g, i, j, w, d, h, top, left, right) {
    const up = ([x, y]) => [x, y - h];
    const a = iso(i, j), b = iso(i + w, j), c = iso(i + w, j + d), e = iso(i, j + d);
    poly(g, [e, c, up(c), up(e)], left);
    poly(g, [b, c, up(c), up(b)], right);
    poly(g, [up(a), up(b), up(c), up(e)], top, 'rgba(0,0,0,.18)');
  }
  function label(g, text, [x, y]) {
    g.font = '600 15px ui-rounded, system-ui, sans-serif';
    const w = g.measureText(text).width + 16;
    g.fillStyle = 'rgba(12,16,40,.72)';
    g.beginPath(); g.roundRect(x - w / 2, y - 12, w, 22, 11); g.fill();
    g.fillStyle = '#c9d3ff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, x, y);
  }
  function drawRoom(g) {
    g.clearRect(0, 0, IMG.w, IMG.h);
    const top = iso(0, 0), right = iso(N, 0), bottom = iso(N, N), left = iso(0, N);
    const up = ([x, y], h = WALL) => [x, y - h];
    // Walls: left one in shade, right one with the windows and the night outside.
    const lw = g.createLinearGradient(0, top[1] - WALL, 0, left[1]);
    lw.addColorStop(0, '#232a5c'); lw.addColorStop(1, '#2d3570');
    poly(g, [left, top, up(top), up(left)], lw);
    const rw = g.createLinearGradient(0, top[1] - WALL, 0, right[1]);
    rw.addColorStop(0, '#2b3470'); rw.addColorStop(1, '#384388');
    poly(g, [top, right, up(right), up(top)], rw);
    poly(g, [up(left), up(top), up(top, WALL + 14), up(left, WALL + 14)], '#1a2050');
    poly(g, [up(top), up(right), up(right, WALL + 14), up(top, WALL + 14)], '#222a62');
    for (const [x0, y0, x1, y1, k] of WINDOWS) {
      const sky = g.createLinearGradient(0, y0, 0, y1 + (x1 - x0) * k);
      sky.addColorStop(0, '#0d1638'); sky.addColorStop(1, '#283f86');
      poly(g, [[x0, y0], [x1, y0 + (x1 - x0) * k], [x1, y1 + (x1 - x0) * k], [x0, y1]], sky, '#11163a');
      g.fillStyle = 'rgba(255,240,200,.8)';
      for (let n = 0; n < 5; n++) { const x = x0 + ((n * 37) % (x1 - x0)); g.fillRect(x, y0 + 10 + ((n * 23) % 60) + (x - x0) * k, 2, 2); }
      poly(g, [[x0, y1], [x1, y1 + (x1 - x0) * k], [x1 + 6, y1 + (x1 - x0) * k + 8], [x0 + 6, y1 + 8]], '#1a1f4a');
    }
    // The whiteboard on the left wall (the plan is written on it by .o-board).
    poly(g, BOARD.map(([x, y], k) => [x + (k === 0 || k === 3 ? -6 : 6), y + (k < 2 ? -6 : 6) + (k === 0 || k === 3 ? 3 : -3)]), '#9aa3c8');
    poly(g, BOARD, '#f4f6ff');
        // Floor: warm wood in a diamond grid, a rug under Kai.
    poly(g, [top, right, bottom, left], '#3a2f4f');
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      if ((i + j) % 2) poly(g, [iso(i, j), iso(i + 1, j), iso(i + 1, j + 1), iso(i, j + 1)], 'rgba(255,255,255,.035)');
    }
    poly(g, [iso(3.6, 3.8), iso(6.4, 3.8), iso(6.4, 6.6), iso(3.6, 6.6)], '#4b3a78', 'rgba(255,255,255,.12)');
    poly(g, [iso(4, 4.2), iso(6, 4.2), iso(6, 6.2), iso(4, 6.2)], null, 'rgba(255,214,140,.25)');
    // Stations.
    box(g, 7.6, 0.2, 2.2, 0.7, 150, '#6d4b8a', '#4a3262', '#5a3d78'); // search shelf
    for (let r = 0; r < 4; r++) for (let c = 0; c < 6; c++) {
      const [x, y] = iso(7.75 + c * 0.33, 0.9);
      g.fillStyle = ['#ff9a6b', '#7fd0ff', '#4fe0a0', '#ffd54d', '#b98bff'][(r + c) % 5];
      g.fillRect(x - 4, y - 30 - r * 32, 7, 22);
    }
    box(g, 0.6, 0.6, 1.6, 1.2, 34, '#5f6cc0', '#3d4690', '#4a56a8'); // reading couch
    box(g, 0.6, 0.6, 1.6, 0.35, 70, '#6c79cc', '#3d4690', '#4a56a8');
    box(g, 8.1, 5.6, 1.6, 1, 64, '#d7e3f5', '#8a9ab8', '#a9b7d0'); // test bench
    ['#5fe0a0', '#ff7a6b', '#7fd0ff'].forEach((c, k) => { const [x, y] = iso(8.4 + k * 0.45, 6); g.fillStyle = c; g.beginPath(); g.roundRect(x - 5, y - 92, 10, 26, 4); g.fill(); });
    box(g, 5.8, 8.6, 0.8, 0.8, 54, '#3a4790', '#283270', '#313c80'); // globe stand
    { const [x, y] = iso(6.2, 9); const gl = g.createRadialGradient(x - 8, y - 92, 4, x, y - 84, 26); gl.addColorStop(0, '#bfe6ff'); gl.addColorStop(1, '#3a7be0'); g.fillStyle = gl; g.beginPath(); g.arc(x, y - 84, 24, 0, 6.3); g.fill(); }
    DESKS.forEach(([i, j]) => { box(g, i - 0.55, j - 0.2, 1.1, 0.6, 46, '#8a5a3c', '#5b3a28', '#6d4630'); const [x, y] = iso(i, j + 0.1); g.fillStyle = '#1d2433'; g.fillRect(x - 15, y - 76, 30, 20); g.fillStyle = 'rgba(95,224,160,.7)'; g.fillRect(x - 11, y - 72, 14, 2); g.fillRect(x - 11, y - 66, 20, 2); });
    // Plants in the corners, a lamp glow on the floor.
    [[0.4, 9.2], [9.2, 0.4]].forEach(([i, j]) => { box(g, i, j, 0.5, 0.5, 28, '#a0603e', '#6e3f28', '#84503a'); const [x, y] = iso(i + 0.25, j + 0.25); g.fillStyle = '#3fae7a'; g.beginPath(); g.arc(x, y - 52, 20, 0, 6.3); g.arc(x - 12, y - 40, 14, 0, 6.3); g.arc(x + 12, y - 42, 14, 0, 6.3); g.fill(); });
    label(g, 'search', iso(8.7, 0.2).map((v, k) => (k ? v - 168 : v)));
    label(g, 'reading', iso(1.4, 0.6).map((v, k) => (k ? v - 96 : v)));
    label(g, 'tests', iso(8.9, 5.6).map((v, k) => (k ? v - 116 : v)));
    label(g, 'web', iso(6.2, 8.6).map((v, k) => (k ? v - 124 : v)));
  }
  /** Virtual-space point to stage pixels. */
  const toStage = ([x, y]) => [view.x + x * view.s, view.y + y * view.s];

  /** matrix3d taking a w x h box onto four corners (clockwise from top left). */
  function quad(w, h, [p0, p1, p2, p3]) {
    const [x0, y0] = p0; const [x1, y1] = p1; const [x2, y2] = p2; const [x3, y3] = p3;
    const dx1 = x1 - x2; const dx2 = x3 - x2; const sx = x0 - x1 + x2 - x3;
    const dy1 = y1 - y2; const dy2 = y3 - y2; const sy = y0 - y1 + y2 - y3;
    const det = dx1 * dy2 - dx2 * dy1 || 1;
    const g = (sx * dy2 - dx2 * sy) / det;
    const k = (dx1 * sy - sx * dy1) / det;
    const a = x1 - x0 + g * x1; const b = x3 - x0 + k * x3;
    const d = y1 - y0 + g * y1; const e = y3 - y0 + k * y3;
    return `matrix3d(${[a / w, d / w, 0, g / w, b / h, e / h, 0, k / h, 0, 0, 1, 0, x0, y0, 0, 1].map((n) => n.toFixed(6)).join(',')})`;
  }

  /** Seats in an arc behind Kai, who sits at the front: u across what is visible, v from the back of
      the floor (0) to the front (1). Nobody hides anybody. */
  const SEATS = {
    1: [[0.22, 0.3]],
    2: [[0.2, 0.3], [0.8, 0.3]],
    3: [[0.16, 0.45], [0.5, -0.1], [0.84, 0.45]],
    4: [[0.12, 0.6], [0.31, 0], [0.69, 0], [0.88, 0.6]],
    5: [[0.1, 0.62], [0.28, 0.06], [0.5, -0.1], [0.72, 0.06], [0.9, 0.62]],
    6: [[0.09, 0.68], [0.2, 0.14], [0.385, -0.08], [0.615, -0.08], [0.8, 0.14], [0.91, 0.68]],
    7: [[0.09, 0.74], [0.18, 0.22], [0.33, -0.04], [0.5, -0.1], [0.67, -0.04], [0.82, 0.22], [0.91, 0.74]],
    8: [[0.09, 0.85], [0.15, 0.38], [0.25, 0], [0.41, -0.1], [0.59, -0.1], [0.75, 0], [0.85, 0.38], [0.91, 0.85]],
  };
  /** Stand el at grid point (i, j): nearer the front means a little bigger and drawn on top. */
  function placeAt(el, [i, j]) {
    const [vx, vy] = iso(i, j);
    const [sx, y] = toStage([vx, vy]);
    const depth = 0.82 + 0.03 * (i + j);
    const size = Math.max(48, 104 * view.s * depth * (view.w < 620 ? 1.15 : 1));
    // A zoomed-in narrow room crops its corners; nobody stands half off the stage.
    const x = Math.min(Math.max(sx, size / 2 + 4), view.w - size / 2 - 4);
    el.style.setProperty('--x', x.toFixed(1) + 'px');
    el.style.setProperty('--y', y.toFixed(1) + 'px');
    el.style.setProperty('--size', size.toFixed(1) + 'px');
    el.style.setProperty('--z', String(10 + Math.round((i + j) * 10)));
    el.style.setProperty('--d', depth.toFixed(2));
    el.seat = { x, y, size, depth };
    el.dataset.side = x < view.w * 0.3 ? 'l' : x > view.w * 0.7 ? 'r' : 'c';
  }
  function place(el, u, v) {
    const wide = Math.min(view.w, IMG.w * view.s);
    const tall = IMG.h * view.s;
    const depth = 0.7 + 0.42 * v;
    // Fit the room: on a tall phone the width decides, on a desktop the height does.
    const size = Math.min(tall * 0.31, view.w * (view.w < 620 ? 0.34 : 0.235)) * depth;
    const narrow = view.w < 620;
    const x = (view.w - wide) / 2 + wide * (narrow ? 0.5 + (u - 0.5) * 0.92 : u);
    const y = view.y + tall * (0.655 + 0.3 * v);
    el.style.setProperty('--x', x.toFixed(1) + 'px');
    el.style.setProperty('--y', y.toFixed(1) + 'px');
    el.style.setProperty('--size', size.toFixed(1) + 'px');
    el.style.setProperty('--z', String(10 + Math.round(v * 100)));
    el.style.setProperty('--d', depth.toFixed(2));
    el.seat = { x, y, size, depth };
    el.dataset.side = x < view.w * 0.3 ? 'l' : x > view.w * 0.7 ? 'r' : 'c';
  }

  function unit(id, char) {
    let u = units.get(id);
    if (u) return u;
    u = document.createElement('div');
    u.className = 'o-unit' + (id === 'kai' ? ' o-kai' : '');
    u.dataset.who = id;
    u.dataset.char = char;
    u.style.setProperty('--hue', HUE[char]);
    u.innerHTML = `<span class="o-bubble" hidden></span>
      <span class="o-tag"></span>
      <button type="button" class="o-hit"><span class="o-shadow"></span><span class="o-base"><span class="o-status"></span></span><span class="o-glow"></span><span class="o-sprite"></span></button>
      <button type="button" class="o-call" data-call="${esc(id)}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6.2 3.2 8 6.8 6.4 8.4a9.5 9.5 0 0 0 5.2 5.2l1.6-1.6 3.6 1.8v2.4c0 .7-.6 1.2-1.3 1.1A13.6 13.6 0 0 1 2.7 4.5c-.1-.7.4-1.3 1.1-1.3z"/></svg></button>`;
    u.mood = { pose: 'type', until: 0, blink: 1200 + Math.random() * 3000 };
    $('o-people').append(u);
    units.set(id, u);
    return u;
  }
  const POSE_EXPR = { blink: 'blink', sleep: 'sleepy', type: '', think: 'think', talk: 'happy', stuck: 'stuck', cheer: 'cheer' };
  function pose(u, name) {
    const act = u.dataset.activity || '';
    const key = name + '|' + act + '|' + u.dataset.status;
    if (u.dataset.pose === key) return;
    u.dataset.pose = key;
    const st = u.dataset.status;
    const sprite = u.querySelector('.o-sprite');
    if (u.dataset.char === 'kai') {
      sprite.querySelector('svg.face-svg')?.remove();
      sprite.dataset.char = 'kai';
      const gesture = { blink: 'blink', think: 'thinking', talk: 'calling', stuck: 'sad', cheer: 'proud' }[name];
      const activity = { search: 'thinking', read: 'focused', test: 'focused', web: 'skeptical', ask: 'calling', error: 'sad', done: 'proud' }[act];
      T().mood(sprite, gesture || activity || (st === 'idle' ? 'idle' : st === 'pending' ? 'tired' : 'focused'));
      return;
    }
    const F = window.kaizenFace;
    if (!F) return;
    const expr = POSE_EXPR[name]
      || (act ? '' : st === 'idle' ? 'sleepy' : st === 'passed' || st === 'kept' ? 'happy' : 'focus');
    F.paint(sprite, F.castOf(u.dataset.char === 'other' ? '' : u.dataset.char), expr ? { expr, bust: true } : { activity: act, bust: true });
  }
  /** Hold a pose for a moment (a cheer, a talk), then go back to what the state says. */
  function act(u, name, ms) {
    u.mood.pose = name;
    u.mood.until = performance.now() + ms;
  }
  function resting(u) {
    const status = u.dataset.status;
    if (u.classList.contains('pinned') || status === 'failed' || status === 'error') return 'stuck';
    if (status === 'running') return 'type';
    if (status === 'idle' && u.dataset.who !== 'kai') return 'sleep';
    if (status === 'waiting') return 'think';
    return 'rest';
  }

  function render() {
    const t = T();
    if (document.body.dataset.characterTheme !== 'true' || !t || !build() || !$('o-stage').clientWidth) return;
    if (view.w === 1) layout();
    const plan = t.plan();
    const parts = plan ? [...plan.parts.values()] : [];
    const onPlan = new Set(parts.map((p) => p.harness));
    const seats = [...parts.map((p) => ({ id: p.id, p })), ...idle.filter((a) => !onPlan.has(a.id)).map((a) => ({ id: 'agent:' + a.id, a }))].slice(0, Math.max(parts.length, view.w < 620 ? 4 : 6)).slice(0, 8);
    const keep = new Set(['kai', ...seats.map((s) => s.id)]);
    for (const [id, el] of units) if (!keep.has(id)) { el.remove(); units.delete(id); }

    const kai = unit('kai', 'kai');
    kai.seedling ??= 0;
    placeAt(kai, STATION.kai);
    const busy = parts.some((p) => p.status === 'running');
    kai.dataset.status = busy ? 'running' : 'idle';
    tag(kai, 'Kai', !plan ? 'manager' : plan.done ? 'reported back' : 'coordinating');
    kai.querySelector('.o-hit').setAttribute('aria-label', 'Kai, the manager. Open the conversation between agents.');
    kai.querySelector('.o-call').setAttribute('aria-label', 'Call Kai');

    const crowd = new Map(); // station -> how many already stand there
    seats.forEach((s, i) => {
      const h = s.p ? s.p.harness : s.a.id;
      let u = units.get(s.id);
      if (u && u.dataset.char !== charOf(h)) { u.remove(); units.delete(s.id); u = undefined; }
      u = unit(s.id, charOf(h));
      u.seedling ??= i * 1.7;
      const before = u.dataset.status;
      const status = s.p ? s.p.status : 'idle';
      const doing = status === 'running' ? s.p.activity : '';
      u.dataset.activity = doing || '';
      const at = doing && STATION[doing] && doing !== 'kai' ? STATION[doing] : null;
      if (at) {
        const k = crowd.get(doing) || 0;
        crowd.set(doing, k + 1);
        placeAt(u, [at[0] + (k % 2 ? 0.7 : -0.1) * Math.ceil(k / 2), at[1] + 0.5 * Math.ceil(k / 2)]);
      } else {
        const [di, dj] = DESKS[i % DESKS.length];
        placeAt(u, [di, dj + 0.75]);
      }
      u.dataset.status = status;
      u.toggleAttribute('data-asking', asks.has(s.id));
      if (before && before !== status && status === 'passed') act(u, 'cheer', 4200);
      const name = s.p ? t.agentName(h, s.p.node) : s.a.name;
      tag(u, name, '', (asks.has(s.id) ? '<em class="o-asks">asks you</em>' : '') + (h ? t.fuelBar(h) : ''));
      u.querySelector('.o-status').innerHTML = s.p ? `<i class="dot ${esc(status)}"></i><b>${esc(t.STATUS[status] || status)}</b><small>${esc(s.p.title)}</small>` : '<i class="dot"></i><b>Sleeping</b>';
      u.querySelector('.o-hit').setAttribute('aria-label', s.p ? `${name}: ${s.p.title}, ${t.STATUS[status] || status}. Open its panel.` : `${name}, sleeping. Open its panel.`);
      u.querySelector('.o-call').setAttribute('aria-label', `Call ${name}`);
    });
    const empty = $('o-empty');
    empty.hidden = Boolean(parts.length);
    empty.textContent = seats.length ? 'The agents are sleeping. Give Kai some work or call an agent.' : 'No agents yet. Install one and it gets a desk.';
    board(plan, parts);
    hud(plan, parts);
    if (openId && openId !== 'kai' && !units.has(openId)) closePanel();
    else if (openId) renderPanelHead();
  }
  /** One line over the room: who works, who waits on you, what is ready to keep. */
  function hud(plan, parts) {
    const n = (st) => parts.filter((p) => p.status === st).length;
    const ready = plan?.done ? n('passed') : 0;
    const bits = [
      n('running') && `<span class="running"><i>◐</i>${n('running')} working</span>`,
      asks.size && `<button type="button" class="asks" data-hud="ask"><i>!</i>${asks.size} ask${asks.size === 1 ? 's' : ''} you</button>`,
      ready && `<button type="button" class="ready" data-hud="review"><i>◇</i>${ready} ready to keep</button>`,
      (n('failed') + n('error')) && `<span class="failed"><i>✗</i>${n('failed') + n('error')} failed</span>`,
      n('pending') && `<span><i>○</i>${n('pending')} queued</span>`,
    ].filter(Boolean);
    const html = bits.join('');
    const el = $('o-hud');
    if (el.innerHTML !== html) el.innerHTML = html;
    el.hidden = !bits.length;
  }
  function tag(u, name, sub, extra = '') {
    const html = `<b>${esc(name)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}${extra}`;
    const el = u.querySelector('.o-tag');
    if (el.innerHTML !== html) el.innerHTML = html;
  }
  function board(plan, parts) {
    const html = plan
      ? `<h4>${esc(plan.text.length > 90 ? plan.text.slice(0, 88) + '…' : plan.text)}</h4><ul>${parts.slice(0, 6).map((p) => `<li class="${esc(p.status)}"><i></i><span>${esc(p.title)}</span></li>`).join('')}</ul>`
      : '<h4>Today</h4><ul><li><i></i><span>No plan yet</span></li></ul>';
    const b = $('o-board');
    if (b.innerHTML !== html) b.innerHTML = html;
  }

  // ---------- one animation loop: poses, parallax, rain, dust, glow, orbs ----------
  let aim = [0, 0];
  let lean = [0, 0];
  let last = 0;
  const orbs = [];
  const sparks = [];
  const rain = Array.from({ length: 170 }, () => ({ w: Math.floor(Math.random() * WINDOWS.length), x: Math.random(), y: Math.random(), v: 0.5 + Math.random() * 0.9, l: 0.02 + Math.random() * 0.05 }));
  const dust = Array.from({ length: 46 }, () => ({ l: Math.floor(Math.random() * 3), x: (Math.random() - 0.5) * 2, y: Math.random(), p: Math.random() * 6.3 }));

  function frame(now) {
    requestAnimationFrame(frame);
    const stage = $('o-stage');
    if (document.hidden || !stage || !stage.clientWidth || !document.body.matches('[data-view="team"]')) return;
    const dt = Math.min(0.05, (now - last) / 1000) || 0.016;
    last = now;
    for (const u of units.values()) {
      const m = u.mood;
      if (u.classList.contains('talking') && u.dataset.who !== openCall) pose(u, u.classList.contains('pinned') ? 'stuck' : Math.floor(now / 240) % 2 ? 'talk' : 'type');
      else if (now < m.until) pose(u, m.pose);
      else {
        const rest = resting(u);
        if (rest === 'type' && !reduce.matches) {
          if (now > m.blink) { pose(u, 'blink'); if (now > m.blink + 130) m.blink = now + 2200 + Math.random() * 3800; } else pose(u, 'type');
        } else pose(u, rest);
      }
    }
    if (reduce.matches) return;
    lean = lean.map((v, i) => v + (aim[i] - v) * Math.min(1, dt * 4));
    stage.style.setProperty('--px', (lean[0] * -10).toFixed(2) + 'px');
    stage.style.setProperty('--py', (lean[1] * -5).toFixed(2) + 'px');
    drawBack(now, dt);
    drawFront(now, dt);
  }
  function drawBack(now, dt) {
    const g = $('o-fx-back').getContext('2d');
    g.clearRect(0, 0, view.w, view.h);
    const ox = view.x + lean[0] * -10;
    const oy = view.y + lean[1] * -5;
    g.lineWidth = Math.max(0.7, 1.3 * view.s);
    g.strokeStyle = 'rgba(190,220,255,.34)';
    g.beginPath();
    for (const d of rain) {
      d.y += d.v * dt;
      if (d.y > 1) { d.y = -d.l; d.x = Math.random(); }
      const [x0, y0, x1, y1, k] = WINDOWS[d.w];
      const lift = (x1 - x0) * d.x * k;
      const x = ox + (x0 + (x1 - x0) * d.x) * view.s;
      const a = oy + (y0 + lift + (y1 - y0) * Math.max(0, d.y)) * view.s;
      const b = oy + (y0 + lift + (y1 - y0) * Math.min(1, d.y + d.l)) * view.s;
      g.moveTo(x, a);
      g.lineTo(x - 1.5 * view.s, b);
    }
    g.stroke();
    // Lamps breathe.
    g.globalCompositeOperation = 'lighter';
    LAMPS.forEach(([lx, ly], i) => {
      const r = 250 * view.s;
      const x = ox + lx * view.s;
      const y = oy + ly * view.s;
      const a = 0.1 + 0.025 * Math.sin(now / 900 + i * 2);
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, `rgba(255,186,110,${a})`);
      gr.addColorStop(1, 'rgba(255,186,110,0)');
      g.fillStyle = gr;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    });
    g.fillStyle = 'rgba(255,214,160,.5)';
    for (const p of dust) {
      p.y = (p.y + dt * 0.02) % 1;
      const [lx, ly] = LAMPS[p.l];
      const x = ox + (lx + p.x * 130 * (0.4 + p.y) + Math.sin(now / 1800 + p.p) * 14) * view.s;
      const y = oy + (ly + 30 + p.y * 380) * view.s;
      g.globalAlpha = 0.5 * Math.sin(p.y * Math.PI);
      g.beginPath();
      g.arc(x, y, 1.5 * view.s + 0.4, 0, 6.3);
      g.fill();
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
  }
  function drawFront(now, dt) {
    const g = $('o-fx').getContext('2d');
    g.clearRect(0, 0, view.w, view.h);
    g.globalCompositeOperation = 'lighter';
    // Working laptops give off little code sparks.
    for (const u of units.values()) {
      if (u.dataset.status === 'running' && u.dataset.who !== 'kai' && sparks.length < 70 && Math.random() < dt * 5) {
        const s = u.seat;
        sparks.push({ x: s.x + (Math.random() - 0.5) * s.size * 0.4, y: s.y - s.size * 0.3, t: 0, c: HUE[u.dataset.char], g: '{}<>/=+;'[Math.floor(Math.random() * 8)], k: s.depth });
      }
    }
    g.textAlign = 'center';
    for (let i = sparks.length - 1; i >= 0; i--) {
      const p = sparks[i];
      p.t += dt / 1.7;
      if (p.t >= 1) { sparks.splice(i, 1); continue; }
      g.globalAlpha = Math.sin(p.t * Math.PI) * 0.75;
      g.fillStyle = p.c;
      g.font = `600 ${(11 * p.k).toFixed(1)}px ui-monospace, Menlo, monospace`;
      g.fillText(p.g, p.x + Math.sin(p.t * 6 + i) * 5, p.y - p.t * 62 * p.k);
    }
    // Work travels as light between Kai and the desks.
    for (let i = orbs.length - 1; i >= 0; i--) {
      const o = orbs[i];
      o.t += dt / 1.05;
      if (o.t >= 1) { orbs.splice(i, 1); continue; }
      const e = o.t < 0.5 ? 2 * o.t * o.t : 1 - (2 - 2 * o.t) ** 2 / 2;
      const at = (k) => [o.a[0] + (o.b[0] - o.a[0]) * k, o.a[1] + (o.b[1] - o.a[1]) * k - Math.sin(k * Math.PI) * 90 * view.s * 1.6];
      for (let j = 0; j < 14; j++) {
        const [x, y] = at(Math.max(0, e - j * 0.02));
        g.globalAlpha = (1 - j / 14) * 0.5;
        g.fillStyle = o.c;
        g.beginPath();
        g.arc(x, y, (7 - j * 0.42) * Math.max(0.6, view.s * 1.4), 0, 6.3);
        g.fill();
      }
      const [x, y] = at(e);
      g.globalAlpha = 1;
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(x, y, 2.6 * Math.max(0.6, view.s * 1.4), 0, 6.3);
      g.fill();
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
  }
  function sendOrb(from, to, kind) {
    const a = bubbleFor(from)?.seat;
    const b = bubbleFor(to)?.seat;
    if (!a || !b || a === b || reduce.matches || document.hidden || orbs.length > 24) return;
    const c = kind === 'bad' ? '#ff7a6b' : kind === 'ask' ? '#ffc857' : kind === 'answer' ? '#5fe3a1' : '#7ba4ff';
    orbs.push({ a: [a.x, a.y - a.size * 0.62], b: [b.x, b.y - b.size * 0.62], t: 0, c });
  }

  // ---------- speech bubbles ----------
  function bubbleFor(id) {
    if (id === 'team' || id === 'you') return units.get('kai');
    return units.get(id) || null;
  }
  function say(m) {
    const t = T();
    if (!t || !built) return;
    requestAnimationFrame(() => {
      sendOrb(m.from, m.to, m.kind);
      if (m.from === 'you') return; // you said it; the orb and the feed are enough
      const u = bubbleFor(m.from);
      if (!u) return;
      const b = u.querySelector('.o-bubble');
      const to = m.to === 'you' ? 'You' : m.to === 'kai' ? 'Kai' : m.to === 'team' ? 'Team' : t.who(m.to);
      b.innerHTML = `<small>to ${esc(to)}</small>${esc(m.text.length > 110 ? m.text.slice(0, 107) + '…' : m.text)}`;
      b.className = 'o-bubble k-' + (m.kind || 'info') + (m.to === 'you' ? ' to-you' : '');
      b.hidden = false;
      u.classList.add('talking');
      const pinned = m.kind === 'ask' && m.to === 'you';
      u.classList.toggle('pinned', pinned);
      // At most two people talk at once, plus a question waiting for you; older bubbles step aside.
      talking = talking.filter((x) => x !== u);
      talking.push(u);
      for (const old of talking.filter((x) => !x.classList.contains('pinned')).slice(0, -2)) hush(old);
      clearTimeout(bubbleTimers.get(u));
      bubbleTimers.set(u, setTimeout(() => hush(u), pinned ? 30000 : 7000));
    });
  }
  let talking = [];
  function hush(u) {
    clearTimeout(bubbleTimers.get(u));
    u.querySelector('.o-bubble').hidden = true;
    u.classList.remove('talking', 'pinned');
    talking = talking.filter((x) => x !== u);
  }

  // ---------- calls ----------
  let openCall = '';
  function nameOf(id) {
    const t = T();
    if (id === 'kai') return 'Kai';
    const p = partOf(id);
    if (p) return t.agentName(p.harness, p.node);
    return idle.find((a) => 'agent:' + a.id === id)?.name || t.agentName(id.replace(/^agent:/, ''));
  }
  function startCall(id) {
    const p = partOf(id);
    const h = id === 'kai' ? 'kai' : p ? p.harness : id.replace(/^agent:/, '');
    openCall = id;
    window.kaizenCall?.open({ id, name: nameOf(id), char: charOf(h), hue: HUE[charOf(h)], task: p?.title || (id === 'kai' ? T().plan()?.text : ''), status: p ? T().STATUS[p.status] || p.status : '', plan: T().plan()?.id, onClose: () => { openCall = ''; } });
  }

  // Steering events come back on the chat stream; show them in the feed like any other message.
  function event(o) {
    const t = T();
    if (!t || o.type !== 'steer') return;
    const m = {
      interrupt: { from: 'you', to: o.id, text: 'Stop. ' + o.text, kind: 'bad' },
      ask: { from: 'you', to: o.id, text: o.text, kind: 'ask', note: 'through Kai' },
      report: { from: 'kai', to: o.id, text: o.text, kind: 'assign' },
      delivered: { from: 'kai', to: o.id, text: o.text, kind: 'info' },
      reply: { from: o.id, to: 'you', text: o.text, kind: 'answer' },
    }[o.action];
    if (m) t.feedPush(m);
    if (o.id === openId) refresh();
  }

  // ---------- the side panel ----------
  function partOf(id) { return T()?.plan()?.parts.get(id); }
  function openPanel(id) {
    if (id === 'you') return;
    const free = id.startsWith('agent:');
    const panel = $('agent-panel');
    if (!panel) return;
    openId = id;
    panel.hidden = false;
    document.body.classList.add('agent-open');
    panel.innerHTML = `<div class="ap-head" id="ap-head"></div>
      <div class="ap-body">
        <div id="ap-question"></div>
        <button type="button" class="btn primary ap-review" data-ap="review" hidden>Review and keep</button>
        <h3>${id === 'kai' ? 'Conversation' : free ? 'About' : 'Transcript'}</h3><div class="log ap-log" id="ap-log" aria-live="polite">Loading…</div>
        <button type="button" class="btn primary ap-callbtn" data-ap="call"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6.2 3.2 8 6.8 6.4 8.4a9.5 9.5 0 0 0 5.2 5.2l1.6-1.6 3.6 1.8v2.4c0 .7-.6 1.2-1.3 1.1A13.6 13.6 0 0 1 2.7 4.5c-.1-.7.4-1.3 1.1-1.3z"/></svg>Call ${esc(nameOf(id))}</button>
        ${id === 'kai' || free ? '' : `<form class="ap-ask" id="ap-ask" autocomplete="off"><label for="ap-q">Ask it, through Kai</label><div class="ap-ask-row"><input id="ap-q" maxlength="2000" placeholder="What is the hard part so far?"><button class="btn">Ask</button></div></form>
        <div class="ap-actions"><button type="button" class="btn" data-ap="report">Tell it to report to Kai</button><button type="button" class="btn danger" data-ap="interrupt">Interrupt</button></div>
        <p class="note ap-help">Agents pick up questions and report requests at their next check-in with Kai. Interrupt stops the part now; it is not retried.</p>`}
        <p class="note" id="ap-msg" role="status"></p>
      </div>`;
    renderPanelHead();
    refresh();
    clearInterval(pollTimer);
    pollTimer = setInterval(() => { if (!document.hidden) refresh(); }, 2500);
    panel.querySelector('.ap-close')?.focus();
  }
  function closePanel() {
    openId = '';
    clearInterval(pollTimer);
    const panel = $('agent-panel');
    if (panel) { panel.hidden = true; panel.innerHTML = ''; }
    document.body.classList.remove('agent-open');
  }
  function renderPanelHead() {
    const t = T();
    const h = $('ap-head');
    if (!t || !h) return;
    const close = '<button type="button" class="icon-btn ap-close" data-ap="close" aria-label="Close panel"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5 5 15"/></svg></button>';
    if (openId === 'kai') {
      const plan = t.plan();
      panelExtras();
      h.innerHTML = `<span class="ap-face face" data-char="kai"></span><div><b>Kai</b><small>${esc(plan ? plan.text : 'Manager. Waiting for work.')}</small></div>${close}`;
      return;
    }
    const p = partOf(openId);
    if (!p) {
      const a = openId.replace(/^agent:/, '');
      h.innerHTML = `<span class="ap-face face" data-char="${charOf(a)}"></span><div><b>${esc(nameOf(openId))}</b><small>Sleeping · ready for work</small>${t.fuelBar(a)}</div>${close}`;
      window.kaizenFace?.paint(h.querySelector('.ap-face'), charOf(a), { expr: 'sleepy', bust: true });
      return;
    }
    h.innerHTML = `<span class="ap-face face" data-char="${charOf(p.harness)}"></span><div><b>${esc(t.agentName(p.harness, p.node))}</b><small>${esc(p.title)}</small><span class="pill ${esc(p.status)}">${esc(t.STATUS[p.status] || p.status)}</span>${p.harness ? t.fuelBar(p.harness) : ''}</div>${close}`;
    const running = p.status === 'running';
    window.kaizenFace?.paint(h.querySelector('.ap-face'), charOf(p.harness), { activity: running ? p.activity : undefined, bust: true });
    panelExtras(p);
    $('agent-panel').querySelectorAll('[data-ap="report"],[data-ap="interrupt"],#ap-ask button,#ap-q').forEach((b) => { b.disabled = !running; });
  }
  async function refresh() {
    const t = T();
    const log = $('ap-log');
    if (!t || !log || !openId) return;
    if (openId === 'kai') {
      const feed = t.plan()?.feed || [];
      log.innerHTML = feed.slice(-40).map((m) => `<div class="${esc(m.kind)}"><b>${esc(t.who(m.from))} → ${esc(t.who(m.to))}</b> ${esc(m.text)}</div>`).join('') || 'Kai has not said anything yet.';
      log.scrollTop = log.scrollHeight;
      return;
    }
    if (openId.startsWith('agent:')) {
      log.textContent = 'At its desk with nothing to do. Ask Kai for something and it may be picked, or name it: "have ' + nameOf(openId) + ' review the last change". You can also call it.';
      return;
    }
    const plan = t.plan();
    if (!plan) return;
    try {
      const j = await t.api(`/api/plans/${encodeURIComponent(plan.id)}/parts/${encodeURIComponent(openId)}`);
      const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 24;
      log.innerHTML = j.events.map((e) => `<div class="${esc(e.kind === 'log' ? 'say' : e.kind)}">${e.kind === 'tool' ? '› ' : ''}${esc(e.text)}</div>`).join('') || (j.part.status === 'pending' ? 'Waiting to start.' : 'No activity yet.');
      if (j.part.summary && j.part.status !== 'running') log.insertAdjacentHTML('beforeend', `<div class="handoff"><b>Handoff</b> ${esc(j.part.summary)}</div>`);
      if (atEnd) log.scrollTop = log.scrollHeight;
      if (j.waiting) $('ap-msg').textContent = `${j.waiting} message${j.waiting > 1 ? 's' : ''} waiting for its next check-in.`;
    } catch (err) { if (err.message !== 'auth') log.textContent = err.message; }
  }
  async function steer(action, text) {
    const t = T();
    const plan = t?.plan();
    const msg = $('ap-msg');
    if (!plan) return;
    try {
      await t.api(`/api/plans/${encodeURIComponent(plan.id)}/parts/${encodeURIComponent(openId)}/${action}`, { method: 'POST', body: JSON.stringify(text ? { text } : {}) });
      msg.textContent = action === 'interrupt' ? 'Stopped.' : action === 'report' ? 'Kai asked it to report. It will at its next check-in.' : 'Sent to Kai. The agent gets it at its next check-in.';
      refresh();
    } catch (err) { if (err.message !== 'auth') msg.textContent = err.message; }
  }
  function onPanelClick(e) {
    const b = e.target.closest('[data-ap]');
    if (!b) return;
    const a = b.dataset.ap;
    if (a === 'close') return closePanel();
    if (a === 'call') return startCall(openId);
    if (a === 'review') return reviewPlan();
    if (a === 'report') return steer('report');
    if (a === 'interrupt') {
      // Two presses: the first turns the button into a confirmation.
      if (b.dataset.sure) { delete b.dataset.sure; b.textContent = 'Interrupt'; return steer('interrupt'); }
      b.dataset.sure = '1';
      b.textContent = 'Stop it? Press again';
      setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = 'Interrupt'; } }, 4000);
    }
  }
  function onAsk(e) {
    if (e.target.id !== 'ap-ask') return;
    e.preventDefault();
    const q = $('ap-q');
    const text = q.value.trim();
    if (!text) return;
    q.value = '';
    steer('ask', text);
  }

  /** The question this agent waits on, with a box to answer it; and, once the plan is done, a way to review it. */
  function panelExtras(p) {
    const plan = T()?.plan();
    const q = $('ap-question');
    const ask = p && asks.get(p.id);
    const html = ask ? `<form class="ap-answer" id="ap-answer" data-ask="${esc(ask.askId)}" autocomplete="off"><p class="ap-q-label">! asks you</p><p class="ap-q-text">${esc(ask.question)}</p><div class="ap-ask-row"><input id="ap-a" maxlength="4000" placeholder="Your answer" aria-label="Your answer"><button class="btn primary">Answer</button></div></form>` : '';
    if (q && q.dataset.ask !== (ask?.askId || '')) { q.innerHTML = html; q.dataset.ask = ask?.askId || ''; if (ask) $('ap-a')?.focus(); }
    const rb = $('agent-panel')?.querySelector('[data-ap="review"]');
    if (rb) rb.hidden = !(plan?.done && plan.id && (!p || p.status === 'passed'));
  }
  async function onAnswer(e) {
    if (e.target.id !== 'ap-answer') return;
    e.preventDefault();
    const text = $('ap-a').value.trim();
    if (!text) return;
    try {
      await T().api('/api/answer', { method: 'POST', body: JSON.stringify({ id: e.target.dataset.ask, text }) });
      for (const [k, v] of asks) if (v.askId === e.target.dataset.ask) asks.delete(k);
      $('ap-msg').textContent = 'Answered. It carries on.';
      render();
    } catch (err) { if (err.message !== 'auth') $('ap-msg').textContent = err.message; }
  }
  function reviewPlan() {
    const plan = T()?.plan();
    if (!plan?.id) return;
    closePanel();
    window.kaizen?.setView('work');
    window.kaizenWork?.openReview(plan.id);
  }
  /** Questions waiting on you, from /api/inbox, while the office is on screen. */
  async function pollAsks() {
    clearTimeout(askTimer);
    if (!document.hidden && !$('team')?.hidden && T()) {
      try {
        const j = await T().api('/api/inbox');
        const next = new Map((j.asks || []).map((a) => [a.id, a]));
        const changed = next.size !== asks.size || [...next.keys()].some((k) => !asks.has(k));
        asks = next;
        if (changed) render();
      } catch { /* signed out or older server */ }
    }
    askTimer = setTimeout(pollAsks, 4000);
  }

  window.kaizenOffice = { call: startCall, render, say, event, open: openPanel, close: closePanel, reducedMotion: () => reduce.matches };
})();
