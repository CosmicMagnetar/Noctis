import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Sheet } from './sheet.js';

const sheet = (cells) => { const s = new Sheet(); for (const [c, t] of Object.entries(cells)) s.set(c, t); return s; };

test('formulas follow the cells they use', () => {
  const s = sheet({ A1: '2', A2: '3', B1: '=A1+A2*2', B2: '=SUM(A1:A2, 10)' });
  assert.deepEqual([s.get('B1'), s.get('B2')], [8, 15]);
  s.set('A2', '4');
  assert.deepEqual([s.get('B1'), s.get('B2')], [10, 16]);
});

test('a loop is an error', () => {
  const s = sheet({ A1: '=B1', B1: '=A1+1', C1: '=B1' });
  assert.deepEqual([s.get('A1'), s.get('B1'), s.get('C1')], ['#CYCLE!', '#CYCLE!', '#CYCLE!']);
});

test('formulas still point at the same content after a row is inserted', () => {
  const s = sheet({ A1: '1', A2: '2', B1: '=SUM(A1:A2)' });
  s.insertRow(2);
  assert.equal(s.text('B1'), '=SUM(A1:A3)');
  assert.equal(s.get('B1'), 3);
});
