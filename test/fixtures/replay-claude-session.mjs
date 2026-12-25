#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('--settings --replay-user-messages --include-partial-messages');
  process.exit(0);
}
const flags = ['-p', '--input-format', 'stream-json', '--output-format', '--permission-prompt-tool', 'stdio', '--replay-user-messages'];
if (flags.some(flag => !args.includes(flag))) process.exit(2);
const argument = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
const parent = argument('--resume');
const fresh = argument('--session-id');
const forked = args.includes('--fork-session');
const sessionId = fresh ?? parent;
if (!sessionId || (fresh && parent && !forked) || (forked && (!parent || !fresh || fresh === parent))) process.exit(2);

const captured = readFileSync(new URL('./claude-session.jsonl', import.meta.url), 'utf8').trim().split('\n')
  .map(JSON.parse).filter(row => row.direction === 'server').map(row => row.message);
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
// Not recorded: shows the test what reached Claude.
const reply = text => {
  send({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'text', text }] } });
  send({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId, result: text });
};
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.type === 'control_response') {
    reply(message.response.response.message);
  } else if (message.type === 'control_request') {
    send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: {} } });
  } else if (message.type === 'user') {
    if (message.session_id !== sessionId) process.exit(3);
    const [first] = message.message.content;
    if (first.type === 'image' || first.text === 'ask permission') send({ ...message, isReplay: true });
    if (first.type === 'image') return reply(`${first.source.type} ${first.source.media_type} ${first.source.data}`);
    if (first.text === 'ask permission') {
      send({ type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 't1' } });
      return;
    }
    if (first.text === 'ask network') {
      send({ ...message, isReplay: true });
      send({ type: 'control_request', request_id: 'p2', request: { subtype: 'can_use_tool', tool_name: 'SandboxNetworkAccess', input: { host: 'example.com' }, tool_use_id: 't2' } });
      return;
    }
    for (const recorded of captured) {
      const event = { ...recorded, session_id: sessionId };
      if (event.isReplay) event.uuid = message.uuid;
      send(event);
    }
  }
});
