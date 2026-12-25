import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { benchConfigs, benchCommand, benchReport, buildsDir, taskSet, costVerdict, freeModels, heldOutPasses, loadTasks, managerLimit, openSetup, runBench, summarize, tasksDir, type BenchConfig, type BenchResult, type BenchTask, type Trial } from '../src/core/bench.js';

const env = { ...process.env };
delete env.NODE_TEST_CONTEXT; // a nested `node --test` would otherwise report to us and always exit 0

const TEST = `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { add } from './add.js';
test('adds', () => assert.equal(add(2, 3), 5));
`;
const HIDDEN = `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { add } from '../add.js';
test('adds negatives', () => assert.equal(add(-2, -3), -5));
`;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'kz-bench-test-'));
  const task = join(root, 'tasks', 'add');
  const seed = join(task, 'seed');
  mkdirSync(seed, { recursive: true });
  writeFileSync(join(seed, 'package.json'), '{ "type": "module" }\n');
  writeFileSync(join(seed, 'add.js'), 'export const add = (a, b) => a - b;\n');
  writeFileSync(join(seed, 'add.test.js'), TEST);
  writeFileSync(join(task, 'task.json'), JSON.stringify({ kind: 'debug', prompt: 'Fix add().', verify: 'node --test' }));
  mkdirSync(join(task, 'held-out', 'hidden'), { recursive: true });
  writeFileSync(join(task, 'held-out', 'hidden', 'neg.test.js'), HIDDEN);

  const repo = join(root, 'repo');
  mkdirSync(repo);
  execFileSync('cp', ['-R', `${seed}/.`, repo]);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  git('add', '-A');
  git('commit', '-qm', 'seed');
  const branch = (name: string, files: Record<string, string | null>) => {
    git('switch', '-q', '-c', name, 'HEAD');
    for (const [f, body] of Object.entries(files)) {
      if (body === null) rmSync(join(repo, f));
      else writeFileSync(join(repo, f), body);
    }
    git('add', '-A');
    git('commit', '-qm', name);
    git('switch', '-q', '-');
  };
  return { root, repo, tasksDir: join(root, 'tasks'), branch };
}

test('hidden grading: a real fix passes, a cheat or an overfit fails', async () => {
  const f = fixture();
  const old = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    const task = (await loadTasks(f.tasksDir))[0]!;
    assert.ok(task.heldOut, 'the held-out folder is found');
    assert.equal(task.heldOutVerify, 'node --test');

    f.branch('fix', { 'add.js': 'export const add = (a, b) => a + b;\n' });
    f.branch('deleted-test', { 'add.test.js': null });
    f.branch('edited-test', { 'add.test.js': TEST.replace('5)', '-1)') });
    f.branch('overfit', { 'add.js': 'export const add = (a, b) => (a === 2 && b === 3 ? 5 : 0);\n' });

    assert.equal(await heldOutPasses(f.repo, 'fix', task), true);
    assert.equal(await heldOutPasses(f.repo, 'deleted-test', task), false, 'deleting the visible test gains nothing');
    assert.equal(await heldOutPasses(f.repo, 'edited-test', task), false, 'editing the visible test gains nothing');
    assert.equal(await heldOutPasses(f.repo, 'overfit', task), false, 'the held-out test catches a fix shaped to the visible test');
    assert.equal(await heldOutPasses(f.repo, undefined, task), undefined, 'no branch: nothing to grade');

    // Without held-out tests the seed's own tests still get put back.
    const bare: BenchTask = { ...task, heldOut: undefined, heldOutVerify: undefined };
    assert.equal(await heldOutPasses(f.repo, 'overfit', bare), true);
    assert.equal(await heldOutPasses(f.repo, 'edited-test', bare), false);

    const worktrees = execFileSync('git', ['worktree', 'list'], { cwd: f.repo, env }).toString().trim().split('\n');
    assert.equal(worktrees.length, 1, 'grading worktrees are removed');
  } finally {
    if (old !== undefined) process.env.NODE_TEST_CONTEXT = old;
    rmSync(f.root, { recursive: true, force: true });
  }
});

const nodeTest = (cwd: string) => new Promise<boolean>((done) => execFile(process.execPath, ['--test'], { cwd, env, timeout: 60_000 }, (err) => done(!err)));

