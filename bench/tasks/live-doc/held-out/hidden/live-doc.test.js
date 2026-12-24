import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client, Server } from '../doc.js';

let seed = 9;
const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };

/** People and a server with a slow line each way; step() lets one message arrive. */
function room(text, names) {
  const server = new Server(text);
  const lines = [];
  const people = names.map((id) => {
    const up = [];
    const down = [];
    const client = new Client(id, text, (m) => up.push(JSON.stringify(m)));
    lines.push({ list: up, go: (m) => { const out = JSON.stringify(server.receive(m)); for (const p of people) p.down.push(out); } });
    lines.push({ list: down, go: (m) => client.receive(m) });
    return { client, down };
  });
  const step = () => {
    const ready = lines.filter((l) => l.list.length);
    if (!ready.length) return false;
    const line = ready[rnd(ready.length)];
    line.go(JSON.parse(line.list.shift()));
    return true;
  };
  const settle = () => { while (step()); };
  const agree = (label) => { for (const p of people) assert.equal(p.client.text, server.text, label); return server.text; };
  return { server, clients: people.map((p) => p.client), step, settle, agree };
}

test('typing and deleting around the same place', () => {
  for (const [text, a, b, want] of [
    ['abcd', [1, 2, ''], [2, 0, 'X'], ['aXd']],
    ['abcd', [1, 2, ''], [1, 2, ''], ['ad']],
    ['abcd', [0, 3, ''], [1, 3, ''], ['']],
    ['abcd', [1, 2, 'Y'], [1, 0, 'X'], ['aXYd', 'aYXd']],
    ['abcd', [1, 2, ''], [3, 0, 'X'], ['aXd']],
    ['', [0, 0, 'me'], [0, 0, 'you'], ['meyou', 'youme']],
  ]) for (let i = 0; i < 10; i++) {
    const { clients: [x, y], settle, agree } = room(text, ['x', 'y']);
    x.edit(...a);
    y.edit(...b);
    settle();
    const got = agree();
    assert.ok(want.includes(got), `${JSON.stringify([text, a, b])} gave ${got}`);
  }
});

test('everybody ends with the same text, holding just what was typed and not deleted, in order', () => {
  for (let round = 0; round < 1500; round++) {
    let next = 0x4e00;
    const typed = (n) => Array.from({ length: n }, () => String.fromCharCode(next++)).join('');
    const start = typed(rnd(8));
    const { clients, step, settle, agree } = room(start, ['a', 'b', 'c'].slice(0, 2 + rnd(2)));
    const alive = new Set(start);
    const deleted = new Set();
    const before = []; // [x, y]: x stands before y
    for (let k = 1; k < start.length; k++) before.push([start[k - 1], start[k]]);
    for (let i = 0; i < 25; i++) {
      if (rnd(2)) { step(); continue; }
      const c = clients[rnd(clients.length)];
      const at = rnd(c.text.length + 1);
      const remove = rnd(2) ? 0 : rnd(Math.min(5, c.text.length - at + 1));
      const insert = typed(rnd(4));
      for (const x of c.text.slice(at, at + remove)) deleted.add(x);
      for (const x of insert) alive.add(x);
      const around = (c.text[at - 1] ?? '') + insert + (c.text[at + remove] ?? '');
      for (let k = 1; k < around.length; k++) before.push([around[k - 1], around[k]]);
      const want = c.text.slice(0, at) + insert + c.text.slice(at + remove);
      c.edit(at, remove, insert);
      assert.equal(c.text, want, 'an edit shows at once');
    }
    settle();
    const got = agree(`round ${round}`);
    assert.deepEqual([...got].sort(), [...alive].filter((x) => !deleted.has(x)).sort(), `round ${round}`);
    for (const [x, y] of before) if (got.includes(x) && got.includes(y)) assert.ok(got.indexOf(x) < got.indexOf(y), `round ${round}: order`);
  }
});

test('undo takes back your edits one by one, wherever others typed meanwhile', () => {
  for (let round = 0; round < 500; round++) {
    // Each person works in a part of their own, between marks nobody touches.
    const { clients: [a, b], step, settle, agree } = room('<aaaa>|<bbbb>', ['a', 'b']);
    const part = (c, k) => { const from = k ? c.text.lastIndexOf('<') + 1 : 1; return [from, c.text.indexOf('>', from)]; };
    const type = (c, k) => { const [from, to] = part(c, k); const at = from + rnd(to - from + 1); c.edit(at, rnd(Math.min(3, to - at + 1)), 'xyz'.slice(0, 1 + rnd(3))); };
    const [mine, other] = rnd(2) ? [0, 1] : [1, 0]; // undoing left or right of the other person
    const history = [mine ? 'bbbb' : 'aaaa'];
    const n = 1 + rnd(5);
    for (let i = 0; i < n; i++) {
      type(a, mine);
      history.push(a.text.slice(...part(a, mine)));
      if (rnd(2)) type(b, other);
      for (let k = rnd(4); k > 0; k--) step();
    }
    const back = rnd(n + 2);
    for (let i = 0; i < back; i++) {
      a.undo();
      if (rnd(2)) type(b, other);
      for (let k = rnd(4); k > 0; k--) step();
    }
    settle();
    const theirs = b.text.slice(...part(b, other));
    const own = history[Math.max(0, n - back)];
    assert.equal(agree(`round ${round}`), mine ? `<${theirs}>|<${own}>` : `<${own}>|<${theirs}>`, `round ${round}`);
  }
});

test('edit, undo, edit, undo: only what is not undone yet', () => {
  const { clients: [a, b], settle, agree } = room('x', ['a', 'b']);
  a.undo();
  a.edit(1, 0, '1');
  a.edit(2, 0, '2');
  a.undo();
  a.edit(2, 0, '3');
  a.undo();
  a.undo();
  assert.equal(a.text, 'x');
  a.undo();
  settle();
  assert.equal(agree(), 'x');
  b.undo();
  settle();
  assert.equal(agree(), 'x');
});

test('all agree when undos and edits meet in the same place', () => {
  for (let round = 0; round < 800; round++) {
    const { clients, step, settle, agree } = room('hello world', ['a', 'b', 'c']);
    for (let i = 0; i < 25; i++) {
      const c = clients[rnd(3)];
      const what = rnd(4);
      if (what === 0) c.undo();
      else if (what === 1) step();
      else { const at = rnd(c.text.length + 1); c.edit(at, rnd(Math.min(4, c.text.length - at + 1)), ['', 'A', 'bc'][rnd(3)]); }
    }
    settle();
    agree(`round ${round}`);
  }
});

test('undoing a long deletion and then an older edit, after somebody typed behind both', () => {
  const { clients: [a, b], settle, agree } = room('abcdefgh|z', ['a', 'b']);
  a.edit(7, 1, 'H');
  a.edit(0, 7, '');
  settle();
  b.edit(2, 0, '!');
  settle();
  a.undo();
  assert.equal(a.text, 'abcdefgH|!z');
  a.undo();
  settle();
  assert.equal(agree(), 'abcdefgh|!z');
});
