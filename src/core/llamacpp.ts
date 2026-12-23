import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { spawnSpec, which } from './exec.js';

/**
 * llama.cpp as a first-class local backend. Noctis finds GGUF models on disk (including the ones
 * Ollama, LM Studio and llama.cpp's own -hf cache already downloaded), reads their headers without
 * loading them, and can start, health-check and stop `llama-server`, whose OpenAI-compatible API the
 * rest of Noctis already speaks. Works the same on macOS, Linux and Windows: no shell is involved.
 */

export interface GgufInfo {
  path: string;
  /** A short name: Ollama's name:tag, or the file name without .gguf. */
  name: string;
  bytes: number;
  source: 'dir' | 'ollama' | 'lmstudio' | 'hf' | 'llama.cpp';
  /** From the header, when it could be read. */
  arch?: string;
  title?: string;
  sizeLabel?: string;
  contextLength?: number;
  quant?: string;
  /** A vision projector, not a chat model on its own. */
  projector?: boolean;
}

const MAGIC = 0x46554747; // "GGUF" little-endian

/** GGUF file_type ids for the quantisations people actually use. */
const FILE_TYPES: Record<number, string> = { 0: 'F32', 1: 'F16', 2: 'Q4_0', 3: 'Q4_1', 7: 'Q8_0', 8: 'Q5_0', 9: 'Q5_1', 10: 'Q2_K', 11: 'Q3_K_S', 12: 'Q3_K_M', 13: 'Q3_K_L', 14: 'Q4_K_S', 15: 'Q4_K_M', 16: 'Q5_K_S', 17: 'Q5_K_M', 18: 'Q6_K', 19: 'IQ2_XXS', 20: 'IQ2_XS', 23: 'IQ3_XXS', 25: 'IQ4_NL', 28: 'IQ4_XS', 32: 'BF16' };

/**
 * Read the metadata at the start of a GGUF file. Only the first few MB are read; big arrays (the
 * tokenizer) are skipped over. Returns undefined for anything that is not GGUF v2 or v3.
 */
export async function readGgufHeader(path: string, maxBytes = 16 * 2 ** 20): Promise<Record<string, string | number | boolean> | undefined> {
  const fh = await open(path, 'r');
  try {
    const size = (await fh.stat()).size;
    const buf = Buffer.alloc(Math.min(size, maxBytes));
    await fh.read(buf, 0, buf.length, 0);
    if (buf.length < 24 || buf.readUInt32LE(0) !== MAGIC) return undefined;
    const version = buf.readUInt32LE(4);
    if (version < 2 || version > 3) return undefined;
    let o = 8 + 8; // magic, version, tensor count
    const kvCount = Number(buf.readBigUInt64LE(o));
    o += 8;
    const out: Record<string, string | number | boolean> = {};
    const need = (n: number) => { if (o + n > buf.length) throw new RangeError('header longer than read'); };
    const str = (): string => { need(8); const n = Number(buf.readBigUInt64LE(o)); o += 8; need(n); const s = buf.toString('utf8', o, o + n); o += n; return s; };
    const SIZES: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
    const value = (type: number): string | number | boolean | undefined => {
      switch (type) {
        case 0: need(1); return buf.readUInt8(o++);
        case 1: need(1); return buf.readInt8(o++);
        case 2: need(2); o += 2; return buf.readUInt16LE(o - 2);
        case 3: need(2); o += 2; return buf.readInt16LE(o - 2);
        case 4: need(4); o += 4; return buf.readUInt32LE(o - 4);
        case 5: need(4); o += 4; return buf.readInt32LE(o - 4);
        case 6: need(4); o += 4; return buf.readFloatLE(o - 4);
        case 7: need(1); return buf.readUInt8(o++) !== 0;
        case 8: return str();
        case 9: {
          need(12);
          const t = buf.readUInt32LE(o);
          const n = Number(buf.readBigUInt64LE(o + 4));
          o += 12;
          if (SIZES[t] !== undefined) { need(SIZES[t]! * n); o += SIZES[t]! * n; } else for (let i = 0; i < n; i++) value(t);
          return undefined;
        }
        case 10: need(8); o += 8; return Number(buf.readBigUInt64LE(o - 8));
        case 11: need(8); o += 8; return Number(buf.readBigInt64LE(o - 8));
        case 12: need(8); o += 8; return buf.readDoubleLE(o - 8);
        default: throw new RangeError(`unknown GGUF type ${type}`);
      }
    };
    try {
      for (let i = 0; i < kvCount; i++) {
        const key = str();
        need(4);
        const type = buf.readUInt32LE(o);
        o += 4;
        const v = value(type);
        if (v !== undefined) out[key] = v;
      }
    } catch (err) {
      if (!(err instanceof RangeError)) throw err; // a cut-off read keeps what it found
    }
    return out;
  } finally {
    await fh.close();
  }
}

