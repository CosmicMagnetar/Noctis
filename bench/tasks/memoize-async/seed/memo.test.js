import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoizeAsync } from './memo.js';
test('shares in-flight calls', async () => {
  let calls = 0;
  const m = memoizeAsync(async (k) => { calls++; return k * 2; });
  const [a, b] = await Promise.all([m(2), m(2)]);
  assert.equal(a, 4);
  assert.equal(b, 4);
  assert.equal(calls, 1);
});
