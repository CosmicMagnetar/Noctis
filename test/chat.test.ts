import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { claudeDelta, classifyIntent, deliberate, fastReply, ollamaBackend, ollamaModel, pickBackends, type ChatEvent } from '../src/core/chat.js';

// These tests are about the manager itself; test/adapt.test.ts covers when Noctis skips it.
process.env.KAIZEN_ADAPT ??= 'off';

const FAKE_BIN = resolve(process.cwd(), 'test', 'fixtures', 'bin');

test('messages pick the right lane', () => {
  for (const m of ['hello', 'hi!', 'thanks', 'good morning', 'who are you?']) assert.equal(classifyIntent(m).lane, 'fast', m);
  for (const m of ['what is a worktree?', 'how does prompt caching work']) assert.equal(classifyIntent(m).lane, 'fast', m);
  for (const m of ['fix the failing date test', 'add CSV export to reports', 'rename getUser to fetchUser', 'update src/app.ts to use the new API']) assert.equal(classifyIntent(m).lane, 'task', m);
  for (const m of ['should we use SQLite or Postgres?', 'pros and cons of a monorepo', 'think harder about our caching strategy']) assert.equal(classifyIntent(m).lane, 'think', m);
  assert.equal(classifyIntent('hello', 'think').lane, 'think');
  assert.equal(classifyIntent('/think hello').lane, 'think');
  assert.equal(classifyIntent('/deep should we split the service').depth, 2);
  assert.equal(classifyIntent('think even harder about it').depth, 2);
  assert.equal(classifyIntent('/run explain the cache').lane, 'task');
  assert.equal(classifyIntent('fix the login bug', 'chat').lane, 'fast');
  assert.equal(classifyIntent('What changed here?', 'work').lane, 'task');
  assert.deepEqual(classifyIntent('/work hello'), { lane: 'task', prompt: 'hello', kind: classifyIntent('hello', 'work').kind });
  assert.equal(classifyIntent('/fast fix it').lane, 'fast');
  assert.equal(classifyIntent('fix the login bug', 'think').lane, 'task', 'work stays work in think mode');
});

test('Claude partial messages are streamed as text deltas', () => {
  assert.deepEqual(claudeDelta(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } } })), { delta: 'Hi' });
  assert.deepEqual(claudeDelta(JSON.stringify({ type: 'result', is_error: false, result: 'Hi there' })), { final: 'Hi there' });
  assert.deepEqual(claudeDelta(JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in' })), { error: 'Not logged in' });
  assert.deepEqual(claudeDelta('garbage'), {});
});

