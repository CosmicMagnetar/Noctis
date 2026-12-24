import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { addUsage, parseOpenCodeLine } from '../src/adapters/opencode.js';
import type { Usage } from '../src/core/types.js';

// A real `opencode run --format json` transcript (OpenCode 2.4, free model): write a file, run it, read it back.
const LINES = readFileSync(resolve(process.cwd(), 'test', 'fixtures', 'opencode', 'run-2.4.jsonl'), 'utf8').split('\n').filter(Boolean);

test('opencode: a real run maps to tool events with the file or command they touched', () => {
  const tools = LINES.flatMap((l) => parseOpenCodeLine(l).events).filter((e) => e.kind === 'tool').map((e) => e.text);
  assert.equal(tools[0], 'write add.js');
  assert.match(tools[1]!, /^shell node -e/);
  assert.equal(tools[2], 'read add.js');
});

test('opencode: usage adds up every step, not only the last one', () => {
  let usage: Usage | undefined;
  let summary: string | undefined;
  for (const l of LINES) {
    const p = parseOpenCodeLine(l);
    usage = addUsage(usage, p.usage);
    summary = p.summary ?? summary;
  }
  assert.equal(usage?.inputTokens, 9809 + 202 + 180 + 207);
  assert.equal(usage?.outputTokens, 104 + 93 + 81 + 25);
  assert.equal(usage?.cachedTokens, 2816 + 12544 + 12672 + 12800);
  assert.ok(summary && summary.length > 0);
});

test('opencode: an error line becomes an error event with the message', () => {
  const p = parseOpenCodeLine('{"type":"error","error":{"type":"provider.no-route","message":"Model unavailable: opencode/x"}}');
  assert.deepEqual(p.events.map((e) => [e.kind, e.text]), [['error', 'Model unavailable: opencode/x']]);
});

test('opencode: a failed tool call is marked and says why', () => {
  const p = parseOpenCodeLine(JSON.stringify({ type: 'tool_use', part: { tool: 'edit', state: { status: 'error', input: { filePath: '/w/a.ts' }, error: 'old text not found' } } }));
  assert.equal(p.events[0]!.state, 'sad');
  assert.equal(p.events[0]!.text, 'edit a.ts failed: old text not found');
});

test('opencode brain: answers with the last text, on the read-only plan agent', async () => {
  const { mkdtempSync, writeFileSync, chmodSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { opencodeBackend } = await import('../src/core/chat.js');
  const dir = mkdtempSync(join(tmpdir(), 'oc-fake-'));
  const bin = join(dir, 'opencode');
  // Echoes its arguments and folder back as the answer, after a first draft the brain must skip.
  writeFileSync(bin, `#!/bin/sh\necho '{"type":"text","part":{"text":"draft"}}'\nprintf '{"type":"text","part":{"text":"%s | %s"}}\\n' "$(pwd)" "$4 $5 $6"\n`);
  chmodSync(bin, 0o755);
  const answer = await opencodeBackend(bin, 'opencode/free-x').ask('plan it', { system: 'sys', tier: 'strong' });
  const [cwd, args] = answer.split(' | ');
  assert.equal(cwd, process.cwd());
  assert.equal(args, '--agent plan --archived');
});

test('opencode brain: an error line fails the call with its message', async () => {
  const { mkdtempSync, writeFileSync, chmodSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { opencodeBackend } = await import('../src/core/chat.js');
  const bin = join(mkdtempSync(join(tmpdir(), 'oc-fake-')), 'opencode');
  writeFileSync(bin, `#!/bin/sh\necho '{"type":"error","error":{"message":"Model unavailable: x"}}'\nexit 1\n`);
  chmodSync(bin, 0o755);
  await assert.rejects(opencodeBackend(bin, 'x/y').ask('hi', { system: 's', tier: 'fast' }), /Model unavailable: x/);
});

test('opencode: ELLERY_AGENTS limits the agents, and an unset model falls back to ELLERY_OPENCODE_MODEL', async () => {
  const { agentAllowList } = await import('../src/adapters/index.js');
  const { buildOpenCodeArgs } = await import('../src/adapters/opencode.js');
  assert.equal(agentAllowList({}), undefined);
  assert.deepEqual([...agentAllowList({ ELLERY_AGENTS: 'opencode, codex' })!], ['opencode', 'codex']);
  const before = process.env.ELLERY_OPENCODE_MODEL;
  process.env.ELLERY_OPENCODE_MODEL = 'opencode/free-x';
  try {
    const args = buildOpenCodeArgs({ prompt: 'p', profile: { harness: 'opencode' } } as any, '--format --archived');
    assert.deepEqual(args.slice(0, 5), ['run', '--model', 'opencode/free-x', '--format', 'json']);
    const chosen = buildOpenCodeArgs({ prompt: 'p', profile: { harness: 'opencode', model: 'openrouter/m' } } as any, '');
    assert.deepEqual(chosen.slice(0, 3), ['run', '--model', 'openrouter/m']);
  } finally {
    if (before === undefined) delete process.env.ELLERY_OPENCODE_MODEL;
    else process.env.ELLERY_OPENCODE_MODEL = before;
  }
});

test('opencode 2: a run gets its own server, or the shared one ignores its connectors and mods', async () => {
  const { buildOpenCodeArgs } = await import('../src/adapters/opencode.js');
  const args = (help: string) => buildOpenCodeArgs({ prompt: 'p', profile: { harness: 'opencode', model: 'm' } } as any, help);
  assert.ok(args('--format --standalone').includes('--standalone'));
  assert.ok(!args('--format').includes('--standalone'), 'OpenCode 1 has no such flag');
});

test("opencode: OpenRouter's daily free cap is a usage limit, so the part fails over without a retry", async () => {
  const { mkdtempSync, writeFileSync, chmodSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { opencodeAdapter } = await import('../src/adapters/opencode.js');
  const dir = mkdtempSync(join(tmpdir(), 'oc-fake-'));
  const bin = join(dir, 'opencode');
  // As OpenCode 2.x reports it on stdout when the provider answers 429.
  writeFileSync(bin, `#!/bin/sh\n[ "$2" = "--help" ] && exit 0\necho '{"type":"error","error":{"name":"APIError","data":{"message":"Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day"}}}'\nexit 1\n`);
  chmodSync(bin, 0o755);
  const r = await { ...opencodeAdapter, bin }.run!({ prompt: 'p', cwd: dir, profile: { harness: 'opencode', model: 'openrouter/x:free' }, onEvent: () => undefined } as never);
  assert.equal(r.exitCode, 1);
  assert.match(r.limitHit?.text ?? '', /free-models-per-day/);
  assert.ok(r.limitHit!.resetsAt! > Date.now());
});
