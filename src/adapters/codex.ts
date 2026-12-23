import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { capture, stderrTail, streamLines } from '../core/exec.js';
import type { Effort, KaizenEvent } from '../core/types.js';
import { codexWindows } from '../core/ledger.js';
import { modelHelp, runCodexApp } from './codex-app.js';
import { openCodexSession } from './codex-session.js';
import { detectLimit } from '../core/limits.js';
import type { SessionOptions } from '../core/session.js';
import { modMcpServers } from '../mods/runtime.js';
import { allMcp, briefFor, mergeUsage, now, type Adapter, type AdapterResult, type Parsed, type RunOptions } from './types.js';

/**
 * Map one line of `codex exec --json` (JSONL) to Noctis events.
 * Written defensively: Codex's event names have changed across releases.
 */
export function parseCodexLine(line: string): Parsed {
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    return { events: [] };
  }
  const t = now();
  const type: string = msg.type ?? msg.msg?.type ?? '';
  // token_count events carry the plan's windows: { primary: { used_percent, window_minutes, resets_at }, secondary }.
  const rl = msg.rate_limits ?? msg.msg?.rate_limits ?? msg.payload?.rate_limits ?? msg.info?.rate_limits;
  if (rl && typeof rl === 'object') {
    const rateLimits = codexWindows(rl);
    if (rateLimits) return { events: [], usage: { rateLimits } };
  }
  const item = msg.item ?? {};
  const itemType: string = item.type ?? item.item_type ?? '';
  if (type === 'thread.started' || type === 'turn.started') return { events: [{ t, kind: 'state', state: 'thinking', text: type }] };
  if (type.startsWith('item.')) {
    if (/command|exec/.test(itemType)) return { events: [{ t, kind: 'tool', state: 'focused', text: `run ${String(item.command ?? '').slice(0, 80)}` }] };
    if (/file|patch/.test(itemType)) return { events: [{ t, kind: 'tool', state: 'focused', text: 'edit files' }] };
    if (/message/.test(itemType) && type === 'item.completed') {
      const text = String(item.text ?? '');
      return { events: [{ t, kind: 'log', state: 'thinking', text: text.split('\n')[0]!.slice(0, 160) }], summary: text || undefined };
    }
    if (/reasoning/.test(itemType)) return { events: [{ t, kind: 'state', state: 'thinking' }] };
    return { events: [] };
  }
  if (type === 'turn.completed') {
    const u = msg.usage ?? {};
    const usage = { inputTokens: u.input_tokens, cachedTokens: u.cached_input_tokens, outputTokens: u.output_tokens };
    return { events: [{ t, kind: 'usage', usage }, { t, kind: 'result', state: 'happy', text: 'agent finished' }], usage };
  }
  if (type === 'turn.failed' || type === 'error') {
    const text = String(msg.error?.message ?? msg.message ?? 'codex error');
    const limitHit = detectLimit(text, t);
    const help = modelHelp(text);
    return { events: [{ t, kind: 'error', state: 'sad', text: text.slice(0, 200) }, ...(help ? [{ t, kind: 'error' as const, state: 'sad' as const, text: help }] : [])], ...(limitHit ? { limitHit, failed: true } : {}) };
  }
  return { events: [] as KaizenEvent[] };
}

/** Codex takes MCP servers as TOML overrides; JSON strings and arrays are valid TOML values. */
export function codexMcpArgs(mcp: NonNullable<RunOptions['mcp']>): string[] {
  const key = `mcp_servers.${mcp.name}`;
  const env = Object.entries(mcp.env).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ');
  // Noctis's own server (ask_manager, gated connectors that only draft): headless exec has no one to
  // approve a tool call, so without this Codex cancels it and the part cannot ask Kai.
  return ['-c', `${key}.command=${JSON.stringify(mcp.command)}`, '-c', `${key}.args=${JSON.stringify(mcp.args)}`, '-c', `${key}.env={${env}}`, '-c', `${key}.tool_timeout_sec=900`, '-c', `${key}.default_tools_approval_mode="approve"`];
}

export function buildCodexArgs(opts: Pick<RunOptions, 'shell' | 'prompt' | 'profile' | 'verifyCommand' | 'mcp' | 'skills' | 'tools' | 'servers' | 'job' | 'mods'>, help: string): string[] {
  const args = ['exec'];
  if (help.includes('--json')) args.push('--json');
  // A task job's scratch folder is not a git repository.
  if (opts.job === 'task' && help.includes('--skip-git-repo-check')) args.push('--skip-git-repo-check');
  if (opts.profile.model) args.push('-m', opts.profile.model);
  if (opts.profile.effort) args.push('-c', `model_reasoning_effort="${opts.profile.effort}"`);
  if (help.includes('--sandbox')) args.push('--sandbox', opts.profile.readOnly ? 'read-only' : opts.shell?.policy === 'open' ? 'danger-full-access' : 'workspace-write');
  // Codex's workspace sandbox has no per-host list: network is all or nothing, so it follows the profile's network setting.
  if (help.includes('--sandbox') && !opts.profile.readOnly && opts.shell?.policy !== 'open' && opts.shell?.network) args.push('-c', 'sandbox_workspace_write.network_access=true');
  for (const s of allMcp(opts)) args.push(...codexMcpArgs(s));
  // Per-run mods: Codex takes their MCP servers per run; their skills and hooks only once installed.
  for (const d of opts.mods ?? []) for (const s of modMcpServers(d)) args.push(...codexMcpArgs(s));
  args.push(`${briefFor(opts, Boolean(opts.mcp))}\n\nTask: ${opts.prompt}`);
  return args;
}

