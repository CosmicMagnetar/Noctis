#!/usr/bin/env node
// Codex's app-server with the network cut: accepts a turn, then only reports that it is reconnecting (recorded from Codex 0.169).
import { createInterface } from 'node:readline';
const send = (o) => console.log(JSON.stringify(o));
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  if (m.method === 'thread/start') send({ id: m.id, result: { thread: { id: 't' } } });
  if (m.method === 'turn/start') {
    send({ id: m.id, result: { turn: { id: 'u' } } });
    send({ method: 'turn/started', params: { threadId: 't' } });
    for (const message of ['Reconnecting... 5/5', 'Reconnecting... waiting for network', 'Reconnecting... waiting for network']) send({ method: 'error', params: { error: { message }, willRetry: true } });
  }
});
setInterval(() => {}, 1000);
