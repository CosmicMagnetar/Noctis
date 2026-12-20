// Speech out for voice calls: a human-sounding voice per character, with some emotion where the
// engine can carry it. Local first: Chatterbox when a server is reachable (emotion exaggeration),
// then Kokoro (in-process with kokoro-js, or a Kokoro-FastAPI server). Hosted engines (ElevenLabs,
// Hume Octave, OpenAI) only when the person picked one with ELLERY_TTS and its key variable is set.
// Keys are read from the environment by name and never stored, logged or echoed. With no engine,
// the browser's own speechSynthesis speaks instead.

export type EngineId = 'qwen-tts' | 'chatterbox' | 'kokoro' | 'elevenlabs' | 'hume' | 'openai';
export type Emotion = 'neutral' | 'calm' | 'happy' | 'excited' | 'worried' | 'sad';
export const EMOTIONS: readonly Emotion[] = ['neutral', 'calm', 'happy', 'excited', 'worried', 'sad'];
export const ENGINES: readonly EngineId[] = ['qwen-tts', 'chatterbox', 'kokoro', 'elevenlabs', 'hume', 'openai'];
export const HOSTED: Record<'elevenlabs' | 'hume' | 'openai', string> = { elevenlabs: 'ELEVENLABS_API_KEY', hume: 'HUME_API_KEY', openai: 'OPENAI_API_KEY' };
export const MAX_TTS_TEXT = 1000;

/** A character's voice on every engine: one person, whichever engine speaks. */
export interface Persona {
  gender: 'female' | 'male';
  /** 1 is normal pace. */
  speed: number;
  /** How it sounds, for engines that take a description (Hume, OpenAI). */
  style: string;
  kokoro: string;
  openai: string;
  elevenlabs: string;
}

export const PERSONAS: Record<string, Persona> = {
  kai: { gender: 'male', speed: 1.05, style: 'a friendly, upbeat young manager; warm and quick', kokoro: 'am_michael', openai: 'ash', elevenlabs: 'TxGEqnHWrfWFTfGW9XQd' },
  claude: { gender: 'female', speed: 0.97, style: 'a thoughtful, warm woman; gentle and clear', kokoro: 'af_heart', openai: 'coral', elevenlabs: '21m00Tcm4TlvDq8ikWAM' },
  codex: { gender: 'male', speed: 1.0, style: 'a calm, low-voiced British engineer; dry and precise', kokoro: 'bm_george', openai: 'onyx', elevenlabs: 'pNInz6obpgDQGcFmaJgB' },
  opencode: { gender: 'female', speed: 1.08, style: 'a bright, energetic young woman; quick and cheerful', kokoro: 'af_bella', openai: 'nova', elevenlabs: 'MF3mGyEYCl7XYWbV9V5O' },
  hermes: { gender: 'male', speed: 1.12, style: 'a fast-talking, playful courier; light and lively', kokoro: 'am_puck', openai: 'echo', elevenlabs: 'ErXwobaYiN019PkySvjV' },
  gemini: { gender: 'female', speed: 1.02, style: 'a crisp, curious British woman; light and precise', kokoro: 'bf_emma', openai: 'shimmer', elevenlabs: 'AZnzlk1XvdvUeBnXmlld' },
  aider: { gender: 'male', speed: 0.95, style: 'a steady, deep-voiced older craftsman; patient', kokoro: 'am_fenrir', openai: 'sage', elevenlabs: 'VR6AewLTigWG4xSOukaG' },
  goose: { gender: 'female', speed: 1.0, style: 'a relaxed, soft-spoken woman; easygoing', kokoro: 'af_nicole', openai: 'ballad', elevenlabs: 'EXAVITQu4vr4xnJCtnHY' },
  qwen: { gender: 'female', speed: 1.04, style: 'a composed, friendly woman; measured and kind', kokoro: 'bf_isabella', openai: 'alloy', elevenlabs: 'XB0fDUnXU5powFXDhCwa' },
  other: { gender: 'male', speed: 0.96, style: 'a gentle, mellow storyteller; unhurried', kokoro: 'bm_fable', openai: 'fable', elevenlabs: 'yoZ06aMxZJJ28mfd3POQ' },
};

