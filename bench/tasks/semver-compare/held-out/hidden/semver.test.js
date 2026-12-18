import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions as c } from '../semver.js';
test('pre-releases and prefixes', () => {
  assert.equal(c('v2.0.0', '2.0.0'), 0);
  assert.equal(c('1.0.0-alpha', '1.0.0-alpha.1'), -1);
  assert.equal(c('1.0.0-alpha.1', '1.0.0-alpha.beta'), -1);
  assert.equal(c('1.0.0-beta.2', '1.0.0-beta.11'), -1);
  assert.equal(c('1.0.0-rc.1', '1.0.0-beta.11'), 1);
  assert.equal(c('0.0.10', '0.0.9'), 1);
  assert.equal(c('2.0.0', '10.0.0'), -1);
  assert.throws(() => c('1.0', '1.0.0'));
  assert.throws(() => c('latest', '1.0.0'));
});