export function quantFromName(file: string): string | undefined {
  return file.match(/(?:^|[-_.])((?:I?Q\d(?:_[A-Z0-9]+)*)|F16|F32|BF16)(?=[-_.]|\.gguf$)/i)?.[1]?.toUpperCase();
}

/** Places GGUF files usually live, per platform. Missing folders are skipped. */
export function defaultGgufDirs(env = process.env, platform = process.platform, home = homedir()): Array<{ dir: string; source: GgufInfo['source'] }> {
  const dirs: Array<{ dir: string; source: GgufInfo['source'] }> = [];
  for (const d of (env.KAIZEN_GGUF_DIRS ?? '').split(/[;,]/).map((s) => s.trim()).filter(Boolean)) dirs.push({ dir: d, source: 'dir' });
  if (env.LLAMA_CACHE) dirs.push({ dir: env.LLAMA_CACHE, source: 'llama.cpp' });
  const local = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  dirs.push({ dir: platform === 'darwin' ? join(home, 'Library', 'Caches', 'llama.cpp') : platform === 'win32' ? join(local, 'llama.cpp') : join(env.XDG_CACHE_HOME ?? join(home, '.cache'), 'llama.cpp'), source: 'llama.cpp' });
  dirs.push({ dir: join(home, 'models'), source: 'dir' });
  dirs.push({ dir: join(home, '.lmstudio', 'models'), source: 'lmstudio' }, { dir: join(home, '.cache', 'lm-studio', 'models'), source: 'lmstudio' });
  dirs.push({ dir: env.HF_HUB_CACHE ?? join(env.HF_HOME ?? join(home, '.cache', 'huggingface'), 'hub'), source: 'hf' });
  return dirs;
}

export const ollamaModelsDir = (env = process.env, home = homedir()) => env.OLLAMA_MODELS || join(home, '.ollama', 'models');

async function walk(dir: string, depth: number, out: string[]): Promise<void> {
  if (depth < 0) return;
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory() && !e.name.startsWith('.')) await walk(full, depth - 1, out);
    // HF hub snapshots are symlinks into blobs/.
    else if ((e.isFile() || e.isSymbolicLink()) && /\.gguf$/i.test(e.name)) out.push(full);
  }
}

