/* The 3D office: a bigger room with stations and machines, where every agent is a rigged 3D
   character that walks to the work and uses the machine there. The characters are our own anime
   chibis (ui/chibi.js, every part and colour editable); furniture and machines are CC0 models
   (ui/office3d/CREDITS.md). If the chibi kit cannot load, the CC0 KayKit characters stand in: each
   of their looks mixes parts of five base characters with an outfit colour.

   This file only draws. ui/office.js still owns the data, the agent panel, asks, the HUD and calls:
   the 3D stage sits in office.js's #o-stage, reads window.kaizenTeam, and opens panels through
   window.kaizenOffice. Without WebGL, or if a model fails, the 2.5D office stays as it was. */
import * as THREE from './vendor/three/three.module.js';
import { GLTFLoader } from './vendor/three/GLTFLoader.js';
import { OBJLoader } from './vendor/three/OBJLoader.js';
import { MTLLoader } from './vendor/three/MTLLoader.js';
import { OrbitControls } from './vendor/three/OrbitControls.js';
import * as SkeletonUtils from './vendor/three/SkeletonUtils.js';
import { loadChibiKit, makeChibi, lookFor, reactionMood } from './chibi.js';

const T = () => window.kaizenTeam;
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------- looks: which parts and colours each character wears ----------

/** Base characters, each a file of parts on the shared rig. */
const BASES = ['rogue', 'rogue_hooded', 'knight', 'mage', 'barbarian'];
const FILE = { rogue: 'rig', rogue_hooded: 'rogue_hooded', knight: 'knight', mage: 'mage', barbarian: 'barbarian' };
/** The parts a look can pick, and the node name prefix in each base file. */
const PREFIX = { rogue: 'Rogue', rogue_hooded: 'Rogue', knight: 'Knight', mage: 'Mage', barbarian: 'Barbarian' };
export const PARTS = {
  head: { rogue: 'Rogue_Head', rogue_hooded: 'Rogue_Head_Hooded', knight: 'Knight_Head', mage: 'Mage_Head', barbarian: 'Barbarian_Head' },
  hat: { none: null, helmet: ['knight', 'Knight_Helmet'], wizard: ['mage', 'Mage_Hat'], horned: ['barbarian', 'Barbarian_Hat'] },
  cape: { none: null, rogue: ['rogue', 'Rogue_Cape'], knight: ['knight', 'Knight_Cape'], mage: ['mage', 'Mage_Cape'], barbarian: ['barbarian', 'Barbarian_Cape'] },
  prop: { none: null, mug: ['barbarian', 'Mug'], book: ['mage', 'Spellbook'], wand: ['mage', '1H_Wand'], staff: ['mage', '2H_Staff'] },
  body: { rogue: 'Rogue', knight: 'Knight', mage: 'Mage', barbarian: 'Barbarian' },
  size: { small: 0.88, normal: 1, tall: 1.12 },
};

/** KayKit stand-ins (only when the chibi kit fails): every agent looks different by default. */
export const LOOKS = {
  kai: { head: 'rogue_hooded', body: 'rogue', hat: 'none', cape: 'none', prop: 'none', outfit: '#302825', size: 'tall' },
  claude: { head: 'mage', body: 'mage', hat: 'none', cape: 'mage', prop: 'book', outfit: '#e8875c' },
  codex: { head: 'knight', body: 'knight', hat: 'none', cape: 'none', prop: 'mug', outfit: '#55688f' },
  opencode: { head: 'rogue', body: 'rogue', hat: 'none', cape: 'rogue', prop: 'none', outfit: '#2fbf86' },
  hermes: { head: 'mage', body: 'mage', hat: 'wizard', cape: 'none', prop: 'wand', outfit: '#9b74f0' },
  gemini: { head: 'rogue_hooded', body: 'knight', hat: 'none', cape: 'knight', prop: 'none', outfit: '#5ab8f0' },
  aider: { head: 'knight', body: 'barbarian', hat: 'helmet', cape: 'none', prop: 'none', outfit: '#e0b23a' },
  goose: { head: 'barbarian', body: 'barbarian', hat: 'horned', cape: 'none', prop: 'mug', outfit: '#e9e9ef' },
  qwen: { head: 'mage', body: 'rogue', hat: 'none', cape: 'mage', prop: 'book', outfit: '#6f5bd8' },
  other: { head: 'barbarian', body: 'knight', hat: 'none', cape: 'none', prop: 'none', outfit: '#c09a74' },
};
/** Looks the person changed, from ~/.kaizen/looks.json through /api/looks. */
let saved = {};
/** The chibi look an agent wears: its own default, then whatever the person changed. */
const lookOf = (char) => lookFor(char, saved[char]);
const kayLookOf = (char) => ({ size: 'normal', ...LOOKS.other, ...(LOOKS[char] || {}) });
const charOf = (h) => (h && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(h) ? h : 'other');
async function loadOffice() {
  try { office = { ...office, ...((await T().api('/api/office')).office || {}) }; } catch { /* older server: the default room */ }
}

// ---------- the room: stations, desks, walking grid ----------

/** Room is 26 x 18 metres around the origin; the camera looks from the front right. */
/** Room sizes: the medium room's layout is drawn in its own metres; others stretch it and add desks. */
const WALL_HEIGHT = 3.2;
const SIZES = { small: { W: 18, D: 12, desks: 6 }, medium: { W: 26, D: 18, desks: 8 }, large: { W: 34, D: 22, desks: 12 } };
let W = 26, D = 18, SX = 1, SZ = 1;
/** Where each kind of work happens (medium-room metres): the spot, which way to face, what to do. */
const BASE_STATION = {
  search: { at: [1.2, -6.6], face: Math.PI, anim: 'Interact' },
  read: { at: [-9.6, -5.2], face: Math.PI / 2, anim: 'Sit_Chair_Idle', sit: true },
  test: { at: [7.4, -4.4], face: Math.PI, anim: 'Use_Item' },
  run: { at: [10, -1.8], face: Math.PI, anim: 'Interact' },
  web: { at: [4.8, -6.6], face: Math.PI, anim: 'Interact' },
  think: { at: [-3.2, -7.0], face: Math.PI, anim: 'Spellcasting' },
  ask: { at: [-3.3, 4.15], face: 0, anim: 'Wave' }, // chibis wave for attention; KayKit falls back to Idle
  coffee: { at: [9.65, 6.55], face: Math.PI / 2, anim: 'Idle' },
};
/** Desks for everyone with a part (and free agents), in the order they fill; Kai has the big one. */
const BASE_DESKS = [[-8, -1], [-5, -1], [-2, -1], [-8, 2.4], [-5, 2.4], [-2, 2.4], [2.6, 2.4], [5.6, 2.4], [5.6, -1.2], [8.6, -1.2], [8.6, 2.4], [-11, -1]];
const BASE_KAI = [2.6, -1.2];
const S = ([x, z]) => [x * SX, z * SZ];
let DESKS = BASE_DESKS.slice(0, 8), KAI_DESK = BASE_KAI, STATION = BASE_STATION;

const CELL = 0.5;
let GW = 0, GD = 0, blocked = new Uint8Array(0), soft = new Uint8Array(0);
function layout(size) {
  const z = SIZES[size] || SIZES.medium;
  W = z.W; D = z.D; SX = W / 26; SZ = D / 18;
  DESKS = BASE_DESKS.slice(0, z.desks).map(S);
  KAI_DESK = S(BASE_KAI);
  STATION = Object.fromEntries(Object.entries(BASE_STATION).map(([k, v]) => [k, { ...v, at: S(v.at) }]));
  GW = Math.round(W / CELL); GD = Math.round(D / CELL);
  clearGrid();
}
function clearGrid() {
  blocked = new Uint8Array(GW * GD);
  soft = new Uint8Array(GW * GD);
  // The two walls are solid; the open sides end at the grid's edge.
  for (let i = 0; i < GW; i++) for (let j = 0; j < GD; j++) if (i < 1 || j < 1) blocked[j * GW + i] = 1;
}
layout('medium');
const cellOf = (x, z) => [Math.max(0, Math.min(GW - 1, Math.floor((x + W / 2) / CELL))), Math.max(0, Math.min(GD - 1, Math.floor((z + D / 2) / CELL)))];
const centerOf = (i, j) => [(i + 0.5) * CELL - W / 2, (j + 0.5) * CELL - D / 2];
/** Mark furniture on the walking grid: solid things block, chairs and low things only cost more. */
function block(box, pad = 0.15, how = 'solid') {
  const [i0, j0] = cellOf(box.min.x - pad, box.min.z - pad);
  const [i1, j1] = cellOf(box.max.x + pad, box.max.z + pad);
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) (how === 'solid' ? blocked : soft)[j * GW + i] = 1;
}
const isFree = (x, z) => { const [i, j] = cellOf(x, z); return !blocked[j * GW + i]; };
/** The nearest walkable spot to `at` (itself when free), so nobody is sent into a table. */
function freeSpot(at, strict = false) {
  if (isFree(...at) && !(strict && soft[cellOf(...at)[1] * GW + cellOf(...at)[0]])) return at;
  const [si, sj] = cellOf(...at);
  for (let r = 1; r < 8; r++) {
    let best = null, bd = Infinity;
    for (let i = si - r; i <= si + r; i++) for (let j = sj - r; j <= sj + r; j++) {
      if (i < 0 || j < 0 || i >= GW || j >= GD || blocked[j * GW + i] || soft[j * GW + i]) continue;
      const d = Math.hypot(i - si, j - sj);
      if (d < bd) { bd = d; best = centerOf(i, j); }
    }
    if (best) return best;
  }
  return at;
}
/** Spots around a station for the 1st, 2nd, 3rd… person there: side by side, then a row behind. */
function slot(st, k) {
  const fwd = [Math.sin(st.face), Math.cos(st.face)], side = [Math.cos(st.face), -Math.sin(st.face)];
  const lat = [0, -0.9, 0.9, -1.8, 1.8][k % 5], back = Math.floor(k / 5) * 0.9;
  const at = freeSpot([st.at[0] + side[0] * lat - fwd[0] * back, st.at[1] + side[1] * lat - fwd[1] * back]);
  return { ...st, at, anim: k && st.sit ? 'Idle' : st.anim };
}

/** A* over the floor grid (8-way, no corner cutting). Chairs and people standing about cost more,
    so walkers go around them when they can. Returns world points, the end included. */
