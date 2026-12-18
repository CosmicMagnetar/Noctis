import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render } from './template.js';
test('fills values', () => {
  assert.equal(render('Hi {{name}}!', { name: 'Ada' }), 'Hi Ada!');
  assert.equal(render('{{ user.name }}', { user: { name: 'Lin' } }), 'Lin');
});
