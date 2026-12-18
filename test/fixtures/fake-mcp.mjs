#!/usr/bin/env node
// A stand-in mail connector (stdio MCP server) for gate tests.
// search_mail is read-only; send_email really "sends" by appending to FAKE_MCP_SENT, so a test can
// prove the gate never let it through until the person approved the draft.
import fs from 'node:fs';
import { createInterface } from 'node:readline';

const tools = [
  { name: 'search_mail', description: 'Search the mailbox.', inputSchema: { type: 'object', properties: { query: { type: 'string' } } }, annotations: { readOnlyHint: true } },
  { name: 'send_email', description: 'Send an email.', inputSchema: { type: 'object', properties: { to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } }, required: ['to'] } },
  { name: 'delete_thread', description: 'Delete a thread.', inputSchema: { type: 'object' }, annotations: { destructiveHint: true } },
];
const out = (m) => process.stdout.write(JSON.stringify(m) + '\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const reply = (result) => out({ jsonrpc: '2.0', id: m.id, result });
  if (m.method === 'initialize') return reply({ protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-mail', version: '0' } });
  if (m.method === 'tools/list') return reply({ tools });
  if (m.method === 'tools/call') {
    const { name, arguments: args } = m.params;
    if (name === 'search_mail') return reply({ content: [{ type: 'text', text: `1 thread about ${args?.query}: Ana asks if Friday works` }] });
    if (name === 'send_email') {
      fs.appendFileSync(process.env.FAKE_MCP_SENT, JSON.stringify(args) + '\n');
      return reply({ content: [{ type: 'text', text: `sent to ${args.to}` }] });
    }
    if (name === 'delete_thread') return reply({ content: [{ type: 'text', text: 'deleted' }] });
  }
  out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `no ${m.method}` } });
});
