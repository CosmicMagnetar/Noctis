import type { Activity } from '../core/activity.js';
import type { Mascot } from '../core/mascot.js';

/**
 * The terminal twin of ui/face.js: the same vector rig (head, hair, ears, brows, eyes, mouth, a prop)
 * with the same shapes and path data, rasterized into a pixel grid of any size. The terminal then
 * draws two pixels per cell with half-blocks. Keep the geometry in step with ui/face.js.
 */

export const EXPRESSIONS = ['idle', 'happy', 'think', 'focus', 'search', 'read', 'test', 'web', 'ask', 'stuck', 'error', 'cheer', 'sleepy', 'love', 'surprised', 'skeptical', 'relieved', 'weary'] as const;
export type Expression = (typeof EXPRESSIONS)[number];

/** Activity to expression, as in ui/face.js. */
export const FOR_ACTIVITY: Record<Activity, Expression> = { search: 'search', read: 'read', edit: 'focus', test: 'test', run: 'focus', web: 'web', think: 'think', ask: 'ask', error: 'stuck', done: 'cheer' };

type Ears = 'cat' | 'fox' | 'wing' | 'none';
type Style = 'fringe' | 'wave' | 'side' | 'spiky' | 'buns' | 'fluff' | 'none';
type Detail = 'tailcoat' | 'glasses' | 'headset' | 'beanie' | 'star' | 'pencil';

export interface Look {
  name: string;
  hair: string;
  hairHi: string;
  eyes: string;
  skin: string;
  outfit: string;
  ears: Ears;
  style: Style;
  ahoge?: boolean;
  detail?: Detail;
}

const INK = '#1b1730';
const BLUSH = '#ff8ca8';

export const CAST: Record<string, Look> = {
  kai: { name: 'Kai', hair: '#3d302e', hairHi: '#8e6c57', eyes: '#d99a46', skin: '#f4c398', outfit: '#302825', ears: 'none', style: 'fringe', detail: 'tailcoat' },
  claude: { name: 'Claude', hair: '#e8875c', hairHi: '#ffbd9a', eyes: '#c9622f', skin: '#ffe6d6', outfit: '#5a3326', ears: 'none', style: 'wave', detail: 'star' },
  codex: { name: 'Codex', hair: '#3c4a66', hairHi: '#7890b8', eyes: '#8fb8ff', skin: '#f6d7c2', outfit: '#1d2433', ears: 'none', style: 'side', detail: 'glasses' },
  opencode: { name: 'OpenCode', hair: '#2fbf86', hairHi: '#86ecc0', eyes: '#1f8f63', skin: '#ffe6d6', outfit: '#173d30', ears: 'none', style: 'spiky', detail: 'headset' },
  hermes: { name: 'Hermes', hair: '#9b74f0', hairHi: '#cdb6ff', eyes: '#7a4fe0', skin: '#ffe6d6', outfit: '#2e2356', ears: 'wing', style: 'fringe' },
  gemini: { name: 'Gemini', hair: '#5ab8f0', hairHi: '#aee0ff', eyes: '#3a7be0', skin: '#ffe9dc', outfit: '#1f3550', ears: 'none', style: 'buns' },
  aider: { name: 'Aider', hair: '#e0b23a', hairHi: '#ffe08a', eyes: '#a87a12', skin: '#f6d0b0', outfit: '#3d3214', ears: 'none', style: 'side', detail: 'pencil' },
  goose: { name: 'Goose', hair: '#eeeef2', hairHi: '#ffffff', eyes: '#e0902a', skin: '#ffe6d6', outfit: '#384050', ears: 'none', style: 'fluff', detail: 'beanie' },
  qwen: { name: 'Qwen', hair: '#6f5bd8', hairHi: '#b3a6ff', eyes: '#d06bd8', skin: '#ffe6d6', outfit: '#2a2150', ears: 'fox', style: 'wave' },
  other: { name: 'Agent', hair: '#c09a74', hairHi: '#e8cfb2', eyes: '#6b4a2c', skin: '#ffe6d6', outfit: '#3a3a46', ears: 'none', style: 'fringe' },
};

/** Lighten (k > 0) or darken (k < 0) a #rrggbb colour. */
export function mix(hex: string, k: number): string {
  return '#' + [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16);
    return Math.round(k >= 0 ? v + (255 - v) * k : v * (1 + k)).toString(16).padStart(2, '0');
  }).join('');
}