/** Ollama keeps GGUF weights as content-addressed blobs; its manifests name them. */
async function ollamaGgufs(root: string): Promise<GgufInfo[]> {
  const manifests = join(root, 'manifests');
  const files: string[] = [];
  const collect = async (dir: string, depth: number) => {
    if (depth < 0) return;
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) (e.isDirectory() ? await collect(join(dir, e.name), depth - 1) : files.push(join(dir, e.name)));
  };
  await collect(manifests, 4);
  const out: GgufInfo[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    try {
      const m = JSON.parse(await readFile(f, 'utf8')) as { layers?: Array<{ mediaType: string; digest: string; size: number }> };
      const layer = m.layers?.find((l) => l.mediaType === 'application/vnd.ollama.image.model');
      if (!layer) continue; // cloud models have no weights here
      const blob = join(root, 'blobs', layer.digest.replace(':', '-'));
      if (seen.has(blob) || !existsSync(blob)) continue;
      seen.add(blob);
      const parts = f.slice(manifests.length + 1).split(/[\\/]/);
      const tag = parts.at(-1)!;
      const model = parts.at(-2)!;
      const ns = parts.at(-3);
      out.push({ path: blob, name: `${ns && ns !== 'library' ? `${ns}/` : ''}${model}:${tag}`, bytes: layer.size, source: 'ollama' });
    } catch { /* not a manifest */ }
  }
  return out;
}

/** Every GGUF model on this machine, with its header read where possible. Largest-first within a source is not assumed: sorted by name. */
export async function findGgufs(opts: { dirs?: Array<{ dir: string; source: GgufInfo['source'] }>; ollama?: string | false; headers?: boolean } = {}): Promise<GgufInfo[]> {
  const found: GgufInfo[] = [];
  const seen = new Set<string>();
  for (const { dir, source } of opts.dirs ?? defaultGgufDirs()) {
    const files: string[] = [];
    await walk(dir, 6, files);
    for (const path of files) {
      if (seen.has(path)) continue;
      seen.add(path);
      const s = await stat(path).catch(() => undefined);
      if (!s?.isFile()) continue;
      const file = basename(path);
      found.push({ path, name: file.replace(/\.gguf$/i, ''), bytes: s.size, source, quant: quantFromName(file), projector: /mmproj/i.test(file) });
    }
  }
  if (opts.ollama !== false) found.push(...(await ollamaGgufs(opts.ollama ?? ollamaModelsDir())));
  if (opts.headers !== false) {
    for (const g of found) {
      const h = await readGgufHeader(g.path).catch(() => undefined);
      if (!h) continue;
      const arch = typeof h['general.architecture'] === 'string' ? h['general.architecture'] : undefined;
      g.arch = arch;
      if (typeof h['general.name'] === 'string') g.title = h['general.name'];
      if (typeof h['general.size_label'] === 'string') g.sizeLabel = h['general.size_label'];
      if (arch && typeof h[`${arch}.context_length`] === 'number') g.contextLength = h[`${arch}.context_length`] as number;
      if (typeof h['general.file_type'] === 'number') g.quant ??= FILE_TYPES[h['general.file_type']];
      if (arch === 'clip' || h['general.type'] === 'mmproj') g.projector = true;
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

/** Pick a model by exact path, exact name, or a unique substring of its name. */
export function pickGguf(all: GgufInfo[], want: string): GgufInfo | undefined {
  const chat = all.filter((g) => !g.projector);
  const exact = chat.find((g) => g.path === want || g.name === want);
  if (exact) return exact;
  const hits = chat.filter((g) => g.name.toLowerCase().includes(want.toLowerCase()));
  return hits.length === 1 ? hits[0] : undefined;
}

// ---- llama-server ----

/** The llama-server binary: config, then LLAMA_SERVER, then PATH. */
export async function llamaServerBin(configured?: string): Promise<string | undefined> {
  const want = configured || process.env.LLAMA_SERVER;
  if (want) return existsSync(want) ? want : which(want);
  return which('llama-server');
}

export async function freePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.once('error', fail).listen(0, host, () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => ok(port));
    });
  });
}

export interface LlamaServerOptions {
  model: string;
  /** Name the server reports in /v1/models; defaults to the file name. */
  alias?: string;
  bin?: string;
  /** Arguments before llama-server's own (e.g. a script when bin is node). */
  binArgs?: string[];
  host?: string;
  port?: number;
  ctx?: number;
  /** Layers on the GPU. Left to llama-server's default when unset. */
  gpuLayers?: number;
  /** Parallel slots, so self-consistency votes run at once. */
  parallel?: number;
  extraArgs?: string[];
  readyTimeoutMs?: number;
  onLog?: (line: string) => void;
}

