import { spawn } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, rm, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { classify } from '../core/router.js';
import { McpClient, resultText, type McpTool } from '../core/mcpclient.js';
import { holdKey } from '../core/keys.js';
import { assertFree, difficulty, escalate, TIERS, type Tier, type TierModels } from '../core/tiers.js';
import { which } from '../core/exec.js';
import type { Usage } from '../core/types.js';
import { runVerify } from '../core/verify.js';
import { insideCwd } from './acp.js';
import { allMcp, allowedCommands, briefFor, commandAllowed, now, type Adapter, type AdapterResult, type RunOptions } from './types.js';

/**
 * Noctis's own coding agent: it needs an API key and nothing else installed. Any OpenAI-compatible
 * endpoint (OpenRouter by default). It reads, searches, edits and runs commands inside the run's
 * checkout only, and spends few tokens: the system prompt and tool list never change during a run
 * (so the provider's cache is reused), a file already read is not sent twice, and old tool output is
 * shortened once the model has moved on.
 */
export interface NativeSpec {
  id: string;
  name: string;
  endpoint: string;
  apiKeyEnv: string;
  models: TierModels;
  /**
   * A different OpenAI-compatible server per tier, e.g. light on a local llama-server and hard in the
   * cloud. A tier on this machine (localhost) needs no API key and counts as free.
   */
  endpoints?: Partial<Record<Tier, string>>;
  /** Refuse any model that is not free, and ask the provider for a price ceiling of zero. */
  freeOnly?: boolean;
  maxSteps?: number;
  maxTokens?: number;
}

interface Call { id: string; type: 'function'; function: { name: string; arguments: string } }
interface Msg { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | null; tool_calls?: Call[]; tool_call_id?: string }

const READ_LINES = 240;
const OUT_CHARS = 6000;
const KEEP_FULL = 6; // newest tool results sent whole; older ones are shortened
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'target', 'vendor', '.venv', '__pycache__', '.kaizen']);

const fn = (name: string, description: string, properties: Record<string, unknown>, required: string[]) => ({ type: 'function' as const, function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } });
const S = { type: 'string' };
const N = { type: 'integer' };
const READ_TOOLS = [
  fn('list', 'List files under a folder, skipping dependencies and build output.', { path: S }, []),
  fn('search', 'Find lines containing text (or a /regex/) in files. Returns path:line: text.', { query: S, path: S }, ['query']),
  fn('read', `Read a file, up to ${READ_LINES} lines from "start".`, { path: S, start: N, lines: N }, ['path']),
];
const WRITE_TOOLS = [
  fn('edit', 'Replace one exact piece of text in a file. "old" must appear exactly once.', { path: S, old: S, new: S }, ['path', 'old', 'new']),
  fn('write', 'Create a file, or replace a whole file. Prefer edit for existing files.', { path: S, content: S }, ['path', 'content']),
];
const RUN_TOOL = fn('run', 'Run one shell command in the checkout.', { command: S }, ['command']);

export function clip(text: string, max = OUT_CHARS): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.4);
  return `${text.slice(0, head)}\n… ${text.length - max} characters left out …\n${text.slice(-(max - head))}`;
}

/** Shorten all but the newest tool results. Earlier messages are otherwise left alone, so the cached prefix survives. */
export function trimOld(messages: Msg[], keep = KEEP_FULL): Msg[] {
  const tools = messages.map((m, i) => (m.role === 'tool' ? i : -1)).filter((i) => i >= 0);
  // Move the cut in steps: changing it every turn would break the cache every turn.
  const cut = Math.max(0, Math.floor((tools.length - keep) / keep) * keep);
  const old = new Set(tools.slice(0, cut));
  return messages.map((m, i) => (old.has(i) && (m.content?.length ?? 0) > 400 ? { ...m, content: `${m.content!.slice(0, 260)}\n… shortened; read again if needed` } : m));
}

/** A path the model gave, resolved inside the checkout. Never the git folder or Noctis's own state. */
export function safePath(cwd: string, p: string): string {
  const full = insideCwd(cwd, resolve(cwd, String(p ?? '.')));
  if (!full) throw new Error(`"${p}" is outside this checkout.`);
  // Follow links on the deepest part that exists, so a new file under a link into .git is caught too.
  let head = full;
  const rest: string[] = [];
  while (!existsSync(head) && dirname(head) !== head) { rest.unshift(basename(head)); head = dirname(head); }
  const rel = relative(realpathSync(cwd), join(realpathSync(head), ...rest));
  const first = rel.split(sep)[0]?.toLowerCase();
  if (first === '.git' || first === '.kaizen') throw new Error(`"${p}" is off limits.`);
  if (isEnvFile(full) || isEnvFile(rel)) throw new Error('Environment files are off limits: they hold secrets.');
  return full;
}

