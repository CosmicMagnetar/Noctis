import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { capture, stderrTail, streamLines } from '../core/exec.js';
import { exclusions, modelExcluded } from '../core/exclude.js';
import { detectLimit } from '../core/limits.js';
import type { Usage } from '../core/types.js';
import { briefFor, now, type Adapter, type AdapterResult, type Parsed, type RunOptions } from './types.js';

/** A short label for a tool call: the file it touched or the command it ran. */
function toolLabel(tool: string, input: any): string {
  const file = input?.filePath ?? input?.path;
  const target = typeof file === 'string' && file ? basename(file) : input?.command ?? input?.pattern ?? input?.url;
  return typeof target === 'string' && target ? `${tool} ${target.split('\n')[0]!.slice(0, 80)}` : tool;
}

/**
 * Maps `opencode run --format json` lines (checked against OpenCode 2.4):
 * step_start, text, tool_use (part.tool, part.state.{status,input}),
 * step_finish (part.tokens and part.cost for that step) and error.
 * Usage is per step, so the run adds the steps up (see addUsage).
 */
export function parseOpenCodeLine(line: string): Parsed {
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    return { events: [{ t: now(), kind: 'log', text: line.slice(0, 200) }] };
  }
  const type = String(msg.type ?? '');
  const part = msg.part ?? {};
  const t = now();
  if (type === 'error') {
    const text = String(msg.error?.message ?? msg.error?.data?.message ?? msg.message ?? 'OpenCode reported an error');
    return { events: [{ t, kind: 'error', state: 'sad', text: text.slice(0, 200) }] };
  }
  if (type === 'tool_use' || /tool/.test(type)) {
    const tool = String(part.tool ?? msg.tool ?? 'tool');
    const failed = part.state?.status === 'error';
    const label = toolLabel(tool, part.state?.input);
    return { events: [{ t, kind: 'tool', state: failed ? 'sad' : 'focused', text: failed ? `${label} failed: ${String(part.state?.error ?? '').slice(0, 100)}` : label }] };
  }
  if (/text/.test(type)) {
    const text = String(part.text ?? msg.text ?? '');
    if (!text.trim()) return { events: [] };
    return { events: [{ t, kind: 'log', state: 'thinking', text: text.trim().split('\n')[0]!.slice(0, 160) }], summary: text };
  }
  const tokens = part.tokens ?? msg.tokens;
  if (tokens) {
    const usage = { inputTokens: tokens.input, outputTokens: (tokens.output ?? 0) + (tokens.reasoning ?? 0), cachedTokens: tokens.cache?.read, costUsd: part.cost ?? msg.cost };
    return { events: [{ t, kind: 'usage', usage }], usage };
  }
  return { events: [] };
}

/** OpenCode reports tokens per step, so a run's usage is the sum of its steps. */
export function addUsage(a: Usage | undefined, b: Usage | undefined): Usage | undefined {
  if (!b) return a;
  if (!a) return { ...b };
  const sum = (x?: number, y?: number) => (x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0));
  return { inputTokens: sum(a.inputTokens, b.inputTokens), outputTokens: sum(a.outputTokens, b.outputTokens), cachedTokens: sum(a.cachedTokens, b.cachedTokens), costUsd: sum(a.costUsd, b.costUsd) };
}

export function buildOpenCodeArgs(opts: Pick<RunOptions, 'prompt' | 'profile' | 'verifyCommand' | 'mcp' | 'skills' | 'tools' | 'job'>, help: string): string[] {
  const args = ['run'];
  // No model chosen for this part: ELLERY_OPENCODE_MODEL, else the brain's OpenCode model, else OpenCode's own default.
  const off = exclusions(process.cwd());
  // A switched-off provider's model is never passed on, so "exclude anthropic" holds inside OpenCode too.
  const model = [opts.profile.model, process.env.ELLERY_OPENCODE_MODEL?.trim(), process.env.ELLERY_BRAIN?.trim()].find((m) => m && !modelExcluded(m, off));
  if (model) args.push('--model', model);
  if (help.includes('--format')) args.push('--format', 'json');
  if (help.includes('--archived')) args.push('--archived');
  // OpenCode 2 hands runs to a shared background server, which never sees this run's environment: its connectors, `ask_manager` and mods.
  if (help.includes('--standalone')) args.push('--standalone');
  args.push(`${briefFor(opts, Boolean(opts.mcp))}\n\nTask: ${opts.prompt}`);
  return args;
}

/** OpenCode merges OPENCODE_CONFIG_CONTENT over the user's config, so their own setup stays intact. */
export function openCodeEnv(mcp?: RunOptions['mcp'], tools: RunOptions['tools'] = []): Record<string, string> | undefined {
  const servers = [...(mcp ? [mcp] : []), ...tools];
  if (!servers.length) return undefined;
  const config = { mcp: Object.fromEntries(servers.map((s) => [s.name, { type: 'local', command: [s.command, ...s.args], environment: s.env, enabled: true, timeout: 900_000 }])) };
  return { OPENCODE_CONFIG_CONTENT: JSON.stringify(config) };
}

let runHelp: Promise<string> | undefined;

export const opencodeAdapter: Adapter = {
  id: 'opencode',
  name: 'OpenCode',
  bin: 'opencode',
  configDir: join(homedir(), '.config', 'opencode'),
  runnable: true,
  ignores: ['effort'],
  async run(opts: RunOptions): Promise<AdapterResult> {
    // Asked once per process: the help text does not change between parts.
    const help = await (runHelp ??= capture(this.bin, ['run', '--help'], { timeoutMs: 10_000 }).then((r) => r.stdout));
    let usage: AdapterResult['usage'];
    let summary: string | undefined;
    let failed: string | undefined;
    const err = stderrTail();
    const exitCode = await streamLines(this.bin, buildOpenCodeArgs(opts, help), {
      cwd: opts.cwd,
      signal: opts.signal,
      // Per-run mods: one compiled config folder (commands, skills, plugins, MCP) on top of the person's own.
      env: { ...openCodeEnv(opts.mcp, [...(opts.tools ?? []), ...(opts.servers ?? [])]), ...(opts.mods?.[0] ? { OPENCODE_CONFIG_DIR: opts.mods[0] } : {}) },
      onLine: (line) => {
        const p = parseOpenCodeLine(line);
        p.events.forEach(opts.onEvent);
        usage = addUsage(usage, p.usage);
        summary = p.summary ?? summary;
        if (p.events.some((e) => e.kind === 'error')) failed = p.events.find((e) => e.kind === 'error')!.text;
      },
      onStderr: err.push,
    });
    if (failed && !summary) summary = failed;
    // OpenCode's own error event says why (402 no credits, 429 free limit); else the last stderr lines do.
    const why = exitCode === 0 ? '' : failed ?? err.text();
    opts.onEvent({ t: now(), kind: exitCode === 0 ? 'result' : 'error', state: exitCode === 0 ? 'happy' : 'sad', text: `opencode exited ${exitCode}${why ? `: ${why}` : ''}` });
    // Out of credits or the provider's daily free cap: a usage limit, so the part moves to another agent without spending a retry.
    const limitHit = why ? detectLimit(why) : undefined;
    return { exitCode, usage, summary, ...(limitHit ? { limitHit } : {}) };
  },
};