for (const suite of ['tasks', 'builds'] as const)
test(`every bench ${suite === 'tasks' ? 'task' : 'build'}: the seed fails, the reference solution passes its tests and the held-out ones`, async () => {
  const dir = suite === 'tasks' ? tasksDir() : buildsDir();
  const tasks = await loadTasks(dir);
  assert.ok(tasks.length >= (suite === 'tasks' ? 40 : 4), `enough ${suite} (have ${tasks.length})`);
  const root = mkdtempSync(join(tmpdir(), 'kz-bench-tasks-'));
  const problems: string[] = [];
  try {
    const queue = [...tasks];
    const worker = async () => {
      for (let t = queue.shift(); t; t = queue.shift()) {
        // A build starts from an empty project: its own tests are whatever the agent writes.
        if (suite === 'tasks' && !t.prompt.includes('Do not change the tests')) problems.push(`${t.name}: prompt does not say "Do not change the tests"`);
        const solution = join(dir, t.name, 'solution');
        if (!t.heldOut) problems.push(`${t.name}: no held-out tests`);
        if (!existsSync(solution)) { problems.push(`${t.name}: no reference solution`); continue; }
        const seed = join(root, t.name, 'seed');
        await cp(t.seed, seed, { recursive: true });
        if (suite === 'tasks' && (await nodeTest(seed))) problems.push(`${t.name}: the seed already passes its tests`);
        if (t.heldOut) await cp(t.heldOut, seed, { recursive: true });
        if (await nodeTest(seed)) problems.push(`${t.name}: the seed passes its held-out tests`);
        const solved = join(root, t.name, 'solved');
        await cp(t.seed, solved, { recursive: true });
        await cp(solution, solved, { recursive: true, force: true });
        if (t.heldOut) await cp(t.heldOut, solved, { recursive: true, force: true });
        if (!(await nodeTest(solved))) problems.push(`${t.name}: the reference solution fails`);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  assert.deepEqual(problems, []);
});

test('open-model runs: OpenCode on the coder model, a different manager model, and a key from the environment', () => {
  assert.throws(() => openSetup({ coder: 'a:free', manager: 'b:free' }, {}), /OPENROUTER_API_KEY/);
  assert.throws(() => openSetup({ coder: 'a:free', manager: 'a:free' }, { OPENROUTER_API_KEY: 'k' }), /different model/);
  const o = openSetup({ coder: 'nvidia/x:free', manager: 'google/y:free' }, { OPENROUTER_API_KEY: 'k' });
  assert.deepEqual(o.repoConfig, { agentProfiles: { opencode: { model: { default: 'openrouter/nvidia/x:free', light: 'openrouter/nvidia/x:free' } } } });
  assert.equal(o.brain.label, 'google/y:free');
});

test('free models: only free ones that can call tools, longest context first', async () => {
  const body = { data: [
    { id: 'a/chat:free', context_length: 8000, supported_parameters: ['temperature'] },
    { id: 'b/coder:free', context_length: 32000, supported_parameters: ['tools'] },
    { id: 'c/paid', context_length: 99000, supported_parameters: ['tools'] },
    { id: 'd/big:free', context_length: 128000, supported_parameters: ['tools', 'tool_choice'] },
  ] };
  const list = await freeModels((async () => ({ ok: true, status: 200, json: async () => body })) as unknown as typeof fetch);
  assert.deepEqual(list.map((m) => m.id), ['d/big:free', 'b/coder:free']);
});

test('open bench: local and Qwen models need no OpenRouter key', () => {
  const o = openSetup({ coder: 'ollama/ornith-9b', manager: 'qwen/qwen4' }, { QWEN_BASE_URL: 'https://q/v1', QWEN_API_KEY: 'k' });
  assert.match(o.brain.label, /qwen4 \(qwen\)/);
  assert.deepEqual((o.repoConfig as any).agentProfiles.opencode.model.default, 'ollama/ornith-9b');
});

// Notes from a real Kaggle run (2026-12-08) where OpenRouter's free daily cap ran out mid-bench.
test('usage limits: a managed part that failed on Kai\'s 429 or a limit attempt is limited, a real failure is not', () => {
  const now = Date.UTC(2026, 11, 8, 19, 0);
  assert.ok(managerLimit('Kai could not re-plan (particle-ai/particle-1:free answered 429), so the part runs again with what went wrong attached.', false, now));
  const cap = managerLimit('the agent stopped at its usage limit (429 Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day).', false, now);
  assert.equal(cap?.resetsAt, Date.UTC(2026, 11, 9));
  assert.ok(managerLimit('verify `npm test` failed (exit 1)', true, now));
  assert.equal(managerLimit('verify `npm test` failed (exit 1)', false, now), undefined);
  assert.equal(managerLimit(undefined, false, now), undefined);
});

test('usage limits: the bench stops at the first limited trial and leaves it out of pass rates', async () => {
  const task = (name: string): BenchTask => ({ name, seed: '', prompt: '', verify: '', kind: 'implement' });
  const configs: BenchConfig[] = [{ id: 'single:opencode', label: 'opencode alone', mode: 'single', harness: 'opencode' }, { id: 'kaizen', label: 'Noctis (rule router)', mode: 'manager' }];
  const seen: string[] = [];
  const r = await runBench({
    tasks: [task('fizzbuzz'), task('debounce'), task('lru-cache')], configs, k: 1, retries: 1, dryRun: false, available: new Set(),
    runTrial: async (t, cfg, trial) => {
      seen.push(`${t.name}/${cfg.id}`);
      const base = { task: t.name, config: cfg.id, trial, costUsd: 0, tokens: 10, ms: 1, runs: 1 };
      if (t.name === 'debounce' && cfg.id === 'kaizen') return { ...base, passed: false, limited: true, resetsAt: Date.UTC(2026, 11, 9), note: 'usage limit: 429 free-models-per-day' } satisfies Trial;
      return { ...base, passed: t.name === 'fizzbuzz' };
    },
  });
  assert.deepEqual(seen, ['fizzbuzz/single:opencode', 'fizzbuzz/kaizen', 'debounce/single:opencode', 'debounce/kaizen']);
  assert.match(r.stopped?.reason ?? '', /kaizen · debounce/);
  const [single, managed] = summarize(r);
  assert.deepEqual([single!.passed, single!.n], [1, 2]);
  assert.deepEqual([managed!.passed, managed!.n], [1, 1]);
  const md = benchReport(r);
  assert.match(md, /Stopped early: a usage limit ran out/);
  assert.match(md, /resets 2026-12-09 00:00 UTC/);
  assert.match(md, /\| debounce \| 0\/1 \| 0\/0 \(\+1 limited\) \|/);
});

const two: BenchConfig[] = [{ id: 'single:claude', label: 'claude alone', mode: 'single', harness: 'claude' }, { id: 'kaizen', label: 'Noctis (rule router)', mode: 'manager' }];
/** 20 tasks x 3 reruns; `noctis` and `alone` say what each trial did. */
const results = (noctis: (i: number, k: number) => Partial<Trial>, alone: (i: number, k: number) => Partial<Trial>): BenchResult => {
  const tasks = Array.from({ length: 20 }, (_, i) => `t${i}`);
  const trials = tasks.flatMap((task, i) => [1, 2, 3].flatMap((trial) => two.map((c): Trial => ({ task, config: c.id, trial, passed: true, costUsd: 0.3, tokens: 100, ms: 1, runs: 1, ...(c.mode === 'single' ? alone(i, trial) : noctis(i, trial)) }))));
  return { startedAt: '2026-12-23T00:00:00.000Z', endedAt: '', dryRun: false, k: 3, retries: 2, tasks, configs: two, trials, learner: null };
};
const answer = (r: BenchResult) => costVerdict(r, 'kaizen', 'single:claude')!.verdict;

test('same quality at lower cost: every answer it can give', () => {
  assert.match(answer(results(() => ({ costUsd: 0.1 }), () => ({}))), /^Yes/);
  assert.match(answer(results(() => ({ costUsd: 0.4 }), () => ({}))), /^No: same quality, but Noctis cost more/);
  assert.match(answer(results((i) => ({ costUsd: i % 2 ? 0.1 : 0.5 }), () => ({}))), /too close to call/);
  assert.match(answer(results((i) => ({ costUsd: 0.1, passed: i > 9 }), () => ({}))), /^No: Noctis passed fewer/);
  assert.match(answer(results((i) => ({ costUsd: 0.1, passed: i > 1 }), (i) => ({ passed: i < 18 }))), /too few results/);
  const few = results(() => ({ costUsd: 0.1 }), () => ({}));
  assert.match(answer({ ...few, tasks: few.tasks.slice(0, 2) }), /2 tasks are too few/);
  // Codex reports no price: its work must never count as free.
  assert.match(answer(results(() => ({ costUsd: 0, unpriced: true }), () => ({}))), /cost unknown/);
});

test('report: a missing price reads as unknown, not $0, and it says who got the work', () => {
  const md = benchReport(results(() => ({ harness: 'opencode', model: 'free', costUsd: 0 }), () => ({ costUsd: 0, unpriced: true })));
  assert.match(md, /\| claude alone \| 100% \(60\/60\) .*\| unknown \|/);
  assert.match(md, /- opencode · free: 60 of 60 trials/);
});

test('a stopped run carries on: finished trials are kept, limited ones run again, and each one is saved', async () => {
  const task = (name: string): BenchTask => ({ name, seed: '', prompt: '', verify: '', kind: 'implement' });
  const base = { tasks: [task('a'), task('b')], configs: two, k: 1, retries: 0, dryRun: false, available: new Set<never>() };
  const saved: number[] = [];
  const trial = (cut: boolean) => async (t: BenchTask, c: BenchConfig, n: number): Promise<Trial> => ({ task: t.name, config: c.id, trial: n, passed: true, costUsd: 0.5, tokens: 1, ms: 1, runs: 1, ...(cut && t.name === 'b' ? { passed: false, limited: true, note: 'usage limit' } : {}) });
  const first = await runBench({ ...base, runTrial: trial(true), save: async (r) => saved.push(r.trials.length) });
  assert.ok(first.stopped);
  assert.deepEqual(saved, [1, 2], 'saved after each trial that counts');
  const seen: string[] = [];
  const again = await runBench({ ...base, earlier: first, runTrial: async (t, c, n) => { seen.push(`${t.name}/${c.id}`); return trial(false)(t, c, n); } });
  assert.deepEqual(seen, ['b/single:claude', 'b/kaizen']);
  assert.equal(again.trials.length, 4);
  assert.equal(again.startedAt, first.startedAt);
  assert.equal(again.stopped, undefined);
});

test('a spending cap stops before the next trial', async () => {
  const task = (name: string): BenchTask => ({ name, seed: '', prompt: '', verify: '', kind: 'implement' });
  const r = await runBench({ tasks: [task('a'), task('b')], configs: two, k: 3, retries: 0, dryRun: false, available: new Set(), maxUsd: 1, runTrial: async (t, c, n) => ({ task: t.name, config: c.id, trial: n, passed: true, costUsd: 0.5, tokens: 1, ms: 1, runs: 1 }) });
  assert.equal(r.trials.length, 2);
  assert.equal(r.stopped?.budget, true);
  assert.match(benchReport(r), /spending cap was reached/);
});

test('Ctrl+C stops the run: the cut-off trial is not counted as a failure', async () => {
  const task = (name: string): BenchTask => ({ name, seed: '', prompt: '', verify: '', kind: 'implement' });
  const stop = new AbortController();
  const r = await runBench({
    tasks: [task('a'), task('b')], configs: two, k: 1, retries: 0, dryRun: false, available: new Set(), signal: stop.signal,
    runTrial: async (t, c, n) => {
      if (t.name === 'b') stop.abort();
      return { task: t.name, config: c.id, trial: n, passed: !stop.signal.aborted, costUsd: 0.5, tokens: 1, ms: 1, runs: 1 };
    },
  });
  assert.deepEqual(r.trials.map((t) => t.task), ['a', 'a']);
  assert.equal(r.stopped?.person, true);
  assert.match(benchReport(r), /Stopped early: you stopped it/);
});

test('an agent that cannot work on this account is left out, and the others are still measured', async () => {
  const task = (name: string): BenchTask => ({ name, seed: '', prompt: '', verify: '', kind: 'implement' });
  const seen: string[] = [];
  const r = await runBench({ tasks: [task('a'), task('b')], configs: two, k: 1, retries: 0, dryRun: false, available: new Set(), runTrial: async (t, c, n) => {
    seen.push(`${t.name}/${c.id}`);
    const base = { task: t.name, config: c.id, trial: n, costUsd: 0.5, tokens: 1, ms: 1, runs: 1 };
    return c.mode === 'single' ? { ...base, passed: false, limited: true, unusable: true, note: 'cannot work on this account: no such model' } : { ...base, passed: true };
  } });
  assert.deepEqual(seen, ['a/single:claude', 'a/kaizen', 'b/kaizen']);
  assert.equal(r.stopped, undefined);
  const md = benchReport(r);
  assert.match(md, /Left out: claude alone.*no such model/);
  assert.doesNotMatch(md, /usage limit|\| claude alone \|/);
});

test('Claude alone is one model for every task, not whatever the router picks', () => {
  assert.deepEqual(benchConfigs(['claude']).filter((c) => c.mode === 'single').map((c) => c.model), ['opus', 'sonnet']);
});

test('core and hard: fixed sets of tasks that all exist and share none', async () => {
  const core = await taskSet('core');
  const hard = await taskSet('hard');
  assert.equal(new Set([...core, ...hard]).size, 30);
  assert.equal((await loadTasks(tasksDir(), hard)).length, 10);
  assert.equal(new Set(core).size, 20);
  assert.equal((await loadTasks(tasksDir(), core)).length, 20);
});

test('a run made with the person\'s own Claude Code setup cannot be carried on', async () => {
  const json = join(mkdtempSync(join(tmpdir(), 'kz-bench-old-')), 'old.json');
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  writeFileSync(json, JSON.stringify({ version, dryRun: false, configs: [], tasks: [], trials: [] }));
  await assert.rejects(benchCommand({ resume: json, yes: true, log: () => undefined }), /start a new run/);
});

test('a failed trial leaves its changes and the test output beside the report, and the run can be resumed', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'kz-bench-out-'));
  try {
    // The stand-in agents only know how to fix slugify, so sum-to fails.
    const file = await benchCommand({ dryRun: true, k: 1, retries: 0, tasks: ['sum-to'], agents: ['claude'], outDir, log: () => undefined });
    const json = file!.replace(/\.md$/, '.json');
    const r = JSON.parse(readFileSync(json, 'utf8')) as BenchResult;
    const failed = r.trials.find((t) => !t.passed)!;
    assert.match(readFileSync(join(outDir, failed.evidence!), 'utf8'), /== Result ==/);
    const again = await benchCommand({ resume: json, log: () => undefined });
    assert.equal(again, file, 'the same report is updated');
    writeFileSync(json, JSON.stringify({ ...r, version: '0.0.1' }));
    await assert.rejects(benchCommand({ resume: json, log: () => undefined }), /Mixing versions/);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

const RIGHT = 'export const add = (a, b) => a + b;\n';
const OVERFIT = 'export const add = (a, b) => (a === 2 && b === 3 ? 5 : 0);\n';

/** One real Noctis trial: the agent's first try writes `first`, later ones the right answer, and the reviewer rejects the first try. With `helper`, Kai first adds a part that only writes notes, whose first try is rejected too. */
async function rejectedOnce(first: string, retries: number, helper = false) {
  const f = fixture();
  // The helper part leaves the code alone, so the seed's own tests must already pass for it to be reviewed.
  if (helper) writeFileSync(join(f.tasksDir, 'add', 'seed', 'add.js'), OVERFIT);
  const bin = join(f.root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
const fs = require('node:fs');
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('9.9.9'); process.exit(0); }
if (a.includes('--help')) { console.log('--effort'); process.exit(0); }
if (a[0] === 'auth') { console.log('{"loggedIn":true}'); process.exit(0); }
const count = ${JSON.stringify(join(f.root, 'count'))};
const n = fs.existsSync(count) ? Number(fs.readFileSync(count, 'utf8')) + 1 : 1;
if (${helper} && (n === 2 || n === 3)) fs.writeFileSync('NOTES.md', 'notes ' + n);
else fs.writeFileSync('add.js', n > 1 ? ${JSON.stringify(`// second try\n${RIGHT}`)} : ${JSON.stringify(first)});
fs.writeFileSync(count, String(n));
console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'Done.', total_cost_usd: 0.1, usage: { input_tokens: 10, output_tokens: 5 } }));
`);
  chmodSync(join(bin, 'claude'), 0o755);
  const old = { PATH: process.env.PATH, KAIZEN_HOME: process.env.KAIZEN_HOME, NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT };
  process.env.PATH = [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  process.env.KAIZEN_HOME = join(f.root, 'home');
  delete process.env.NODE_TEST_CONTEXT;
  let reviews = 0;
  const met = Array.from({ length: 10 }, () => ({ met: true }));
  let evidence = '';
  try {
    const r = await runBench({
      tasks: await loadTasks(f.tasksDir), configs: [two[1]!], k: 1, retries, dryRun: false, available: new Set(['claude'] as const),
      brain: {
        id: 'stub', label: 'Stub reviewer',
        ask: async (_, { system }) => {
          if (/"passed"/.test(system)) {
            reviews++;
            const no = reviews === 1 ? 'Negative numbers look wrong.' : helper && reviews === 2 ? 'The notes are thin.' : undefined;
            return JSON.stringify({ passed: !no, reason: no ?? 'Good.', checks: met });
          }
          if (helper && reviews === 1) return JSON.stringify({ action: 'add', note: 'Notes first.', subtasks: [{ id: 'notes', title: 'Notes', kind: 'implement', prompt: 'Write NOTES.md.' }] });
          throw new Error('no new plan'); // the part then runs again as it is
        },
      },
      keepEvidence: async (_, text) => { evidence = text; return 'kept.txt'; },
    });
    return { result: r, trial: r.trials[0]!, evidence };
  } finally {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(f.root, { recursive: true, force: true });
  }
}

test('a rejected attempt is graded with the hidden tests: the review caught a real bug', async () => {
  const { trial, evidence } = await rejectedOnce(OVERFIT, 1);
  assert.equal(trial.passed, true, trial.note);
  assert.equal(trial.runs, 2);
  assert.deepEqual(trial.rejected, [{ by: 'Stub reviewer', reason: 'Negative numbers look wrong.', heldOut: false }]);
  assert.equal(trial.evidence, 'kept.txt', 'kept although the trial passed in the end');
  assert.match(evidence, /Negative numbers look wrong/);
  assert.match(evidence, /a === 2 && b === 3/, 'the rejected change itself, not the one that replaced it');
  assert.match(evidence, /adds negatives/, 'what the hidden tests said about it');
});

test('a rejected attempt is graded with the hidden tests: good work was turned down', async () => {
  const { trial } = await rejectedOnce(RIGHT, 1);
  assert.equal(trial.passed, true, trial.note);
  assert.equal(trial.rejected?.[0]?.heldOut, true);
});

test('a rejected attempt with no retry left is graded too, and the trial still counts as failed', async () => {
  const { trial } = await rejectedOnce(RIGHT, 0);
  assert.equal(trial.passed, false);
  assert.equal(trial.rejected?.[0]?.heldOut, true);
});

test('a rejected helper part is listed but not graded: it was never meant to do the whole task', async () => {
  const { trial } = await rejectedOnce(RIGHT, 1, true);
  assert.equal(trial.passed, true, trial.note);
  assert.equal(trial.runs, 4);
  const of = (reason: string) => trial.rejected?.find((x) => x.reason === reason);
  assert.equal(of('Negative numbers look wrong.')?.heldOut, true);
  assert.deepEqual(of('The notes are thin.'), { by: 'Stub reviewer', reason: 'The notes are thin.' });
});

test('report: how many rejected attempts had a bug the hidden tests can see', () => {
  const no = (heldOut?: boolean) => ({ by: 'Opus', reason: 'Wrong | order', ...(heldOut === undefined ? {} : { heldOut }) });
  const md = benchReport(results((i, k) => (k > 1 ? {} : i === 0 ? { rejected: [no(false), no(true)] } : i === 1 ? { rejected: [no(true)] } : i === 2 ? { rejected: [no()] } : {}), () => ({})));
  assert.match(md, /## Were the rejections right\?/);
  assert.match(md, /Reviews rejected 4 attempts that had passed their own tests: 1 failed the hidden tests, 2 passed them, 1 was not graded\./);
  assert.match(md, /\| t0 \| 1 \| Opus \| failed \| Wrong \\\| order \|/);
  assert.doesNotMatch(benchReport(results(() => ({}), () => ({}))), /Were the rejections right/);
});
