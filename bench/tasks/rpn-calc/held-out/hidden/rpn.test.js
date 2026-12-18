import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate } from '../rpn.js';
test('ops, numbers, errors', () => {
  assert.equal(evaluate('5 1 2 + 4 * + 3 -'), 14);
  assert.equal(evaluate('-2.5 2 *'), -5);
  assert.equal(evaluate('10 4 -'), 6);
  assert.equal(evaluate('1 2 swap -'), 1);
  assert.equal(evaluate('3 dup *'), 9);
  assert.equal(evaluate('  7  '), 7);
  assert.throws(() => evaluate('1 0 /'), /zero/);
  assert.throws(() => evaluate('1 x +'), /unknown/);
  assert.throws(() => evaluate('1 +'), /few/);
  assert.throws(() => evaluate('1 2'), /many|left/);
  assert.throws(() => evaluate(''));
});
