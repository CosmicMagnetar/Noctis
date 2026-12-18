#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const rows = readFileSync(new URL('./codex-session.jsonl', import.meta.url), 'utf8').trim().split('\n').map(JSON.parse);
const sequences = new Map();
let sequence;
for (const { direction, message } of rows) {
  if (direction === 'client') {
    sequence = [];
    if (message.id !== undefined) sequences.set(message.id, sequence);
  } else {
    sequence.push(message);
  }
}
let resumed = false;
createInterface({ input: process.stdin }).on('line', (line) => {
  const call = JSON.parse(line);
  if (call.method === 'thread/resume') resumed = true;
  const id = ({
    initialize: 1,
    'thread/start': 2,
    'thread/resume': 5,
    'turn/start': resumed ? 6 : 3,
    'turn/steer': 7,
    'turn/interrupt': 8,
    'thread/compact/start': 9,
    'thread/fork': 10,
  })[call.method];
  for (const message of sequences.get(id) ?? []) {
    const response = message.id === undefined ? message : { ...message, id: call.id };
    process.stdout.write(JSON.stringify(response) + '\n');
  }
});
