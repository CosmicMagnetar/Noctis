import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { packageRoot, resultsDir } from './bench.js';
import { classifyDecision, costOf, decide, difficultyDecision, learnThresholds, routeDecision, tally, type Decision, type Policy, type Record_, type Rung, type Thresholds } from './cascade.js';
import { seeded } from './learn.js';
import { classify } from './router.js';
import { difficulty, type Tier } from './tiers.js';

/**
 * Small-only vs big-only vs adaptive, on the decisions Ellery actually asks a model for (task kind,
 * local-or-cloud, difficulty), against hand labels in bench/decisions/decisions.json.
 *
 * Simulated mode (default) uses stand-in models with stated accuracies, so the numbers show what the
 * cascade does with a model of that quality, not how good any real model is. Errors are correlated
 * (a wrong answer is usually the same wrong answer), as they are in real models, which is what makes
 * plain voting weaker than it looks. Live mode (--small/--big URLs) runs real servers.
 */

export interface LabelledTask { task: string; classify: string; route: string; difficulty: Tier }
export type Strategy = 'small-only' | 'small-vote' | 'big-only' | 'adaptive' | 'adaptive-learned';
export const STRATEGIES: Strategy[] = ['small-only', 'small-vote', 'big-only', 'adaptive', 'adaptive-learned'];

export interface SimModel { id: string; accuracy: Record<Tier, number>; price: Rung['price']; msPerCall: number; local?: boolean }

/** Defaults: a 0.5–4B local model and a frontier cloud model, roughly as reported for these jobs. */
export const SIM_SMALL: SimModel = { id: 'small-sim', accuracy: { light: 0.92, medium: 0.78, hard: 0.55 }, price: { input: 0, output: 0 }, msPerCall: 250, local: true };
export const SIM_BIG: SimModel = { id: 'big-sim', accuracy: { light: 0.99, medium: 0.97, hard: 0.93 }, price: { input: 3, output: 15 }, msPerCall: 1200 };

export interface Row { strategy: Strategy; seed: number; decisions: number; correct: number; costUsd: number; calls: number; bigCalls: number; ms: number }
export interface Summary { strategy: Strategy; accuracy: number; accuracySd: number; costPer1k: number; callsPer: number; bigShare: number; msPer: number }

export async function loadDecisions(file = join(packageRoot(), 'bench', 'decisions', 'decisions.json')): Promise<LabelledTask[]> {
  return JSON.parse(await readFile(file, 'utf8')) as LabelledTask[];
}

