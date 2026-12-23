import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { pickBackends } from '../src/core/chat.js';
import { managerSystem, parseDecision, parseRecovery } from '../src/core/manager.js';
import { forgetNotes, mergeNotes } from '../src/core/memory.js';
import { decidePlan, filesOverlap, savePlan, type OrchestraEvent } from '../src/core/orchestrate.js';
import { RunStore } from '../src/core/store.js';
import { decide as decideRun } from '../src/core/review.js';
import { managerTurn, type ManagerEvent } from '../src/core/turn.js';

// These tests are about the manager itself; test/adapt.test.ts covers when Noctis skips it.
process.env.KAIZEN_ADAPT ??= 'off';

const FAKE_BIN = resolve(process.cwd(), 'test', 'fixtures', 'bin');

function repoWith(manager: object = {}): string {
  const repo = mkdtempSync(join(tmpdir(), 'kz-hard-'));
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
  writeFileSync(join(repo, '.kaizen', 'config.json'), JSON.stringify({ verify: 'node --test', manager: { approve: 'auto', ...manager } }));
  return repo;
}

async function scenario(name: string, manager: object = {}) {
  const old = process.env.PATH;
  process.env.PATH = [FAKE_BIN, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  try {
    const repo = repoWith(manager);
    const events: OrchestraEvent[] = [];
    const r = await managerTurn({
      message: `scenario ${name}`,
      history: [],
      repo,
      backends: await pickBackends(),
      emit: (e: ManagerEvent) => { if (e.type === 'orchestra') events.push(e.event); },
    });
    const order = events.flatMap((e) => (e.type === 'subtask' ? [`${e.id}:${e.status}`] : []));
    return { repo, plan: r.plan!, events, order, text: r.text };
  } finally {
    process.env.PATH = old;
  }
}

test('file overlap: same file, folder and file, ./ prefixes; disjoint files do not overlap', () => {
  assert.ok(filesOverlap(['src/a.ts'], ['./src/a.ts']));
  assert.ok(filesOverlap(['src/'], ['src/a.ts']));
  assert.ok(!filesOverlap(['src/a.ts'], ['src/ab.ts']));
  assert.ok(!filesOverlap([], ['x']));
  assert.ok(!filesOverlap(undefined, undefined));
});

test('notes can be corrected, plans can be bigger, and project notes stay out of the cached system prompt', () => {
  const doc = mergeNotes('# app\n\n## Remembered\n', ['Uses npm', 'Deploys to Fly']);
  const after = forgetNotes(doc, ['"uses npm"']);
  assert.doesNotMatch(after, /Uses npm/);
  assert.match(after, /Deploys to Fly/);
  assert.equal(forgetNotes(after, ['x']), after, 'too short to match safely');
  const d = parseDecision(JSON.stringify({ action: 'reply', text: 'ok', forget: ['Uses npm'] }), { available: ['claude'], inRepo: true });
  assert.deepEqual(d.forget, ['Uses npm']);
  const many = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, prompt: `do ${i}` }));
  const big = parseDecision(JSON.stringify({ action: 'plan', text: 't', subtasks: many }), { available: ['claude'], inRepo: true, maxParts: 8 });
  assert.equal(big.action === 'plan' ? big.subtasks.length : 0, 8);
  const ctx = { available: ['claude' as const], capabilities: '- claude: x', inRepo: true };
  assert.equal(managerSystem(ctx), managerSystem(ctx), 'byte-identical across turns');
  assert.doesNotMatch(managerSystem(ctx), /Project notes/);
});

test('recovery decisions are parsed safely', () => {
  assert.deepEqual(parseRecovery('{"action":"retry","prompt":"p2","harness":"codex","note":"n"}', ['claude', 'codex'], ['a']), { action: 'retry', prompt: 'p2', harness: 'codex', note: 'n' });
  assert.equal(parseRecovery('{"action":"retry","prompt":"p2","harness":"gemini"}', ['claude'], ['a']).action === 'retry' && (parseRecovery('{"action":"retry","prompt":"p2","harness":"gemini"}', ['claude'], ['a']) as any).harness, undefined);
  const add = parseRecovery('{"action":"add","subtasks":[{"id":"a","prompt":"x"}]}', ['claude'], ['a']);
  assert.equal(add.action, 'add');
  assert.equal(add.action === 'add' && add.subtasks[0]!.id, 'a_', 'new ids never collide with existing parts');
  assert.equal(parseRecovery('nonsense', ['claude'], []).action, 'give_up');
});

test('parts that share files run one after the other', async () => {
  const { order, plan } = await scenario('overlap');
  assert.deepEqual(plan.subtasks.map((s) => s.status), ['passed', 'passed']);
  assert.ok(order.indexOf('b:running') > order.indexOf('a:passed'), order.join(' '));
});