/** .env and friends, but not the examples people commit. */
const isEnvFile = (p: string) => /^\.env(\.(?!example$|sample$|template$).*)?$/i.test(basename(p));

/** Folders in the home directory a sandboxed command may not read. */
const HIDDEN = ['.ssh', '.aws', '.gnupg', '.kaizen', '.config/gh', '.netrc', '.npmrc', '.docker', 'Library/Keychains', 'Library/Application Support'];

const SECRET = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i;
export function cleanEnv(env = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !SECRET.test(k) && !k.startsWith('AWS_')));
}

/**
 * The Mac's own mktemp ignores TMPDIR and always uses the shared temporary folder, which the sandbox
 * blocks. This one, first on the PATH, points it at the command's own folder; a call that names
 * its file (mktemp ./x.XXXX) goes through as it is.
 */
const MKTEMP = `#!/bin/sh
named=
for a in "$@"; do
  case "$a" in
    -p*|--tmpdir*) exec /usr/bin/mktemp "$@" ;;
    -*t*) named=; break ;;
    -*) ;;
    *) named=1 ;;
  esac
done
[ -n "$named" ] && exec /usr/bin/mktemp "$@"
exec /usr/bin/mktemp -p "$TMPDIR" "$@"
`;

/** scratch: a temporary folder only this command can write to; the caller deletes it. */
type ShellSpec = { file: string; args: string[]; scratch?: string };

/** How a command runs under the shell policy, or why it may not. */
export async function shellPlan(command: string, opts: Pick<RunOptions, 'cwd' | 'shell' | 'verifyCommand'>, platform = process.platform): Promise<ShellSpec | { refused: string }> {
  const policy = opts.shell?.policy ?? 'sandboxed';
  const direct = platform === 'win32' ? { file: process.env.comspec ?? 'cmd.exe', args: ['/d', '/s', '/c', command] } : { file: '/bin/sh', args: ['-c', command] };
  const allowed = commandAllowed(command, allowedCommands(opts));
  if (policy === 'open') return direct;
  if (policy === 'sandboxed' && platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')) {
    const q = (s: string) => JSON.stringify(s);
    const home = homedir();
    const root = realpathSync(opts.cwd);
    const scratch = await mkdtemp(join(realpathSync(tmpdir()), 'noctis-shell-'));
    await mkdir(join(scratch, 'bin'));
    await writeFile(join(scratch, 'bin', 'mktemp'), MKTEMP, { mode: 0o755 });
    const hidden = HIDDEN.map((d) => `(subpath ${q(join(home, d))})`).join(' ');
    const profile = `(version 1)(allow default)(deny file-write*)(allow file-write* (subpath ${q(root)}) (subpath ${q(scratch)}) (literal "/dev/null") (literal "/dev/tty"))(deny file-write* (subpath ${q(join(root, '.git'))}))(deny file-read* ${hidden})(allow file-read* (subpath ${q(root)}))${opts.shell?.network ? '' : '(deny network*)'}`;
    return { file: '/usr/bin/sandbox-exec', scratch, args: ['-p', profile, '/bin/sh', '-c', command] };
  }
  if (policy === 'sandboxed' && platform === 'linux') {
    const bwrap = await which('bwrap');
    if (bwrap) return { file: bwrap, args: ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', ...HIDDEN.map((d) => join(homedir(), d)).filter((d) => existsSync(d) && statSync(d).isDirectory()).flatMap((d) => ['--tmpfs', d]), '--bind', opts.cwd, opts.cwd, ...(opts.shell?.network ? [] : ['--unshare-net']), '--die-with-parent', '/bin/sh', '-c', command] };
  }
  // No sandbox on this machine: only commands that were allowed by name.
  return allowed ? direct : { refused: `Not allowed here. Allowed: ${allowedCommands(opts).join(', ')}` };
}

function runCommand(spec: ShellSpec, cwd: string, signal?: AbortSignal, timeoutMs = 120_000): Promise<string> {
  return new Promise((done) => {
    const env = cleanEnv();
    if (spec.scratch) Object.assign(env, { TMPDIR: spec.scratch, TMP: spec.scratch, TEMP: spec.scratch, PATH: `${join(spec.scratch, 'bin')}:${env.PATH ?? '/usr/bin:/bin'}` });
    const child = spawn(spec.file, spec.args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let out = '';
    const add = (d: Buffer) => { if (out.length < 200_000) out += d.toString(); };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const kill = () => { try { process.platform === 'win32' ? child.kill() : process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ } };
    const timer = setTimeout(() => { out += '\n(stopped after 2 minutes)'; kill(); }, timeoutMs);
    signal?.addEventListener('abort', kill, { once: true });
    child.on('error', (e) => { clearTimeout(timer); done(`could not start: ${e.message}`); });
    child.on('close', (code) => { clearTimeout(timer); signal?.removeEventListener('abort', kill); done(`exit ${code}\n${out.trim()}`); });
  });
}

async function* walk(dir: string, depth = 8): AsyncGenerator<string> {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (SKIP.has(e.name) || isEnvFile(e.name) || e.isSymbolicLink()) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (depth > 0) yield* walk(p, depth - 1); } else if (e.isFile()) yield p;
  }
}