function route(from, to, avoid = new Set()) {
  const [si, sj] = cellOf(...from), [ti, tj] = cellOf(...to);
  const key = (i, j) => j * GW + i;
  const free = (i, j) => i >= 0 && j >= 0 && i < GW && j < GD && (!blocked[key(i, j)] || (i === ti && j === tj) || (i === si && j === sj));
  const g = new Map([[key(si, sj), 0]]), came = new Map();
  const open = [[Math.hypot(ti - si, tj - sj), si, sj]];
  const seen = new Set();
  let best = key(si, sj), bestH = Math.hypot(ti - si, tj - sj);
  while (open.length) {
    open.sort((a, b) => a[0] - b[0]);
    const [, i, j] = open.shift();
    const k = key(i, j);
    if (seen.has(k)) continue;
    seen.add(k);
    const h = Math.hypot(ti - i, tj - j);
    if (h < bestH) { bestH = h; best = k; }
    if (i === ti && j === tj) break;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const ni = i + di, nj = j + dj;
      if (!free(ni, nj) || (di && dj && (!free(i + di, j) || !free(i, j + dj)))) continue;
      const nk = key(ni, nj);
      const end = ni === ti && nj === tj;
      const cost = g.get(k) + (di && dj ? 1.414 : 1) + (!end && soft[nk] ? 3 : 0) + (!end && avoid.has(nk) ? 8 : 0);
      if (cost < (g.get(nk) ?? Infinity)) { g.set(nk, cost); came.set(nk, k); open.push([cost + Math.hypot(ti - ni, tj - nj), ni, nj]); }
    }
  }
  // Out of reach (walled in): walk to the nearest reachable cell, then the last step.
  let k = came.has(key(ti, tj)) ? key(ti, tj) : best;
  const pts = [];
  while (k !== key(si, sj) && came.has(k)) { pts.unshift(centerOf(k % GW, Math.floor(k / GW))); k = came.get(k); }
  pts.push(to);
  // Straighten: drop points that lie on a line with their neighbours.
  return pts.filter((p, n) => n === 0 || n === pts.length - 1 || (pts[n + 1][0] - p[0]) * (p[1] - pts[n - 1][1]) !== (pts[n + 1][1] - p[1]) * (p[0] - pts[n - 1][0]));
}

// ---------- loading ----------

const gltf = new GLTFLoader();
const cache = new Map();
const officeAssets = new URL('./office3d/', import.meta.url);
const loadGlb = (name) => cache.get(name) || cache.set(name, gltf.loadAsync(new URL(`models/${name}.glb`, officeAssets).href)).get(name);
const loadGltf = (name) => cache.get(name) || cache.set(name, gltf.loadAsync(new URL(`furniture/${name}.gltf`, officeAssets).href)).get(name);
function loadObj(name) {
  if (cache.has(name)) return cache.get(name);
  const p = new MTLLoader().setPath(new URL('furniture/', officeAssets).href).loadAsync(`${name}.mtl`).then((m) => {
    m.preload();
    return new OBJLoader().setMaterials(m).setPath(new URL('furniture/', officeAssets).href).loadAsync(`${name}.obj`);
  });
  cache.set(name, p);
  return p;
}

/** The characters, loaded once for the office and the look editor: the chibi kit, or if it fails, KayKit's rig and parts. */
let casting;
function cast() {
  casting ||= loadChibiKit().then((k) => { kit = k; }, (err) => {
    console.warn('chibi kit failed, using KayKit characters', err);
    return Promise.all([loadGlb('rig'), ...BASES.filter((b) => b !== 'rogue').map((b) => loadGlb(FILE[b]))]).then(([r, ...rest]) => {
      rig = { scene: r.scene, clips: r.animations };
      bases.rogue = r.scene;
      BASES.filter((b) => b !== 'rogue').forEach((b, i) => { bases[b] = rest[i].scene; });
    });
  });
  return casting;
}
const ready = () => Boolean(kit || rig);

// ---------- the stage ----------

let renderer, scene, camera, controls, clock, stage, tags, raycaster, pointer;
let kit = null; // the chibi kit (ui/chibi.js)
let rig; // KayKit { scene, clips }, only when the kit failed
const bases = {}; // base name -> gltf scene (parts)
const people = new Map(); // id -> person
const screens = []; // { mesh, station } machine screens that light up when used
let needs = true, lastKey = '', started = false;

/** Fit a model into a footprint of `size` metres (its widest side), standing on the floor. */
function fit(obj, size, y = 0) {
  const box = new THREE.Box3().setFromObject(obj);
  const s = size / Math.max(box.max.x - box.min.x, box.max.z - box.min.z);
  obj.scale.setScalar(s);
  // Centre the footprint on the spot and stand it on y.
  const b2 = new THREE.Box3().setFromObject(obj);
  obj.position.x -= (b2.min.x + b2.max.x) / 2;
  obj.position.z -= (b2.min.z + b2.max.z) / 2;
  obj.position.y += y - b2.min.y;
  return obj;
}
function shade(obj) {
  obj.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    for (const m of [].concat(o.material)) if (m.isMeshPhongMaterial) m.shininess = 8;
  });
  return obj;
}
async function put(kind, name, x, z, { rot = 0, size = 1, y = 0, solid = true, tint, raw = false, into = null } = {}) {
  if (!raw) [x, z] = S([x, z]);
  // Inside a piece, x and z are metres from the piece's spot (already in this room's size).
  if (into) { x -= into.userData.home[0]; z -= into.userData.home[1]; }
  const src = kind === 'obj' ? await loadObj(name) : (await loadGltf(name)).scene;
  const o = shade(src.clone(true));
  o.rotation.y = rot;
  fit(o, size, y);
  o.position.x += x;
  o.position.z += z;
  if (tint) o.traverse((m) => {
    if (!m.isMesh) return;
    const mats = [].concat(m.material).map((x) => { const c = x.clone(); c.color.multiply(new THREE.Color(tint)); return c; });
    m.material = Array.isArray(m.material) ? mats : mats[0];
  });
  (into || room).add(o);
  // What it blocks on the walking grid is worked out from where it stands (see regrid()).
  if (solid) o.userData.solid = solid;
  return o;
}

// ---------- pieces: furniture you can move (Arrange) ----------

/** Saved spots for this project ({ size: { id: { x, z, turn, hidden } } }), from /api/office/layout. */
let layoutSaved = {};
const pieces = new Map(); // id -> group (userData: piece, home [x, z], work: true when people use it)
const placedHere = () => layoutSaved[office.size] || {};
/** A movable piece of furniture at (x, z) (medium-room metres unless raw); its parts go inside. */
function piece(id, x, z, { raw = false, work = false } = {}) {
  if (!raw) [x, z] = S([x, z]);
  const g = new THREE.Group();
  g.userData = { piece: id, home: [x, z], work };
  const at = placedHere()[id];
  g.position.set(at ? at.x : x, 0, at ? at.z : z);
  g.rotation.y = at ? at.turn * Math.PI / 2 : 0;
  g.visible = !(at?.hidden && !work);
  room.add(g);
  pieces.set(id, g);
  return g;
}
/** Where a spot laid out next to a piece's home is now, after the piece was moved and turned. */
function onPiece(id, [x, z]) {
  const g = pieces.get(id);
  if (!g) return [x, z];
  const dx = x - g.userData.home[0], dz = z - g.userData.home[1], a = g.rotation.y;
  return [g.position.x + dx * Math.cos(a) + dz * Math.sin(a), g.position.z - dx * Math.sin(a) + dz * Math.cos(a)];
}
const turnOf = (id) => pieces.get(id)?.rotation.y || 0;
/** Mark the walking grid from where everything stands now (after building, and after each move). */
function regrid() {
  clearGrid();
  room.updateMatrixWorld(true);
  room.traverse((o) => {
    if (!o.userData.solid) return;
    let g = o.parent;
    while (g && !g.userData.piece && g !== room) g = g.parent;
    if (g && g !== room && !g.visible) return;
    block(new THREE.Box3().setFromObject(o), o.userData.solid === 'soft' ? 0 : 0.15, o.userData.solid === true ? 'solid' : o.userData.solid);
  });
}
/** Which piece each kind of work happens at, so the spot moves with it. */
const STATION_AT = { search: 'search-kiosk', read: 'armchair', test: 'test-bench', run: 'rack-2', web: 'web-desk', think: 'whiteboard', ask: 'rug', coffee: 'coffee-table' };
function stationNow(k) {
  const st = STATION[k];
  return { ...st, at: onPiece(STATION_AT[k], st.at), face: st.face + turnOf(STATION_AT[k]) };
}
const deskId = (i) => `desk-${i + 1}`;
const topOf = (o) => new THREE.Box3().setFromObject(o).max.y;

/** Room themes: floor, wall, rug-and-lamp accent, and the base sky. Custom colours go on top. */
const THEMES = {
  cozy: { floor: '#c89c6d', wall: '#e9dcc6', accent: '#ffb07a', grid: '#a37a51' },
  studio: { floor: '#3b4058', wall: '#2c3148', accent: '#7ba4ff', grid: '#4a5070' },
  loft: { floor: '#e4dccf', wall: '#fbf8f2', accent: '#5fb0ff', grid: '#cfc4b2' },
  garden: { floor: '#a3c98d', wall: '#eef3e2', accent: '#f5c25b', grid: '#8db577' },
};
/** Time of day: what the windows show and how the sun and lamps light the room. */
const TIMES = {
  day: { sky: '#8cc8ff', glow: 0.9, bg: '#b9dcff', sun: '#fff6e8', sunI: 2.8, sunAt: [6, 18, 9], hemi: 1.5, lamps: 0.6 },
  sunset: { sky: '#ff9a6b', glow: 0.9, bg: '#3a2a4a', sun: '#ffb070', sunI: 2.0, sunAt: [16, 7, 6], hemi: 1.0, lamps: 1.2 },
  night: { sky: '#1c2f66', glow: 0.7, bg: '#141a3a', sun: '#a9b8ff', sunI: 0.9, sunAt: [8, 16, 10], hemi: 0.75, lamps: 1.8 },
};
let office = { theme: 'cozy', time: 'appearance', size: 'medium', colors: {} };
let room, mats = {}, lights = {};
const timeNow = () => {
  if (office.time === 'appearance') return getComputedStyle(document.documentElement).colorScheme === 'dark' ? TIMES.night : TIMES.day;
  if (office.time !== 'auto') return TIMES[office.time] || TIMES.night;
  const h = new Date().getHours();
  return h >= 7 && h < 17 ? TIMES.day : h >= 17 && h < 20 ? TIMES.sunset : TIMES.night;
};

