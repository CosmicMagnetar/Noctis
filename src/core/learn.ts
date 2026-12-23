import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { KaizenConfig } from './config.js';
import { kaizenHome } from './ledger.js';
import { logFile, type LogEntry, type PartFeatures } from './log.js';
import type { HarnessId, TaskKind } from './types.js';

/**
 * The learning router: Noctis learns which agent to start a part with from its own verified results.
 *
 * The cheapest approach the research supports: a k-nearest-neighbour estimate over part features
 * (a tuned kNN matches commercial routers), per agent, turned into an order by Thompson sampling,
 * mixed with a small uniform exploration (epsilon). Because the mix is known, the probability that
 * the chosen agent went first is exact, and it is logged with the part, so a later off-policy
 * evaluation (inverse propensity) stays honest. Learned routers save cost more than they add
 * accuracy, so the reward prices cost and tokens in, not only the pass.
 *
 * It only reorders the router's own candidates, after profiles and fuel, and only once a task kind
 * has `minRows` labelled rows. It never runs when the manager, the config or the person named an
 * agent. "learn": false in .kaizen/config.json turns it off.
 */

export interface LearnOptions {
  /** Labelled part rows of a task kind before the learner reorders that kind (default 30). */
  minRows: number;
  /** Neighbours per agent (default 15). */
  k: number;
  /** Share of choices made uniformly at random, so every agent keeps a known chance (default 0.05). */
  epsilon: number;
  /** US dollars at which a try's cost penalty is full (default 1). */
  costScale: number;
  /** Tokens at which a try's token penalty is full (default 200k). */
  tokenScale: number;
}

export type LearnConfig = boolean | Partial<Pick<LearnOptions, 'minRows' | 'k' | 'epsilon'>>;

export const DEFAULT_LEARN: LearnOptions = { minRows: 30, k: 15, epsilon: 0.05, costScale: 1, tokenScale: 200_000 };

export function learnOptions(config?: Pick<KaizenConfig, 'learn'>): LearnOptions | undefined {
  const l = config?.learn;
  if (l === false) return undefined;
  const o = typeof l === 'object' ? l : {};
  return {
    ...DEFAULT_LEARN,
    ...(o.minRows !== undefined ? { minRows: Math.max(1, Math.floor(o.minRows)) } : {}),
    ...(o.k !== undefined ? { k: Math.max(1, Math.floor(o.k)) } : {}),
    ...(o.epsilon !== undefined ? { epsilon: Math.min(1, Math.max(0, o.epsilon)) } : {}),
  };
}

type PartRow = Extract<LogEntry, { kind: 'part' }>;
type VerdictRow = Extract<LogEntry, { kind: 'verdict' }>;

/** One finished part joined with the person's verdict on its plan, if there was one. */
export interface LabelledPart extends PartRow {
  repo?: string;
  /** The plan was kept (true) or dropped (false); absent while undecided. */
  keep?: boolean;
  /** This part's work was merged on keep. */
  taken?: boolean;
}

/** One try: the unit the learner scores. */
export interface Example {
  kind: TaskKind;
  x: number[];
  harness: HarnessId;
  reward: number;
  passed: boolean;
  /** Set when the person decided the plan this try finished. */
  kept?: boolean;
  costUsd?: number;
  tokens?: number;
  limit: boolean;
}

/** What the learner did for one part: logged with the part row. */
export interface LearnChoice {
  active: boolean;
  /** Labelled rows of this task kind. */
  rows: number;
  order: HarnessId[];
  chosen?: HarnessId;
  /** Probability the chosen agent went first under this policy (epsilon mix included). */
  p?: number;
  epsilon?: number;
  explored?: boolean;
  scored?: Array<{ harness: HarnessId; n: number; mean: number; sd: number; p: number }>;
}

export interface AgentStats {
  harness: HarnessId;
  tries: number;
  passed: number;
  /** Wilson 95% interval of the pass rate. */
  passLow: number;
  passHigh: number;
  meanCostUsd?: number;
  meanTokens?: number;
  kept: number;
  dropped: number;
  limits: number;
  meanReward: number;
  rewardSe: number;
}

