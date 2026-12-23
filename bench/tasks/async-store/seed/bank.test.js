import assert from 'node:assert/strict';
import { test } from 'node:test';
import { transfer } from './accounts.js';
import { run } from './cli.js';
import { report } from './report.js';
import { createStore } from './store.js';

const seed = () => ({ a: { owner: 'Ann', balance: 500 }, b: { owner: 'Bo', balance: 900 }, c: { owner: 'Cy', balance: 0 } });

test('the store answers with promises', async () => {
  const s = createStore(seed());
  assert.ok(s.get('a') instanceof Promise);
  assert.deepEqual(await s.list(), ['a', 'b', 'c']);
});

test('report is sorted, richest first', async () => {
  assert.equal(await report(createStore(seed())), 'b Bo 9.00\na Ann 5.00');
});

test('a failed transfer rejects and changes nothing', async () => {
  const s = createStore(seed());
  await assert.rejects(transfer(s, 'a', 'b', 501), /insufficient/);
  assert.equal((await s.get('a')).balance, 500);
});

test('the command line still answers', async () => {
  const s = createStore(seed());
  assert.equal(await run(s, 'transfer a b 100'), 'ok');
  assert.equal(await run(s, 'transfer a zz 100'), 'error: no such account');
});
