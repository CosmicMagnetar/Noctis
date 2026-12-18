import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { detectEngines, emotionFor, engineOrder, MAX_TTS_TEXT, parseSpeak, PERSONAS, synthesize, type EngineInfo } from '../src/core/tts.js';
import { createHandler } from '../src/daemon/server.js';

const info = (ids: string[]): EngineInfo[] =>
  (['chatterbox', 'kokoro', 'elevenlabs', 'hume', 'openai'] as const).map((id) => ({ id, label: id, local: id === 'chatterbox' || id === 'kokoro', available: ids.includes(id), emotion: true }));

/** A fetch stand-in: answers by URL, records what was asked. */
function fakeFetch(routes: Record<string, (init?: RequestInit) => Response>, seen: string[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push(`${init?.method ?? 'GET'} ${url}`);
    for (const [k, fn] of Object.entries(routes)) if (url.includes(k)) return fn(init);
    throw new Error('connection refused');
  }) as typeof fetch;
}
const wav = () => new Response(Buffer.from('RIFFfake'), { headers: { 'content-type': 'audio/wav' } });

test('engine order: local first, hosted only when picked and keyed, browser when none', () => {
  assert.deepEqual(engineOrder(undefined, info([])), []);
  assert.deepEqual(engineOrder('browser', info(['kokoro', 'elevenlabs'])), []);
  assert.deepEqual(engineOrder(undefined, info(['kokoro'])), ['kokoro']);
  assert.deepEqual(engineOrder(undefined, info(['kokoro', 'chatterbox', 'openai'])), ['chatterbox', 'kokoro'], 'a key alone does not send speech out');
  assert.deepEqual(engineOrder('ElevenLabs', info(['kokoro', 'elevenlabs'])), ['elevenlabs', 'kokoro']);
  assert.deepEqual(engineOrder('hume', info(['kokoro'])), ['kokoro'], 'picked but no key: local');
  assert.deepEqual(engineOrder('kokoro', info(['kokoro', 'chatterbox'])), ['kokoro', 'chatterbox']);
  assert.deepEqual(engineOrder('nonsense', info(['chatterbox'])), ['chatterbox']);
});

test('engines are detected from reachable servers, installed packages and key variables', async () => {
  const env = { CHATTERBOX_URL: 'http://cb.local:4123/', OPENAI_API_KEY: 'sk-test-abcdefghijklmnop' };
  const list = await detectEngines({ env, fetch: fakeFetch({ 'cb.local:4123/health': () => new Response('ok') }), hasModule: () => false });
  const by = Object.fromEntries(list.map((e) => [e.id, e]));
  assert.equal(by.chatterbox!.available, true);
  assert.equal(by.kokoro!.available, false);
  assert.equal(by.openai!.available, true);
  assert.equal(by.openai!.keyEnv, 'OPENAI_API_KEY');
  assert.equal(by.elevenlabs!.available, false);
  assert.doesNotMatch(JSON.stringify(list), /sk-test/);
  const js = await detectEngines({ env: {}, fetch: fakeFetch({}), hasModule: (n) => n === 'kokoro-js' });
  assert.equal(js.find((e) => e.id === 'kokoro')!.available, true);
});

test('Qwen VoiceDesign requires a local matching model and receives the persona and emotion', async () => {
  const model = 'Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign';
  let body: Record<string, string> = {};
  const fetch = fakeFetch({
    '8091/v1/models': () => Response.json({ data: [{ id: model }] }),
    '8091/v1/audio/speech': (init) => {
      assert.equal(init?.redirect, 'error');
      body = JSON.parse(String(init?.body));
      return wav();
    },
  });
  const env = { QWEN_TTS_URL: 'http://127.0.0.1:8091' };
  assert.deepEqual(engineOrder(undefined, await detectEngines({ env, fetch, hasModule: () => false })), ['qwen-tts']);
  assert.equal((await synthesize({ text: 'We did it!', voice: 'kai', emotion: 'excited' }, ['qwen-tts'], { env, fetch }))?.engine, 'qwen-tts');
  assert.equal(body.model, model);
  assert.equal(body.task_type, 'VoiceDesign');
  assert.equal(body.input, 'We did it!');
  assert.match(body.instructions!, /friendly.*excited/i);
  assert.deepEqual(engineOrder(undefined, await detectEngines({ env: { QWEN_TTS_URL: 'https://example.org:8091' }, fetch, hasModule: () => false })), []);
});

