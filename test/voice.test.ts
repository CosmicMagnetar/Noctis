import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { managerPrompt, managerSystem } from '../src/core/manager.js';
import { findWhisperModel, pickTranscriber, speakable, speakCommand, VOICE_HINT, withVoice } from '../src/core/voice.js';
import { createHandler } from '../src/daemon/server.js';
import { readFileSync } from 'node:fs';

test('the app has a mic, a speaker and Talk mode, and its script parses', () => {
  const html = readFileSync('ui/index.html', 'utf8');
  assert.doesNotThrow(() => new Function(readFileSync('ui/app.js', 'utf8')));
  for (const id of ['id="mic"', 'id="spk"', 'id="m-talk"']) assert.ok(html.includes(id), id);
});

test('only what is worth hearing is spoken', () => {
  assert.equal(speakable('Done. ```js\nconst x = 1\n```\n1. **Run** `npm test` at https://x.y now'), 'Done. Run npm test at now');
  const long = 'One sentence here. '.repeat(40);
  const s = speakable(long);
  assert.ok(s.length <= 320 && s.endsWith('.'), 'cut at a sentence end');
  assert.equal(speakable('✓ Write a · claude'), 'Write a · claude');
});

test('talk-back uses the system voice on each platform', async () => {
  assert.deepEqual(await speakCommand('hi', 'darwin', 'Samantha'), { cmd: 'say', args: ['-v', 'Samantha', 'hi'] });
  const win = await speakCommand("it's", 'win32');
  assert.equal(win?.cmd, 'powershell');
  assert.match(win!.args.at(-1)!, /Speak\('it''s'\)/, 'quotes escaped for PowerShell');
  const old = process.env.PATH;
  process.env.PATH = '/nonexistent';
  try {
    assert.equal(await speakCommand('hi', 'linux'), undefined, 'no speech tool, no crash');
  } finally {
    process.env.PATH = old;
  }
});

test('voice replies are shaped by the message, so the cached system prompt never changes', () => {
  assert.equal(withVoice('q', false), 'q');
  assert.ok(withVoice('q', true).endsWith(VOICE_HINT));
  assert.ok(managerPrompt('hi', [], 'notes', true).endsWith(VOICE_HINT));
  const ctx = { available: ['claude' as const], capabilities: '', inRepo: true };
  assert.doesNotMatch(managerSystem(ctx), /talking by voice/);
});