async function withFakeClaude<T>(fn: () => Promise<T>): Promise<T> {
  const old = process.env.PATH;
  // Only the stand-in: no real codex/claude, no Ollama.
  process.env.PATH = [FAKE_BIN, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  const oldHost = process.env.OLLAMA_HOST;
  try {
    return await fn();
  } finally {
    process.env.PATH = old;
    if (oldHost === undefined) delete process.env.OLLAMA_HOST;
  }
}

test('fast lane streams a reply from the fast model with no tools', async () => {
  await withFakeClaude(async () => {
    const b = await pickBackends();
    const events: ChatEvent[] = [];
    const text = await fastReply('hello', [], b, (e) => events.push(e));
    assert.match(text, /Hi! I'm Kai \(haiku\)/);
    assert.ok(events.filter((e) => e.type === 'delta').length > 2, 'streamed in pieces');
    assert.equal(events[0]?.type, 'lane');
    assert.equal(events.at(-1)?.type, 'final');
  });
});

test('think lane: two voices argue in parallel, the top model decides with both arguments', async () => {
  await withFakeClaude(async () => {
    const b = await pickBackends();
    const events: ChatEvent[] = [];
    const text = await deliberate('SQLite or Postgres?', [], b, 2, (e) => events.push(e));
    const voices = events.filter((e) => e.type === 'voice');
    assert.equal(voices.filter((v) => v.type === 'voice' && v.round === 1).length, 2);
    assert.equal(voices.filter((v) => v.type === 'voice' && v.round === 2).length, 2, 'depth 2 adds rebuttals');
    assert.match(text, /\(opus decided after: both sides\)/, 'manager is the top model and saw both advisers');
  });
});

test('a local Ollama model is preferred for the fast lane and streamed', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'llama3.1:70b' }, { name: 'qwen3.5:4b' }] }));
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const j = JSON.parse(body);
      assert.equal(j.think, false, 'thinking is off for fast replies');
      res.write(JSON.stringify({ message: { content: 'Hel' } }) + '\n');
      res.end(JSON.stringify({ message: { content: 'lo!' }, done: true }) + '\n');
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  process.env.OLLAMA_HOST = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    assert.equal(await ollamaModel(), 'qwen3.5:4b', 'picks the small model, not the 70b');
    const deltas: string[] = [];
    const text = await ollamaBackend('qwen3.5:4b').ask('hi', { system: 's', tier: 'fast', onDelta: (d) => deltas.push(d) });
    assert.equal(text, 'Hello!');
    assert.deepEqual(deltas, ['Hel', 'lo!']);
    await withFakeClaude(async () => {
      process.env.OLLAMA_HOST = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const b = await pickBackends();
      assert.equal(b.fast?.id, 'ollama:qwen3.5:4b');
      assert.equal(b.top?.id, 'claude:opus', 'thinking still uses the strongest model');
    });
  } finally {
    server.close();
    delete process.env.OLLAMA_HOST;
  }
});

test('no Ollama running means a quick fallback, not a hang', async () => {
  process.env.OLLAMA_HOST = 'http://127.0.0.1:9'; // nothing listens there
  const t0 = Date.now();
  assert.equal(await ollamaModel(), undefined);
  assert.ok(Date.now() - t0 < 1500);
  delete process.env.OLLAMA_HOST;
});

void join;

test('the chat endpoint streams a fast reply and turns change requests into runs', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { createHandler } = await import('../src/daemon/server.js');
  await withFakeClaude(async () => {
    const repo = mkdtempSync(join(tmpdir(), 'kz-chat-'));
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: repo });
    git('init', '-q');
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node -e 0' } }));
    git('add', '-A'); git('commit', '-qm', 'init');
    const server = createServer((req, res) => void createHandler(repo, 'tok')(req, res));
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const post = (body: object) => fetch(`${base}/api/chat`, { method: 'POST', headers: { authorization: 'Bearer tok', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    try {
      const lines = (await (await post({ message: 'hello' })).text()).trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(lines[0].type, 'lane');
      assert.ok(lines.some((l) => l.type === 'delta'));
      assert.match(lines.at(-1).text, /Kai \(haiku\)/);
      const think = (await (await post({ message: 'SQLite or Postgres', mode: 'think' })).text()).trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(think.filter((l) => l.type === 'voice' && l.role !== 'manager').length, 2);
      // A change request goes to the manager, which proposes a plan and waits...
      const proposed = (await (await post({ message: 'fix the failing slugify test' })).text()).trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(proposed[0].type, 'lane');
      assert.equal(proposed[0].lane, 'task');
      const proposal = proposed.find((l) => l.type === 'proposal');
      assert.ok(proposal && proposal.subtasks.length === 3);
      assert.ok(!proposed.some((l) => l.type === 'orchestra'), 'nothing runs before Start');
      // ...Start runs it across agents...
      const history = [{ role: 'user', text: 'fix the failing slugify test' }, { role: 'kai', text: proposal.text, proposal: true }];
      const managed = (await (await post({ message: '/start', history })).text()).trim().split('\n').map((l) => JSON.parse(l));
      assert.ok(managed.some((l) => l.type === 'orchestra' && l.event.type === 'plan'));
      assert.ok(managed.some((l) => l.type === 'orchestra' && l.event.type === 'done'));
      assert.equal(managed.at(-1).type, 'final');
      // ...and /run still skips it for one direct, verified run.
      const run = (await (await post({ message: '/run fix the failing slugify test' })).text()).trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(run[0].type, 'run');
      assert.match(run[0].id, /^\d{8}-\d{6}-[0-9a-f]{4}$/);
      // The run goes on after the reply. Leaving now takes the stand-in off PATH and starts the real Claude, on the person's plan.
      const status = async () => ((await (await fetch(`${base}/api/runs`, { headers: { authorization: 'Bearer tok' } })).json()) as { id: string; status: string }[]).find((r) => r.id === run[0].id)?.status;
      const deadline = Date.now() + 30_000;
      let now = await status();
      while ((!now || now === 'running') && Date.now() < deadline) {
        await new Promise((ok) => setTimeout(ok, 50));
        now = await status();
      }
      assert.ok(now && now !== 'running', `the run ended (${now})`);
      assert.equal((await post({ message: '' })).status, 400);
    } finally {
      server.close();
    }
  });
});

