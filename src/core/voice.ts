import { callStyle } from './call-style.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KaizenConfig } from './config.js';
import { capture, which } from './exec.js';

/**
 * Voice in and out. Dictation tools such as Wispr Flow already type into any text box, so the
 * terminal and the app get voice input for free; Ellery adds what they lack: Kai talking back,
 * replies shaped for listening, and its own transcription for windows without dictation
 * (browser speech recognition, or local Whisper / an OpenAI-compatible endpoint on the server).
 */

/** Appended to the message, not the system prompt, so the cached system prompt never changes. */
export const VOICE_HINT = '(The person is talking by voice and will hear your reply: answer in one to three short spoken sentences. No lists, no code, no markdown, no links.)';

export function withVoice(prompt: string, voice?: boolean, utterance = prompt): string {
  if (!voice) return prompt;
  const style = callStyle(utterance);
  return [prompt, style, VOICE_HINT].filter(Boolean).join('\n\n');
}

/** What is worth saying out loud: no code, no markup, the first few sentences. */
export function speakable(text: string, max = 320): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^\s*(\d+\.|[-*•✓✗!–·…]|[a-d]\))\s+/gm, '')
    .replace(/[*_#>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
  return (end > max * 0.4 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '') + '…').trim();
}

/** The system's own text-to-speech, per platform. No downloads. */
export async function speakCommand(text: string, platform: NodeJS.Platform = process.platform, voice?: string): Promise<{ cmd: string; args: string[] } | undefined> {
  if (platform === 'darwin') return { cmd: 'say', args: [...(voice ? ['-v', voice] : []), text] };
  if (platform === 'win32') {
    const quoted = text.replace(/'/g, "''");
    return { cmd: 'powershell', args: ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak('${quoted}')`] };
  }
  for (const bin of ['spd-say', 'espeak-ng', 'espeak']) if (await which(bin)) return { cmd: bin, args: bin === 'spd-say' ? ['-w', text] : [text] };
  return undefined;
}

let speaking: ChildProcess | undefined;
let speechGeneration = 0;

/** Say it; a new reply interrupts the one still being spoken. Never throws. */
export async function speak(text: string, voice?: string): Promise<boolean> {
  stopSpeaking();
  const generation = speechGeneration;
  const line = speakable(text);
  if (!line) return false;
  try {
    const command = await speakCommand(line, process.platform, voice);
    if (!command || generation !== speechGeneration) return false;
    const child = spawn(command.cmd, command.args, { stdio: 'ignore' });
    speaking = child;
    const completed = await new Promise<boolean>((resolve) => {
      child.once('error', () => resolve(false));
      child.once('close', (code) => resolve(code === 0));
    });
    if (speaking === child) speaking = undefined;
    return completed;
  } catch {
    return false;
  }
}

export function stopSpeaking(): void {
  speechGeneration++;
  speaking?.kill();
  speaking = undefined;
}

// ---------- transcription on the server ----------

export interface Transcriber {
  kind: 'whisper' | 'endpoint';
  label: string;
  transcribe(audio: Buffer, mime: string): Promise<string>;
}

const WHISPER_MODELS = ['ggml-base.en.bin', 'ggml-small.en.bin', 'ggml-base.bin', 'ggml-small.bin', 'ggml-tiny.en.bin'];

/** A whisper.cpp model already on disk: config first, then the usual download folders. */
export function findWhisperModel(config?: Pick<KaizenConfig, 'voice'>, home = homedir()): string | undefined {
  const explicit = config?.voice?.whisperModel;
  if (explicit) return existsSync(explicit) ? explicit : undefined;
  const dirs = [join(home, '.cache', 'whisper'), join(home, '.kaizen', 'models'), '/opt/homebrew/share/whisper-cpp', '/usr/local/share/whisper-cpp'];
  for (const d of dirs) for (const m of WHISPER_MODELS) if (existsSync(join(d, m))) return join(d, m);
  return undefined;
}

/**
 * Pick a transcriber: an OpenAI-compatible endpoint if configured (`voice.sttEndpoint`,
 * key in the env var `voice.apiKeyEnv`), else local whisper.cpp with ffmpeg. None means the
 * page falls back to the browser's own recognition or to the person's dictation tool.
 */
type Recognizer = (samples: Float32Array) => Promise<{ text: string }>;
let localRecognizer: Promise<Recognizer> | undefined;
const transformers = '@huggingface/transformers';

// Measure individual 20 ms frames so long pauses never dilute a quiet word.
// Whisper tiny.en can turn even a near-silent noise floor into "you".
function hasAudibleFrame(samples: Float32Array): boolean {
  const frame = 320; // FFmpeg produces mono 16 kHz PCM.
  const minPower = 1e-7; // -70 dBFS
  for (let offset = 0; offset < samples.length; offset += frame) {
    const end = Math.min(offset + frame, samples.length);
    let energy = 0;
    for (let i = offset; i < end; i++) energy += samples[i]! ** 2;
    if (energy >= minPower * (end - offset)) return true;
  }
  return false;
}

async function recognizeLocal(wav: string): Promise<string> {
  const bytes = await readFile(wav);
  const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  if (!hasAudibleFrame(samples)) return '';
  localRecognizer ??= import(transformers).then(({ pipeline }) =>
    pipeline('automatic-speech-recognition', 'onnx-community/whisper-tiny.en', { dtype: 'q8', device: 'cpu' })
  ).catch((error) => { localRecognizer = undefined; throw error; });
  const recognize = await localRecognizer;
  const result = await recognize(samples);
  return result.text.replace(/\[BLANK_AUDIO\]/gi, ' ').replace(/\s+/g, ' ').trim();
}

export async function pickTranscriber(config?: Pick<KaizenConfig, 'voice'>): Promise<Transcriber | undefined> {
  const v = config?.voice;
  if (v?.sttEndpoint) {
    const url = `${v.sttEndpoint.replace(/\/$/, '')}/audio/transcriptions`;
    const key = v.apiKeyEnv ? process.env[v.apiKeyEnv] : undefined;
    return {
      kind: 'endpoint',
      label: v.sttModel ?? 'whisper-1',
      async transcribe(audio, mime) {
        const form = new FormData();
        form.append('model', v.sttModel ?? 'whisper-1');
        form.append('file', new Blob([new Uint8Array(audio)], { type: mime }), `speech.${extFor(mime)}`);
        const res = await fetch(url, { method: 'POST', body: form, headers: key ? { authorization: `Bearer ${key}` } : {} });
        if (!res.ok) throw new Error(`transcription endpoint answered ${res.status}`);
        return String(((await res.json()) as { text?: string }).text ?? '').trim();
      },
    };
  }
  const [whisper, ffmpeg] = await Promise.all([(async () => (await which('whisper-cli')) ?? (await which('whisper-cpp')))(), which('ffmpeg')]);
  const model = findWhisperModel(config);
  if (!ffmpeg) return undefined;
  const bundled = !whisper || !model;
  if (bundled) {
    if (config?.voice?.whisperModel || process.env.NOCTIS_EXPERIMENTAL_CALLS !== '1') return undefined;
    try { import.meta.resolve(transformers); } catch { return undefined; }
  }
  return {
    kind: 'whisper',
    label: bundled ? 'Whisper tiny.en (local)' : `whisper.cpp (${model!.split('/').pop()})`,
    async transcribe(audio, mime) {
      const dir = await mkdtemp(join(tmpdir(), 'kaizen-voice-'));
      try {
        const input = join(dir, `in.${extFor(mime)}`);
        const wav = join(dir, bundled ? 'decoded.f32' : 'decoded.wav');
        await writeFile(input, audio);
        const conv = await capture(ffmpeg, ['-y', '-loglevel', 'error', '-i', input, '-ar', '16000', '-ac', '1', ...(bundled ? ['-t', '30', '-f', 'f32le'] : []), wav], { timeoutMs: 60_000 });
        if (conv.code !== 0) throw new Error(`ffmpeg could not read the recording: ${conv.stderr.split('\n')[0]}`);
        if (!whisper || !model) return await recognizeLocal(wav);
        const out = await capture(whisper, ['-m', model, '-f', wav, '-nt', '-np', '-otxt', '-of', join(dir, 'out')], { timeoutMs: 120_000 });
        if (out.code !== 0) throw new Error(`whisper failed: ${out.stderr.split('\n').filter(Boolean).at(-1) ?? out.code}`);
        const txt = existsSync(join(dir, 'out.txt')) ? await readFile(join(dir, 'out.txt'), 'utf8') : out.stdout;
        return txt.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

function extFor(mime: string): string {
  if (/webm/.test(mime)) return 'webm';
  if (/ogg/.test(mime)) return 'ogg';
  if (/mp4|m4a|aac/.test(mime)) return 'm4a';
  if (/mpeg|mp3/.test(mime)) return 'mp3';
  return 'wav';
}
