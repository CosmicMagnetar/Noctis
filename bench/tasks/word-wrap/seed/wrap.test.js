import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wrap } from './wrap.js';
test('wraps at spaces', () => {
  assert.equal(wrap('the quick brown fox', 10), 'the quick\nbrown fox');
});