/** The model set in Codex's config.toml, when Codex's own list for this account does not have it. */
export function missingModel(toml: string, catalog: string): string | undefined {
  const model = toml.split(/^\s*\[/m)[0]!.match(/^\s*model\s*=\s*["']([^"']+)["']/m)?.[1];
  // Another provider has its own models, which Codex's list does not cover.
  if (!model || /^\s*(model_provider|profile)\s*=/m.test(toml)) return undefined;
  try {
    const { models } = JSON.parse(catalog) as { models?: Array<{ slug: string }> };
    return models?.length && !models.some((m) => m.slug === model) ? model : undefined;
  } catch {
    return undefined;
  }
}

/** What to do when a signed-in Codex would refuse its configured model. */
export async function codexModelProblem(bin = 'codex'): Promise<string | undefined> {
  const toml = await readFile(join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'config.toml'), 'utf8').catch(() => '');
  if (!toml) return undefined;
  const list = await capture(bin, ['debug', 'models'], { timeoutMs: 5_000 });
  const model = list.code === 0 ? missingModel(toml, list.stdout) : undefined;
  return model && modelHelp(`'${model}' model is not supported`);
}

const CODEX_EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

async function withSupportedEffort<T extends SessionOptions>(bin: string, opts: T, note?: (text: string) => void): Promise<T> {
  const { effort, model } = opts.profile;
  if (!effort || !model) return opts;
  const catalog = await capture(bin, ['debug', 'models', '--bundled'], { cwd: opts.cwd, timeoutMs: 3_000 });
  if (catalog.code !== 0) return opts;
  const supported = (() => {
    try {
      const { models } = JSON.parse(catalog.stdout) as {
        models?: Array<{ slug: string; supported_reasoning_levels?: Array<{ effort: string }> }>;
      };
      return models?.find((entry) => entry.slug === model)?.supported_reasoning_levels?.map((level) => level.effort);
    } catch {
      return undefined;
    }
  })();
  if (!supported || supported.includes(effort)) return opts;
  const lower = CODEX_EFFORTS.slice(0, CODEX_EFFORTS.indexOf(effort)).reverse().find((level) => supported.includes(level));
  if (!lower) return opts;
  note?.(`Codex model ${model} does not list ${effort} effort. Using ${lower}.`);
  return { ...opts, profile: { ...opts.profile, effort: lower } };
}

export const codexAdapter: Adapter = {
  id: 'codex',
  name: 'Codex CLI',
  bin: 'codex',
  configDir: join(homedir(), '.codex'),
  runnable: true,
  async open(opts) { return openCodexSession(this.bin, await withSupportedEffort(this.bin, opts)); },
  async run(opts: RunOptions): Promise<AdapterResult> {
    opts = await withSupportedEffort(this.bin, opts, (text) => opts.onEvent({ t: now(), kind: 'log', text }));
    // app-server sends every approval request back to Noctis, so shell policies hold exactly; exec is the fallback.
    if (process.env.KAIZEN_CODEX_EXEC !== '1' && (await hasAppServer(this.bin))) return runCodexApp(this.bin, opts);
    const help = (await capture(this.bin, ['exec', '--help'], { timeoutMs: 10_000 })).stdout;
    if (opts.shell?.policy === 'allowlist' && !opts.profile.readOnly) opts.onEvent({ t: now(), kind: 'log', text: 'this Codex has no app-server, so the allowlist cannot be enforced; running sandboxed instead' });
    let usage: AdapterResult['usage'];
    let summary: string | undefined;
    let limitHit: AdapterResult['limitHit'];
    let failed = false;
    const err = stderrTail();
    const exitCode = await streamLines(this.bin, buildCodexArgs(opts, help), {
      cwd: opts.cwd,
      signal: opts.signal,
      onLine: (line) => {
        const p = parseCodexLine(line);
        if (!p.events.length && !line.startsWith('{')) {
          opts.onEvent({ t: now(), kind: 'log', text: line.slice(0, 200) });
          limitHit ??= detectLimit(line);
        }
        p.events.forEach(opts.onEvent);
        usage = mergeUsage(usage, p.usage);
        summary = p.summary ?? summary;
        limitHit = p.limitHit ?? limitHit;
        failed ||= Boolean(p.limitHit);
      },
      onStderr: err.push,
    });
    if (exitCode !== 0 && err.text()) opts.onEvent({ t: now(), kind: 'error', state: 'sad', text: `codex exited ${exitCode}: ${err.text()}` });
    return { exitCode, usage, summary, limitHit, ...(failed ? { failed } : {}) };
  },
};

let appServer: Promise<boolean> | undefined;
function hasAppServer(bin: string): Promise<boolean> {
  appServer ??= capture(bin, ['--help'], { timeoutMs: 10_000 }).then((r) => /\bapp-server\b/.test(r.stdout)).catch(() => false);
  return appServer;
}
