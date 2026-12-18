import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { badge } from '../badge.js';
import { button } from '../button.js';
import { resolveTheme } from '../theme.js';
test('compatibility and cleanup', () => {
  const warned = [];
  const warn = (m) => warned.push(m);
  assert.equal(badge('new', { colour: 'green' }, warn), '<span class="badge-green">new</span>');
  assert.equal(warned.length, 1);
  assert.match(warned[0], /colour is deprecated/);
  assert.equal(button('x', { color: 'red', colour: 'green' }, warn), '<button class="btn-red btn-md">x</button>');
  assert.equal(resolveTheme({ color: 'pink' }, warn).colour, undefined);
  assert.equal(warned.length, 2);
  for (const f of ['button.js', 'badge.js']) assert.doesNotMatch(readFileSync(new URL('../' + f, import.meta.url), 'utf8'), /colour/);
});
