import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeDeep } from './merge.js';
test('merges without mutating', () => {
  const a = { x: { y: 1 }, list: [1, 2, 3] };
  const r = mergeDeep(a, { x: { z: 2 }, list: [9] });
  assert.deepEqual(r, { x: { y: 1, z: 2 }, list: [9] });
  assert.deepEqual(a, { x: { y: 1 }, list: [1, 2, 3] });
});
