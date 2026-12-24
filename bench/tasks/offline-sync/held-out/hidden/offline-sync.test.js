import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '../client.js';
import { Server } from '../server.js';

const setup = (...names) => {
  const server = new Server();
  return { server, send: async (text) => server.handle(text), clients: names.map((n) => new Client(n)) };
};
const gate = () => { let open; const wait = new Promise((r) => { open = r; }); return { wait, open }; };

test('edits made while a sync runs are kept, shown and sent next time', async () => {
  const { server, send, clients: [a, b] } = setup('a', 'b');
  b.set('n', 'title', 'theirs');
  await b.sync(send);
  const g = gate();
  a.add('n', 'count', 1);
  const running = a.sync(async (text) => { const answer = server.handle(text); await g.wait; return answer; });
  await new Promise((r) => setTimeout(r, 5));
  a.add('n', 'count', 10);
  a.set('n', 'title', 'mine');
  g.open();
  await running;
  assert.deepEqual(a.note('n'), { title: 'mine', count: 11 });
  assert.deepEqual(server.notes().n, { title: 'theirs', count: 1 });
  await a.sync(send);
  assert.deepEqual(server.notes().n, { title: 'mine', count: 11 });
  assert.deepEqual(a.all(), server.notes());
});

test('syncs that overlap', async () => {
  const { server, send, clients: [a] } = setup('a');
  const slow = async (text) => { await new Promise((r) => setTimeout(r, 5)); const answer = await send(text); await new Promise((r) => setTimeout(r, 5)); return answer; };
  a.add('n', 'count', 1);
  const one = a.sync(slow);
  a.add('n', 'count', 1);
  const two = a.sync(slow);
  const three = a.sync(slow);
  await two;
  assert.equal(server.notes().n.count, 2, 'an edit made before sync() is there once it resolves');
  await Promise.all([one, three]);
  assert.equal(server.notes().n.count, 2);
  assert.equal(a.note('n').count, 2);
  const failing = a.sync(async () => { throw new Error('offline'); });
  a.add('n', 'count', 1);
  const after = a.sync(send);
  await assert.rejects(failing, /offline/);
  await after;
  assert.equal(server.notes().n.count, 3, 'a failed sync does not block the next');
});

test('an answer that arrives late does not take back what is newer', async () => {
  const { server, send, clients: [a, b] } = setup('a', 'b');
  a.add('n', 'count', 1);
  const g = gate();
  const one = a.sync(async (text) => { const answer = await send(text); await Promise.race([g.wait, new Promise((r) => setTimeout(r, 30))]); return answer; });
  await new Promise((r) => setTimeout(r, 5));
  b.set('m', 'title', 'theirs');
  await b.sync(send);
  a.add('n', 'count', 1);
  const two = a.sync(send).then(() => g.open());
  await Promise.all([one, two]);
  assert.deepEqual(a.all(), { n: { count: 2 }, m: { title: 'theirs' } });
  assert.deepEqual(a.all(), server.notes());
});

test('a removed note never comes back, for anyone', async () => {
  const { server, send, clients: [a, b, c] } = setup('a', 'b', 'c');
  a.set('n', 'title', 'x');
  await a.sync(send);
  await b.sync(send);
  a.remove('n');
  b.set('n', 'title', 'late');
  assert.deepEqual(b.note('n'), { title: 'late' });
  await a.sync(send);
  await b.sync(send);
  await c.sync(send);
  a.set('n', 'title', 'again');
  assert.equal(a.note('n'), undefined);
  await a.sync(send);
  await b.sync(send);
  for (const x of [a, b, c]) assert.deepEqual(x.all(), {});
  assert.deepEqual(server.notes(), {});
});

