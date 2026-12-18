import assert from 'node:assert/strict';
import { test } from 'node:test';
import { migrate } from './migrations.js';
import { createUser, findByEmail } from './users.js';
test('emails', () => {
  const db = migrate({});
  assert.equal(db.version, 3);
  createUser(db, 'ada', 'Ada@Example.com');
  assert.equal(findByEmail(db, 'ada@example.com').username, 'ada');
});