export function personaFor(voice: string): Persona {
  return PERSONAS[voice] ?? PERSONAS.other!;
}

/** The feeling to say a line with, from what was said and how the work stands. */
export function emotionFor(text: string, status = ''): Emotion {
  const s = status.toLowerCase();
  const t = text.toLowerCase();
  if (/fail|stuck|block|error|denied/.test(s) || /\b(sorry|stuck|can't|cannot|failed|failing|broke|error|blocked|problem)\b/.test(t)) return 'worried';
  if (/\b(sad|disappointed|unfortunately|lost|let you down)\b/.test(t)) return 'sad';
  if (/pass|done|merged|complete/.test(s) || /\b(passed|passes|done|finished|works|great|nice|merged|shipped)\b/.test(t)) return 'happy';
  if (/!/.test(t) && t.length < 120) return 'excited';
  return 'calm';
}

// How much each engine leans into the feeling.
const EXAGGERATION: Record<Emotion, number> = { neutral: 0.5, calm: 0.35, happy: 0.7, excited: 0.85, worried: 0.6, sad: 0.55 };
const STABILITY: Record<Emotion, number> = { neutral: 0.5, calm: 0.6, happy: 0.35, excited: 0.25, worried: 0.35, sad: 0.45 };
const PACE: Record<Emotion, number> = { neutral: 1, calm: 0.97, happy: 1.04, excited: 1.08, worried: 0.96, sad: 0.92 };
const MOOD: Record<Emotion, string> = {
  neutral: 'Speak naturally.',
  calm: 'Speak calmly and clearly, explaining.',
  happy: 'Sound pleased and warm, smiling a little.',
  excited: 'Sound excited and bright.',
  worried: 'Sound a little worried and careful, but steady.',
  sad: 'Sound soft and a little let down.',
};

export const DEFAULT_KAI_VOICE = { voice: '', speed: 1 };
export function parseKaiVoice(raw: unknown): typeof DEFAULT_KAI_VOICE | undefined {
  if (!raw || typeof raw !== 'object') return;
  const { voice, speed } = raw as Partial<typeof DEFAULT_KAI_VOICE>;
  if (typeof voice !== 'string' || voice.length > 256 || /[\u0000-\u001f\u007f]/.test(voice)
    || typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0.8 || speed > 1.2) return;
  return { voice, speed: Math.round(speed * 100) / 100 };
}

export interface SpeakRequest { text: string; voice: string; emotion: Emotion }
export interface Audio { audio: Buffer; type: string; engine: EngineId }
export interface EngineInfo { id: EngineId; label: string; local: boolean; available: boolean; emotion: boolean; keyEnv?: string; note?: string }

type Fetch = typeof fetch;
export interface TtsDeps {
  env?: NodeJS.ProcessEnv;
  fetch?: Fetch;
  /** Whether an optional package can be loaded (kokoro-js). */
  hasModule?: (name: string) => boolean;
  /** Load an optional package. */
  load?: (name: string) => Promise<any>;
}

function hasModule(name: string): boolean {
  try {
    import.meta.resolve(name);
    return true;
  } catch {
    return false;
  }
}

async function reachable(f: Fetch, url: string): Promise<boolean> {
  try {
    const r = await f(url, { signal: AbortSignal.timeout(700) });
    return r.status < 500;
  } catch {
    return false;
  }
}

const base = (u: string) => u.replace(/\/+$/, '');
export const chatterboxUrl = (env: NodeJS.ProcessEnv) => base(env.CHATTERBOX_URL || 'http://127.0.0.1:4123');
export const kokoroUrl = (env: NodeJS.ProcessEnv) => base(env.KOKORO_URL || 'http://127.0.0.1:8880');

const QWEN_MODEL = 'Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign';

function qwenVoiceUrl(env: NodeJS.ProcessEnv): string | undefined {
  if (!env.QWEN_TTS_URL) return;
  try {
    const url = new URL(env.QWEN_TTS_URL);
    if (['http:', 'https:'].includes(url.protocol)
      && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      && !url.username && !url.password && !url.search && !url.hash) return base(url.href);
  } catch { /* a bad optional endpoint leaves the other local voices available */ }
}

async function qwenReady(f: typeof fetch, url?: string): Promise<boolean> {
  if (!url) return false;
  try {
    const response = await f(`${url}/v1/models`, { signal: AbortSignal.timeout(800), redirect: 'error' });
    if (!response.ok) return false;
    const { data } = await response.json();
    return Array.isArray(data) && data.some((model) => model?.id === QWEN_MODEL);
  } catch { return false; }
}

let cache: { at: number; key: string; list: EngineInfo[] } | undefined;

/** Which engines can speak right now. Probes local servers briefly; cached for a minute. */
export async function detectEngines(deps: TtsDeps = {}): Promise<EngineInfo[]> {
  const env = deps.env ?? process.env;
  const f = deps.fetch ?? fetch;
  const has = deps.hasModule ?? hasModule;
  const key = [env.NOCTIS_KOKORO_JS, env.QWEN_TTS_URL, env.CHATTERBOX_URL, env.KOKORO_URL, ...Object.values(HOSTED).map((k) => Boolean(env[k]))].join('|');
  if (!deps.fetch && cache && cache.key === key && Date.now() - cache.at < 60_000) return cache.list;
  const qwenUrl = qwenVoiceUrl(env);
  const [chatter, kokoroServer, qwen] = await Promise.all([reachable(f, `${chatterboxUrl(env)}/health`), reachable(f, `${kokoroUrl(env)}/v1/models`), qwenReady(f, qwenUrl)]);
  const kokoroJs = env.NOCTIS_KOKORO_JS !== '0' && has('kokoro-js');
  const list: EngineInfo[] = [
    { id: 'qwen-tts', label: 'Qwen3-TTS VoiceDesign (local, expressive)', local: true, available: qwen, emotion: true, note: qwen ? qwenUrl : 'Run Qwen3-TTS VoiceDesign in vLLM-Omni and set QWEN_TTS_URL to its local address.' },
    { id: 'chatterbox', label: 'Chatterbox (local, emotion)', local: true, available: chatter, emotion: true, note: chatter ? chatterboxUrl(env) : 'start a Chatterbox TTS server, or set CHATTERBOX_URL' },
    { id: 'kokoro', label: 'Kokoro 82M (local)', local: true, available: kokoroServer || kokoroJs, emotion: false, note: kokoroServer ? kokoroUrl(env) : kokoroJs ? 'kokoro-js' : 'npm i kokoro-js in Noctis\'s folder, or run Kokoro-FastAPI (KOKORO_URL)' },
    { id: 'elevenlabs', label: 'ElevenLabs', local: false, available: Boolean(env[HOSTED.elevenlabs]), emotion: true, keyEnv: HOSTED.elevenlabs },
    { id: 'hume', label: 'Hume Octave', local: false, available: Boolean(env[HOSTED.hume]), emotion: true, keyEnv: HOSTED.hume },
    { id: 'openai', label: 'OpenAI TTS', local: false, available: Boolean(env[HOSTED.openai]), emotion: true, keyEnv: HOSTED.openai },
  ];
  if (!deps.fetch) cache = { at: Date.now(), key, list };
  return list;
}

/**
 * The engines to try, best first. Hosted engines only when picked (and keyed); a picked local
 * engine goes first. Local engines follow as fallbacks. Empty: the browser speaks.
 */
export function engineOrder(picked: string | undefined, engines: EngineInfo[]): EngineId[] {
  if (picked === 'browser') return [];
  const ok = new Set(engines.filter((e) => e.available).map((e) => e.id));
  const local: EngineId[] = (['qwen-tts', 'chatterbox', 'kokoro'] as const).filter((id) => ok.has(id));
  const want = ENGINES.find((e) => e === picked?.trim().toLowerCase());
  if (!want || !ok.has(want)) return local;
  return [want, ...local.filter((id) => id !== want)];
}

/** Errors never carry upstream text, which could quote a key back. */
class TtsError extends Error {}
async function audioOf(r: Response, engine: EngineId, fallbackType: string): Promise<Audio> {
  if (!r.ok) throw new TtsError(`${engine} answered ${r.status}`);
  const audio = Buffer.from(await r.arrayBuffer());
  if (!audio.length) throw new TtsError(`${engine} sent no audio`);
  const type = (r.headers.get('content-type') || fallbackType).split(';')[0]!;
  return { audio, type: type.startsWith('audio/') ? type : fallbackType, engine };
}

// Small rate changes shape a phrase without switching speakers. Leave room for breaths.
export function shapePhrase(samples: Float32Array, rate: number, request: SpeakRequest): Float32Array {
  const first = samples.findIndex((v) => Math.abs(v) > 0.006);
  if (first < 0) return samples;
  let end = samples.length - 1;
  while (end > first && Math.abs(samples[end]!) < 0.006) end--;
  const start = Math.max(0, first - Math.round(rate * 0.06));
  const stop = Math.min(samples.length, end + Math.round(rate * 0.14));
  const lift = { happy: 0.055, excited: 0.075, calm: 0.012, neutral: 0, worried: -0.018, sad: -0.035 }[request.emotion];
  const finish = /[?？]$/.test(request.text.trim()) ? 0.055 : -0.025;
  const result = new Float32Array(Math.ceil((stop - start) * 1.12));
  let length = 0;
  for (let pos = start; pos < stop - 1;) {
    const index = Math.floor(pos);
    const mix = pos - index;
    result[length++] = samples[index]! * (1 - mix) + samples[index + 1]! * mix;
    const progress = Math.min(1, Math.max(0, (pos - first) / Math.max(1, end - first)));
    pos += 1 + lift * Math.sin(Math.PI * progress) + finish * Math.max(0, (progress - 0.78) / 0.22);
  }
  // A phrase cut mid-wave can click where it meets silence or the next phrase.
  const fade = Math.min(Math.round(rate * 0.003), Math.floor(length / 2));
  for (let i = 0; i < fade; i++) {
    const gain = i / fade;
    result[i] = result[i]! * gain;
    result[length - 1 - i] = result[length - 1 - i]! * gain;
  }
  return result.subarray(0, length);
}

let kokoroModel: Promise<any> | undefined;

async function speakWith(id: EngineId, q: SpeakRequest, deps: TtsDeps, signal?: AbortSignal): Promise<Audio> {
  const env = deps.env ?? process.env;
  const f = deps.fetch ?? fetch;
  const p = personaFor(q.voice);
  const json = (body: unknown, headers: Record<string, string> = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  switch (id) {
    case 'qwen-tts': {
      const url = qwenVoiceUrl(env);
      if (!url) throw new TtsError('Qwen3-TTS needs a local endpoint');
      const body = {
        model: QWEN_MODEL, input: q.text, task_type: 'VoiceDesign', response_format: 'wav',
        instructions: `Voice: ${p.style}. Converse with natural phrasing and pauses. ${MOOD[q.emotion]}`,
      };
      const response = await f(`${url}/v1/audio/speech`, { ...json(body), redirect: 'error' });
      return audioOf(response, id, 'audio/wav');
    }
    case 'chatterbox': {
      const r = await f(`${chatterboxUrl(env)}/v1/audio/speech`, json({ input: q.text, voice: p.gender, exaggeration: EXAGGERATION[q.emotion], cfg_weight: q.emotion === 'excited' ? 0.3 : 0.5, temperature: 0.8 }));
      return audioOf(r, id, 'audio/wav');
    }
    case 'kokoro': {
      const speed = Math.round(p.speed * PACE[q.emotion] * 100) / 100;
      if (await reachable(f, `${kokoroUrl(env)}/v1/models`)) {
        const r = await f(`${kokoroUrl(env)}/v1/audio/speech`, json({ model: 'kokoro', input: q.text, voice: p.kokoro, speed, response_format: 'mp3' }));
        return audioOf(r, id, 'audio/mpeg');
      }
      if (env.NOCTIS_KOKORO_JS === '0') throw new TtsError('In-process Kokoro disabled');
      const load = deps.load ?? ((n: string) => import(n));
      kokoroModel ??= load('kokoro-js').then((m) => m.KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'q8', device: 'cpu' }));
      const tts = await kokoroModel.catch((err) => { kokoroModel = undefined; throw err; });
      signal?.throwIfAborted();
      const out = await tts.generate(q.text, { voice: p.kokoro, speed });
      signal?.throwIfAborted();
      if (out.audio instanceof Float32Array) out.audio = shapePhrase(out.audio, out.sampling_rate, q);
      return { audio: Buffer.from(out.toWav()), type: 'audio/wav', engine: id };
    }
    case 'elevenlabs': {
      const key = env[HOSTED.elevenlabs];
      if (!key) throw new TtsError('elevenlabs has no key');
      const url = `https://api.elevenlabs.io/v1/text-to-speech/${p.elevenlabs}?output_format=mp3_44100_128`;
      const headers = { 'xi-api-key': key, accept: 'audio/mpeg' };
      const tag = { neutral: '', calm: '', happy: '[warmly] ', excited: '[excited] ', worried: '[gently] ', sad: '[softly] ' }[q.emotion];
      let r = await f(url, json({ text: tag + q.text, model_id: 'eleven_v4_turbo' }, headers));
      // Older accounts or voices may only have Flash. Keep the voice and avoid echoing upstream errors.
      if ([400, 404, 422].includes(r.status)) {
        await r.body?.cancel();
        r = await f(url, json({ text: q.text, model_id: 'eleven_flash_v2_5', voice_settings: { stability: STABILITY[q.emotion], similarity_boost: 0.75, style: 1 - STABILITY[q.emotion], speed: p.speed } }, headers));
      }
      return audioOf(r, id, 'audio/mpeg');
    }
    case 'hume': {
      const key = env[HOSTED.hume];
      if (!key) throw new TtsError('hume has no key');
      const r = await f('https://api.hume.ai/v0/tts/file', json({ utterances: [{ text: q.text, description: `${p.style}. ${MOOD[q.emotion]}`, speed: p.speed }], format: { type: 'mp3' } }, { 'x-hume-api-key': key }));
      return audioOf(r, id, 'audio/mpeg');
    }
    case 'openai': {
      const key = env[HOSTED.openai];
      if (!key) throw new TtsError('openai has no key');
      const r = await f('https://api.openai.com/v1/audio/speech', json({ model: 'gpt-4o-mini-tts', voice: p.openai, input: q.text, instructions: `Voice: ${p.style}. ${MOOD[q.emotion]}`, response_format: 'mp3', speed: p.speed }, { authorization: `Bearer ${key}` }));
      return audioOf(r, id, 'audio/mpeg');
    }
  }
}

/** Speak a line with the first engine in the order that works; undefined if none could. */
export async function synthesize(q: SpeakRequest, order: EngineId[], deps: TtsDeps = {}, signal?: AbortSignal): Promise<Audio | undefined> {
  for (const id of order) {
    if (signal?.aborted) return undefined;
    try {
      return await speakWith(id, q, deps, signal);
    } catch {
      // Next engine. The reason is not passed on: upstream text can quote a key.
    }
  }
  return undefined;
}

/** Checks a request body. A string is the reason it is refused. */
export function parseSpeak(body: any): SpeakRequest | string {
  if (!body || typeof body !== 'object') return 'Send JSON.';
  if (typeof body.text !== 'string') return 'text must be a string.';
  const text = body.text.replace(/[*_#>`|]/g, '').replace(/\s+/g, ' ').trim();
  if (!text) return 'Nothing to say.';
  if (text.length > MAX_TTS_TEXT) return `Too long: at most ${MAX_TTS_TEXT} characters per line.`;
  const voice = String(body.voice ?? 'other').toLowerCase();
  if (!/^[a-z]{1,20}$/.test(voice)) return 'Unknown voice.';
  const e = body.emotion == null ? emotionFor(text, String(body.status ?? '').slice(0, 40)) : String(body.emotion);
  if (!(EMOTIONS as readonly string[]).includes(e)) return 'Unknown emotion.';
  return { text, voice: PERSONAS[voice] ? voice : 'other', emotion: e as Emotion };
}
