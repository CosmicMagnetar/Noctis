import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatBytes } from './bytes.js';
test('formats', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(2 * 1024 * 1024), '2 MB');
});
