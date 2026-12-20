/* The character creator: how each agent looks in the 3D office. It lives in the mascot sheet, under
   the person's own mascot. Pick an agent, then in game-menu tabs (Face, Hair, Outfit, Extras) change
   any part and any colour while a live 3D chibi turns and poses. Every change saves to
   ~/.kaizen/looks.json through /api/looks, and the office redresses that agent where it stands. */
import { cast, chibiKit, lookOf, setLooks, setOffice, officeSettings, THREE } from './office3d.js';
import { CHIBI_PARTS, CHIBI_LOOKS, makeChibi, REACTION_LABELS } from './chibi.js';

const T = () => window.kaizenTeam;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const cap = (s) => s[0].toUpperCase() + s.slice(1).replace(/-/g, ' ');
const LABEL = {
  hair: 'Hair style', eyes: 'Eyes', expression: 'Expression', nose: 'Nose', glasses: 'Glasses', half: 'Half rim', sun: 'Sunglasses', brows: 'Brows', mouth: 'Mouth', top: 'Top', bottom: 'Bottom', shoes: 'Shoes', pattern: 'Pattern',
  hat: 'Hat', extra: 'Extra', size: 'Size', 'star-clip': 'Star clip', 'cat-ears': 'Cat ears', labcoat: 'Lab coat',
  dye: 'Hair dye', solid: 'One colour', split: 'Two-tone', tips: 'Coloured tips', eyePair: 'Eye pair', same: 'Matching', odd: 'Two colours',
  faceExtra: 'Face extra', carry: 'Carry', pet: 'Pet', bucket: 'Bucket hat', crown: 'Flower crown', clips: 'Hair clips', mug: 'Coffee mug',
  buns: 'Double buns', 'cat-phones': 'Cat headphones', 'plaid-scarf': 'Plaid scarf', 'neck-phones': 'Neck headphones',
};
/** Tabs of the creator: which parts and colours each shows. */
const TABS = {
  face: { label: 'Face', parts: ['eyes', 'eyePair', 'expression', 'brows', 'nose', 'mouth'], colors: ['skin', 'eyeColor', 'eyeColor2'], blush: true },
  hair: { label: 'Hair', parts: ['hair', 'dye'], colors: ['hairColor', 'hairColor2'] },
  outfit: { label: 'Outfit', parts: ['top', 'bottom', 'shoes', 'pattern'], colors: ['topColor', 'innerColor', 'bottomColor', 'shoeColor'] },
  extras: { label: 'Extras', parts: ['glasses', 'hat', 'extra', 'faceExtra', 'size'], colors: ['glassesColor', 'hatColor'] },
  gear: { label: 'Gear & pets', parts: ['carry', 'pet'], colors: ['gearColor', 'petColor'] },
};
const COLOR_LABEL = { hairColor2: 'Second hair colour (two-tone, tips)', eyeColor2: 'Second eye colour', innerColor: 'Inner layer and trim colour', skin: 'Skin', eyeColor: 'Eye colour', hairColor: 'Hair colour', topColor: 'Top colour', bottomColor: 'Bottom colour', shoeColor: 'Shoe colour', hatColor: 'Hat, ribbon and tie colour', glassesColor: 'Glasses frame colour', gearColor: 'Bag, mug and gear colour', petColor: 'Pet colour' };
const SWATCHES = {
  skin: ['#ffe9dc', '#ffe0cc', '#f6cfae', '#e8b48f', '#c98d63', '#9a6644', '#6e4630'],
  eyeColor: ['#3a8bff', '#2fbf86', '#9b74f0', '#d9822b', '#e05a7a', '#6a7a8a', '#3b2a2a'],
  hairColor: ['#2a2d3a', '#5c3a21', '#b85a34', '#e0b23a', '#ecebf2', '#4a7bff', '#5ab8f0', '#2fbf86', '#9b74f0', '#ff8fc4'],
  topColor: ['#263460', '#e8875c', '#2fbf86', '#9b74f0', '#bfe6ff', '#f3efe6', '#e05a7a', '#1f2a24'],
  bottomColor: ['#3a3f4f', '#3f6db3', '#5a3b30', '#2a2440', '#e9e9ef', '#7bc4a0'],
  shoeColor: ['#f3f1ee', '#2a2d3a', '#6b4a2f', '#e05a7a', '#4a7bff'],
  hatColor: ['#f5c25b', '#e05a3a', '#3a8fd8', '#2fbf86', '#ff5c8a', '#333340', '#f3f1ee'],
  gearColor: ['#e8875c', '#3a8fd8', '#2fbf86', '#333340', '#f3efe6', '#9b74f0', '#e0b23a'],
  petColor: ['#f0a860', '#f3efe6', '#3a3a44', '#a8a8b4', '#7ac8f0', '#f5d34a', '#e8a0b8'],
  hairColor2: ['#8fc4ff', '#ff9ad5', '#f5e3a0', '#ecebf2', '#2fbf86', '#e05a3a', '#9b74f0'],
  eyeColor2: ['#e0a030', '#3a8fe8', '#2fbf86', '#e05a7a', '#9b74f0'],
  innerColor: ['#f3f1ee', '#1c1d24', '#b5502f', '#2a4fb0', '#3fd6c8', '#3fdc8a', '#e0b040'],
  glassesColor: ['#3a2a3e', '#1d1d24', '#8a5a2b', '#c9a227', '#c0c4cc', '#e05a7a', '#3a8fd8'],
};
const POSES = { idle: 'Idle', ...REACTION_LABELS, walk: 'Walk', hop: 'Hop', nod: 'Nod', think: 'Think' };
const HEX = /^#[0-9a-f]{6}$/i;

