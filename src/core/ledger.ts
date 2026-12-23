import { existsSync } from 'node:fs';
import { appendFile, mkdir, open, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { HarnessId, LimitHit, RateWindow, Usage } from './types.js';

/**
 * The fuel ledger: what each agent has spent, how full its plan's limit windows are and when it
 * last ran out. Global (limits belong to the account, not the repo) and local only. It holds
 * numbers and limit messages, never prompts or credentials.
 */
export type LedgerEntry =
  | { t: number; harness: HarnessId; kind: 'run'; usage: Usage }
  | { t: number; harness: HarnessId; kind: 'window'; primary?: RateWindow; secondary?: RateWindow }
  | { t: number; harness: HarnessId; kind: 'limit'; resetsAt?: number; text: string };

export type FuelState = 'ok' | 'low' | 'out' | 'unknown';

export interface Gauge {
  harness: HarnessId;
  state: FuelState;
  /** The fullest live window, 0–100, when known. */
  usedPct?: number;
  /** When the agent is usable again (out) or the fullest window resets. */
  resetsAt?: number;
  /** Why, in a few words: "weekly limit", "91% of 5h". */
  reason?: string;
  spent5h: Spend;
  spent7d: Spend;
}

export interface Spend { costUsd: number; tokens: number; runs: number }

const HOUR = 3_600_000;

/** Tokens a run used, as the ledger counts them: input plus output (cached reads are not new work). */
export function tokensOf(u: Partial<Usage> | undefined): number {
  return (u?.inputTokens ?? 0) + (u?.outputTokens ?? 0);
}

/** Two usages as one. The price stays unset when neither has one, so "no price" is not read as free. */
export function sumUsage(a: Usage | undefined, b: Usage): Usage {
  const cost = a?.costUsd === undefined && b.costUsd === undefined ? {} : { costUsd: (a?.costUsd ?? 0) + (b.costUsd ?? 0) };
  return { inputTokens: (a?.inputTokens ?? 0) + (b.inputTokens ?? 0), outputTokens: (a?.outputTokens ?? 0) + (b.outputTokens ?? 0), ...cost };
}

/** Where a token budget stands: ok below 80%, warn from 80%, out at 100%. */
export function budgetState(used: number, limit: number | undefined): 'ok' | 'warn' | 'out' {
  if (!limit || limit <= 0) return 'ok';
  return used >= limit ? 'out' : used >= limit * 0.8 ? 'warn' : 'ok';
}
const KEEP_MS = 8 * 24 * HOUR;
const COMPACT_BYTES = 1_000_000;

export function kaizenHome(): string {
  return process.env.KAIZEN_HOME || join(homedir(), '.kaizen');
}

export function ledgerFile(): string {
  // Test runs with fake agents must never land in the person's real ledger.
  if (process.env.NODE_TEST_CONTEXT && !process.env.KAIZEN_HOME) return join(tmpdir(), `kaizen-test-ledger-${process.pid}.jsonl`);
  return join(kaizenHome(), 'ledger.jsonl');
}

export async function record(entry: LedgerEntry, file = ledgerFile()): Promise<void> {
  try {
    await mkdir(dirname(file), { recursive: true });
    await appendFile(file, JSON.stringify(entry) + '\n');
    if ((await stat(file)).size > COMPACT_BYTES) await compact(file);
  } catch {
    // The ledger is advisory: a write failure must never fail a run.
  }
}

/** Record one finished run: its spend, any limit windows it reported and any limit it hit. */
export async function recordRun(harness: HarnessId, usage: Usage | undefined, limitHit: LimitHit | Omit<LimitHit, 'harness'> | undefined, file = ledgerFile(), now = Date.now()): Promise<void> {
  if (usage && (usage.costUsd || usage.inputTokens || usage.outputTokens)) {
    const { rateLimits: _, ...spend } = usage;
    await record({ t: now, harness, kind: 'run', usage: spend }, file);
  }
  if (usage?.rateLimits && (usage.rateLimits.primary || usage.rateLimits.secondary)) {
    await record({ t: now, harness, kind: 'window', ...usage.rateLimits }, file);
  }
  // At the run's end (not when the message came), so a later run, and only a later run, can clear it.
  if (limitHit) await record({ t: Math.max(limitHit.at ?? now, now), harness, kind: 'limit', resetsAt: limitHit.resetsAt, text: limitHit.text }, file);
}

export async function readLedger(file = ledgerFile(), now = Date.now()): Promise<LedgerEntry[]> {
  if (!existsSync(file)) return [];
  const out: LedgerEntry[] = [];
  for (const line of (await readFile(file, 'utf8')).split('\n')) {
    if (!line) continue;
    try {
      const e = JSON.parse(line) as LedgerEntry;
      if (e && typeof e.t === 'number' && now - e.t < KEEP_MS) out.push(e);
    } catch {
      // a torn last line from a crash; skip it
    }
  }
  return out;
}

async function compact(file: string): Promise<void> {
  const kept = await readLedger(file);
  await writeFile(file, kept.map((e) => JSON.stringify(e)).join('\n') + (kept.length ? '\n' : ''));
}

/** One agent's fuel, from the ledger alone. Pure, so it is unit-tested. */
export function gauge(harness: HarnessId, entries: LedgerEntry[], opts: { now?: number; lowPct?: number } = {}): Gauge {
  const now = opts.now ?? Date.now();
  const lowPct = opts.lowPct ?? 85;
  const mine = entries.filter((e) => e.harness === harness);
  const spend = (since: number): Spend => {
    const s: Spend = { costUsd: 0, tokens: 0, runs: 0 };
    for (const e of mine) {
      if (e.kind !== 'run' || e.t < since) continue;
      s.runs++;
      s.costUsd += e.usage.costUsd ?? 0;
      s.tokens += tokensOf(e.usage);
    }
    return s;
  };
  const g: Gauge = { harness, state: mine.length ? 'ok' : 'unknown', spent5h: spend(now - 5 * HOUR), spent7d: spend(now - 7 * 24 * HOUR) };

  // A limit hit counts until its reset passes; without a reset time, for an hour. A run recorded
  // after it (someone named the agent and it worked) means the agent is usable again.
  const hit = [...mine].reverse().find((e): e is Extract<LedgerEntry, { kind: 'limit' }> => e.kind === 'limit');
  const ranSince = hit && mine.some((e) => e.kind === 'run' && e.t > hit.t);
  if (hit && !ranSince && (hit.resetsAt ? hit.resetsAt > now : now - hit.t < HOUR)) {
    return { ...g, state: 'out', usedPct: 100, resetsAt: hit.resetsAt ?? hit.t + HOUR, reason: limitReason(hit.text) };
  }

  const sample = [...mine].reverse().find((e): e is Extract<LedgerEntry, { kind: 'window' }> => e.kind === 'window');
  if (!sample) return g;
  let worst: { w: RateWindow; name: string; score: number } | undefined;
  for (const [name, w] of [['5h', sample.primary], ['week', sample.secondary]] as const) {
    if (!w || (w.resetsAt && w.resetsAt <= now)) continue; // that window has rolled over since
    const score = w.status === 'out' ? 100 : w.usedPct ?? (w.status === 'warn' ? lowPct : 0);
    if (!worst || score > worst.score) worst = { w, name: w.windowMin ? windowName(w.windowMin) : name, score };
  }
  if (!worst) return g;
  const usedPct = worst.w.usedPct ?? (worst.w.status === 'out' ? 100 : undefined);
  const state: FuelState = worst.score >= 98 ? 'out' : worst.score >= lowPct ? 'low' : 'ok';
  const reason = usedPct !== undefined ? `${Math.round(usedPct)}% of ${worst.name}` : worst.w.status === 'warn' ? `near ${worst.name} limit` : undefined;
  return { ...g, state, usedPct, resetsAt: worst.w.resetsAt, reason };
}

export async function gauges(harnesses: HarnessId[], opts: { lowPct?: number; file?: string; probe?: boolean } = {}): Promise<Gauge[]> {
  if (opts.probe !== false && !process.env.NODE_TEST_CONTEXT) await probe(harnesses, opts.file);
  const entries = await readLedger(opts.file);
  return harnesses.map((h) => gauge(h, entries, { lowPct: opts.lowPct }));
}

/** "codex: low (91% of 5h, resets 14:20)". One line per agent for the manager's context. */
export function gaugeLine(g: Gauge, now = Date.now()): string {
  const bits = [g.reason, g.resetsAt && g.state !== 'ok' ? `resets ${when(g.resetsAt, now)}` : undefined].filter(Boolean);
  return `${g.harness}: ${g.state}${bits.length ? ` (${bits.join(', ')})` : ''}`;
}

export function when(t: number, now = Date.now()): string {
  const d = new Date(t);
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (t - now < 20 * HOUR) return time;
  return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${time}`;
}

function windowName(min: number): string {
  if (min >= 7 * 24 * 60) return 'week';
  if (min >= 24 * 60) return `${Math.round(min / 1440)}d`;
  return `${Math.round(min / 60)}h`;
}

function limitReason(text: string): string {
  const m = text.match(/\b(weekly|5-hour|five[ _]hour|seven[ _]day|session|usage) limit/i);
  if (m) return `${m[1]!.toLowerCase().replace(/[ _]/g, '-').replace('five-hour', '5-hour').replace('seven-day', 'weekly')} limit`;
  if (/quota|credit/i.test(text)) return 'out of credit';
  return 'limit reached';
}

// ---- Probes: read what the harnesses already wrote to disk, so the gauge is right before any run. ----

/** Adds fresh window samples from the harnesses' own local logs. Read-only; never fails. */
export async function probe(harnesses: HarnessId[], file = ledgerFile(), now = Date.now()): Promise<void> {
  const tasks: Promise<void>[] = [];
  if (harnesses.includes('codex')) tasks.push(probeCodex(file, now));
  if (harnesses.includes('claude')) tasks.push(probeClaude(file, now));
  await Promise.all(tasks.map((t) => t.catch(() => undefined)));
}

async function probeCodex(file: string, now: number): Promise<void> {
  const latest = await newestFile(join(homedir(), '.codex', 'sessions'), 4);
  if (!latest || now - latest.mtime > 7 * 24 * HOUR) return;
  const sample = parseCodexRateLimits(await tail(latest.path, 256_000));
  if (sample) await upsertWindow('codex', sample, latest.mtime, file);
}

/** Written by the Noctis mod's status line: Claude Code's own rate_limits payload, the only place it gives percentages. */
export function claudeStatuslineFile(): string {
  return join(kaizenHome(), 'claude-statusline.json');
}

/** Claude Code's status line `rate_limits` ({ five_hour, seven_day: { used_percentage, resets_at } }) as windows. */
export function parseClaudeStatusline(r: any): { primary?: RateWindow; secondary?: RateWindow } | undefined {
  const one = (w: any, windowMin: number): RateWindow | undefined =>
    w && typeof w.used_percentage === 'number' ? { usedPct: w.used_percentage, windowMin, resetsAt: typeof w.resets_at === 'number' ? w.resets_at * 1000 : undefined } : undefined;
  const primary = one(r?.five_hour, 300);
  const secondary = one(r?.seven_day, 7 * 24 * 60);
  return primary || secondary ? { primary, secondary } : undefined;
}

export async function probeClaudeStatusline(file: string, now: number, path = claudeStatuslineFile()): Promise<void> {
  if (!existsSync(path)) return;
  const saved = JSON.parse(await readFile(path, 'utf8')) as { t?: number; rate_limits?: unknown };
  const t = typeof saved.t === 'number' ? saved.t : (await stat(path)).mtimeMs;
  if (now - t > 7 * 24 * HOUR) return;
  const sample = parseClaudeStatusline(saved.rate_limits);
  if (sample) await upsertWindow('claude', sample, t, file);
}

async function probeClaude(file: string, now: number): Promise<void> {
  await probeClaudeStatusline(file, now).catch(() => undefined);
  const latest = await newestFile(join(homedir(), '.claude', 'projects'), 1);
  if (!latest || now - latest.mtime > 7 * 24 * HOUR) return;
  const hit = parseClaudeRateLimitInfo(await tail(latest.path, 256_000), now);
  if (hit) {
    const entries = await readLedger(file);
    if (!entries.some((e) => e.kind === 'limit' && e.harness === 'claude' && e.resetsAt === hit.resetsAt)) {
      await record({ t: latest.mtime, harness: 'claude', kind: 'limit', resetsAt: hit.resetsAt, text: hit.text }, file);
    }
  }
}

/** The last `rate_limits` object in Codex's session log text. */
export function parseCodexRateLimits(text: string): { primary?: RateWindow; secondary?: RateWindow } | undefined {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]!.includes('"rate_limits"')) continue;
    try {
      const found = findKey(JSON.parse(lines[i]!), 'rate_limits');
      if (found && typeof found === 'object') return codexWindows(found);
    } catch {
      // partial first line of the tail
    }
  }
  return undefined;
}

export function codexWindows(r: any): { primary?: RateWindow; secondary?: RateWindow } | undefined {
  const one = (w: any): RateWindow | undefined =>
    w && typeof w.used_percent === 'number'
      ? { usedPct: w.used_percent, windowMin: w.window_minutes, resetsAt: typeof w.resets_at === 'number' ? w.resets_at * 1000 : typeof w.resets_in_seconds === 'number' ? Date.now() + w.resets_in_seconds * 1000 : undefined }
      : undefined;
  const primary = one(r.primary);
  const secondary = one(r.secondary);
  return primary || secondary ? { primary, secondary } : undefined;
}

/** A live "rejected" rate_limit_info in Claude Code's transcript text: the person's own session ran out. */
export function parseClaudeRateLimitInfo(text: string, now = Date.now()): Omit<LimitHit, 'harness'> | undefined {
  const re = /"rate_limit_info":\{"status":"rejected","resetsAt":(\d{10})[^}]*?"rateLimitType":"(\w+)"/g;
  let last: RegExpExecArray | undefined;
  for (let m = re.exec(text); m; m = re.exec(text)) last = m;
  if (!last) return undefined;
  const resetsAt = Number(last[1]) * 1000;
  if (resetsAt <= now) return undefined;
  return { at: now, resetsAt, text: `${last[2]!.replace('_', '-')} limit reached` };
}

async function upsertWindow(harness: HarnessId, w: { primary?: RateWindow; secondary?: RateWindow }, t: number, file: string): Promise<void> {
  const entries = await readLedger(file);
  const last = [...entries].reverse().find((e) => e.kind === 'window' && e.harness === harness);
  if (last && last.t >= t) return; // a run already recorded something as new or newer
  await record({ t, harness, kind: 'window', ...w }, file);
}

function findKey(o: any, key: string, depth = 0): any {
  if (!o || typeof o !== 'object' || depth > 4) return undefined;
  if (key in o) return o[key];
  for (const v of Object.values(o)) {
    const f = findKey(v, key, depth + 1);
    if (f !== undefined) return f;
  }
  return undefined;
}

/** The most recently changed .jsonl file up to `depth` directories below `root`. */
async function newestFile(root: string, depth: number): Promise<{ path: string; mtime: number } | undefined> {
  if (!existsSync(root)) return undefined;
  let best: { path: string; mtime: number } | undefined;
  const walk = async (dir: string, left: number) => {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const p = join(dir, n);
      const s = await stat(p).catch(() => undefined);
      if (!s) continue;
      if (s.isDirectory() && left > 0) await walk(p, left - 1);
      else if (s.isFile() && n.endsWith('.jsonl') && (!best || s.mtimeMs > best.mtime)) best = { path: p, mtime: s.mtimeMs };
    }
  };
  await walk(root, depth);
  return best;
}

async function tail(path: string, bytes: number): Promise<string> {
  const fh = await open(path, 'r');
  try {
    const size = (await fh.stat()).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    return buf.toString('utf8');
  } finally {
    await fh.close();
  }
}
