import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { hermesModel, probeGeminiKey, probeHermes, probeOpenAiModel, type Fetch } from '../src/core/probe.js';

process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-probe-'));

function fake(status: number, body?: unknown) {
  const calls: { url: string; headers?: Record<string, string> }[] = [];
  const f: Fetch = async (url, init) => {
    calls.push({ url, headers: init?.headers });
    return { status, ok: status >= 200 && status < 300, json: async () => body };
  };
  return { f, calls };
}

test('a Gemini key the API refuses is reported, and the key never reaches the URL or the cache', async () => {
  const bad = fake(403);
  const r = await probeGeminiKey('AIza-bad', bad.f);
  assert.equal(r.ok, false);
  assert.match(r.detail, /refused the key \(HTTP 403\)/);
  assert.doesNotMatch(bad.calls[0]!.url, /AIza/);
  assert.equal(bad.calls[0]!.headers?.['x-goog-api-key'], 'AIza-bad');
  assert.doesNotMatch(readFileSync(join(process.env.KAIZEN_HOME!, 'probes.json'), 'utf8'), /AIza/);
  const again = fake(200);
  assert.equal((await probeGeminiKey('AIza-bad', again.f)).ok, false, 'cached for a day');
  assert.equal(again.calls.length, 0);
  const good = fake(200, { models: [] });
  assert.equal((await probeGeminiKey('AIza-new', good.f)).ok, true, 'a different key is probed afresh');
});

test('a retired model is caught before a plan routes to it; a network hiccup does not hide a key-based agent', async () => {
  const listed = fake(200, { data: [{ id: 'z-ai/glm-5.3' }, { id: 'anthropic/claude-x' }] });
  const r = await probeOpenAiModel('https://openrouter.ai/api/v1', 'z-ai/glm-5.2', 'sk-or', listed.f);
  assert.equal(r.ok, false);
  assert.match(r.detail, /z-ai\/glm-5\.2 is no longer offered at openrouter\.ai/);
  assert.equal(listed.calls[0]!.url, 'https://openrouter.ai/api/v1/models');
  assert.equal((await probeOpenAiModel('https://openrouter.ai/api/v1', 'z-ai/glm-5.3', 'sk-or', listed.f)).ok, true);
  assert.equal((await probeOpenAiModel('http://127.0.0.1:9/v1', 'm', undefined, fake(401).f)).ok, false);
  assert.equal((await probeGeminiKey('AIza-flaky', async () => { throw new Error('offline'); })).ok, true);
});

test('Hermes model settings are read from its config', async () => {
  const yaml = 'agent:\n  x: 1\nmodel:\n    api_key: ollama\n    base_url: http://127.0.0.1:11434/v1\n    default: nemotron-3-super:cloud\n    provider: ollama-launch\nonboarding:\n  seen: true\n';
  assert.deepEqual(hermesModel(yaml), { baseUrl: 'http://127.0.0.1:11434/v1', model: 'nemotron-3-super:cloud' });
  const file = join(process.env.KAIZEN_HOME!, 'hermes.yaml');
  writeFileSync(file, yaml);
  const f = fake(200, { data: [{ id: 'nemotron-3-super:cloud' }] });
  assert.equal((await probeHermes(f.f, file))?.ok, true);
  assert.equal(await probeHermes(f.f, join(process.env.KAIZEN_HOME!, 'missing.yaml')), undefined);
});
