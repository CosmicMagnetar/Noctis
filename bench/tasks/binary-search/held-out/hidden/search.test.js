import assert from 'node:assert/strict';
import { test } from 'node:test';
import { search } from '../search.js';
test('first duplicate, edges, large', () => {
  assert.equal(search([1, 2, 2, 2, 3], 2), 1);
  assert.equal(search([2, 2], 2), 0);
  assert.equal(search([], 1), -1);
  assert.equal(search([1], 1), 0);
  assert.equal(search([1, 3], 3), 1);
  assert.equal(search([1, 3], 9), -1);
  assert.equal(search([1, 3], 0), -1);
  const big = Array.from({ length: 100000 }, (_, i) => i * 2);
  assert.equal(search(big, 99998), 49999);
  assert.equal(search(big, 99999), -1);
});
