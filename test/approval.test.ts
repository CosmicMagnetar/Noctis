import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { pickBackends, type Turn } from '../src/core/chat.js';
import { managerSystem } from '../src/core/manager.js';
import { KAI_PERSONA, loadPersona } from '../src/core/persona.js';
import { awaitingManager, isStart, managerTurn, setApprove, type ManagerEvent } from '../src/core/turn.js';

// These tests are about the manager itself; test/adapt.test.ts covers when Ellery skips it.
process.env.KAIZEN_ADAPT ??= 'off';

const FAKE_BIN = resolve(process.cwd(), 'test', 'fixtures', 'bin');

function repo(config: object = {}): string {
  const r = mkdtempSync(join(tmpdir(), 'kz-appr-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: r });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  writeFileSync(join(r, 'package.json'), JSON.stringify({ name: 'demo', type: 'module', scripts: { test: 'node --test' } }));
  writeFileSync(join(r, 'ok.test.js'), "import { test } from 'node:test';\ntest('ok', () => {});\n");
  writeFileSync(join(r, '.gitignore'), '.kaizen/\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  mkdirSync(join(r, '.kaizen'));
  writeFileSync(join(r, '.kaizen', 'config.json'), JSON.stringify({ verify: 'node --test', ...config }));
  return r;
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

test('Start is "/start" or a short yes right after a proposal; anything longer is feedback', () => {
  const after: Turn[] = [{ role: 'user', text: 'x' }, { role: 'kai', text: 'plan', proposal: true }];
  for (const m of ['/start', 'start', 'yes', 'go ahead', 'ok!', 'Ship it', 'lgtm']) assert.ok(isStart(m, after), m);
  for (const m of ['yes but use codex for the tests', 'no', 'change part 2']) assert.ok(!isStart(m, after), m);
  assert.ok(!isStart('yes', [{ role: 'kai', text: 'hi' }]), 'a yes without a proposal is just chat');
  assert.ok(isStart('/start', []));
  assert.ok(awaitingManager(after), 'feedback on a proposal goes back to the manager');
});

test("Kai's voice: warm, brief, pushes back; any model wears it; the person can replace it", async () => {
  assert.match(KAI_PERSONA, /warm, casual/);
  assert.match(KAI_PERSONA, /never just say yes/);
  const ctx = { available: ['claude' as const], capabilities: '', inRepo: true };
  assert.ok(managerSystem(ctx).startsWith(KAI_PERSONA));
  assert.match(managerSystem(ctx), /better approach than the one asked for: then make the better approach option a/);
  const custom = managerSystem({ ...ctx, persona: 'You are Lloyd. Formal and dry.' });
  assert.ok(custom.startsWith('You are Lloyd.'));
  assert.match(custom, /Role: you are the manager inside Ellery/, 'the role and rules stay whatever the voice');

  const r = repo();
  writeFileSync(join(r, 'voice.md'), 'You are Edith. Crisp.\n');
  assert.equal(await loadPersona(r, { persona: 'voice.md' }), 'You are Edith. Crisp.');
  assert.equal(await loadPersona(r, { persona: 'missing.md' }), KAI_PERSONA);
  assert.equal(await loadPersona(r, { persona: 'Be brief.' }), 'Be brief.');
  assert.equal(await loadPersona(r, {}), KAI_PERSONA);
});

test('plans wait for Start: propose, revise on feedback, then run; /start with nothing waiting says so', async () => {
  await withStandIn(async () => {
    const r = repo();
    const backends = await pickBackends();
    const events: ManagerEvent[] = [];
    const emit = (e: ManagerEvent) => events.push(e);
    const history: Turn[] = [];

    const first = await managerTurn({ message: 'build the three files', history, repo: r, backends, emit });
    assert.equal(first.proposal, true);
    assert.equal(first.plan, undefined);
    assert.match(first.text, /1\. Write a → claude[\s\S]*Say "start" to run it/);
    assert.ok(events.some((e) => e.type === 'proposal'));
    assert.ok(!events.some((e) => e.type === 'orchestra'));
    assert.ok(existsSync(join(r, '.kaizen', 'pending-plan.json')));
    history.push({ role: 'user', text: 'build the three files' }, { role: 'kai', text: first.text, proposal: true });

    const revised = await managerTurn({ message: 'build the three files, but keep them tiny', history, repo: r, backends, emit });
    assert.equal(revised.proposal, true, 'feedback produces a new proposal, not a run');
    history.push({ role: 'user', text: 'keep them tiny' }, { role: 'kai', text: revised.text, proposal: true });

    events.length = 0;
    const ran = await managerTurn({ message: 'go ahead', history, repo: r, backends, emit });
    assert.ok(ran.plan);
    assert.deepEqual(ran.plan!.subtasks.map((s) => s.status), ['passed', 'passed', 'passed']);
    assert.ok(!existsSync(join(r, '.kaizen', 'pending-plan.json')), 'a started plan is no longer pending');

    const nothing = await managerTurn({ message: '/start', history: [], repo: r, backends, emit });
    assert.match(nothing.text, /no plan waiting/);
  });
});

test('auto-start runs plans right away, and the switch keeps the rest of the config', async () => {
  await withStandIn(async () => {
    const r = repo({ manager: { retries: 1 }, strengths: { codex: 'tests' } });
    await setApprove(r, 'auto');
    const cfg = JSON.parse(readFileSync(join(r, '.kaizen', 'config.json'), 'utf8'));
    assert.deepEqual(cfg.manager, { retries: 1, approve: 'auto' });
    assert.deepEqual(cfg.strengths, { codex: 'tests' });
    assert.equal(cfg.verify, 'node --test');
    const res = await managerTurn({ message: 'build the three files', history: [], repo: r, backends: await pickBackends(), emit: () => {} });
    assert.ok(res.plan, 'ran without waiting');
    assert.equal(res.proposal, undefined);
  });
});