/** Colour the room and light it for the theme and the time of day (no rebuild needed). */
function applyLook() {
  const th = { ...(THEMES[office.theme] || THEMES.cozy), ...office.colors };
  const tm = timeNow();
  mats.floor?.color.set(th.floor);
  mats.wall?.color.set(th.wall);
  mats.rug?.color.set(th.accent);
  if (mats.glass) { mats.glass.emissive.set(tm.sky); mats.glass.emissiveIntensity = tm.glow; }
  const backdrop = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || tm.bg;
  scene.background = new THREE.Color(backdrop);
  scene.fog.color.set(backdrop);
  lights.hemi.intensity = tm.hemi;
  lights.sun.color.set(tm.sun);
  lights.sun.intensity = tm.sunI;
  lights.sun.position.set(tm.sunAt[0] * SX, tm.sunAt[1], tm.sunAt[2] * SZ);
  for (const l of lights.lamps) { l.intensity = 6 * tm.lamps; }
  lights.lamps[3]?.color.set(th.accent);
  needs = true;
}

async function buildRoom() {
  leaveSeat(people.get('you'));
  if (room) scene.remove(room);
  pieces.clear();
  room = new THREE.Group();
  scene.add(room);
  screens.length = 0;
  layout(office.size);
  // Floor and the two walls; the camera's sides are open.
  mats.floor = new THREE.MeshStandardMaterial({ color: '#c89c6d', roughness: 0.85 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), mats.floor);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  const th = { ...(THEMES[office.theme] || THEMES.cozy), ...office.colors };
  const tiles = new THREE.GridHelper(Math.max(W, D), Math.max(W, D), th.grid || '#a37a51', th.grid || '#b88b5d');
  tiles.scale.set(W / Math.max(W, D), 1, D / Math.max(W, D));
  tiles.position.y = 0.002;
  tiles.material.opacity = 0.3;
  tiles.material.transparent = true;
  room.add(tiles);
  mats.wall = new THREE.MeshStandardMaterial({ color: '#e9dcc6', roughness: 0.95 });
  const back = new THREE.Mesh(new THREE.BoxGeometry(W, WALL_HEIGHT, 0.25), mats.wall);
  back.position.set(0, WALL_HEIGHT / 2, -D / 2);
  const left = new THREE.Mesh(new THREE.BoxGeometry(0.25, WALL_HEIGHT, D), mats.wall);
  left.position.set(-W / 2, WALL_HEIGHT / 2, 0);
  for (const w of [back, left]) { w.receiveShadow = true; room.add(w); }
  // Windows on both walls; what they show follows the time of day.
  mats.glass = new THREE.MeshStandardMaterial({ color: '#0f1a3a', emissive: '#1c2f66', emissiveIntensity: 0.7, roughness: 0.15, metalness: 0.3 });
  const trim = new THREE.MeshStandardMaterial({ color: '#564a40', roughness: 0.65 });
  function windowAt(x, z, angle = 0) {
    const windowGroup = new THREE.Group();
    windowGroup.rotation.y = angle;
    windowGroup.position.set(x, 2.0, z);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(2.82, 1.48, 0.12), trim);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(2.65, 1.31), mats.glass);
    glass.position.z = 0.065;
    const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.055, 1.32, 0.035), trim);
    mullion.position.z = 0.08;
    windowGroup.add(frame, glass, mullion);
    room.add(windowGroup);
  }
  for (const f of [-0.33, 0.03, 0.17, 0.40]) windowAt(f * W, -D / 2 + 0.19);
  for (const f of [-0.22, 0.08, 0.33]) windowAt(-W / 2 + 0.19, f * D, Math.PI / 2);
  lights.sun.shadow.camera.left = -W / 2 - 2; lights.sun.shadow.camera.right = W / 2 + 2;
  lights.sun.shadow.camera.top = D / 2 + 2; lights.sun.shadow.camera.bottom = -D / 2 - 2;
  lights.sun.shadow.camera.updateProjectionMatrix();
  [[-9.6, -6.4], [2.6, -1.2], [10.8, -2.9], [-3.3, 5.55]].forEach(([x, z], n) => lights.lamps[n]?.position.set(x * SX, 2.4, z * SZ));

  const jobs = [];
  // Every group of furniture is a piece you can move in Arrange (ids are what the layout file keeps).
  // The desk pod: a desk, monitor, keyboard and chair for each seat.
  for (const [n, [bx, bz]] of [...BASE_DESKS.slice(0, DESKS.length), BASE_KAI].entries()) jobs.push((async () => {
    const big = n === DESKS.length;
    // Desk, screen, keyboard and chair keep their own spacing in every room size.
    const [x, z] = S([bx, bz]);
    const into = piece(big ? 'kai-desk' : `desk-${n + 1}`, x, z, { raw: true, work: true });
    const desk = await put('obj', big ? 'deskCorner' : 'desk', x, z, { size: big ? 2.2 : 1.7, raw: true, into });
    const h = topOf(desk);
    // The worker sits on the far side, facing the room (and the camera); the screen faces them.
    const scr = await put('obj', big ? 'laptop' : 'computerScreen', x, z + 0.2, { size: big ? 0.55 : 0.7, y: h, solid: false, raw: true, into });
    await put('obj', 'computerKeyboard', x, z - 0.15, { size: 0.5, y: h, solid: false, raw: true, into });
    await put('obj', 'chairDesk', x, z - 0.85, { size: 0.7, solid: 'soft', rot: Math.PI, raw: true, into });
    addScreen(scr, big ? 'kai' : `desk:${x},${z}`);
  })());
  // One piece made of a single model.
  const one = (id, kind, name, x, z, opts = {}, work = false) => put(kind, name, x, z, { ...opts, into: piece(id, x, z, { work }) });
  // Library: bookcases and reading chairs (read).
  jobs.push(one('bookcase-1', 'obj', 'bookcaseOpen', -11.4, -6.6, { size: 1.8, rot: Math.PI / 2 }));
  jobs.push(one('bookcase-2', 'obj', 'bookcaseOpen', -11.4, -3.6, { size: 1.8, rot: Math.PI / 2 }));
  jobs.push(one('shelf', 'gltf', 'shelf_B_large_decorated', -8.6, -8.3, { size: 2 }));
  jobs.push(one('armchair', 'gltf', 'armchair_pillows', -9.6, -5.2, { size: 1.1, rot: Math.PI / 2, solid: 'soft' }, true));
  jobs.push(one('lamp', 'gltf', 'lamp_standing', -10.6, -7.6, { size: 0.6 }));
  // Cabinets support each display at its actual top surface and move with it.
  const display = async (id, activity, x, z, width, work = false) => {
    const into = piece(id, x, z, { work });
    const cabinet = await put('obj', 'cabinetTelevision', x, z, { size: width + 0.35, into });
    const tv = await put('obj', 'televisionModern', x, z, { size: width, y: topOf(cabinet), solid: false, rot: Math.PI, into });
    addScreen(tv, activity);
  };
  jobs.push(display('whiteboard', 'think', -3.2, -8.05, 2.15, true));
  // Search kiosk and web terminal at the back (search, web).
  { const into = piece('search-kiosk', 1.2, -7.6, { work: true }); jobs.push(put('obj', 'sideTable', 1.2, -7.6, { size: 0.9, into }).then(async (t) => { const s = await put('obj', 'computerScreen', 1.2, -7.6, { size: 0.8, y: topOf(t), solid: false, rot: Math.PI, into }); addScreen(s, 'search'); })); }
  { const into = piece('web-desk', 4.8, -7.6, { work: true }); jobs.push(put('obj', 'sideTable', 4.8, -7.6, { size: 0.9, into }).then(async (t) => { const s = await put('obj', 'laptop', 4.8, -7.6, { size: 0.6, y: topOf(t), solid: false, rot: Math.PI, into }); addScreen(s, 'web'); })); }
  // Test lab: a long bench with laptops and dashboards (test).
  { const into = piece('test-bench', 7.4, -5.6, { work: true }); jobs.push(put('gltf', 'table_medium_long', 7.4, -5.6, { size: 2.6, into }).then(async (t) => {
    for (const dx of [-0.8, 0.8]) {
      const laptop = await put('obj', 'laptop', 7.4 + dx, -5.6, { size: 0.55, y: topOf(t), solid: false, rot: Math.PI, into });
      addScreen(laptop, 'test');
    }
  })); }
  jobs.push(display('test-screen', 'test', 7.4, -8.0, 1.8));
  // A darker floor insert identifies the equipment zone without closing the aisle.
  const equipmentFloor = new THREE.Mesh(new THREE.PlaneGeometry(5.2 * SX, 2.6 * SZ),
    new THREE.MeshStandardMaterial({ color: '#323740', roughness: 0.92 }));
  equipmentFloor.rotation.x = -Math.PI / 2;
  equipmentFloor.position.set(10.35 * SX, 0.006, -3.2 * SZ);
  equipmentFloor.receiveShadow = true;
  room.add(equipmentFloor);
  // Glazed partitions separate the rear stations while leaving the main aisle open.
  const mullion = new THREE.MeshStandardMaterial({ color: '#42484e', metalness: 0.38, roughness: 0.47 });
  const glazing = new THREE.MeshStandardMaterial({
    color: '#7596a5', transparent: true, opacity: 0.2, roughness: 0.18,
    side: THREE.DoubleSide, depthWrite: false,
  });
  for (const bx of [-7.0, 6.15]) {
    const divider = new THREE.Group();
    const length = 2.45 * SZ;
    divider.position.set(bx * SX, 0, -7.4 * SZ);
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(length, 1.88), glazing);
    panel.position.y = 1.04;
    panel.rotation.y = Math.PI / 2;
    panel.userData.solid = true;
    divider.add(panel);
    for (const z of [-length / 2, 0, length / 2]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.075, 2.04, 0.075), mullion);
      post.position.set(0, 1.02, z);
      post.castShadow = true;
      divider.add(post);
    }
    for (const y of [0.1, 2]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.07, length), mullion);
      rail.position.y = y;
      divider.add(rail);
    }
    room.add(divider);
  }
  // A row of racks opens onto the aisle between the test bench and desks.
  for (const [n, x] of [8.85, 10, 11.15, 12.3].entries()) {
    addRack(piece(`rack-${n + 1}`, x, -3.4, { work: n === 1 }));
  }
  // Put the sofa against the rug edge and turn the two chairs toward the table.
  jobs.push(one('rug', 'gltf', 'rug_rectangle_stripes_A', -3.3, 5.55, { size: 4.8, solid: false }, true).then((r) => { r.traverse((m) => { if (m.isMesh) { m.material = m.material.clone(); mats.rug = m.material; } }); }));
  jobs.push(one('couch', 'gltf', 'couch_pillows', -3.3, 7.25, { size: 2.6, rot: Math.PI }));
  jobs.push(one('lounge-chair', 'obj', 'loungeChair', -5.35, 5.65, { size: 1, rot: -Math.PI / 2 }));
  jobs.push(one('lounge-chair-right', 'obj', 'loungeChair', -1.25, 5.65, { size: 1, rot: Math.PI / 2 }));
  jobs.push(one('coffee-low-table', 'obj', 'tableCoffee', -3.3, 5.48, { size: 1.25 }));
  // Kitchenette: coffee machine and fridge (a break between parts).
  jobs.push(one('fridge', 'obj', 'kitchenFridgeSmall', 11.5, 7.5, { size: 0.9, rot: -Math.PI / 2 }));
  {
    const into = piece('coffee-table', 11.5, 6.25, { work: true });
    jobs.push(put('obj', 'sideTable', 11.5, 6.25, { size: 0.95, into }).then((table) =>
      put('obj', 'kitchenCoffeeMachine', 11.5, 6.25, { size: 0.45, y: topOf(table), solid: false, rot: -Math.PI / 2, into })));
  }
  // Plants and life.
  for (const [n, [x, z, s]] of [[-11.6, -8.4, 1], [-11.6, 3.6, 1.1], [-6.6, -8.4, 0.9], [0.2, -8.4, 0.8], [10.8, -8.4, 1], [12, 4.4, 0.9], [-11.6, 8.2, 1], [10.25, 7.8, 0.9]].entries()) jobs.push(one(`plant-${n + 1}`, 'obj', 'pottedPlant', x, z, { size: s * 0.8 }));
  for (const [n, [x, z]] of [[-0.6, 0.6], [4.1, 0.6]].entries()) jobs.push(one(`small-plant-${n + 1}`, 'obj', 'plantSmall2', x, z, { size: 0.45 }));
  jobs.push(one('cactus', 'gltf', 'cactus_medium_A', 10.8, -5.2, { size: 0.5 }));
  jobs.push(one('picture', 'gltf', 'pictureframe_large_A', -12.8, -1.45, { size: 1.4, y: 1.1, rot: Math.PI / 2, solid: false }));
  jobs.push(one('bin', 'obj', 'trashcan', 0.6, 3.4, { size: 0.4 }));
  await Promise.all(jobs);
  regrid();
  applyLook();
}

