import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitArgs } from './args.js';
test('quotes', () => {
  assert.deepEqual(splitArgs('git commit -m "first commit"'), ['git', 'commit', '-m', 'first commit']);
  assert.deepEqual(splitArgs("echo 'a  b'"), ['echo', 'a  b']);
});
