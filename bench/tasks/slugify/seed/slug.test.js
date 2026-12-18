import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slugify } from './slug.js';
test('collapses and trims', () => {
  assert.equal(slugify('  Hello,  World! '), 'hello-world');
  assert.equal(slugify('a--b'), 'a-b');
});