export interface LlamaServer {
  url: string;
  alias: string;
  pid?: number;
  child: ChildProcess;
  stop(): Promise<void>;
}

export function llamaServerArgs(o: LlamaServerOptions & { port: number; alias: string }): string[] {
  return [
    '-m', o.model, '--host', o.host ?? '127.0.0.1', '--port', String(o.port), '--alias', o.alias,
    '-c', String(o.ctx ?? 8192),
    '--jinja', // the model's own chat template, which carries its tool-call format
    ...(o.parallel ? ['-np', String(o.parallel)] : []),
    ...(o.gpuLayers !== undefined ? ['-ngl', String(o.gpuLayers)] : []),
    ...(o.extraArgs ?? []),
  ];
}

/** Wait until /health answers 200 (it answers 503 while the model loads). */
export async function waitHealthy(base: string, timeoutMs: number, exited?: () => string | undefined): Promise<void> {
  const until = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < until) {
    const gone = exited?.();
    if (gone) throw new Error(`llama-server exited before it was ready: ${gone}`);
    try {
      const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2_000) });
      if (r.ok) return;
      last = `health ${r.status}`;
    } catch (err) {
      last = (err as Error).message;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`llama-server was not ready after ${Math.round(timeoutMs / 1000)}s (${last})`);
}

/** Start llama-server on a model and wait until it serves. The caller owns stop(). */
export async function startLlamaServer(o: LlamaServerOptions): Promise<LlamaServer> {
  const bin = await llamaServerBin(o.bin);
  if (!bin) throw new Error('llama-server was not found. Install llama.cpp (brew install llama.cpp, winget install llama.cpp, or a release from github.com/ggml-org/llama.cpp), or set LLAMA_SERVER to its path.');
  if (!existsSync(o.model)) throw new Error(`No model file at ${o.model}`);
  const host = o.host ?? '127.0.0.1';
  const port = o.port ?? (await freePort(host));
  const alias = o.alias ?? basename(o.model).replace(/\.gguf$/i, '');
  const spec = spawnSpec(bin, [...(o.binArgs ?? []), ...llamaServerArgs({ ...o, port, alias, host })]);
  const child = spawn(spec.file, spec.args, { ...spec.options, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const tail: string[] = [];
  const log = (d: Buffer) => {
    for (const line of d.toString('utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      tail.push(line);
      if (tail.length > 20) tail.shift();
      o.onLog?.(line);
    }
  };
  child.stdout?.on('data', log);
  child.stderr?.on('data', log);
  let exit: string | undefined;
  child.once('exit', (code, sig) => { exit = `code ${code ?? sig}${tail.length ? `; ${tail.slice(-3).join(' | ')}` : ''}`; });
  child.once('error', (err) => { exit = err.message; });
  const base = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`;
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const done = new Promise<void>((r) => child.once('exit', () => r()));
    child.kill(); // SIGTERM; TerminateProcess on Windows
    const t = setTimeout(() => child.kill('SIGKILL'), 5_000);
    await done;
    clearTimeout(t);
  };
  try {
    await waitHealthy(base, o.readyTimeoutMs ?? 120_000, () => exit);
  } catch (err) {
    await stop();
    throw err;
  }
  return { url: `${base}/v1`, alias, pid: child.pid, child, stop };
}

/** A running llama-server's model names, or undefined when nothing answers at that base URL (with or without /v1). */
export async function llamaModels(url: string, timeoutMs = 1_500): Promise<string[] | undefined> {
  const base = url.replace(/\/$/, '').replace(/\/v1$/, '');
  try {
    const r = await fetch(`${base}/v1/models`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return undefined;
    return (((await r.json()) as { data?: Array<{ id: string }> }).data ?? []).map((m) => m.id);
  } catch {
    return undefined;
  }
}
