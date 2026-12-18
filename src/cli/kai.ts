import { inflateSync } from 'node:zlib';
import { CHIBI_RGB, CHIBI_SIDE } from './kai-chibi-data.js';
import type { KaiState } from '../core/types.js';
import { KAI_DATA } from './kai-data.js';
import { loadMascot, type Mascot } from '../core/mascot.js';
import { EXPRESSIONS, faceCells, lookOf, toCells, type Cell, type Expression, type Look } from './face.js';

/**
 * Kai, Ellery's anime mascot: a hooked quiff, angular jaw and split ivory collar.
 * The same character is a Codex pet (assets/codex-pet/kai) and the phone view's sprite.
 * In the terminal Kai is the vector rig of ui/face.js (src/cli/face.ts), rasterized and drawn
 * with half-blocks: each cell holds two pixels, the top one as the foreground of "▀" and the
 * bottom one as the background. The default Kai uses samples from the illustrated chibi atlas. The terminal also uses Kai's original pixel-art frames.
 */

export const KAI_SIZES = ['small', 'portrait', 'large', 'detailed', 'full'] as const;
export type KaiSize = (typeof KAI_SIZES)[number];

export type { Cell, Expression } from './face.js';

export const KAI_STATES: KaiState[] = ['idle', 'happy', 'thinking', 'focused', 'calling', 'proud', 'sad', 'surprised', 'love'];

export const KAI_COLORS = { hair: '#4a7bff', light: '#96b6ff', amber: '#ffc14d', dim: '#8a94b8', blush: '#ff8ca8', ink: '#0b1020' } as const;

/** Lighten (amt > 0) or darken (amt < 0) a #rrggbb colour. */
export function shade(hex: string, amt: number): string {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return '#' + c.map((v) => Math.round(amt >= 0 ? v + (255 - v) * amt : v * (1 + amt)).toString(16).padStart(2, '0')).join('');
}

/**
 * Kai's palette re-tinted with a custom mascot's colours: hair, eyes, skin and outfit map onto
 * the sprite's colour letters, so `kaizen kai` and the views wear the person's colours.
 */
export function mascotPalette(m: Mascot): Record<string, string> {
  if (m.kind === 'kai') return { ...KAI_DATA.palette };
  const { hair, eyes, skin, outfit } = m.colors;
  return {
    ...KAI_DATA.palette,
    b: hair, c: shade(hair, -0.3), d: shade(hair, 0.45), n: shade(hair, 0.15), g: shade(hair, -0.45),
    h: eyes, s: shade(eyes, 0.2), u: shade(eyes, 0.35),
    e: skin, f: shade(skin, -0.12),
    l: outfit, m: shade(outfit, 0.2), o: shade(outfit, -0.25),
  };
}

let palette: Record<string, string> | undefined;
let look: Look | undefined;
const MASCOT = () => loadMascot();
const PALETTE = () => (palette ??= mascotPalette(MASCOT()));
const LOOK = () => (look ??= lookOf(MASCOT()));
/** For tests and the app: wear these colours from now on (undefined: read ~/.kaizen/mascot.json again). */
export function useMascot(m?: Mascot): void {
  palette = m ? mascotPalette(m) : undefined;
  look = m ? lookOf(m) : undefined;
}
/** The mascot's hair colour: Kai's blue unless the person picked another. */
export const mascotHair = (): string => PALETTE().b ?? KAI_COLORS.hair;

export function kaiGrid(state: KaiState, size: KaiSize = 'small'): readonly string[] {
  return KAI_DATA[size === 'detailed' || size === 'full' ? 'portrait' : size][state];
}

/** Each emote as one of the rig's expressions. */
export const KAI_EXPR: Record<KaiState, Expression> = {
  idle: 'idle', happy: 'happy', thinking: 'think', focused: 'focus', calling: 'ask', proud: 'cheer', sad: 'stuck', surprised: 'surprised', love: 'love',
};

/** Compact sizes fit older layouts. Spacious terminals can use a higher-resolution portrait. */
const FRAME: Record<KaiSize, { cols: number; rows: number; bust: boolean }> = {
  small: { cols: 16, rows: 8, bust: false },
  large: { cols: 36, rows: 16, bust: true },
  portrait: { cols: 32, rows: 15, bust: true },
  detailed: { cols: 42, rows: 22, bust: true },
  full: { cols: 58, rows: 32, bust: true },
};

export const isExpression = (s: string): s is Expression => (EXPRESSIONS as readonly string[]).includes(s);

