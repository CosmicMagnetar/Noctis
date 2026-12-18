import assert from 'node:assert/strict';
import { test } from 'node:test';
import { table } from '../table.js';
test('center, escaping, empties', () => {
  const out = table([{ k: 'a|b', v: null }, { k: 'long value', v: 1 }], [{ key: 'k', title: 'K', align: 'center' }, { key: 'v', title: 'V' }]);
  assert.equal(out, [
    '|     K      | V   |',
    '| :--------: | :-- |',
    '|    a\\|b    |     |',
    '| long value | 1   |',
  ].join('\n'));
  assert.equal(table([], [{ key: 'a', title: 'A' }]), '| A   |\n| :-- |');
  for (const l of out.split('\n')) assert.ok(l.endsWith('|'));
});
