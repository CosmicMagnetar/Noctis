import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeAdapter } from '../src/adapters/claude.js';
import type { RunOptions } from '../src/adapters/types.js';
import { reviewCode } from '../src/core/check.js';
import { claudeBackend, codexBackend, signsInHere, inFolder, metered, ollamaBackend, opencodeBackend, type Backend } from '../src/core/chat.js';
import { cleanArgs } from '../src/core/claude-login.js';
import { openAiBackend } from '../src/core/manager.js';
import { planReport, type PlanRecord } from '../src/core/orchestrate.js';
import type { Usage } from '../src/core/types.js';

/** Every model Kai can think with says what the call used, so a plan's total can include it. */
function cli(...lines: object[]): string {
  const bin = join(mkdtempSync(join(tmpdir(), 'noctis-cost-')), 'agent');
  writeFileSync(bin, `#!/usr/bin/env node\n${lines.map((l) => `console.log(${JSON.stringify(JSON.stringify(l))});`).join('\n')}\n`);
  chmodSync(bin, 0o755);
  return bin;
}

async function used(b: Backend, stream = false): Promise<Usage[]> {
  const seen: Usage[] = [];
  await b.ask('hi', { system: 's', tier: 'top', onUsage: (u) => seen.push(u), ...(stream ? { onDelta: () => undefined } : {}) });
  return seen;
}

test('Claude, Codex and OpenCode as Kai report what a call used', async () => {
  const claude = cli({ type: 'result', result: 'ok', total_cost_usd: 0.2, usage: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 900, output_tokens: 4 } });
  assert.deepEqual(await used(claudeBackend(claude, new Set(), 'top')), [{ inputTokens: 15, cachedTokens: 900, outputTokens: 4, costUsd: 0.2 }]);
  const codex = cli({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }, { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 7 } });
  assert.deepEqual(await used(codexBackend(codex)), [{ inputTokens: 100, cachedTokens: 80, outputTokens: 7 }]);
  const step = { type: 'step_finish', part: { type: 'step-finish', cost: 0.01, tokens: { input: 20, output: 3, reasoning: 2, cache: { read: 6 } } } };
  const opencode = await used(opencodeBackend(cli(step, { type: 'text', part: { text: 'ok' } }, step), 'x/y'));
  assert.equal(opencode.reduce((n, u) => n + (u.inputTokens ?? 0) + (u.outputTokens ?? 0), 0), 50, 'both steps');
  assert.equal(opencode.reduce((n, u) => n + (u.costUsd ?? 0), 0), 0.02);
});

test('API and local models as Kai report usage, streamed or not', async (t) => {
  const usage = { prompt_tokens: 12, completion_tokens: 3, cost: 0.004 };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      if (req.url === '/api/chat') return void res.end(`${JSON.stringify({ message: { content: 'ok' } })}\n${JSON.stringify({ done: true, prompt_eval_count: 9, eval_count: 2 })}\n`);
      if (!JSON.parse(body).stream) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage }));
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const stream of [false, true]) {
    const [u] = await used(openAiBackend(`${at}/v1`, 'm'), stream);
    assert.deepEqual([u?.inputTokens, u?.outputTokens, u?.costUsd], [12, 3, 0.004]);
  }
  assert.deepEqual(await used(ollamaBackend('m', undefined, at)), [{ inputTokens: 9, outputTokens: 2, costUsd: 0 }]);
});

test('metered: charges every call, and still tells the caller', async () => {
  const inner: Backend = { id: 'x', label: 'X', ask: async (_p, o) => { o.onUsage?.({ inputTokens: 1 }); return 'ok'; } };
  const total: Usage[] = [];
  const b = metered(inFolder(inner, '/tmp'), (u) => total.push(u));
  assert.equal(b.label, 'X');
  assert.equal((await used(b)).length, 1);
  assert.equal(total.length, 1);
});

test('report: says when part of the work had no price, instead of showing it as free', () => {
  const plan = { id: 'p', request: '', text: '', startedAt: '', status: 'done', subtasks: [], usage: { costUsd: 0.5, inputTokens: 100, outputTokens: 0 }, unpriced: true } as PlanRecord;
  assert.match(planReport(plan), /Spent \$0\.50 · 100 tokens\. Some of this work reported no price, so the dollar total leaves it out\./);
  assert.match(planReport({ ...plan, usage: { costUsd: 0, inputTokens: 100 } }), /Spent 100 tokens\. No price was reported\./);
});

