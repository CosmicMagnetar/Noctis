import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from './config.js';
test('env overrides', () => {
  const c = loadConfig({ APP_PORT: '9000', APP_VERBOSE: 'true' });
  assert.equal(c.port, 9000);
  assert.equal(c.verbose, true);
  assert.equal(c.host, 'localhost');
});
