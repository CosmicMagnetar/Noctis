import assert from 'node:assert/strict';
import { test } from 'node:test';
import { topoSort } from './topo.js';
test('orders dependencies first', () => {
  assert.deepEqual(topoSort({ app: ['lib'], lib: ['core'], core: [] }), ['core', 'lib', 'app']);
});