/** The OBJ monitor, TV, and laptop screen faces share the named material. */
function addScreen(machine, station) {
  const display = new THREE.MeshBasicMaterial({ color: '#203050' });
  machine.traverse((mesh) => {
    if (!mesh.isMesh) return;
    const screenMaterial = (material) => material.name === 'metal' ? display : material;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(screenMaterial) : screenMaterial(mesh.material);
  });
  screens.push({ material: display, station, on: 0 });
}
function addRack(into) {
  const metal = new THREE.MeshStandardMaterial({ color: '#3c4755', metalness: 0.25, roughness: 0.56 });
  const bay = new THREE.MeshStandardMaterial({ color: '#1a2633', roughness: 0.74 });
  const rail = new THREE.MeshStandardMaterial({ color: '#708496', metalness: 0.45, roughness: 0.46 });
  const box = (w, h, d, x, y, z, mat, parent = into) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  box(0.74, 2.1, 0.85, 0, 1.05, 0, metal).userData.solid = true;
  for (const x of [-0.32, 0.32]) box(0.045, 2, 0.09, x, 1.05, 0.445, rail);
  const leds = new THREE.Group();
  for (let i = 0; i < 6; i++) {
    const y = 0.29 + i * 0.30;
    box(0.58, 0.22, 0.08, 0, y, 0.445, bay);
    for (const x of [-0.07, 0.025, 0.12]) box(0.06, 0.032, 0.015, x, y, 0.492, rail);
    const led = box(0.04, 0.04, 0.018, -0.21, y, 0.499,
      new THREE.MeshBasicMaterial({ color: i % 3 ? '#5fe3a1' : '#7ba4ff' }), leds);
    led.userData.seed = i * 1.7;
  }
  into.add(leds);
  screens.push({ mesh: leds, station: 'run', on: 0, leds: true });
}

// ---------- people ----------

function partMesh(base, node) {
  const src = bases[base];
  let found = null;
  src.traverse((o) => { if (!found && o.name === node) found = o; });
  return found;
}

/** Build one character on a clone of the shared rig, with parts taken from the base files. */
function dress(look, who) {
  const root = SkeletonUtils.clone(rig.scene);
  const bones = {};
  let skeletonHost = null;
  root.traverse((o) => { if (o.isBone) bones[o.name] = o; if (o.isSkinnedMesh && !skeletonHost) skeletonHost = o; });
  // Take off everything the rig wears; the look adds its own parts.
  const drop = [];
  root.traverse((o) => { if (o.isMesh) drop.push(o); });
  const parent = skeletonHost?.parent || root;
  for (const o of drop) o.parent.remove(o);
  const outfit = new THREE.Color(look.outfit);
  const wear = (base, node, tint) => {
    const src = partMesh(base, node);
    if (!src) return;
    const m = src.clone();
    m.material = [].concat(src.material).map((mat) => { const c = mat.clone(); if (tint) c.color.copy(new THREE.Color('#ffffff').lerp(outfit, 0.55)); return c; });
    if (m.material.length === 1) m.material = m.material[0];
    if (src.isSkinnedMesh) {
      const sk = new THREE.Skeleton(src.skeleton.bones.map((b) => bones[b.name]), src.skeleton.boneInverses);
      parent.add(m);
      m.bind(sk, src.bindMatrix);
    } else {
      // A held prop or a hat that rides on a bone.
      const bone = bones[src.parent?.name];
      (bone || parent).add(m);
    }
  };
  const body = PARTS.body[look.body] ? look.body : 'rogue';
  const P = PARTS.body[body];
  for (const part of ['Body', 'ArmLeft', 'ArmRight', 'LegLeft', 'LegRight']) wear(body, `${P}_${part}`, true);
  wear(PARTS.head[look.head] ? look.head : 'rogue', PARTS.head[look.head] || PARTS.head.rogue, false);
  // Size from the body and head alone, so a tall hat does not shrink whoever wears it.
  const box = new THREE.Box3().setFromObject(root);
  root.scale.setScalar((1.6 * (PARTS.size[look.size] || 1)) / Math.max(0.01, box.max.y - box.min.y));
  for (const k of ['hat', 'cape', 'prop']) { const p = PARTS[k][look[k]]; if (p) wear(p[0], p[1], k === 'cape'); }
  root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.userData.who = who; } });
  return root;
}

/** The office's animation names (KayKit's clips) as chibi states. */
const CHIBI_STATE = {
  Idle: 'idle', Wave: 'wave', Walking_A: 'walk', Sit_Chair_Idle: 'sit', Sit_Chair_StandUp: 'idle', Interact: 'interact', Use_Item: 'interact',
  Spellcasting: 'think', Cheer: 'cheer', Hit_B: 'sad', Sit_Floor_Idle: 'sitFloor',
};

function makePerson(id, char) {
  const look = lookOf(char);
  let root, mixer, actions = {}, ch = null;
  if (kit) {
    ch = makeChibi(look, kit, char);
    root = ch.root;
    root.traverse((o) => { if (o.isMesh) o.userData.who = id; });
    mixer = { update: (dt) => ch.update(dt) };
  } else {
    root = dress(kayLookOf(char), id);
    mixer = new THREE.AnimationMixer(root);
    actions = Object.fromEntries(rig.clips.map((c) => [c.name, mixer.clipAction(c)]));
  }
  scene.add(root);
  const tag = document.createElement('button');
  tag.type = 'button';
  tag.className = 'o3-tag';
  tag.dataset.who = id;
  tags.append(tag);
  const p = { id, char, look: JSON.stringify(look), root, mixer, actions, ch, tag, path: [], anim: '', goal: null, seed: Math.random() * 100 };
  play(p, 'Idle');
  return p;
}

/** Put a new look on someone where they stand, doing what they were doing. */
function redress(old, char) {
  scene.remove(old.root);
  old.ch?.dispose();
  old.tag.remove();
  const p = makePerson(old.id, char);
  p.root.position.copy(old.root.position);
  p.root.rotation.y = old.root.rotation.y;
  p.seat = old.seat;
  if (p.seat?.seated) p.root.position.y = seatLift(p, p.seat.height);
  Object.assign(p, { placed: old.placed, path: old.path, goal: old.goal, goalKey: old.goalKey, lastStatus: old.lastStatus, seed: old.seed, typing: old.typing, sleeping: old.sleeping, inCall: old.inCall });
  play(p, old.anim || 'Idle');
  people.set(old.id, p);
  return p;
}

function play(p, name, once = false) {
  if (p.ch) {
    // Seated workers type when their part is running; standing up takes a moment.
    const st = name === 'Sit_Chair_Idle' && p.sleeping ? 'sleep' : name === 'Sit_Chair_Idle' && p.typing ? 'type' : CHIBI_STATE[name] || 'idle';
    const reaction = p.typing && ['sit', 'type', 'interact', 'think'].includes(st) ? 'type' : st;
    if (p.anim === name && p.ch.state === st && p.ch.mood === reactionMood(p.char, st, reaction)) return;
    p.ch.setState(st, reaction);
    p.anim = name;
    p.busy = name === 'Sit_Chair_StandUp' ? 0.35 : 0;
    return;
  }
  if (p.anim === name) return;
  const next = p.actions[name] || p.actions.Idle;
  const prev = p.actions[p.anim];
  next.reset();
  next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
  next.clampWhenFinished = once;
  next.fadeIn(0.25).play();
  if (prev && prev !== next) prev.fadeOut(0.25);
  p.anim = name;
}

/** Send a person to a spot; on arrival they face `face` and play `anim`. */
function go(p, at, face, anim) {
  const key = `${at[0].toFixed(2)},${at[1].toFixed(2)},${anim}`;
  if (p.goalKey === key) return;
  p.goalKey = key;
  p.goal = { at, face, anim };
  const from = [p.root.position.x, p.root.position.z];
  // Already standing there (a piece nearby moved, say): just settle, no walk.
  if (p.placed && !p.path.length && Math.hypot(at[0] - from[0], at[1] - from[1]) < 0.05) { p.root.rotation.y = face; play(p, anim); return; }
  if (reduce.matches || !p.placed) {
    p.root.position.set(at[0], 0, at[1]);
    p.root.rotation.y = face;
    p.path = [];
    p.placed = true;
    play(p, anim);
    return;
  }
  p.path = route(from, at, standing(p));
  p.wait = 0;
  p.waits = 0;
  if (p.anim.startsWith('Sit_Chair') && anim !== p.anim) play(p, 'Sit_Chair_StandUp', true);
  else play(p, 'Walking_A');
}

