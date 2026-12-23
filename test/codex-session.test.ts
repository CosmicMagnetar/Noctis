import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { missingModel } from '../src/adapters/codex.js';
import { appEvents, modelHelp } from '../src/adapters/codex-app.js';

test('recorded app-server messages link live session operations to their threads and turns', () => {
  const transcript = readFileSync('test/fixtures/codex-session.jsonl', 'utf8').trim().split('\n');
  const entries = transcript.map((line) => JSON.parse(line));
  const request = (method: string) => entries.find((entry) => entry.direction === 'client' && entry.message.method === method).message;
  const reply = (id: number) => {
    const response = entries.find((entry) => entry.direction === 'server' && entry.message.id === id).message;
    assert.equal(response.error, undefined);
    return response.result;
  };
  const notification = (method: string, predicate: (params: any) => boolean) =>
    entries.find(({ direction, message }) => direction === 'server' && message.method === method && predicate(message.params))?.message;
  const start = reply(request('thread/start').id);
  const threadId = start.thread.id;
  const resume = request('thread/resume');
  assert.equal(resume.params.threadId, threadId);
  assert.equal(reply(resume.id).thread.id, threadId);
  const steer = request('turn/steer');
  const interrupt = request('turn/interrupt');
  assert.equal(steer.params.threadId, threadId);
  assert.equal(interrupt.params.threadId, threadId);
  assert.equal(steer.params.expectedTurnId, interrupt.params.turnId);
  assert.equal(reply(steer.id).turnId, interrupt.params.turnId);
  assert.deepEqual(reply(interrupt.id), {});
  assert.ok(notification('turn/completed', (params) => params.turn.id === interrupt.params.turnId && params.turn.status === 'interrupted'));
  const compact = request('thread/compact/start');
  assert.equal(compact.params.threadId, threadId);
  assert.deepEqual(reply(compact.id), {});
  assert.ok(notification('item/completed', (params) => params.threadId === threadId && params.item.type === 'contextCompaction'));
  const fork = request('thread/fork');
  assert.equal(fork.params.threadId, threadId);
  assert.notEqual(reply(fork.id).thread.id, threadId);
  const answer = notification('item/completed', (params) => params.threadId === threadId && params.item.type === 'agentMessage');
  assert.ok(answer);
  assert.equal(appEvents(answer.method, answer.params)[0]?.kind, 'log');
});

test('Codex adapter opens, resumes, steers, interrupts, compacts and forks using recorded replies', async (t) => {
  const { codexAdapter } = await import('../src/adapters/codex.js');
  const adapter = { ...codexAdapter, bin: new URL('../../test/fixtures/replay-codex-session.mjs', import.meta.url).pathname };
  assert.ok(adapter.open);
  const opts = { cwd: process.cwd(), profile: { harness: 'codex' as const, readOnly: true } };
  const input = [{ type: 'text' as const, text: 'test' }];
  const session = await adapter.open(opts);
  t.after(() => session.close());
  const events = session.events[Symbol.asyncIterator]();
  assert.equal((await events.next()).value?.type, 'ready');
  assert.equal(await session.send(input), 'started');
  const text = [];
  for (;;) {
    const { value } = await events.next();
    if (value?.type === 'closed') assert.fail(value.error);
    if (value?.type === 'text') text.push(value.delta);
    if (value?.type === 'turn' && value.state === 'done') break;
  }
  assert.equal(text.join(''), 'Fixture response.');
  await session.close();
  assert.equal((await events.next()).value?.type, 'closed');

  const resumed = await adapter.open({ ...opts, resume: { id: session.id! } });
  t.after(() => resumed.close());
  assert.equal(resumed.id, session.id);
  assert.equal(await resumed.send(input), 'started');
  assert.equal(await resumed.send(input), 'steered');
  await resumed.interrupt();
  const more = resumed.events[Symbol.asyncIterator]();
  for (;;) {
    const { value } = await more.next();
    if (value?.type === 'closed') assert.fail(value.error);
    if (value?.type === 'turn' && value.state === 'interrupted') break;
  }
  await resumed.compact();
  const fork = await resumed.fork();
  t.after(() => fork.close());
  assert.notEqual(fork.id, resumed.id);
});

test('a model the Codex account cannot use ends with what to do', () => {
  // Codex 0.169's own words, for a model set in ~/.codex/config.toml.
  const help = modelHelp("The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.");
  assert.match(help ?? '', /gpt-6\.3-astra/);
  assert.match(help ?? '', /--model/);
  assert.match(help ?? '', /config\.toml/);
  assert.equal(modelHelp('stream disconnected before completion'), undefined);
});

test('setup spots a configured Codex model the account does not list', () => {
  const list = JSON.stringify({ models: [{ slug: 'gpt-6-luna' }, { slug: 'gpt-5.6-luna' }] });
  assert.equal(missingModel('model = "gpt-6.3-astra"\n[tui]\nx = 1\n', list), 'gpt-6.3-astra');
  assert.equal(missingModel('model = "gpt-6-luna"\n', list), undefined);
  assert.equal(missingModel('model = "mine"\nmodel_provider = "local"\n', list), undefined);
  assert.equal(missingModel('[profiles.x]\nmodel = "other"\n', list), undefined);
  assert.equal(missingModel('model = "gpt-6.3-astra"\n', 'not json'), undefined);
});
