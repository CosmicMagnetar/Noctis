import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retry } from '../retry.js';
test('limits, reused delay, non-retryable', async () => {
  let n = 0;
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); };
  await assert.rejects(retry(async () => { n++; throw new Error('e' + n); }, { tries: 4, delays: [5], sleep }), /e4/);
  assert.equal(n, 4);
  assert.deepEqual(waits, [5, 5, 5]);
  let m = 0;
  const fatal = Object.assign(new Error('fatal'), { retryable: false });
  await assert.rejects(retry(async () => { m++; throw fatal; }, { tries: 9, delays: [1], sleep }), /fatal/);
  assert.equal(m, 1);
  assert.equal(await retry(async () => 7, { tries: 1, delays: [], sleep }), 7);
});
