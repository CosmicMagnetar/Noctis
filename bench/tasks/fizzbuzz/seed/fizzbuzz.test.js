import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fizzbuzz } from './fizzbuzz.js';
test('fizzbuzz', () => {
  assert.deepEqual(fizzbuzz(5), ['1', '2', 'Fizz', '4', 'Buzz']);
  assert.equal(fizzbuzz(15)[14], 'FizzBuzz');
  assert.deepEqual(fizzbuzz(0), []);
});
