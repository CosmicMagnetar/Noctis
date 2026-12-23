import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Catalog } from './catalog.js';
import { Store } from './store.js';

const make = () => {
  const store = new Store();
  const c = new Catalog(store);
  c.save({ id: 1, name: 'Red mug', category: 'kitchen' });
  c.save({ id: 2, name: 'Blue lamp', category: 'light' });
  return { store, c };
};
const names = (list) => list.map((p) => p.name);

test('a product that moves leaves its old category', () => {
  const { c } = make();
  assert.deepEqual(names(c.byCategory('kitchen')), ['Red mug']);
  c.update(1, { category: 'gifts' });
  assert.deepEqual(names(c.byCategory('kitchen')), []);
  assert.deepEqual(names(c.byCategory('gifts')), ['Red mug']);
});

test('a deleted product is gone from its category', () => {
  const { c } = make();
  c.byCategory('light');
  assert.equal(c.remove(2), true);
  assert.deepEqual(names(c.byCategory('light')), []);
});

test('the same question is read once', () => {
  const { store, c } = make();
  c.byCategory('light');
  c.byCategory('light');
  assert.equal(store.scans, 1);
});
