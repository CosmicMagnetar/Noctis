import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions } from './semver.js';
test('orders versions', () => {
  assert.equal(compareVersions('1.10.0', '1.9.0'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0.0-alpha', '1.0.0'), -1);
});
