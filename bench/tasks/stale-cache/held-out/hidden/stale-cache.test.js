import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Catalog } from '../catalog.js';
import { Store } from '../store.js';

const make = () => {
  const store = new Store();
  const c = new Catalog(store);
  c.save({ id: 1, name: 'Red mug', category: 'kitchen' });
  c.save({ id: 2, name: 'Blue lamp', category: 'light' });
  return { store, c };
};
const names = (list) => list.map((p) => p.name);

test('search follows renames, new products and deletions', () => {
  const { c } = make();
  assert.deepEqual(names(c.search('mug')), ['Red mug']);
  c.update(1, { name: 'Red cup' });
  assert.deepEqual(names(c.search('mug')), []);
  assert.deepEqual(names(c.search('CUP')), ['Red cup']);
  c.save({ id: 3, name: 'Tin cup', category: 'kitchen' });
  assert.deepEqual(names(c.search('CUP')), ['Red cup', 'Tin cup']);
  c.remove(1);
  assert.deepEqual(names(c.search('CUP')), ['Tin cup']);
});

test('count follows adding and deleting', () => {
  const { c } = make();
  assert.equal(c.count(), 2);
  c.save({ id: 3, name: 'Rug', category: 'floor' });
  assert.equal(c.count(), 3);
  c.remove(3);
  assert.equal(c.count(), 2);
});

test('replacing a product with save() clears its old category too', () => {
  const { c } = make();
  c.byCategory('kitchen');
  c.save({ id: 1, name: 'Red mug', category: 'gifts' });
  assert.deepEqual(names(c.byCategory('kitchen')), []);
});

test('an answer of zero is cached as well', () => {
  const store = new Store();
  const c = new Catalog(store);
  assert.equal(c.count(), 0);
  assert.equal(c.count(), 0);
  assert.equal(store.scans, 1);
});

test('other categories stay cached', () => {
  const { store, c } = make();
  c.byCategory('light');
  const before = store.scans;
  c.update(1, { name: 'Green mug' });
  c.save({ id: 4, name: 'Pan', category: 'kitchen' });
  c.remove(4);
  c.byCategory('light');
  assert.equal(store.scans, before);
});

test('editing an answer does not change the next one', () => {
  const { c } = make();
  const list = c.byCategory('light');
  list[0].name = 'Hacked';
  list.pop();
  assert.deepEqual(names(c.byCategory('light')), ['Blue lamp']);
  const found = c.search('mug');
  found[0].name = 'Hacked';
  assert.deepEqual(names(c.search('mug')), ['Red mug']);
});

test('a missing product changes nothing', () => {
  const { c } = make();
  assert.equal(c.update(9, { name: 'x' }), false);
  assert.equal(c.remove(9), false);
});
