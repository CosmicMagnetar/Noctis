import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { readUser, readUsers } from '../api.js';
import { summary } from '../report.js';
test('rejections, order, no callbacks left', async () => {
  await assert.rejects(readUser(9), /no user 9/);
  await assert.rejects(summary([1, 9]), /no user 9/);
  assert.deepEqual((await readUsers([2, 1])).map((u) => u.name), ['Lin', 'Ada']);
  assert.equal(await summary([]), '0 users: ');
  assert.ok(readUser(1) instanceof Promise);
  const src = readFileSync(new URL('../report.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\bcb\b/);
});
