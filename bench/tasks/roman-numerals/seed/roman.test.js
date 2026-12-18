import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toRoman, fromRoman } from './roman.js';
test('converts', () => {
  assert.equal(toRoman(1994), 'MCMXCIV');
  assert.equal(fromRoman('MMXXIV'), 2024);
});
