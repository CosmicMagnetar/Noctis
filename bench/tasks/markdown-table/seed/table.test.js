import assert from 'node:assert/strict';
import { test } from 'node:test';
import { table } from './table.js';
test('renders', () => {
  const out = table([{ a: 'x', b: 10 }], [{ key: 'a', title: 'Name' }, { key: 'b', title: 'N', align: 'right' }]);
  assert.equal(out, '| Name |   N |\n| :--- | --: |\n| x    |  10 |');
});
