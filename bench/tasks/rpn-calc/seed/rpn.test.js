import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate } from './rpn.js';
test('evaluates', () => {
  assert.equal(evaluate('3 4 + 2 *'), 14);
  assert.equal(evaluate('2 3 ^'), 8);
});
