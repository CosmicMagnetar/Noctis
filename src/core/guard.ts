import { existsSync, statSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { totalmem } from 'node:os';
import { join } from 'node:path';
import { availableBytes } from '../node/pool.js';
import { kaizenHome } from './ledger.js';

/**
 * Hardware awareness for a plan. Small machines get few agents at once and are protected from
 * running out of memory; big machines are not held back.
 *
 *   parallel  how many parts run at once: from the machine's memory unless manager.parallel says
 *   tight     free memory below max(1 GB, 10% up to 4 GB): no new part starts while one is running
 *   critical  free memory below max(0.5 GB, 5% up to 2 GB) twice in a row: the newest part is paused (stopped
 *             and put back in the queue), until one is left
 *   stop      `noctis stop` (or the Stop button) writes ~/.kaizen/STOP: every running part stops at once
 */

const GB = 1024 ** 3;

/** Parts at once for a machine with this much memory. An agent CLI with its tools takes 0.5–1.5 GB. */
export function parallelFor(totalBytes: number): number {
  const gb = totalBytes / GB;
  return gb <= 10 ? 2 : gb <= 20 ? 3 : gb <= 40 ? 4 : gb <= 80 ? 6 : 8;
}

/** The plan's limit: the person's setting wins (up to 16), otherwise the machine decides. */
export function parallelLimit(configured: number | string | undefined, totalBytes = totalmem()): number {
  // A hand-edited config may say "4", 2.5, 0 or nonsense: a number of parts, or the machine decides.
  const n = typeof configured === 'string' ? Number(configured) : configured;
  const wanted = n !== undefined && Number.isFinite(n) && n >= 1 ? Math.floor(n) : parallelFor(totalBytes);
  return Math.max(1, Math.min(wanted, 16));
}

/**
 * A plan with more parts than this machine runs at once, and no linked machine, waits in a queue:
 * say so once at the start and how to share the load. Undefined when nothing would wait.
 */
export function offloadHint(parts: number, limit: number, linked: number): string | undefined {
  if (linked > 0 || parts <= limit) return undefined;
  return `${parts} parts, this machine runs ${limit} at once, so ${parts - limit} wait. To run them sooner, link another computer (noctis link) or a hosted server (deploy/README.md).`;
}

export type Pressure = 'ok' | 'tight' | 'critical';

export function pressureOf(freeBytes: number, totalBytes: number): Pressure {
  // Relative thresholds, capped so a 128 GB machine with 6 GB free is not called critical.
  if (freeBytes < Math.max(0.5 * GB, Math.min(totalBytes * 0.05, 2 * GB))) return 'critical';
  if (freeBytes < Math.max(1 * GB, Math.min(totalBytes * 0.1, 4 * GB))) return 'tight';
  return 'ok';
}

export const stopFile = () => join(kaizenHome(), 'STOP');

/** Stop every running plan on this machine now. */
export async function requestStop(): Promise<void> {
  await mkdir(kaizenHome(), { recursive: true });
  await writeFile(stopFile(), new Date().toISOString() + '\n');
}

export async function clearStop(): Promise<void> {
  await rm(stopFile(), { force: true });
}

export interface Guard {
  /** Settles after the first memory reading. */
  readonly ready: Promise<void>;
  pressure: Pressure;
  /** Set once a stop was asked for after the plan started. */
  stopped: boolean;
  /** How many parts may run now, given the plan's limit and the pressure. */
  allowed(limit: number, running: number): boolean;
  close(): void;
}

export interface GuardOptions {
  intervalMs?: number;
  free?: () => Promise<number>;
  total?: number;
  onPressure?: (p: Pressure, freeGb: number) => void;
  onStop?: () => void;
  onCritical?: () => void;
}

export function startGuard(o: GuardOptions = {}): Guard {
  const since = Date.now();
  const total = o.total ?? totalmem();
  const free = o.free ?? availableBytes;
  let criticalRuns = 0;
  let sampling = false;
  let closed = false;
  const g: Omit<Guard, 'ready'> = {
    pressure: 'ok',
    stopped: false,
    allowed: (limit, running) => running < (g.pressure === 'ok' ? limit : 1) || (running === 0),
    close: () => { closed = true; clearInterval(timer); },
  };
  const tick = async () => {
    if (!g.stopped && existsSync(stopFile()) && statSync(stopFile()).mtimeMs >= since - 1000) {
      g.stopped = true;
      o.onStop?.();
    }
    // Keep polling STOP during slow probes, but never let stale samples lift a limit.
    if (sampling || closed) return;
    sampling = true;
    let bytes: number;
    try {
      bytes = await free();
    } catch {
      return; // A failed probe is not evidence that memory recovered.
    } finally {
      sampling = false;
    }
    if (closed || !Number.isFinite(bytes) || bytes < 0) return;
    const p = pressureOf(bytes, total);
    if (p !== g.pressure) o.onPressure?.(p, Math.round((bytes / GB) * 10) / 10);
    g.pressure = p;
    criticalRuns = p === 'critical' ? criticalRuns + 1 : 0;
    if (criticalRuns >= 2) {
      criticalRuns = 0;
      o.onCritical?.();
    }
  };
  const timer = setInterval(() => void tick(), o.intervalMs ?? 3000);
  timer.unref();
  return Object.assign(g, { ready: tick() });
}
