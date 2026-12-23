import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from './regex.js';

const same = (pattern, text) => {
  const m = new RegExp(pattern).exec(text);
  assert.deepEqual(compile(pattern).exec(text), m && { index: m.index, groups: [...m] }, `/${pattern}/ on ${JSON.stringify(text)}`);
};

test('finds what JavaScript finds', () => {
  same('b+', 'aabbb');
  same('(\\w+)@(\\w+)\\.com', 'mail bob@site.com now');
  same('a|ab', 'xab');
  same('x', 'abc');
});

test('is not slow on a pattern that makes backtracking explode', () => {
  assert.equal(compile('(a+)+b').exec('a'.repeat(5000)), null);
});
