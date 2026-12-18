import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { benchReport, buildsDir, freeModels, heldOutPasses, loadTasks, managerLimit, openSetup, runBench, summarize, tasksDir, type BenchConfig, type BenchTask, type Trial } from '../src/core/bench.js';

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
  const configs: BenchConfig[] = [{ id: 'single:opencode', label: 'opencode alone', mode: 'single', harness: 'opencode' }, { id: 'kaizen', label: 'Ellery (rule router)', mode: 'manager' }];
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
