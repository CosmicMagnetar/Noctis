import assert from 'node:assert/strict';
import { test } from 'node:test';
import { get, set } from './pointer.js';
test('basic', () => {
  assert.equal(get({ a: { b: [1, 2] } }, '/a/b/1'), 2);
  assert.deepEqual(set({ a: 1 }, '/b', 2), { a: 1, b: 2 });
});
