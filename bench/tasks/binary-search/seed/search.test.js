import assert from 'node:assert/strict';
import { test } from 'node:test';
import { search } from './search.js';
test('finds', () => {
  assert.equal(search([1, 3, 5, 7], 5), 2);
  assert.equal(search([1, 3, 5, 7], 4), -1);
  assert.equal(search([2, 2, 2], 2), 0, 'the first occurrence');
});
