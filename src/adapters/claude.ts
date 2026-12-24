import { homedir } from 'node:os';
import { join } from 'node:path';
import { cleanArgs, planEnv } from '../core/claude-login.js';
import { capture, streamLines } from '../core/exec.js';
import type { KaizenEvent } from '../core/types.js';
import { detectLimit } from '../core/limits.js';
import { mcpEntry, startAskServer } from '../core/ask.js';
import { openClaudeSession } from './claude-session.js';
import { allMcp, allowedCommands, briefFor, mergeUsage, now, type Adapter, type AdapterResult, type Parsed, type RunOptions } from './types.js';

const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash']);

/** Map one line of `claude -p --output-format stream-json` to Noctis events. Pure, so it is unit-tested. */
export function parseClaudeLine(line: string): Parsed {
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    return { events: [] };
  }
  const t = now();
  const events: KaizenEvent[] = [];
  if (msg.rate_limit_info && typeof msg.rate_limit_info === 'object') return parseRateLimitInfo(msg.rate_limit_info, t);
  if (msg.type === 'system' && msg.subtype === 'init') {
    events.push({ t, kind: 'state', state: 'thinking', text: `session ${String(msg.session_id ?? '').slice(0, 8)} on ${msg.model ?? 'default model'}` });
  } else if (msg.type === 'system' && msg.subtype === 'api_retry') {
    // error_status is the HTTP status; null means no answer came back at all.
    const why = msg.error_status ? `Claude's servers answered ${msg.error_status}` : 'no connection to Claude';
    events.push({ t, kind: 'log', state: 'thinking', text: `${why}, trying again (${msg.attempt} of ${msg.max_retries})` });
  } else if (msg.type === 'assistant') {
    for (const block of msg.message?.content ?? []) {
      if (block.type === 'tool_use') {
        const name: string = block.name ?? 'tool';
        const target = block.input?.file_path ?? block.input?.command ?? block.input?.pattern ?? '';
        events.push({ t, kind: 'tool', state: WRITE_TOOLS.has(name) ? 'focused' : 'thinking', text: `${name} ${String(target).slice(0, 80)}`.trim() });
      } else if (block.type === 'text' && block.text?.trim()) {
        events.push({ t, kind: 'log', state: 'thinking', text: firstLine(block.text) });
      }
    }
  } else if (msg.type === 'result') {
    const usage = {
      inputTokens: (msg.usage?.input_tokens ?? 0) + (msg.usage?.cache_creation_input_tokens ?? 0),
      cachedTokens: msg.usage?.cache_read_input_tokens,
      outputTokens: msg.usage?.output_tokens,
      costUsd: msg.total_cost_usd,
    };
    const failed = msg.is_error === true || (msg.subtype && msg.subtype !== 'success');
    events.push({ t, kind: 'usage', usage });
    events.push({ t, kind: failed ? 'error' : 'result', state: failed ? 'sad' : 'happy', text: failed ? `stopped: ${String(msg.result ?? msg.subtype ?? 'error').split('\n')[0]!.slice(0, 160)}` : 'agent finished' });
    const limitHit = failed ? detectLimit(String(msg.result ?? ''), t) : undefined;
    return { events, usage, summary: !failed && typeof msg.result === 'string' ? msg.result : undefined, failed, ...(limitHit ? { limitHit } : {}) };
  }
  return { events };
}

/**
 * Claude Code's `rate_limit_info` (a `rate_limit_event` line): status allowed, allowed_warning or
 * rejected, the window type and its reset in epoch seconds. Rejected means the plan ran out.
 */
function parseRateLimitInfo(info: any, t: number): Parsed {
  const resetsAt = typeof info.resetsAt === 'number' ? info.resetsAt * 1000 : undefined;
  const status = info.status === 'rejected' ? 'out' : info.status === 'allowed_warning' ? 'warn' : 'ok';
  const u = typeof info.utilization === 'number' ? info.utilization : undefined;
  const window = { status, resetsAt, ...(u !== undefined ? { usedPct: u <= 1 ? u * 100 : u } : {}) } as const;
  const long = /seven|week|opus|sonnet/i.test(String(info.rateLimitType ?? ''));
  const usage = { rateLimits: long ? { secondary: { ...window, windowMin: 10080 } } : { primary: { ...window, windowMin: 300 } } };
  if (status !== 'out') return { events: [{ t, kind: 'usage', usage }], usage };
  const kind = String(info.rateLimitType ?? 'usage').replace(/_/g, '-');
  return {
    events: [{ t, kind: 'error', state: 'sad', text: `${kind} limit reached` }],
    usage,
    limitHit: { at: t, resetsAt, text: `${kind} limit reached` },
  };
}

const APPROVER = 'ellery-approve';

