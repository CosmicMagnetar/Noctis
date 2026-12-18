import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { availableHarnesses } from '../adapters/index.js';
import { pickBackends, type Backend } from './chat.js';
import { loadConfig } from './config.js';
import { loadLearner, type Learner } from './learn.js';
import { detectLimit } from './limits.js';
import { managerBrain, openAiBackend } from './manager.js';
import { brainTokens } from './tokens.js';
import { backendFor, resolveModel } from './providers.js';
import { orchestrate } from './orchestrate.js';
import { loadProfiles } from './profiles.js';
import { route } from './router.js';
import { executeRun } from './run.js';
import type { HarnessId, TaskKind } from './types.js';

/**
 * `kaizen bench`: does Ellery's routing help, measured against rerun noise?
 *
 * A small suite of self-contained repo tasks (bench/tasks/<name>/: seed/, task.json with a prompt and
 * a verify command) runs k times (default 3) under each configuration: every installed agent on its
 * own, Ellery's manager with the rule router, and the manager with the learning router. Each trial
 * starts from a fresh git copy of the seed. Swapping one harness for another moves pass rate by about
 * 2 to 5 points, which is rerun noise, so every difference in the report sits next to its noise floor.
 * Real runs spend the person's usage: the command states how many agent runs to expect and asks first.
 */

const run = promisify(execFile);

export interface BenchTask {
  name: string;
  seed: string;
  prompt: string;
  verify: string;
  kind: TaskKind;
  /** bench/tasks/<name>/held-out/: tests the agent never sees, copied over its result at grading time. */
  heldOut?: string;
  /** The command that runs the held-out tests; defaults to verify. */
  heldOutVerify?: string;
}

export type BenchMode = 'single' | 'manager' | 'learned';

export interface BenchConfig {
  id: string;
  label: string;
  mode: BenchMode;
  harness?: HarnessId;
}

export interface Trial {
  task: string;
  config: string;
  trial: number;
  passed: boolean;
  costUsd: number;
  tokens: number;
  ms: number;
  /** Agent runs this trial used (retries included). */
  runs: number;
  harness?: string;
  note?: string;
  /** The held-out tests' verdict on a run that passed its visible tests; absent when the task has none. */
  heldOut?: boolean;
  /** An agent or the manager's model hit a usage limit: the trial measured the limit, not the agent, and is left out of pass rates. */
  limited?: boolean;
  /** When the limit resets, if known (epoch ms). */
  resetsAt?: number;
}

export interface BenchResult {
  startedAt: string;
  endedAt: string;
  dryRun: boolean;
  k: number;
  retries: number;
  tasks: string[];
  configs: BenchConfig[];
  trials: Trial[];
  /** The run stopped early because a usage limit ran out; the trials after it never ran. */
  stopped?: { reason: string; resetsAt?: number };
  /** Labelled rows the learner had per task kind, and its threshold. */
  learner: { rows: Record<string, number>; minRows: number } | null;
}

/** The package folder: dist/src/core/bench.js sits three levels below it. */
export function packageRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
}

export const tasksDir = () => join(packageRoot(), 'bench', 'tasks');
/** Small real products built from a brief in an empty project, graded by hidden acceptance tests. */
export const buildsDir = () => join(packageRoot(), 'bench', 'builds');
/** KAIZEN_BENCH_RESULTS moves reports elsewhere (tests use it to keep the package folder clean). */
export const resultsDir = () => process.env.KAIZEN_BENCH_RESULTS || join(packageRoot(), 'bench', 'results');
export const standInBin = () => join(packageRoot(), 'test', 'fixtures', 'bin');

const KINDS: TaskKind[] = ['plan', 'implement', 'debug', 'mechanical', 'review', 'explain'];