function hash(s: string): number {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

interface Item { d: Decision; truth: string; labels: string[]; level: Tier; id: string }

export function itemsOf(tasks: LabelledTask[]): Item[] {
  const out: Item[] = [];
  for (const t of tasks) {
    // Hard work is skipped past the small rung by the same rules Ellery routes with.
    const rules = difficulty(t.task, classify(t.task)).tier;
    out.push({ id: `${t.task}#classify`, d: classifyDecision(t.task, rules), truth: t.classify, labels: ['review', 'debug', 'implement', 'mechanical', 'explain', 'plan'], level: t.difficulty });
    out.push({ id: `${t.task}#route`, d: routeDecision(t.task, rules), truth: t.route, labels: ['local', 'cloud'], level: t.difficulty });
    out.push({ id: `${t.task}#difficulty`, d: difficultyDecision(t.task), truth: t.difficulty, labels: ['light', 'medium', 'hard'], level: t.difficulty });
  }
  return out;
}

/** A stand-in model that knows the label and is right with its accuracy for the item's difficulty. Wrong answers favour one "trap" label per item. */
export function simRung(m: SimModel, current: () => Item, rnd: () => number, clock: { ms: number; big: number }): Rung {
  return {
    id: m.id,
    price: m.price,
    local: m.local,
    async complete(req) {
      const it = current();
      clock.ms += m.msPerCall;
      if (!m.local) clock.big++;
      const wrong = it.labels.filter((l) => l !== it.truth);
      const trap = wrong[hash(`${it.id}`) % wrong.length]!;
      const right = rnd() < m.accuracy[it.level];
      const text = right ? it.truth : rnd() < 0.7 ? trap : wrong[Math.floor(rnd() * wrong.length)]!;
      const input = Math.ceil(req.messages.reduce((a, x) => a + x.content.length, 0) / 4);
      return { text, usage: { inputTokens: input, outputTokens: 2 }, ms: m.msPerCall };
    },
  };
}

async function runStrategy(s: Strategy, items: Item[], ladder: Rung[], at: { item?: Item }, clock: { ms: number; big: number }, o: { rnd: () => number; thresholds?: Thresholds; policy?: Partial<Policy>; onRecords?: (r: Record_[]) => void }): Promise<Omit<Row, 'strategy' | 'seed'>> {
  const [small, big] = [ladder[0]!, ladder.at(-1)!];
  let correct = 0;
  let costUsd = 0;
  let calls = 0;
  clock.ms = 0;
  clock.big = 0;
  for (const it of items) {
    at.item = it;
    let answer: string | undefined;
    if (s === 'small-only' || s === 'big-only') {
      const r = s === 'small-only' ? small : big;
      const c = await r.complete({ messages: it.d.messages, temperature: 0, maxTokens: 8 });
      answer = it.d.normalize(c.text);
      costUsd += c.costUsd ?? costOf(r, c.usage);
      calls++;
    } else if (s === 'small-vote') {
      const votes: Array<string | undefined> = [];
      for (let v = 0; v < 3; v++) {
        const c = await small.complete({ messages: it.d.messages, temperature: 0.7, maxTokens: 8 });
        votes.push(it.d.normalize(c.text));
        costUsd += c.costUsd ?? costOf(small, c.usage);
        calls++;
      }
      answer = tally(votes).answer;
    } else {
      const out = await decide(it.d, ladder, { random: o.rnd, thresholds: o.thresholds, policy: { logprobs: false, ...o.policy }, onRecords: o.onRecords });
      answer = out.answer;
      costUsd += out.costUsd;
      calls += out.calls;
    }
    correct += Number(answer === it.truth);
  }
  return { decisions: items.length, correct, costUsd, calls, bigCalls: clock.big, ms: clock.ms };
}

export interface CascadeBenchOptions { seeds?: number; small?: SimModel; big?: SimModel; live?: { small: Rung; big: Rung }; tasks?: LabelledTask[] }

export async function runCascadeBench(o: CascadeBenchOptions = {}): Promise<{ rows: Row[]; summary: Summary[]; thresholds: Thresholds[]; mode: 'simulated' | 'live'; models: { small: string; big: string } }> {
  const tasks = o.tasks ?? (await loadDecisions());
  const seeds = o.live ? 1 : o.seeds ?? 5;
  if (!Number.isSafeInteger(seeds) || seeds < 1) throw new Error('Cascade benchmark --k needs a positive integer.');
  if (!tasks.length) throw new Error('Cascade benchmark needs at least one labelled task.');
  const rows: Row[] = [];
  const learnedAll: Thresholds[] = [];
  for (let seed = 1; seed <= seeds; seed++) {
    const rnd = seeded(seed * 7919);
    const at: { item?: Item } = {};
    const clock = { ms: 0, big: 0 };
    const all = itemsOf(tasks);
    let ladder: Rung[];
    if (o.live) {
      // Real servers: count big calls and time from the wrapper.
      const wrap = (r: Rung, isBig: boolean): Rung => ({ ...r, async complete(req) { const c = await r.complete(req); clock.ms += c.ms; if (isBig) clock.big++; return c; } });
      ladder = [wrap(o.live.small, false), wrap(o.live.big, true)];
    } else ladder = [simRung(o.small ?? SIM_SMALL, () => at.item!, rnd, clock), simRung(o.big ?? SIM_BIG, () => at.item!, rnd, clock)];
    const items = all;
    for (const s of STRATEGIES) {
      if (s !== 'adaptive-learned') {
        rows.push({ strategy: s, seed, ...(await runStrategy(s, items, ladder, at, clock, { rnd })) });
        continue;
      }
      // Two folds by task: learn thresholds on one half's history, measure on the other half.
      const half = Math.floor(tasks.length / 2) * 3;
      const folds = [[items.slice(0, half), items.slice(half)], [items.slice(half), items.slice(0, half)]] as const;
      const parts: Array<Omit<Row, 'strategy' | 'seed'>> = [];
      for (const [train, test] of folds) {
        const history: Record_[] = [];
        // Training is a warm-up standing in for earlier use (three passes over the other half, 30% audited);
        // only the held-out half is scored, and it still pays for its 10% audits.
        for (let pass = 0; pass < 3; pass++) await runStrategy('adaptive', train, ladder, at, clock, { rnd, policy: { auditRate: 0.3 }, onRecords: (r) => history.push(...r) });
        const thresholds = learnThresholds(history, { target: 0.9, minHistory: 15 });
        if (seed === 1) learnedAll.push(thresholds);
        const e = await runStrategy('adaptive', test, ladder, at, clock, { rnd, thresholds });
        parts.push(e);
      }
      rows.push({ strategy: s, seed, ...parts.reduce((a, b) => ({ decisions: a.decisions + b.decisions, correct: a.correct + b.correct, costUsd: a.costUsd + b.costUsd, calls: a.calls + b.calls, bigCalls: a.bigCalls + b.bigCalls, ms: a.ms + b.ms })) });
    }
  }
  return { rows, summary: summarizeRows(rows), thresholds: learnedAll, mode: o.live ? 'live' : 'simulated', models: { small: o.live?.small.id ?? (o.small ?? SIM_SMALL).id, big: o.live?.big.id ?? (o.big ?? SIM_BIG).id } };
}

export function summarizeRows(rows: Row[]): Summary[] {
  return STRATEGIES.flatMap((s) => {
    const rs = rows.filter((r) => r.strategy === s);
    if (!rs.length) return [];
    const accs = rs.map((r) => r.correct / r.decisions);
    const mean = accs.reduce((a, b) => a + b, 0) / accs.length;
    const sd = Math.sqrt(accs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, accs.length - 1));
    const n = rs.reduce((a, r) => a + r.decisions, 0);
    return [{
      strategy: s, accuracy: mean, accuracySd: rs.length > 1 ? sd : 0,
      costPer1k: (rs.reduce((a, r) => a + r.costUsd, 0) / n) * 1000,
      callsPer: rs.reduce((a, r) => a + r.calls, 0) / n,
      bigShare: rs.reduce((a, r) => a + r.bigCalls, 0) / n,
      msPer: rs.reduce((a, r) => a + r.ms, 0) / n,
    }];
  });
}

