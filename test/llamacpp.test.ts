import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultGgufDirs, findGgufs, llamaModels, llamaServerArgs, pickGguf, quantFromName, readGgufHeader, startLlamaServer } from '../src/core/llamacpp.js';
import { detectServers, testModel } from '../src/core/local.js';
import { decide, classifyDecision, openAiRung } from '../src/core/cascade.js';
import { endpointOf, isLoopback, nativeAdapter, assertFreeCloud } from '../src/adapters/native.js';
import { FAKE_LLAMA, writeGguf } from './gguf.js';


test('llama.cpp server identity takes precedence over the port default', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string) => url === 'http://127.0.0.1:8000/v1/models'
    ? Response.json({ data: [{ id: 'tiny', owned_by: 'llamacpp' }] })
    : new Response(null, { status: 404 }));
  assert.deepEqual(await detectServers(), [{ url: 'http://127.0.0.1:8000/v1', runtime: 'llama.cpp', models: ['tiny'] }]);
});

test('reads GGUF metadata, skips big arrays, and refuses non-GGUF files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kz-gguf-'));
  const f = join(dir, 'tiny-Q4_K_M.gguf');
  writeGguf(f, { 'general.architecture': 'qwen2', 'tokenizer.ggml.tokens': Array.from({ length: 500 }, (_, i) => `t${i}`), 'general.name': 'Tiny Qwen', 'qwen2.context_length': 32768, 'general.file_type': 15 });
  const h = await readGgufHeader(f);
  assert.equal(h?.['general.name'], 'Tiny Qwen');
  assert.equal(h?.['qwen2.context_length'], 32768);
  assert.equal(h?.['general.file_type'], 15);
  writeFileSync(join(dir, 'not.gguf'), 'hello world, not a model at all');
  assert.equal(await readGgufHeader(join(dir, 'not.gguf')), undefined);
  // A header cut off by the read limit keeps what it already found.
  const partial = await readGgufHeader(f, 120);
  assert.equal(partial?.['general.architecture'], 'qwen2');
  assert.equal(partial?.['general.name'], undefined);
});

test('quantisation from file names', () => {
  assert.equal(quantFromName('Qwen2.5-0.5B-Instruct-Q4_K_M.gguf'), 'Q4_K_M');
  assert.equal(quantFromName('model.q8_0.gguf'), 'Q8_0');
  assert.equal(quantFromName('llama-3.2-1b-instruct-f16.gguf'), 'F16');
  assert.equal(quantFromName('plain.gguf'), undefined);
});

test('finds GGUF models in folders and in Ollama\'s blob store, and picks one by name', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kz-models-'));
  mkdirSync(join(root, 'models', 'qwen'), { recursive: true });
  writeGguf(join(root, 'models', 'qwen', 'qwen2.5-0.5b-instruct-q4_k_m.gguf'), { 'general.architecture': 'qwen2', 'general.size_label': '0.5B', 'qwen2.context_length': 32768 });
  writeGguf(join(root, 'models', 'mmproj-model-f16.gguf'), { 'general.architecture': 'clip' });
  // Ollama: manifests name content-addressed blobs.
  const ol = join(root, 'ollama');
  mkdirSync(join(ol, 'manifests', 'registry.ollama.ai', 'library', 'tiny'), { recursive: true });
  mkdirSync(join(ol, 'blobs'), { recursive: true });
  writeGguf(join(ol, 'blobs', 'sha256-abc'), { 'general.architecture': 'llama', 'general.file_type': 7 });
  writeFileSync(join(ol, 'manifests', 'registry.ollama.ai', 'library', 'tiny', '1b'), JSON.stringify({ layers: [{ mediaType: 'application/vnd.ollama.image.model', digest: 'sha256:abc', size: 99 }] }));
  writeFileSync(join(ol, 'manifests', 'registry.ollama.ai', 'library', 'tiny', 'cloud'), JSON.stringify({ layers: null }));
  const all = await findGgufs({ dirs: [{ dir: join(root, 'models'), source: 'dir' }], ollama: ol });
  assert.deepEqual(all.map((g) => [g.name, g.source, g.quant, g.projector]), [
    ['mmproj-model-f16', 'dir', 'F16', true],
    ['qwen2.5-0.5b-instruct-q4_k_m', 'dir', 'Q4_K_M', false],
    ['tiny:1b', 'ollama', 'Q8_0', undefined],
  ]);
  assert.equal(all[1]!.contextLength, 32768);
  assert.equal(all[1]!.sizeLabel, '0.5B');
  assert.equal(pickGguf(all, 'qwen')?.name, 'qwen2.5-0.5b-instruct-q4_k_m');
  assert.equal(pickGguf(all, 'tiny:1b')?.source, 'ollama');
  assert.equal(pickGguf(all, 'mmproj'), undefined, 'a projector is never picked as a chat model');
  assert.equal(pickGguf(all, 'nope'), undefined);
});

