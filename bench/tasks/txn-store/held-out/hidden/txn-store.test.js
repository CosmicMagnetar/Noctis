import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConflictError, Db } from '../db.js';

const put = (db, entries) => { const t = db.begin(); for (const [k, v] of Object.entries(entries)) t.set(k, v); t.commit(); };
const conflict = (t) => assert.throws(() => t.commit(), ConflictError);

test('missing keys and empty parts of a range count as read', () => {
  const db = new Db();
  put(db, { a: 1 });
  const x = db.begin();
  assert.equal(x.get('nope'), undefined);
  x.set('out', 1);
  const y = db.begin();
  assert.deepEqual(y.scan('m', 'p'), []);
  y.set('out', 2);
  put(db, { nope: 1 });
  conflict(x);
  conflict(y);
  assert.equal(db.begin().get('out'), undefined);
});

test('a key that came and went while the transaction ran is still a change', () => {
  const db = new Db();
  const x = db.begin();
  x.get('k');
  x.scan('p', 'q');
  x.set('out', 1);
  const y = db.begin();
  y.scan('k', 'l');
  y.set('out', 2);
  put(db, { k: 1 });
  const d = db.begin();
  d.delete('k');
  d.commit();
  conflict(x);
  conflict(y);
  assert.equal(db.versions, 0);
});

test('the same value again is a change; the end of a range is not in it', () => {
  const db = new Db();
  put(db, { a: 1, m: 1 });
  const x = db.begin();
  x.get('a');
  x.set('z', 1);
  const y = db.begin();
  y.scan('b', 'm');
  y.set('y', 1);
  put(db, { a: 1, m: 2 });
  conflict(x);
  y.commit();
  assert.equal(db.begin().get('y'), 1);
});

test('own changes are not reads, blind writes and read-only transactions always commit', () => {
  const db = new Db();
  put(db, { a: 1, b: 1 });
  const own = db.begin();
  own.set('a', 5);
  assert.equal(own.get('a'), 5);
  const reader = db.begin();
  reader.get('a');
  reader.scan('', '~');
  const undone = db.begin();
  const p = undone.savepoint();
  undone.get('b');
  undone.set('b', 9);
  undone.rollbackTo(p);
  const scanned = db.begin();
  scanned.set('b', 7);
  assert.deepEqual(scanned.scan('b', 'c'), [['b', 7]]);
  put(db, { a: 2, b: 2 });
  own.commit();
  reader.commit();
  undone.commit();
  conflict(scanned);
  assert.equal(db.begin().get('a'), 5);
  assert.equal(db.begin().get('b'), 2);
});

test('savepoints', () => {
  const db = new Db();
  put(db, { a: 1, b: 1 });
  const t = db.begin();
  t.set('a', 2);
  const one = t.savepoint();
  t.delete('b');
  const two = t.savepoint();
  t.set('c', 3);
  t.rollbackTo(two);
  assert.deepEqual(t.scan('', '~'), [['a', 2]]);
  t.rollbackTo(one);
  assert.deepEqual(t.scan('', '~'), [['a', 2], ['b', 1]]);
  assert.throws(() => t.rollbackTo(two));
  t.set('b', 8);
  t.rollbackTo(one);
  t.commit();
  assert.deepEqual(db.begin().scan('', '~'), [['a', 2], ['b', 1]]);
  const r = db.begin();
  const s = r.savepoint();
  r.get('a');
  r.rollbackTo(s);
  r.set('x', 1);
  put(db, { a: 3 });
  conflict(r);
});

test('an ended transaction refuses everything', () => {
  const db = new Db();
  const c = db.begin();
  c.commit();
  const a = db.begin();
  a.abort();
  put(db, { k: 0 });
  const f = db.begin();
  f.get('k');
  f.set('k', 1);
  put(db, { k: 2 });
  conflict(f);
  for (const t of [c, a, f]) for (const call of [() => t.get('k'), () => t.set('k', 1), () => t.delete('k'), () => t.scan('a', 'b'), () => t.savepoint(), () => t.commit(), () => t.abort()]) {
    assert.throws(call, (err) => !(err instanceof ConflictError));
  }
});

test('stored values cannot be changed from outside', () => {
  const db = new Db();
  const v = { list: [1] };
  const t = db.begin();
  t.set('v', v);
  v.list.push(2);
  t.get('v').list.push(3);
  t.commit();
  const u = db.begin();
  u.scan('a', 'z')[0][1].list.push(4);
  u.get('v').list.push(5);
  assert.deepEqual(db.begin().get('v'), { list: [1] });
});

test('old versions go as soon as nobody can see them', () => {
  const db = new Db();
  put(db, { a: 0, b: 0 });
  const early = db.begin();
  for (let i = 1; i <= 20; i++) put(db, { a: i });
  const late = db.begin();
  const late2 = db.begin();
  for (let i = 1; i <= 20; i++) put(db, { a: -i });
  assert.ok(db.versions <= 4, `${db.versions}`);
  assert.deepEqual([early.get('a'), late.get('a'), late2.get('a')], [0, 20, 20]);
  early.abort();
  assert.ok(db.versions <= 3);
  late.commit();
  assert.equal(late2.get('a'), 20);
  late2.commit();
  assert.equal(db.versions, 2);
  const d = db.begin();
  d.delete('a');
  d.delete('never');
  d.commit();
  assert.equal(db.versions, 1);
});

test('random histories: the committed ones give the same reads and data as running them one by one', () => {
  let seed = 11;
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  const KEYS = ['a', 'b', 'c', 'd', 'e'];
  let commits = 0;
  let refused = 0;
  for (let round = 0; round < 800; round++) {
    const db = new Db();
    const open = [];
    const done = [];
    const run = (t, steps) => steps.map(([op, x, y]) => (op === 'get' ? t.get(x) : op === 'scan' ? t.scan(x, y) : void (op === 'set' ? t.set(x, y) : t.delete(x))));
    for (let i = 0; i < 30; i++) {
      if (open.length < 3 && rnd(3) === 0) open.push({ t: db.begin(), steps: [], results: [] });
      if (!open.length) continue;
      const at = rnd(open.length);
      const o = open[at];
      if (rnd(5) === 0) {
        open.splice(at, 1);
        const writes = o.steps.some(([op]) => op === 'set' || op === 'delete');
        try { o.t.commit(); commits++; if (writes) done.push(o); } catch (err) { if (!(err instanceof ConflictError)) throw err; assert.ok(writes); refused++; }
        continue;
      }
      const k = KEYS[rnd(5)];
      const step = [['get', k], ['set', k, i], ['delete', k], ['scan', k, KEYS[rnd(5)]]][rnd(4)];
      o.steps.push(step);
      o.results.push(...run(o.t, [step]));
    }
    for (const o of open) o.t.abort();
    const serial = new Db();
    for (const o of done) {
      const t = serial.begin();
      assert.deepEqual(run(t, o.steps), o.results);
      t.commit();
    }
    const [x, y] = [db.begin().scan('', '~'), serial.begin().scan('', '~')];
    assert.deepEqual(x, y);
    assert.equal(db.versions, x.length);
  }
  assert.ok(commits > 500 && refused > 100, `${commits} ${refused}`);
});
