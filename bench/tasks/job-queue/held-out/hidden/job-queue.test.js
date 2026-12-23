import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JobQueue } from '../queue.js';

const gate = () => {
  let open;
  const wait = new Promise((r) => { open = r; });
  return { wait, open };
};
const tick = () => new Promise((r) => setTimeout(r, 5));

test('results come back, and a failure does not stop the queue', async () => {
  const q = new JobQueue();
  const bad = assert.rejects(q.add(() => { throw new Error('no'); }), /no/);
  assert.equal(await q.add(() => 7), 7);
  await bad;
  assert.equal(await q.add(async () => 8), 8);
});

test('a retrying job keeps its slot', async () => {
  const q = new JobQueue({ concurrency: 1 });
  const order = [];
  let n = 0;
  const a = q.add(async () => { order.push(`a${++n}`); await tick(); if (n < 3) throw new Error('again'); return n; }, { retries: 5 });
  const b = q.add(() => order.push('b'), { priority: 9 });
  assert.equal(await a, 3);
  await b;
  assert.equal(order.at(-1) === 'b' || order[0] === 'b', true, order.join());
});

test('aborting a waiting job removes it and never calls it', async () => {
  const q = new JobQueue();
  const g = gate();
  const first = q.add(() => g.wait);
  const c = new AbortController();
  let called = false;
  const p = q.add(() => { called = true; }, { signal: c.signal });
  const failed = assert.rejects(p, /changed my mind/);
  await tick();
  assert.equal(q.waiting, 1);
  c.abort(new Error('changed my mind'));
  await failed;
  assert.equal(q.waiting, 0);
  g.open();
  await first;
  await q.onIdle();
  assert.equal(called, false);
  await assert.rejects(q.add(() => { called = true; }, { signal: c.signal }), /changed my mind/);
  assert.equal(called, false);
});

test('aborting while running: a success still counts, a failure is not retried', async () => {
  const q = new JobQueue({ concurrency: 2 });
  const g = gate();
  const c = new AbortController();
  let tries = 0;
  const ok = q.add(async () => { await g.wait; return 'done'; }, { signal: c.signal });
  const bad = q.add(async () => { tries++; await g.wait; throw new Error('job error'); }, { signal: c.signal, retries: 3 });
  const failed = assert.rejects(bad, /stop now/);
  await tick();
  c.abort(new Error('stop now'));
  g.open();
  assert.equal(await ok, 'done');
  await failed;
  assert.equal(tries, 1);
});

test('pause holds new jobs, resume carries on, counts are right', async () => {
  const q = new JobQueue({ concurrency: 2 });
  q.pause();
  const jobs = [1, 2, 3].map((v) => q.add(async () => { await tick(); return v; }));
  await tick();
  assert.deepEqual([q.running, q.waiting], [0, 3]);
  q.resume();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([q.running, q.waiting], [2, 1]);
  assert.deepEqual(await Promise.all(jobs), [1, 2, 3]);
});

test('onIdle waits for running and waiting jobs, and resolves at once when idle', async () => {
  const q = new JobQueue();
  await q.onIdle();
  let done = 0;
  for (let i = 0; i < 3; i++) void q.add(async () => { await tick(); done++; });
  await q.onIdle();
  assert.equal(done, 3);
  assert.deepEqual([q.running, q.waiting], [0, 0]);
});
