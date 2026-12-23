import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRouter } from '../router.js';

const h = (name) => Object.assign(() => name, { id: name });
const id = (r) => r.handler?.id ?? r.status;

test('the leftmost difference decides', () => {
  const r = createRouter().on('GET', '/*rest', h('any')).on('GET', '/:a/new', h('param-first')).on('GET', '/posts/:b', h('text-first')).on('GET', '/posts/*r', h('posts-rest'));
  assert.equal(id(r.handle('GET', '/posts/new')), 'text-first');
  assert.equal(id(r.handle('GET', '/tags/new')), 'param-first');
  assert.equal(id(r.handle('GET', '/posts/1/2')), 'posts-rest');
  assert.equal(id(r.handle('GET', '/x/y/z')), 'any');
});

test('a wildcard needs at least one segment', () => {
  const r = createRouter().on('GET', '/files/*p', h('f'));
  assert.equal(id(r.handle('GET', '/files')), 404);
  assert.equal(id(r.handle('GET', '/files/')), 404);
});

test('trailing slash, root and case', () => {
  const r = createRouter().on('GET', '/', h('root')).on('GET', '/About', h('about'));
  assert.equal(id(r.handle('GET', '/')), 'root');
  assert.equal(id(r.handle('GET', '/About/')), 'about');
  assert.equal(id(r.handle('GET', '/about')), 404);
});

test('decoding happens after splitting; bad encoding is 400', () => {
  const r = createRouter().on('GET', '/tags/:name', h('tag')).on('GET', '/f/*p', h('f'));
  assert.deepEqual(r.handle('GET', '/tags/a%2Fb%20c').params, { name: 'a/b c' });
  assert.deepEqual(r.handle('GET', '/f/x%20y/z').params, { p: 'x y/z' });
  assert.deepEqual(r.handle('GET', '/tags/%E0%A4%A'), { status: 400 });
});

test('a less specific pattern is used when the best one lacks the method', () => {
  const r = createRouter().on('GET', '/users/me', h('me')).on('PUT', '/users/:id', h('put'));
  const got = r.handle('PUT', '/users/me');
  assert.equal(id(got), 'put');
  assert.deepEqual(got.params, { id: 'me' });
  assert.deepEqual(r.handle('PATCH', '/users/me'), { status: 405, allow: ['GET', 'HEAD', 'PUT'] });
});

test('HEAD falls back to GET, unless it has its own route', () => {
  const r = createRouter().on('GET', '/a', h('get')).on('GET', '/b', h('get-b')).on('HEAD', '/b', h('head-b'));
  assert.equal(id(r.handle('HEAD', '/a')), 'get');
  assert.equal(id(r.handle('HEAD', '/b')), 'head-b');
});

test('query strings', () => {
  const r = createRouter().on('GET', '/s', h('s'));
  assert.deepEqual({ ...r.handle('GET', '/s?q=a+b&t=1&t=2&t=3&e=').query }, { q: 'a b', t: ['1', '2', '3'], e: '' });
  assert.deepEqual({ ...r.handle('GET', '/s').query }, {});
});

test('same shape twice, or a wildcard in the middle, throws', () => {
  const r = createRouter().on('GET', '/u/:id', h('a')).on('POST', '/u/:id', h('b'));
  assert.throws(() => r.on('GET', '/u/:name', h('c')));
  assert.throws(() => r.on('GET', '/x/*rest/y', h('d')));
});