/** Build the argv for a run. Flags are only passed if this Claude Code version advertises them. */
export function buildClaudeArgs(opts: { cwd?: string } & Pick<RunOptions, 'prompt' | 'profile' | 'verifyCommand' | 'maxBudgetUsd' | 'mcp' | 'skills' | 'tools' | 'servers' | 'job' | 'shell' | 'mods'>, flags: Set<string>, approvalEnv?: Record<string, string>): string[] {
  const args = ['-p', opts.prompt, '--output-format', 'stream-json', '--verbose'];
  const { profile } = opts;
  if (profile.model) args.push('--model', profile.model);
  if (profile.effort && flags.has('--effort')) args.push('--effort', profile.effort);
  if (opts.maxBudgetUsd && flags.has('--max-budget-usd')) args.push('--max-budget-usd', String(opts.maxBudgetUsd));
  const canMcp = flags.has('--mcp-config');
  const servers = canMcp ? allMcp(opts) : [];
  const ask = Boolean(opts.mcp && canMcp);
  if (servers.length) args.push('--mcp-config', JSON.stringify({ mcpServers: Object.fromEntries(servers.map((s) => [s.name, { command: s.command, args: s.args, env: s.env }])) }));
  // Every tool of a gated connector is allowed: the gate itself turns acting tools into drafts.
  const askTool = [...(ask ? [`mcp__${opts.mcp!.name}__ask_manager`, `mcp__${opts.mcp!.name}__check_in`] : []), ...(canMcp ? [...(opts.tools ?? []), ...(opts.servers ?? [])].map((t) => `mcp__${t.name}`) : [])];
  const policy = opts.shell?.policy ?? 'sandboxed';
  const domains = (opts.shell?.domains ?? []).filter((host) => /^(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*$/i.test(host));
  const network = opts.shell?.network === true;
  const scopedFetch = !network && domains.length > 0 && flags.has('--settings');
  const webTools = ['WebSearch', ...(network ? ['WebFetch'] : scopedFetch ? domains.map((host) => `WebFetch(domain:${host})`) : [])];
  const denied = profile.readOnly ? ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'] : [];
  if (!network && !scopedFetch) denied.push('WebFetch');
  if (denied.length) args.push('--disallowedTools', ...denied);
  const sandboxed = !profile.readOnly && policy === 'sandboxed' && flags.has('--settings');
  if (sandboxed || scopedFetch) {
    const settings = {
      ...(sandboxed ? claudeSandbox(network, opts.shell?.domains) : {}),
      ...(scopedFetch ? webFetchGuard(domains) : {}),
    };
    args.push('--settings', JSON.stringify(settings));
  }
  if (profile.readOnly) {
    // Not plan mode: it blocks MCP tools, so a reviewer could not ask Kai. Reading tools and read-only
    // git are allowed, edits are refused, and anything else is denied (headless runs never prompt).
    args.push('--permission-mode', 'default', '--allowedTools', 'Read', 'Grep', 'Glob', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)', ...askTool, ...webTools);
  } else {
    args.push('--permission-mode', 'acceptEdits');
    if (policy === 'allowlist' || (policy === 'sandboxed' && !flags.has('--settings'))) {
      // Read-only git, the verify command and the profile's own entries; never "any Bash".
      args.push('--allowedTools', ...allowedCommands(opts).map((c) => `Bash(${c}:*)`), ...askTool, ...webTools);
    } else {
      args.push('--allowedTools', 'Bash', ...askTool, ...webTools);
    }
  }
  // Headless runs must never stop to ask. Writable runs get Noctis's own approver, which allows file
  // edits inside the checkout that Claude Code would otherwise ask about, and refuses the rest.
  if (!profile.readOnly && opts.cwd && canMcp && flags.has('--permission-prompts')) {
    const at = args.indexOf('--mcp-config');
    const servers = at >= 0 ? (JSON.parse(args[at + 1]!) as { mcpServers: Record<string, unknown> }).mcpServers : {};
    servers[APPROVER] = { command: process.execPath, args: [mcpEntry()], env: { KAIZEN_APPROVE_ROOT: opts.cwd, ...approvalEnv, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) } };
    if (at >= 0) args[at + 1] = JSON.stringify({ mcpServers: servers });
    else args.push('--mcp-config', JSON.stringify({ mcpServers: servers }));
    args.push('--permission-prompt-tool', `mcp__${APPROVER}__approve_edit`);
  } else if (flags.has('--permission-prompts')) args.push('--permission-prompts', 'none');
  if (flags.has('--plugin-dir')) for (const m of opts.mods ?? []) args.push('--plugin-dir', m);
  if (flags.has('--append-system-prompt')) args.push('--append-system-prompt', briefFor({ ...opts, tools: canMcp ? opts.tools : undefined }, ask));
  return args;
}

/**
 * Package registries a sandboxed run may reach even without full network access, so a part can
 * install the dependencies it adds (npm, pnpm, yarn, pip, uv, cargo, go, gems, Maven, NuGet).
 * Writes still stay inside the checkout; only downloads from these hosts get through.
 */
export const PACKAGE_REGISTRIES = [
  'registry.npmjs.org', 'registry.yarnpkg.com', 'npm.pkg.github.com', 'nodejs.org',
  'pypi.org', 'files.pythonhosted.org',
  'crates.io', 'static.crates.io', 'index.crates.io',
  'proxy.golang.org', 'sum.golang.org',
  'rubygems.org', 'repo.maven.apache.org', 'repo1.maven.org', 'api.nuget.org',
  'github.com', 'codeload.github.com', 'objects.githubusercontent.com',
];

