import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LRU } from './lru.js';
test('evicts the least recently used key', () => {
  const c = new LRU(2);
  c.set('a', 1);
  c.set('b', 2);
  assert.equal(c.get('a'), 1);
  c.set('c', 3);
  assert.equal(c.get('b'), undefined);
  assert.equal(c.get('a'), 1);
  assert.equal(c.get('c'), 3);
  c.set('a', 10);
  assert.equal(c.get('a'), 10);
  assert.equal(c.size, 2);
});