export interface KindStats {
  kind: TaskKind;
  rows: number;
  active: boolean;
  agents: AgentStats[];
}

const TERMINAL = new Set(['passed', 'failed', 'error', 'kept', 'dropped']);

/** Features as numbers on comparable scales. */
export function featureVector(f: PartFeatures): number[] {
  return [
    Math.log1p(Math.max(0, f.promptChars)) / Math.log(10_000),
    Math.min(f.files, 10) / 10,
    Math.min(f.dependsOn, 5) / 5,
    Math.min(f.skills, 5) / 5,
    f.node ? 1 : 0,
  ];
}

/**
 * The reward of one try, in about [-1, 1.5]: a verified pass earns 1, a failure costs 0.25, a usage
 * limit hit costs 0.25 (it says nothing about skill, but it stops the work). The try that settled the
 * part gains 0.5 when the person kept that work and loses 0.5 when they dropped passing work. Cost and
 * tokens take off up to 0.2 and 0.1.
 */
export function reward(t: PartRow['tries'][number], last: boolean, part: Pick<LabelledPart, 'keep' | 'taken'>, o: Pick<LearnOptions, 'costScale' | 'tokenScale'> = DEFAULT_LEARN): number {
  const passed = t.status === 'passed' && t.verified !== false;
  let r = t.limit ? -0.25 : passed ? 1 : -0.25;
  if (last && passed && part.keep !== undefined) r += part.keep && part.taken !== false ? 0.5 : -0.5;
  if (t.costUsd) r -= 0.2 * Math.min(1, t.costUsd / o.costScale);
  if (t.tokens) r -= 0.1 * Math.min(1, t.tokens / o.tokenScale);
  return r;
}

/** A part row counts as labelled when it finished and at least one try names its agent. */
export function isLabelled(p: PartRow): boolean {
  return TERMINAL.has(p.status) && !p.features.combine && p.tries.some((t) => t.harness);
}

/** Join part rows with the verdicts on their plans. Later verdicts win. */
export function joinRows(entries: LogEntry[], repo?: string): LabelledPart[] {
  const verdicts = new Map<string, VerdictRow>();
  for (const e of entries) if (e.kind === 'verdict' && e.planId) verdicts.set(e.planId, e);
  const out: LabelledPart[] = [];
  for (const e of entries) {
    if (e.kind !== 'part') continue;
    const v = verdicts.get(e.planId);
    const taken = v?.parts?.find((p) => p.id === e.partId)?.taken;
    out.push({ ...e, ...(repo ? { repo } : {}), ...(v ? { keep: v.keep } : {}), ...(taken !== undefined ? { taken } : {}) });
  }
  return out;
}

export function examplesOf(parts: LabelledPart[], o: Pick<LearnOptions, 'costScale' | 'tokenScale'> = DEFAULT_LEARN): Example[] {
  const out: Example[] = [];
  for (const p of parts) {
    if (!isLabelled(p)) continue;
    const x = featureVector(p.features);
    p.tries.forEach((t, i) => {
      if (!t.harness) return;
      const last = i === p.tries.length - 1;
      out.push({
        kind: p.features.taskKind as TaskKind, x, harness: t.harness, reward: reward(t, last, p, o),
        passed: t.status === 'passed' && t.verified !== false, limit: Boolean(t.limit),
        ...(last && p.keep !== undefined ? { kept: p.keep && p.taken !== false } : {}),
        ...(t.costUsd !== undefined ? { costUsd: t.costUsd } : {}), ...(t.tokens !== undefined ? { tokens: t.tokens } : {}),
      });
    });
  }
  return out;
}

/** A small seeded generator, for tests and for the Monte Carlo estimate of the probabilities. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(rng: () => number): number {
  const u = Math.max(rng(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

const dist = (a: number[], b: number[]) => Math.sqrt(a.reduce((s, v, i) => s + (v - (b[i] ?? 0)) ** 2, 0));

/** Neutral prior: one pseudo-try at reward 0.5 with a wide spread, so few tries mean wide doubt. */
const PRIOR = { n: 1, mean: 0.5, var: 0.5 };
const DRAWS = 2000;

export class Learner {
  private rowsByKind = new Map<string, number>();

