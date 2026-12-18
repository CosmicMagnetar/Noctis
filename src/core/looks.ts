import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * How each agent looks in the 3D office: an anime chibi (ui/chibi.js) built from swappable parts
 * (hair, eyes, expression, nose, brows, mouth, glasses, top, bottom, shoes, pattern, hat, extra, size), eight colours and a
 * blush. Every agent has a default look in the page; this file keeps only the ones the person
 * changed, in ~/.kaizen/looks.json, next to mascot.json. LOOK_PARTS and LOOK_COLORS must match
 * CHIBI_PARTS and CHIBI_COLORS in ui/chibi.js (a test checks). Looks saved for the older KayKit
 * characters (head, body, hat, cape, prop, outfit) are turned into chibi looks when read.
 */

export const LOOK_PARTS = {
  hair: ['short', 'spiky', 'bob', 'long', 'twintails', 'ponytail', 'bun', 'buns', 'braid', 'messy', 'none'],
  dye: ['solid', 'split', 'tips'],
  eyes: ['round', 'gentle', 'sharp', 'sparkle', 'sleepy', 'cat', 'droopy', 'dot', 'bean'],
  eyePair: ['same', 'odd'],
  expression: ['calm', 'cheerful', 'sleepy', 'serious', 'shy'],
  nose: ['dot', 'button', 'line', 'none'],
  brows: ['soft', 'bold', 'thin', 'none'],
  mouth: ['smile', 'cat', 'open', 'small', 'grin', 'pout', 'tiny', 'smirk', 'tongue'],
  top: ['tee', 'hoodie', 'sweater', 'cardigan', 'jacket', 'bomber', 'coat', 'shirt', 'labcoat', 'overalls', 'dress'],
  bottom: ['pants', 'shorts', 'skirt'],
  shoes: ['sneakers', 'boots'],
  pattern: ['none', 'stripes', 'dots', 'cable', 'plaid'],
  hat: ['none', 'beanie', 'cap', 'bucket', 'beret', 'headband', 'crown', 'clips', 'cat-ears', 'headphones', 'cat-phones', 'headset', 'flower', 'ribbon'],
  glasses: ['none', 'round', 'square', 'half', 'sun'],
  extra: ['none', 'scarf', 'plaid-scarf', 'neck-phones', 'necklace', 'star-clip', 'freckles'],
  faceExtra: ['none', 'bandage', 'mask', 'stickers', 'earrings'],
  carry: ['none', 'backpack', 'mug', 'bag', 'laptop'],
  pet: ['none', 'cat', 'bird'],
  size: ['small', 'normal', 'tall'],
} as const;
export const LOOK_COLORS = ['skin', 'hairColor', 'hairColor2', 'eyeColor', 'eyeColor2', 'topColor', 'innerColor', 'bottomColor', 'shoeColor', 'hatColor', 'glassesColor', 'gearColor', 'petColor'] as const;

export type LookPart = keyof typeof LOOK_PARTS;
export type LookColor = (typeof LOOK_COLORS)[number];
export type Look = { [K in LookPart]: (typeof LOOK_PARTS)[K][number] } & { [K in LookColor]: string } & { blush: boolean };
export type Looks = Record<string, Look>;

/** What a part or colour left out of a saved look falls back to (DEFAULT_CHIBI in ui/chibi.js). */
export const DEFAULT_LOOK: Look = {
  hair: 'short', dye: 'solid', eyes: 'round', eyePair: 'same', expression: 'calm', nose: 'dot', brows: 'soft', mouth: 'smile', glasses: 'none', top: 'hoodie', bottom: 'pants', shoes: 'sneakers',
  pattern: 'none', hat: 'none', extra: 'none', faceExtra: 'none', carry: 'none', pet: 'none', size: 'normal', blush: true,
  gearColor: '#e8875c', petColor: '#f0a860',
  skin: '#fdd6bd', hairColor: '#4a7bff', eyeColor: '#3a8bff', topColor: '#263460', bottomColor: '#3a3f4f', shoeColor: '#f3f1ee', hatColor: '#f5c25b', glassesColor: '#3a2a3e',
  hairColor2: '#8fc4ff', eyeColor2: '#e0a030', innerColor: '#f3f1ee',
};

