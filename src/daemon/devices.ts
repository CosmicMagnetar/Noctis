import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { kaizenHome } from '../core/ledger.js';
import type { PushSubscriptionJSON } from './push.js';

/**
 * Paired phones. `kaizen serve` (or the app) makes a one-time pairing code; the phone trades it
 * once for its own device token, which it keeps and sends as a bearer header. The hub stores only a
 * hash of each token, so `devices.json` leaking does not let anyone in. Revoking a device ends it.
 */

export interface Device {
  id: string;
  name: string;
  /** sha256 of the device token, hex. */
  hash: string;
  at: number;
  seen?: number;
  push?: PushSubscriptionJSON;
}

export type Caller = { kind: 'owner' } | { kind: 'device'; device: Device };

interface Pairing {
  hash: string;
  expires: number;
}

export const PAIR_TTL_MS = 5 * 60_000;
/** No 0/O, 1/I/L: easy to read off a screen and type on a phone. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_FAILURES = 20;

const devicesFile = () => join(kaizenHome(), 'devices.json');
const pairingFile = () => join(kaizenHome(), 'pairing.json');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return existsSync(file) ? (JSON.parse(await readFile(file, 'utf8')) as T) : fallback;
  } catch {
    return fallback;
  }
}

async function writeSecret(file: string, value: unknown): Promise<void> {
  await mkdir(kaizenHome(), { recursive: true, mode: 0o700 });
  await writeFile(file + '.tmp', JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  await rename(file + '.tmp', file);
  await chmod(file, 0o600).catch(() => undefined);
}

// Every change to the files goes through one queue, so two requests cannot lose each other's write.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => undefined);
  return next;
}

export const normaliseCode = (code: string) => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const formatCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

/** A new one-time code, valid for five minutes. Older codes stay valid until they expire. */
export function createPairing(ttlMs = PAIR_TTL_MS, now = Date.now()): Promise<{ code: string; expires: number }> {
  return serial(async () => {
    let code = '';
    for (let i = 0; i < 8; i++) code += ALPHABET[randomInt(ALPHABET.length)];
    const state = await readJson<{ codes: Pairing[]; failures?: number }>(pairingFile(), { codes: [] });
    const codes = state.codes.filter((c) => c.expires > now).slice(-4);
    codes.push({ hash: sha(code), expires: now + ttlMs });
    await writeSecret(pairingFile(), { codes, failures: state.failures ?? 0 });
    return { code, expires: now + ttlMs };
  });
}

/** Trade a pairing code for a device token. The code works once; too many wrong guesses void them all. */
export function claimPairing(code: string, name: string, now = Date.now()): Promise<{ id: string; token: string; name: string }> {
  return serial(async () => {
    const state = await readJson<{ codes: Pairing[]; failures?: number }>(pairingFile(), { codes: [] });
    const live = state.codes.filter((c) => c.expires > now);
    const want = sha(normaliseCode(code));
    const hit = live.find((c) => timingSafeEqual(Buffer.from(c.hash), Buffer.from(want)));
    if (!hit) {
      const failures = (state.failures ?? 0) + 1;
      await writeSecret(pairingFile(), failures >= MAX_FAILURES ? { codes: [], failures: 0 } : { codes: live, failures });
      throw Object.assign(new Error('That pairing code is wrong or has expired. Make a new one on your computer.'), { status: 403 });
    }
    await writeSecret(pairingFile(), { codes: live.filter((c) => c !== hit), failures: 0 });
    const token = randomBytes(32).toString('base64url');
    const device: Device = { id: `dev-${randomBytes(4).toString('hex')}`, name: cleanName(name), hash: sha(token), at: now };
    const all = await readJson<{ devices: Device[] }>(devicesFile(), { devices: [] });
    await writeSecret(devicesFile(), { devices: [...all.devices, device].slice(-50) });
    return { id: device.id, token, name: device.name };
  });
}

const cleanName = (n: string) => String(n ?? '').replace(/[^\p{L}\p{N} ._'-]/gu, '').trim().slice(0, 40) || 'Phone';

export async function listDevices(): Promise<Device[]> {
  return (await readJson<{ devices: Device[] }>(devicesFile(), { devices: [] })).devices;
}

/** What a page or the CLI may see: no hashes, no push keys. */
export const publicDevice = (d: Device) => ({ id: d.id, name: d.name, at: d.at, seen: d.seen ?? null, push: Boolean(d.push) });

export function revokeDevice(id: string): Promise<boolean> {
  return serial(async () => {
    const all = await listDevices();
    const keep = all.filter((d) => d.id !== id);
    if (keep.length === all.length) return false;
    await writeSecret(devicesFile(), { devices: keep });
    return true;
  });
}

export function updateDevice(id: string, patch: Partial<Pick<Device, 'push' | 'seen'>>): Promise<void> {
  return serial(async () => {
    const all = await listDevices();
    const d = all.find((x) => x.id === id);
    if (!d) return;
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete (d as unknown as Record<string, unknown>)[k];
      else (d as unknown as Record<string, unknown>)[k] = v;
    }
    await writeSecret(devicesFile(), { devices: all });
  });
}

export async function deviceFor(token: string): Promise<Device | undefined> {
  if (!token || token.length > 200) return undefined;
  const want = Buffer.from(sha(token));
  const d = (await listDevices()).find((x) => timingSafeEqual(Buffer.from(x.hash), want));
  if (d && (!d.seen || Date.now() - d.seen > 60_000)) void updateDevice(d.id, { seen: Date.now() }).catch(() => undefined);
  return d;
}

/** The serve token (the owner) or a paired device's token, from the bearer header only. */
export async function authorise(req: IncomingMessage, serveToken: string): Promise<Caller | undefined> {
  const got = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim();
  const a = Buffer.from(got), b = Buffer.from(serveToken);
  if (a.length === b.length && timingSafeEqual(a, b)) return { kind: 'owner' };
  const device = await deviceFor(got);
  return device ? { kind: 'device', device } : undefined;
}
