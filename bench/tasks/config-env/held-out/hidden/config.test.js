import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../config.js';
import { DEFAULTS } from '../defaults.js';
test('snake case, types, errors, purity', () => {
  assert.equal(loadConfig({ APP_MAX_RETRIES: '7' }).maxRetries, 7);
  assert.equal(loadConfig({ APP_VERBOSE: '0' }).verbose, false);
  assert.equal(loadConfig({ APP_VERBOSE: 'TRUE' }).verbose, true);
  assert.equal(loadConfig({ APP_HOST: '0.0.0.0' }).host, '0.0.0.0');
  assert.throws(() => loadConfig({ APP_PORT: '80abc' }), /APP_PORT/);
  assert.throws(() => loadConfig({ APP_PORT: '' }), /APP_PORT/);
  assert.throws(() => loadConfig({ APP_VERBOSE: 'yes' }), /APP_VERBOSE/);
  assert.equal(loadConfig({ APP_NOPE: '1' }).nope, undefined);
  loadConfig({ APP_PORT: '1' });
  assert.equal(DEFAULTS.port, 8080);
});