test('a failing engine falls through to the next, and Chatterbox gets the emotion', async () => {
  const env = { CHATTERBOX_URL: 'http://cb', KOKORO_URL: 'http://ko' };
  let sent: any;
  const seen: string[] = [];
  const f = fakeFetch({
    'cb/v1/audio/speech': (init) => { sent = JSON.parse(String(init!.body)); return new Response('busy', { status: 503 }); },
    'ko/v1/models': () => new Response('{}'),
    'ko/v1/audio/speech': (init) => { sent = JSON.parse(String(init!.body)); return new Response(Buffer.from('ID3'), { headers: { 'content-type': 'audio/mpeg' } }); },
  }, seen);
  const out = await synthesize({ text: 'All tests passed.', voice: 'claude', emotion: 'happy' }, ['chatterbox', 'kokoro'], { env, fetch: f });
  assert.equal(out?.engine, 'kokoro');
  assert.equal(out?.type, 'audio/mpeg');
  assert.equal(sent.voice, PERSONAS.claude!.kokoro);
  assert.ok(sent.speed > PERSONAS.claude!.speed, 'happy is a touch quicker');
  assert.ok(seen.some((s) => s.startsWith('POST http://cb/')));

  const cb = await synthesize({ text: 'Hm, stuck.', voice: 'codex', emotion: 'worried' }, ['chatterbox'], { env, fetch: fakeFetch({ 'cb/v1/audio/speech': (init) => { sent = JSON.parse(String(init!.body)); return wav(); } }) });
  assert.equal(cb?.engine, 'chatterbox');
  assert.equal(sent.exaggeration, 0.6);
  assert.equal(await synthesize({ text: 'x', voice: 'kai', emotion: 'calm' }, ['chatterbox'], { env, fetch: fakeFetch({}) }), undefined);
});

test('Kokoro runs in-process with kokoro-js when no server is up', async () => {
  let asked: any;
  const load = async () => ({ KokoroTTS: { from_pretrained: async () => ({ generate: async (_t: string, o: any) => { asked = o; return { toWav: () => new Uint8Array([82, 73, 70, 70]).buffer }; } }) } });
  const out = await synthesize({ text: 'Hi there.', voice: 'opencode', emotion: 'calm' }, ['kokoro'], { env: {}, fetch: fakeFetch({}), load });
  assert.equal(out?.type, 'audio/wav');
  assert.equal(out?.audio.toString(), 'RIFF');
  assert.equal(asked.voice, 'af_bella');
});

test('a key is never echoed, even when the engine quotes it back', async () => {
  const key = 'sk-live-supersecretvalue1234567890';
  let header = '';
  const f = fakeFetch({ 'api.elevenlabs.io': (init) => { header = (init!.headers as Record<string, string>)['xi-api-key']!; return new Response(`invalid key ${key}`, { status: 401 }); } });
  const env = { ELEVENLABS_API_KEY: key };
  let err: unknown;
  const out = await synthesize({ text: 'hello', voice: 'kai', emotion: 'calm' }, ['elevenlabs'], { env, fetch: f }).catch((e) => { err = e; });
  assert.equal(out, undefined);
  assert.equal(err, undefined, 'no error carries upstream text out');
  assert.equal(header, key, 'the key goes only to its own service');
});

test('ElevenLabs uses a directed emotion on Turbo and falls back to untagged Flash', async () => {
  const asked: Array<{ model_id: string; text: string }> = [];
  const f = fakeFetch({ 'api.elevenlabs.io': (init) => {
    asked.push(JSON.parse(String(init?.body)));
    return asked.length === 1 ? new Response('model not enabled', { status: 404 }) : wav();
  } });
  const audio = await synthesize({ text: 'We got it!', voice: 'kai', emotion: 'excited' },
    ['elevenlabs'], { env: { ELEVENLABS_API_KEY: 'fixture' }, fetch: f });
  assert.equal(audio?.engine, 'elevenlabs');
  assert.equal(asked[0]?.model_id, 'eleven_v4_turbo');
  assert.equal(asked[0]?.text, '[excited] We got it!');
  assert.equal(asked[1]?.model_id, 'eleven_flash_v2_5');
  assert.equal(asked[1]?.text, 'We got it!');
});

test('emotion follows what is said and how the work stands', () => {
  assert.equal(emotionFor('All green, the tests passed.'), 'happy');
  assert.equal(emotionFor('Working on it.', 'Passed'), 'happy');
  assert.equal(emotionFor("I'm stuck on the build."), 'worried');
  assert.equal(emotionFor('Looking at it.', 'Failed'), 'worried');
  assert.equal(emotionFor('The router picks an agent by past results.'), 'calm');
  assert.equal(emotionFor('Got it!'), 'excited');
});

