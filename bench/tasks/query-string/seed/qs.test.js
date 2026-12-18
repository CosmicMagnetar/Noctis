import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse, stringify } from './qs.js';
test('round trip', () => {
  assert.deepEqual(parse('?a=1&b=two'), { a: '1', b: 'two' });
  assert.equal(stringify({ a: '1', b: 'two' }), 'a=1&b=two');
});
