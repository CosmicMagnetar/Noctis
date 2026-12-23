import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeEmpty, deposit, open, transfer } from '../accounts.js';
import { run } from '../cli.js';
import { report, total } from '../report.js';
import { createStore } from '../store.js';

const seed = () => ({ a: { owner: 'Ann', balance: 500 }, b: { owner: 'Bo', balance: 500 }, c: { owner: 'Cy', balance: 0 }, d: { owner: 'Di', balance: 0 } });
const slow = { delay: () => new Promise((r) => setTimeout(r, 1 + Math.random() * 4)) };

test('every method waits for the delay', async () => {
  let waits = 0;
  const s = createStore(seed(), { delay: async () => { waits++; } });
  await s.get('a'); await s.set('a', { owner: 'A', balance: 1 }); await s.list(); await s.remove('a');
  assert.equal(waits, 4);
});

test('on a slow store, work is finished when the promise resolves', async () => {
  const s = createStore(seed(), slow);
  assert.deepEqual(await closeEmpty(s), ['c', 'd']);
  assert.deepEqual(await s.list(), ['a', 'b']);
  await deposit(s, 'a', 25);
  assert.equal((await s.get('a')).balance, 525);
  assert.equal(await total(s), 1025);
});

test('report order: balance, then id', async () => {
  assert.equal(await report(createStore(seed(), slow)), 'a Ann 5.00\nb Bo 5.00');
});

test('open and deposit reject', async () => {
  const s = createStore(seed(), slow);
  await assert.rejects(open(s, 'a', 'X'), /account a exists/);
  await assert.rejects(deposit(s, 'zz', 1), /no account zz/);
  assert.deepEqual(await open(s, 'e', 'Eve'), { owner: 'Eve', balance: 0 });
});

test('transfers at the same time lose no money, also after one that fails', async () => {
  const s = createStore(seed(), slow);
  const all = await Promise.allSettled([transfer(s, 'a', 'b', 9999), transfer(s, 'a', 'b', 100), transfer(s, 'b', 'a', 50), transfer(s, 'a', 'c', 10)]);
  assert.deepEqual(all.map((r) => r.status), ['rejected', 'fulfilled', 'fulfilled', 'fulfilled']);
  assert.deepEqual([(await s.get('a')).balance, (await s.get('b')).balance, (await s.get('c')).balance], [440, 550, 10]);
});

test('every command on a slow store', async () => {
  const s = createStore(seed(), slow);
  const out = [];
  for (const line of ['open e Eve', 'open e Eve', 'deposit e 5', 'close-empty', 'close-empty', 'total', 'nope']) out.push(await run(s, line));
  assert.deepEqual(out, ['opened for Eve', 'error: account e exists', 'ok', 'c,d', 'none', '1005', 'error: unknown command nope']);
});