test('default model folders follow each platform', () => {
  const mac = defaultGgufDirs({}, 'darwin', '/Users/a').map((d) => d.dir);
  assert.ok(mac.includes('/Users/a/Library/Caches/llama.cpp'));
  const linux = defaultGgufDirs({ XDG_CACHE_HOME: '/c' }, 'linux', '/home/a').map((d) => d.dir);
  assert.ok(linux.includes(join('/c', 'llama.cpp')));
  const win = defaultGgufDirs({ LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', KAIZEN_GGUF_DIRS: 'D:\\models;E:\\more' }, 'win32', 'C:\\Users\\a').map((d) => d.dir);
  assert.equal(win[0], 'D:\\models');
  assert.equal(win[1], 'E:\\more');
  assert.ok(win.some((d) => d.includes('llama.cpp')));
});

test('llama-server arguments: template on, loopback, alias, optional slots and GPU layers', () => {
  const a = llamaServerArgs({ model: '/m/x.gguf', port: 9000, alias: 'x', parallel: 3, gpuLayers: 99 });
  assert.deepEqual(a, ['-m', '/m/x.gguf', '--host', '127.0.0.1', '--port', '9000', '--alias', 'x', '-c', '8192', '--jinja', '-np', '3', '-ngl', '99']);
});

test('starts llama-server, waits through loading, serves the OpenAI API, and stops it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kz-llama-'));
  const model = join(dir, 'tiny.gguf');
  writeGguf(model, { 'general.architecture': 'qwen2' });
  const s = await startLlamaServer({ model, bin: process.execPath, binArgs: [FAKE_LLAMA], readyTimeoutMs: 10_000 });
  try {
    assert.match(s.url, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    assert.deepEqual(await llamaModels(s.url), ['tiny']);
    // Noctis's existing detection and model test see it like any llama.cpp server.
    process.env.KAIZEN_LOCAL_ENDPOINTS = s.url;
    const servers = (await detectServers(undefined, 2_000)).filter((x) => x.url === s.url);
    assert.deepEqual(servers.map((x) => x.models), [['tiny']]);
    assert.equal(servers[0]!.runtime, 'llama.cpp', 'named by what it reports, not by its port');
    const r = await testModel({ url: s.url, runtime: 'llama.cpp' }, 'tiny', { rounds: 1 });
    assert.equal(r.score, 1, `missed: ${r.failed.join(', ')}`);
    // And the cascade uses it as a free local rung, with log-probabilities.
    const out = await decide(classifyDecision('The login test fails with a null pointer'), [openAiRung({ url: s.url, model: 'tiny', local: true })]);
    assert.equal(out.answer, 'debug');
    assert.equal(out.costUsd, 0);
  } finally {
    delete process.env.KAIZEN_LOCAL_ENDPOINTS;
    await s.stop();
  }
  assert.equal(await llamaModels(s.url, 500), undefined, 'stopped');
});