/** The file tools. `seen` remembers what the model has already been sent, by content. */
export class Workbench {
  private seen = new Map<string, { mtime: number; from: number; to: number; step: number }>();
  step = 0;
  changed = new Set<string>();
  constructor(readonly opts: RunOptions) {}

  /** Forget what was sent: a new model starts with an empty context. */
  forget(): void { this.seen.clear(); this.step = 0; }

  async call(name: string, a: Record<string, any>): Promise<string> {
    const { cwd } = this.opts;
    if (name === 'list') {
      const root = safePath(cwd, a.path ?? '.');
      const out: string[] = [];
      for await (const f of walk(root)) { out.push(relative(cwd, f)); if (out.length >= 300) { out.push('… more; list a subfolder'); break; } }
      return out.join('\n') || 'empty';
    }
    if (name === 'search') {
      const q = String(a.query ?? '');
      if (!q) throw new Error('query is empty');
      // A model-written regex runs on our thread: only short ones without nested repeats, on short lines.
      const m = q.match(/^\/(.{1,120})\/i?$/);
      if (m && /[+*}]\)?[+*{]|\([^)]*[+*|][^)]*\)[+*{]/.test(m[1]!)) throw new Error('that regex is too complex; search plain text');
      let test: (l: string) => boolean;
      try { const re = m ? new RegExp(m[1]!, q.endsWith('i') ? 'i' : '') : undefined; test = (l) => (re ? re.test(l.slice(0, 400)) : l.includes(q)); } catch { throw new Error('bad regex'); }
      const root = safePath(cwd, a.path ?? '.');
      const files = (await stat(root)).isFile() ? [root] : walk(root);
      const out: string[] = [];
      for await (const f of files) {
        if ((await stat(f)).size > 400_000) continue;
        const text = await readFile(f, 'utf8');
        if (text.includes('\u0000')) continue;
        text.split('\n').forEach((l, i) => { if (out.length < 60 && test(l)) out.push(`${relative(cwd, f)}:${i + 1}: ${l.trim().slice(0, 180)}`); });
        if (out.length >= 60) { out.push('… more; narrow the search'); break; }
      }
      return out.join('\n') || 'no matches';
    }
    if (name === 'read') {
      const f = safePath(cwd, a.path);
      const st = await stat(f);
      if (st.size > 2_000_000) throw new Error('file is too large to read; search it instead');
      const lines = (await readFile(f, 'utf8')).split('\n');
      const from = Math.max(1, Number(a.start) || 1);
      const to = Math.min(lines.length, from + Math.min(READ_LINES, Math.max(1, Number(a.lines) || READ_LINES)) - 1);
      const s = this.seen.get(f);
      if (s && s.mtime === st.mtimeMs && s.from <= from && s.to >= to && this.step - s.step < KEEP_FULL) return `unchanged since you read lines ${s.from}-${s.to} above`;
      this.seen.set(f, { mtime: st.mtimeMs, from, to, step: this.step });
      return clip(lines.slice(from - 1, to).map((l, i) => `${from + i}\t${l.slice(0, 400)}`).join('\n') + (to < lines.length ? `\n… ${lines.length - to} more lines` : ''), 14_000);
    }
    const readOnly = this.opts.profile.readOnly && this.opts.job !== 'task';
    if (name === 'edit' || name === 'write') {
      if (readOnly) throw new Error('This is a read-only task.');
      const f = safePath(cwd, a.path);
      if (existsSync(f) && (await lstat(f)).isSymbolicLink()) throw new Error('that is a link; edit the real file');
      if (name === 'edit') {
        if (!existsSync(f)) throw new Error('no such file; use write to create it');
        const text = await readFile(f, 'utf8');
        const old = String(a.old ?? '');
        const n = old ? text.split(old).length - 1 : 0;
        if (n !== 1) throw new Error(n ? `"old" appears ${n} times; include more lines around it` : '"old" was not found; read the file again');
        const at = text.indexOf(old);
        await writeFile(f, text.slice(0, at) + String(a.new ?? '') + text.slice(at + old.length));
      } else {
        await mkdir(dirname(f), { recursive: true });
        await writeFile(f, String(a.content ?? ''));
      }
      this.seen.delete(f);
      this.changed.add(relative(cwd, f));
      return 'done';
    }
    if (name === 'run') {
      if (readOnly) throw new Error('This is a read-only task.');
      const command = String(a.command ?? '').trim();
      if (!command) throw new Error('command is empty');
      const plan = await shellPlan(command, this.opts);
      if ('refused' in plan) throw new Error(plan.refused);
      try {
        return clip(await runCommand(plan, cwd, this.opts.signal));
      } finally {
        if (plan.scratch) await rm(plan.scratch, { recursive: true, force: true });
      }
    }
    throw new Error(`no tool named ${name}`);
  }
}

