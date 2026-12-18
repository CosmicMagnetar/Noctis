import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatBytes } from '../bytes.js';
test('edges', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1023), '1023 B');
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(1024 * 1024 - 1), '1 MB');
  assert.equal(formatBytes(-1536), '-1.5 KB');
  assert.equal(formatBytes(5 * 1024 ** 4), '5 TB');
  assert.equal(formatBytes(1.25 * 1024 ** 3), '1.3 GB');
  assert.throws(() => formatBytes(NaN));
  assert.throws(() => formatBytes(Infinity));
});
