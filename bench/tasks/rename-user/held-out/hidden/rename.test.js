import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getUser } from '../users.js';
import { greet } from '../app.js';
test('same behaviour', () => {
  assert.equal(getUser(2), 'Linus');
  assert.equal(getUser(3), null);
  assert.equal(greet(2), 'Hello, Linus');
});
