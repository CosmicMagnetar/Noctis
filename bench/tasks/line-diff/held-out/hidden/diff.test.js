import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffLines, unified } from '../diff.js';
const count = (d, op) => d.filter((x) => x.op === op).length;
test('minimal, ordered, edges', () => {
  const a = 'one\ntwo\nthree\nfour\nfive';
  const b = 'zero\none\nthree\nfour\n4.5\nfive';
  const d = diffLines(a, b);
  assert.equal(count(d, ' '), 4, 'keeps the longest common subsequence');
  assert.equal(count(d, '-'), 1);
  assert.equal(count(d, '+'), 2);
  assert.deepEqual(d.filter((x) => x.op !== '+').map((x) => x.line), a.split('\n'));
  assert.deepEqual(d.filter((x) => x.op !== '-').map((x) => x.line), b.split('\n'));
  assert.deepEqual(diffLines('', ''), []);
  assert.deepEqual(diffLines('', 'a'), [{ op: '+', line: 'a' }]);
  assert.equal(unified('a\nb', 'a\nc'), ' a\n-b\n+c');
  const big = Array.from({ length: 400 }, (_, i) => 'l' + i).join('\n');
  assert.equal(count(diffLines(big, big.replace('l200', 'L200')), ' '), 399);
});