const HEX = /^#[0-9a-f]{6}$/i;
/** Agent ids as the app names them: kai, claude, codex, opencode, a linked computer's agent… */
const AGENT = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const MAX = 64;

export function looksFile(): string {
  return join(process.env.KAIZEN_HOME ?? join(homedir(), '.kaizen'), 'looks.json');
}

/** A look saved for the KayKit characters, as the nearest chibi look. */
export function migrateLook(old: Record<string, unknown>): Record<string, unknown> {
  const hair: Record<string, string> = { rogue: 'short', rogue_hooded: 'short', knight: 'spiky', mage: 'long', barbarian: 'messy' };
  const top: Record<string, string> = { rogue: 'hoodie', knight: 'jacket', mage: 'labcoat', barbarian: 'tee' };
  const hat: Record<string, string> = { helmet: 'cap', wizard: 'beanie', horned: 'cat-ears' };
  const out: Record<string, unknown> = {
    hair: hair[String(old.head)] ?? 'short',
    top: old.head === 'rogue_hooded' ? 'hoodie' : top[String(old.body)] ?? 'hoodie',
    hat: hat[String(old.hat)] ?? 'none',
    glasses: old.prop === 'book' || old.prop === 'wand' ? 'round' : 'none',
    extra: old.cape && old.cape !== 'none' ? 'scarf' : 'none',
    size: old.size ?? 'normal',
  };
  if (typeof old.outfit === 'string' && HEX.test(old.outfit)) out.topColor = old.outfit;
  return out;
}

/** Check one look from the page or the file; throws with a plain message on anything off. Left-out parts take the defaults. */
export function parseLook(raw: unknown): Look {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('A look is an object.');
  let m = raw as Record<string, unknown>;
  if (!('hair' in m) && ('head' in m || 'outfit' in m)) m = migrateLook(m);
  // Glasses used to be an extra (one release); they are their own part now.
  if (m.extra === 'glasses') m = { ...m, extra: 'none', glasses: m.glasses ?? 'round' };
  const out = { ...DEFAULT_LOOK } as Record<string, unknown>;
  for (const k of Object.keys(LOOK_PARTS) as LookPart[]) {
    if (m[k] === undefined) continue;
    if (!(LOOK_PARTS[k] as readonly unknown[]).includes(m[k])) throw new Error(`${k} must be one of: ${LOOK_PARTS[k].join(', ')}.`);
    out[k] = m[k];
  }
  for (const k of LOOK_COLORS) {
    if (m[k] === undefined) continue;
    if (typeof m[k] !== 'string' || !HEX.test(m[k] as string)) throw new Error(`The ${k} colour must look like #4a7bff.`);
    out[k] = (m[k] as string).toLowerCase();
  }
  if (m.blush !== undefined) {
    if (typeof m.blush !== 'boolean') throw new Error('blush is true or false.');
    out.blush = m.blush;
  }
  return out as Look;
}

export function parseAgent(raw: unknown): string {
  const id = String(raw ?? '');
  if (!AGENT.test(id)) throw new Error('That is not an agent name.');
  return id;
}

/** The saved looks; a broken file or a broken entry is skipped, never thrown. */
export function loadLooks(): Looks {
  try {
    const f = looksFile();
    if (!existsSync(f)) return {};
    const raw = JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>;
    const out: Looks = {};
    for (const [id, look] of Object.entries(raw ?? {}).slice(0, MAX)) {
      try { out[parseAgent(id)] = parseLook(look); } catch { /* skip the one bad entry */ }
    }
    return out;
  } catch {
    return {};
  }
}

/** Save one agent's look, or with `look: null` go back to its default. Returns every saved look. */
export async function saveLook(agent: unknown, look: unknown): Promise<Looks> {
  const id = parseAgent(agent);
  const all = loadLooks();
  if (look === null) delete all[id];
  else {
    if (!(id in all) && Object.keys(all).length >= MAX) throw new Error(`At most ${MAX} looks are kept.`);
    all[id] = parseLook(look);
  }
  const f = looksFile();
  await mkdir(join(f, '..'), { recursive: true });
  await writeFile(f, JSON.stringify(all, null, 2) + '\n');
  return all;
}