export function cascadeReport(r: Awaited<ReturnType<typeof runCascadeBench>>): string {
  const lines = [
    `Cascade benchmark (${r.mode}): small ${r.models.small}, big ${r.models.big}; ${r.rows[0]?.decisions ?? 0} decisions × ${new Set(r.rows.map((x) => x.seed)).size} seed(s)`,
    '',
    '| strategy | accuracy | $ per 1k decisions | calls per decision | big-model calls per decision | latency per decision |',
    '|---|---|---|---|---|---|',
    ...r.summary.map((s) => `| ${s.strategy} | ${(s.accuracy * 100).toFixed(1)}%${s.accuracySd ? ` ± ${(s.accuracySd * 100).toFixed(1)}` : ''} | ${s.costPer1k.toFixed(3)} | ${s.callsPer.toFixed(2)} | ${s.bigShare.toFixed(2)} | ${Math.round(s.msPer)} ms |`),
  ];
  if (r.mode === 'simulated') lines.push('', 'Simulated models: accuracy and price are inputs, so these numbers show how each strategy uses a model of that quality, not how good a real model is. Latency is summed per call (votes run one after another).');
  if (r.thresholds.length) lines.push('', `Learned thresholds (per fold): ${r.thresholds.map((t) => Object.entries(t).filter(([k]) => k.includes('/')).map(([k, v]) => `${k.split('@')[0]} ${v > 1 ? 'never' : v.toFixed(2)}`).join(', ') || 'none yet').join(' | ')}`);
  return lines.join('\n');
}

export async function saveCascadeReport(r: Awaited<ReturnType<typeof runCascadeBench>>, dir = resultsDir()): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = join(dir, `cascade-${r.mode}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  await writeFile(file, JSON.stringify(r, null, 2) + '\n');
  return file;
}
