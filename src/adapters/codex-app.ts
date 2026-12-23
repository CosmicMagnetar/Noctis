import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { codexWindows } from '../core/ledger.js';
import { detectLimit } from '../core/limits.js';
import type { KaizenEvent, Usage } from '../core/types.js';
import { allMcp, allowedCommands, briefFor, commandAllowed, mergeUsage, now, type AdapterResult, type RunOptions } from './types.js';
import { codexMcpArgs } from './codex.js';

/**
 * Codex through `codex app-server` (JSON-RPC over stdio) instead of `codex exec`. The difference that
 * matters: every approval request comes back to Noctis, so one shell policy means the same thing for
 * Codex as for Claude Code, and rate limits, token use and interrupts arrive as structured messages.
 *
 * Policy mapping:
 * - sandboxed: workspace-write sandbox, approval "on-request"; requests to leave the sandbox are
 *   refused (network ones accepted only when the profile allows network).
 * - allowlist: workspace-write sandbox, approval "untrusted" (Codex asks before every command that is not
 *   known-safe); Noctis accepts only read-only git, the verify command and the profile's own entries.
 * - open: no sandbox, never asks.
 * Read-only runs get the read-only sandbox and never ask.
 */
export interface CodexAppPlan {
  args: string[];
  sandbox: 'read-only' | 'workspace-write' | 'danger-full-access';
  approvalPolicy: 'untrusted' | 'on-request' | 'never';
}

export function codexAppPlan(opts: Pick<RunOptions, 'profile' | 'mcp' | 'tools' | 'servers' | 'shell'>): CodexAppPlan {
  const args = ['app-server'];
  if (opts.profile.effort) args.push('-c', `model_reasoning_effort="${opts.profile.effort}"`);
  for (const s of allMcp(opts)) args.push(...codexMcpArgs(s));
  const policy = opts.shell?.policy ?? 'sandboxed';
  if (opts.profile.readOnly) return { args, sandbox: 'read-only', approvalPolicy: 'never' };
  if (policy === 'open') return { args, sandbox: 'danger-full-access', approvalPolicy: 'never' };
  if (opts.shell?.network) args.push('-c', 'sandbox_workspace_write.network_access=true');
  return { args, sandbox: 'workspace-write', approvalPolicy: policy === 'allowlist' ? 'untrusted' : 'on-request' };
}

/** Noctis's answer to one Codex approval request. Pure, so it is unit-tested. */
export function answerApproval(method: string, params: any, opts: Pick<RunOptions, 'shell' | 'verifyCommand' | 'profile'>): { result?: unknown; error?: { code: number; message: string } } {
  const policy = opts.shell?.policy ?? 'sandboxed';
  const deny = (why: string) => ({ error: { code: -32000, message: `Declined by Noctis: ${why}` } });
  switch (method) {
    case 'item/commandExecution/requestApproval': {
      const command = String(params?.command ?? '');
      if (policy === 'open') return { result: { decision: 'accept' } };
      if (params?.networkApprovalContext || /network/i.test(String(params?.reason ?? ''))) {
        return { result: { decision: opts.shell?.network && policy === 'sandboxed' ? 'accept' : 'decline' } };
      }
      if (policy === 'allowlist') return { result: { decision: command && commandAllowed(command, allowedCommands(opts)) ? 'accept' : 'decline' } };
      // Sandboxed: commands inside the sandbox never ask; a request means leaving it.
      return { result: { decision: 'decline' } };
    }
    case 'item/fileChange/requestApproval':
      return { result: { decision: opts.profile.readOnly ? 'decline' : 'accept' } };
    case 'execCommandApproval':
      return { result: { decision: policy === 'open' || (policy === 'allowlist' && commandAllowed([].concat(params?.command ?? []).join(' '), allowedCommands(opts))) ? 'approved' : { denied: { rejection: 'Not allowed by this agent\'s shell policy in Noctis.' } } } };
    case 'applyPatchApproval':
      return { result: { decision: opts.profile.readOnly ? { denied: { rejection: 'Read-only task.' } } : 'approved' } };
    case 'mcpServer/elicitation/request':
      return { result: { action: 'decline', content: null, _meta: null } };
    case 'item/permissions/requestApproval':
      return deny('extra permissions are not granted to agents; work inside the sandbox.');
    case 'item/tool/requestUserInput':
      return deny('ask the manager with the ask_manager tool instead.');
    default:
      return { error: { code: -32601, message: `Noctis does not handle ${method}` } };
  }
}