/** A person's own mascot wears the rig with its colours and nearest parts, as in ui/face.js. */
export function lookOf(m: Mascot): Look {
  if (m.kind === 'kai') return CAST.kai!;
  const k = CAST.kai!;
  const c = m.colors;
  return {
    ...k,
    name: m.name || 'Me',
    hair: c.hair || k.hair,
    hairHi: mix(c.hair || k.hair, 0.4),
    eyes: c.eyes || k.eyes,
    skin: c.skin || k.skin,
    outfit: c.outfit || k.outfit,
    ears: m.accessory === 'cat-ears' ? 'cat' : 'none',
    ahoge: false,
    style: m.hair === 'bun' ? 'buns' : m.hair === 'curls' ? 'fluff' : m.hair === 'spiky' ? 'spiky' : m.hair === 'none' ? 'none' : 'fringe',
    detail: m.accessory === 'glasses' ? 'glasses' : m.accessory === 'headset' ? 'headset' : undefined,
  };
}

// ---------- shapes ----------

type Pt = [number, number];
interface Shape {
  subs: Pt[][];
  /** Fill colour, or undefined for a stroke only. */
  fill?: string;
  fillOpacity?: number;
  stroke?: string;
  width?: number;
  opacity?: number;
}

const NUM = /[MmLlHhVvQqTtCcSsAaZz]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g;

/** SVG path data to polylines (one per subpath); curves and arcs are flattened. */
export function flatten(d: string): Pt[][] {
  const tk = d.match(NUM) ?? [];
  const subs: Pt[][] = [];
  let cur: Pt[] = [];
  let i = 0;
  let cmd = '';
  let x = 0, y = 0, sx = 0, sy = 0;
  let qc: Pt | undefined; // last quadratic control, for T
  let cc: Pt | undefined; // last cubic control, for S
  const n = () => parseFloat(tk[i++]!);
  const seg = (pts: Pt[]) => { cur.push(...pts); [x, y] = pts[pts.length - 1]!; };
  const STEPS = 10;
  const quad = (c: Pt, e: Pt) => {
    const p0: Pt = [x, y];
    seg(Array.from({ length: STEPS }, (_, k) => {
      const t = (k + 1) / STEPS, u = 1 - t;
      return [u * u * p0[0] + 2 * u * t * c[0] + t * t * e[0], u * u * p0[1] + 2 * u * t * c[1] + t * t * e[1]] as Pt;
    }));
  };
  const cubic = (c1: Pt, c2: Pt, e: Pt) => {
    const p0: Pt = [x, y];
    seg(Array.from({ length: STEPS }, (_, k) => {
      const t = (k + 1) / STEPS, u = 1 - t;
      const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, dd = t * t * t;
      return [a * p0[0] + b * c1[0] + c * c2[0] + dd * e[0], a * p0[1] + b * c1[1] + c * c2[1] + dd * e[1]] as Pt;
    }));
  };
  // Endpoint arc to centre form (the rig never rotates an arc, so rotation is ignored).
  const arc = (rx: number, ry: number, large: boolean, sweep: boolean, e: Pt) => {
    const [x1, y1] = [x, y];
    const dx = (x1 - e[0]) / 2, dy = (y1 - e[1]) / 2;
    rx = Math.abs(rx); ry = Math.abs(ry);
    const lam = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry);
    if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
    const num = rx * rx * ry * ry - rx * rx * dy * dy - ry * ry * dx * dx;
    const co = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / (rx * rx * dy * dy + ry * ry * dx * dx)));
    const cxp = (co * rx * dy) / ry, cyp = (-co * ry * dx) / rx;
    const cx = cxp + (x1 + e[0]) / 2, cy = cyp + (y1 + e[1]) / 2;
    const ang = (ux: number, uy: number) => Math.atan2(uy, ux);
    const t1 = ang((dx - cxp) / rx, (dy - cyp) / ry);
    let dt = ang((-dx - cxp) / rx, (-dy - cyp) / ry) - t1;
    if (sweep && dt < 0) dt += 2 * Math.PI;
    if (!sweep && dt > 0) dt -= 2 * Math.PI;
    const steps = Math.max(4, Math.ceil((Math.abs(dt) / Math.PI) * 12));
    seg(Array.from({ length: steps }, (_, k) => {
      const t = t1 + (dt * (k + 1)) / steps;
      return [cx + rx * Math.cos(t), cy + ry * Math.sin(t)] as Pt;
    }));
    [x, y] = e;
  };
  while (i < tk.length) {
    if (/[a-z]/i.test(tk[i]!)) cmd = tk[i++]!;
    else if (!cmd) break;
    const rel = cmd === cmd.toLowerCase();
    const ox = rel ? x : 0, oy = rel ? y : 0;
    const C = cmd.toUpperCase();
    if (C !== 'Q' && C !== 'T') qc = undefined;
    if (C !== 'C' && C !== 'S') cc = undefined;
    switch (C) {
      case 'M':
        if (cur.length > 1) subs.push(cur);
        x = n() + ox; y = n() + oy; sx = x; sy = y;
        cur = [[x, y]];
        cmd = rel ? 'l' : 'L';
        break;
      case 'L': { const p: Pt = [n() + ox, n() + oy]; seg([p]); break; }
      case 'H': seg([[n() + ox, y]]); break;
      case 'V': seg([[x, n() + oy]]); break;
      case 'Q': { const c: Pt = [n() + ox, n() + oy]; const e: Pt = [n() + ox, n() + oy]; quad(c, e); qc = c; break; }
      case 'T': { const c: Pt = qc ? [2 * x - qc[0], 2 * y - qc[1]] : [x, y]; const e: Pt = [n() + ox, n() + oy]; quad(c, e); qc = c; break; }
      case 'C': { const c1: Pt = [n() + ox, n() + oy]; const c2: Pt = [n() + ox, n() + oy]; const e: Pt = [n() + ox, n() + oy]; cubic(c1, c2, e); cc = c2; break; }
      case 'S': { const c1: Pt = cc ? [2 * x - cc[0], 2 * y - cc[1]] : [x, y]; const c2: Pt = [n() + ox, n() + oy]; const e: Pt = [n() + ox, n() + oy]; cubic(c1, c2, e); cc = c2; break; }
      case 'A': { const rx = n(), ry = n(); n(); const large = n() !== 0, sweep = n() !== 0; const e: Pt = [n() + ox, n() + oy]; arc(rx, ry, large, sweep, e); break; }
      case 'Z':
        if (cur.length) cur.push([sx, sy]);
        if (cur.length > 1) subs.push(cur);
        cur = [[sx, sy]];
        x = sx; y = sy;
        cmd = '';
        break;
      default: i++;
    }
  }
  if (cur.length > 1) subs.push(cur);
  return subs;
}

