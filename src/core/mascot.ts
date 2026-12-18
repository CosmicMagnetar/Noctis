import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * The person's own mascot, built from layered parts in the app (body, hair, eyes, accessory and
 * four colours) and kept in ~/.kaizen/mascot.json. Kai stays the default and the project's
 * mascot: with no file, or `kind: "kai"`, everything shows Kai. The same colours tint the
 * terminal face (src/cli/kai.ts) and the app avatar.
 */

export const MASCOT_PARTS = {
  body: ['round', 'bean', 'boxy', 'tall'],
  hair: ['spiky', 'bob', 'bun', 'curls', 'long', 'twintails', 'none'],
  eyes: ['big', 'dot', 'sleepy', 'spark'],
  accessory: ['none', 'headset', 'glasses', 'scarf', 'sprout', 'cat-ears', 'beanie', 'flower'],
} as const;

export type MascotPart = keyof typeof MASCOT_PARTS;

export interface Mascot {
  kind: 'kai' | 'custom';
  name: string;
  body: (typeof MASCOT_PARTS.body)[number];
  hair: (typeof MASCOT_PARTS.hair)[number];
  eyes: (typeof MASCOT_PARTS.eyes)[number];
  accessory: (typeof MASCOT_PARTS.accessory)[number];
  colors: { hair: string; skin: string; outfit: string; eyes: string };
}

// Older mascot builders could save this preset as if it were a custom design.
const LEGACY_KAI = {
  name: 'Kai',
  body: 'round',
  hair: 'spiky',
  eyes: 'big',
  accessory: 'cat-ears',
  colors: { hair: '#4a7bff', skin: '#ffe4d4', outfit: '#263460', eyes: '#5fd4ff' },
};

/** Kai's current colours and the starting point for a new custom mascot. */
export const KAI_MASCOT: Mascot = {
  kind: 'kai',
  name: 'Kai',
  body: 'boxy',
  hair: 'spiky',
  eyes: 'big',
  accessory: 'none',
  colors: { hair: '#3d302e', skin: '#f4c398', outfit: '#302825', eyes: '#d99a46' },
};

const HEX = /^#[0-9a-f]{6}$/i;

export function mascotFile(): string {
  return join(process.env.KAIZEN_HOME ?? join(homedir(), '.kaizen'), 'mascot.json');
}

/** Check a mascot from the page or the file; throws with a plain message on anything off. */
export function parseMascot(raw: unknown): Mascot {
  if (!raw || typeof raw !== 'object') throw new Error('A mascot is an object.');
  const m = raw as Record<string, any>;
  const kind = m.kind === 'kai' ? 'kai' : 'custom';
  const name = String(m.name ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 24);
  if (!name) throw new Error('Give the mascot a name.');
  const pick = <K extends MascotPart>(k: K): Mascot[K] => {
    const v = m[k];
    if (!(MASCOT_PARTS[k] as readonly string[]).includes(v)) throw new Error(`${k} must be one of: ${MASCOT_PARTS[k].join(', ')}.`);
    return v as Mascot[K];
  };
  const colors = {} as Mascot['colors'];
  for (const k of ['hair', 'skin', 'outfit', 'eyes'] as const) {
    const v = String(m.colors?.[k] ?? '');
    if (!HEX.test(v)) throw new Error(`The ${k} colour must look like #4a7bff.`);
    colors[k] = v.toLowerCase();
  }
  return { kind, name, body: pick('body'), hair: pick('hair'), eyes: pick('eyes'), accessory: pick('accessory'), colors };
}

/** The saved mascot, or Kai. Never throws: a broken file falls back to Kai. Sync, for the CLI. */
export function loadMascot(): Mascot {
  try {
    const f = mascotFile();
    if (!existsSync(f)) return KAI_MASCOT;
    const mascot = parseMascot(JSON.parse(readFileSync(f, 'utf8')));
    const { kind, ...appearance } = mascot;
    return kind === 'kai' || JSON.stringify(appearance) === JSON.stringify(LEGACY_KAI)
      ? KAI_MASCOT
      : mascot;
  } catch {
    return KAI_MASCOT;
  }
}

export async function saveMascot(raw: unknown): Promise<Mascot> {
  const m = parseMascot(raw);
  const f = mascotFile();
  if (m.kind === 'kai') {
    await rm(f, { force: true });
    return KAI_MASCOT;
  }
  await mkdir(join(f, '..'), { recursive: true });
  await writeFile(f, JSON.stringify(m, null, 2) + '\n');
  return m;
}
