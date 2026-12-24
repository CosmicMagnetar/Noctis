import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeRoster } from './roster.js';

test('the cheaper person gets the shift', () => {
  const people = [{ name: 'Ana', min: 0, max: 5, cost: { mon: 3 } }, { name: 'Bo', min: 0, max: 5, cost: { mon: 1 } }];
  assert.deepEqual(makeRoster(people, [{ id: 'mon', day: 1, need: 1 }]), { mon: ['Bo'] });
});

test('filling every place comes before cost', () => {
  const people = [{ name: 'Ana', min: 0, max: 1, cost: { mon: 1, tue: 9 } }, { name: 'Bo', min: 0, max: 1, cost: { mon: 5 } }];
  assert.deepEqual(makeRoster(people, [{ id: 'mon', day: 1, need: 1 }, { id: 'tue', day: 2, need: 1 }]), { mon: ['Bo'], tue: ['Ana'] });
});