let who = 'kai', look = null, names = {}, savedLooks = {}, preview = null, tab = 'face', pose = 'idle', framing = 'full';

const pending = new Map();
let writes = Promise.resolve();

async function agentsList() {
  const list = new Map([['you', 'You'], ['kai', 'Kai']]);
  for (const id of Object.keys(CHIBI_LOOKS)) if (!list.has(id) && id !== 'other') list.set(id, id === 'opencode' ? 'OpenCode' : cap(id));
  try {
    for (const a of await T().agents()) if (a.installed && a.id !== 'ollama') { list.set(a.id, a.name); names[a.id] = a.name; }
  } catch { /* offline: the defaults are enough */ }
  for (const id of Object.keys(savedLooks)) if (!list.has(id)) list.set(id, id);
  return list;
}

function chips(part) {
  return `<fieldset class="mb-row"><legend>${LABEL[part]}</legend><div class="mb-chips">${CHIBI_PARTS[part].map((v) =>
    `<button type="button" data-lpart="${part}" data-v="${v}" aria-pressed="${look[part] === v}">${esc(LABEL[v] || cap(v))}</button>`).join('')}</div></fieldset>`;
}
function colors(key) {
  return `<fieldset class="mb-row"><legend>${COLOR_LABEL[key]}</legend><div class="mb-swatches">${SWATCHES[key].map((c) =>
    `<button type="button" class="mb-sw" data-lcolor="${key}" data-v="${c}" aria-label="${COLOR_LABEL[key]} ${c}" aria-pressed="${look[key] === c}"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="9" fill="${c}" stroke="rgba(0,0,0,.15)"/></svg></button>`).join('')}
    <label class="mb-pick">Any<input type="color" data-lcolor-input="${key}" value="${look[key]}"></label></div></fieldset>`;
}
function tabBody() {
  const t = TABS[tab];
  return `${t.parts.map(chips).join('')}${t.colors.map(colors).join('')}${t.blush
    ? `<fieldset class="mb-row"><legend>Blush</legend><div class="mb-chips"><button type="button" data-lblush="1" aria-pressed="${look.blush}">Rosy cheeks</button></div></fieldset>` : ''}`;
}

