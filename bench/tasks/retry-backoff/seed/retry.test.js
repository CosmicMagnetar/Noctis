import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retry } from './retry.js';
test('retries then succeeds', async () => {
  let n = 0;
  const waits = [];
  const v = await retry(async () => { if (++n < 3) throw new Error('x'); return 'ok'; }, { tries: 5, delays: [10, 20], sleep: async (ms) => { waits.push(ms); } });
  assert.equal(v, 'ok');
  assert.deepEqual(waits, [10, 20]);
});