test('speak requests are checked', () => {
  assert.deepEqual(parseSpeak({ text: 'Hi **there**', voice: 'Codex' }), { text: 'Hi there', voice: 'codex', emotion: 'calm' });
  assert.equal((parseSpeak({ text: 'Hi', voice: 'nobody' }) as { voice: string }).voice, 'other');
  assert.equal(typeof parseSpeak({ text: 5 }), 'string');
  assert.equal(typeof parseSpeak({ text: '   ' }), 'string');
  assert.equal(typeof parseSpeak({ text: 'x'.repeat(MAX_TTS_TEXT + 1) }), 'string');
  assert.equal(typeof parseSpeak({ text: 'x', voice: '../etc' }), 'string');
  assert.equal(typeof parseSpeak({ text: 'x', emotion: 'furious' }), 'string');
  assert.equal(typeof parseSpeak(null), 'string');
});

test('the speak route refuses bad input, speaks through a local engine, and never shows keys', async () => {
  const engine = createServer((q, s) => {
    if (q.url === '/health') return void s.end('ok');
    if (q.url === '/v1/audio/speech') return void s.writeHead(200, { 'content-type': 'audio/wav' }).end('RIFFaudio');
    s.writeHead(404).end();
  });
  await new Promise<void>((ok) => engine.listen(0, '127.0.0.1', ok));
  const repo = mkdtempSync(join(tmpdir(), 'kz-tts-'));
  const srv = createServer((q, s) => void createHandler(repo, 'tok')(q, s));
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const h = { authorization: 'Bearer tok', 'content-type': 'application/json' };
  const key = 'sk-test-dontshowthiskey0123456789';
  const old = { ...process.env };
  process.env.CHATTERBOX_URL = `http://127.0.0.1:${(engine.address() as { port: number }).port}`;
  process.env.KOKORO_URL = 'http://127.0.0.1:9';
  process.env.HUME_API_KEY = key;
  delete process.env.ELLERY_TTS;
  const post = (body: string) => fetch(`${base}/api/voice/speak`, { method: 'POST', headers: h, body });
  try {
    assert.equal((await post(JSON.stringify({ text: '' }))).status, 400);
    assert.equal((await post(JSON.stringify({ text: 'x'.repeat(MAX_TTS_TEXT + 1) }))).status, 400);
    assert.equal((await post(JSON.stringify({ text: 'x'.repeat(9000) }))).status, 413);
    assert.equal((await post('{not json')).status, 400);
    assert.equal((await post(JSON.stringify({ text: 'hi', emotion: 'rage' }))).status, 400);
    assert.equal((await fetch(`${base}/api/voice/speak`, { method: 'POST', body: '{"text":"hi"}' })).status, 401);
    const ok = await post(JSON.stringify({ text: 'All tests passed.', voice: 'kai' }));
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'audio/wav');
    assert.equal(ok.headers.get('x-tts-engine'), 'chatterbox');
    assert.equal(ok.headers.get('x-tts-emotion'), 'happy');
    assert.equal(Buffer.from(await ok.arrayBuffer()).toString(), 'RIFFaudio');
    const eng = await (await fetch(`${base}/api/voice/engines`, { headers: h })).text();
    assert.doesNotMatch(eng, /dontshowthis/);
    assert.match(eng, /HUME_API_KEY/);
    assert.deepEqual(JSON.parse(eng).order, ['chatterbox'], 'Hume is keyed but not picked');
    const choose = (engine: string) => fetch(`${base}/api/voice/engines`, { method: 'POST', headers: h, body: JSON.stringify({ engine }) });
    assert.equal((await choose('unknown')).status, 400);
    assert.equal((await choose('browser')).status, 200);
    const setProfile = (profile: unknown) => fetch(`${base}/api/voice/engines`, { method: 'POST', headers: h, body: JSON.stringify({ profile }) });
    assert.deepEqual(JSON.parse(eng).profile, { voice: '', speed: 1 });
    assert.equal((await setProfile({ voice: 'x'.repeat(257), speed: 1 })).status, 400);
    assert.equal((await setProfile({ voice: 'Aman', speed: 1.3 })).status, 400);
    assert.equal((await setProfile({ voice: 'Aman', speed: 0.95 })).status, 200);
    const persisted = await (await fetch(`${base}/api/voice/engines`, { headers: h })).json();
    assert.deepEqual(persisted.profile, { voice: 'Aman', speed: 0.95 });
    assert.equal(persisted.picked, 'browser');

    const system = await (await fetch(`${base}/api/voice/engines`, { headers: h })).json() as { picked: string; order: string[] };
    assert.equal(system.picked, 'browser');
    assert.deepEqual(system.order, []);
    assert.equal((await choose('auto')).status, 200);
    process.env.CHATTERBOX_URL = 'http://127.0.0.1:9';
    const none = await post(JSON.stringify({ text: 'hi' }));
    assert.equal(none.status, 501);
    assert.equal((await none.json()).engine, 'browser');
  } finally {
    process.env = old;
    srv.close();
    engine.close();
  }
});

