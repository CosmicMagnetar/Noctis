import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { availableHarnesses } from '../adapters/index.js';
import { pickBackends, type Backend } from './chat.js';
import { loadConfig } from './config.js';
import { loadLearner, type Learner } from './learn.js';
import { detectLimit } from './limits.js';
import { managerBrain, openAiBackend } from './manager.js';
import { backendFor, resolveModel } from './providers.js';
import { orchestrate, type Attempt } from './orchestrate.js';
import { loadProfiles } from './profiles.js';
import { route } from './router.js';
import { executeRun } from './run.js';
import type { HarnessId, TaskKind } from './types.js';

/**
 * `noctis bench`: does Noctis's routing help, measured against rerun noise?
 *
 * A small suite of self-contained repo tasks (bench/tasks/<name>/: seed/, task.json with a prompt and
 * a verify command) runs k times (default 3) under each configuration: every installed agent on its
 * own, Noctis's manager with the rule router, and the manager with the learning router. Each trial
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
  /** For an agent alone: this model instead of the one Noctis would pick for it. */
  model?: string;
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
  /** The agent cannot work on this account at all: not counted, and its other trials are left out. */
  unusable?: boolean;
  /** When the limit resets, if known (epoch ms). */
  resetsAt?: number;
  /** Some of the work reported tokens but no price (Codex), so `costUsd` is too low. */
  unpriced?: true;
  /** Kai's share of `costUsd`. */
  managerCostUsd?: number;
  /** The model the agent was told to use; absent for the agent's own default. */
  model?: string;
  /** Attempts that passed their own tests and were turned down by the review. */
  rejected?: RejectedAttempt[];
  /** Beside the report: what the agent changed and what the tests said, for a trial that failed or had an attempt rejected. */
  evidence?: string;
}

export interface RejectedAttempt {
  by?: string;
  reason: string;
  /** The held-out tests' verdict: false means the attempt really had a bug. Absent when it was not graded. */
  heldOut?: boolean;
}

