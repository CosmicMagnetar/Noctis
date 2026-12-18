import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { exclusions, modelExcluded, saveExclusions, savedExclusions } from '../src/core/exclude.js';
import { backendFor, brainAndCritic, configuredProviders, resolveModel } from '../src/core/providers.js';

process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'ellery-ex-'));

test('exclude: the "closed" preset switches off Claude, Codex and their vendors, nothing else', () => {
  const ex = exclusions(undefined, { ELLERY_EXCLUDE: 'closed' });
  for (const x of ['claude', 'codex', 'anthropic', 'openai', 'gemini', 'google']) assert.ok(ex.has(x), x);
  assert.ok(!ex.has('opencode') && !ex.has('openrouter'));
});

test('exclude: a harness also stops its vendor, and "!name" turns it back on', async () => {
  await saveExclusions(['claude', 'codex']);
  assert.deepEqual(savedExclusions(), ['claude', 'codex']);
  const ex = exclusions(undefined, { ELLERY_EXCLUDE: '!codex' });
  assert.ok(ex.has('claude') && ex.has('anthropic'));
  assert.ok(!ex.has('codex') && !ex.has('openai'));
  await saveExclusions([]);
});

test('exclude: the repo config adds to the personal list', () => {
  const repo = mkdtempSync(join(tmpdir(), 'ellery-repo-'));
  mkdirSync(join(repo, '.kaizen'));
  writeFileSync(join(repo, '.kaizen', 'config.json'), JSON.stringify({ exclude: ['openrouter'] }));
  assert.ok(exclusions(repo, {}).has('openrouter'));
});

test('exclude: models are matched by provider segment and by closed-vendor names', () => {
  const ex = new Set(['anthropic', 'openai']);
  assert.ok(modelExcluded('openrouter/anthropic/claude-sonnet-5', ex));
  assert.ok(modelExcluded('claude-opus-5-5', ex));
  assert.ok(modelExcluded('openai/gpt-6', ex));
  assert.ok(!modelExcluded('openrouter/openai/gpt-oss-120b:free', ex), 'gpt-oss is open-weight');
  assert.ok(!modelExcluded('openrouter/qwen/qwen3-coder:free', ex));
  assert.ok(!modelExcluded('opencode/deepseek-v4.1-flash-free', ex));
});

test('providers: Qwen needs its key; Ornith and Ollama run without one', () => {
  assert.equal(resolveModel('qwen', { QWEN_BASE_URL: 'https://q.example/v1' }), undefined);
  const q = resolveModel('qwen/qwen4-coder', { QWEN_BASE_URL: 'https://q.example/v1/', QWEN_API_KEY: 'k' })!;
  assert.equal(q.url, 'https://q.example/v1');
  assert.equal(q.model, 'qwen4-coder');
  const o = resolveModel('ornith/ornith-1.5-9b', {})!;
  assert.equal(o.url, 'http://127.0.0.1:11434/v1');
  assert.equal(resolveModel('opencode/big-pickle', {}), undefined, 'not a direct provider: OpenCode keeps it');
});

test('providers: the brain comes first, the critic from another vendor, and switched-off ones are skipped', () => {
  const env = { QWEN_BASE_URL: 'https://q/v1', QWEN_API_KEY: 'k', OPENROUTER_API_KEY: 'o', ORNITH_MODEL: 'ornith-1.5-9b' };
  const all = configuredProviders(new Set(), env);
  assert.deepEqual(all.map((r) => r.provider.id), ['qwen', 'ornith', 'openrouter']);
  const { brain, critic } = brainAndCritic(all);
  assert.equal(brain?.provider.id, 'qwen');
  assert.equal(critic?.provider.id, 'ornith');
  assert.deepEqual(configuredProviders(new Set(['qwen']), env).map((r) => r.provider.id), ['ornith', 'openrouter']);
});

test('tokens: the brain counts provider usage, or estimates it when none is reported', async () => {
  const { countBrain, brainTokens, resetBrainTokens } = await import('../src/core/tokens.js');
  resetBrainTokens();
  countBrain({ prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 900 } });
  countBrain(undefined, { in: 400, out: 40 });
  assert.deepEqual(brainTokens(), { calls: 2, input: 1100, output: 60, cached: 900 });
});

test('Grok is opt-in, respects exclusions and sends only Responses input with storage disabled', async (t) => {
  const env = { XAI_API_KEY: 'fixture', XAI_MODEL: 'grok-test' };
  assert.equal(resolveModel('xai', {}), undefined);
  assert.deepEqual(configuredProviders(exclusions(undefined, { ELLERY_EXCLUDE: 'closed' }), env), []);
  assert.ok(modelExcluded('openrouter/x-ai/grok-test', new Set(['xai'])));
  const model = resolveModel('xai', env)!;
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    assert.equal(url, 'https://api.x.ai/v1/responses');
    const request = JSON.parse(String(opts.body));
    assert.equal(request.model, 'grok-test');
    assert.equal(request.store, false);
    assert.deepEqual(request.input, [{ role: 'system', content: 'system' }, { role: 'user', content: 'hello' }]);
    return Response.json({ status: 'completed', output: [
      { type: 'reasoning', content: [{ type: 'output_text', text: 'private' }] },
      { type: 'message', content: [{ type: 'output_text', text: 'reply' }] },
    ] });
  });
  const backend = backendFor(model, () => { throw new Error('Expected the Responses API'); });
  assert.equal(await backend.ask('hello', { system: 'system', tier: 'fast' }), 'reply');
});