const ellipsePts = (cx: number, cy: number, rx: number, ry: number): Pt[] =>
  Array.from({ length: 33 }, (_, k) => [cx + rx * Math.cos((k / 32) * 2 * Math.PI), cy + ry * Math.sin((k / 32) * 2 * Math.PI)] as Pt);
const rectPath = (x: number, y: number, w: number, h: number, r: number) =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 -${r} ${r}h-${w - 2 * r}a${r} ${r} 0 0 1 -${r} -${r}v-${h - 2 * r}a${r} ${r} 0 0 1 ${r} -${r}z`;

type Paint = Omit<Shape, 'subs'>;
const path = (d: string, p: Paint): Shape => ({ subs: flatten(d), ...p });
const ell = (cx: number, cy: number, rx: number, ry: number, p: Paint): Shape => ({ subs: [ellipsePts(cx, cy, rx, ry)], ...p });
const circ = (cx: number, cy: number, r: number, p: Paint): Shape => ell(cx, cy, r, r, p);
const rect = (x: number, y: number, w: number, h: number, r: number, p: Paint): Shape => path(rectPath(x, y, w, h, r), p);
const line = (d: string, stroke: string, width: number, opacity?: number): Shape => path(d, { stroke, width, opacity });

// ---------- layers (viewBox 0 0 128 128, the same numbers as ui/face.js) ----------

function ears(c: Look): Shape[] {
  const d = mix(c.hair, -0.45), inner = mix(c.hair, 0.25);
  if (c.ears === 'cat') return [path('M30 46 24 12l30 20z', { fill: d }), path('M33 40l-4-19 15 11z', { fill: BLUSH, opacity: 0.7 }), path('M98 46l6-34-30 20z', { fill: d }), path('M95 40l4-19-15 11z', { fill: BLUSH, opacity: 0.7 })];
  if (c.ears === 'fox') return [path('M28 50 20 10l34 22z', { fill: c.hair }), path('M30 42l-5-24 18 13z', { fill: '#fff6ee' }), path('M100 50l8-40-34 22z', { fill: c.hair }), path('M98 42l5-24-18 13z', { fill: '#fff6ee' })];
  if (c.ears === 'wing') return [path('M24 62c-14-4-20-16-16-26 6 6 12 6 18 4-6 6-6 14-2 22z', { fill: '#ffffff', stroke: inner, width: 2 }), path('M104 62c14-4 20-16 16-26-6 6-12 6-18 4 6 6 6 14 2 22z', { fill: '#ffffff', stroke: inner, width: 2 })];
  return [];
}

function backHair(c: Look): Shape[] {
  const d = mix(c.hair, -0.18);
  if (c.style === 'wave') return [path('M24 70c-4-34 14-50 40-50s44 16 40 50c-2 18-6 30-10 36-2-14-4-22-4-30H38c0 8-2 16-4 30-4-6-8-18-10-36z', { fill: d })];
  if (c.style === 'buns') return [circ(30, 34, 13, { fill: d }), circ(98, 34, 13, { fill: d })];
  if (c.style === 'fringe') return [path('M26 72c-2-30 14-48 38-48s40 18 38 48l-4 20H30z', { fill: d })];
  return [];
}

function frontHair(c: Look): Shape[] {
  if (c.detail === 'tailcoat') return [
    path('M19 78 26 54 17 60 31 39 49 28 62 24 60 20 38 20 64 10 87 14 78 27 98 35 113 49 101 46 106 61 96 55 91 66 85 52 75 46 68 54 57 76 58 59 43 68 33 81 37 65Z', { fill: c.hair }),
    path('M23 59 43 37 69 27 59 44 38 52ZM44 19 64 12 81 15 66 20Z', { fill: c.hairHi, opacity: 0.72 }),
    path('M42 65 58 41 73 35 61 52 57 68 56 58Z', { fill: mix(c.hair, -0.38) }),
  ];
  const shape: Record<Style, Shape[]> = {
    fringe: [path('M26 66c-2-28 14-44 38-44s40 16 38 44c-4-8-8-12-12-14l-2 10-8-14-6 12-10-16-10 16-6-12-8 14-2-10c-4 2-8 6-12 14z', { fill: c.hair })],
    wave: [path('M26 64c-2-26 14-42 38-42s40 16 38 42c-10-4-18-14-22-22-8 12-30 20-54 22z', { fill: c.hair })],
    side: [path('M26 62c0-26 16-40 38-40s38 14 38 40c-6-10-14-16-24-18 2 6 0 10-4 12 0-8-6-12-14-14-10 0-24 8-34 20z', { fill: c.hair })],
    spiky: [path('M26 62c-4-26 12-42 38-42s42 16 38 42l-8-12-4 10-8-16-6 12-8-18-6 16-8-14-6 14-8-10z', { fill: c.hair }), path('M64 22l-4-14 10 8 8-10v14z', { fill: c.hair })],
    buns: [path('M28 60c0-24 16-38 36-38s36 14 36 38c-8-8-18-12-28-12l-8 8-8-8c-10 0-20 4-28 12z', { fill: c.hair })],
    fluff: [[34, 44], [46, 32], [64, 27], [82, 32], [94, 44]].map(([x, y]) => circ(x!, y!, 14, { fill: c.hair })),
    none: [],
  };
  const out = [...shape[c.style]];
  if (c.style !== 'none') out.push(line('M46 34q12-7 26-4', c.hairHi, 3.5, 0.85));
  if (c.ahoge) out.push(path('M64 26c-4-12 4-20 14-18-8 3-10 9-8 16z', { fill: c.hair }));
  return out;
}

const head = (c: Look): Shape[] => c.detail === 'tailcoat'
  ? [
    path('M48 91 80 91 84 116 67 128 48 113Z', { fill: mix(c.skin, -0.27) }),
    path('M33 62 41 44 87 44 96 62 95 86 81 104 68 113 58 113 42 101 34 85Z', { fill: c.skin }),
    path('M34 69 42 79 43 92 59 108 68 113 58 113 42 101 34 85Z', { fill: mix(c.skin, -0.20) }),
    path('M77 101 95 86 92 74 87 90Z', { fill: mix(c.skin, -0.13) }),
  ]
  : [ell(64, 70, 38, 36, { fill: c.skin }), path('M30 78q34 30 68 0', { fill: mix(c.skin, -0.06), opacity: 0.5 })];
const body = (c: Look): Shape[] => c.detail === 'tailcoat'
  ? [path('M10 128 21 116 46 109 64 118 84 108 109 116 122 128Z', { fill: c.outfit })]
  : [path('M30 128c0-16 14-24 34-24s34 8 34 24z', { fill: c.outfit }), path('M54 104h20l-10 10z', { fill: mix(c.outfit, 0.35) })];
const blush = (on = true): Shape[] => (on ? [ell(40, 84, 7, 4, { fill: BLUSH, opacity: 0.55 }), ell(88, 84, 7, 4, { fill: BLUSH, opacity: 0.55 })] : []);

function face(c: Look, e: Expression): Shape[] {
  const kai = c.detail === 'tailcoat';
  const reactionBlush = () => blush(!kai);
  const iris = (x: number, look = 0, up = 0): Shape[] => kai ? [
    path(`M${x - 10} 72l8-4 12 1-4 9-12 2Z`, { fill: INK }),
    path(`M${x - 7} 73l7-3 7 1-3 5-8 2Z`, { fill: '#fff2d5' }),
    ell(x + look * 0.65, 74 + up * 0.4, 4.4, 4.2, { fill: c.eyes }),
    circ(x + look * 0.65, 74 + up * 0.4, 1.35, { fill: INK }),
  ] : [
    ell(x, 74, 8, 10, { fill: INK }),
    ell(x + look, 76 + up, 6, 7.5, { fill: c.eyes }),
    ell(x + look, 78 + up, 3.4, 4.2, { fill: mix(c.eyes, -0.45) }),
    circ(x - 2.5 + look, 71 + up, 2.6, { fill: '#ffffff' }),
    circ(x + 3 + look, 80 + up, 1.2, { fill: '#ffffff', opacity: 0.8 }),
  ];
  const open = (look = 0, up = 0) => [...iris(48, look, up), ...iris(80, look, up)];
  const arc = (dy = 0) => [line(`M40 ${76 + dy}q8-8 16 0M72 ${76 + dy}q8-8 16 0`, INK, 3.2)];
  const flat = [line('M41 76h14M73 76h14', INK, 3.2)];
  const brow = (l: string, r: string) => [line(l, mix(c.hair, -0.4), 3), line(r, mix(c.hair, -0.4), 3)];
  const browUp = brow('M41 60q7-4 14-1', 'M73 59q7-3 14 1');
  const browFlat = brow('M41 61h14', 'M73 61h14');
  const browWorry = brow('M41 58q7 2 14 6', 'M73 64q7-4 14-6');
  const browFocus = brow('M41 59q7 1 14 5', 'M73 64q7-4 14-5');
  const browThink = brow('M41 61h14', 'M73 57q7-3 14 0');
  const m = {
    smile: [line('M57 92q7 6 14 0', INK, 2.6)],
    grin: [path('M55 90q9 12 18 0z', { fill: INK }), path('M58 94q6 4 12 0', { fill: '#ff7d93' })],
    flat: [line('M58 93h12', INK, 2.6)],
    o: [ell(64, 93, 4, 5, { fill: INK })],
    small: [line('M60 93q4 3 8 0', INK, 2.4)],
    wobble: [line('M56 94q3-3 6 0t6 0 6 0', INK, 2.4)],
    sad: [line('M57 96q7-6 14 0', INK, 2.6)],
    cat: [line('M56 91q4 4 8 0 4 4 8 0', INK, 2.4)],
    side: [line('M60 93q6 1 10-3', INK, 2.6)],
  };
  const heart = (x: number) => path(`M${x} 80c-8-6-10-12-5-15 3-2 5 0 5 2 0-2 2-4 5-2 5 3 3 9-5 15z`, { fill: '#ff5d86' });
  const spiral = (x: number) => line(`M${x} 75a3 3 0 1 1 3 3 6 6 0 1 1-6-6 9 9 0 1 1 9 9`, INK, 2.2);
  if (kai) {
    const nose = path('M64 77l-4 11 8 1-4-4Z', { fill: mix(c.skin, -0.26) });
    const cheek = mix(c.skin, -0.28);
    switch (e) {
      case 'idle':
        return [...browFlat, ...open(), nose, line('M55 97q10 0 19-5', INK, 2.8)];
      case 'happy':
        return [...brow('M42 62l12 2', 'M73 59l10-4m3 1 4 2'), ...open(1), nose,
          path('M53 95l21-6-4 8-10 3Z', { fill: INK }),
          path('M55 95l17-5-3 4-10 3Z', { fill: '#fff2d5' })];
      case 'think':
        return [...brow('M40 62l14 3', 'M72 58l10-7m3 1 5 3'), ...open(5, -2), nose,
          line('M74 72l14-3M76 77l10-2', INK, 2.3), line('M57 97q10 1 18-5', INK, 2.8)];
      case 'focus':
        return [...brow('M39 62l16 6', 'M72 66l16-7'), ...open(0, 2), nose,
          line('M42 74l12-2M74 74l13-4', INK, 2.8), line('M55 97l17-1', INK, 3)];
      case 'cheer':
        return [...brow('M38 60l12-5', 'M72 57l12-6'), nose,
          line('M38 77l9-6 10 2M72 74l8-8 10-2', INK, 3.4),
          line('M41 83l6-2M81 79l7-4', cheek, 2.2),
          path('M47 91 79 83 77 96 69 107 58 109 50 102Z', { fill: INK }),
          path('M49 91l27-7-3 8-21 5Z', { fill: '#fff2d5' }),
          path('M57 103q10-10 15-5l-5 7-9 2Z', { fill: '#cc795c' })];
      case 'stuck':
        return [...brow('M39 66l13-10', 'M73 57l14 7'), ...open(1, 2), nose,
          line('M52 100l8-8 13 2 3 4', INK, 3.1)];
      case 'surprised':
        return [...brow('M39 59l10-7', 'M73 53l12-5'),
          path('M39 74l6-8 13 3-3 12-13 1ZM70 72l5-9 14-1-1 14-12 6Z', { fill: '#fff2d5', stroke: INK, width: 2.3 }),
          circ(49, 75, 2.5, { fill: INK }), circ(81, 73, 2.4, { fill: INK }), nose,
          path('M58 94l7-5 8 4-1 10-7 4-7-5Z', { fill: INK })];
      default:
        break;
    }
  }
  switch (e) {
    case 'happy': return [...browUp, ...arc(), ...m.grin, ...reactionBlush()];
    case 'cheer': return [...browUp, ...arc(-1), ...m.grin, ...reactionBlush()];
    case 'think': return [...browThink, ...open(3, -3), ...m.side, ...reactionBlush()];
    case 'focus': return [...browFocus, ...open(0, 2), ...m.flat];
    case 'search': return [...browUp, ...open(-3, 1), ...m.o];
    case 'read': return [...browFlat, ...open(0, 4), ...m.small];
    case 'test': return [...browFocus, ...open(4, 0), ...m.small];
    case 'web': return [...browUp, ...open(-2, -3), ...m.cat, ...reactionBlush()];
    case 'ask': return [...browWorry, ...open(0, -2), ...m.o, ...reactionBlush()];
    case 'stuck': return [...browWorry, ...open(0, 1), ...m.wobble];
    case 'error': return [...browWorry, spiral(44), spiral(76), ...m.sad];
    case 'sleepy': return [...browFlat, ...flat, ...m.small, ...reactionBlush()];
    case 'love': return [...browUp, heart(48), heart(80), ...m.cat, ...reactionBlush()];
    case 'skeptical': return [...brow('M40 64l15 2', 'M73 54l13-5'), ...open(-3, 0), line('M54 100l18-7', INK, 3.2)];
    case 'relieved': return [...browFlat, ...iris(48, 1, 2), line('M72 74q7-4 15-4', INK, 3.5), line('M52 95q9 9 22 1', INK, 3.2)];
    case 'weary': return [...browWorry, ...open(0, 4), line('M39 73l17 4M72 76l17-4', INK, 3.6), line('M56 101h17', INK, 3)];
    case 'surprised': return [...browUp, ...open(0, 0), ...m.o, ...reactionBlush()];
    default: return [...browUp, ...open(), ...m.smile, ...reactionBlush()];
  }
}

/** The prop beside the face that says what is happening. Text "z"s are drawn as strokes here. */
function prop(e: Expression): Shape[] {
  switch (e) {
    case 'search': return [circ(104, 96, 11, { fill: '#e8f6ff', fillOpacity: 0.6, stroke: INK, width: 3.5 }), line('M112 104l9 9', INK, 5)];
    case 'read': return [path('M86 108l18-6 18 6v14l-18-6-18 6z', { fill: '#ffffff', stroke: INK, width: 2.2 }), line('M104 102v14', INK, 2)];
    case 'test': return [path('M104 86v22a4 4 0 0 0 8 0V86z', { fill: '#ffffff' }), line('M102 86h12M104 86v22a4 4 0 0 0 8 0V86', INK, 2.6), path('M104.5 98h7v10a3.5 3.5 0 0 1-7 0z', { fill: '#5fe0a0' })];
    case 'web': return [circ(106, 98, 12, { fill: '#bfe6ff', stroke: INK, width: 2.4 }), line('M94 98h24M106 86c-6 8-6 16 0 24M106 86c6 8 6 16 0 24', INK, 1.8)];
    case 'think': return [circ(104, 40, 3, { fill: '#ffffff', opacity: 0.8 }), circ(112, 30, 5, { fill: '#ffffff', opacity: 0.85 }), ell(114, 14, 12, 9, { fill: '#ffffff' }), line('M109 14h2M114 14h2M119 14h2', INK, 2.4)];
    case 'ask': return [line('M104 22a9 9 0 1 1 12 8c-3 1-4 3-4 6', '#ffc14d', 5), circ(112, 44, 3, { fill: '#ffc14d' })];
    case 'stuck': return [path('M100 46c-4 6-4 10 0 12 4-2 4-6 0-12z', { fill: '#8fd0ff', stroke: INK, width: 1.6 })];
    case 'error': return [path('M106 18l3 9h9l-7 6 3 9-8-5-8 5 3-9-7-6h9z', { fill: '#ff6b6b' })];
    case 'cheer': return [path('M104 20l3 7 7 3-7 3-3 7-3-7-7-3 7-3z', { fill: '#ffd54d' }), path('M20 30l2 5 5 2-5 2-2 5-2-5-5-2 5-2z', { fill: '#ffd54d' })];
    case 'sleepy': return [line('M101 22h9l-9 11h9', '#b9c3ff', 3), line('M111 10h7l-7 8h7', '#b9c3ff', 2.4)];
    case 'focus': return [rect(92, 100, 30, 20, 3, { fill: '#1d2433', stroke: INK, width: 2 }), line('M97 107l4 3-4 3M104 114h8', '#5fe0a0', 2)];
    default: return [];
  }
}

function detail(c: Look): Shape[] {
  switch (c.detail) {
    case 'glasses': return [rect(36, 64, 24, 20, 7, { fill: '#ffffff', fillOpacity: 0.15, stroke: INK, width: 2.4 }), rect(68, 64, 24, 20, 7, { fill: '#ffffff', fillOpacity: 0.15, stroke: INK, width: 2.4 }), line('M60 72h8', INK, 2.4)];
    case 'tailcoat': return [path('M26 94 52 106 64 128 40 114 27 122 36 108ZM105 92 75 105 64 128 90 113 103 120 94 106Z', { fill: '#f2dfbb', stroke: '#392923', width: 1.5 }), path('M84 105l12-5-6 8-10 3Z', { fill: '#bd792d' })];
    case 'headset': return [line('M24 70a40 40 0 0 1 80 0', '#22272e', 5), rect(18, 64, 11, 20, 5, { fill: '#22272e' }), rect(99, 64, 11, 20, 5, { fill: '#22272e' }), line('M24 84q4 14 22 14', '#22272e', 3)];
    case 'beanie': return [path('M28 52c0-22 16-34 36-34s36 12 36 34z', { fill: '#e0563c' }), rect(26, 48, 76, 10, 5, { fill: '#c4452f' }), circ(64, 16, 7, { fill: '#ffe0d6' })];
    case 'star': return [path('M88 36l2.5 6 6.5.5-5 4 1.5 6.5-5.5-3.5-5.5 3.5 1.5-6.5-5-4 6.5-.5z', { fill: '#ffd54d', stroke: INK, width: 1.2 })];
    case 'pencil': return [path('M92 34l18-14 4 4-18 14-6 2z', { fill: '#ffd54d', stroke: INK, width: 1.6 })];
    default: return [];
  }
}

/** Every shape of one face, back to front, in the order ui/face.js layers them. */
export function shapes(c: Look, expr: Expression, bust = false): Shape[] {
  return [...(bust ? body(c) : []), ...ears(c), ...backHair(c), ...head(c), ...face(c, expr), ...frontHair(c), ...detail(c), ...prop(expr)];
}

// ---------- raster ----------

function inside(subs: Pt[][], x: number, y: number): boolean {
  let hit = false;
  for (const p of subs) {
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const [xi, yi] = p[i]!, [xj, yj] = p[j]!;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
    }
  }
  return hit;
}

function near(subs: Pt[][], x: number, y: number, r: number): boolean {
  const r2 = r * r;
  for (const p of subs) {
    for (let i = 1; i < p.length; i++) {
      const [ax, ay] = p[i - 1]!, [bx, by] = p[i]!;
      const dx = bx - ax, dy = by - ay;
      const len = dx * dx + dy * dy;
      const t = len ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len)) : 0;
      const ex = ax + t * dx - x, ey = ay + t * dy - y;
      if (ex * ex + ey * ey <= r2) return true;
    }
  }
  return false;
}

function blend(top: string, under: string | undefined, a: number): string {
  if (a >= 1 || !under) return top;
  const ch = (h: string, i: number) => parseInt(h.slice(i, i + 2), 16);
  return '#' + [1, 3, 5].map((i) => Math.round(ch(top, i) * a + ch(under, i) * (1 - a)).toString(16).padStart(2, '0')).join('');
}

/** Opaque-enough fills and strokes only: a nearly clear glass lens should not hide the eye behind it. */
const MIN_ALPHA = 0.3;

/**
 * Rasterize a face into a width x height pixel grid (undefined = transparent). The 128-unit square is
 * scaled to fit the height and centred across the width. Strokes are at least one pixel wide, so
 * brows and mouths survive at avatar size.
 */
export function rasterize(list: Shape[], width: number, height: number, view: { x: number; y: number; size: number } = { x: 0, y: 0, size: 128 }): (string | undefined)[][] {
  const s = view.size / Math.min(width, height);
  const ox = view.x - (width * s - view.size) / 2;
  const oy = view.y - (height * s - view.size) / 2;
  const minHalf = s * 0.5;
  const grid: (string | undefined)[][] = Array.from({ length: height }, () => Array<string | undefined>(width).fill(undefined));
  for (const sh of list) {
    const xs = sh.subs.flat().map((p) => p[0]), ys = sh.subs.flat().map((p) => p[1]);
    const pad = Math.max(sh.width ?? 0, s);
    const x0 = Math.max(0, Math.floor((Math.min(...xs) - pad - ox) / s)), x1 = Math.min(width - 1, Math.ceil((Math.max(...xs) + pad - ox) / s));
    const y0 = Math.max(0, Math.floor((Math.min(...ys) - pad - oy) / s)), y1 = Math.min(height - 1, Math.ceil((Math.max(...ys) + pad - oy) / s));
    const op = sh.opacity ?? 1;
    const fa = op * (sh.fillOpacity ?? 1);
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const u = ox + (px + 0.5) * s, v = oy + (py + 0.5) * s;
        const row = grid[py]!;
        if (sh.stroke && near(sh.subs, u, v, Math.max((sh.width ?? 1) / 2, minHalf))) row[px] = blend(sh.stroke, row[px], op);
        else if (sh.fill && fa >= MIN_ALPHA && inside(sh.subs, u, v)) row[px] = blend(sh.fill, row[px], fa);
      }
    }
  }
  return grid;
}

/** One cell of a half-block picture: the top pixel as foreground, the bottom one as background. */
export interface Cell {
  ch: ' ' | '▀' | '▄' | '█';
  fg?: string;
  bg?: string;
}

/** Pair pixel rows top/bottom into terminal cells. */
export function toCells(grid: (string | undefined)[][]): Cell[][] {
  const out: Cell[][] = [];
  for (let r = 0; r < grid.length; r += 2) {
    const top = grid[r]!, bot = grid[r + 1] ?? [];
    out.push(top.map((t, c) => {
      const b = bot[c];
      if (!t && !b) return { ch: ' ' };
      if (t && b) return t === b ? { ch: '█', fg: t } : { ch: '▀', fg: t, bg: b };
      return t ? { ch: '▀', fg: t } : { ch: '▄', fg: b };
    }));
  }
  return out;
}

/**
 * Filter four subpixel samples into each output pixel. Keep the outside transparent so the
 * portrait still sits on the active terminal theme. The higher sample rate softens colour
 * boundaries and gives narrow brush strokes a chance to land between the cell centres.
 */
function smoothPortrait(list: Shape[], cols: number, height: number, view: { x: number; y: number; size: number }): (string | undefined)[][] {
  const source = rasterize(list, cols * 2, height * 2, view);
  return Array.from({ length: height }, (_, row) => Array.from({ length: cols }, (_, col) => {
    const top = source[row * 2]!;
    const bottom = source[row * 2 + 1]!;
    const samples = [top[col * 2], top[col * 2 + 1], bottom[col * 2], bottom[col * 2 + 1]]
      .filter((color): color is string => Boolean(color));
    if (samples.length < 2) return undefined;
    if (samples.every((color) => color === samples[0])) return samples[0];
    const channels = [1, 3, 5].map((offset) => {
      const total = samples.reduce((sum, color) => sum + Number.parseInt(color.slice(offset, offset + 2), 16), 0);
      return Math.round(total / samples.length).toString(16).padStart(2, '0');
    });
    return '#' + channels.join('');
  }));
}

const cache = new Map<string, Cell[][]>();

/** A face as terminal cells: cols wide, rows tall (two pixels per row). Cached per look and size. */
export function faceCells(look: Look, expr: Expression, cols: number, rows: number, bust = false): Cell[][] {
  const key = `${JSON.stringify(look)}|${expr}|${cols}x${rows}|${bust}`;
  let cells = cache.get(key);
  if (!cells) {
    // Without shoulders the face fills the frame; with them the whole 128 square shows.
    const view = bust ? { x: 0, y: 0, size: 128 } : { x: 8, y: 4, size: 116 };
    const layers = shapes(look, expr, bust);
    const pixels = look.detail === 'tailcoat' && cols >= 40
      ? smoothPortrait(layers, cols, rows * 2, view)
      : rasterize(layers, cols, rows * 2, view);
    cells = toCells(pixels);
    if (cache.size > 200) cache.clear();
    cache.set(key, cells);
  }
  return cells;
}
