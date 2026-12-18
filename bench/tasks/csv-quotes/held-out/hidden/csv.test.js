import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCsvLine } from '../csv.js';
test('edge cases', () => {
  assert.deepEqual(parseCsvLine('"",x'), ['', 'x']);
  assert.deepEqual(parseCsvLine('a,'), ['a', '']);
  assert.deepEqual(parseCsvLine('"a,b,c"'), ['a,b,c']);
  assert.deepEqual(parseCsvLine('""""'), ['"']);
});
