import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConflictError, Db } from './db.js';

const put = (db, entries) => { const t = db.begin(); for (const [k, v] of Object.entries(entries)) t.set(k, v); t.commit(); };

test('a transaction sees the data as it was when it began', () => {
  const db = new Db();
  put(db, { a: 1 });
  const t = db.begin();
  put(db, { a: 2, b: 3 });
  assert.equal(t.get('a'), 1);
  assert.deepEqual(t.scan('a', 'z'), [['a', 1]]);
  t.commit();
  assert.equal(db.begin().get('a'), 2);
});

test('two transactions that read and change the same key cannot both commit', () => {
  const db = new Db();
  put(db, { n: 1 });
  const [x, y] = [db.begin(), db.begin()];
  x.set('n', x.get('n') + 1);
  y.set('n', y.get('n') + 1);
  x.commit();
  assert.throws(() => y.commit(), ConflictError);
  assert.equal(db.begin().get('n'), 2);
});
