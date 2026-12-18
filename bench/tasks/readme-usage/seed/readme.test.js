import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
test('README has a usage section', () => {
  const md = readFileSync(new URL('README.md', import.meta.url), 'utf8');
  assert.match(md, /^# tiny-add/m);
  const usage = md.split(/^## Usage\s*$/m)[1];
  assert.ok(usage, 'has a ## Usage heading');
  assert.match(usage, /npm test/);
  assert.match(usage, /```[\s\S]*add\(/);
});
