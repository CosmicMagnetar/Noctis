import assert from 'node:assert/strict';
import { test } from 'node:test';
import { topoSort } from '../topo.js';
test('ties, implicit nodes, cycles', () => {
  assert.deepEqual(topoSort({ c: [], b: [], a: [] }), ['a', 'b', 'c']);
  assert.deepEqual(topoSort({ web: ['ui', 'api'], api: ['db'] }), ['db', 'ui', 'api', 'web']);
  assert.throws(() => topoSort({ a: ['b'], b: ['a'], c: [] }), (e) => /cycle/.test(e.message) && /a/.test(e.message) && /b/.test(e.message));
  assert.throws(() => topoSort({ x: ['x'] }), /cycle/);
  assert.deepEqual(topoSort({}), []);
});
