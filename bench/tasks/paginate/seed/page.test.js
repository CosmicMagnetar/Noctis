import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paginate } from './page.js';
test('pages', () => {
  const r = paginate([1, 2, 3, 4], 2, 2);
  assert.deepEqual(r, { items: [3, 4], page: 2, totalPages: 2, hasNext: false, hasPrev: true });
});