/** Claude Code's sandbox settings for a run: Bash is auto-allowed only because it is sandboxed, and nothing runs outside it. */
export function claudeSandbox(network: boolean, extra: string[] = []): object {
  return {
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      // Without its OS helpers (bubblewrap and socat on Linux) Claude Code only warns and runs
      // commands unsandboxed. This makes it stop instead.
      failIfUnavailable: true,
      // Local binding lets a part start its own dev server or test server on this machine and check
      // it, which the sandbox otherwise refuses (listen EPERM). Outside hosts stay as listed.
      network: { allowedDomains: network ? ['*'] : [...new Set([...PACKAGE_REGISTRIES, ...extra])], allowLocalBinding: true },
    },
  };
}

/** Claude preapproves some documentation hosts. Check WebFetch even when no prompt would fire. */
function webFetchGuard(domains: string[]): object {
  const script = `
    try {
      const { tool_input } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      const url = new URL(tool_input.url);
      const allowed = ${JSON.stringify(domains.map((host) => host.toLowerCase()))};
      if (["http:", "https:"].includes(url.protocol) && allowed.some((host) =>
        host.startsWith("*.") ? url.hostname.endsWith(host.slice(1)) : url.hostname === host
      )) process.exit(0);
    } catch {}
    console.error("WebFetch host is outside the Noctis profile allowlist");
    process.exit(2);
  `;
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  const command = `${process.versions.electron ? 'ELECTRON_RUN_AS_NODE=1 ' : ''}${quote(process.execPath)} -e ${quote(script)}`;
  return { hooks: { PreToolUse: [{ matcher: 'WebFetch', hooks: [{ type: 'command', command }] }] } };
}

let helpFlags: Promise<Set<string>> | undefined;
function claudeFlags(bin: string): Promise<Set<string>> {
  helpFlags ??= capture(bin, ['--help'], { timeoutMs: 10_000 }).then((r) => new Set(r.stdout.match(/--[a-z][a-z-]+/g) ?? []));
  return helpFlags;
}

export const claudeAdapter: Adapter = {
  id: 'claude',
  name: 'Claude Code',
  bin: 'claude',
  configDir: join(homedir(), '.claude'),
  runnable: true,
  async open(opts) { return openClaudeSession(this.bin, opts, await claudeFlags(this.bin)); },
  async run(opts: RunOptions): Promise<AdapterResult> {
    const flags = await claudeFlags(this.bin);
    let usage: AdapterResult['usage'];
    let summary: string | undefined;
    let failed = false;
    let limitHit: AdapterResult['limitHit'];
    const approve = opts.approve;
    const lifetime = new AbortController();
    const signal = opts.signal ? AbortSignal.any([opts.signal, lifetime.signal]) : lifetime.signal;
    const approval = approve && !opts.profile.readOnly && (opts.shell?.policy ?? 'sandboxed') === 'sandboxed'
      && flags.has('--settings') && flags.has('--permission-prompts') && flags.has('--mcp-config')
      ? await startAskServer(async (command) => {
        if (signal.aborted) return 'refuse';
        const allowed = await approve({ kind: 'command', text: `${command}\nFolder: ${opts.cwd}`, signal });
        return allowed && !signal.aborted ? 'allow' : 'refuse';
      }) : undefined;
    const bridge = approval?.spec('approval').env;
    const approvalEnv = bridge ? {
      KAIZEN_WORKER_APPROVE_URL: bridge.KAIZEN_ASK_URL!,
      KAIZEN_WORKER_APPROVE_TOKEN: bridge.KAIZEN_ASK_TOKEN!,
    } : undefined;
    let exitCode: number | null;
    try {
      exitCode = await streamLines(this.bin, [...buildClaudeArgs(opts, flags, approvalEnv), ...cleanArgs(flags)], {
        cwd: opts.cwd,
        signal: opts.signal,
        onLine: (line) => {
          const p = parseClaudeLine(line);
          p.events.forEach(opts.onEvent);
          usage = mergeUsage(usage, p.usage);
          summary = p.summary ?? summary;
          failed ||= Boolean(p.failed);
          limitHit = p.limitHit ?? limitHit;
        },
        onStderr: (line) => opts.onEvent({ t: now(), kind: 'log', text: line.slice(0, 200) }),
        // A question to the manager may wait for the person; give MCP calls room.
        env: { ...(await planEnv(this.bin, process.env, (text) => opts.onEvent({ t: now(), kind: 'log', text }))), ...(approval || opts.mcp || opts.tools?.length ? { MCP_TOOL_TIMEOUT: '900000' } : {}) },
      });
    } finally {
      lifetime.abort();
      await approval?.close();
    }
    return { exitCode, usage, summary, failed, limitHit };
  },
};

function firstLine(text: string): string {
  return text.trim().split('\n')[0]!.slice(0, 160);
}
