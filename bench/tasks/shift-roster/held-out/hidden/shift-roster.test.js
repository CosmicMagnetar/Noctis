import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeRoster } from '../roster.js';

let seed = 3;
const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };

/** Checks the rules and gives [places filled, shortfall, cost]. */
function score(people, shifts, roster) {
  assert.deepEqual(Object.keys(roster).sort(), shifts.map((s) => s.id).sort());
  const worked = new Map(people.map((p) => [p.name, []]));
  let filled = 0;
  let cost = 0;
  for (const s of shifts) {
    const names = roster[s.id];
    assert.deepEqual(names, [...new Set(names)].sort(), 'sorted, nobody twice');
    assert.ok(names.length <= s.need, 'not more than needed');
    for (const name of names) {
      const p = people.find((x) => x.name === name);
      assert.ok(Object.hasOwn(p.cost, s.id), `${name} can work ${s.id}`);
      assert.ok(!worked.get(name).includes(s.day), 'one shift a day');
      worked.get(name).push(s.day);
      filled++;
      cost += p.cost[s.id];
    }
  }
  let short = 0;
  for (const p of people) {
    assert.ok(worked.get(p.name).length <= p.max, 'not above max');
    short += Math.max(0, p.min - worked.get(p.name).length);
  }
  return [filled, short, cost];
}
const better = (a, b) => a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2];

/** The best score, by trying everything: one person after the other, remembering what is left to fill. */
function best(people, shifts) {
  const known = new Map();
  const days = [...new Set(shifts.map((s) => s.day))];
  function from(i, left) {
    if (i === people.length) return [0, 0, 0];
    const key = `${i}|${left}`;
    if (known.has(key)) return known.get(key);
    const p = people[i];
    let top;
    const choose = (d, n, cost, now) => {
      if (d === days.length) {
        const rest = from(i + 1, now);
        const total = [rest[0] + n, rest[1] + Math.max(0, p.min - n), rest[2] + cost];
        if (!top || better(total, top)) top = total;
        return;
      }
      choose(d + 1, n, cost, now);
      if (n < p.max) shifts.forEach((s, k) => {
        if (s.day === days[d] && now[k] > 0 && Object.hasOwn(p.cost, s.id)) choose(d + 1, n + 1, cost + p.cost[s.id], now.with(k, now[k] - 1));
      });
    };
    choose(0, 0, 0, left);
    known.set(key, top);
    return top;
  }
  return from(0, shifts.map((s) => s.need));
}

test('as good as trying everything, on 400 small rosters', () => {
  for (let round = 0; round < 400; round++) {
    const shifts = Array.from({ length: 2 + rnd(4) }, (_, i) => ({ id: `s${i}`, day: rnd(3), need: 1 + rnd(2) }));
    const people = Array.from({ length: 2 + rnd(3) }, (_, i) => {
      const min = rnd(3);
      return { name: `p${i}`, min, max: min + rnd(2), cost: Object.fromEntries(shifts.filter(() => rnd(3)).map((s) => [s.id, rnd(12) - 3])) };
    });
    assert.deepEqual(score(people, shifts, makeRoster(people, shifts)), best(people, shifts), JSON.stringify({ people, shifts }));
  }
});

test('promises come before cost, however large the costs are', () => {
  const shifts = [{ id: 'a', day: 1, need: 1 }, { id: 'b', day: 2, need: 1 }];
  const people = [{ name: 'Ana', min: 0, max: 2, cost: { a: 0, b: 0 } }, { name: 'Bo', min: 1, max: 2, cost: { a: 1_000_000, b: 2_000_000 } }];
  assert.deepEqual(makeRoster(people, shifts), { a: ['Bo'], b: ['Ana'] });
});

test('nobody to ask gives empty shifts', () => {
  assert.deepEqual(makeRoster([], [{ id: 'a', day: 1, need: 2 }]), { a: [] });
});

test('a month for 60 people is solved exactly and in time', () => {
  const shifts = Array.from({ length: 90 }, (_, i) => ({ id: `s${i}`, day: Math.floor(i / 3), need: 5 }));
  const people = Array.from({ length: 60 }, (_, i) => ({ name: `p${String(i).padStart(2, '0')}`, min: 0, max: 0, cost: {} }));
  // A hidden roster that fills every place at cost 0; everything else costs something.
  for (const s of shifts) for (let k = 0; k < 5; k++) { const p = people[(s.day * 7 + Number(s.id.slice(1)) % 3 * 5 + k) % 60]; p.cost[s.id] = 0; p.max++; }
  for (const p of people) { p.min = p.max; for (const s of shifts) if (!(s.id in p.cost) && rnd(3)) p.cost[s.id] = 1 + rnd(9); }
  const t = Date.now();
  const roster = makeRoster(people, shifts);
  const ms = Date.now() - t;
  assert.deepEqual(score(people, shifts, roster), [450, 0, 0]);
  assert.ok(ms < 10_000, `took ${ms} ms`);
});
