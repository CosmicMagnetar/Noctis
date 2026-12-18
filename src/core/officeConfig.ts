import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * How the 3D office room looks (ui/office3d.js): a theme, the time of day outside the windows,
 * the room size, and optional colours over the theme's own. Kept in ~/.kaizen/office.json, next
 * to looks.json and mascot.json; with no file, a cozy medium room that follows the app appearance.
 */

export const OFFICE_CHOICES = {
  theme: ['cozy', 'studio', 'loft', 'garden'],
  time: ['appearance', 'auto', 'day', 'sunset', 'night'],
  size: ['small', 'medium', 'large'],
} as const;

export interface OfficeConfig {
  theme: (typeof OFFICE_CHOICES.theme)[number];
  time: (typeof OFFICE_CHOICES.time)[number];
  size: (typeof OFFICE_CHOICES.size)[number];
  colors: { floor?: string; wall?: string; accent?: string };
}

export const DEFAULT_OFFICE: OfficeConfig = { theme: 'cozy', time: 'appearance', size: 'medium', colors: {} };

const HEX = /^#[0-9a-f]{6}$/i;

export function officeFile(): string {
  return join(process.env.KAIZEN_HOME ?? join(homedir(), '.kaizen'), 'office.json');
}

/** Check a room setting from the page or the file; throws with a plain message on anything off. */
export function parseOffice(raw: unknown): OfficeConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Office settings are an object.');
  const m = raw as Record<string, unknown>;
  const pick = <K extends keyof typeof OFFICE_CHOICES>(k: K): OfficeConfig[K] => {
    const v = m[k] ?? DEFAULT_OFFICE[k];
    if (!(OFFICE_CHOICES[k] as readonly unknown[]).includes(v)) throw new Error(`${k} must be one of: ${OFFICE_CHOICES[k].join(', ')}.`);
    return v as OfficeConfig[K];
  };
  const colors: OfficeConfig['colors'] = {};
  const c = m.colors;
  if (c !== undefined && (typeof c !== 'object' || c === null || Array.isArray(c))) throw new Error('colors is an object.');
  for (const k of ['floor', 'wall', 'accent'] as const) {
    const v = (c as Record<string, unknown> | undefined)?.[k];
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string' || !HEX.test(v)) throw new Error(`The ${k} colour must look like #4a7bff.`);
    colors[k] = v.toLowerCase();
  }
  return { theme: pick('theme'), time: pick('time'), size: pick('size'), colors };
}

/** The saved room, or the default. Never throws. */
export function loadOffice(): OfficeConfig {
  try {
    const f = officeFile();
    return existsSync(f) ? parseOffice(JSON.parse(readFileSync(f, 'utf8'))) : DEFAULT_OFFICE;
  } catch {
    return DEFAULT_OFFICE;
  }
}

/** Save the room; `null` goes back to the default. */
export async function saveOffice(raw: unknown): Promise<OfficeConfig> {
  const f = officeFile();
  if (raw === null) {
    await rm(f, { force: true });
    return DEFAULT_OFFICE;
  }
  const o = parseOffice(raw);
  await mkdir(join(f, '..'), { recursive: true });
  await writeFile(f, JSON.stringify(o, null, 2) + '\n');
  return o;
}