// The barge-in detector and the sentence splitter run in the page; they are pure, so test them here.
const S = (() => {
  new Function(readFileSync('ui/speech.js', 'utf8'))();
  return (globalThis as any).kaizenSpeech as {
    voiceCapture: (rate: number) => { push: (frame: Float32Array, options: { active: boolean; playing?: boolean; sinceStart?: number }) => { started?: boolean; audio?: Float32Array[] } | undefined };
    voiceWav: (frames: Float32Array[], rate: number) => Blob;
    speechChunks: (t: string, max?: number) => string[]; sentences: (t: string, max?: number) => string[]; vadInit: () => any; vadStep: (s: any, i: any) => { state: any; barge: boolean } };
})();

function run(frames: Array<{ rms: number; ms: number; active?: boolean; playing?: boolean; sinceStart?: number }>): number {
  let st = S.vadInit();
  let barges = 0;
  for (const f of frames) for (let t = 0; t < f.ms; t += 50) {
    const r = S.vadStep(st, { rms: f.rms, dt: 50, active: f.active ?? true, playing: f.playing ?? false, sinceStart: (f.sinceStart ?? 5000) + t });
    st = r.state;
    if (r.barge) barges++;
  }
  return barges;
}

test('barge-in fires on sustained speech only, once, and not during the lockout', () => {
  const quiet = { rms: 0.005, ms: 1000 };
  assert.equal(run([quiet, { rms: 0.2, ms: 300 }, quiet]), 0, 'a cough is not a barge-in');
  assert.equal(run([quiet, { rms: 0.2, ms: 600 }]), 1);
  assert.equal(run([quiet, { rms: 0.2, ms: 2000 }]), 1, 'fires once per stretch of speech');
  assert.equal(run([quiet, { rms: 0.2, ms: 300 }, { rms: 0.005, ms: 100 }, { rms: 0.2, ms: 300 }]), 1, 'a short breath is forgiven');
  assert.equal(run([quiet, { rms: 0.2, ms: 300 }, { rms: 0.005, ms: 400 }, { rms: 0.2, ms: 300 }]), 0, 'a long pause starts over');
  assert.equal(run([quiet, { rms: 0.2, ms: 2000, active: false }]), 0, 'not armed while listening');
  assert.equal(run([{ rms: 0.2, ms: 500, playing: true, sinceStart: 0 }]), 0, 'lockout just after playback starts');
  assert.equal(run([quiet, { rms: 0.025, ms: 1000, playing: true }]), 0, 'echo leaking at low level does not trigger while playing');
});

test('replies are split into sentences so speech starts fast', () => {
  assert.deepEqual(S.sentences('Done. The **tests** pass! Want me to push it?'), ['Done. The tests pass!', 'Want me to push it?']);
  assert.deepEqual(S.sentences(''), []);
  const long = S.sentences(`${'word '.repeat(120)}end.`, 100);
  assert.ok(long.length > 1 && long.every((s) => s.length <= 100));
  assert.equal(S.sentences('No end mark here').join(), 'No end mark here');
});

test('voice chunks preserve conversational context while respecting the synthesis limit', () => {
  assert.deepEqual(S.speechChunks('I found it. The build passed. Want me to show you?'), [
    'I found it. The build passed. Want me to show you?',
  ]);
  const reply = 'The build passed after the changes. '.repeat(50).trim();
  const chunks = S.speechChunks(reply);
  assert.ok(chunks.length > 1 && chunks.every((chunk) => chunk.length <= 650));
  assert.equal(chunks.join(' '), reply);
});

test('continuous capture saves speech before the interruption and ends after silence', async () => {
  const capture = S.voiceCapture(16000);
  const quiet = new Float32Array(512);
  const onset = new Float32Array(512).fill(0.12);
  const voiced = new Float32Array(512).fill(0.18);
  const playing = { active: true, playing: true, sinceStart: 1000 };
  for (let n = 0; n < 40; n++) assert.equal(capture.push(quiet, playing), undefined);
  assert.equal(capture.push(onset, playing), undefined);
  for (let n = 0; n < 5; n++) assert.equal(capture.push(voiced, playing), undefined);
  assert.equal(capture.push(voiced, playing)?.started, true);
  for (let n = 0; n < 12; n++) assert.equal(capture.push(voiced, { active: true }), undefined);
  for (let n = 0; n < 23; n++) assert.equal(capture.push(quiet, { active: true }), undefined);
  const audio = capture.push(quiet, { active: true })?.audio;
  assert.ok(audio?.includes(onset));
  const blob = S.voiceWav(audio!, 16000);
  const wav = Buffer.from(await blob.arrayBuffer());
  assert.equal(blob.type, 'audio/wav');
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt32LE(40), wav.length - 44);
  assert.equal(wav.readInt16LE(44 + audio!.indexOf(onset) * 512 * 2), Math.round(0.12 * 32767));
});
