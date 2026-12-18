import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffLines, unified } from './diff.js';
test('diffs', () => {
  assert.deepEqual(diffLines('a\nb\nc', 'a\nc'), [{ op: ' ', line: 'a' }, { op: '-', line: 'b' }, { op: ' ', line: 'c' }]);
  assert.equal(unified('x', 'y'), '-x\n+y');
});
