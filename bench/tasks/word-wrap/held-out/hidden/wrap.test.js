import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wrap } from '../wrap.js';
test('edges', () => {
  assert.equal(wrap('a  b   c', 3), 'a b\nc');
  assert.equal(wrap('supercalifragilistic is long', 5), 'supercalifragilistic\nis\nlong');
  assert.equal(wrap('one two\n\nthree', 20), 'one two\n\nthree');
  assert.equal(wrap('exact fit', 9), 'exact fit');
  assert.equal(wrap('', 5), '');
});