export async function loadTasks(dir = tasksDir(), only?: string[]): Promise<BenchTask[]> {
  if (!existsSync(dir)) throw new Error(`No bench tasks at ${dir}.`);
  const out: BenchTask[] = [];
  for (const name of (await readdir(dir)).sort()) {
    const file = join(dir, name, 'task.json');
    if (!existsSync(file) || (only?.length && !only.includes(name))) continue;
    const t = JSON.parse(await readFile(file, 'utf8')) as Partial<BenchTask>;
    if (!t.prompt || !t.verify) throw new Error(`${file} needs "prompt" and "verify".`);
    const heldOut = join(dir, name, 'held-out');
    out.push({
      name, seed: join(dir, name, 'seed'), prompt: t.prompt, verify: t.verify, kind: KINDS.includes(t.kind as TaskKind) ? (t.kind as TaskKind) : 'implement',
      ...(existsSync(heldOut) ? { heldOut, heldOutVerify: t.heldOutVerify ?? t.verify } : {}),
    });
  }
  if (only?.length) for (const n of only) if (!out.some((t) => t.name === n)) throw new Error(`No bench task "${n}" in ${dir}.`);
  if (!out.length) throw new Error(`No bench tasks in ${dir}.`);
  return out;
}

/** Each installed agent alone, then Ellery's manager with the rule router and with the learning router. */
export function benchConfigs(available: Iterable<HarnessId>): BenchConfig[] {
  return [
    ...[...available].sort().map((h): BenchConfig => ({ id: `single:${h}`, label: `${h} alone`, mode: 'single', harness: h })),
    { id: 'kaizen', label: 'Ellery (rule router)', mode: 'manager' },
    { id: 'kaizen+learn', label: 'Ellery (learning router)', mode: 'learned' },
  ];
}

/** Agent runs a bench will start: exactly `runs` when nothing fails, at most `upTo` with every manager retry. */
export function expectedRuns(tasks: number, configs: BenchConfig[], k: number, retries: number): { runs: number; upTo: number } {
  const singles = configs.filter((c) => c.mode === 'single').length;
  const managed = configs.length - singles;
  return { runs: tasks * k * configs.length, upTo: tasks * k * (singles + managed * (1 + retries)) };
}

async function seedRepo(task: BenchTask, retries: number, extra: Record<string, unknown> = {}): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), `kz-bench-${task.name}-`));
  await cp(task.seed, repo, { recursive: true });
  await writeFile(join(repo, '.gitignore'), '.kaizen/\nnode_modules/\n');
  const git = (...a: string[]) => run('git', a, { cwd: repo });
  await git('init', '-q');
  await git('config', 'user.email', 'bench@kaizen.local');
  await git('config', 'user.name', 'Ellery bench');
  await git('add', '-A');
  await git('commit', '-qm', 'seed');
  await mkdir(join(repo, '.kaizen'), { recursive: true });
  // log: false keeps throwaway bench repos out of the learner's index and training data.
  await writeFile(join(repo, '.kaizen', 'config.json'), JSON.stringify({ verify: task.verify, manager: { approve: 'auto', log: false, retries }, learn: false, ...extra }, null, 2));
  return repo;
}

/**
 * Grade a passed run again where the agent cannot reach: check its branch out on its own, put back the
 * seed's own tests (so editing or deleting them gains nothing), copy in the held-out tests the agent
 * never saw, if the task has any, and run them.
 */
/** Seed files that are tests: restored from the seed before grading, so editing them gains nothing. */
const VISIBLE_TEST = /(^|[\\/])(tests?[\\/].+\.[cm]?[jt]s|[^\\/]+\.(test|spec)\.[cm]?[jt]s|test_[^\\/]+\.py|[^\\/]+_test\.(py|go))$/;

export async function heldOutPasses(repo: string, branch: string | undefined, task: BenchTask): Promise<boolean | undefined> {
  if (!branch) return undefined;
  const dir = await mkdtemp(join(tmpdir(), `kz-heldout-${task.name}-`));
  const git = (...a: string[]) => run('git', a, { cwd: repo });
  await rm(dir, { recursive: true, force: true });
  await git('worktree', 'add', '-q', '--detach', dir, branch);
  try {
    for (const f of await readdir(task.seed, { recursive: true })) {
      if (VISIBLE_TEST.test(f)) await cp(join(task.seed, f), join(dir, f), { force: true });
    }
    if (task.heldOut) await cp(task.heldOut, dir, { recursive: true, force: true });
    // Only the tests' own verdict counts; a setup failure above throws and shows as a trial error.
    return await run('sh', ['-c', task.heldOutVerify ?? task.verify], { cwd: dir, timeout: 300_000, maxBuffer: 8 << 20 }).then(() => true, () => false);
  } finally {
    await git('worktree', 'remove', '--force', dir).catch(() => rm(dir, { recursive: true, force: true }).catch(() => undefined));
  }
}