/** A whisper.cpp and an ffmpeg stand-in, so transcription runs without models or downloads. */
function fakeWhisper(): { bin: string; model: string } {
  const dir = mkdtempSync(join(tmpdir(), 'kz-whisper-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'ffmpeg'), `#!/bin/sh\nfor last; do :; done\ncp "$5" "$last"\n`);
  writeFileSync(join(bin, 'whisper-cli'), `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-of" ] && out="$2"; shift; done\nprintf ' hello kai [BLANK_AUDIO]\\n build the thing\\n' > "$out.txt"\n`);
  chmodSync(join(bin, 'ffmpeg'), 0o755);
  chmodSync(join(bin, 'whisper-cli'), 0o755);
  const model = join(dir, 'ggml-base.en.bin');
  writeFileSync(model, 'model');
  return { bin, model };
}

async function withPath<T>(dirs: string[], fn: () => Promise<T>): Promise<T> {
  const old = process.env.PATH;
  process.env.PATH = [...dirs, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  try {
    return await fn();
  } finally {
    process.env.PATH = old;
  }
}

test('local whisper.cpp transcribes a recording; nothing set up means no transcriber', async () => {
  const w = fakeWhisper();
  await withPath([w.bin], async () => {
    const t = await pickTranscriber({ voice: { whisperModel: w.model } });
    assert.equal(t?.kind, 'whisper');
    assert.equal(await t!.transcribe(Buffer.from('audio'), 'audio/webm'), 'hello kai build the thing');
    assert.equal(await t!.transcribe(Buffer.from('audio'), 'audio/wav'), 'hello kai build the thing');
    assert.equal(await pickTranscriber({ voice: { whisperModel: '/missing.bin' } }), undefined);
  });
  await withPath([], async () => assert.equal(await pickTranscriber({ voice: { whisperModel: w.model } }), undefined, 'no whisper binary'));
  const home = mkdtempSync(join(tmpdir(), 'kz-home-'));
  mkdirSync(join(home, '.cache', 'whisper'), { recursive: true });
  writeFileSync(join(home, '.cache', 'whisper', 'ggml-small.en.bin'), 'm');
  assert.equal(findWhisperModel({}, home), join(home, '.cache', 'whisper', 'ggml-small.en.bin'));
});

test('bundled Whisper skips empty, silent and near-silent decoded audio', async (t) => {
  try { import.meta.resolve('@huggingface/transformers'); }
  catch { return t.skip('optional Transformers dependency unavailable'); }
  const bin = mkdtempSync(join(tmpdir(), 'kz-silent-'));
  // Copy the supplied PCM directly to the decoded output.
  writeFileSync(join(bin, 'ffmpeg'), '#!/bin/sh\nfor last; do :; done\ncp "$5" "$last"\n', { mode: 0o755 });
  const previous = process.env.NOCTIS_EXPERIMENTAL_CALLS;
  process.env.NOCTIS_EXPERIMENTAL_CALLS = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.NOCTIS_EXPERIMENTAL_CALLS;
    else process.env.NOCTIS_EXPERIMENTAL_CALLS = previous;
  });
  await withPath([bin], async () => {
    const transcriber = await pickTranscriber();
    assert.equal(transcriber?.label, 'Whisper tiny.en (local)');
    assert.equal(await transcriber!.transcribe(Buffer.alloc(0), 'audio/wav'), '');
    assert.equal(await transcriber!.transcribe(Buffer.alloc(16000 * 4), 'audio/wav'), '');
    let seed = 12;
    const noise = Float32Array.from({ length: 32000 }, () => {
      seed = (seed * 16807) % 2147483647;
      return 0.0001 * (seed / 1073741824 - 1);
    });
    assert.equal(await transcriber!.transcribe(Buffer.from(noise.buffer), 'audio/wav'), '');
  });
});

test('an OpenAI-compatible endpoint transcribes, with the key read from the named env var', async () => {
  let auth = '';
  let body = '';
  const srv = createServer(async (req, res) => {
    auth = String(req.headers.authorization);
    for await (const c of req) body += c;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: ' spoken words ' }));
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  process.env.KZ_TEST_STT_KEY = 'k123';
  try {
    const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/v1`;
    const t = await pickTranscriber({ voice: { sttEndpoint: url, sttModel: 'whisper-large-v3', apiKeyEnv: 'KZ_TEST_STT_KEY' } });
    assert.equal(await t!.transcribe(Buffer.from('a'), 'audio/mp4'), 'spoken words');
    assert.equal(auth, 'Bearer k123');
    assert.match(body, /whisper-large-v3/);
    assert.match(body, /filename="speech\.m4a"/);
  } finally {
    delete process.env.KZ_TEST_STT_KEY;
    srv.close();
  }
});

test('the server reports and runs transcription, and refuses non-audio', async () => {
  const w = fakeWhisper();
  const repo = mkdtempSync(join(tmpdir(), 'kz-vsrv-'));
  mkdirSync(join(repo, '.kaizen'));
  writeFileSync(join(repo, '.kaizen', 'config.json'), JSON.stringify({ voice: { whisperModel: w.model } }));
  const handler = createHandler(repo, 'tok');
  const srv = createServer((q, s) => void handler(q, s));
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const h = { authorization: 'Bearer tok' };
  try {
    await withPath([w.bin], async () => {
      assert.deepEqual(await (await fetch(`${base}/api/voice`, { headers: h })).json(), { stt: 'whisper', label: 'whisper.cpp (ggml-base.en.bin)' });
      const r = await fetch(`${base}/api/voice/transcribe`, { method: 'POST', headers: { ...h, 'content-type': 'audio/webm;codecs=opus' }, body: Buffer.from('audio') });
      assert.deepEqual(await r.json(), { text: 'hello kai build the thing' });
      assert.equal((await fetch(`${base}/api/voice/transcribe`, { method: 'POST', headers: { ...h, 'content-type': 'text/plain' }, body: 'x' })).status, 415);
    });
    await withPath([], async () => {
      assert.equal((await fetch(`${base}/api/voice/transcribe`, { method: 'POST', headers: { ...h, 'content-type': 'audio/webm' }, body: Buffer.from('a') })).status, 501);
    });
    assert.equal((await fetch(`${base}/api/voice`)).status, 401, 'needs the token');
  } finally {
    srv.close();
  }
});

test('voice style uses only the latest utterance and abstains on unrelated requests', () => {
  const notes = 'old transcript: give me a status update';
  assert.match(withVoice(notes, true, 'would you say that again please'), /Restate/);
  assert.match(withVoice(notes, true, 'any progress update yet'), /verified result/);
  assert.match(withVoice(notes, true, 'no I meant the blue one instead'), /correction/);
  assert.match(withVoice(notes, true, 'explain that to me'), /concrete example/);
  assert.equal(withVoice(notes, true, 'open the calendar'), notes + '\n\n' + VOICE_HINT);
  assert.equal(withVoice(notes, false, 'please repeat that'), notes);
});