test('a failed part is re-planned and retried; it passes on the second try', async () => {
  const { plan, events, repo } = await scenario('retry');
  const a = plan.subtasks[0]!;
  assert.equal(a.status, 'passed');
  assert.equal(a.attempts?.length, 2);
  assert.equal(a.attempts?.[0]?.status, 'error');
  assert.deepEqual(a.attempts?.map((x) => x.model), ['sonnet', 'opus'], 'starts cheap, and the strong model takes the retry');
  assert.ok(events.some((e) => e.type === 'recover' && e.action === 'retry'));
  const log = readFileSync(join(repo, '.kaizen', 'manager-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(log.map((l) => l.kind), ['decide', 'recover', 'outcome', 'part'], 'every decision is logged for Lloyd');
  assert.equal(log[2].parts[0].attempts, 2);
  assert.match(readFileSync(join(repo, '.kaizen', '.gitignore'), 'utf8'), /manager-log\.jsonl/);
});

test('retries stop at the limit', async () => {
  const { plan, text } = await scenario('giveup', { retries: 2 });
  assert.equal(plan.subtasks[0]!.status, 'error');
  assert.equal(plan.subtasks[0]!.attempts?.length, 3);
  assert.match(text, /3 tries/);
});

test('re-planning can add missing work first, and the failed part then builds on it', async () => {
  const { plan, events } = await scenario('addwork');
  assert.deepEqual(plan.subtasks.map((s) => `${s.id}:${s.status}`), ['base:passed', 'a:passed']);
  assert.deepEqual(plan.subtasks[1]!.dependsOn, ['base']);
  assert.ok(events.some((e) => e.type === 'added' && e.subtask.id === 'base'));
});

test('a plan-wide budget stops new work once it is spent', async () => {
  const { plan, events, text } = await scenario('budget', { maxPlanUsd: 0.015, parallel: 1 });
  assert.deepEqual(plan.subtasks.map((s) => s.status), ['passed', 'passed', 'skipped']);
  assert.match(plan.subtasks[2]!.note ?? '', /budget/);
  assert.ok(events.some((e) => e.type === 'budget'));
  assert.match(text, /Spent \$0\.02 of \$0\.01[\s\S]*Stopped early: the plan budget/);
});

test('parts that pass alone but conflict together get a combining part; keep merges all or nothing', async () => {
  const { plan, events, repo } = await scenario('conflict');
  assert.ok(events.some((e) => e.type === 'conflict' && e.files.includes('same.txt')));
  assert.deepEqual(plan.subtasks.map((s) => `${s.id}:${s.status}`), ['a:passed', 'b:passed', 'combine:passed']);
  const kept = await decidePlan(repo, plan.id, true);
  assert.equal(readFileSync(join(repo, 'same.txt'), 'utf8'), 'combined\n');
  assert.deepEqual(kept.subtasks.map((s) => s.status), ['kept', 'kept', 'kept']);
});

test('without a combining part, a conflicting keep merges nothing', async () => {
  const { plan, repo } = await scenario('conflict');
  // Pretend the combining part never ran.
  const file = join(repo, '.kaizen', 'plans', `${plan.id}.json`);
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  raw.subtasks = raw.subtasks.filter((s: { combine?: boolean }) => !s.combine);
  writeFileSync(file, JSON.stringify(raw));
  await assert.rejects(decidePlan(repo, plan.id, true), /Nothing was merged: the parts conflict on same\.txt/);
  assert.ok(!existsSync(join(repo, 'same.txt')), 'main checkout untouched');
  const dropped = await decidePlan(repo, plan.id, false);
  assert.equal(dropped.status, 'dropped');
});

test('keeping only some parts merges those and drops the rest; refused once parts were combined', async () => {
  const { plan, repo } = await scenario('conflict');
  await assert.rejects(decidePlan(repo, plan.id, true, ['a']), /combined into one branch/);
  const file = join(repo, '.kaizen', 'plans', `${plan.id}.json`);
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  raw.subtasks = raw.subtasks.filter((s: { combine?: boolean }) => !s.combine);
  writeFileSync(file, JSON.stringify(raw));
  const kept = await decidePlan(repo, plan.id, true, ['a']);
  assert.ok(existsSync(join(repo, 'same.txt')), 'part a merged alone, so its parts no longer conflict');
  assert.deepEqual(kept.subtasks.map((s) => `${s.id}:${s.status}`), ['a:kept', 'b:dropped']);
});

test('a failed check on the prepared plan leaves the target unchanged and allows another Keep', async () => {
  const { plan, repo } = await scenario('overlap');
  const config = join(repo, '.kaizen', 'config.json');
  const original = readFileSync(config, 'utf8');
  writeFileSync(config, JSON.stringify({ verify: 'false' }));
  const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' });
  const before = head();
  await assert.rejects(decidePlan(repo, plan.id, true), /prepared result failed verification/);
  assert.equal(head(), before);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }), '');
  writeFileSync(config, original);
  const [kept, duplicate] = await Promise.all([decidePlan(repo, plan.id, true), decidePlan(repo, plan.id, true)]);
  assert.equal(kept.status, 'kept');
  assert.deepEqual(duplicate, kept);
});

test('Keep recovers when a part verdict was saved before the plan verdict', async () => {
  const { plan, repo } = await scenario('overlap');
  const first = plan.subtasks[0]!;
  await decideRun(repo, first.runId!, true);
  await assert.rejects(decidePlan(repo, plan.id, false), /already kept/);
  const kept = await decidePlan(repo, plan.id, true);
  assert.equal(kept.status, 'kept');
  assert.deepEqual(kept.subtasks.map((part) => part.status), ['kept', 'kept']);
});