test('a restart loses nothing and repeats nothing', async () => {
  const { server, send, clients: [a] } = setup('a');
  a.add('n', 'count', 1);
  await a.sync(send);
  a.add('n', 'count', 1);
  await assert.rejects(a.sync(async (text) => { server.handle(text); throw new Error('offline'); }));
  const again = Client.load(a.save());
  assert.equal(again.note('n').count, 2);
  again.add('n', 'count', 1);
  await again.sync(send);
  assert.equal(server.notes().n.count, 3);
  assert.deepEqual(again.all(), server.notes());
  const once = Client.load(Client.load(again.save()).save());
  once.add('n', 'count', 1);
  await once.sync(send);
  assert.equal(server.notes().n.count, 4);
});

test('what a client shows cannot be used to change it, and odd fields work', async () => {
  const { server, send, clients: [a] } = setup('a');
  const tags = ['x'];
  a.set('n', 'tags', tags);
  tags.push('y');
  a.note('n').tags.push('z');
  a.all().n.tags.push('z');
  a.set('n', 'count', 'many');
  a.add('n', 'count', 2);
  await a.sync(send);
  server.notes().n.tags.push('z');
  assert.deepEqual(server.notes(), { n: { tags: ['x'], count: 2 } });
  assert.deepEqual(a.all(), server.notes());
});

test('a sync with nothing new is small', async () => {
  const { send, clients: [a, b] } = setup('a', 'b');
  for (let i = 0; i < 300; i++) a.set(`note ${i}`, 'text', 'some words');
  await a.sync(send);
  await b.sync(send);
  await a.sync(send);
  let most = 0;
  const measured = async (text) => { const answer = await send(text); most = Math.max(most, text.length, answer.length); return answer; };
  await a.sync(measured);
  await b.sync(measured);
  a.set('note 1', 'text', 'new');
  await a.sync(measured);
  await b.sync(measured);
  assert.ok(most < 1000, `${most} characters`);
});

test('bad connections: everything counts once and all agree in the end', async () => {
  let seed = 5;
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  for (let round = 0; round < 150; round++) {
    const server = new Server();
    const clients = ['a', 'b', 'c'].map((n) => new Client(n));
    const total = {};
    const own = {}; // fields that only one client sets: its last value must win
    const removed = new Set();
    const old = [];
    let going = [];
    const send = async (text) => {
      for (let i = rnd(3); i > 0; i--) await null;
      if (rnd(4) === 0) { old.push(text); throw new Error('lost on the way'); }
      const answer = server.handle(text);
      if (rnd(3) === 0) old.push(text);
      for (let i = rnd(4); i > 0; i--) await null;
      if (rnd(4) === 0) throw new Error('answer lost');
      return answer;
    };
    for (let i = 0; i < 60; i++) {
      const at = rnd(3);
      const c = clients[at];
      const id = `n${rnd(3)}`;
      const what = rnd(12);
      if (what < 4) { const n = 1 + rnd(5); c.add(id, 'count', n); total[id] = (total[id] ?? 0) + n; }
      else if (what < 7) { c.set(id, `of ${c.name}`, i); (own[id] ??= {})[`of ${c.name}`] = i; if (!removed.has(id)) assert.equal(c.note(id)[`of ${c.name}`], i); }
      else if (what === 7) { c.set('gone', 'x', i); if (rnd(3) === 0) { c.remove('gone'); removed.add('gone'); assert.equal(c.note('gone'), undefined); } }
      else if (what < 10) going.push(c.sync(send).catch(() => undefined));
      else if (what === 10 && old.length) server.handle(old[rnd(old.length)]);
      else if (what === 11) { await Promise.all(going); going = []; clients[at] = Client.load(c.save()); }
      if (rnd(2)) await null;
    }
    await Promise.all(going);
    for (let twice = 0; twice < 2; twice++) for (const c of clients) await c.sync(async (text) => server.handle(text));
    for (const text of old) server.handle(text);
    const notes = server.notes();
    for (const c of clients) assert.deepEqual(c.all(), notes, `round ${round}`);
    for (const [id, n] of Object.entries(total)) assert.equal(notes[id].count, n, `round ${round}`);
    for (const [id, fields] of Object.entries(own)) for (const [f, v] of Object.entries(fields)) assert.equal(notes[id][f], v, `round ${round}`);
    if (removed.size) assert.equal(notes.gone, undefined);
  }
});
