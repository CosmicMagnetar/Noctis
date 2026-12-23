import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JobQueue } from './queue.js';

const gate = () => {
  let open;
  const wait = new Promise((r) => { open = r; });
  return { wait, open };
};
const tick = () => new Promise((r) => setTimeout(r, 5));

test('never runs more than the limit', async () => {
  const q = new JobQueue({ concurrency: 2 });
  let now = 0;
  let most = 0;
  const job = async () => { most = Math.max(most, ++now); await tick(); now--; };
  await Promise.all(Array.from({ length: 6 }, () => q.add(job)));
  assert.equal(most, 2);
});

test('higher priority starts first, then the order added', async () => {
  const q = new JobQueue({ concurrency: 1 });
  const g = gate();
  const order = [];
  const jobs = [q.add(() => g.wait), q.add(() => order.push('a')), q.add(() => order.push('b'), { priority: 5 }), q.add(() => order.push('c'))];
  await tick();
  g.open();
  await Promise.all(jobs);
  assert.deepEqual(order, ['b', 'a', 'c']);
});

test('retries, then rejects with the last error', async () => {
  const q = new JobQueue();
  let n = 0;
  await assert.rejects(q.add(() => { throw new Error(`try ${++n}`); }, { retries: 2 }), /try 3/);
});
