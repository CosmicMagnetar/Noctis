import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Emitter } from './emitter.js';
test('on and emit', () => {
  const e = new Emitter();
  const got = [];
  e.on('x', (a) => got.push(a));
  assert.equal(e.emit('x', 1), 1);
  assert.deepEqual(got, [1]);
});
