import { cpus, totalmem } from 'node:os';
import { capture, which } from '../core/exec.js';
import type { HarnessId } from '../core/types.js';

/**
 * The device pool: every linked machine reports what it has free, and parts that do not name a
 * machine go where there is room. This computer comes first (no code travels) until it is busy.
 */
export interface Resources {
  cores: number;
  /** Share of CPU in use just now, 0–100. */
  cpuPct: number;
  memGb: number;
  freeGb: number;
  gpu?: string;
}

const snapshot = () => cpus().reduce((t, c) => {
  const all = c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
  return { idle: t.idle + c.times.idle, all: t.all + all };
}, { idle: 0, all: 0 });

/** CPU use measured over a moment, the same way on every OS (Windows has no load average). */
export async function cpuPct(ms = 250): Promise<number> {
  const a = snapshot();
  await new Promise((r) => setTimeout(r, ms));
  const b = snapshot();
  const all = b.all - a.all;
  return all > 0 ? Math.round(100 * (1 - (b.idle - a.idle) / all)) : 0;
}

let gpu: Promise<string | undefined> | undefined;
async function findGpu(): Promise<string | undefined> {
  if (process.platform === 'darwin' && process.arch === 'arm64') return cpus()[0]?.model;
  if (!(await which('nvidia-smi'))) return undefined;
  const r = await capture('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader'], { timeoutMs: 3000 }).catch(() => undefined);
  return r?.code === 0 ? r.stdout.split('\n')[0]?.trim().slice(0, 80) || undefined : undefined;
}

/**
 * Memory a new program could have. On a Mac the OS's "free" number leaves out memory it would hand
 * back at once (caches, purgeable), so a healthy Mac looks full; memory_pressure counts it properly.
 */
export async function availableBytes(): Promise<number> {
  if (process.platform === 'darwin') {
    const r = await capture('memory_pressure', ['-Q'], { timeoutMs: 2000 }).catch(() => undefined);
    const pct = Number(r?.stdout.match(/free percentage:\s*(\d+)%/)?.[1]);
    if (pct >= 0 && pct <= 100) return (totalmem() * pct) / 100;
  }
  return process.availableMemory();
}

const gb = (n: number) => Math.round((n / 1024 ** 3) * 10) / 10;

export async function localResources(): Promise<Resources> {
  const [pct, g, free] = await Promise.all([cpuPct(), (gpu ??= findGpu()), availableBytes()]);
  return { cores: cpus().length, cpuPct: pct, memGb: gb(totalmem()), freeGb: gb(free), ...(g ? { gpu: g } : {}) };
}

export interface PoolNode {
  name: string;
  harnesses: HarnessId[];
  resources?: Resources;
  /** Parts already running there. */
  running: number;
}

/** Cores that are really free, after the parts we know are about to use them. A part takes about two. */
export function room(r: Resources, running: number): number {
  if (r.freeGb - running * 0.5 < 1) return 0;
  return Math.max(0, r.cores * (1 - r.cpuPct / 100) - running);
}

export function busy(local: Resources, running: number): boolean {
  return running > 0 && (local.cpuPct >= 70 || local.freeGb < 2 || room(local, running) < 2);
}

/** Where a part with no machine of its own should run; undefined means here. */
export function placePart(part: { harness?: HarnessId }, local: { resources: Resources; running: number }, nodes: PoolNode[]): string | undefined {
  if (!busy(local.resources, local.running)) return undefined;
  const here = room(local.resources, local.running);
  const best = nodes
    .filter((n) => n.resources && n.harnesses.length && (!part.harness || n.harnesses.includes(part.harness)))
    .map((n) => ({ n, room: room(n.resources!, n.running) }))
    .sort((a, b) => b.room - a.room)[0];
  return best && best.room >= 2 && best.room > here ? best.n.name : undefined;
}

export function resourceLine(r: Resources): string {
  return `${r.cores} cores (${r.cpuPct}% busy), ${r.freeGb} of ${r.memGb} GB memory free${r.gpu ? `, GPU ${r.gpu}` : ''}`;
}
