import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client, Server } from './doc.js';

/** Two people and a server; nothing travels until deliver() is called. */
function room(text) {
  const server = new Server(text);
  const up = [];
  const clients = ['a', 'b'].map((id) => new Client(id, text, (m) => up.push(JSON.stringify(m))));
  const deliver = () => { while (up.length) { const m = JSON.stringify(server.receive(JSON.parse(up.shift()))); for (const c of clients) c.receive(JSON.parse(m)); } };
  return { server, a: clients[0], b: clients[1], deliver };
}

test('two people type at the same time', () => {
  const { server, a, b, deliver } = room('one two');
  a.edit(0, 0, 'zero ');
  b.edit(7, 0, ' three');
  b.edit(4, 3, '2');
  assert.equal(b.text, 'one 2 three');
  deliver();
  assert.deepEqual([server.text, a.text, b.text], Array(3).fill('zero one 2 three'));
});

test('undo takes back only your own edit', () => {
  const { server, a, b, deliver } = room('one two');
  a.edit(0, 3, 'ONE');
  b.edit(7, 0, '!');
  deliver();
  a.undo();
  deliver();
  assert.deepEqual([server.text, a.text, b.text], Array(3).fill('one two!'));
});
