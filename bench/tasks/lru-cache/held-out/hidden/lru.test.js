import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LRU } from '../lru.js';
test('capacity one and updates', () => {
  const c = new LRU(1);
  c.set('a', 1);
  c.set('b', 2);
  assert.equal(c.get('a'), undefined);
  assert.equal(c.size, 1);
  const d = new LRU(2);
  d.set('a', 1);
  d.set('b', 2);
  d.set('a', 3);
  d.set('c', 4);
  assert.equal(d.get('b'), undefined, 'updating a key marks it recently used');
  assert.equal(d.get('a'), 3);
  assert.equal(d.get('missing'), undefined);
  assert.equal(d.size, 2);
});
