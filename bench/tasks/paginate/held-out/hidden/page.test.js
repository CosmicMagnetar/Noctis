import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paginate } from '../page.js';
test('clamping, empty, uneven', () => {
  const list = [1, 2, 3, 4, 5];
  assert.deepEqual(paginate(list, 3, 2), { items: [5], page: 3, totalPages: 3, hasNext: false, hasPrev: true });
  assert.deepEqual(paginate(list, 9, 2).page, 3);
  assert.deepEqual(paginate(list, 0, 2), { items: [1, 2], page: 1, totalPages: 3, hasNext: true, hasPrev: false });
  assert.deepEqual(paginate([], 1, 10), { items: [], page: 1, totalPages: 0, hasNext: false, hasPrev: false });
  assert.deepEqual(paginate([], 4, 10).page, 1);
  assert.throws(() => paginate(list, 1, 0));
  assert.throws(() => paginate(list, 1, 1.5));
});
