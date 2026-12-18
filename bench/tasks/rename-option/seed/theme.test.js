import assert from 'node:assert/strict';
import { test } from 'node:test';
import { button } from './button.js';
import { resolveTheme } from './theme.js';
test('color', () => {
  assert.equal(button('Go', { color: 'red' }), '<button class="btn-red btn-md">Go</button>');
  assert.equal(resolveTheme({}).color, 'blue');
});
