import assert from 'node:assert/strict';
import { test } from 'node:test';
import { uniqueBy } from './unique.js';
test('keeps the first', () => {
  const r = uniqueBy([{ id: 1, v: 'a' }, { id: 2, v: 'b' }, { id: 1, v: 'c' }], 'id');
  assert.deepEqual(r.map((x) => x.v), ['a', 'b']);
});