interface Reply { message: { content?: string | null; tool_calls?: Call[] }; usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number; prompt_tokens_details?: { cached_tokens?: number } } }

/** One model request. Busy or broken providers are retried a few times, waiting as long as they ask (up to a minute). */
export async function ask(spec: NativeSpec, key: string, model: string, messages: Msg[], tools: unknown[], signal?: AbortSignal, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<Reply> {
  const body = JSON.stringify({
    model, messages, tools, tool_choice: 'auto', temperature: 0.2, max_tokens: 4096, usage: { include: true },
    ...(spec.freeOnly ? { provider: { max_price: { prompt: 0, completion: 0 } } } : {}),
  });
  let why = '';
  for (let i = 0; i < 4; i++) {
    if (signal?.aborted) throw new Error('stopped');
    let wait = 1500 * 2 ** i;
    try {
      const res = await fetch(`${spec.endpoint.replace(/\/$/, '')}/chat/completions`, { method: 'POST', ...(isLoopback(spec.endpoint) ? { redirect: 'error' } : {}), signal: AbortSignal.any([AbortSignal.timeout(180_000), ...(signal ? [signal] : [])]), headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }, body });
      const text = await res.text();
      let j: any = {};
      try { j = JSON.parse(text); } catch { /* reported below */ }
      const choice = j.choices?.[0];
      if (res.ok && choice?.message && !choice.error && !j.error) return { message: choice.message, usage: j.usage };
      const code = res.ok ? Number(j.error?.code ?? choice?.error?.code ?? 502) : res.status;
      why = `${model} answered ${code}${j.error?.message ? `: ${String(j.error.message).slice(0, 160)}` : ''}`;
      if (![408, 409, 425, 429].includes(code) && code < 500) throw Object.assign(new Error(why), { final: true });
      const after = Number(res.headers.get('retry-after'));
      if (after > 0) wait = Math.min(60_000, after * 1000);
    } catch (err) {
      if ((err as { final?: boolean }).final || signal?.aborted) throw err;
      why ||= `${model}: ${(err as Error).message}`;
    }
    if (i < 3) await sleep(wait);
  }
  throw new Error(why);
}

/** A server on this machine: no key needed, nothing leaves the computer, nothing is billed. */
export function isLoopback(url: string): boolean {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, '');
    return h === 'localhost' || h === '::1' || /^127\./.test(h) || h.endsWith('.localhost');
  } catch {
    return false;
  }
}