/** Codex app-server message -> Noctis events. Pure, so it is unit-tested. */
export function appEvents(method: string, params: any, t = now()): KaizenEvent[] {
  const item = params?.item ?? {};
  if (method === 'turn/started') return [{ t, kind: 'state', state: 'thinking', text: 'turn started' }];
  if (method === 'item/started') {
    if (item.type === 'commandExecution') return [{ t, kind: 'tool', state: 'focused', text: `run ${String(item.command ?? '').slice(0, 80)}` }];
    if (item.type === 'fileChange') return [{ t, kind: 'tool', state: 'focused', text: `edit ${(item.changes ?? []).map((c: any) => c.path).filter(Boolean).slice(0, 3).join(', ') || 'files'}` }];
    if (item.type === 'mcpToolCall') return [{ t, kind: 'tool', state: 'thinking', text: `${item.server}.${item.tool}` }];
    if (item.type === 'webSearch') return [{ t, kind: 'tool', state: 'thinking', text: `web search ${String(item.query ?? '').slice(0, 60)}` }];
    return [];
  }
  if (method === 'item/completed' && item.type === 'agentMessage' && item.text) return [{ t, kind: 'log', state: 'thinking', text: String(item.text).split('\n')[0]!.slice(0, 160) }];
  if (method === 'error' && params?.error?.message) return [{ t, kind: params.willRetry ? 'log' : 'error', state: params.willRetry ? 'thinking' : 'sad', text: String(params.error.message).slice(0, 200) }];
  return [];
}

/** Codex refuses a model the account does not have, often one left in its own config file. Say what to do. */
export function modelHelp(text: string): string | undefined {
  const model = text.match(/'([^'\n]+)' model is not supported/)?.[1];
  return model && `Your Codex account cannot use ${model}. Add --model <name> to this run, or change "model" in ~/.codex/config.toml. To see the models you have, open codex and type /model.`;
}

/** A usage limit in a Codex error, structured or in words. */
export function appLimit(error: any, t = now()) {
  const info = error?.codexErrorInfo;
  if (info === 'usageLimitExceeded' || info === 'sessionBudgetExceeded') return { at: t, text: String(error?.message ?? 'Codex usage limit reached').slice(0, 200), resetsAt: detectLimit(String(error?.message ?? ''), t)?.resetsAt };
  return detectLimit(String(error?.message ?? ''), t);
}

/** Codex waits for the network for ever. Long enough for Wi-Fi to come back, short enough that a person finds out. */
const OFFLINE_MS = 3 * 60_000;

