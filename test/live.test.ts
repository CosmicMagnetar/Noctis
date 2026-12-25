import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { claudeDiff } from '../src/adapters/claude-session.js';
import { codexPatch } from '../src/adapters/codex-session.js';
import { EventFeed, type AgentSession, type SessionAnswer, type SessionEvent } from '../src/core/session.js';
import { DirectSessions } from '../src/daemon/direct.js';

function standIn(steer: boolean) {
  const feed = new EventFeed();
  const calls: string[] = [];
  let busy = false;
  const push = (e: SessionEvent) => { if (e.type === 'turn') busy = e.state === 'started'; feed.push(e); };
  const agent: AgentSession = {
    id: 'native', can: { steer, fork: false, compact: false }, events: feed,
    async send([input]) {
      if (busy && !steer) throw new Error('busy');
      const steered = busy;
      calls.push(`send ${input!.type === 'text' ? input!.text : ''}`);
      if (!steered) push({ type: 'turn', state: 'started' });
      return steered ? 'steered' : 'started';
    },
    async answer(id: string, a: SessionAnswer) { calls.push(`answer ${id} ${a.type}`); },
    async interrupt() { calls.push('interrupt'); setTimeout(() => push({ type: 'turn', state: 'interrupted' }), 20); },
    async compact() {},
    async fork() { throw new Error('no'); },
    async close() { feed.push({ type: 'closed' }); },
  };
  return { agent, calls, push };
}

async function open(steer = false) {
  const s = standIn(steer);
  const live = new DirectSessions();
  const { id } = await live.open('claude', async () => s.agent);
  const events = () => live.status(id, 0)!.events.map((e) => e.event);
  return { ...s, live, id, events };
}

test('a long reply does not push the start of a live session out of its history', async () => {
  const { live, id, push, events } = await open();
  await live.control(id, 'send', 'write a lot');
  for (let i = 0; i < 2000; i++) push({ type: 'text', delta: `${i} ` });
  await delay(20);
  assert.deepEqual(events()[0], { type: 'sent', text: 'write a lot' });
  assert.equal(events().filter((e) => e.type === 'text').length, 2000);
  assert.equal(live.status(id, 0)!.truncated, false);
  push({ type: 'tool', id: 't', name: 'Read', state: 'done', output: 'x'.repeat(4_100_000) });
  await delay(20);
  assert.equal(live.status(id, 0)!.truncated, true, 'the size is still capped');
  assert.equal(events().length, 1);
  await live.control(id, 'close');
});

test('the history keeps what was asked and what the person decided', async () => {
  const { live, id, push, events, calls } = await open();
  await live.control(id, 'send', 'go');
  push({ type: 'request', id: 'n1', kind: 'command', text: 'rm -rf build' });
  await delay(10);
  const [request] = live.status(id, 0)!.requests;
  assert.equal(request!.text, 'rm -rf build');
  assert.ok(request!.expiresAt - Date.now() > 9 * 60_000, 'there is time to read it');
  assert.equal(await live.answer(request!.id, { type: 'refuse' }), true);
  push({ type: 'request', id: 'n2', kind: 'command', text: 'ls' });
  await delay(10);
  push({ type: 'request-cancelled', id: 'n2' });
  await delay(10);
  assert.deepEqual(events().flatMap((e) => (e.type === 'answered' ? [[e.text, e.answer]] : [])), [['rm -rf build', 'refuse'], ['ls', 'cancelled']]);
  assert.deepEqual(live.status(id, 0)!.requests, []);
  assert.deepEqual(calls, ['send go', 'answer n1 refuse']);
  await live.control(id, 'close');
});

test('redirecting an agent that cannot take a message mid-turn stops it first, then sends', async () => {
  const { live, id, calls, events } = await open(false);
  await live.control(id, 'send', 'one');
  await delay(10);
  assert.equal(live.status(id, 0)!.turn, true);
  await assert.rejects(live.control(id, 'send', 'too early'), /busy/);
  assert.deepEqual(events().at(-1), { type: 'unsent', error: 'busy' });
  await live.control(id, 'redirect', 'two');
  assert.deepEqual(calls, ['send one', 'interrupt', 'send two']);
  await live.control(id, 'close');
});

test('redirecting an agent that can take one sends it without stopping the work', async () => {
  const { live, id, calls } = await open(true);
  await live.control(id, 'send', 'one');
  await delay(10);
  await live.control(id, 'redirect', 'two');
  assert.deepEqual(calls, ['send one', 'send two']);
  await live.control(id, 'close');
});

test("Claude's edits and new files become diffs, and other tool results do not", () => {
  const edit = { filePath: '/r/a.js', structuredPatch: [{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 2, lines: [' keep', '-old', '+new'] }] };
  assert.deepEqual(claudeDiff(edit), { path: '/r/a.js', patch: '@@ -3,2 +3,2 @@\n keep\n-old\n+new' });
  assert.equal(claudeDiff({ type: 'create', filePath: '/r/b.js', content: 'one\ntwo\n', structuredPatch: [] })!.patch, '@@ -0,0 +1,2 @@\n+one\n+two');
  assert.equal(claudeDiff({ stdout: 'ok' }), undefined);
  assert.equal(claudeDiff('text'), undefined);
});

test("Codex's added and deleted files become diffs, and its edits stay as they are", () => {
  assert.equal(codexPatch({ diff: 'one\ntwo\n', kind: { type: 'add' } }), '@@ -0,0 +1,2 @@\n+one\n+two');
  assert.equal(codexPatch({ diff: 'one\n', kind: { type: 'delete' } }), '@@ -1,1 +0,0 @@\n-one');
  assert.equal(codexPatch({ diff: '@@ -1 +1 @@\n-a\n+b\n', kind: { type: 'update' } }), '@@ -1 +1 @@\n-a\n+b\n');
});

test('closing Noctis ends a live session, also one that is still starting', async () => {
  const { live, id } = await open();
  await live.shutdown();
  await delay(10);
  assert.equal(live.status(id, 0)!.closed, true);

  const slow = standIn(false);
  let closed = false;
  const agent = { ...slow.agent, close: async () => { closed = true; } };
  const starting = new DirectSessions();
  const opening = starting.open('claude', async () => { await delay(30); return agent; });
  await starting.shutdown();
  await assert.rejects(opening, /closing/);
  assert.equal(closed, true);
});
