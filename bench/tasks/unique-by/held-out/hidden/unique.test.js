import assert from 'node:assert/strict';
import { test } from 'node:test';
import { uniqueBy } from '../unique.js';
test('types, order, functions', () => {
  assert.deepEqual(uniqueBy([{ k: 1 }, { k: '1' }, { k: 1 }], 'k'), [{ k: 1 }, { k: '1' }]);
  assert.deepEqual(uniqueBy([3, 1, 3, 2, 1], (x) => x), [3, 1, 2]);
  assert.deepEqual(uniqueBy([{ k: NaN, n: 1 }, { k: NaN, n: 2 }], 'k').map((x) => x.n), [1]);
  assert.deepEqual(uniqueBy(['b', 'B', 'a'], (s) => s.toLowerCase()), ['b', 'a']);
  assert.deepEqual(uniqueBy([{ k: 'z' }, { k: 'a' }], 'k').map((x) => x.k), ['z', 'a']);
  assert.deepEqual(uniqueBy([], 'k'), []);
});