/** Grid cells where others stand or sit, for walkers to go around. */
function standing(me) {
  const out = new Set();
  for (const o of people.values()) {
    if (o === me || o.path.length) continue;
    const [i, j] = cellOf(o.root.position.x, o.root.position.z);
    out.add(j * GW + i);
  }
  return out;
}
const R = 0.5; // how close two people may come
/** Someone within reach of where I am about to step, that I should give way to. */
function inTheWay(p, nx, nz) {
  for (const o of people.values()) {
    if (o === p) continue;
    const d = Math.hypot(o.root.position.x - nx, o.root.position.z - nz);
    if (d >= R) continue;
    // Moving away from them is always fine; two walkers: the one further along goes first.
    const now = Math.hypot(o.root.position.x - p.root.position.x, o.root.position.z - p.root.position.z);
    if (d > now) continue;
    if (!o.path.length || o.id < p.id) return o;
  }
  return null;
}

function step(p, dt) {
  if (!p.path.length) return false;
  if (p.anim === 'Sit_Chair_StandUp' && (p.ch ? (p.busy -= dt) > 0 : p.actions.Sit_Chair_StandUp.isRunning())) return true;
  const [tx, tz] = p.path[0];
  const dx = tx - p.root.position.x, dz = tz - p.root.position.z;
  const dist = Math.hypot(dx, dz);
  const v = 1.9 * dt;
  const last = p.path.length === 1;
  const nx = p.root.position.x + (dist > v ? (dx / dist) * v : dx), nz = p.root.position.z + (dist > v ? (dz / dist) * v : dz);
  // Someone in the way: wait a moment, then find a way round them (and after a few tries, squeeze by).
  if (!(last && dist < R) && p.waits < 3 && inTheWay(p, nx, nz)) {
    p.wait = (p.wait || 0) + dt;
    if (p.anim !== 'Idle') play(p, 'Idle');
    if (p.wait > 0.6) {
      p.wait = 0;
      p.waits = (p.waits || 0) + 1;
      p.path = route([p.root.position.x, p.root.position.z], p.goal.at, standing(p));
    }
    return true;
  }
  p.wait = 0;
  if (p.anim !== 'Walking_A') play(p, 'Walking_A');
  const want = Math.atan2(dx, dz);
  let turn = want - p.root.rotation.y;
  turn = Math.atan2(Math.sin(turn), Math.cos(turn));
  p.root.rotation.y += turn * Math.min(1, dt * 10);
  p.root.position.x = nx;
  p.root.position.z = nz;
  if (dist <= v) {
    p.path.shift();
    if (!p.path.length) { p.root.rotation.y = p.goal.face; play(p, p.goal.anim); }
  }
  return true;
}

/** People standing still drift apart until none overlap (not those seated at their desks). */
function separate(dt) {
  const still = [...people.values()].filter((p) => !p.path.length && !p.anim.startsWith('Sit_Chair'));
  let moved = false;
  for (let a = 0; a < still.length; a++) for (let b = a + 1; b < still.length; b++) {
    const A = still[a].root.position, B = still[b].root.position;
    let dx = B.x - A.x, dz = B.z - A.z;
    const d = Math.hypot(dx, dz);
    if (d >= R * 0.9) continue;
    if (d < 1e-3) { dx = 1; dz = 0; }
    const push = Math.min(0.05, (R * 0.9 - d) * dt * 4) / Math.max(d, 1e-3);
    for (const [P, s] of [[A, -1], [B, 1]]) {
      const x = P.x + s * dx * push, z = P.z + s * dz * push;
      if (isFree(x, z)) { P.x = x; P.z = z; moved = true; }
    }
  }
  return moved;
}

// ---------- what everyone is doing ----------

/** The chair at desk i (it moves and turns with the desk). */
const deskSpot = (i) => ({ at: onPiece(deskId(i), [DESKS[i][0], DESKS[i][1] - 0.85]), face: turnOf(deskId(i)), anim: 'Sit_Chair_Idle' });

function asking(id) { return Boolean(document.querySelector(`.o-unit[data-who="${CSS.escape(id)}"][data-asking]`)); }

function sync() {
  const t = T();
  if (!t) return;
  const plan = t.plan();
  const parts = plan ? [...plan.parts.values()] : [];
  const onPlan = new Set(parts.map((p) => p.harness));
  const idle = (sync.idle || []).filter((a) => !onPlan.has(a.id)).map((a) => ({ id: 'agent:' + a.id, a }));
  const seats = [...parts.map((p) => ({ id: p.id, p })), ...idle].slice(0, DESKS.length);
  const keep = new Set(['kai', 'you', ...seats.map((s) => s.id)]);
  for (const [id, p] of people) if (!keep.has(id)) { scene.remove(p.root); p.ch?.dispose(); p.tag.remove(); people.delete(id); }

  let kai = people.get('kai');
  if (kai && kai.look !== JSON.stringify(lookOf('kai'))) kai = redress(kai, 'kai');
  if (!kai) { kai = makePerson('kai', 'kai'); people.set('kai', kai); }
  const busy = parts.some((p) => p.status === 'running');
  const done = plan?.done && parts.some((p) => p.status === 'passed');
  // Kai cheers once when a plan comes back with verified work, then sits down again.
  const cheer = done && !kai.cheered;
  kai.cheered = Boolean(done);
  kai.typing = busy;
  go(kai, onPiece('kai-desk', [KAI_DESK[0], KAI_DESK[1] - 0.95]), turnOf('kai-desk'), cheer ? 'Cheer' : 'Sit_Chair_Idle');
  if (kai.anim === 'Sit_Chair_Idle' && !kai.path.length) play(kai, 'Sit_Chair_Idle');
  if (cheer) setTimeout(() => { if (kai.anim === 'Cheer') { play(kai, 'Sit_Chair_Idle'); kai.goalKey = ''; } }, 3200);
  tagOf(kai, 'Kai', !plan ? 'manager' : plan.done ? 'reported back' : 'coordinating', busy ? 'running' : 'idle');

  // You: your own character. Click the floor (or use WASD) to walk, click someone to go and chat.
  {
    let you = people.get('you');
    if (you && you.look !== JSON.stringify(lookOf('you'))) you = redress(you, 'you');
    if (!you) { you = makePerson('you', 'you'); people.set('you', you); go(you, freeSpot(S([1.6, 3.4])), Math.PI, 'Idle'); }
    youTag(you);
  }

  const used = new Map();
  const at = new Set();
  seats.forEach((s, i) => {
    const h = s.p ? s.p.harness : s.a.id;
    const char = charOf(h);
    let p = people.get(s.id);
    if (p && (p.char !== char || p.look !== JSON.stringify(lookOf(char)))) { p = redress(p, char); }
    if (!p) { p = makePerson(s.id, char); people.set(s.id, p); }
    const status = s.p ? s.p.status : 'idle';
    const doing = status === 'running' ? s.p.activity : '';
    let spot;
    const sleeping = status === 'idle' && !p.inCall;
    if (!asking(s.id) && doing && doing !== 'edit' && STATION[doing]) {
      const k = used.get(doing) || 0;
      used.set(doing, k + 1);
      spot = slot(stationNow(doing), k);
      at.add(doing);
    } else if (asking(s.id)) {
      spot = slot(stationNow('ask'), used.get('ask') || 0);
      used.set('ask', (used.get('ask') || 0) + 1);
    } else if (status === 'pending') {
      const k = used.get('ask') || 0;
      used.set('ask', k + 1);
      // Waiting parts sit on the lounge rug, in a row in front of the sofa.
      spot = { at: freeSpot(onPiece('rug', S([-4.2 + (k % 5) * 0.9, 7.0 - Math.floor(k / 5) * 0.9]))), face: turnOf('rug'), anim: 'Sit_Floor_Idle' };
    } else if (status === 'passed' && p.lastStatus === 'running') {
      spot = { ...deskSpot(i), anim: 'Cheer' };
    } else if (status === 'failed' || status === 'error') {
      spot = { ...deskSpot(i), anim: 'Hit_B' };
    } else spot = deskSpot(i);
    if (status === 'running' && (!doing || doing === 'edit')) at.add(`desk:${DESKS[i][0]},${DESKS[i][1]}`);
    p.typing = status === 'running';
    p.sleeping = sleeping;
    go(p, spot.at, spot.face, spot.anim);
    if (p.anim === 'Sit_Chair_Idle' && !p.path.length) play(p, 'Sit_Chair_Idle');
    if (spot.anim === 'Cheer') setTimeout(() => { if (p.anim === 'Cheer') play(p, 'Sit_Chair_Idle'); }, 3200);
    p.lastStatus = status;
    const name = s.p ? t.agentName(h, s.p.node) : s.a.name;
    tagOf(p, name, s.p ? (t.STATUS[status] || status) : sleeping ? 'Sleeping' : 'On a call', sleeping ? 'sleeping' : status, s.p?.title);
  });
  if (busy) at.add('kai');
  for (const sc of screens) sc.on = at.has(sc.station) ? 1 : 0;
  needs = true;
}

function tagOf(p, name, what, status, title) {
  p.title = title || '';
  const html = `<i class="dot ${esc(status)}"></i><b>${esc(name)}</b><small>${esc(what)}</small>`;
  if (p.tag.dataset.html !== html) { p.tag.innerHTML = html; p.tag.dataset.html = html; }
  p.tag.dataset.status = status;
  p.tag.toggleAttribute('data-asking', p.id !== 'kai' && asking(p.id));
  p.tag.setAttribute('aria-label', `${name}${title ? ': ' + title : ''}, ${what}. Open the panel.`);
}

// ---------- you, chats and glances ----------


/** A speech bubble over someone for a few seconds, with their mouth moving. */
function say(p, text, secs = 2.2) {
  if (!p.bubble) { p.bubble = document.createElement('div'); p.bubble.className = 'o3-say'; p.bubble.setAttribute('role', 'status'); tags.append(p.bubble); }
  p.bubble.textContent = text;
  p.bubble.hidden = false;
  p.ch?.talk(true);
  clearTimeout(p.sayTimer);
  p.sayTimer = setTimeout(() => { p.ch?.talk(false); if (p.bubble) p.bubble.hidden = true; }, secs * 1000);
}