test('during a benchmark, a Claude run and Kai\'s own calls leave the person\'s setup out', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'kz-clean-'));
  const bin = join(dir, 'claude');
  writeFileSync(bin, `#!/usr/bin/env node
if (process.argv[2] === '--help') console.log('--setting-sources --strict-mcp-config');
else {
  require('node:fs').writeFileSync(${JSON.stringify(join(dir, 'seen'))}, JSON.stringify(process.argv.slice(2)));
  console.log(JSON.stringify({ type: 'result', result: 'ok' }));
}
`);
  chmodSync(bin, 0o755);
  const flags = new Set(['--setting-sources', '--strict-mcp-config']);
  const setup = (args: string[]) => args.filter((a) => a === '--setting-sources' || a === 'project,local' || a === '--strict-mcp-config');
  const seen = () => setup(JSON.parse(readFileSync(join(dir, 'seen'), 'utf8')) as string[]);
  const kai = () => claudeBackend(bin, flags, 'top').ask('hi', { system: 's', tier: 'top' });
  const worker = () => claudeAdapter.run!.call({ ...claudeAdapter, bin }, { prompt: 'hi', cwd: dir, profile: { harness: 'claude' }, onEvent: () => undefined } as unknown as RunOptions);
  const before = process.env.KAIZEN_BENCH_CLEAN;
  t.after(() => { if (before === undefined) delete process.env.KAIZEN_BENCH_CLEAN; else process.env.KAIZEN_BENCH_CLEAN = before; });
  delete process.env.KAIZEN_BENCH_CLEAN;
  await worker();
  assert.deepEqual(seen(), [], 'normal work keeps the person\'s setup');
  process.env.KAIZEN_BENCH_CLEAN = '1';
  for (const call of [kai, worker]) {
    await call();
    assert.deepEqual(seen(), ['--setting-sources', 'project,local', '--strict-mcp-config']);
  }
  assert.throws(() => cleanArgs(new Set()), /Update it/, 'an old Claude Code must not run a benchmark with the setup on');
});

test('a review after passing tests thinks less and carries none of the person\'s hooks or project notes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kz-review-'));
  const bin = join(dir, 'claude');
  writeFileSync(bin, `#!/usr/bin/env node
require('node:fs').writeFileSync(${JSON.stringify(join(dir, 'seen'))}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
console.log(JSON.stringify({ type: 'result', result: '{"checks":[{"check":"c","met":true}],"passed":true,"reason":"ok"}' }));
`);
  chmodSync(bin, 0o755);
  const judge = inFolder(claudeBackend(bin, new Set(['--effort', '--settings']), 'top'), dir);
  const seen = async (tested: boolean) => {
    assert.equal((await reviewCode(judge, { task: 't', done: ['c'], diff: '+x', tested })).passed, true);
    const { args, cwd } = JSON.parse(readFileSync(join(dir, 'seen'), 'utf8')) as { args: string[]; cwd: string };
    return { model: args[args.indexOf('--model') + 1], effort: args[args.indexOf('--effort') + 1], hooks: !args.includes('{"disableAllHooks":true}'), inRepo: cwd === realpathSync(dir) };
  };
  assert.deepEqual(await seen(true), { model: 'opus', effort: 'low', hooks: false, inRepo: false });
  mkdirSync(join(dir, '.claude'));
  writeFileSync(join(dir, '.claude', 'settings.json'), '{"permissions":{}}');
  assert.equal(signsInHere(dir), false);
  writeFileSync(join(dir, '.claude', 'settings.json'), '{"env":{"CLAUDE_CODE_USE_BEDROCK":"1"}}');
  assert.equal((await seen(true)).inRepo, true, 'the sign-in is in the project, so the review must start there');
  assert.deepEqual(await seen(false), { model: 'opus', effort: 'high', hooks: true, inRepo: true }, 'the only check there is keeps its full care');
});
