import assert from 'node:assert/strict';
import { test } from 'node:test';
import { migrate } from '../migrations.js';
import { createUser, findByEmail } from '../users.js';
test('migrates existing users, validates, idempotent', () => {
  const db = { version: 2, users: [{ id: 1, username: 'Grace', active: true }] };
  migrate(db);
  assert.equal(db.users[0].email, 'grace@example.com');
  migrate(db);
  assert.equal(db.version, 3);
  assert.equal(db.users.length, 1);
  createUser(db, 'lin', '  Lin@Mail.COM ');
  assert.equal(findByEmail(db, 'LIN@mail.com').username, 'lin');
  assert.throws(() => createUser(db, 'x', 'lin@mail.com'));
  assert.throws(() => createUser(db, 'y', 'GRACE@example.com'));
  assert.throws(() => createUser(db, 'z', 'nope'));
  assert.equal(findByEmail(db, 'missing@x.y'), null);
});
