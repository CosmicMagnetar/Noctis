import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as users from './users.js';
import { greet } from './app.js';
test('renamed, same behaviour', () => {
  assert.equal(typeof users.getUser, 'function');
  assert.equal(users.getUsr, undefined);
  assert.equal(greet(1), 'Hello, Ada');
  assert.equal(greet(9), 'Who are you?');
  for (const f of ['users.js', 'app.js']) assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), 'utf8'), /getUsr/);
});