function besideOf(o, from) {
  const ox = o.root.position.x, oz = o.root.position.z;
  let cands;
  if (o.anim.startsWith('Sit')) {
    const f = o.root.rotation.y, sx = Math.cos(f), sz = -Math.sin(f);
    cands = [[ox + sx * 0.95, oz + sz * 0.95], [ox - sx * 0.95, oz - sz * 0.95], [ox - Math.sin(f) * 0.95, oz - Math.cos(f) * 0.95]];
  } else {
    const dx = from.root.position.x - ox, dz = from.root.position.z - oz, d = Math.hypot(dx, dz) || 1;
    cands = [[ox + (dx / d) * 0.9, oz + (dz / d) * 0.9]];
  }
  const near = (a) => Math.hypot(a[0] - from.root.position.x, a[1] - from.root.position.z);
  const at = cands.map((c) => freeSpot(c, true)).sort((a, b) => near(a) - near(b))[0];
  return { at, face: Math.atan2(ox - at[0], oz - at[1]) };
}
function visit(you, o) {
  leaveSeat(you);
  const { at, face } = besideOf(o, you);
  you.visit = o.id;
  you.goalKey = '';
  go(you, at, face, 'Idle');
  if (!you.path.length) arrive(you);
}
// Seat centers and front edges measured on the fitted furniture models.
const LOUNGE_SEATS = {
  couch: { face: Math.PI, height: 0.43, front: 0.79 },
  'lounge-chair': { face: Math.PI / 2, height: 0.47, front: 0.52 },
  'lounge-chair-right': { face: -Math.PI / 2, height: 0.47, front: 0.52 },
};

function seatLift(person, height) {
  // The chair-pose hip sits about 0.39 m above the model origin.
  return height - 0.39 * person.root.scale.y;
}

function leaveSeat(you) {
  if (!you?.seat) return;
  const { seated, approach } = you.seat;
  you.seat = null;
  you.path = [];
  you.goalKey = '';
  if (seated) you.root.position.set(approach[0], 0, approach[1]);
  play(you, 'Idle');
}

function takeSeat(id) {
  const you = people.get('you');
  const piece = pieces.get(id);
  if (!you || !piece?.visible || !Object.hasOwn(LOUNGE_SEATS, id)) return false;
  if (you.seat?.id === id) {
    leaveSeat(you);
    return true;
  }
  leaveSeat(you);
  const { face: baseFace, height, front } = LOUNGE_SEATS[id];
  const face = baseFace + piece.rotation.y;
  const { x, z } = piece.position;
  const approach = freeSpot([x + Math.sin(face) * front, z + Math.cos(face) * front], true);
  you.visit = null;
  you.goalKey = '';
  you.seat = { id, face, height, approach, seated: false };
  go(you, approach, face, 'Idle');
  return true;
}

function youTag(you) {
  const status = you.seat?.seated ? 'seated' : you.path.length || keys.size ? 'walking' : 'your player · click the floor to move';
  tagOf(you, 'You', status, 'you');
}

function arrive(you) {
  const id = you.visit;
  you.visit = null;
  if (people.has(id)) window.kaizenOffice?.open(id);
}

function social() {
  const you = people.get('you');
  if (!you) return;
  if (you.visit && !you.path.length) arrive(you);
  if (you.seat && !you.seat.seated && !you.path.length) {
    const { id, face, height } = you.seat;
    const { x, z } = pieces.get(id).position;
    you.root.position.set(x, seatLift(you, height), z);
    you.root.rotation.y = face;
    you.seat.seated = true;
    play(you, 'Sit_Chair_Idle');
  }
  youTag(you);
}
// ---------- walking yourself with the keyboard ----------

const keys = new Set();
const KEYMAP = { w: 'f', arrowup: 'f', s: 'b', arrowdown: 'b', a: 'l', arrowleft: 'l', d: 'r', arrowright: 'r' };
function keyOk(e) {
  if (arranging || !stage?.isConnected || !stage.clientWidth || e.metaKey || e.ctrlKey || e.altKey) return false;
  const t = e.target;
  // Only when nothing else wants the keys: the page itself or the office has focus.
  return t === document.body || t === document.documentElement || stage.contains(t);
}
window.addEventListener('keydown', (e) => {
  const k = KEYMAP[e.key.toLowerCase()];
  if (!k || !keyOk(e) || !people.get('you')) return;
  keys.add(k);
  e.preventDefault();
});
window.addEventListener('keyup', (e) => { const k = KEYMAP[e.key.toLowerCase()]; if (k) keys.delete(k); });
window.addEventListener('blur', () => keys.clear());
const camF = new THREE.Vector3();
function walkKeys(dt) {
  const you = people.get('you');
  if (!you) return false;
  if (!keys.size) { if (you.keyWalking) { you.keyWalking = false; play(you, 'Idle'); } return false; }
  camera.getWorldDirection(camF); camF.y = 0; camF.normalize();
  const fx = camF.x, fz = camF.z, rx = -fz, rz = fx;
  let mx = 0, mz = 0;
  if (keys.has('f')) { mx += fx; mz += fz; }
  if (keys.has('b')) { mx -= fx; mz -= fz; }
  if (keys.has('r')) { mx += rx; mz += rz; }
  if (keys.has('l')) { mx -= rx; mz -= rz; }
  const len = Math.hypot(mx, mz);
  if (len < 1e-3) return false;
  mx /= len; mz /= len;
  leaveSeat(you);
  you.path = []; you.visit = null; you.goalKey = ''; you.keyWalking = true;
  const v = 2.1 * dt, P = you.root.position;
  const ok = (x, z) => Math.abs(x) < W / 2 - 0.3 && Math.abs(z) < D / 2 - 0.3 && isFree(x, z);
  if (ok(P.x + mx * v, P.z + mz * v)) { P.x += mx * v; P.z += mz * v; }
  else if (ok(P.x + mx * v, P.z)) P.x += mx * v;
  else if (ok(P.x, P.z + mz * v)) P.z += mz * v;
  let turn = Math.atan2(mx, mz) - you.root.rotation.y;
  turn = Math.atan2(Math.sin(turn), Math.cos(turn));
  you.root.rotation.y += turn * Math.min(1, dt * 12);
  if (you.anim !== 'Walking_A') play(you, 'Walking_A');
  return true;
}

// ---------- voice calls: the caller's mouth moves while they speak ----------

document.addEventListener('kz:call', (e) => {
  const { who, state } = e.detail || {};
  const p = people.get(who) || people.get('agent:' + who) || [...people.values()].find((x) => x.char === who && x.id !== 'you');
  if (!p) return;
  const on = state === 'speaking';
  p.inCall = state !== 'ended';
  sync();
  p.ch?.talk(on);
});

/** Where you clicked on the floor: a ring that fades. */
let marker;
function markFloor(x, z) {
  if (!marker) {
    marker = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.3, 32), new THREE.MeshBasicMaterial({ color: '#9fb8ff', transparent: true, depthWrite: false }));
    marker.rotation.x = -Math.PI / 2;
    scene.add(marker);
  }
  marker.position.set(x, 0.02, z);
  marker.userData.t = 1;
  marker.visible = true;
}

// ---------- Arrange: move, turn and hide furniture ----------

