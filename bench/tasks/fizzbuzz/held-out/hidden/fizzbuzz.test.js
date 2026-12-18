import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fizzbuzz } from '../fizzbuzz.js';
test('longer runs', () => {
  const r = fizzbuzz(30);
  assert.equal(r.length, 30);
  assert.equal(r[29], 'FizzBuzz');
  assert.equal(r[9], 'Buzz');
  assert.equal(r[6], '7');
  assert.ok(r.every((x) => typeof x === 'string'));
});
