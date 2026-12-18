import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import * as utils from '../utils.js';
import * as strings from '../strings.js';
import * as numbers from '../numbers.js';
test('same behaviour, no copies left', () => {
  assert.deepEqual(Object.keys(utils).sort(), ['capitalize', 'clamp', 'round', 'truncate']);
  assert.deepEqual(Object.keys(strings).sort(), ['capitalize', 'truncate']);
  assert.deepEqual(Object.keys(numbers).sort(), ['clamp', 'round']);
  assert.equal(utils.truncate('abcdef', 4), 'abc…');
  assert.equal(utils.round(1.005, 1), 1);
  assert.equal(utils.round(2.345, 2), 2.35);
  assert.equal(utils.capitalize, strings.capitalize);
  assert.doesNotMatch(readFileSync(new URL('../utils.js', import.meta.url), 'utf8'), /function/);
});