let arranging = false, picked = null, dragging = null, outline = null, bar = null, saveTimer = 0;
async function loadLayout() { try { layoutSaved = (await T().api('/api/office/layout')).layout || {}; } catch { /* older server: the default room */ } }
const snap = (v) => Math.round(v / CELL) * CELL;
const quarter = (g) => Math.round(g.rotation.y / (Math.PI / 2)) & 3;
/** The pieces that differ from the default room, as the server keeps them. */
function layoutNow() {
  const out = {};
  for (const [id, g] of pieces) {
    const [hx, hz] = g.userData.home, turn = quarter(g);
    if (Math.abs(g.position.x - hx) > 0.01 || Math.abs(g.position.z - hz) > 0.01 || turn || !g.visible) {
      out[id] = { x: Math.round(g.position.x * 100) / 100, z: Math.round(g.position.z * 100) / 100, turn, ...(g.visible ? {} : { hidden: true }) };
    }
  }
  return out;
}
function arrangeNote(text) { const n = bar?.querySelector('.o3-arr-note'); if (n) n.textContent = text; }
function saveLayoutSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      const j = await T().api('/api/office/layout', { method: 'POST', body: JSON.stringify({ size: office.size, pieces: layoutNow() }) });
      layoutSaved = j.layout || layoutSaved;
      arrangeNote('Saved.');
    } catch (err) { arrangeNote(`Not saved: ${err.message}`); }
  }, 300);
}
/** After a move: walls of furniture on the walking grid, people to their (moved) seats, then save. */
function rearranged() {
  regrid();
  for (const p of people.values()) p.goalKey = '';
  sync();
  saveLayoutSoon();
  showPicked();
  refreshBar();
  needs = true;
}
function showPicked() {
  if (outline) { scene.remove(outline); outline.geometry.dispose(); outline = null; }
  if (!picked) return;
  outline = new THREE.BoxHelper(picked, '#ffd166');
  outline.material.depthTest = false;
  outline.renderOrder = 10;
  scene.add(outline);
}
function refreshBar() {
  if (!bar) return;
  bar.querySelector('[data-arr="toggle"]').setAttribute('aria-pressed', String(arranging));
  bar.querySelector('.o3-arr-tools').hidden = !arranging;
  for (const k of ['turn', 'hide']) bar.querySelector(`[data-arr="${k}"]`).disabled = !picked;
  bar.querySelector('[data-arr="show"]').hidden = ![...pieces.values()].some((g) => !g.visible);
  stage.toggleAttribute('data-arranging', arranging);
}
function pickPiece(e) {
  const r = renderer.domElement.getBoundingClientRect();
  pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  for (const hit of raycaster.intersectObjects([...pieces.values()].filter((g) => g.visible), true)) {
    let o = hit.object;
    while (o && !o.userData.piece) o = o.parent;
    if (o) return o;
  }
  return null;
}
function floorAt(e) {
  const r = renderer.domElement.getBoundingClientRect();
  pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  return raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
}
function moveTo(g, x, z) {
  g.position.x = Math.max(-W / 2 + 0.5, Math.min(W / 2 - 0.5, snap(x)));
  g.position.z = Math.max(-D / 2 + 0.5, Math.min(D / 2 - 0.5, snap(z)));
  outline?.update();
}
function turnPicked() { if (!picked) return; picked.rotation.y = ((quarter(picked) + 1) & 3) * Math.PI / 2; arrangeNote('Turned.'); rearranged(); }
function hidePicked() {
  if (!picked) return;
  if (picked.userData.work) { arrangeNote('People work here: move it instead of hiding it.'); return; }
  picked.visible = false;
  picked = null;
  arrangeNote('Hidden. "Show hidden" brings it back.');
  rearranged();
}
function setArranging(on) {
  if (on) leaveSeat(people.get('you'));
  arranging = on;
  if (!on) { picked = null; dragging = null; controls.enabled = true; showPicked(); }
  arrangeNote(on ? 'Drag furniture to move it. R turns it, Delete hides it, arrows nudge it.' : '');
  refreshBar();
}
async function resetLayout() {
  try {
    const j = await T().api('/api/office/layout', { method: 'POST', body: JSON.stringify({ size: office.size, pieces: null }) });
    layoutSaved = j.layout || {};
  } catch (err) { arrangeNote(`Not reset: ${err.message}`); return; }
  picked = null; showPicked();
  await buildRoom();
  for (const p of people.values()) p.goalKey = '';
  sync();
  arrangeNote('Back to the default room.');
  refreshBar();
}
function arrangeBar() {
  bar = document.createElement('div');
  bar.className = 'o3-arrange';
  bar.innerHTML = `<button type="button" class="o3-arr-toggle" data-arr="toggle" aria-pressed="false">Arrange</button>
    <div class="o3-arr-tools" role="group" aria-label="Arrange furniture" hidden>
      <button type="button" data-arr="turn" disabled>Turn</button>
      <button type="button" data-arr="hide" disabled>Hide</button>
      <button type="button" data-arr="show" hidden>Show hidden</button>
      <button type="button" data-arr="reset">Reset layout</button>
      <button type="button" data-arr="done">Done</button>
      <p class="o3-arr-note" role="status" aria-live="polite"></p>
    </div>`;
  bar.addEventListener('click', (e) => {
    const k = e.target.closest('[data-arr]')?.dataset.arr;
    if (k === 'toggle') setArranging(!arranging);
    else if (k === 'done') setArranging(false);
    else if (k === 'turn') turnPicked();
    else if (k === 'hide') hidePicked();
    else if (k === 'reset') resetLayout();
    else if (k === 'show') { for (const g of pieces.values()) g.visible = true; arrangeNote('Everything is back.'); rearranged(); }
  });
  stage.append(bar);
  const canvas = renderer.domElement;
  canvas.addEventListener('pointerdown', (e) => {
    if (!arranging) return;
    const g = pickPiece(e);
    picked = g;
    showPicked();
    refreshBar();
    if (!g) return;
    const at = floorAt(e);
    dragging = { g, dx: g.position.x - (at?.x ?? g.position.x), dz: g.position.z - (at?.z ?? g.position.z), from: [g.position.x, g.position.z] };
    controls.enabled = false;
    canvas.setPointerCapture?.(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const at = floorAt(e);
    if (at) moveTo(dragging.g, at.x + dragging.dx, at.z + dragging.dz);
  });
  const drop = () => {
    if (!dragging) return;
    const { g, from } = dragging;
    dragging = null;
    controls.enabled = true;
    if (Math.hypot(g.position.x - from[0], g.position.z - from[1]) > 0.01) { arrangeNote('Moved.'); rearranged(); }
  };
  canvas.addEventListener('pointerup', drop);
  canvas.addEventListener('pointercancel', drop);
  window.addEventListener('keydown', (e) => {
    if (!arranging || e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    if (e.key === 'Escape') { if (picked) { picked = null; showPicked(); refreshBar(); } else setArranging(false); e.preventDefault(); return; }
    if (!picked) return;
    if (e.key === 'r' || e.key === 'R') { turnPicked(); e.preventDefault(); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { hidePicked(); e.preventDefault(); }
    else if (e.key.startsWith('Arrow')) {
      const [dx, dz] = { ArrowLeft: [-CELL, 0], ArrowRight: [CELL, 0], ArrowUp: [0, -CELL], ArrowDown: [0, CELL] }[e.key];
      moveTo(picked, picked.position.x + dx, picked.position.z + dz);
      rearranged();
      e.preventDefault();
    }
  });
  refreshBar();
}

// ---------- frame ----------

const SCREEN_ON = { search: '#6fd0ff', web: '#8fe0ff', test: '#5fe3a1', think: '#ffffff', kai: '#9fb8ff' };
let animationFrame;
let lastRender = 0;

function scheduleFrame() {
  if (!started || animationFrame !== undefined || document.hidden || !stage.isConnected || !stage.clientWidth) return;
  animationFrame = requestAnimationFrame(frame);
}

function frame(time) {
  animationFrame = undefined;
  if (!started || document.hidden || !stage.isConnected || !stage.clientWidth) return;
  scheduleFrame();
  if (time - lastRender < 32) return;
  lastRender = time;
  // Up to 0.1 s a frame, so slow machines (and hidden panes) still walk at the right speed.
  const dt = Math.min(0.1, clock.getDelta());
  let moving = false;
  for (const p of people.values()) { moving = step(p, dt) || moving; if (p.ch) p.ch.still = reduce.matches; p.mixer.update(dt); }
  moving = walkKeys(dt) || moving;
  moving = separate(dt) || moving;
  social();
  if (marker?.visible) { marker.userData.t -= dt * 0.8; marker.material.opacity = Math.max(0, marker.userData.t); marker.scale.setScalar(1 + (1 - marker.userData.t) * 0.4); if (marker.userData.t <= 0) marker.visible = false; }
  const now = performance.now() / 1000;
  for (const sc of screens) {
    if (sc.leds) sc.mesh.children.forEach((l) => { l.visible = !sc.on || Math.sin(now * 9 + l.userData.seed) > -0.3; });
    else sc.material.color.set(sc.on ? (SCREEN_ON[sc.station] || '#7fb0ff') : '#203050');
  }
  controls.update();
  renderer.render(scene, camera);
  placeTags();
  if (!moving) needs = false;
}

const v3 = new THREE.Vector3();
function placeTags() {
  const w = stage.clientWidth, h = stage.clientHeight;
  for (const p of people.values()) {
    v3.setFromMatrixPosition(p.root.matrixWorld);
    v3.y += (p.sleeping ? 1.4 : 1.85) * p.root.scale.y;
    v3.project(camera);
    const vis = Math.abs(v3.z) < 1 && Math.abs(v3.x) < 1 && Math.abs(v3.y) < 1;
    p.tag.hidden = !vis;
    if (vis) {
      const x = Math.max(0, Math.min(w - p.tag.offsetWidth, (v3.x + 1) * w / 2 - p.tag.offsetWidth / 2));
      const y = Math.max(0, (1 - v3.y) * h / 2 - p.tag.offsetHeight);
      p.tag.style.transform = `translate(${x}px, ${y}px)`;
    }
    if (p.bubble && !p.bubble.hidden) {
      v3.setFromMatrixPosition(p.root.matrixWorld); v3.y += 2.3; v3.project(camera);
      p.bubble.style.transform = `translate(${((v3.x + 1) / 2) * w}px, ${((1 - v3.y) / 2) * h}px) translate(-50%, -100%)`;
    }
  }
}

// Fit the outer room corners in both axes, including the far walls.
function frameRoom() {
  const target = new THREE.Vector3(0, 0, -0.5);
  const back = new THREE.Vector3(11.5, 14.7, 17.4).normalize();
  const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
  const up = back.clone().cross(right);
  const v = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 0.9;
  const h = v * camera.aspect;
  let distance = 0;
  for (const x of [-W / 2, W / 2]) {
    for (const z of [-D / 2, D / 2]) {
      for (const y of [0, x < 0 || z < 0 ? WALL_HEIGHT : 0]) {
        const corner = new THREE.Vector3(x, y, z).sub(target);
        distance = Math.max(distance, corner.dot(back) + Math.max(
          Math.abs(corner.dot(right)) / h, Math.abs(corner.dot(up)) / v,
        ));
      }
    }
  }
  const atDefault = controls.target.distanceToSquared(controls.target0) < 0.0001 &&
    camera.position.distanceToSquared(controls.position0) < 0.0001;
  controls.maxDistance = Math.max(distance * 1.25, 36 * Math.max(SX, SZ));
  camera.far = Math.max(120, controls.maxDistance + W + D);
  scene.fog.near = Math.max(34, distance + Math.hypot(W, D) / 2);
  scene.fog.far = scene.fog.near + 26;
  controls.target0.copy(target);
  controls.position0.copy(target).addScaledVector(back, distance);
  if (atDefault) controls.reset();
}

function resize() {
  const w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.fov = w / h < 0.8 ? 52 : w / h < 1.2 ? 44 : 36;
  frameRoom();
  camera.updateProjectionMatrix();
  stage.toggleAttribute('data-narrow', w < 620);
}

function pick(e) {
  const r = renderer.domElement.getBoundingClientRect();
  pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObjects([...people.values()].map((p) => p.root), true)[0];
  let o = hit?.object;
  while (o && !o.userData.who) o = o.parent;
  return o?.userData.who;
}

const OFFICE_AREAS = {
  armchair: { label: 'Library', activity: 'read', idle: 'Reference work and reading.' },
  whiteboard: { label: 'Planning', activity: 'think', idle: 'No agent is planning here right now.' },
  'test-bench': { label: 'Test bench', activity: 'test', idle: 'No tests are running here right now.' },
  'kai-desk': { label: 'Kai', idle: 'Kai coordinates work and reports back.' },
  rug: { label: 'Lounge', activity: 'ask', idle: 'Agents gather here while waiting for input.' },
  'rack-2': { label: 'Servers', activity: 'run', idle: 'No agent is running commands here right now.' },
};

function areaForPiece(id) {
  if (id?.startsWith('rack-')) return 'rack-2';
  if (id === 'test-screen') return 'test-bench';
  return id;
}

function focusArea(id) {
  const piece = pieces.get(id);
  if (!piece) return;
  const target = new THREE.Vector3(piece.position.x, 0, piece.position.z);
  // Expanding by inverse aspect keeps a nearby avatar readable on a narrow stage.
  const distance = THREE.MathUtils.clamp(1 / camera.aspect, 1, 1.9);
  controls.reset();
  controls.target.copy(target);
  camera.position.copy(target).addScaledVector(new THREE.Vector3(3.1, 4.8, id === 'rug' ? -5.6 : 5.6), distance);
  controls.update();
  needs = true;
  scheduleFrame();
}

function officeMap() {
  const panel = document.createElement('details');
  panel.className = 'o3-stations';
  panel.innerHTML = `<summary>Office map</summary><div class="o3-station-panel">
    <div class="o3-map-grid" role="group" aria-label="Office areas">${Object.entries(OFFICE_AREAS).map(([id, area]) =>
      `<button type="button" data-area="${id}" aria-pressed="false">${area.label}</button>`).join('')}</div>
    <div class="o3-map-actions">
      <button type="button" data-area-reset>Overview</button>
      <button type="button" data-open-kai hidden>Open Kai’s panel</button>
      <button type="button" data-sit hidden>Sit on sofa</button>
    </div>
    <p class="o3-station-status" role="status">Choose an area to look closer.</p>
  </div>`;
  const status = panel.querySelector('.o3-station-status');
  const buttons = [...panel.querySelectorAll('[data-area]')];
  const kaiButton = panel.querySelector('[data-open-kai]');
  const sitButton = panel.querySelector('[data-sit]');
  let selected;

  function refresh() {
    if (!panel.open || !selected) return;
    const you = people.get('you');
    sitButton.hidden = selected !== 'rug' || !pieces.get('couch')?.visible || !you;
    const sitLabel = you?.seat?.seated ? 'Stand up' : you?.seat ? 'Cancel seating' : 'Sit on sofa';
    if (sitButton.textContent !== sitLabel) sitButton.textContent = sitLabel;
    const area = OFFICE_AREAS[selected];
    const plan = T()?.plan();
    const parts = [...(plan?.parts.values() || [])];
    const active = parts.filter((part) => selected === 'kai-desk'
      ? part.status === 'running' : part.activity === area.activity &&
        (part.status === 'running' || (selected === 'rug' && part.status === 'pending')));
    const detail = selected === 'kai-desk' && active.length
      ? `Kai is coordinating ${active.length} active ${active.length === 1 ? 'task' : 'tasks'}.`
      : active.map((part) => part.title || part.harness).join(' · ');
    const message = detail || area.idle;
    if (status.textContent !== message) status.textContent = message;
  }

  function select(id, zoom = false) {
    if (!Object.hasOwn(OFFICE_AREAS, id)) return false;
    selected = id;
    panel.open = true;
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.area === id));
    kaiButton.hidden = id !== 'kai-desk' || !window.kaizenOffice;
    if (zoom) focusArea(id);
    refresh();
    return true;
  }

  function overview() {
    selected = undefined;
    for (const button of buttons) button.setAttribute('aria-pressed', 'false');
    kaiButton.hidden = true;
    sitButton.hidden = true;
    status.textContent = 'Choose an area to look closer.';
    controls.reset();
    needs = true;
    scheduleFrame();
  }

  panel.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (button?.dataset.area) select(button.dataset.area, true);
    else if (button?.hasAttribute('data-area-reset')) overview();
    else if (button === sitButton) {
      const you = people.get('you');
      if (you?.seat) leaveSeat(you);
      else takeSeat('couch');
      refresh();
    } else if (button === kaiButton) {
      panel.open = false;
      window.kaizenOffice?.open('kai');
    }
  });
  panel.addEventListener('toggle', refresh);
  stage.append(panel);
  return { select, refresh, overview };
}

