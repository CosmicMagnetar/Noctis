import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as strings from './strings.js';
import * as numbers from './numbers.js';
import { capitalize, clamp } from './utils.js';
test('split', () => {
  assert.equal(strings.capitalize('ada'), 'Ada');
  assert.equal(numbers.clamp(5, 0, 3), 3);
  assert.equal(capitalize('x'), 'X');
  assert.equal(clamp(-1, 0, 3), 0);
});
