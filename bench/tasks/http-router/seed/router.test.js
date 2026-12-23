import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRouter } from './router.js';

const h = (name) => Object.assign(() => name, { id: name });

test('parameters, whatever the order of registration', () => {
  const r = createRouter().on('GET', '/users/:id', h('one')).on('GET', '/users/me', h('me')).on('GET', '/files/*path', h('files'));
  assert.equal(r.handle('GET', '/users/me').handler.id, 'me');
  assert.deepEqual(r.handle('GET', '/users/42').params, { id: '42' });
  assert.deepEqual(r.handle('GET', '/files/a/b.txt').params, { path: 'a/b.txt' });
});

test('404 and 405', () => {
  const r = createRouter().on('POST', '/users', h('add')).on('DELETE', '/users', h('clear'));
  assert.deepEqual(r.handle('GET', '/nope'), { status: 404 });
  assert.deepEqual(r.handle('PUT', '/users'), { status: 405, allow: ['DELETE', 'POST'] });
});