test('a server that cannot load its model is reported with its own words', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kz-llama-'));
  const model = join(dir, 'broken.gguf');
  writeGguf(model, {});
  process.env.FAKE_LLAMA_FAIL = '1';
  try {
    await assert.rejects(startLlamaServer({ model, bin: process.execPath, binArgs: [FAKE_LLAMA], readyTimeoutMs: 5_000 }), /exited before it was ready.*failed to load model/);
  } finally {
    delete process.env.FAKE_LLAMA_FAIL;
  }
  await assert.rejects(startLlamaServer({ model: join(dir, 'missing.gguf'), bin: process.execPath }), /No model file/);
  await assert.rejects(startLlamaServer({ model, bin: join(dir, 'no-such-llama-server') }), /llama-server was not found/);
});

test('the built-in agent runs a local tier with no API key, and keeps the key for cloud tiers', async () => {
  assert.ok(isLoopback('http://127.0.0.1:8080/v1') && isLoopback('http://localhost:1/v1') && isLoopback('http://[::1]:8080/v1'));
  assert.ok(!isLoopback('https://openrouter.ai/api/v1') && !isLoopback('http://192.168.1.5:8080/v1') && !isLoopback('not a url'));
  const spec = { endpoint: 'https://openrouter.ai/api/v1', endpoints: { light: 'http://127.0.0.1:9/v1' }, models: { light: 'tiny', medium: 'm:free', hard: 'h:free' } };
  assert.equal(endpointOf(spec, 'light'), 'http://127.0.0.1:9/v1');
  assert.equal(endpointOf(spec, 'hard'), 'https://openrouter.ai/api/v1');
  assert.doesNotThrow(() => assertFreeCloud(spec), 'a local tier counts as free');
  assert.throws(() => assertFreeCloud({ ...spec, models: { ...spec.models, hard: 'paid' } }), /hard model "paid"/);
  assert.throws(() => assertFreeCloud({ endpoint: 'http://127.0.0.1:4000/v1', models: { light: 'paid', medium: 'm:free', hard: 'h:free' } }), /light model "paid"/, 'a localhost main endpoint may be a paid proxy');

  const dir = mkdtempSync(join(tmpdir(), 'kz-llama-'));
  const model = join(dir, 'tiny.gguf');
  writeGguf(model, {});
  const s = await startLlamaServer({ model, bin: process.execPath, binArgs: [FAKE_LLAMA], readyTimeoutMs: 10_000 });
  const saved = process.env.KZ_TEST_NO_KEY;
  delete process.env.KZ_TEST_NO_KEY;
  try {
    const all = { light: s.url, medium: s.url, hard: s.url };
    const local = nativeAdapter({ id: 'loc', name: 'Local', endpoint: s.url, endpoints: all, apiKeyEnv: 'KZ_TEST_NO_KEY', models: { light: 'tiny', medium: 'tiny-m', hard: 'tiny-h' } });
    const events: string[] = [];
    const r = await local.run!({ prompt: 'Explain what this repo does', cwd: dir, profile: { harness: 'loc', readOnly: true }, onEvent: (e: any) => e.text && events.push(e.text) } as any);
    assert.equal(r.exitCode, 0, events.join('\n'));
    assert.match(r.summary ?? '', /Done\. I looked at it/);
    assert.ok(events.some((t) => /^list/.test(t)), 'it used a tool first');
    // A cloud tier without its key is refused before any request.
    const mixed = nativeAdapter({ id: 'mix', name: 'Mixed', endpoint: 'https://example.invalid/v1', endpoints: { light: s.url }, apiKeyEnv: 'KZ_TEST_NO_KEY', models: { light: 'tiny', medium: 'm', hard: 'h' } });
    const m = await mixed.run!({ prompt: 'Explain', cwd: dir, profile: { harness: 'mix', readOnly: true }, onEvent: () => {} } as any);
    assert.equal(m.failed, true);
  } finally {
    if (saved !== undefined) process.env.KZ_TEST_NO_KEY = saved;
    await s.stop();
  }
});
