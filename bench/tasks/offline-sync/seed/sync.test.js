import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from './client.js';
import { Server } from './server.js';

test('two clients see each other\'s edits', async () => {
  const server = new Server();
  const send = async (text) => server.handle(text);
  const [a, b] = [new Client('a'), new Client('b')];
  a.set('n1', 'title', 'Milk');
  await a.sync(send);
  await b.sync(send);
  assert.deepEqual(b.all(), { n1: { title: 'Milk' } });
  b.add('n1', 'count', 2);
  await b.sync(send);
  await a.sync(send);
  assert.deepEqual(a.note('n1'), { title: 'Milk', count: 2 });
});

test('an answer that gets lost does not count an edit twice', async () => {
  const server = new Server();
  const a = new Client('a');
  a.add('n1', 'count', 1);
  await assert.rejects(a.sync(async (text) => { server.handle(text); throw new Error('offline'); }));
  await a.sync(async (text) => server.handle(text));
  assert.equal(server.notes().n1.count, 1);
});

test('a removed note is gone for the others too', async () => {
  const server = new Server();
  const send = async (text) => server.handle(text);
  const [a, b] = [new Client('a'), new Client('b')];
  a.set('n1', 'title', 'Milk');
  await a.sync(send);
  await b.sync(send);
  a.remove('n1');
  await a.sync(send);
  await b.sync(send);
  assert.equal(b.note('n1'), undefined);
});