test('on-device brain ignores cloud providers and rejects non-loopback Ollama hosts', async (t) => {
  const previous = { ...process.env };
  t.after(() => {
    for (const key of ['ELLERY_LOCAL_BRAIN', 'OLLAMA_HOST', 'XAI_API_KEY']) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  process.env.ELLERY_LOCAL_BRAIN = '1';
  process.env.XAI_API_KEY = 'fixture';
  process.env.OLLAMA_HOST = 'https://example.invalid';
  const fetchMock = t.mock.method(globalThis, 'fetch', async (_url: string) => Response.json({ models: [] }));
  const b = await pickBackends();
  assert.deepEqual(b, { localBrain: true });
  assert.equal(fetchMock.mock.callCount(), 0);
  await assert.rejects(() => fastReply('hello', [], b, () => {}), /Start Ollama/);
  process.env.OLLAMA_HOST = 'http://127.0.0.1:11434';
  fetchMock.mock.mockImplementation(async () => Response.json({ models: [
    { name: 'qwen3.5:4b', remote_host: 'https://ollama.com' },
    { name: 'gemma3:4b' },
  ] }));
  const local = await pickBackends();
  assert.equal(local.top?.id, 'ollama:gemma3:4b');
  assert.equal(local.additional, undefined);
  assert.equal(fetchMock.mock.calls[0]?.arguments[0], 'http://127.0.0.1:11434/api/tags');
});

test('chat retries a working provider without publishing the first provider error', async () => {
  const events: ChatEvent[] = [];
  const fast = { id: 'xai:test', label: 'Grok', ask: async () => { throw new Error('Grok API answered 402'); } };
  const fallback = { id: 'local:test', label: 'Local', ask: async () => 'reply' };
  assert.equal(await fastReply('hello', [], { fast, additional: [fallback] }, (e) => events.push(e)), 'reply');
  assert.equal(events[0]?.type, 'lane');
  assert.doesNotMatch(JSON.stringify(events), /Grok|402/);
});

test('expired OAuth prompts before local fallback and keeps provider diagnostics out of replies', async () => {
  const events: ChatEvent[] = [];
  const attempts: string[] = [];
  const fast = { id: 'codex', label: 'Codex', ask: async () => {
    attempts.push('codex');
    throw new Error('Failed to authenticate: OAuth session expired and could not be refreshed');
  } };
  const local = { id: 'ollama:local', label: 'Local', ask: async () => {
    attempts.push('local');
    return 'Recovered locally';
  } };
  const reply = await fastReply('hello', [], { fast, local }, (e) => events.push(e), undefined, false, async ({ from, to }) => {
    assert.equal(from.id, 'codex');
    assert.equal(to.id, 'ollama:local');
    assert.deepEqual(attempts, ['codex']);
    return true;
  });
  assert.equal(reply, 'Recovered locally');
  assert.deepEqual(attempts, ['codex', 'local']);
  assert.doesNotMatch(JSON.stringify(events), /OAuth|expired/);
});