export async function runCodexApp(bin: string, opts: RunOptions, offlineMs = OFFLINE_MS): Promise<AdapterResult> {
  const plan = codexAppPlan(opts);
  const child = spawn(bin, plan.args, { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } });
  let next = 1;
  const waiting = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();
  // After the turn ends Noctis closes stdin; a late reply or request must not write to it (that throws).
  let closed = false;
  const approvalLifetime = new AbortController();
  const approvalSignal = opts.signal ? AbortSignal.any([opts.signal, approvalLifetime.signal]) : approvalLifetime.signal;
  child.stdin.on('error', () => (closed = true));
  const send = (o: object) => {
    if (!closed && child.stdin.writable) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
  };
  const request = (method: string, params: unknown) =>
    new Promise<any>((ok, fail) => {
      if (closed) return fail(new Error('codex app-server is closed'));
      const id = next++;
      waiting.set(id, { ok, fail });
      send({ id, method, params });
    });

  let usage: Usage | undefined;
  let summary: string | undefined;
  let limitHit: AdapterResult['limitHit'];
  let failed = false;
  let threadId: string | undefined;
  let turnId: string | undefined;
  let finish!: (r: AdapterResult) => void;
  const done = new Promise<AdapterResult>((r) => (finish = r));
  let offline: NodeJS.Timeout | undefined;
  const end = (exitCode: number | null) => {
    clearTimeout(offline);
    approvalLifetime.abort();
    finish({ exitCode, usage, summary, failed, limitHit });
  };

  async function respond(msg: any) {
    let answer = answerApproval(msg.method, msg.params, opts);
    const { command, cwd, reason, networkApprovalContext } = msg.params ?? {};
    const host = networkApprovalContext?.host;
    // Only a concrete request that the sandbox declined goes to the person.
    if (msg.method === 'item/commandExecution/requestApproval' && opts.approve && !opts.profile.readOnly
      && (opts.shell?.policy ?? 'sandboxed') === 'sandboxed'
      && (answer.result as { decision?: string } | undefined)?.decision === 'decline'
      && (typeof command === 'string' && command.trim() || typeof host === 'string' && host.trim())
      && !approvalSignal.aborted) {
      const approved = await opts.approve({
        kind: networkApprovalContext ? 'network' : 'command',
        text: [command, host && `Host: ${host}`, `Folder: ${cwd ?? opts.cwd}`, reason].filter(Boolean).join('\n'),
        signal: approvalSignal,
      }).catch(() => false);
      if (approved && !approvalSignal.aborted) answer = { result: { decision: 'accept' } };
    }
    if (closed) return;
    if (msg.method.includes('Approval')) {
      const decision = JSON.stringify(answer.result ?? '');
      opts.onEvent({ t: now(), kind: 'log', text: `${decision.includes('accept') || decision.includes('approved') ? 'allowed' : 'refused'}: ${String(command ?? reason ?? msg.method).slice(0, 120)}` });
    }
    send(answer.error ? { id: msg.id, error: answer.error } : { id: msg.id, result: answer.result });
  }

  createInterface({ input: child.stdout }).on('line', (line) => {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id !== undefined && !msg.method) {
      const w = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) w?.fail(new Error(msg.error.message ?? 'app-server error'));
      else w?.ok(msg.result);
      return;
    }
    if (msg.id !== undefined && msg.method) {
      void respond(msg);
      return;
    }
    const p = msg.params ?? {};
    if (msg.method === 'error' && p.willRetry && /waiting for network/i.test(String(p.error?.message))) {
      offline ??= setTimeout(() => {
        failed = true;
        opts.onEvent({ t: now(), kind: 'error', state: 'sad', text: 'No connection to Codex. Check your network, then run this again.' });
        child.kill();
      }, offlineMs);
    } else if (/^item\/|^turn\//.test(msg.method)) {
      clearTimeout(offline);
      offline = undefined;
    }
    appEvents(msg.method, p).forEach(opts.onEvent);
    if (msg.method === 'item/completed' && p.item?.type === 'agentMessage' && p.item.text) summary = String(p.item.text);
    if (msg.method === 'thread/tokenUsage/updated' && p.tokenUsage?.total) {
      const u = p.tokenUsage.total;
      usage = mergeUsage(usage, { inputTokens: u.inputTokens, cachedTokens: u.cachedInputTokens, outputTokens: u.outputTokens });
    }
    if (msg.method === 'account/rateLimits/updated' && p.rateLimits) {
      const r = p.rateLimits;
      const w = (x: any) => (x ? { used_percent: x.usedPercent, window_minutes: x.windowDurationMins ?? undefined, resets_at: x.resetsAt ?? undefined } : undefined);
      const rateLimits = codexWindows({ primary: w(r.primary), secondary: w(r.secondary) });
      if (rateLimits) usage = mergeUsage(usage, { rateLimits });
      if (r.rateLimitReachedType) limitHit ??= { at: now(), text: `Codex ${r.rateLimitReachedType} limit reached`, resetsAt: Math.max(...[r.primary?.resetsAt, r.secondary?.resetsAt].filter(Boolean).map((s: number) => s * 1000), 0) || undefined };
    }
    if (msg.method === 'error' && !p.willRetry) {
      limitHit ??= appLimit(p.error) ?? undefined;
    }
    if (msg.method === 'turn/completed') {
      const turn = p.turn ?? {};
      if (turn.status !== 'completed') {
        failed = true;
        limitHit ??= appLimit(turn.error) ?? undefined;
        opts.onEvent({ t: now(), kind: 'error', state: 'sad', text: `stopped: ${String(turn.error?.message ?? turn.status).slice(0, 160)}` });
        const help = modelHelp(String(turn.error?.message ?? ''));
        if (help) opts.onEvent({ t: now(), kind: 'error', state: 'sad', text: help });
      } else {
        opts.onEvent({ t: now(), kind: 'usage', usage });
        opts.onEvent({ t: now(), kind: 'result', state: 'happy', text: 'agent finished' });
      }
      closed = true;
      child.stdin.end();
      setTimeout(() => child.kill(), 2_000).unref();
      end(failed ? 1 : 0);
    }
  });
  const stderr: string[] = [];
  createInterface({ input: child.stderr }).on('line', (l) => {
    stderr.push(l);
    if (stderr.length > 20) stderr.shift();
    if (!limitHit && detectLimit(l)) limitHit = detectLimit(l);
  });
  child.on('exit', (code) => {
    closed = true;
    for (const w of waiting.values()) w.fail(new Error(`codex app-server exited (${code})`));
    waiting.clear();
    if (!threadId || !turnId) failed = true;
    end(code ?? 1);
  });
  child.on('error', (err) => {
    failed = true;
    opts.onEvent({ t: now(), kind: 'error', state: 'sad', text: `codex app-server did not start: ${err.message}` });
    end(null);
  });

  const abort = () => {
    if (threadId && turnId) void request('turn/interrupt', { threadId, turnId }).catch(() => undefined);
    setTimeout(() => child.kill('SIGINT'), 3_000).unref();
  };
  if (opts.signal?.aborted) abort();
  opts.signal?.addEventListener('abort', abort, { once: true });

  try {
    await request('initialize', { clientInfo: { name: 'kaizen', title: 'Noctis', version: '1' }, capabilities: null });
    send({ method: 'initialized' });
    const started = await request('thread/start', {
      cwd: opts.cwd,
      sandbox: plan.sandbox,
      approvalPolicy: plan.approvalPolicy,
      ephemeral: true,
      developerInstructions: briefFor(opts, Boolean(opts.mcp)),
      ...(opts.profile.model ? { model: opts.profile.model } : {}),
    });
    threadId = started?.thread?.id;
    if (opts.profile.effort && started?.reasoningEffort && started.reasoningEffort !== opts.profile.effort) {
      opts.onEvent({ t: now(), kind: 'log', text: `Codex reported ${started.reasoningEffort} effort for ${started.model ?? 'the active model'} (requested ${opts.profile.effort}).` });
    }
    const turn = await request('turn/start', { threadId, input: [{ type: 'text', text: opts.prompt, text_elements: [] }] });
    turnId = turn?.turn?.id;
    void request('account/rateLimits/read', {}).then((r) => {
      const snap = r?.rateLimits ?? r;
      const w = (x: any) => (x ? { used_percent: x.usedPercent, window_minutes: x.windowDurationMins ?? undefined, resets_at: x.resetsAt ?? undefined } : undefined);
      const rateLimits = snap && codexWindows({ primary: w(snap.primary), secondary: w(snap.secondary) });
      if (rateLimits) usage = mergeUsage(usage, { rateLimits });
    }).catch(() => undefined);
  } catch (err) {
    failed = true;
    opts.onEvent({ t: now(), kind: 'error', state: 'sad', text: `codex app-server: ${(err as Error).message}${stderr.length ? ` (${stderr.at(-1)})` : ''}` });
    limitHit ??= detectLimit((err as Error).message) ?? undefined;
    child.kill();
  }
  const result = await done;
  opts.signal?.removeEventListener('abort', abort);
  return result;
}
