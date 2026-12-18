import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toRoman, fromRoman } from '../roman.js';
test('range and canonical form', () => {
  for (const n of [1, 4, 9, 14, 40, 90, 400, 444, 999, 3999]) assert.equal(fromRoman(toRoman(n)), n);
  assert.equal(toRoman(3999), 'MMMCMXCIX');
  assert.throws(() => toRoman(0));
  assert.throws(() => toRoman(4000));
  assert.throws(() => toRoman(2.5));
  assert.throws(() => fromRoman('IIII'));
  assert.throws(() => fromRoman('IC'));
  assert.throws(() => fromRoman(''));
  assert.throws(() => fromRoman('abc'));
});