export const endpointOf = (spec: Pick<NativeSpec, 'endpoint' | 'endpoints'>, tier: Tier): string => spec.endpoints?.[tier] ?? spec.endpoint;

/**
 * Free-only mode: every tier must be a :free model, except a tier explicitly pointed at a server on
 * this machine through `endpoints` (a llama-server you started). The main endpoint never earns that
 * exemption by being on localhost: it may be a proxy to a paid API.
 */
export function assertFreeCloud(spec: Pick<NativeSpec, 'endpoint' | 'endpoints' | 'models'>): void {
  const local = (t: Tier) => Boolean(spec.endpoints?.[t] && isLoopback(spec.endpoints[t]!));
  assertFree(Object.fromEntries(TIERS.map((t) => [t, local(t) ? `${spec.models[t]}:free` : spec.models[t]])) as TierModels);
}

export function nativeAdapter(spec: NativeSpec): Adapter {
  holdKey(spec.apiKeyEnv);
  return { id: spec.id, name: spec.name, bin: '', configDir: '', runnable: true, run: (opts) => runNative(spec, opts) };
}

async function runNative(spec: NativeSpec, opts: RunOptions): Promise<AdapterResult> {
  const fail = (text: string, usage?: Usage): AdapterResult => {
    opts.onEvent({ t: now(), kind: 'error', state: 'sad', text });
    return { exitCode: 1, failed: true, usage };
  };
  const key = process.env[spec.apiKeyEnv] ?? '';
  const remoteTiers = TIERS.filter((t) => !isLoopback(endpointOf(spec, t)));
  if (!key && remoteTiers.length) return fail(`${spec.name}: no API key yet. Add one in Settings, or set ${spec.apiKeyEnv}.`);
  if (spec.freeOnly) { try { assertFreeCloud(spec); } catch (err) { return fail((err as Error).message); } }

  const picked = opts.profile.model ? TIERS.find((t) => t === opts.profile.model || spec.models[t] === opts.profile.model) : undefined;
  if (opts.profile.model && !picked) return fail(`${spec.name} has no model "${opts.profile.model}". Its tiers: ${TIERS.map((t) => `${t} ${spec.models[t]}`).join(', ')}.`);
  const auto = difficulty(opts.prompt, classify(opts.prompt));
  let tier: Tier = picked ?? auto.tier;
  opts.onEvent({ t: now(), kind: 'state', state: 'thinking', text: `${tier} tier: ${spec.models[tier]} (${picked ? 'you picked it' : auto.why})` });

  // Connectors and ask_manager, through the same gate every other agent uses.
  const clients: McpClient[] = [];
  const remote = new Map<string, { client: McpClient; tool: McpTool }>();
  for (const s of allMcp(opts)) {
    try {
      const c = new McpClient({ ...s, cwd: opts.cwd });
      clients.push(c);
      await c.initialize();
      for (const t of (await c.listTools()).slice(0, 24)) remote.set(`${s.name}__${t.name}`.replace(/[^\w-]/g, '_').slice(0, 64), { client: c, tool: t });
    } catch (err) {
      opts.onEvent({ t: now(), kind: 'log', text: `${s.name} not available: ${(err as Error).message}` });
    }
  }
  const readOnly = opts.profile.readOnly && opts.job !== 'task';
  const tools = [
    ...READ_TOOLS, ...(readOnly ? [] : [...WRITE_TOOLS, RUN_TOOL]),
    ...[...remote].map(([name, r]) => ({ type: 'function' as const, function: { name, description: (r.tool.description ?? '').slice(0, 300), parameters: r.tool.inputSchema ?? { type: 'object', properties: {} } } })),
  ];
  const system = `${briefFor(opts, Boolean(opts.mcp))}\nWork with the tools. Search before reading, read only the lines you need, and edit instead of rewriting. When everything is done, reply with the handoff and no tool call.`;
  const bench = new Workbench(opts);
  const usage: Usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: 0 };
  const maxSteps = spec.maxSteps ?? 40;
  const maxTokens = spec.maxTokens ?? 600_000;
  const fresh = (note = ''): Msg[] => [{ role: 'system', content: system }, { role: 'user', content: `Task: ${opts.prompt}${note}` }];
  let messages = fresh();
  let repaired = false;
  let steps = 0;

  const moveUp = (note: string, why: string): boolean => {
    const next = escalate(tier, spec.models);
    if (!next) return false;
    opts.onEvent({ t: now(), kind: 'state', state: 'surprised', text: `${why}; moving up to ${next}: ${spec.models[next]}` });
    tier = next;
    repaired = false;
    bench.forget();
    messages = fresh(note);
    return true;
  };

  try {
    for (;;) {
      if (opts.signal?.aborted) return fail(`${spec.name} was stopped`, usage);
      if (steps++ >= maxSteps) return fail(`${spec.name} stopped after ${maxSteps} steps`, usage);
      if ((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) > maxTokens) return fail(`${spec.name} reached its ${maxTokens.toLocaleString('en-US')} token cap`, usage);
      if (opts.maxBudgetUsd !== undefined && (usage.costUsd ?? 0) >= opts.maxBudgetUsd && (usage.costUsd ?? 0) > 0) return fail(`${spec.name} reached the $${opts.maxBudgetUsd} budget`, usage);
      let reply: Reply;
      try {
        const at = endpointOf(spec, tier);
        reply = await ask({ ...spec, endpoint: at }, isLoopback(at) ? '' : key, spec.models[tier], trimOld(messages), tools, opts.signal);
      } catch (err) {
        if (opts.signal?.aborted) return fail(`${spec.name} was stopped`, usage);
        if (moveUp(bench.changed.size ? `\n\nAn earlier attempt already changed: ${[...bench.changed].join(', ')}. Check those first.` : '', (err as Error).message)) continue;
        return fail((err as Error).message, usage);
      }
      usage.inputTokens! += reply.usage?.prompt_tokens ?? 0;
      usage.outputTokens! += reply.usage?.completion_tokens ?? 0;
      usage.cachedTokens! += reply.usage?.prompt_tokens_details?.cached_tokens ?? 0;
      usage.costUsd! += reply.usage?.cost ?? 0;
      opts.onEvent({ t: now(), kind: 'usage', usage: { ...usage } });
      const calls = reply.message.tool_calls ?? [];
      const text = (reply.message.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      if (calls.length) {
        messages.push({ role: 'assistant', content: text || null, tool_calls: calls });
        bench.step++;
        for (const c of calls) {
          let args: Record<string, any> = {};
          let out: string;
          try {
            args = c.function.arguments ? JSON.parse(c.function.arguments) : {};
            opts.onEvent({ t: now(), kind: 'tool', state: ['edit', 'write'].includes(c.function.name) ? 'focused' : 'thinking', text: `${c.function.name} ${String(args.path ?? args.command ?? args.query ?? '').slice(0, 120)}`.trim() });
            const r = remote.get(c.function.name);
            out = r ? clip(resultText(await r.client.callTool(r.tool.name, args))) : await bench.call(c.function.name, args ?? {});
          } catch (err) {
            out = `error: ${(err as Error).message}`;
          }
          messages.push({ role: 'tool', tool_call_id: c.id, content: out });
        }
        continue;
      }
      if (!text) {
        // Some small models stop without a word: say so once, then move up.
        if (!repaired) { repaired = true; messages.push({ role: 'user', content: 'You sent nothing. Use a tool, or reply with the handoff if the task is done.' }); continue; }
        if (moveUp('', 'empty answers')) continue;
        return fail(`${spec.name} sent empty answers`, usage);
      }
      // Done, it says. Check with the repo's own command; this only saves a failed round, the real check still runs afterwards.
      if (!readOnly && opts.job !== 'task' && opts.verifyCommand && bench.changed.size) {
        opts.onEvent({ t: now(), kind: 'state', state: 'focused', text: `checking: ${opts.verifyCommand}` });
        const v = await runVerify(opts.verifyCommand, opts.cwd, 5 * 60_000);
        if (!v.passed) {
          const note = `\`${opts.verifyCommand}\` failed:\n${clip(v.tail, 3000)}`;
          if (!repaired) { repaired = true; messages.push({ role: 'assistant', content: text }, { role: 'user', content: `${note}\nFix it.` }); continue; }
          if (moveUp(`\n\nAn earlier attempt changed ${[...bench.changed].join(', ')}, and ${note}`, 'tests still fail')) continue;
        }
      }
      opts.onEvent({ t: now(), kind: 'result', state: 'happy', text: 'agent finished' });
      return { exitCode: 0, summary: text, usage };
    }
  } finally {
    for (const c of clients) c.close();
  }
}
