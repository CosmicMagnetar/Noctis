import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeDeep } from '../merge.js';
test('deeper and type changes', () => {
  const src = { a: { b: { c: 1 } } };
  const r = mergeDeep({ a: { b: { d: 2 }, e: 3 } }, src);
  assert.deepEqual(r, { a: { b: { c: 1, d: 2 }, e: 3 } });
  r.a.b.c = 99;
  assert.equal(src.a.b.c, 1, 'source is not shared');
  assert.deepEqual(mergeDeep({ a: [1] }, { a: { k: 1 } }), { a: { k: 1 } });
  assert.deepEqual(mergeDeep({ a: { k: 1 } }, { a: null }), { a: null });
  assert.deepEqual(mergeDeep({ a: { k: [1] } }, { a: { k: [] } }), { a: { k: [] } });
});
