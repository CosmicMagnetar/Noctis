import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCsvLine } from './csv.js';
test('parses quoted fields', () => {
  assert.deepEqual(parseCsvLine('a,b,c'), ['a', 'b', 'c']);
  assert.deepEqual(parseCsvLine('"x, y",z'), ['x, y', 'z']);
  assert.deepEqual(parseCsvLine('"say ""hi""",2'), ['say "hi"', '2']);
  assert.deepEqual(parseCsvLine('a,,b'), ['a', '', 'b']);
});
