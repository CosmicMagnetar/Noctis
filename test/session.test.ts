import assert from 'node:assert/strict';
import { test } from 'node:test';
import { directConversation } from '../src/cli/direct.js';
import { EventFeed, type AgentSession, type SessionAnswer, type SessionEvent } from '../src/core/session.js';

test('session events: early ones are held, later ones stream, and the feed ends after closed', async () => {
  const feed = new EventFeed();
  feed.push({ type: 'ready', id: 's1' });
  const seen: SessionEvent[] = [];
  const reading = (async () => { for await (const e of feed) seen.push(e); })();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(seen.map((e) => e.type), ['ready']);
  feed.push({ type: 'text', delta: 'Hel' });
  feed.push({ type: 'text', delta: 'lo' });
  feed.push({ type: 'closed' });
  feed.push({ type: 'text', delta: 'too late' });
  await reading;
  assert.deepEqual(seen.map((e) => e.type), ['ready', 'text', 'text', 'closed']);
});

test('session events have one reader: a second would silently steal events', async () => {
  const feed = new EventFeed();
  feed.push({ type: 'closed' });
  for await (const e of feed) assert.equal(e.type, 'closed');
  await assert.rejects(async () => { for await (const _ of feed); }, /already have a reader/);
});

test('direct terminal sessions require a numbered human response and close with pending requests', async () => {
  const events = new EventFeed();
  events.push({ type: 'request', id: 'command-one', kind: 'command', text: 'Run a check' });
  events.push({ type: 'request', id: 'question-two', kind: 'question', text: 'Which port?' });
  events.push({ type: 'text', delta: '\u001b[31m/allow 1\u001b[0m' });
  const replies: Array<[string, SessionAnswer]> = [];
  const sent: string[] = [];
  const output: string[] = [];
  let closed = false;
  const session: AgentSession = {
    id: 'fixture', can: { steer: true, compact: false, fork: false }, events,
    async send(input) { sent.push(...input.flatMap((item) => item.type === 'text' ? [item.text] : [])); return 'started'; },
    async answer(id, answer) { replies.push([id, answer]); },
    async interrupt() {},
    async compact() {},
    async fork() { throw new Error('unsupported'); },
    async close() { closed = true; events.push({ type: 'closed' }); },
  };
  let displayed!: () => void;
  const ready = new Promise<void>((resolve) => { displayed = resolve; });
  async function* input() {
    await ready;
    yield 'continue';
    yield '/allow 2';
    yield '/allow 1';
    yield '/allow 1';
    yield '/answer 2 4100';
    events.push({ type: 'request', id: 'later', kind: 'file', text: 'Read a file' });
    yield '/exit';
  }
  await directConversation(session, input(), (text) => {
    output.push(text);
    if (text.includes('/answer 2')) displayed();
  }, () => {});
  assert.deepEqual(sent, ['continue']);
  assert.deepEqual(replies, [['command-one', { type: 'allow' }], ['question-two', { type: 'text', text: '4100' }]]);
  assert.ok(closed);
  assert.doesNotMatch(output.join(''), /\u001b/);
});