export const EXPRESSION_LABEL: Record<Expression, string> = {
  idle: 'Ready', happy: 'Reply ready', think: 'Thinking', focus: 'Editing',
  search: 'Searching', read: 'Reading', test: 'Running tests', web: 'Browsing',
  ask: 'Needs your input', stuck: 'Blocked', error: 'Error', cheer: 'Verified',
  sleepy: 'Resting', love: 'Changes merged', surprised: 'Unexpected result',
  skeptical: 'Considering an alternative', relieved: 'Recovered', weary: 'Low energy',
};

export function kaiExpression(state: KaiState | Expression): Expression {
  return KAI_EXPR[state as KaiState] ?? (isExpression(state) ? state : 'idle');
}

/** Kai's face as terminal cells, for an emote or any named expression. */
export function kaiCells(state: KaiState | Expression, size: KaiSize = 'small'): Cell[][] {
  const f = FRAME[size];
  const expr = kaiExpression(state);
  return faceCells(LOOK(), expr, f.cols, f.rows, f.bust);
}

const chibiFrames = new Map<string, Cell[][]>();
const hex = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

/** Render the illustrated frame itself in terminal half-blocks, with the chosen mascot as fallback. */
export function terminalKaiCells(state: KaiState | Expression, size: KaiSize = 'small'): Cell[][] {
  if (LOOK().detail !== 'tailcoat') return kaiCells(state, size);
  const expression = kaiExpression(state);
  const key = `${expression}/${size}`;
  const cached = chibiFrames.get(key);
  if (cached) return cached;
  const { cols, rows } = FRAME[size];
  const rgb = inflateSync(Buffer.from(CHIBI_RGB[expression], 'base64'));
  // A terminal cell is taller than it is wide. Two pixels per cell bring it close to square.
  const height = rows * 2;
  const width = Math.min(cols, Math.round(height * 0.9));
  const left = Math.floor((cols - width) / 2);
  // At eight rows, crop around the eye line and mouth before sampling the same artwork.
  const view = size === 'small' ? { x: 9, y: 12, span: 46 } : { x: 0, y: 0, span: CHIBI_SIDE };
  const frame = Array.from({ length: height }, (_, y) => {
    const sy = view.y + Math.floor((y + 0.5) * view.span / height);
    return Array.from({ length: cols }, (_, x) => {
      if (x < left || x >= left + width) return undefined;
      const sx = view.x + Math.floor((x - left + 0.5) * view.span / width);
      const at = (sy * CHIBI_SIDE + sx) * 3;
      const r = rgb[at]!, g = rgb[at + 1]!, b = rgb[at + 2]!;
      // Drop the cool matte and let the user's terminal theme show through around Kai.
      if (r < 34 && g < 39 && b > r + 3) return undefined;
      return `#${hex[r]}${hex[g]}${hex[b]}`;
    });
  });
  const cells = toCells(frame);
  chibiFrames.set(key, cells);
  return cells;
}

/** Plain-text silhouette, for tests and terminals without color. */
export function kaiLines(state: KaiState | Expression, size: KaiSize = 'small'): string[] {
  return terminalKaiCells(state, size).map((l) => l.map((c) => c.ch).join(''));
}

/** 24-bit ANSI rendering, used by `kaizen kai` and the plain (non-Ink) view. */
export function kaiAnsi(state: KaiState | Expression, size: KaiSize = 'small'): string[] {
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(';');
  return terminalKaiCells(state, size).map(
    (l) => l.map((c) => (c.fg ? `\x1b[38;2;${rgb(c.fg)}m` : '') + (c.bg ? `\x1b[48;2;${rgb(c.bg)}m` : '') + c.ch + (c.fg || c.bg ? '\x1b[0m' : '')).join(''),
  );
}

export function kaiColor(state: KaiState): string {
  return state === 'sad' ? KAI_COLORS.dim : state === 'love' ? KAI_COLORS.blush : state === 'calling' ? KAI_COLORS.amber : mascotHair();
}

/**
 * Ellery emote -> Codex pet animation row, so the phone view and a Codex pet
 * show the same moment the same way.
 */
export const CODEX_ROW: Record<KaiState, string> = {
  idle: 'idle',
  happy: 'waving',
  thinking: 'review',
  focused: 'running',
  calling: 'waiting',
  proud: 'jumping',
  sad: 'failed',
  surprised: 'waiting',
  love: 'jumping',
};

export const SPRITE_ROWS = KAI_DATA.rows;
export const SPRITE_CELL = KAI_DATA.cell;

/** One short line Kai says for each state. */
export const KAI_SAYS: Record<KaiState, string> = {
  idle: 'waiting',
  happy: 'done',
  thinking: 'reading',
  focused: 'editing',
  calling: 'needs you',
  proud: 'verified',
  sad: 'failed',
  surprised: 'unexpected',
  love: 'merged',
};
