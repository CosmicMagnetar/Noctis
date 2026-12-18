import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kaizenDir } from './config.js';
import { OFFICE_CHOICES } from './officeConfig.js';

/**
 * Where furniture stands in the 3D office (ui/office3d.js "Arrange"), per project and per room
 * size: each moved piece keeps its spot on the floor (metres), its quarter turns, and whether it
 * is hidden. Pieces not listed stand where the room puts them. Kept in .kaizen/office-layout.json.
 */

export type RoomSize = (typeof OFFICE_CHOICES.size)[number];
export interface Placed { x: number; z: number; turn: number; hidden?: boolean }
export type OfficeLayout = Partial<Record<RoomSize, Record<string, Placed>>>;

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX = 120;
const FAR = 30; // metres from the middle; the largest room is 34 x 22

export function layoutFile(repo: string): string {
  return join(kaizenDir(repo), 'office-layout.json');
}

/** Check one size's pieces; throws with a plain message on anything off. */
export function parsePieces(raw: unknown): Record<string, Placed> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Pieces are an object of id to place.');
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX) throw new Error(`At most ${MAX} pieces are kept.`);
  const out: Record<string, Placed> = {};
  for (const [id, v] of entries) {
    if (!ID.test(id)) throw new Error(`"${id.slice(0, 40)}" is not a piece name.`);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${id}: a place is { x, z, turn }.`);
    const p = v as Record<string, unknown>;
    const num = (k: 'x' | 'z') => {
      const n = p[k];
      if (typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > FAR) throw new Error(`${id}: ${k} must be a number of metres within ${FAR}.`);
      return Math.round(n * 100) / 100;
    };
    const turn = p.turn ?? 0;
    if (!Number.isInteger(turn) || (turn as number) < 0 || (turn as number) > 3) throw new Error(`${id}: turn is 0, 1, 2 or 3 quarter turns.`);
    if (p.hidden !== undefined && typeof p.hidden !== 'boolean') throw new Error(`${id}: hidden is true or false.`);
    out[id] = { x: num('x'), z: num('z'), turn: turn as number, ...(p.hidden ? { hidden: true } : {}) };
  }
  return out;
}

/** Check a whole layout file: only known room sizes, each a valid set of pieces. */
export function parseLayout(raw: unknown): OfficeLayout {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('A layout is an object of room size to pieces.');
  const out: OfficeLayout = {};
  for (const [size, pieces] of Object.entries(raw as Record<string, unknown>)) {
    if (!(OFFICE_CHOICES.size as readonly string[]).includes(size)) throw new Error(`Room size must be one of: ${OFFICE_CHOICES.size.join(', ')}.`);
    out[size as RoomSize] = parsePieces(pieces);
  }
  return out;
}

/** The project's layout; a missing or broken file is the default room. */
export function loadLayout(repo: string): OfficeLayout {
  const f = layoutFile(repo);
  if (!existsSync(f)) return {};
  try { return parseLayout(JSON.parse(readFileSync(f, 'utf8'))); } catch { return {}; }
}

/** Save one room size's pieces; null puts that size back to the default room. */
export async function saveLayout(repo: string, size: unknown, pieces: unknown): Promise<OfficeLayout> {
  if (!(OFFICE_CHOICES.size as readonly unknown[]).includes(size)) throw new Error(`Room size must be one of: ${OFFICE_CHOICES.size.join(', ')}.`);
  const all = loadLayout(repo);
  if (pieces === null) delete all[size as RoomSize];
  else all[size as RoomSize] = parsePieces(pieces);
  await mkdir(kaizenDir(repo), { recursive: true });
  await writeFile(layoutFile(repo), JSON.stringify(all, null, 2) + '\n');
  return all;
}
