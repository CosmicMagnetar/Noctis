import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readUser } from './api.js';
import { summary } from './report.js';
test('promises', async () => {
  assert.equal((await readUser(1)).name, 'Ada');
  assert.equal(await summary([1, 2]), '2 users: Ada, Lin');
});
