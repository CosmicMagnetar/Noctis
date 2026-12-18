import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { pickBackends } from '../src/core/chat.js';
import { parseDecision } from '../src/core/manager.js';
import { decidePlan, type OrchestraEvent } from '../src/core/orchestrate.js';
import { managerSystem } from '../src/core/manager.js';
import { managerTurn, type ManagerEvent } from '../src/core/turn.js';
import { RunStore } from '../src/core/store.js';
import { clearNodeCache, linkNode, listNodes, nodesSummary, unlinkNode, validNodeUrl } from '../src/node/client.js';
import { ensureWorkspace } from '../src/node/serve.js';
import { createHandler } from '../src/daemon/server.js';

// These tests are about the manager itself; test/adapt.test.ts covers when Ellery skips it.
process.env.KAIZEN_ADAPT ??= 'off';

const FAKE_BIN = resolve(process.cwd(), 'test', 'fixtures', 'bin');

function localRepo(): string {
  const r = mkdtempSync(join(tmpdir(), 'kz-local-'));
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
  writeFileSync(join(r, '.kaizen', 'config.json'), JSON.stringify({ verify: 'node --test', manager: { approve: 'auto' } }));
  return r;
}

/** A second Ellery, in this process, serving an empty node workspace. Counts bundle uploads. */
async function startNode(): Promise<{ url: string; server: Server; uploads: () => number; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'kz-node-'));
  await ensureWorkspace(dir);
  const handler = createHandler(dir, 'node-token-123');
  let uploads = 0;
  const server = createServer((q, s) => {
    if (q.method === 'PUT' && q.url === '/api/node/bundle') uploads++;
    void handler(q, s);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, server, uploads: () => uploads, dir };
}