  constructor(readonly examples: Example[], rows: Iterable<[string, number]>, readonly opts: LearnOptions = DEFAULT_LEARN, private rng: () => number = Math.random) {
    for (const [k, n] of rows) this.rowsByKind.set(k, n);
  }

  static fromParts(parts: LabelledPart[], opts: LearnOptions = DEFAULT_LEARN, rng?: () => number): Learner {
    const rows = new Map<string, number>();
    for (const p of parts) if (isLabelled(p)) rows.set(p.features.taskKind, (rows.get(p.features.taskKind) ?? 0) + 1);
    return new Learner(examplesOf(parts, opts), rows, opts, rng);
  }

  rows(kind: string): number {
    return this.rowsByKind.get(kind) ?? 0;
  }

  active(kind: string): boolean {
    return this.rows(kind) >= this.opts.minRows;
  }

  /** Posterior of one agent's reward near these features: the k nearest of its tries, with the prior. */
  estimate(kind: string, x: number[], harness: HarnessId): { n: number; mean: number; sd: number } {
    const near = this.examples.filter((e) => e.kind === kind && e.harness === harness).map((e) => ({ e, d: dist(e.x, x) })).sort((a, b) => a.d - b.d).slice(0, this.opts.k);
    const n = near.length;
    const sum = near.reduce((s, { e }) => s + e.reward, 0);
    const mean = (PRIOR.n * PRIOR.mean + sum) / (PRIOR.n + n);
    const ss = near.reduce((s, { e }) => s + (e.reward - mean) ** 2, 0) + PRIOR.n * PRIOR.var;
    const sd = Math.sqrt(ss / (PRIOR.n + n) / (PRIOR.n + n));
    return { n, mean, sd };
  }

  /**
   * Reorder `candidates` (already ranked by profiles and fuel) for one part. Below the row threshold
   * the order comes back unchanged and `active` is false.
   */
  choose(kind: TaskKind, features: PartFeatures, candidates: HarnessId[]): LearnChoice {
    const rows = this.rows(kind);
    if (!this.active(kind) || !candidates.length) return { active: false, rows, order: [...candidates] };
    const x = featureVector(features);
    const est = candidates.map((h) => ({ harness: h, ...this.estimate(kind, x, h) }));
    // P(first) under Thompson sampling, by Monte Carlo with its own seeded draws so the estimate does not use up the policy's randomness.
    const mc = seeded(hash(`${kind}|${x.join(',')}|${candidates.join(',')}`));
    const wins = new Array<number>(est.length).fill(0);
    for (let d = 0; d < DRAWS; d++) {
      let best = 0;
      let top = -Infinity;
      est.forEach((e, i) => {
        const v = e.mean + e.sd * gauss(mc);
        if (v > top) [top, best] = [v, i];
      });
      wins[best]!++;
    }
    const eps = candidates.length > 1 ? this.opts.epsilon : 0;
    const prob = wins.map((w) => eps / est.length + (1 - eps) * (w / DRAWS));
    let order: HarnessId[];
    const explored = this.rng() < eps;
    if (explored) {
      order = [...candidates];
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(this.rng() * (i + 1));
        [order[i], order[j]] = [order[j]!, order[i]!];
      }
    } else {
      order = est.map((e) => ({ h: e.harness, v: e.mean + e.sd * gauss(this.rng) })).sort((a, b) => b.v - a.v).map((s) => s.h);
    }
    const chosen = order[0]!;
    return {
      active: true, rows, order, chosen, p: round(prob[candidates.indexOf(chosen)]!), epsilon: eps, explored,
      scored: est.map((e, i) => ({ harness: e.harness, n: e.n, mean: round(e.mean), sd: round(e.sd), p: round(prob[i]!) })),
    };
  }

  /** What has been learned, per task kind and agent, with honest uncertainty. */
  stats(): KindStats[] {
    const kinds = [...new Set([...this.rowsByKind.keys(), ...this.examples.map((e) => e.kind)])].sort();
    return kinds.map((kind) => {
      const ex = this.examples.filter((e) => e.kind === kind);
      const agents = [...new Set(ex.map((e) => e.harness))].sort().map((harness): AgentStats => {
        const mine = ex.filter((e) => e.harness === harness);
        const passed = mine.filter((e) => e.passed).length;
        const [passLow, passHigh] = wilson(passed, mine.length);
        const costs = mine.flatMap((e) => (e.costUsd !== undefined ? [e.costUsd] : []));
        const toks = mine.flatMap((e) => (e.tokens !== undefined ? [e.tokens] : []));
        const r = mine.map((e) => e.reward);
        const mr = mean(r);
        return {
          harness, tries: mine.length, passed, passLow, passHigh,
          ...(costs.length ? { meanCostUsd: mean(costs) } : {}), ...(toks.length ? { meanTokens: mean(toks) } : {}),
          kept: mine.filter((e) => e.kept === true).length, dropped: mine.filter((e) => e.kept === false).length, limits: mine.filter((e) => e.limit).length,
          meanReward: mr, rewardSe: r.length > 1 ? Math.sqrt(r.reduce((s, v) => s + (v - mr) ** 2, 0) / (r.length - 1) / r.length) : NaN,
        };
      });
      return { kind: kind as TaskKind, rows: this.rows(kind), active: this.active(kind), agents };
    });
  }
}