export interface BenchResult {
  /** The Noctis version that ran it; a stopped run only continues on the same one. */
  version?: string;
  suite?: 'tasks' | 'builds';
  open?: { coder: string; manager: string };
  /** Claude Code ran without the person's own hooks, notes and plugins. Missing on runs before 2026-12-24, where a memory hook could pass answers on. */
  clean?: true;
  startedAt: string;
  endedAt: string;
  dryRun: boolean;
  k: number;
  retries: number;
  tasks: string[];
  configs: BenchConfig[];
  trials: Trial[];
  /** The run stopped early: a usage limit ran out, or --max-usd was reached. The trials after it never ran. */
  stopped?: { reason: string; resetsAt?: number; budget?: true; person?: true };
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

/**
 * A fixed list of tasks for results worth quoting (bench/tasks/<set>.json): chosen before any run, so nobody can
 * pick the ones that flatter Noctis. `core` has 20 everyday ones, `hard` 10 that need careful reasoning.
 */
export async function taskSet(set: 'core' | 'hard'): Promise<string[]> {
  return JSON.parse(await readFile(join(tasksDir(), `${set}.json`), 'utf8')) as string[];
}

/** Each installed agent alone (Claude pinned to Opus, or mechanical tasks would go to Haiku and the row would mix models; and also on the cheaper model Noctis starts with, or starting cheap would look like Noctis's doing), then Noctis's manager with the rule router and with the learning router. */
export function benchConfigs(available: Iterable<HarnessId>): BenchConfig[] {
  return [
    ...[...available].sort().map((h): BenchConfig => ({ id: `single:${h}`, label: h === 'claude' ? 'claude opus alone' : `${h} alone`, mode: 'single', harness: h, ...(h === 'claude' ? { model: 'opus' } : {}) })),
    ...([...available].includes('claude') ? [{ id: 'single:claude:sonnet', label: 'claude sonnet alone', mode: 'single' as const, harness: 'claude', model: 'sonnet' }] : []),
    { id: 'kaizen', label: 'Noctis (rule router)', mode: 'manager' },
    { id: 'kaizen+learn', label: 'Noctis (learning router)', mode: 'learned' },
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
  await git('config', 'user.name', 'Noctis bench');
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

export async function heldOutPasses(repo: string, branch: string | undefined, task: BenchTask, onOutput?: (text: string) => void): Promise<boolean | undefined> {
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
    return await run('sh', ['-c', task.heldOutVerify ?? task.verify], { cwd: dir, timeout: 300_000, maxBuffer: 8 << 20 }).then(() => true, (err: { stdout?: string; stderr?: string }) => {
      onOutput?.(`${err.stdout ?? ''}${err.stderr ?? ''}`);
      return false;
    });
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
  /** Called after every trial with the result so far, so nothing is lost when the run is stopped. */
  save?: (r: BenchResult) => Promise<unknown>;
  /** Trials of an earlier, stopped run: they count, and are not run again. */
  earlier?: { startedAt: string; trials: Trial[] };
  /** Stop once all trials together have cost this much, as far as agents report prices. */
  maxUsd?: number;
  /** Keeps what a failed trial or a rejected attempt changed and what the tests said; returns the file's name. Called again for the same trial, it replaces the text. */
  keepEvidence?: (t: Pick<Trial, 'task' | 'config' | 'trial'>, text: string) => Promise<string>;
  about?: Pick<BenchResult, 'version' | 'suite' | 'open' | 'clean'>;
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

/** What the agent changed and what the tests said: without it, nobody can tell why a trial failed. */
async function failure(repo: string, branch: string | undefined, said: { summary?: string; visible?: string; hidden?: string; note?: string }): Promise<string> {
  const patch = branch
    ? await run('git', ['log', '--reverse', '--format=%H', 'HEAD', '--max-parents=0'], { cwd: repo })
      .then(({ stdout }) => run('git', ['diff', stdout.trim().split('\n')[0]!, branch], { cwd: repo, maxBuffer: 8 << 20 })).then((r) => r.stdout, () => '')
    : '';
  const part = (title: string, text?: string) => (text?.trim() ? `== ${title} ==\n${text.trim()}\n` : '');
  return [part('Result', said.note), part('What the agent said', said.summary), part('Visible tests', said.visible), part('Hidden tests', said.hidden?.slice(-20_000)), part('Changes', patch.slice(0, 200_000))].filter(Boolean).join('\n');
}

/**
 * Grade what the review turned down, so a run shows whether rejections catch real bugs or only cost a
 * retry. Only attempts at the whole task are graded: a part Kai added does a piece of it, so it would
 * fail the hidden tests however good it is. Best effort: the trial still counts when grading fails.
 */
async function gradeRejected(repo: string, attempts: (Attempt & { whole: boolean })[], task: BenchTask): Promise<{ rejected: RejectedAttempt[]; text: string }> {
  const rejected: RejectedAttempt[] = [];
  const text: string[] = [];
  for (const { rejected: no, whole } of attempts) {
    if (!no) continue;
    let hidden = '';
    const held = whole && task.heldOut ? await heldOutPasses(repo, no.commit, task, (x) => { hidden = x; }).catch(() => undefined) : undefined;
    rejected.push({ ...(no.by ? { by: no.by } : {}), reason: no.reason, ...(held !== undefined ? { heldOut: held } : {}) });
    const verdict = held === undefined ? 'not graded' : held ? 'passes the hidden tests' : 'fails the hidden tests';
    text.push(`#### Rejected attempt ${rejected.length}: ${verdict} ####\n\n${await failure(repo, no.commit, { summary: `Review: ${no.reason}`, hidden })}`);
  }
  return { rejected, text: text.join('\n') };
}

async function oneTrial(task: BenchTask, cfg: BenchConfig, trial: number, o: BenchOptions): Promise<Trial> {
  const repo = await seedRepo(task, o.retries, o.repoConfig);
  const t0 = Date.now();
  const base = { task: task.name, config: cfg.id, trial };
  let hidden = '';
  let final = '';
  const evidence = async (t: Trial, branch: string | undefined, said: { summary?: string; visible?: string }): Promise<Trial> => {
    if (t.passed || !o.keepEvidence) return t;
    final = await failure(repo, branch, { ...said, hidden, note: t.note });
    return { ...t, evidence: await o.keepEvidence(base, final) };
  };
  try {
    const config = await loadConfig(repo);
    if (cfg.mode === 'single') {
      const profile = route(task.kind, new Set([cfg.harness!]), config, { harness: cfg.harness, model: cfg.model }, undefined, await loadProfiles(config));
      const r = await executeRun({ repo, task: task.prompt, kind: task.kind, profile, config, title: `bench ${task.name}`, signal: o.signal });
      const u = r.usage;
      if (r.status !== 'passed' && (r.accountUnavailable || r.providerUnavailable)) return { ...limitedTrial(base, t0, 1, '', undefined, cfg.harness), unusable: true, note: `cannot work on this account: ${(r.summary?.trim() || r.status).split('\n')[0]!.slice(0, 110)}` };
      if (r.status !== 'passed' && r.limitHit) return limitedTrial(base, t0, 1, r.limitHit.text, r.limitHit.resetsAt, cfg.harness);
      const held = r.status === 'passed' ? await heldOutPasses(repo, r.branch, task, (x) => { hidden = x; }) : undefined;
      const tokens = (u?.inputTokens ?? 0) + (u?.outputTokens ?? 0);
      return await evidence({ ...base, passed: r.status === 'passed' && held !== false, ...(held !== undefined ? { heldOut: held } : {}), costUsd: u?.costUsd ?? 0, ...(tokens && u?.costUsd === undefined ? { unpriced: true as const } : {}), tokens, ms: Date.now() - t0, runs: 1, harness: cfg.harness, ...(profile.model ? { model: profile.model } : {}), ...(r.status !== 'passed' ? { note: r.status } : held === false ? { note: HELD_OUT_FAILED } : {}) }, r.branch, { summary: r.summary, visible: r.verify?.tail });
    }
    if (!o.brain) throw new Error('no manager model');
    const plan = await orchestrate({
      repo, request: task.prompt, text: `Bench task ${task.name}`, config, available: o.available, brain: o.brain, memory: '',
      subtasks: [{ id: 'a', title: task.name, kind: task.kind, prompt: task.prompt }],
      learner: cfg.mode === 'learned' ? o.learner ?? null : null,
      signal: o.signal,
    });
    const part = plan.subtasks.find((s) => s.id === 'a');
    const u = plan.usage; // the manager's own calls included, or managed runs look cheaper than they are
    const runs = plan.subtasks.reduce((n, s) => n + (s.attempts?.length ?? 0), 0);
    if (part?.status !== 'passed') {
      const limit = managerLimit(part?.note, part?.attempts?.some((a) => a.limit));
      if (limit) return limitedTrial(base, t0, runs, limit.text, limit.resetsAt, part?.profile?.harness);
    }
    const held = part?.status === 'passed' ? await heldOutPasses(repo, part.branch, task, (x) => { hidden = x; }) : undefined;
    const result = await evidence({
      ...base, passed: part?.status === 'passed' && held !== false, ...(held !== undefined ? { heldOut: held } : {}), costUsd: u?.costUsd ?? 0, tokens: (u?.inputTokens ?? 0) + (u?.outputTokens ?? 0), ms: Date.now() - t0,
      runs, ...(part?.profile?.harness ? { harness: part.profile.harness } : {}), ...(part?.profile?.model ? { model: part.profile.model } : {}),
      ...(plan.unpriced ? { unpriced: true as const } : {}), ...(plan.managerUsage?.costUsd !== undefined ? { managerCostUsd: plan.managerUsage.costUsd } : {}),
      ...(part?.status !== 'passed' ? { note: part?.note?.slice(0, 120) ?? part?.status } : held === false ? { note: HELD_OUT_FAILED } : {}),
    }, part?.branch, { summary: [part?.summary, part?.check?.reason && `Review: ${part.check.reason}`].filter(Boolean).join('\n'), visible: part?.note });
    const { rejected, text } = await gradeRejected(repo, plan.subtasks.flatMap((s) => (s.attempts ?? []).map((x) => ({ ...x, whole: s === part }))), task);
    if (!rejected.length) return result;
    const kept = o.keepEvidence && await o.keepEvidence(base, [final, text].filter(Boolean).join('\n'));
    return { ...result, rejected, ...(kept ? { evidence: kept } : {}) };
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
 * An agent that cannot work on this account only leaves its own configuration out; --resume tries it again.
 */
export async function runBench(o: BenchOptions): Promise<BenchResult> {
  const startedAt = o.earlier?.startedAt ?? new Date().toISOString();
  // A trial that hit a limit measured nothing: it runs again.
  const trials: Trial[] = (o.earlier?.trials ?? []).filter((t) => !t.limited);
  const ran = new Set(trials.map((t) => `${t.task}|${t.config}|${t.trial}`));
  const kinds = [...new Set(o.tasks.map((t) => t.kind))];
  const result = (): BenchResult => ({
    ...o.about, startedAt, endedAt: new Date().toISOString(), dryRun: o.dryRun, k: o.k, retries: o.retries,
    tasks: o.tasks.map((t) => t.name), configs: o.configs, trials, ...(stopped ? { stopped } : {}),
    learner: o.learner ? { rows: Object.fromEntries(kinds.map((k) => [k, o.learner!.rows(k)])), minRows: o.learner.opts.minRows } : null,
  });
  const total = o.tasks.length * o.configs.length * o.k;
  let stopped: BenchResult['stopped'];
  const unusable = new Set<string>();
  run: for (let t = 1; t <= o.k; t++) {
    for (const task of o.tasks) {
      for (const cfg of o.configs) {
        if (o.signal?.aborted) break run;
        if (unusable.has(cfg.id) || ran.has(`${task.name}|${cfg.id}|${t}`)) continue;
        const spent = trials.reduce((n, x) => n + x.costUsd, 0);
        if (o.maxUsd !== undefined && spent >= o.maxUsd) {
          stopped = { reason: `$${spent.toFixed(2)} of $${o.maxUsd.toFixed(2)} spent`, budget: true };
          break run;
        }
        const done = await (o.runTrial ?? oneTrial)(task, cfg, t, o);
        // Cut off halfway, it measured nothing: --resume runs it again.
        if (o.signal?.aborted) break run;
        trials.push(done);
        o.onTrial?.(done, trials.length, total);
        if (done.unusable) unusable.add(cfg.id);
        else if (done.limited) {
          stopped = { reason: `${done.config} · ${done.task}: ${done.note}`, ...(done.resetsAt ? { resetsAt: done.resetsAt } : {}) };
          break run;
        }
        await o.save?.(result());
      }
    }
  }
  if (o.signal?.aborted) stopped = { reason: 'stopped by you', person: true };
  return result();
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
  /** Trials whose cost is not fully known: `meanCostUsd` is too low when this is not 0. */
  unpriced: number;
  meanTokens: number;
  meanMs: number;
  runs: number;
  /** Runs that passed Noctis's verify but failed the hidden grading: false passes the bench caught. */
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
      meanCostUsd: avg(mine.map((t) => t.costUsd)), unpriced: mine.filter((t) => t.unpriced).length, meanTokens: avg(mine.map((t) => t.tokens)), meanMs: avg(mine.map((t) => t.ms)),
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

/** How many points of pass rate Noctis may lose and still count as "the same quality". Fixed before any run. */
export const QUALITY_MARGIN = 0.1;

/** Fewer tasks than this never give a yes or no: a handful can agree by luck. */
export const ENOUGH_TASKS = 10;

export interface Verdict {
  tasks: number;
  /** Noctis minus the agent alone, with its 95% interval. */
  quality: { delta: number; low: number; high: number };
  /** Noctis's cost minus the agent's, per task; absent when either side has work without a price. */
  cost?: { delta: number; low: number; high: number };
  sameQuality: boolean;
  verdict: string;
}

/**
 * "Same quality at lower cost?" Both sides did the same tasks, so they are compared task by task, and
 * the 95% interval comes from redrawing the tasks 4,000 times. The seed is fixed: the same results
 * always give the same verdict.
 */
export function costVerdict(r: BenchResult, noctis: string, alone: string): Verdict | undefined {
  const of = (task: string, config: string) => r.trials.filter((t) => t.task === task && t.config === config && !t.limited);
  const pairs = r.tasks.map((task) => ({ a: of(task, noctis), b: of(task, alone) })).filter((p) => p.a.length && p.b.length);
  if (pairs.length < 2) return undefined;
  const rate = (t: Trial[]) => avg(t.map((x) => (x.passed ? 1 : 0)));
  const quality = pairs.map((p) => rate(p.a) - rate(p.b));
  const cost = pairs.map((p) => avg(p.a.map((t) => t.costUsd)) - avg(p.b.map((t) => t.costUsd)));
  const priced = !pairs.some((p) => [...p.a, ...p.b].some((t) => t.unpriced));
  let seed = 20261223;
  const random = () => { // mulberry32
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const interval = (values: number[]) => {
    const means = Array.from({ length: 4000 }, () => avg(values.map(() => values[Math.floor(random() * values.length)]!))).sort((x, y) => x - y);
    return { delta: avg(values), low: means[99]!, high: means[3899]! };
  };
  const q = interval(quality);
  const c = priced ? interval(cost) : undefined;
  const sameQuality = q.low >= -QUALITY_MARGIN;
  const verdict = pairs.length < ENOUGH_TASKS ? `Not shown: ${pairs.length} tasks are too few to tell`
    : q.high < 0 && !sameQuality ? 'No: Noctis passed fewer tasks'
    : !sameQuality ? 'Not shown: too few results to rule out lower quality'
    : !c ? 'Same quality; cost unknown, because some work reported no price'
    : c.high < 0 ? 'Yes: same quality at lower cost'
    : c.low > 0 ? 'No: same quality, but Noctis cost more'
    : 'Not shown: same quality, cost too close to call';
  return { tasks: pairs.length, quality: q, ...(c ? { cost: c } : {}), sameQuality, verdict };
}

/** A cost, marked when some of the work behind it had no price. */
const costOf = (c: ConfigSummary) => (!c.unpriced ? usd(c.meanCostUsd) : c.unpriced === c.n && !c.meanCostUsd ? 'unknown' : `over ${usd(c.meanCostUsd)} (${c.unpriced} of ${c.n} without a full price)`);

const pts = (x: number) => `${(x * 100).toFixed(1)}`;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const usd = (x: number) => (x === 0 ? '$0' : x < 0.01 ? '<$0.01' : `$${x.toFixed(2)}`);
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const signed = (x: number) => `${x >= 0 ? '+' : ''}${pts(x)}`;

export function benchReport(r: BenchResult): string {
  const left = new Set(r.trials.filter((t) => t.unusable).map((t) => t.config));
  const s = summarize(r).filter((c) => c.n || !left.has(c.config.id));
  const L: string[] = [];
  L.push(`# Noctis bench: ${r.startedAt.slice(0, 16).replace('T', ' ')} UTC`, '');
  if (r.dryRun) L.push('> **Dry run.** Stand-in agents from `test/fixtures/bin` did the work. These numbers test the bench itself, not any real agent.', '');
  L.push(`${r.tasks.length} tasks × ${r.k} reruns × ${r.configs.length} configurations = ${r.trials.length} trials, ${s.reduce((n, c) => n + c.runs, 0)} agent runs. Manager retries per part: ${r.retries}.`, '');
  if (r.stopped?.budget) L.push(`> **Stopped early: the spending cap was reached** (${r.stopped.reason}). The trials after it never ran.`, '');
  else if (r.stopped?.person) L.push('> **Stopped early: you stopped it.** The trials after it never ran.', '');
  else if (r.stopped) L.push(`> **Stopped early: a usage limit ran out** (${r.stopped.reason}).${r.stopped.resetsAt ? ` It resets ${new Date(r.stopped.resetsAt).toISOString().slice(0, 16).replace('T', ' ')} UTC.` : ''} Trials that hit the limit are left out of the pass rates below; the rest never ran. Rerun after the reset, or with fewer models.`, '');
  for (const t of r.trials.filter((x) => x.unusable)) L.push(`> **Left out: ${r.configs.find((c) => c.id === t.config)?.label ?? t.config}** (${t.note}). Fix that and use --resume to measure it.`, '');
  const limited = r.trials.filter((t) => t.limited && !t.unusable).length;
  if (limited) L.push(`${limited} trial${limited === 1 ? '' : 's'} hit a usage limit and ${limited === 1 ? 'is' : 'are'} not counted.`, '');
  if (r.k < 3) L.push(`> **Warning:** k = ${r.k}. The research asks for at least 3 reruns; with fewer, the noise floor below is not trustworthy.`, '');
  if (r.learner) {
    const rows = Object.entries(r.learner.rows).map(([k, n]) => `${k} ${n}${n >= r.learner!.minRows ? ' (active)' : ''}`).join(', ');
    L.push(`Learning router: labelled parts per task kind: ${rows}. It reorders a kind after ${r.learner.minRows}; below that "Noctis (learning router)" routes exactly like the rule router, and any gap between the two is rerun noise.`, '');
  }
  L.push('## Results', '', '| Configuration | Pass rate | 95% noise floor | Rerun pass rates | Flaky tasks | False passes caught | Mean cost | Mean tokens | Mean wall time | Agent runs |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const c of s) {
    L.push(`| ${c.config.label} | ${pct(c.rate)} (${c.passed}/${c.n}) | ±${pts(c.noise)} pts | ${c.perTrial.map(pct).join(' · ')} | ${c.flaky.length ? c.flaky.join(', ') : 'none'} | ${c.caught} | ${costOf(c)} | ${Math.round(c.meanTokens).toLocaleString('en-US')} | ${secs(c.meanMs)} | ${c.runs} |`);
  }
  const baseline = s.find((c) => c.config.mode === 'manager');
  if (baseline) {
    const money = (x: number) => `${x < 0 ? '−' : '+'}${usd(Math.abs(x))}`;
    const rows = s.filter((c) => c.config.mode === 'single').flatMap((c) => {
      const v = costVerdict(r, baseline.config.id, c.config.id);
      return v ? [`| ${c.config.label} | ${v.tasks} | ${signed(v.quality.delta)} pts (${signed(v.quality.low)} to ${signed(v.quality.high)}) | ${v.cost ? `${money(v.cost.delta)} (${money(v.cost.low)} to ${money(v.cost.high)})` : 'unknown'} | ${v.verdict} |`] : [];
    });
    if (rows.length) {
      L.push('', '## Same quality at lower cost?', '', '| Noctis against | Tasks | Pass rate difference (95% range) | Cost difference per task (95% range) | Answer |', '|---|---|---|---|---|', ...rows,
        '', `"Same quality" means the whole range stays above −${pts(QUALITY_MARGIN)} points.${r.k < 3 ? ' With fewer than 3 reruns, treat any answer here as a hint, not a result.' : ''}`);
    }
    L.push('', '## Differences against Noctis (rule router)', '', '| Configuration | Δ pass rate | Noise floor of Δ | Verdict | Δ mean cost | Δ mean tokens |', '|---|---|---|---|---|---|');
    for (const c of s.filter((x) => x !== baseline)) {
      const d = compare(c, baseline);
      L.push(`| ${c.config.label} | ${signed(d.delta)} pts | ±${pts(d.noise)} pts | ${d.verdict} | ${c.unpriced || baseline.unpriced ? 'unknown' : `${c.meanCostUsd - baseline.meanCostUsd >= 0 ? '+' : '−'}${usd(Math.abs(c.meanCostUsd - baseline.meanCostUsd))}`} | ${Math.round(c.meanTokens - baseline.meanTokens).toLocaleString('en-US')} |`);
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
  const turned = r.trials.flatMap((t) => (t.rejected ?? []).map((x) => ({ ...x, task: t.task, trial: t.trial })));
  if (turned.length) {
    const count = (v: boolean | undefined) => turned.filter((x) => x.heldOut === v).length;
    const cell = (x: string) => x.replace(/\s+/g, ' ').replace(/\|/g, '\\|');
    L.push('', '## Were the rejections right?', '',
      `Reviews rejected ${turned.length} attempt${turned.length === 1 ? '' : 's'} that had passed ${turned.length === 1 ? 'its' : 'their'} own tests: ${count(false)} failed the hidden tests, ${count(true)} passed them${count(undefined) ? `, ${count(undefined)} ${count(undefined) === 1 ? 'was' : 'were'} not graded` : ''}.`,
      'Failing them means the attempt really had a bug, though not always the one the review named. Passing them does not prove the review wrong: the defect it named may be one the hidden tests do not look for. Parts Kai added to help are not graded, because they do only a piece of the task.',
      '', '| Task | Rerun | Reviewer | Hidden tests | What the review said |', '|---|---|---|---|---|',
      ...turned.map((x) => `| ${x.task} | ${x.trial} | ${cell(x.by ?? 'unknown')} | ${x.heldOut === undefined ? 'not graded' : x.heldOut ? 'passed' : 'failed'} | ${cell(x.reason)} |`));
  }
  const noctis = r.trials.filter((t) => t.harness && !t.limited && r.configs.find((c) => c.id === t.config)?.mode !== 'single');
  if (noctis.length) {
    const count = new Map<string, number>();
    for (const t of noctis) count.set(`${t.harness}${t.model ? ` · ${t.model}` : ''}`, (count.get(`${t.harness}${t.model ? ` · ${t.model}` : ''}`) ?? 0) + 1);
    L.push('', '## Who Noctis gave the work to', '', ...[...count].sort((a, b) => b[1] - a[1]).map(([who, n]) => `- ${who}: ${n} of ${noctis.length} trials`));
  }
  const failed = r.trials.filter((t) => t.note?.startsWith('error:'));
  if (failed.length) L.push('', '## Errors', '', ...[...new Set(failed.map((t) => `- ${t.config} · ${t.task}: ${t.note}`))].slice(0, 20));
  return L.join('\n') + '\n';
}

const reportBase = (r: Pick<BenchResult, 'startedAt' | 'dryRun'>, dir: string) => join(dir, `${r.dryRun ? 'dry-run-' : ''}${r.startedAt.replace(/[:.]/g, '-').slice(0, 19)}`);

export async function saveReport(r: BenchResult, dir = resultsDir()): Promise<string> {
  await mkdir(dir, { recursive: true });
  const base = reportBase(r, dir);
  await writeFile(`${base}.json`, JSON.stringify(r, null, 2) + '\n');
  await writeFile(`${base}.md`, benchReport(r));
  return `${base}.md`;
}

/** Run `fn` with the person's own Claude Code setup left out of every run (see `cleanArgs`). */
async function withoutOwnSetup<T>(fn: () => Promise<T>): Promise<T> {
  const before = process.env.KAIZEN_BENCH_CLEAN;
  process.env.KAIZEN_BENCH_CLEAN = '1';
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.KAIZEN_BENCH_CLEAN;
    else process.env.KAIZEN_BENCH_CLEAN = before;
  }
}

/** Run `fn` with only the stand-in agents on PATH and a scratch KAIZEN_HOME, so nothing real is spent or recorded. */
export async function withStandIns<T>(fn: () => Promise<T>): Promise<T> {
  const old = { PATH: process.env.PATH, KAIZEN_HOME: process.env.KAIZEN_HOME, NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT, KAIZEN_DESKTOP_AGENTS: process.env.KAIZEN_DESKTOP_AGENTS };
  const home = await mkdtemp(join(tmpdir(), 'kz-bench-home-'));
  process.env.PATH = [standInBin(), dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  process.env.KAIZEN_HOME = home;
  process.env.KAIZEN_DESKTOP_AGENTS = 'off';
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
  /** Only these agents: their solo runs, and the only agents Noctis may route to. */
  agents?: string[];
  /** "tasks" (default): focused fixes and functions. "builds": small products from a brief. */
  suite?: 'tasks' | 'builds' | 'core' | 'hard';
  /** The .json of a stopped run: run only what is missing, with the same tasks, agents and reruns. */
  resume?: string;
  /** Stop once this much is spent, as far as agents report prices. */
  maxUsd?: number;
  /**
   * Open-weight models through OpenRouter instead of the person's subscriptions: OpenCode on the
   * coder model does the work, the manager model plans and reviews (a different model family, so
   * the cross-check still holds). Needs OPENROUTER_API_KEY.
   */
  open?: { coder: string; manager: string };
  yes?: boolean;
  /** Stops the agent at work and the run; finished trials are kept. */
  signal?: AbortSignal;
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

/** `noctis bench`: returns the report path, or undefined when the person said no. */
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
  const version = (JSON.parse(await readFile(join(packageRoot(), 'package.json'), 'utf8')) as { version: string }).version;
  const old = c.resume ? (JSON.parse(await readFile(c.resume.replace(/\.md$/, '.json'), 'utf8')) as BenchResult) : undefined;
  if (old) {
    if (old.version !== version) throw new Error(`That run used Noctis ${old.version ?? '(unknown)'}, and this is ${version}. Mixing versions would spoil the comparison: start a new run.`);
    if (!old.clean && !old.dryRun) throw new Error('That run used your own Claude Code setup, whose hooks can show one run the answers of another. Runs now leave it out, so the two cannot be mixed: start a new run.');
    const agents = old.configs.flatMap((x) => (x.harness ? [x.harness] : []));
    c = { ...c, k: old.k, retries: old.retries, tasks: old.tasks, suite: old.suite, open: old.open, dryRun: old.dryRun, agents, outDir: c.outDir ?? dirname(resolve(c.resume!)) };
  }
  const k = Math.max(1, Math.min(c.k ?? 3, 20));
  const retries = Math.max(0, Math.min(c.retries ?? 2, 5));
  const suite = c.suite === 'builds' ? 'builds' : 'tasks';
  const tasks = await loadTasks(suite === 'builds' ? buildsDir() : tasksDir(), c.tasks ?? (c.suite === 'core' || c.suite === 'hard' ? await taskSet(c.suite) : undefined));
  const open = c.open ? openSetup(c.open) : undefined;
  if (open) c = { ...c, agents: ['opencode'] };
  // The learner is read from the person's own history before any stand-in setup, read only.
  const learner = await loadLearner({ learn: {} });
  const go = async () => {
    const installed = await availableHarnesses();
    const available = c.agents?.length ? new Set([...installed].filter((h) => c.agents!.includes(h))) : installed;
    for (const a of c.agents ?? []) if (!installed.has(a as HarnessId)) throw new Error(`${a} is not installed and drivable here. Installed: ${[...installed].join(', ') || 'none'}.`);
    if (!available.size) throw new Error('No drivable agents found. Run "noctis detect".');
    // Below its threshold the learning router routes exactly like the rule router: running it too
    // would spend usage on a copy, so it joins only once it can differ.
    const learns = Boolean(learner) && [...new Set(tasks.map((t) => t.kind))].some((kind) => learner!.rows(kind) >= learner!.opts.minRows);
    const configs = old?.configs ?? benchConfigs(available).filter((x) => x.mode !== 'learned' || learns);
    if (!learns && !old) log('Learning router left out: it has too little history to route differently from the rule router yet.');
    const brain = open?.brain ?? await managerBrain(await pickBackends());
    if (!brain) throw new Error('The manager configurations need a manager model. Sign in to Claude Code or Codex.');
    const { runs, upTo } = expectedRuns(tasks.length, configs, k, retries);
    const have = old?.trials.filter((t) => !t.limited).length ?? 0;
    log(`${tasks.length} tasks × ${k} reruns × ${configs.length} configurations (${configs.map((x) => x.label).join(', ')}).`);
    log(`That is ${runs} agent runs${upTo > runs ? `, up to ${upTo} if the manager retries failed parts` : ''}, plus Kai's reviews.${have ? ` ${have} are already done.` : ''}`);
    if (c.maxUsd !== undefined) log(`It stops once $${c.maxUsd.toFixed(2)} is spent in all. Agents that report no price (Codex) do not count towards that.`);
    if (!c.dryRun && !c.yes) {
      const ok = await (c.confirm ?? askTerminal)('These runs spend your agents\' usage. Start?');
      if (!ok) {
        log('Nothing ran. noctis bench --dry-run tries the bench with stand-in agents.');
        return undefined;
      }
    }
    const dir = c.outDir ?? resultsDir();
    const startedAt = old?.startedAt ?? new Date().toISOString();
    const result = await runBench({
      about: { version, suite, clean: true, ...(c.open ? { open: c.open } : {}) },
      earlier: { startedAt, trials: old?.trials ?? [] },
      ...(c.maxUsd !== undefined ? { maxUsd: c.maxUsd } : {}),
      ...(c.signal ? { signal: c.signal } : {}),
      save: (r) => saveReport(r, dir),
      keepEvidence: async (t, text) => {
        const folder = `${reportBase({ startedAt, dryRun: Boolean(c.dryRun) }, dir)}-failures`;
        await mkdir(folder, { recursive: true });
        const name = `${t.task}.${t.config.replace(/[^\w-]+/g, '-')}.${t.trial}.txt`;
        await writeFile(join(folder, name), text);
        return join(basename(folder), name);
      },
      tasks, configs, k, retries, dryRun: Boolean(c.dryRun), available, brain, learner, repoConfig: open?.repoConfig,
      onTrial: (t, done, total) => log(`  [${done}/${total}] ${t.passed ? '✓' : '✗'} ${t.task} · ${t.config} · rerun ${t.trial}${t.note ? ` · ${t.note}` : ''}`),
    });
    return result;
  };
  const result = c.dryRun ? await withStandIns(go) : await withoutOwnSetup(go);
  if (!result) return undefined;
  if (result.stopped?.budget) log(`Stopped early: the spending cap was reached (${result.stopped.reason}).`);
  else if (result.stopped?.person) log('Stopped. Finished trials are saved.');
  else if (result.stopped) log(`Stopped early: a usage limit ran out (${result.stopped.reason}).${result.stopped.resetsAt ? ` Resets ${new Date(result.stopped.resetsAt).toISOString().slice(0, 16).replace('T', ' ')} UTC.` : ''}`);
  const file = await saveReport(result, c.outDir);
  for (const t of result.trials.filter((x) => x.unusable)) log(`Left out: ${result.configs.find((x) => x.id === t.config)?.label ?? t.config} (${t.note}).`);
  for (const row of summarize(result).filter((x) => x.n)) log(`${row.config.label.padEnd(26)} pass ${pct(row.rate).padStart(4)} ±${pts(row.noise)} pts · ${costOf(row)}/task · ${secs(row.meanMs)}`);
  const alone = result.configs.filter((x) => x.mode === 'single');
  const managed = result.configs.find((x) => x.mode === 'manager');
  for (const x of managed ? alone : []) {
    const v = costVerdict(result, managed!.id, x.id);
    if (v) log(`Same quality at lower cost than ${x.label}? ${v.verdict}.`);
  }
  if (result.stopped) log(`Carry on later: noctis bench --resume ${file.replace(/\.md$/, '.json')}`);
  log(`Report: ${file}`);
  return file;
}