async function env<T>(fn: () => Promise<T>): Promise<T> {
  const old = { PATH: process.env.PATH, HOME: process.env.KAIZEN_HOME };
  process.env.PATH = [FAKE_BIN, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-khome-'));
  clearNodeCache();
  try {
    return await fn();
  } finally {
    process.env.PATH = old.PATH;
    if (old.HOME === undefined) delete process.env.KAIZEN_HOME;
    else process.env.KAIZEN_HOME = old.HOME;
    clearNodeCache();
  }
}

test('node addresses must not send tokens in the clear', () => {
  for (const u of ['https://kaizen.example.com', 'http://localhost:4317', 'http://127.0.0.1:9', 'http://100.101.1.2:4317', 'http://box.tail1234.ts.net:4317']) assert.ok(validNodeUrl(u), u);
  for (const u of ['http://kaizen.example.com', 'http://192.168.1.5:4317', 'ftp://x', 'not a url']) assert.ok(!validNodeUrl(u), u);
});

test('linking checks the token, stores it privately, and unlinking forgets it', async () => {
  await env(async () => {
    const n = await startNode();
    try {
      await assert.rejects(linkNode('box', n.url, 'wrong'), /401/);
      await assert.rejects(linkNode('Bad Name', n.url, 'x'), /lowercase/);
      const info = await linkNode('box', n.url, 'node-token-123');
      assert.ok(info.harnesses.includes('claude'));
      const file = join(process.env.KAIZEN_HOME!, 'nodes.json');
      assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.deepEqual((await listNodes()).map((x) => x.name), ['box']);
      const summary = await nodesSummary(await listNodes());
      assert.deepEqual(summary.names, ['box']);
      assert.match(summary.text, /node "box" \(\w+, agents: [^)]*claude/);
      const sys = managerSystem({ available: ['claude'], capabilities: '', inRepo: true, nodes: summary });
      assert.match(sys, /Linked machines[\s\S]*"node":"<name>"/);
      assert.ok(await unlinkNode('box'));
      assert.deepEqual(await listNodes(), []);
    } finally {
      n.server.close();
    }
  });
});

test('parts may name only linked nodes, and may use an agent only that node has', () => {
  const d = parseDecision(JSON.stringify({ action: 'plan', text: 't', subtasks: [
    { id: 'a', prompt: 'x', node: 'box', harness: 'hermes' },
    { id: 'b', prompt: 'y', node: 'ghost', harness: 'hermes' },
  ] }), { available: ['claude'], inRepo: true, nodes: { names: ['box'], text: '' } });
  assert.equal(d.action, 'plan');
  if (d.action !== 'plan') return;
  assert.deepEqual([d.subtasks[0]!.node, d.subtasks[0]!.harness], ['box', 'hermes']);
  assert.deepEqual([d.subtasks[1]!.node, d.subtasks[1]!.harness], [undefined, undefined]);
});

test('a part runs on a linked node: code goes as a bundle, its question comes back, the result is verified here and kept like any other', async () => {
  await env(async () => {
    const n = await startNode();
    try {
      const repo = localRepo();
      await linkNode('box', n.url, 'node-token-123');
      const events: OrchestraEvent[] = [];
      const asked: string[] = [];
      const r = await managerTurn({
        message: 'scenario remote',
        history: [],
        repo,
        backends: await pickBackends(),
        emit: (e: ManagerEvent) => { if (e.type === 'orchestra') events.push(e.event); },
        askPerson: async (q) => { asked.push(q); return 'blue'; },
      });
      const [a, b] = r.plan!.subtasks;
      assert.equal(a!.status, 'passed', a!.note);
      assert.equal(a!.node, 'box');
      assert.equal(b!.status, 'passed', b!.note);
      assert.deepEqual(asked, ['Which colour for the button? a) blue b) red'], "the node's agent asked; the person answered here");
      const runA = await new RunStore(repo).get(a!.runId!);
      assert.equal(runA?.node, 'box');
      assert.equal(runA?.verify?.passed, true, 'verified on this machine');
      assert.match(runA?.summary ?? '', /Manager said: Make the button blue/);
      assert.equal(n.uploads(), 1, 'the base commit went over once');
      assert.match(r.text, /Part a · claude@box/);
      assert.ok(events.some((e) => e.type === 'run-event' && /\[box\]/.test(e.event.text ?? '')));

      // The node keeps nothing once the result is collected.
      assert.doesNotMatch(execFileSync('git', ['worktree', 'list'], { cwd: n.dir }).toString(), /kaizen\//);

      await decidePlan(repo, r.plan!.id, true);
      assert.match(readFileSync(join(repo, 'r.txt'), 'utf8'), /Make the button blue/);
      assert.match(readFileSync(join(repo, 's.txt'), 'utf8'), /made by stand-in/);

      // A second plan from the same commit... the node already has it: no second upload.
      clearNodeCache();
      const again = await managerTurn({ message: 'scenario remote', history: [], repo, backends: await pickBackends(), emit: () => {}, askPerson: async () => 'red' });
      assert.equal(again.plan!.subtasks[0]!.status, 'passed');
      assert.equal(n.uploads(), 2, 'new commits since the keep, so one more bundle');
    } finally {
      n.server.close();
    }
  });
});

test('a node that stops answering does not stall the plan: its part runs here instead', async () => {
  await env(async () => {
    const n = await startNode();
    const repo = localRepo();
    await linkNode('box', n.url, 'node-token-123');
    // Learn the node (so the manager plans with it), then take it away.
    await nodesSummary(await listNodes());
    await new Promise<void>((ok) => n.server.close(() => ok()));
    const r = await managerTurn({ message: 'scenario remote', history: [], repo, backends: await pickBackends(), emit: () => {} });
    const [a, b] = r.plan!.subtasks;
    assert.equal(a!.status, 'passed');
    assert.equal(a!.node, undefined, 'moved to this machine');
    assert.match(a!.note ?? '', /box did not answer; running here/);
    assert.equal(b!.status, 'passed');
  });
});