const round = (n: number) => Math.round(n * 10_000) / 10_000;
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Wilson score interval at 95%: honest for small counts, unlike p ± 2·se. */
export function wilson(k: number, n: number, z = 1.96): [number, number] {
  if (!n) return [0, 1];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

// ---- the global index of repos with a manager log ----

export function indexFile(): string {
  // Test runs with fake agents must never land in, or learn from, the person's real index.
  if (process.env.NODE_TEST_CONTEXT && !process.env.KAIZEN_HOME) return join(tmpdir(), `kaizen-test-learn-${process.pid}.json`);
  return join(kaizenHome(), 'learn-repos.json');
}

async function readIndex(): Promise<string[]> {
  try {
    const v = JSON.parse(await readFile(indexFile(), 'utf8')) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Remember that this repo keeps a manager log, so the learner reads it from any repo. */
export async function noteRepo(repo: string): Promise<void> {
  try {
    const have = await readIndex();
    const r = resolve(repo);
    if (have.includes(r)) return;
    await mkdir(dirname(indexFile()), { recursive: true });
    await writeFile(indexFile(), JSON.stringify([...have, r], null, 2) + '\n');
  } catch {
    // the index must never break a plan
  }
}

/** Every labelled part across the indexed repos (and `extra` ones), verdicts joined. */
export async function loadParts(extra: string[] = []): Promise<LabelledPart[]> {
  const repos = [...new Set([...(await readIndex()), ...extra.map((r) => resolve(r))])];
  const out: LabelledPart[] = [];
  for (const repo of repos) {
    const file = logFile(repo);
    if (!existsSync(file)) continue;
    const entries: LogEntry[] = [];
    for (const line of (await readFile(file, 'utf8').catch(() => '')).split('\n')) {
      if (!line.trim()) continue;
      try {
        entries.push(JSON.parse(line) as LogEntry);
      } catch {
        // a torn last line from a crash: skip it
      }
    }
    out.push(...joinRows(entries, repo));
  }
  return out;
}

/** The learner for this config, or undefined when "learn": false. */
export async function loadLearner(config?: Pick<KaizenConfig, 'learn'>, extra: string[] = []): Promise<Learner | undefined> {
  const opts = learnOptions(config);
  if (!opts) return undefined;
  return Learner.fromParts(await loadParts(extra), opts);
}

/** What `noctis learn` prints. */
export function learnReport(l: Learner): string {
  const stats = l.stats();
  if (!stats.length) return `Nothing learned yet. Noctis learns from finished manager parts (.kaizen/manager-log.jsonl) and starts reordering agents for a task kind after ${l.opts.minRows} labelled parts of it.`;
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const lines: string[] = [];
  for (const k of stats) {
    lines.push(`${k.kind}: ${k.rows} labelled part${k.rows === 1 ? '' : 's'} · ${k.active ? 'learner reorders agents' : `rule router only (learns after ${l.opts.minRows})`}`);
    for (const a of k.agents) {
      const cost = a.meanCostUsd !== undefined ? ` · $${a.meanCostUsd.toFixed(3)}/try` : '';
      const tok = a.meanTokens !== undefined ? ` · ${Math.round(a.meanTokens).toLocaleString('en-US')} tok` : '';
      const verdicts = a.kept || a.dropped ? ` · kept ${a.kept}, dropped ${a.dropped}` : '';
      const lim = a.limits ? ` · ${a.limits} limit hit${a.limits > 1 ? 's' : ''}` : '';
      lines.push(`  ${a.harness.padEnd(9)} ${String(a.tries).padStart(4)} tries · pass ${pct(a.passed / a.tries)} (95% ${pct(a.passLow)}–${pct(a.passHigh)})${cost}${tok}${verdicts}${lim}`);
    }
  }
  lines.push('', 'Intervals are Wilson 95%. Overlapping intervals mean the data cannot yet tell those agents apart.');
  return lines.join('\n');
}

const words = (t: string) => new Set(t.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
function similarity(a: Set<string>, b: Set<string>): number {
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / Math.max(1, Math.min(a.size, b.size));
}

/**
 * The verified record Kai sees when it plans: per agent, how often its parts passed Noctis's own
 * check, what they cost and whether the person kept them; then the past parts most like this
 * request and how each went. Stats in context beat routing by reputation (Agent-as-a-Router: +15%
 * relative). It travels with the message, not the system prompt, so the prompt cache holds.
 */
export function routingHistory(parts: LabelledPart[], request: string, o: { similar?: number; minTries?: number } = {}): string {
  const done = parts.filter((p) => p.tries.length);
  if (!done.length) return '';
  const by = new Map<string, { tries: number; passed: number; cost: number; costN: number; kept: number; dropped: number }>();
  for (const p of done) for (const t of p.tries) {
    if (!t.harness || t.limit) continue;
    const a = by.get(t.harness) ?? { tries: 0, passed: 0, cost: 0, costN: 0, kept: 0, dropped: 0 };
    a.tries++;
    if (t.status === 'passed' || t.status === 'kept') a.passed++;
    if (typeof t.costUsd === 'number') { a.cost += t.costUsd; a.costN++; }
    by.set(t.harness, a);
  }
  for (const p of done) {
    const h = p.tries.at(-1)?.harness;
    const a = h ? by.get(h) : undefined;
    if (a && p.keep === true && p.taken !== false) a.kept++;
    if (a && p.keep === false) a.dropped++;
  }
  const min = o.minTries ?? 3;
  const agents = [...by].filter(([, a]) => a.tries >= min).sort((x, y) => y[1].passed / y[1].tries - x[1].passed / x[1].tries);
  const lines: string[] = [];
  if (agents.length) {
    lines.push('Verified record per agent (Noctis\'s own tests and reviews, not the agent\'s claim):');
    for (const [h, a] of agents) {
      const [lo, hi] = wilson(a.passed, a.tries);
      lines.push(`- ${h}: ${a.passed}/${a.tries} passed (${Math.round(lo * 100)}-${Math.round(hi * 100)}%)${a.costN ? `, about $${(a.cost / a.costN).toFixed(2)} a try` : ''}${a.kept || a.dropped ? `, the person kept ${a.kept} and dropped ${a.dropped}` : ''}`);
    }
  }
  const want = words(request);
  const near = done.filter((p) => p.title).map((p) => ({ p, s: similarity(want, words(p.title!)) })).filter((x) => x.s >= 0.34).sort((a, b) => b.s - a.s).slice(0, o.similar ?? 10);
  if (near.length) {
    lines.push('Most similar past parts and how they went:');
    for (const { p } of near) {
      const chain = p.tries.map((t) => `${t.harness ?? '?'} ${t.limit ? 'hit its limit' : t.status}`).join(' → ');
      lines.push(`- "${p.title}" (${p.features.taskKind}): ${chain}${p.keep === true ? ', kept' : p.keep === false ? ', dropped' : ''}`);
    }
  }
  return lines.length ? `${lines.join('\n')}\nPrefer agents with a strong record on similar work; give a new or untested agent a fair chance on small parts.` : '';
}
