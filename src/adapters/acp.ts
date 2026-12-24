import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { KaizenEvent } from '../core/types.js';
import { allMcp, briefFor, now, type Adapter, type AdapterResult, type RunOptions } from './types.js';

/**
 * Any agent that speaks the Agent Client Protocol (ACP): Gemini CLI, Goose, Qwen Code, Kiro,
 * Cline, Copilot CLI, OpenCode, Hermes and the rest of the ACP registry. Noctis is the client:
 * it starts a session in the run's worktree, hands the agent `ask_manager` through `mcpServers`,
 * answers permission requests itself (read-only runs never get to edit), and serves file reads and
 * writes only inside the worktree. JSON-RPC 2.0, one message per line on stdio.
 */

export interface AcpSpec {
  id: string;
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  configDir?: string;
}

const WRITE_KINDS = new Set(['edit', 'delete', 'move', 'execute']);

/** A path the agent asked for, if it stays inside the run's checkout. */
export function insideCwd(cwd: string, path: string): string | undefined {
  if (typeof path !== 'string' || !isAbsolute(path)) return undefined;
  const root = safeReal(cwd) ?? resolve(cwd);
  const full = resolve(path);
  // Resolve symlinks on the deepest part that exists (a new file's folder, say), so neither a
  // link nor an OS-level alias such as macOS /var -> /private/var can point the agent outside.
  let head = full;
  const rest: string[] = [];
  while (!safeReal(head) && dirname(head) !== head) {
    rest.unshift(basename(head));
    head = dirname(head);
  }
  const real = join(safeReal(head) ?? head, ...rest);
  const rel = relative(root, real);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)) ? full : undefined;
}

function safeReal(p: string): string | undefined {
  try {
    return realpathSync(p);
  } catch {
    return undefined;
  }
}

/** The permission option Noctis picks: allow once, or reject when a read-only run wants to change things. */
export function choosePermission(options: Array<{ optionId: string; kind?: string }>, toolKind: string | undefined, readOnly: boolean): string | undefined {
  const want = readOnly && toolKind && WRITE_KINDS.has(toolKind) ? ['reject_once', 'reject_always'] : ['allow_once', 'allow_always'];
  return (options.find((o) => o.kind === want[0]) ?? options.find((o) => o.kind === want[1]))?.optionId;
}

