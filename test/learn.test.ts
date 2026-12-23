import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { benchCommand, compare, expectedRuns, benchConfigs, summarize, type BenchResult } from '../src/core/bench.js';
import { pickBackends } from '../src/core/chat.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { DEFAULT_LEARN, indexFile, Learner, learnReport, loadLearner, loadParts, reward, seeded, wilson, type LabelledPart } from '../src/core/learn.js';
import type { LogEntry } from '../src/core/log.js';
import { managerBrain } from '../src/core/manager.js';
import { orchestrate } from '../src/core/orchestrate.js';
import { route, type Reorder } from '../src/core/router.js';
import type { HarnessId, TaskKind } from '../src/core/types.js';

process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-learn-home-'));
const FAKE_BIN = resolve(process.cwd(), 'test', 'fixtures', 'bin');

/** A synthetic finished part: one try by `harness` that passed verify or failed. */
function part(i: number, harness: HarnessId, passed: boolean, kind: TaskKind = 'implement', extra: Partial<LabelledPart> = {}): LabelledPart {
  return {
    kind: 'part', planId: `plan-${i}`, partId: 'a',
    features: { taskKind: kind, promptChars: 200 + (i % 50) * 10, files: i % 3, dependsOn: 0, skills: 0, node: false, combine: false },
    candidates: [{ harness: 'claude' }, { harness: 'codex' }], chosenBy: 'router',
    tries: [{ harness, status: passed ? 'passed' : 'failed', verified: passed, costUsd: 0.05, tokens: 5000 }],
    status: passed ? 'passed' : 'failed', ...extra,
  };
}

/** `n` parts of a kind where codex passes 9 in 10 and claude 2 in 10. */
function codexWins(n: number, kind: TaskKind = 'implement'): LabelledPart[] {
  return Array.from({ length: n }, (_, i) => (i % 2 ? part(i, 'codex', i % 10 !== 1, kind) : part(i, 'claude', i % 10 < 4 && i % 10 !== 0, kind)));
}

const F = { taskKind: 'implement', promptChars: 300, files: 1, dependsOn: 0, skills: 0, node: false, combine: false };
const both = new Set<HarnessId>(['claude', 'codex']);

test('the learner picks up a clear preference from synthetic rows and the router follows it', () => {
  const l = Learner.fromParts(codexWins(60), { ...DEFAULT_LEARN, epsilon: 0 }, seeded(7));
  assert.equal(l.rows('implement'), 60);
  let codexFirst = 0;
  for (let i = 0; i < 100; i++) if (l.choose('implement', F, ['claude', 'codex']).order[0] === 'codex') codexFirst++;
  assert.ok(codexFirst >= 95, `codex went first ${codexFirst} of 100 times`);
  const c = l.choose('implement', F, ['claude', 'codex']);
  const codex = c.scored!.find((s) => s.harness === 'codex')!;
  assert.ok(codex.mean > c.scored!.find((s) => s.harness === 'claude')!.mean);
  assert.ok(codex.p > 0.95);

  // Through route(): the rule order puts claude first for implement work; the learner swaps it.
  const reorder: Reorder = (k, hs) => l.choose(k, F, hs).order;
  assert.equal(route('implement', both, DEFAULT_CONFIG).harness, 'claude');
  assert.equal(route('implement', both, DEFAULT_CONFIG, undefined, undefined, undefined, reorder).harness, 'codex');
  // A low-fuel agent still goes last whatever the learner thinks.
  const fuel = new Map([['codex', { state: 'low' as const }]]);
  assert.equal(route('implement', both, DEFAULT_CONFIG, undefined, fuel, undefined, reorder).harness, 'claude');
});

test('below the row threshold the learner changes nothing', () => {
  const l = Learner.fromParts(codexWins(29), DEFAULT_LEARN, seeded(1));
  const c = l.choose('implement', F, ['claude', 'codex']);
  assert.equal(c.active, false);
  assert.deepEqual(c.order, ['claude', 'codex']);
  assert.equal(c.p, undefined, 'nothing scored, nothing to log');
  assert.equal(route('implement', both, DEFAULT_CONFIG, undefined, undefined, undefined, (k, hs) => l.choose(k, F, hs).order).harness, 'claude');
  // Rows of another kind do not count toward this one.
  const other = Learner.fromParts([...codexWins(29), ...codexWins(40, 'debug')], DEFAULT_LEARN);
  assert.equal(other.active('implement'), false);
  assert.equal(other.active('debug'), true);
  // The threshold is configurable.
  assert.equal(Learner.fromParts(codexWins(29), { ...DEFAULT_LEARN, minRows: 10 }).active('implement'), true);
});

