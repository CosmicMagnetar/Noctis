import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse, stringify } from '../qs.js';
test('arrays, encoding, blanks', () => {
  assert.deepEqual(parse('t=a&t=b&t=c'), { t: ['a', 'b', 'c'] });
  assert.deepEqual(parse('q=hello+world&x=%26%3D'), { q: 'hello world', x: '&=' });
  assert.deepEqual(parse('flag&y='), { flag: '', y: '' });
  assert.deepEqual(parse(''), {});
  assert.equal(stringify({ t: ['a', 'b'], s: 'a b&c', u: undefined }), 't=a&t=b&s=a%20b%26c');
  assert.deepEqual(parse(stringify({ 'k y': ['1', '2 3'] })), { 'k y': ['1', '2 3'] });
});
