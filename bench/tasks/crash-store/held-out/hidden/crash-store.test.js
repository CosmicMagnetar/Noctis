import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Disk } from '../disk.js';
import { Store } from '../store.js';

const randomFrom = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
class PowerCut extends Error {}
/** The same disk, on which the power goes out at the n-th operation, just before or just after it. */
function failing(disk, n, after) {
  let count = 0;
  return new Proxy(disk, {
    get(target, name) {
      const f = target[name];
      if (typeof f !== 'function') return f;
      return (...args) => {
        count++;
        if (count > n || (count === n && !after)) throw new PowerCut();
        const out = f.apply(target, args);
        if (count === n) throw new PowerCut();
        return out;
      };
    },
  });
}
const contents = (store) => JSON.stringify(store.keys().sort().map((k) => [k, store.get(k)]));
const model = (map) => JSON.stringify([...map.keys()].sort().map((k) => [k, map.get(k)]));
const KEYS = ['a', 'b', 'line\nbreak', '__proto__', 'constructor', ''];

function change(random) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const value = () => pick([1, null, 'x\ny', { deep: [1, { a: 'é' }] }, 'long '.repeat(20), false]);
  const one = () => (random() < 0.7 ? ['set', pick(KEYS), value()] : ['delete', pick(KEYS)]);
  const kind = random();
  if (kind < 0.2) return { run: (s) => s.compact(), changes: [] };
  if (kind < 0.5) {
    const changes = Array.from({ length: 1 + Math.floor(random() * 4) }, one);
    return { run: (s) => s.batch(changes), changes };
  }
  const [op, key, v] = one();
  return { run: (s) => (op === 'set' ? s.set(key, v) : s.delete(key)), changes: [[op, key, v]] };
}
const applied = (map, changes) => {
  const next = new Map(map);
  for (const [op, key, value] of changes) op === 'set' ? next.set(key, value) : next.delete(key);
  return next;
};

test('any chain of power cuts leaves each change done or not done, and keeps every finished one', () => {
  for (let seed = 1; seed <= 3000; seed++) {
    const random = randomFrom(seed);
    let disk = new Disk();
    let now = new Map();
    for (let round = 0; round < 6; round++) {
      const live = failing(disk, 1 + Math.floor(random() * 25), random() < 0.5);
      let after = now;
      try {
        const store = Store.open(live);
        for (let i = 0; i < 12; i++) {
          const c = change(random);
          after = applied(now, c.changes);
          c.run(store);
          now = after;
        }
      } catch (err) {
        if (!(err instanceof PowerCut)) throw err;
      }
      disk = disk.afterPowerCut(random);
      // Read from a copy, so that opening here does not repair the disk for the next round.
      const found = contents(Store.open(disk.afterPowerCut(random)));
      assert.ok([model(now), model(after)].includes(found), `seed ${seed}, round ${round}: found ${found}, expected ${model(now)} or ${model(after)}`);
      if (found !== model(now)) now = after;
    }
  }
});

test('compacting shrinks the files and leaves nothing extra behind', () => {
  const size = (disk) => disk.list().reduce((n, name) => n + disk.read(name).length, 0);
  const disk = new Disk();
  const s = Store.open(disk);
  for (let i = 0; i < 500; i++) s.set(`k${i % 10}`, `value ${i}`);
  s.set('gone', 'x'.repeat(5000));
  s.delete('gone');
  s.compact();
  const fresh = new Disk();
  const f = Store.open(fresh);
  for (const k of s.keys()) f.set(k, s.get(k));
  assert.ok(size(disk) <= 2 * size(fresh), `${size(disk)} against ${size(fresh)}`);
  assert.equal(contents(Store.open(disk)), contents(s));
});

test('half-written files from a power cut are cleaned up', () => {
  for (let seed = 1; seed <= 400; seed++) {
    const random = randomFrom(seed);
    const disk = new Disk();
    const s = Store.open(disk);
    s.set('a', 1);
    s.compact();
    const usual = disk.list().length;
    try {
      const again = Store.open(failing(disk, 1 + Math.floor(random() * 15), random() < 0.5));
      again.set('b', 2);
      again.compact();
    } catch (err) {
      if (!(err instanceof PowerCut)) throw err;
    }
    const found = disk.afterPowerCut(random);
    Store.open(found);
    assert.ok(found.list().length <= usual, `seed ${seed}: ${found.list()}`);
  }
});