test('the learner never overrides an agent the manager, the config or the person named', () => {
  let calls = 0;
  const pushy: Reorder = (_k, hs) => (calls++, [...hs].reverse());
  assert.equal(route('implement', both, DEFAULT_CONFIG, { harness: 'claude' }, undefined, undefined, pushy).harness, 'claude');
  assert.equal(route('implement', both, { ...DEFAULT_CONFIG, profiles: { implement: { harness: 'claude' } } }, undefined, undefined, undefined, pushy).harness, 'claude');
  assert.equal(calls, 0, 'not even consulted');
  assert.equal(route('implement', both, DEFAULT_CONFIG, undefined, undefined, undefined, pushy).harness, 'codex');
  assert.equal(calls, 1);
});

test('logged probabilities are exact for the epsilon mix and sum to one', () => {
  const eps = 0.2;
  const l = Learner.fromParts(codexWins(60), { ...DEFAULT_LEARN, epsilon: eps }, seeded(3));
  let explored = 0;
  for (let i = 0; i < 400; i++) {
    const c = l.choose('implement', F, ['claude', 'codex']);
    const sum = c.scored!.reduce((s, x) => s + x.p, 0);
    assert.ok(Math.abs(sum - 1) < 1e-3, `probabilities sum to ${sum}`);
    for (const s of c.scored!) assert.ok(s.p >= eps / 2 - 1e-9, 'every candidate keeps at least epsilon / K');
    assert.equal(c.p, c.scored!.find((s) => s.harness === c.chosen)!.p);
    assert.equal(c.epsilon, eps);
    if (c.explored) explored++;
  }
  assert.ok(explored > 40 && explored < 130, `explored ${explored} of 400 (expect about 80)`);
  // One candidate: certain, no exploration.
  const one = l.choose('implement', F, ['claude']);
  assert.equal(one.p, 1);
  assert.equal(one.epsilon, 0);
});

test('rewards: verified pass, kept work, low cost and no limit win; drops, failures and limits lose', () => {
  const pass = { harness: 'claude', status: 'passed', verified: true };
  assert.equal(reward(pass, true, {}), 1);
  assert.equal(reward(pass, true, { keep: true, taken: true }), 1.5);
  assert.equal(reward(pass, true, { keep: false }), 0.5);
  assert.equal(reward({ ...pass, verified: false }, true, {}), -0.25);
  assert.equal(reward({ harness: 'claude', status: 'error', limit: true }, false, {}), -0.25);
  assert.ok(reward({ ...pass, costUsd: 2, tokens: 400_000 }, true, {}) < reward({ ...pass, costUsd: 0.01, tokens: 1000 }, true, {}));
  const [lo, hi] = wilson(9, 10);
  assert.ok(lo > 0.5 && lo < 0.6 && hi > 0.98, `wilson 9/10 = ${lo}–${hi}`);
});

test('rows come from every indexed repo with verdicts joined; "learn": false turns it off', async () => {
  const repos = [mkdtempSync(join(tmpdir(), 'kz-learn-a-')), mkdtempSync(join(tmpdir(), 'kz-learn-b-'))];
  repos.forEach((repo, r) => {
    mkdirSync(join(repo, '.kaizen'));
    const rows: LogEntry[] = codexWins(20).map((p) => ({ ...p, planId: `${p.planId}-${r}` }));
    rows.push({ kind: 'verdict', planId: `plan-1-${r}`, keep: true, parts: [{ id: 'a', harness: 'codex', taken: true }] });
    writeFileSync(join(repo, '.kaizen', 'manager-log.jsonl'), rows.map((x) => JSON.stringify(x)).join('\n') + '\n{"torn":');
  });
  writeFileSync(indexFile(), JSON.stringify(repos));
  const parts = await loadParts();
  assert.equal(parts.length, 40);
  assert.equal(parts.filter((p) => p.keep === true && p.taken === true).length, 2);
  const l = (await loadLearner({}))!;
  assert.equal(l.rows('implement'), 40);
  assert.equal(l.active('implement'), true);
  assert.match(learnReport(l), /implement: 40 labelled parts · learner reorders agents[\s\S]*codex\s+20 tries · pass 80% \(95% \d+%–\d+%\)[\s\S]*kept 2/);
  assert.equal(await loadLearner({ learn: false }), undefined);
  assert.equal((await loadLearner({ learn: { minRows: 50 } }))!.active('implement'), false);
  writeFileSync(indexFile(), '[]');
});

function passingRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'kz-learn-repo-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'demo', type: 'module', scripts: { test: 'node --test' } }));
  writeFileSync(join(repo, 'ok.test.js'), "import { test } from 'node:test';\ntest('ok', () => {});\n");
  writeFileSync(join(repo, '.gitignore'), '.kaizen/\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  mkdirSync(join(repo, '.kaizen'));
  writeFileSync(join(repo, '.kaizen', 'config.json'), JSON.stringify({ verify: 'node --test', manager: { approve: 'auto' } }));
  return repo;
}

async function withStandIn<T>(fn: () => Promise<T>): Promise<T> {
  const old = process.env.PATH;
  process.env.PATH = [FAKE_BIN, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  try {
    return await fn();
  } finally {
    process.env.PATH = old;
  }
}

test('a plan logs what the learner scored for router-picked parts, and nothing for named ones', async () => {
  await withStandIn(async () => {
    const repo = passingRepo();
    const brain = (await managerBrain(await pickBackends()))!;
    const learner = Learner.fromParts(Array.from({ length: 30 }, (_, i) => part(i, 'claude', true)), { ...DEFAULT_LEARN, epsilon: 0 }, seeded(5));
    const plan = await orchestrate({
      repo, request: 'two files', text: 'Two parts.', config: { ...DEFAULT_CONFIG, verify: 'node --test', manager: { approve: 'auto' } },
      available: new Set(['claude']), brain, memory: '', learner, fuel: new Map(),
      subtasks: [
        { id: 'a', title: 'A', kind: 'implement', prompt: 'WRITE a.txt', files: ['a.txt'] },
        { id: 'b', title: 'B', kind: 'implement', harness: 'claude', prompt: 'WRITE b.txt', files: ['b.txt'] },
      ],
    });
    assert.deepEqual(plan.subtasks.map((s) => s.status), ['passed', 'passed']);
    const rows = readFileSync(join(repo, '.kaizen', 'manager-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.kind === 'part');
    const a = rows.find((r) => r.partId === 'a');
    const b = rows.find((r) => r.partId === 'b');
    assert.equal(a.chosenBy, 'learner');
    assert.deepEqual({ chosen: a.learned.chosen, p: a.learned.p, rows: a.learned.rows }, { chosen: 'claude', p: 1, rows: 30 });
    assert.equal(a.learned.scored[0].harness, 'claude');
    assert.equal(b.chosenBy, 'manager');
    assert.equal(b.learned, undefined);
    assert.ok(JSON.parse(readFileSync(indexFile(), 'utf8')).includes(resolve(repo)), 'the repo joins the global index');
  });
});

test('bench noise statistics: identical configurations are within noise, rerun spread widens the floor', () => {
  const trials = (config: string, pattern: boolean[][]) => pattern.flatMap((round, t) => round.map((passed, i) => ({ task: `t${i}`, config, trial: t + 1, passed, costUsd: 0.1, tokens: 100, ms: 10, runs: 1 })));
  const r: BenchResult = {
    startedAt: '2026-11-27T00:00:00.000Z', endedAt: '', dryRun: true, k: 3, retries: 0, tasks: ['t0', 't1', 't2', 't3'], learner: null,
    configs: [{ id: 'kaizen', label: 'K', mode: 'manager' }, { id: 'same', label: 'S', mode: 'learned' }, { id: 'flaky', label: 'F', mode: 'single', harness: 'x' }],
    trials: [
      ...trials('kaizen', [[true, true, false, false], [true, true, false, false], [true, true, false, false]]),
      ...trials('same', [[true, true, false, false], [true, true, false, false], [true, true, false, false]]),
      ...trials('flaky', [[true, true, true, true], [false, false, false, false], [true, true, false, false]]),
    ],
  };
  const [k, same, flaky] = summarize(r);
  assert.equal(k!.rate, 0.5);
  assert.equal(compare(same!, k!).verdict, 'within rerun noise');
  assert.deepEqual(flaky!.flaky, ['t0', 't1', 't2', 't3']);
  assert.ok(flaky!.noise > k!.noise, 'rerun spread raises the floor');
  assert.deepEqual(expectedRuns(8, benchConfigs(['claude', 'codex']), 3, 2), { runs: 120, upTo: 8 * 3 * (3 + 2 * 3) });
});

test('noctis bench --dry-run runs every configuration k times with stand-ins and writes a report with the noise floor', async () => {
  const out = mkdtempSync(join(tmpdir(), 'kz-bench-out-'));
  const lines: string[] = [];
  const home = process.env.KAIZEN_HOME;
  const file = await benchCommand({ dryRun: true, k: 3, retries: 0, tasks: ['slugify', 'sum-to'], outDir: out, log: (l) => lines.push(l), confirm: async () => assert.fail('a dry run never asks') });
  assert.equal(process.env.KAIZEN_HOME, home, 'environment restored');
  assert.ok(file && existsSync(file));
  assert.match(lines.join('\n'), /Learning router left out[\s\S]*2 tasks × 3 reruns × 3 configurations[\s\S]*That is 18 agent runs/);
  const md = readFileSync(file!, 'utf8');
  assert.match(md, /Dry run/);
  assert.match(md, /95% noise floor/);
  assert.match(md, /## Differences against Noctis \(rule router\)/);
  assert.match(md, /within rerun noise/);
  assert.match(md, /2 to 5 points/);
  // The stand-in fixes slug.js (so slugify passes every time) and solves nothing else.
  assert.match(md, /\| slugify \| 3\/3 \| 3\/3 \|/);
  assert.match(md, /\| sum-to \| 0\/3 \| 0\/3 \|/);
  const raw = JSON.parse(readFileSync(file!.replace(/\.md$/, '.json'), 'utf8')) as BenchResult;
  assert.equal(raw.trials.length, 18);
  assert.ok(raw.trials.every((t) => t.costUsd > 0 && t.ms > 0), 'cost and time recorded for every trial');
});

test('a real bench asks before spending usage, and stops on no', async () => {
  // Stand-ins on PATH keep this test free even if the answer were yes.
  await withStandIn(async () => {
    const lines: string[] = [];
    let asked = '';
    const file = await benchCommand({ k: 1, tasks: ['slugify'], log: (l) => lines.push(l), confirm: async (q) => ((asked = q), false) });
    assert.equal(file, undefined);
    assert.match(asked, /spend your agents' usage/);
    assert.match(lines.join('\n'), /That is 3 agent runs, up to 5[\s\S]*Nothing ran/);
  });
});

test('Kai sees each agent\'s verified record and the most similar past parts when it plans', async () => {
  const { routingHistory } = await import('../src/core/learn.js');
  const f = { taskKind: 'implement', promptChars: 100, files: 1, dependsOn: 0, skills: 0, node: false, combine: false };
  const part = (title: string, tries: Array<{ harness: string; status: string; costUsd?: number; limit?: boolean }>, keep?: boolean) => ({ kind: 'part' as const, planId: 'p', partId: title, title, features: f, candidates: [], chosenBy: 'router' as const, tries, status: tries.at(-1)!.status, ...(keep === undefined ? {} : { keep, taken: true }) });
  const parts = [
    part('Add members table with RLS', [{ harness: 'codex', status: 'passed', costUsd: 0.1 }], true),
    part('Add events table', [{ harness: 'codex', status: 'passed', costUsd: 0.2 }]),
    part('Add login page', [{ harness: 'claude', status: 'failed' }, { harness: 'codex', status: 'passed' }], false),
    part('Fix flaky date test', [{ harness: 'claude', status: 'passed' }]),
    part('Write docs', [{ harness: 'claude', status: 'passed' }]),
    part('Big refactor', [{ harness: 'claude', status: 'error', limit: true }]),
  ];
  const text = routingHistory(parts as any, 'add a payments table for members', { minTries: 2 });
  assert.match(text, /codex: 3\/3 passed/);
  assert.match(text, /claude: 2\/3 passed/, 'a limit hit is not a failure of the agent');
  assert.match(text, /about \$0\.15 a try/);
  assert.match(text, /codex[^\n]*kept 1 and dropped 1/);
  assert.match(text, /"Add members table with RLS" \(implement\): codex passed, kept/);
  assert.doesNotMatch(text, /Write docs/, 'unrelated parts are not listed as similar');
  assert.equal(routingHistory([], 'anything'), '');
});