async function render() {
  const host = document.getElementById('looks-body');
  if (!host) return;
  const list = await agentsList();
  look = lookOf(who);
  host.innerHTML = `<h3 class="lk-title">Office characters</h3>
    <p class="note">Dress yourself and each agent for the 3D office. Changes save as you go.</p>
    <div class="mb-chips lk-who" role="group" aria-label="Agent">${[...list].map(([id, name]) =>
      `<button type="button" data-lwho="${esc(id)}" aria-pressed="${id === who}">${id === 'kai' ? '<span class="kai-face face" data-char="kai" aria-hidden="true"></span>' : `<img src="/studio/character-${Object.hasOwn(CHIBI_LOOKS, id) ? id : 'other'}.webp" alt="" width="36" height="36">`}${esc(name)}</button>`).join('')}</div>
    <div class="mb lk">
      <div class="mb-preview"><div class="lk-stage" id="lk-stage" role="img" aria-label="${esc(list.get(who) || who)} in 3D"></div>
        <div class="mb-chips lk-camera" role="group" aria-label="Preview framing">
          <button type="button" data-lframe="full" aria-pressed="${framing === 'full'}">Full body</button>
          <button type="button" data-lframe="close" aria-pressed="${framing === 'close'}">Close-up</button>
        </div>
        <div class="mb-chips lk-poses" role="group" aria-label="Preview reaction">${Object.entries(POSES).map(([k, l]) =>
          `<button type="button" data-lpose="${k}" aria-pressed="${pose === k}">${l}</button>`).join('')}</div>
        <button type="button" class="btn" id="lk-reset"${savedLooks[who] ? '' : ' disabled'}>Back to default</button></div>
      <div class="mb-controls">
        <div class="lk-tabs" role="tablist" aria-label="Part of the character">${Object.entries(TABS).map(([k, t]) =>
          `<button type="button" role="tab" id="lk-tab-${k}" data-ltab="${k}" aria-selected="${tab === k}" aria-controls="lk-panel" tabindex="${tab === k ? 0 : -1}">${t.label}</button>`).join('')}</div>
        <div id="lk-panel" role="tabpanel" aria-labelledby="lk-tab-${tab}" class="lk-panel">${tabBody()}</div>
      </div>
    </div>
    <p class="muted lk-msg" id="lk-msg" role="status"></p>
    ${roomHtml()}`;
  host.querySelectorAll('[data-lwho]').forEach((b) => b.addEventListener('click', () => { who = b.dataset.lwho; render(); }));
  host.querySelectorAll('[data-lpose]').forEach((b) => b.addEventListener('click', () => {
    pose = b.dataset.lpose;
    host.querySelectorAll('[data-lpose]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    preview?.ch?.setState(pose);
  }));
  host.querySelectorAll('[data-lframe]').forEach((b) => b.addEventListener('click', () => {
    framing = b.dataset.lframe;
    preview?.faceForward();
    host.querySelectorAll('[data-lframe]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  }));
  const tabs = [...host.querySelectorAll('[data-ltab]')];
  tabs.forEach((b, i) => {
    b.addEventListener('click', () => showTab(b.dataset.ltab));
    b.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (d) { e.preventDefault(); const n = tabs[(i + d + tabs.length) % tabs.length]; showTab(n.dataset.ltab); host.querySelector(`#lk-tab-${n.dataset.ltab}`)?.focus(); }
    });
  });
  wirePanel(host);
  host.querySelector('#lk-reset').addEventListener('click', () => queueSave(who, null));
  wireRoom(host);
  await showPreview();
}

function showTab(k) {
  tab = k;
  document.querySelectorAll('[data-ltab]').forEach((b) => { const on = b.dataset.ltab === k; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
  const panel = document.getElementById('lk-panel');
  if (!panel) return;
  panel.setAttribute('aria-labelledby', `lk-tab-${k}`);
  panel.innerHTML = tabBody();
  wirePanel(panel);
}

function wirePanel(host) {
  host.querySelectorAll('[data-lpart]').forEach((b) => b.addEventListener('click', () => change({ [b.dataset.lpart]: b.dataset.v })));
  host.querySelectorAll('[data-lcolor]').forEach((b) => b.addEventListener('click', () => change({ [b.dataset.lcolor]: b.dataset.v })));
  host.querySelectorAll('[data-lcolor-input]').forEach((i) => i.addEventListener('input', () => { if (HEX.test(i.value)) change({ [i.dataset.lcolorInput]: i.value.toLowerCase() }); }));
  host.querySelectorAll('[data-lblush]').forEach((b) => b.addEventListener('click', () => change({ blush: !look.blush })));
}

function change(patch) {
  look = { ...look, ...patch };
  savedLooks = { ...savedLooks, [who]: look };
  // Mark the pressed chips and swatches without rebuilding the sheet (keeps focus and scroll).
  for (const [k, v] of Object.entries(patch)) {
    document.querySelectorAll(`[data-lpart="${k}"], [data-lcolor="${k}"]`).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
    const pick = document.querySelector(`[data-lcolor-input="${k}"]`);
    if (pick && pick.value !== v) pick.value = v;
    if (k === 'blush') document.querySelector('[data-lblush]')?.setAttribute('aria-pressed', String(v));
  }
  document.getElementById('lk-reset')?.removeAttribute('disabled');
  // Colour drags fire many times a second: redraw the preview at most once a frame, the office after a pause.
  cancelAnimationFrame(change.raf);
  change.raf = requestAnimationFrame(showPreview);
  queueSave(who, look);
}

function queueSave(agent, value) {
  clearTimeout(pending.get(agent)?.timer);
  const edit = { value };
  pending.set(agent, edit);
  if (!value) {
    delete savedLooks[agent];
    render();
  }
  edit.timer = setTimeout(() => {
    writes = writes.then(() => save(agent, edit));
  }, value ? 400 : 0);
}

async function save(agent, edit) {
  if (pending.get(agent) !== edit) return;
  try {
    await T().api('/api/looks', { method: 'POST', body: JSON.stringify({ agent, look: edit.value }) });
    if (pending.get(agent) !== edit) return;
    pending.delete(agent);
    setLooks(savedLooks);
    const msg = document.getElementById('lk-msg');
    if (who === agent && msg) msg.textContent = edit.value ? 'Saved.' : 'Back to the default look.';
  } catch (err) {
    const msg = document.getElementById('lk-msg');
    if (pending.get(agent) === edit && who === agent && msg) msg.textContent = `Not saved: ${err.message || err}`;
  }
}

// ---------- the turning 3D preview ----------

function ensurePreview(host) {
  if (preview && preview.host === host) return preview;
  preview?.stop();
  const probe = document.createElement('canvas');
  if (!(probe.getContext('webgl2') || probe.getContext('webgl'))) return null;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  host.append(renderer.domElement);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight('#ffffff', '#8a7fa0', 1.6));
  const key = new THREE.DirectionalLight('#fff4e6', 2.2);
  key.position.set(2, 4, 3);
  scene.add(key);
  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 20);
  camera.position.set(0, 1.05, 4.2);
  camera.lookAt(0, 0.78, 0);
  let lastFrame = performance.now();
  const head = new THREE.Vector3();
  const p = { host, renderer, scene, camera, ch: null, raf: 0, faceForward() { turn = 0; }, stop() { cancelAnimationFrame(p.raf); p.ch?.dispose(); renderer.dispose(); renderer.domElement.remove(); } };
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Drag to turn the character; it turns slowly on its own otherwise.
  let drag = null, turn = framing === 'close' ? 0 : 0.5;
  renderer.domElement.addEventListener('pointerdown', (e) => { drag = e.clientX; renderer.domElement.setPointerCapture(e.pointerId); });
  renderer.domElement.addEventListener('pointermove', (e) => { if (drag === null) return; turn += (e.clientX - drag) * 0.012; drag = e.clientX; });
  renderer.domElement.addEventListener('pointerup', () => { drag = null; });
  const tick = (time = performance.now()) => {
    p.raf = requestAnimationFrame(tick);
    if (!host.isConnected) { p.stop(); preview = null; return; }
    const w = host.clientWidth, h = host.clientHeight;
    if (w && h && (renderer.domElement.width !== Math.round(w * renderer.getPixelRatio()))) { renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); }
    const dt = Math.min(0.05, Math.max(0, (time - lastFrame) / 1000));
    lastFrame = time;
    if (!still && drag === null && framing === 'full') turn += dt * 0.5;
    if (p.ch) { p.ch.root.rotation.y = turn; p.ch.still = still; p.ch.update(dt); }
    if (framing === 'close' && p.head) {
      p.head.getWorldPosition(head);
      camera.position.set(0, head.y + 0.14, 2.25);
      camera.lookAt(0, head.y + 0.12, 0);
    } else {
      camera.position.set(0, 1.05, 4.2);
      camera.lookAt(0, 0.78, 0);
    }
    renderer.render(scene, camera);
  };
  tick();
  preview = p;
  return p;
}

async function showPreview() {
  const host = document.getElementById('lk-stage');
  if (!host) return;
  await cast();
  if (!host.isConnected) return;
  const kit = chibiKit();
  if (!kit) { host.textContent = 'The characters did not load.'; return; }
  const p = ensurePreview(host);
  if (!p) { host.textContent = 'A 3D preview needs WebGL.'; return; }
  if (p.ch) { p.scene.remove(p.ch.root); p.ch.dispose(); }
  p.ch = makeChibi(look, kit, who);
  p.head = p.ch.root.getObjectByName('head');
  p.ch.setState(pose);
  p.ch.update(0.016);
  p.scene.add(p.ch.root);
}

// Open with the mascot sheet; the office shows saved looks from the start.
async function boot() {
  try {
    savedLooks = (await T().api('/api/looks')).looks || {};
    for (const [agent, edit] of pending) {
      if (edit.value) savedLooks[agent] = edit.value;
      else delete savedLooks[agent];
    }
    setLooks(savedLooks);
  } catch { /* older server */ }
  try { const o = (await T().api('/api/office')).office; if (o) { room = { ...o, colors: { ...(o.colors || {}) } }; setOffice(room); } } catch { /* older server */ }
}
window.kaizenLooks3d = { async open(id) { if (id) who = id; await boot(); await render(); } };


// ---------- the room: theme, time of day, size, colours ----------

const ROOM = {
  theme: { cozy: 'Cozy wood', studio: 'Night studio', loft: 'Bright loft', garden: 'Garden' },
  time: { appearance: 'Match app theme', auto: 'Follow my clock', day: 'Day', sunset: 'Sunset', night: 'Night' },
  size: { small: 'Small', medium: 'Medium', large: 'Large' },
};
const ROOM_COLORS = {
  floor: ['#c89c6d', '#8a6a4a', '#3b4058', '#e4dccf', '#a3c98d', '#b9b9c4'],
  wall: ['#e9dcc6', '#fbf8f2', '#2c3148', '#eef3e2', '#f3d9d2', '#cfe0f5'],
  accent: ['#ffb07a', '#7ba4ff', '#5fb0ff', '#f5c25b', '#e05a7a', '#5fe3a1'],
};
let room = null, roomTimer = 0;

function roomHtml() {
  room ||= { ...officeSettings(), colors: { ...(officeSettings().colors || {}) } };
  const chips = (k) => `<fieldset class="mb-row"><legend>${k === 'time' ? 'Time of day' : k[0].toUpperCase() + k.slice(1)}</legend><div class="mb-chips">${Object.entries(ROOM[k]).map(([v, label]) =>
    `<button type="button" data-room="${k}" data-v="${v}" aria-pressed="${room[k] === v}">${label}</button>`).join('')}</div></fieldset>`;
  const colors = (k) => `<fieldset class="mb-row"><legend>${k[0].toUpperCase() + k.slice(1)} colour</legend><div class="mb-swatches">${ROOM_COLORS[k].map((c) =>
    `<button type="button" class="mb-sw" data-rcolor="${k}" data-v="${c}" aria-label="${k} ${c}" aria-pressed="${room.colors[k] === c}"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="9" fill="${c}"/></svg></button>`).join('')}
    <label class="mb-pick">Other<input type="color" data-rcolor-input="${k}" value="${room.colors[k] || ROOM_COLORS[k][0]}"></label></div></fieldset>`;
  return `<section class="lk-room" aria-labelledby="lk-room-title">
    <h3 class="lk-title" id="lk-room-title">Office room</h3>
    <p class="note">The room everyone works in. Colours go over the theme's own; picking a theme clears them.</p>
    <div class="mb-controls">${['theme', 'time', 'size'].map(chips).join('')}${['floor', 'wall', 'accent'].map(colors).join('')}</div>
    <p class="lk-room-foot"><button type="button" class="btn" id="lk-room-reset">Default room</button><span class="muted lk-msg" id="lk-room-msg" role="status"></span></p>
  </section>`;
}

function wireRoom(host) {
  host.querySelectorAll('[data-room]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.room;
    changeRoom(k === 'theme' ? { theme: b.dataset.v, colors: {} } : { [k]: b.dataset.v });
  }));
  host.querySelectorAll('[data-rcolor]').forEach((b) => b.addEventListener('click', () => changeRoom({ colors: { ...room.colors, [b.dataset.rcolor]: b.dataset.v } })));
  host.querySelectorAll('[data-rcolor-input]').forEach((i) => i.addEventListener('change', () => {
    if (HEX.test(i.value)) changeRoom({ colors: { ...room.colors, [i.dataset.rcolorInput]: i.value.toLowerCase() } });
  }));
  host.querySelector('#lk-room-reset')?.addEventListener('click', () => saveRoom(null));
}

function markRoom() {
  document.querySelectorAll('[data-room]').forEach((b) => b.setAttribute('aria-pressed', String(room[b.dataset.room] === b.dataset.v)));
  document.querySelectorAll('[data-rcolor]').forEach((b) => b.setAttribute('aria-pressed', String(room.colors[b.dataset.rcolor] === b.dataset.v)));
}

function changeRoom(patch) {
  room = { ...room, ...patch };
  markRoom();
  setOffice(room);
  clearTimeout(roomTimer);
  roomTimer = setTimeout(() => saveRoom(room), 400);
}

async function saveRoom(value) {
  const msg = document.getElementById('lk-room-msg');
  try {
    const j = await T().api('/api/office', { method: 'POST', body: JSON.stringify({ office: value }) });
    room = { ...j.office, colors: { ...(j.office.colors || {}) } };
    if (!value) { setOffice(room); render(); }
    if (msg) msg.textContent = value ? 'Saved.' : 'Back to the default room.';
  } catch (err) {
    if (msg) msg.textContent = `Not saved: ${err.message || err}`;
  }
}