test('resuming a stopped plan carries the committed run forward when its result never reached the plan', async () => {
  const { plan, repo } = await scenario('retry');
  const part = plan.subtasks[0]!;
  const saved = execFileSync('git', ['rev-parse', part.branch!], { cwd: repo, encoding: 'utf8' }).trim();
  await savePlan(repo, { ...plan, status: 'running', subtasks: [{
    ...part, status: 'running', branch: undefined, diff: undefined, baseSha: undefined,
  }] });
  const old = process.env.PATH;
  process.env.PATH = [FAKE_BIN, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  try {
    const resumed = await managerTurn({
      message: `/resume ${plan.id}`, history: [], repo, backends: await pickBackends(),
      isLive: () => false, emit: () => {},
    });
    assert.equal(resumed.plan?.subtasks[0]?.status, 'passed');
    execFileSync('git', ['merge-base', '--is-ancestor', saved, resumed.plan!.subtasks[0]!.branch!], { cwd: repo });
  } finally {
    process.env.PATH = old;
  }
});

test('resuming an interrupted worker preserves staged and untracked edits without moving its branch', async () => {
  const { plan, repo } = await scenario('retry');
  const part = plan.subtasks[0]!;
  const store = new RunStore(repo);
  const run = (await store.get(part.runId!))!;
  const oldHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: run.cwd, encoding: 'utf8' }).trim();
  writeFileSync(join(run.cwd, 'staged.txt'), 'staged work');
  execFileSync('git', ['add', 'staged.txt'], { cwd: run.cwd });
  writeFileSync(join(run.cwd, 'untracked.txt'), 'untracked work');
  const stopped = spawnSync(process.execPath, ['-e', '']);
  assert.equal(stopped.status, 0);
  await store.save({ ...run, status: 'running', ownerPid: stopped.pid });
  await savePlan(repo, { ...plan, status: 'running', subtasks: [{
    ...part, status: 'running', branch: undefined, diff: undefined, baseSha: undefined,
  }] });
  const oldPath = process.env.PATH;
  process.env.PATH = [FAKE_BIN, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  try {
    const resumed = await managerTurn({
      message: `/resume ${plan.id}`, history: [], repo, backends: await pickBackends(),
      isLive: () => false, emit: () => {},
    });
    const recovered = resumed.plan?.subtasks[0];
    assert.equal(recovered?.status, 'passed');
    for (const filename of ['staged.txt', 'untracked.txt']) {
      const content: string = execFileSync('git', ['show', `${recovered!.branch}:${filename}`], { cwd: repo, encoding: 'utf8' });
      assert.equal(content, filename.replace('.txt', ' work'));
    }
    assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: run.cwd, encoding: 'utf8' }).trim(), oldHead);
    assert.match(execFileSync('git', ['status', '--porcelain'], { cwd: run.cwd, encoding: 'utf8' }), /^A  staged\.txt/m);
  } finally {
    process.env.PATH = oldPath;
  }
});

test('a plan counts what planning, re-planning and reviews used, not only the workers', async () => {
  const { plan, text } = await scenario('retry');
  // Workers: two tries at 70 tokens and $0.01. Kai: one plan, one recovery and one review at 30 tokens and $0.0001.
  assert.deepEqual([plan.managerUsage?.inputTokens, plan.managerUsage?.outputTokens], [60, 30]);
  assert.deepEqual([plan.usage?.inputTokens, plan.usage?.outputTokens], [100 + 60, 40 + 30]);
  assert.ok(Math.abs(plan.usage!.costUsd! - 0.0203) < 1e-9, String(plan.usage!.costUsd));
  assert.match(text, /Spent \$0\.02 · 230 tokens, of which <\$0\.01 · 90 tokens went to planning and reviews\./);
  assert.doesNotMatch(text, /reported no price/);
});

test('planning is still counted when the person presses Start in a later turn', async () => {
  const old = process.env.PATH;
  process.env.PATH = [FAKE_BIN, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  try {
    const repo = repoWith({ approve: 'ask' });
    const turn = async (message: string, history: Parameters<typeof managerTurn>[0]['history']) => managerTurn({ message, history, repo, backends: await pickBackends(), emit: () => undefined });
    const first = await turn('scenario overlap', []);
    assert.equal(first.proposal, true);
    const { plan } = await turn('/start', [{ role: 'user', text: 'scenario overlap' }, { role: 'kai', text: first.text, proposal: true }]);
    assert.equal(plan!.managerUsage?.inputTokens, 60, 'one plan and two reviews');
  } finally {
    process.env.PATH = old;
  }
});

test('no cheap start when a plan may not retry, or it is switched off', async () => {
  assert.equal((await scenario('overlap', { retries: 0 })).plan.subtasks[0]!.profile?.model, 'opus');
  assert.equal((await scenario('overlap')).plan.subtasks[0]!.profile?.model, 'sonnet');
});