async function start() {
  const host = document.getElementById('o-stage');
  if (!host || started) return;
  const status = host.querySelector('#o-renderer-status');
  const showMode = (text) => { if (status) status.textContent = text; };
  const fallback = () => showMode('Classic office · 3D unavailable');
  started = true;
  stage = host;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'low-power' });
  } catch { started = false; fallback(); return; }
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.domElement.className = 'o3-canvas';
  renderer.domElement.setAttribute('aria-hidden', 'true');
  scene = new THREE.Scene();
  scene.background = new THREE.Color('#141a3a');
  scene.fog = new THREE.Fog('#141a3a', 34, 60);
  camera = new THREE.PerspectiveCamera(36, 1, 0.1, 120);
  camera.position.set(10, 13, 15);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0, -0.5);
  controls.saveState();
  controls.enableDamping = true;
  controls.minDistance = 8;
  controls.maxDistance = 36;
  controls.minPolarAngle = 0.35;
  controls.maxPolarAngle = 1.2;
  controls.screenSpacePanning = false;
  controls.addEventListener('change', () => { const t = controls.target; t.x = Math.max(-W / 2, Math.min(W / 2, t.x)); t.z = Math.max(-D / 2, Math.min(D / 2, t.z)); t.y = 0; });
  lights.hemi = new THREE.HemisphereLight('#dfe8ff', '#5a4630', 1.2);
  scene.add(lights.hemi);
  const sun = new THREE.DirectionalLight('#fff1dc', 2.2);
  lights.sun = sun;
  sun.position.set(8, 16, 10);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 12, bottom: -12, near: 1, far: 50 });
  sun.shadow.bias = -0.0005;
  scene.add(sun);
  lights.lamps = ['#ffcf8a', '#9fb8ff', '#5fe3a1', '#ffb07a'].map((c) => { const l = new THREE.PointLight(c, 6, 7, 1.6); scene.add(l); return l; });
  clock = new THREE.Clock();
  raycaster = new THREE.Raycaster();
  pointer = new THREE.Vector2();

  tags = document.createElement('div');
  tags.className = 'o3-tags';
  const loading = document.createElement('p');
  loading.className = 'o3-loading';
  loading.textContent = 'Loading the 3D office…';
  stage.append(loading);
  try {
    await Promise.all([cast(), loadOffice(), loadLayout(), T().api('/api/looks').then((data) => { saved = data.looks || {}; }).catch(() => {})]);
    await buildRoom();
  } catch (err) {
    console.warn('3D office unavailable, keeping the 2.5D one:', err);
    loading.remove();
    controls.dispose();
    renderer.dispose();
    started = false;
    fallback();
    return;
  }
  loading.remove();
  stage.prepend(renderer.domElement);
  stage.append(tags);
  stage.classList.add('o-3d');
  showMode('3D office');
  const map = officeMap();
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'o3-arr-toggle';
  reset.textContent = 'Reset camera';
  reset.addEventListener('click', map.overview);
  status?.parentElement?.append(reset);
  new ResizeObserver(() => { resize(); needs = true; scheduleFrame(); }).observe(stage);
  document.addEventListener('visibilitychange', scheduleFrame);
  document.addEventListener('kz:view', scheduleFrame);
  resize();

  let down = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (arranging || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
    const who = pick(e);
    const furniture = !who && pickPiece(e);
    const id = furniture?.userData.piece;
    if (takeSeat(id)) return;
    if (id !== 'rug' && map.select(areaForPiece(id))) return;
    const you = people.get('you');
    // With your own character: click someone to walk over and chat, the floor to walk there.
    // Their name tag still opens their panel. Without it, a click opens the panel as before.
    if (!you) { if (who) window.kaizenOffice?.open(who); return; }
    if (who === 'you' && you.seat) return leaveSeat(you);
    if (who === 'you') { play(you, 'Wave'); say(you, 'That is me!', 1.4); setTimeout(() => { if (you.anim === 'Wave') play(you, 'Idle'); }, 1400); return; }
    if (who) return void visit(you, people.get(who));
    const hit = raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    if (!hit || Math.abs(hit.x) > W / 2 || Math.abs(hit.z) > D / 2) return;
    const at = freeSpot([hit.x, hit.z]);
    markFloor(at[0], at[1]);
    leaveSeat(you);
    you.visit = null; you.goalKey = '';
    go(you, at, Math.atan2(at[0] - you.root.position.x, at[1] - you.root.position.z), 'Idle');
  });
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    const id = pickPiece(e)?.userData.piece;
    const clickable = Object.hasOwn(LOUNGE_SEATS, id) || (id !== 'rug' && Object.hasOwn(OFFICE_AREAS, areaForPiece(id)));
    renderer.domElement.style.cursor = arranging ? (dragging ? 'grabbing' : id ? 'grab' : '') : clickable || pick(e) ? 'pointer' : '';
  });
  arrangeBar();
  tags.addEventListener('click', (e) => { const b = e.target.closest('[data-who]'); if (b) window.kaizenOffice?.open(b.dataset.who); });

  try { sync.idle = (await T().agents()).filter((c) => c.installed && c.id !== 'ollama').map((c) => ({ id: c.id, name: c.name })); } catch { sync.idle = []; }
  sync();
  // The plan changes through app.js; check for news a few times a second (cheap: a key compare).
  setInterval(() => {
    const plan = T()?.plan();
    const key = plan ? `${plan.id}|${plan.done}|${[...plan.parts.values()].map((p) => `${p.id}:${p.status}:${p.activity || ''}`).join(',')}|${document.querySelectorAll('.o-unit[data-asking]').length}` : 'none';
    map.refresh();
    if (key !== lastKey || Date.now() % 60000 < 400) { lastKey = key; sync(); }
  }, 400);
  setInterval(() => { if (office.time === 'auto') applyLook(); }, 5 * 60000);
  scheduleFrame();
}

/** For the look editor (ui/looks3d.js): build a character, read a look, and show a saved one. */
export { cast, dress, lookOf, THREE };
export function rig3d() { return rig; }
export function chibiKit() { return kit; }
/** Show new room settings; a new size rebuilds the room and walks everyone to their new places. */
export async function setOffice(next) {
  const size = office.size;
  office = { ...office, ...next, colors: { ...(next?.colors || {}) } };
  if (!(started && scene && ready() && stage.classList.contains('o-3d'))) return;
  if (office.size !== size) {
    await buildRoom();
    for (const p of people.values()) { p.placed = false; p.goalKey = ''; p.path = []; }
    resize();
    controls.reset();
    lastKey = '';
    sync();
  } else applyLook();
}
export function officeSettings() { return office; }
export async function setLooks(looks) {
  saved = looks || {};
  if (started && scene && ready() && stage.classList.contains('o-3d')) { lastKey = ''; sync(); }
}
document.addEventListener('kz:theme', () => {
  if (started && scene && lights.hemi && lights.sun && lights.lamps) applyLook();
});
window.kaizenOffice3d = { start, LOOKS, PARTS, people };
// The office stage appears when the person first opens the Office view.
const watch = new MutationObserver(() => { if (document.getElementById('o-stage')) { watch.disconnect(); start(); } });
if (document.getElementById('o-stage')) start();
else watch.observe(document.body, { childList: true, subtree: true });
