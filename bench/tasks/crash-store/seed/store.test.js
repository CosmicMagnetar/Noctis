import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Disk } from './disk.js';
import { Store } from './store.js';

test('what was saved is there when opened again', () => {
  const disk = new Disk();
  const s = Store.open(disk);
  s.set('a', 1);
  s.batch([['set', 'b', { deep: [2] }], ['delete', 'a']]);
  s.compact();
  const again = Store.open(disk);
  assert.deepEqual(again.keys(), ['b']);
  assert.deepEqual(again.get('b'), { deep: [2] });
});

test('a finished change survives a power cut', () => {
  for (let i = 0; i < 50; i++) {
    const disk = new Disk();
    Store.open(disk).set('a', 1);
    assert.equal(Store.open(disk.afterPowerCut()).get('a'), 1);
  }
});
