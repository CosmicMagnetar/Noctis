import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { claudeAdapter } from '../src/adapters/claude.js';
import type { SessionEvent } from '../src/core/session.js';

const bin = fileURLToPath(new URL('../../test/fixtures/replay-claude-session.mjs', import.meta.url));
const adapter = { ...claudeAdapter, bin };

async function collectTurn(events: AsyncIterator<SessionEvent>): Promise<string> {
  const text: string[] = [];
  for (;;) {
    const { value, done } = await events.next();
    assert.ok(!done && value && value.type !== 'closed');
    if (value.type === 'text') text.push(value.delta);
    if (value.type === 'turn') {
      assert.notEqual(value.state, 'failed', 'error' in value ? value.error : undefined);
      if (value.state === 'done') return text.join('');
    }
  }
}

test('Claude adapter keeps a stream open across turns, then resumes and forks by session ID', { timeout: 15_000 }, async (t) => {
  assert.ok(adapter.open);
  const opts = { cwd: process.cwd(), profile: { harness: 'claude' as const, readOnly: true } };
  const input = [{ type: 'text' as const, text: 'hello' }];
  const session = await adapter.open(opts);
  t.after(() => session.close());
  const events = session.events[Symbol.asyncIterator]();
  assert.equal((await events.next()).value?.type, 'ready');
  assert.equal(await session.send(input), 'started');
  assert.equal(await collectTurn(events), 'Fixture response.');
  assert.equal(await session.send(input), 'started');
  assert.equal(await collectTurn(events), 'Fixture response.');
  await session.close();
  assert.equal((await events.next()).value?.type, 'closed');

  const resumed = await adapter.open({ ...opts, resume: { id: session.id! } });
  t.after(() => resumed.close());
  assert.equal(resumed.id, session.id);
  assert.equal(await resumed.send(input), 'started');
  assert.equal(await collectTurn(resumed.events[Symbol.asyncIterator]()), 'Fixture response.');

  const fork = await resumed.fork();
  t.after(() => fork.close());
  assert.notEqual(fork.id, resumed.id);
  assert.equal(await fork.send(input), 'started');
  assert.equal(await collectTurn(fork.events[Symbol.asyncIterator]()), 'Fixture response.');
});

test('Claude is told plainly that the person refused, and receives images', { timeout: 15_000 }, async (t) => {
  const session = await adapter.open!({ cwd: process.cwd(), profile: { harness: 'claude' } });
  t.after(() => session.close());
  const events = session.events[Symbol.asyncIterator]();
  await session.send([{ type: 'text', text: 'ask permission' }]);
  for (;;) {
    const { value } = await events.next();
    assert.ok(value && value.type !== 'closed');
    if (value.type !== 'request') continue;
    assert.equal(value.kind, 'command');
    await session.answer(value.id, { type: 'refuse', why: 'test' });
    break;
  }
  assert.equal(await collectTurn(events), 'The user refused this, so it did not run. Their reason: test');

  const dir = mkdtempSync(join(tmpdir(), 'ellery-image-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'shot.PNG'), 'pixels');
  await session.send([{ type: 'image', path: join(dir, 'shot.PNG') }]);
  assert.equal(await collectTurn(events), `base64 image/png ${Buffer.from('pixels').toString('base64')}`);
  await assert.rejects(session.send([{ type: 'image', path: join(dir, 'notes.pdf') }]), /PNG, JPEG, GIF and WebP/);
});

test('a command that wants the internet asks for the internet, not for a file', { timeout: 15_000 }, async (t) => {
  const session = await adapter.open!({ cwd: process.cwd(), profile: { harness: 'claude' } });
  t.after(() => session.close());
  await session.send([{ type: 'text', text: 'ask network' }]);
  for await (const event of session.events) {
    assert.notEqual(event.type, 'closed');
    if (event.type !== 'request') continue;
    assert.equal(event.kind, 'network');
    assert.match(event.text, /example\.com/);
    break;
  }
});