export interface BenchOptions {
  tasks: BenchTask[];
  configs: BenchConfig[];
  k: number;
  retries: number;
  dryRun: boolean;
  available: Set<HarnessId>;
  /** The manager's model; needed for the manager configurations (re-planning failed parts). */
  brain?: Backend;
  learner?: Learner;
  /** Merged into every trial repo's .kaizen/config.json (open-model runs set agent models here). */
  repoConfig?: Record<string, unknown>;
  onTrial?: (t: Trial, done: number, total: number) => void;
  signal?: AbortSignal;
  /** Replaces the real trial (tests). */
  runTrial?: (task: BenchTask, cfg: BenchConfig, trial: number, o: BenchOptions) => Promise<Trial>;
}

const HELD_OUT_FAILED = 'passed its own verify, failed the hidden grading';

/** A trial that ran into a usage limit: it says nothing about the agent, so it is counted apart. */
function limitedTrial(base: Pick<Trial, 'task' | 'config' | 'trial'>, t0: number, runs: number, text: string, resetsAt?: number, harness?: string): Trial {
  return { ...base, passed: false, costUsd: 0, tokens: 0, ms: Date.now() - t0, runs, ...(harness ? { harness } : {}), note: `usage limit: ${text.slice(0, 110)}`, limited: true, ...(resetsAt ? { resetsAt } : {}) };
}

/**
 * A managed part that failed because something ran out: an attempt the orchestrator recorded as a limit,
 * or Kai's own model refusing with a usage-limit message or a 429 (on free OpenRouter models, the daily cap).
 */
export function managerLimit(note: string | undefined, attemptLimited = false, now = Date.now()): { text: string; resetsAt?: number } | undefined {
  const hit = note ? detectLimit(note, now) : undefined;
  if (hit) return { text: hit.text, resetsAt: hit.resetsAt };
  if (note && /\banswered 429\b/.test(note)) return { text: note };
  if (attemptLimited) return { text: note ?? 'the agent hit its usage limit' };
  return undefined;
}

