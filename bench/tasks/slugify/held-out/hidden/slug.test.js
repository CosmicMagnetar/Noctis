import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slugify } from '../slug.js';
test('more slugs', () => {
  assert.equal(slugify('Already-Slug'), 'already-slug');
  assert.equal(slugify('!!!'), '');
  assert.equal(slugify('--a  b--'), 'a-b');
  assert.equal(slugify('Top 10 Tips'), 'top-10-tips');
});