export function acpAdapter(spec: AcpSpec): Adapter {
  return {
    id: spec.id,
    name: spec.name,
    bin: spec.command,
    configDir: spec.configDir ?? '',
    runnable: true,
    ignores: ['model', 'effort'],
    async run(opts: RunOptions): Promise<AdapterResult> {
      const child = spawn(spec.command, spec.args, { cwd: opts.cwd, env: { ...process.env, ...spec.env }, stdio: ['pipe', 'pipe', 'pipe'] });
      const emit = (e: Omit<KaizenEvent, 't'>) => opts.onEvent({ t: now(), ...e });
      let nextId = 1;
      const waiting = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();
      const send = (m: object) => { if (child.stdin.writable) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n'); };
      const request = (method: string, params: object) => new Promise<any>((ok, fail) => {
        const id = nextId++;
        waiting.set(id, { ok, fail });
        send({ id, method, params });
      });
      const exited = new Promise<number | null>((done) => {
        child.on('close', (code) => {
          for (const w of waiting.values()) w.fail(new Error(`${spec.name} exited${code === null ? '' : ` with code ${code}`}`));
          waiting.clear();
          done(code);
        });
        child.on('error', (err) => {
          for (const w of waiting.values()) w.fail(err);
          waiting.clear();
          done(null);
        });
      });
      let lastErr = '';
      createInterface({ input: child.stderr }).on('line', (l) => {
        const clean = l.replace(/\x1b\[[0-9;]*m/g, '').trim();
        if (!clean) return;
        if (/error|fail|denied|not found|database/i.test(clean)) lastErr = clean.slice(0, 160);
        emit({ kind: 'log', text: clean.slice(0, 200) });
      });

      let sessionId = '';
      let message = '';
      const tools = new Map<string, string>(); // toolCallId -> kind

      const handle = async (m: any) => {
        // A response to one of our requests.
        if (m.id !== undefined && !m.method) {
          const w = waiting.get(m.id);
          waiting.delete(m.id);
          if (m.error) w?.fail(new Error(String(m.error.message ?? 'agent error')));
          else w?.ok(m.result);
          return;
        }
        const p = m.params ?? {};
        if (m.method === 'session/update') {
          const u = p.update ?? {};
          if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
            const before = message;
            message += u.content.text ?? '';
            if (!before.trim() && message.trim()) emit({ kind: 'log', state: 'thinking', text: message.trim().split('\n')[0]!.slice(0, 160) });
          } else if (u.sessionUpdate === 'tool_call') {
            tools.set(u.toolCallId, u.kind);
            emit({ kind: 'tool', state: WRITE_KINDS.has(u.kind) ? 'focused' : 'thinking', text: String(u.title ?? u.kind ?? 'tool').slice(0, 120) });
          } else if (u.sessionUpdate === 'tool_call_update' && u.status === 'failed') {
            emit({ kind: 'log', text: `tool failed: ${String(u.title ?? u.toolCallId).slice(0, 120)}` });
          } else if (u.sessionUpdate === 'plan' && Array.isArray(u.entries)) {
            emit({ kind: 'log', state: 'thinking', text: `plan: ${u.entries.map((e: any) => e.content).join(' · ').slice(0, 160)}` });
          }
          return;
        }
        if (m.id === undefined) return; // other notifications
        const reply = (result: unknown) => send({ id: m.id, result });
        const refuse = (message: string, code = -32000) => send({ id: m.id, error: { code, message } });
        try {
          if (m.method === 'session/request_permission') {
            const kind = p.toolCall?.kind ?? tools.get(p.toolCall?.toolCallId);
            const optionId = choosePermission(p.options ?? [], kind, Boolean(opts.profile.readOnly));
            if (optionId && readOnlyRefused(kind)) emit({ kind: 'log', text: `refused ${kind} in a read-only run` });
            return reply({ outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } });
          }
          if (m.method === 'fs/read_text_file') {
            const file = insideCwd(opts.cwd, p.path);
            if (!file) return refuse('Noctis only shares files inside this run\'s checkout.');
            let text = await readFile(file, 'utf8');
            if (p.line || p.limit) text = text.split('\n').slice(Math.max(0, (p.line ?? 1) - 1), p.limit ? Math.max(0, (p.line ?? 1) - 1) + p.limit : undefined).join('\n');
            return reply({ content: text });
          }
          if (m.method === 'fs/write_text_file') {
            if (opts.profile.readOnly) return refuse('This is a read-only run: no file changes.');
            const file = insideCwd(opts.cwd, p.path);
            if (!file) return refuse('Noctis only allows writes inside this run\'s checkout.');
            await writeFile(file, String(p.content ?? ''));
            emit({ kind: 'tool', state: 'focused', text: `write ${relative(opts.cwd, file)}` });
            return reply(null);
          }
          return refuse(`Noctis does not offer ${m.method}.`, -32601);
        } catch (err) {
          return refuse((err as Error).message);
        }
      };
      const readOnlyRefused = (kind?: string) => Boolean(opts.profile.readOnly && kind && WRITE_KINDS.has(kind));
      createInterface({ input: child.stdout }).on('line', (line) => {
        if (!line.trim()) return;
        let m: unknown;
        try {
          m = JSON.parse(line);
        } catch {
          return emit({ kind: 'log', text: line.slice(0, 200) });
        }
        void handle(m);
      });
      opts.signal?.addEventListener('abort', () => {
        if (sessionId) send({ method: 'session/cancel', params: { sessionId } });
        setTimeout(() => child.kill('SIGTERM'), 3000).unref();
      }, { once: true });

      // Setup must answer in time; a broken install otherwise hangs the whole plan.
      const within = <T>(p: Promise<T>, what: string, ms = 90_000) => Promise.race([p, new Promise<T>((_, fail) => setTimeout(() => fail(new Error(`${what} got no answer in ${ms / 1000}s${lastErr ? ` (${lastErr})` : ''}`)), ms).unref())]);
      try {
        const init = await within(request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false } }), 'start-up');
        const mcpServers = allMcp(opts).map((s) => ({ name: s.name, command: s.command, args: s.args, env: Object.entries(s.env).map(([name, value]) => ({ name, value })) }));
        const newSession = () => within(request('session/new', { cwd: opts.cwd, mcpServers }), 'session/new');
        let session;
        try {
          session = await newSession();
        } catch (err) {
          // Agents that list auth methods (Hermes: "use the configured credentials") want authenticate first.
          const method = (init?.authMethods ?? [])[0]?.id;
          if (!method || !/auth/i.test((err as Error).message)) throw err;
          await within(request('authenticate', { methodId: method }), 'authenticate');
          session = await newSession();
        }
        sessionId = String(session?.sessionId ?? '');
        emit({ kind: 'state', state: 'thinking', text: `${spec.name} session ${sessionId.slice(0, 8)}` });
        const prompt = `${briefFor(opts, Boolean(opts.mcp))}\n\nTask: ${opts.prompt}`;
        const result = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] });
        const stop = String(result?.stopReason ?? 'end_turn');
        const failed = stop !== 'end_turn';
        emit({ kind: failed ? 'error' : 'result', state: failed ? 'sad' : 'happy', text: failed ? `stopped: ${stop}` : 'agent finished' });
        child.stdin.end();
        setTimeout(() => child.kill('SIGTERM'), 1500).unref();
        await exited;
        return { exitCode: failed ? 1 : 0, summary: message.trim() || undefined, failed };
      } catch (err) {
        const text = (err as Error).message;
        const hint = /auth|login|sign.?in|credential|unauthori/i.test(text) ? ` Sign in to ${spec.name} once in a terminal, then try again.` : '';
        emit({ kind: 'error', state: 'sad', text: `${spec.name}: ${text.replace(/\.$/, '')}.${hint}`.slice(0, 300) });
        child.kill('SIGTERM');
        await exited;
        return { exitCode: 1, failed: true };
      }
    },
  };
}