async function oneTrial(task: BenchTask, cfg: BenchConfig, trial: number, o: BenchOptions): Promise<Trial> {
  const repo = await seedRepo(task, o.retries, o.repoConfig);
  const t0 = Date.now();
  const base = { task: task.name, config: cfg.id, trial };
  try {
    const config = await loadConfig(repo);
    if (cfg.mode === 'single') {
      const profile = route(task.kind, new Set([cfg.harness!]), config, { harness: cfg.harness }, undefined, await loadProfiles(config));
      const r = await executeRun({ repo, task: task.prompt, kind: task.kind, profile, config, title: `bench ${task.name}`, signal: o.signal });
      const u = r.usage;
      if (r.status !== 'passed' && r.limitHit) return limitedTrial(base, t0, 1, r.limitHit.text, r.limitHit.resetsAt, cfg.harness);
      const held = r.status === 'passed' ? await heldOutPasses(repo, r.branch, task) : undefined;
      return { ...base, passed: r.status === 'passed' && held !== false, ...(held !== undefined ? { heldOut: held } : {}), costUsd: u?.costUsd ?? 0, tokens: (u?.inputTokens ?? 0) + (u?.outputTokens ?? 0), ms: Date.now() - t0, runs: 1, harness: cfg.harness, ...(r.status !== 'passed' ? { note: r.status } : held === false ? { note: HELD_OUT_FAILED } : {}) };
    }
    if (!o.brain) throw new Error('no manager model');
    const brainBefore = brainTokens();
    const plan = await orchestrate({
      repo, request: task.prompt, text: `Bench task ${task.name}`, config, available: o.available, brain: o.brain, memory: '',
      subtasks: [{ id: 'a', title: task.name, kind: task.kind, prompt: task.prompt }],
      learner: cfg.mode === 'learned' ? o.learner ?? null : null,
      signal: o.signal,
    });
    const part = plan.subtasks.find((s) => s.id === 'a');
    const u = plan.usage;
    // The manager's own tokens count too (reviews, answers to agents), or managed runs look cheaper than they are.
    const brainNow = brainTokens();
    const brainSpent = brainNow.input + brainNow.output - brainBefore.input - brainBefore.output;
    const runs = plan.subtasks.reduce((n, s) => n + (s.attempts?.length ?? 0), 0);
    if (part?.status !== 'passed') {
      const limit = managerLimit(part?.note, part?.attempts?.some((a) => a.limit));
      if (limit) return limitedTrial(base, t0, runs, limit.text, limit.resetsAt, part?.profile?.harness);
    }
    const held = part?.status === 'passed' ? await heldOutPasses(repo, part.branch, task) : undefined;
    return {
      ...base, passed: part?.status === 'passed' && held !== false, ...(held !== undefined ? { heldOut: held } : {}), costUsd: u?.costUsd ?? 0, tokens: (u?.inputTokens ?? 0) + (u?.outputTokens ?? 0) + brainSpent, ms: Date.now() - t0,
      runs, ...(part?.profile?.harness ? { harness: part.profile.harness } : {}),
      ...(part?.status !== 'passed' ? { note: part?.note?.slice(0, 120) ?? part?.status } : held === false ? { note: HELD_OUT_FAILED } : {}),
    };
  } catch (err) {
    return { ...base, passed: false, costUsd: 0, tokens: 0, ms: Date.now() - t0, runs: 0, note: `error: ${(err as Error).message.slice(0, 120)}` };
  } finally {
    await rm(repo, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Trials run one at a time, rounds outermost, so drift (limits, load) spreads over every configuration alike.
 * The first trial that hits a usage limit ends the run: every trial after it would only measure the
 * same exhausted limit (a free OpenRouter cap lasts until midnight UTC) and report it as failures.
 */
export async function runBench(o: BenchOptions): Promise<BenchResult> {
  const startedAt = new Date().toISOString();
  const trials: Trial[] = [];
  const total = o.tasks.length * o.configs.length * o.k;
  let stopped: BenchResult['stopped'];
  run: for (let t = 1; t <= o.k; t++) {
    for (const task of o.tasks) {
      for (const cfg of o.configs) {
        if (o.signal?.aborted) break run;
        const done = await (o.runTrial ?? oneTrial)(task, cfg, t, o);
        trials.push(done);
        o.onTrial?.(done, trials.length, total);
        if (done.limited) {
          stopped = { reason: `${done.config} · ${done.task}: ${done.note}`, ...(done.resetsAt ? { resetsAt: done.resetsAt } : {}) };
          break run;
        }
      }
    }
  }
  const kinds = [...new Set(o.tasks.map((t) => t.kind))];
  return {
    startedAt, endedAt: new Date().toISOString(), dryRun: o.dryRun, k: o.k, retries: o.retries,
    tasks: o.tasks.map((t) => t.name), configs: o.configs, trials, ...(stopped ? { stopped } : {}),
    learner: o.learner ? { rows: Object.fromEntries(kinds.map((k) => [k, o.learner!.rows(k)])), minRows: o.learner.opts.minRows } : null,
  };
}

// ---- statistics ----

export interface ConfigSummary {
  config: BenchConfig;
  n: number;
  passed: number;
  rate: number;
  /** Pass rate of each rerun of the whole suite. */
  perTrial: number[];
  /** Sample standard deviation of the per-rerun pass rates. */
  rerunSd: number;
  /** Standard error used for the noise floor: the larger of the rerun and the binomial estimate. */
  se: number;
  /** Half-width of the 95% interval of the pass rate: differences smaller than this are noise. */
  noise: number;
  /** Tasks whose result changed between reruns of this same configuration. */
  flaky: string[];
  meanCostUsd: number;
  meanTokens: number;
  meanMs: number;
  runs: number;
  /** Runs that passed Ellery's verify but failed the hidden grading: false passes the bench caught. */
  caught: number;
}

const avg = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
const sd = (a: number[]) => {
  if (a.length < 2) return 0;
  const m = avg(a);
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1));
};

export function summarize(r: BenchResult): ConfigSummary[] {
  return r.configs.map((config) => {
    const mine = r.trials.filter((t) => t.config === config.id && !t.limited);
    const passed = mine.filter((t) => t.passed).length;
    const n = mine.length;
    const rate = n ? passed / n : 0;
    const perTrial = [...new Set(mine.map((t) => t.trial))].sort((a, b) => a - b).map((k) => {
      const round = mine.filter((t) => t.trial === k);
      return round.filter((t) => t.passed).length / round.length;
    });
    const rerunSd = sd(perTrial);
    const binomial = n ? Math.sqrt((rate * (1 - rate)) / n) : 0;
    const se = Math.max(perTrial.length ? rerunSd / Math.sqrt(perTrial.length) : 0, binomial);
    const flaky = r.tasks.filter((task) => new Set(mine.filter((t) => t.task === task).map((t) => t.passed)).size > 1);
    return {
      config, n, passed, rate, perTrial, rerunSd, se, noise: 1.96 * se, flaky,
      meanCostUsd: avg(mine.map((t) => t.costUsd)), meanTokens: avg(mine.map((t) => t.tokens)), meanMs: avg(mine.map((t) => t.ms)),
      runs: mine.reduce((s, t) => s + t.runs, 0), caught: mine.filter((t) => t.heldOut === false).length,
    };
  });
}

/** A difference in pass rate against its noise: 95% half-width of the difference of two independent rates. */
export function compare(a: ConfigSummary, b: ConfigSummary): { delta: number; noise: number; verdict: string } {
  const delta = a.rate - b.rate;
  const noise = 1.96 * Math.sqrt(a.se ** 2 + b.se ** 2);
  const verdict = Math.abs(delta) <= noise || (noise === 0 && delta === 0)
    ? 'within rerun noise'
    : Math.abs(delta) < 0.05 ? 'beyond this run\'s noise, but inside the 2–5 point band harness swaps move by' : delta > 0 ? 'better, beyond noise' : 'worse, beyond noise';
  return { delta, noise, verdict };
}

const pts = (x: number) => `${(x * 100).toFixed(1)}`;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const usd = (x: number) => (x === 0 ? '$0' : x < 0.01 ? '<$0.01' : `$${x.toFixed(2)}`);
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const signed = (x: number) => `${x >= 0 ? '+' : ''}${pts(x)}`;

export function benchReport(r: BenchResult): string {
  const s = summarize(r);
  const L: string[] = [];
  L.push(`# Ellery bench: ${r.startedAt.slice(0, 16).replace('T', ' ')} UTC`, '');
  if (r.dryRun) L.push('> **Dry run.** Stand-in agents from `test/fixtures/bin` did the work. These numbers test the bench itself, not any real agent.', '');
  L.push(`${r.tasks.length} tasks × ${r.k} reruns × ${r.configs.length} configurations = ${r.trials.length} trials, ${s.reduce((n, c) => n + c.runs, 0)} agent runs. Manager retries per part: ${r.retries}.`, '');
  if (r.stopped) L.push(`> **Stopped early: a usage limit ran out** (${r.stopped.reason}).${r.stopped.resetsAt ? ` It resets ${new Date(r.stopped.resetsAt).toISOString().slice(0, 16).replace('T', ' ')} UTC.` : ''} Trials that hit the limit are left out of the pass rates below; the rest never ran. Rerun after the reset, or with fewer models.`, '');
  const limited = r.trials.filter((t) => t.limited).length;
  if (limited) L.push(`${limited} trial${limited === 1 ? '' : 's'} hit a usage limit and ${limited === 1 ? 'is' : 'are'} not counted.`, '');
  if (r.k < 3) L.push(`> **Warning:** k = ${r.k}. The research asks for at least 3 reruns; with fewer, the noise floor below is not trustworthy.`, '');
  if (r.learner) {
    const rows = Object.entries(r.learner.rows).map(([k, n]) => `${k} ${n}${n >= r.learner!.minRows ? ' (active)' : ''}`).join(', ');
    L.push(`Learning router: labelled parts per task kind: ${rows}. It reorders a kind after ${r.learner.minRows}; below that "Ellery (learning router)" routes exactly like the rule router, and any gap between the two is rerun noise.`, '');
  }
  L.push('## Results', '', '| Configuration | Pass rate | 95% noise floor | Rerun pass rates | Flaky tasks | False passes caught | Mean cost | Mean tokens | Mean wall time | Agent runs |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const c of s) {
    L.push(`| ${c.config.label} | ${pct(c.rate)} (${c.passed}/${c.n}) | ±${pts(c.noise)} pts | ${c.perTrial.map(pct).join(' · ')} | ${c.flaky.length ? c.flaky.join(', ') : 'none'} | ${c.caught} | ${usd(c.meanCostUsd)} | ${Math.round(c.meanTokens).toLocaleString('en-US')} | ${secs(c.meanMs)} | ${c.runs} |`);
  }
  const baseline = s.find((c) => c.config.mode === 'manager');
  if (baseline) {
    L.push('', '## Differences against Ellery (rule router)', '', '| Configuration | Δ pass rate | Noise floor of Δ | Verdict | Δ mean cost | Δ mean tokens |', '|---|---|---|---|---|---|');
    for (const c of s.filter((x) => x !== baseline)) {
      const d = compare(c, baseline);
      L.push(`| ${c.config.label} | ${signed(d.delta)} pts | ±${pts(d.noise)} pts | ${d.verdict} | ${c.meanCostUsd - baseline.meanCostUsd >= 0 ? '+' : '−'}${usd(Math.abs(c.meanCostUsd - baseline.meanCostUsd))} | ${Math.round(c.meanTokens - baseline.meanTokens).toLocaleString('en-US')} |`);
    }
  }
  L.push('', '## Per task', '', `| Task | ${s.map((c) => c.config.label).join(' | ')} |`, `|---|${s.map(() => '---').join('|')}|`);
  for (const task of r.tasks) {
    const cells = s.map((c) => {
      const all = r.trials.filter((t) => t.task === task && t.config === c.config.id);
      const mine = all.filter((t) => !t.limited);
      const cut = all.length - mine.length;
      return `${mine.filter((t) => t.passed).length}/${mine.length}${cut ? ` (+${cut} limited)` : ''}`;
    });
    L.push(`| ${task} | ${cells.join(' | ')} |`);
  }
  const floor = Math.max(...s.map((c) => c.noise), 0);
  L.push(
    '', '## Reading this', '',
    `- **Noise floor.** Each configuration's 95% noise floor is 1.96 × the larger of its rerun standard error (spread of the per-rerun pass rates) and its binomial standard error. The widest here is ±${pts(floor)} points.`,
    '- A difference counts only when it exceeds the noise floor of the difference. Swapping one harness for another typically moves pass rate 2 to 5 points, about what a rerun moves it, so a gap that small is not evidence even when it clears this run\'s floor.',
    '- Learned routers mostly save cost, not accuracy: compare cost and tokens at equal pass rate before pass rate itself.',
    '- Flaky tasks changed result between reruns of the same configuration; they are the rerun noise made visible.',
    '- **Hidden grading.** A run counts as passed only if it also passes outside its own worktree, with the seed\'s tests put back and any held-out tests (`bench/tasks/<name>/held-out/`) added. "False passes caught" counts runs whose own verify said pass and the hidden grading did not.',
  );
  const failed = r.trials.filter((t) => t.note?.startsWith('error:'));
  if (failed.length) L.push('', '## Errors', '', ...[...new Set(failed.map((t) => `- ${t.config} · ${t.task}: ${t.note}`))].slice(0, 20));
  return L.join('\n') + '\n';
}

export async function saveReport(r: BenchResult, dir = resultsDir()): Promise<string> {
  await mkdir(dir, { recursive: true });
  const stamp = r.startedAt.replace(/[:.]/g, '-').slice(0, 19);
  const base = join(dir, `${r.dryRun ? 'dry-run-' : ''}${stamp}`);
  await writeFile(`${base}.json`, JSON.stringify(r, null, 2) + '\n');
  await writeFile(`${base}.md`, benchReport(r));
  return `${base}.md`;
}

/** Run `fn` with only the stand-in agents on PATH and a scratch KAIZEN_HOME, so nothing real is spent or recorded. */
export async function withStandIns<T>(fn: () => Promise<T>): Promise<T> {
  const old = { PATH: process.env.PATH, KAIZEN_HOME: process.env.KAIZEN_HOME, NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT };
  const home = await mkdtemp(join(tmpdir(), 'kz-bench-home-'));
  process.env.PATH = [standInBin(), dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  process.env.KAIZEN_HOME = home;
  // Inside a test runner this would turn each task's own `node --test` verify into a child reporter that always exits 0.
  delete process.env.NODE_TEST_CONTEXT;
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(home, { recursive: true, force: true }).catch(() => undefined);
  }
}

export interface BenchCommand {
  dryRun?: boolean;
  k?: number;
  retries?: number;
  tasks?: string[];
  /** Only these agents: their solo runs, and the only agents Ellery may route to. */
  agents?: string[];
  /** "tasks" (default): focused fixes and functions. "builds": small products from a brief. */
  suite?: 'tasks' | 'builds';
  /**
   * Open-weight models through OpenRouter instead of the person's subscriptions: OpenCode on the
   * coder model does the work, the manager model plans and reviews (a different model family, so
   * the cross-check still holds). Needs OPENROUTER_API_KEY.
   */
  open?: { coder: string; manager: string };
  yes?: boolean;
  outDir?: string;
  log?: (line: string) => void;
  /** Asks the person; defaults to a terminal prompt, and to "no" without a terminal. */
  confirm?: (question: string) => Promise<boolean>;
}

async function askTerminal(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
}

/** `kaizen bench`: returns the report path, or undefined when the person said no. */
export const OPENROUTER = 'https://openrouter.ai/api/v1';

/**
 * The coder runs in OpenCode, named the way OpenCode names it ("openrouter/<id>", "ollama/<model>",
 * any provider in your opencode.json); a bare id means OpenRouter. The manager is called directly:
 * "qwen/<model>", "ornith/<model>", "omniroute", "ollama/<model>" or an OpenRouter id (providers.ts).
 */
export function openSetup(o: { coder: string; manager: string }, env = process.env): { brain: Backend; repoConfig: Record<string, unknown> } {
  if (o.coder === o.manager) throw new Error('Use a different model for --manager than --coder, so the review is a real second opinion.');
  const coder = /^(openrouter|ollama|opencode|lmstudio)\//.test(o.coder) ? o.coder : `openrouter/${o.coder}`;
  const direct = resolveModel(o.manager, env);
  const needsKey = coder.startsWith('openrouter/') || !direct;
  if (needsKey && !env.OPENROUTER_API_KEY) throw new Error('These models go through OpenRouter: set OPENROUTER_API_KEY (a free account works), or name local or Qwen models (ollama/…, qwen/…).');
  return {
    brain: direct ? backendFor(direct, openAiBackend) : openAiBackend(OPENROUTER, o.manager.replace(/^openrouter\//, ''), env.OPENROUTER_API_KEY),
    repoConfig: { agentProfiles: { opencode: { model: { default: coder, light: coder } } } },
  };
}

/** Free OpenRouter models that can call tools, which an agent needs. No key needed to list them. */
export async function freeModels(fetchFn: typeof fetch = fetch): Promise<{ id: string; context: number }[]> {
  const r = await fetchFn(`${OPENROUTER}/models`, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`OpenRouter answered ${r.status}.`);
  const body = (await r.json()) as { data?: { id: string; context_length?: number; supported_parameters?: string[] }[] };
  return (body.data ?? [])
    .filter((m) => m.id.endsWith(':free') && (m.supported_parameters ?? []).includes('tools'))
    .map((m) => ({ id: m.id, context: m.context_length ?? 0 }))
    .sort((a, b) => b.context - a.context);
}

export async function benchCommand(c: BenchCommand = {}): Promise<string | undefined> {
  const log = c.log ?? ((l: string) => console.log(l));
  const k = Math.max(1, Math.min(c.k ?? 3, 20));
  const retries = Math.max(0, Math.min(c.retries ?? 2, 5));
  const tasks = await loadTasks(c.suite === 'builds' ? buildsDir() : tasksDir(), c.tasks);
  const open = c.open ? openSetup(c.open) : undefined;
  if (open) c = { ...c, agents: ['opencode'] };
  // The learner is read from the person's own history before any stand-in setup, read only.
  const learner = await loadLearner({ learn: {} });
  const go = async () => {
    const installed = await availableHarnesses();
    const available = c.agents?.length ? new Set([...installed].filter((h) => c.agents!.includes(h))) : installed;
    for (const a of c.agents ?? []) if (!installed.has(a as HarnessId)) throw new Error(`${a} is not installed and drivable here. Installed: ${[...installed].join(', ') || 'none'}.`);
    if (!available.size) throw new Error('No drivable agents found. Run "ellery detect".');
    // Below its threshold the learning router routes exactly like the rule router: running it too
    // would spend usage on a copy, so it joins only once it can differ.
    const learns = Boolean(learner) && [...new Set(tasks.map((t) => t.kind))].some((kind) => learner!.rows(kind) >= learner!.opts.minRows);
    const configs = benchConfigs(available).filter((x) => x.mode !== 'learned' || learns);
    if (!learns) log('Learning router left out: it has too little history to route differently from the rule router yet.');
    const brain = open?.brain ?? await managerBrain(await pickBackends());
    if (!brain) throw new Error('The manager configurations need a manager model. Sign in to Claude Code or Codex.');
    const { runs, upTo } = expectedRuns(tasks.length, configs, k, retries);
    log(`${tasks.length} tasks × ${k} reruns × ${configs.length} configurations (${configs.map((x) => x.label).join(', ')}).`);
    log(`That is ${runs} agent runs${upTo > runs ? `, up to ${upTo} if the manager retries failed parts` : ''}, plus manager calls when a part fails.`);
    if (!c.dryRun && !c.yes) {
      const ok = await (c.confirm ?? askTerminal)('These runs spend your agents\' usage. Start?');
      if (!ok) {
        log('Nothing ran. kaizen bench --dry-run tries the bench with stand-in agents.');
        return undefined;
      }
    }
    const result = await runBench({
      tasks, configs, k, retries, dryRun: Boolean(c.dryRun), available, brain, learner, repoConfig: open?.repoConfig,
      onTrial: (t, done, total) => log(`  [${done}/${total}] ${t.passed ? '✓' : '✗'} ${t.task} · ${t.config} · rerun ${t.trial}${t.note ? ` · ${t.note}` : ''}`),
    });
    return result;
  };
  const result = c.dryRun ? await withStandIns(go) : await go();
  if (!result) return undefined;
  if (result.stopped) log(`Stopped early: a usage limit ran out (${result.stopped.reason}).${result.stopped.resetsAt ? ` Resets ${new Date(result.stopped.resetsAt).toISOString().slice(0, 16).replace('T', ' ')} UTC.` : ''}`);
  const file = await saveReport(result, c.outDir);
  for (const row of summarize(result)) log(`${row.config.label.padEnd(26)} pass ${pct(row.rate).padStart(4)} ±${pts(row.noise)} pts · ${usd(row.meanCostUsd)}/task · ${secs(row.meanMs)}`);
  log(`Report: ${file}`);
  return file;
}
