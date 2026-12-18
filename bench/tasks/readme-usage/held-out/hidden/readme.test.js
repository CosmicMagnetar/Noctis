import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
test('usage names index.js and keeps the intro', () => {
  const md = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(md, /Adds numbers\./);
  const usage = md.split(/^## Usage\s*$/m)[1];
  assert.match(usage, /index\.js/);
  assert.equal((md.match(/^## Usage/gm) || []).length, 1);
});
