import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { createInterface } from 'node:readline';
import { EventFeed, type AgentSession, type SessionAnswer, type SessionEvent, type SessionOptions } from '../core/session.js';
import { planEnv } from '../core/claude-login.js';
import { buildClaudeArgs, parseClaudeLine } from './claude.js';

const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

function imageBlock(path: string): object {
  const type = IMAGE_TYPES[extname(path).toLowerCase()];
  if (!type) throw new Error(`Claude reads PNG, JPEG, GIF and WebP images, not ${path}.`);
  return { type: 'image', source: { type: 'base64', media_type: type, data: readFileSync(path).toString('base64') } };
}

/** What an edit changed, from the structured result Claude Code sends beside a tool's text output. */
export function claudeDiff(result: any): { path: string; patch: string } | undefined {
  if (typeof result?.filePath !== 'string' || !Array.isArray(result.structuredPatch)) return undefined;
  const hunks = result.structuredPatch.map((h: any) => [`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, ...h.lines].join('\n'));
  // A new file comes with its content and no hunks.
  if (!hunks.length && result.type === 'create' && typeof result.content === 'string' && result.content) {
    const lines = result.content.replace(/\n$/, '').split('\n');
    hunks.push([`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l: string) => `+${l}`)].join('\n'));
  }
  return hunks.length ? { path: result.filePath, patch: hunks.join('\n') } : undefined;
}

export async function openClaudeSession(bin: string, opts: SessionOptions, flags: Set<string>): Promise<AgentSession> {
  const id = opts.resume && !opts.resume.fork ? opts.resume.id : randomUUID();
  const sessionFlags = new Set(flags);
  sessionFlags.delete('--permission-prompts');
  const args = buildClaudeArgs({ ...opts, prompt: '' }, sessionFlags);
  args.splice(1, 1); // Stream-json input owns the prompt.
  args.push('--input-format', 'stream-json', '--include-partial-messages', '--replay-user-messages', '--permission-prompt-tool', 'stdio');
  if (opts.resume) args.push('--resume', opts.resume.id);
  if (opts.resume?.fork) args.push('--fork-session');
  if (!opts.resume || opts.resume.fork) args.push('--session-id', id);

  const plan = await planEnv(bin);
  const child = spawn(bin, args, {
    cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...plan, ...(opts.mcp || opts.servers?.length ? { MCP_TOOL_TIMEOUT: '900000' } : {}) },
  });
  const events = new EventFeed();
  const controls = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();
  const approvals = new Map<string, { controlId: string; answer: (answer: SessionAnswer) => void }>();
  const tools = new Map<string, string>();
  let active: { uuid: string; accepted: boolean; resolve: () => void; reject: (error: Error) => void } | undefined;
  let interrupted = false;
  let streamedText = false;
  let closing = false;
  let ended = false;
  let stderr = '';

  function write(message: object): void {
    if (ended || !child.stdin.writable) throw new Error('Claude session is closed.');
    child.stdin.write(JSON.stringify(message) + '\n');
  }
  function control(subtype: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const requestId = randomUUID();
      const deadline = setTimeout(() => {
        controls.delete(requestId);
        reject(new Error(`Claude did not acknowledge ${subtype}.`));
      }, 15_000);
      controls.set(requestId, {
        resolve() { clearTimeout(deadline); resolve(); },
        reject(error) { clearTimeout(deadline); reject(error); },
      });
      try {
        write({ type: 'control_request', request_id: requestId, request: { subtype } });
      } catch (error) {
        controls.get(requestId)?.reject(error as Error);
        controls.delete(requestId);
      }
    });
  }
  function sendControlResponse(requestId: string, response: object): void {
    write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
  }
  function acceptTurn(): void {
    if (!active || active.accepted) return;
    active.accepted = true;
    events.push({ type: 'turn', state: 'started' });
    active.resolve();
  }
  function finish(error?: string): void {
    if (ended) return;
    ended = true;
    const reason = new Error(error ?? 'Claude session is closed.');
    for (const request of controls.values()) request.reject(reason);
    controls.clear();
    approvals.clear();
    active?.reject(reason);
    active = undefined;
    events.push({ type: 'closed', ...(error ? { error } : {}) });
  }

  function ask(requestId: string, request: any): void {
    const name: string = request.tool_name ?? 'Tool';
    const input = request.input ?? {};
    const toolUseID = request.tool_use_id;
    const deny = (message: string) => sendControlResponse(requestId, { behavior: 'deny', message, toolUseID });
    if (closing || request.subtype !== 'can_use_tool' || (opts.profile.readOnly && name === 'Bash')) {
      deny('Noctis declined this permission request.');
      return;
    }
    if (name === 'AskUserQuestion' && Array.isArray(input.questions) && input.questions.length > 0) {
      const answers: Record<string, string> = Object.create(null);
      let remaining = input.questions.length;
      let refused = false;
      for (const [index, question] of input.questions.entries()) {
        const key = `${requestId}:${index}`;
        approvals.set(key, { controlId: requestId, answer: (answer) => {
          if (answer.type === 'allow') throw new Error('This question needs a text answer or refusal.');
          if (answer.type === 'text') answers[question.question] = answer.text;
          else refused = true;
          if (--remaining === 0) {
            if (refused) deny('The user declined to answer.');
            else sendControlResponse(requestId, { behavior: 'allow', updatedInput: { ...input, answers }, toolUseID });
          }
        } });
        const text = [question.question, ...(question.options ?? []).map((option: any) => option.label)].filter(Boolean).join('\n');
        events.push({ type: 'request', id: key, kind: 'question', text });
      }
      return;
    }

    const kind: Extract<SessionEvent, { type: 'request' }>['kind'] =
      name === 'Bash' ? 'command' : ['WebFetch', 'WebSearch', 'SandboxNetworkAccess'].includes(name) ? 'network' : 'file';
    approvals.set(requestId, { controlId: requestId, answer: (answer) => {
      if (answer.type === 'text') throw new Error('This request needs allow or refuse.');
      if (answer.type === 'allow') sendControlResponse(requestId, { behavior: 'allow', updatedInput: input, toolUseID });
      else deny(`The user refused this, so it did not run.${answer.why ? ` Their reason: ${answer.why}` : ''}`);
    } });
    events.push({ type: 'request', id: requestId, kind, text: `${name} ${JSON.stringify(input)}` });
  }

  function message(msg: any, line: string): void {
    if (msg.type === 'control_response') {
      const response = msg.response;
      const call = controls.get(response.request_id);
      controls.delete(response.request_id);
      if (response.subtype === 'success') call?.resolve();
      else call?.reject(new Error(String(response.error ?? 'Claude rejected the control request.')));
    } else if (msg.type === 'control_request') {
      ask(msg.request_id, msg.request);
    } else if (msg.type === 'control_cancel_request') {
      for (const [key, pending] of approvals) {
        if (pending.controlId === msg.request_id) {
          approvals.delete(key);
          events.push({ type: 'request-cancelled', id: key });
        }
      }
    } else if (msg.type === 'system' && msg.subtype === 'init' && msg.session_id !== id) {
      throw new Error('Claude returned a different session ID.');
    } else if (msg.type === 'stream_event') {
      const { event } = msg;
      if (event.type === 'message_start') streamedText = false;
      if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
        acceptTurn();
        streamedText = true;
        events.push({ type: 'text', delta: event.delta.text });
      }
    } else if (msg.type === 'assistant') {
      acceptTurn();
      for (const block of msg.message?.content ?? []) {
        if (block.type === 'text' && !streamedText && block.text) {
          events.push({ type: 'text', delta: block.text });
        } else if (block.type === 'tool_use' && !tools.has(block.id)) {
          tools.set(block.id, block.name);
          events.push({ type: 'tool', id: block.id, name: block.name, state: 'running', input: JSON.stringify(block.input) });
        }
      }
    } else if (msg.type === 'user') {
      if (msg.isReplay && active?.uuid === msg.uuid) acceptTurn();
      for (const block of Array.isArray(msg.message?.content) ? msg.message.content : []) {
        if (block.type !== 'tool_result') continue;
        const name = tools.get(block.tool_use_id);
        if (!name) continue;
        tools.delete(block.tool_use_id);
        const output = typeof block.content === 'string' ? block.content : JSON.stringify(block.content);
        events.push({ type: 'tool', id: block.tool_use_id, name, state: block.is_error ? 'failed' : 'done', output });
        const diff = block.is_error ? undefined : claudeDiff(msg.tool_use_result);
        if (diff) events.push({ type: 'diff', ...diff });
      }
    } else if (msg.type === 'result') {
      acceptTurn();
      active = undefined;
      approvals.clear();
      tools.clear();
      const parsed = parseClaudeLine(line);
      if (parsed.usage) events.push({ type: 'usage', usage: parsed.usage });
      if (interrupted || msg.terminal_reason === 'aborted_streaming') {
        events.push({ type: 'turn', state: 'interrupted' });
      } else if (parsed.failed) {
        const error = msg.result || msg.errors?.join('\n') || msg.subtype || 'Claude turn failed.';
        events.push({ type: 'turn', state: 'failed', error, limitHit: parsed.limitHit });
      } else {
        events.push({ type: 'turn', state: 'done' });
      }
      interrupted = false;
    }
  }

  createInterface({ input: child.stdout }).on('line', (line) => {
    if (ended) return;
    try {
      message(JSON.parse(line), line);
    } catch (error) {
      finish(`Invalid Claude stream-json message: ${(error as Error).message}`);
      child.kill();
    }
  });
  createInterface({ input: child.stderr }).on('line', (line) => { stderr = line; });
  child.stdin.on('error', (error) => finish(error.message));
  child.on('error', (error) => finish(error.message));
  const exited = new Promise<void>((resolve) => child.once('close', (code, signal) => {
    finish(closing ? undefined : stderr || `Claude exited (${code ?? signal}).`);
    resolve();
  }));

  let closeResult: Promise<void> | undefined;
  function close(): Promise<void> {
    if (closeResult) return closeResult;
    closing = true;
    for (const pending of approvals.values()) {
      try { pending.answer({ type: 'refuse' }); } catch { /* transport already closed */ }
    }
    approvals.clear();
    child.stdin.end();
    const terminate = setTimeout(() => child.kill('SIGTERM'), 1_000).unref();
    const kill = setTimeout(() => child.kill('SIGKILL'), 3_000).unref();
    closeResult = exited.finally(() => { clearTimeout(terminate); clearTimeout(kill); });
    return closeResult;
  }

  try {
    await control('initialize');
    events.push({ type: 'ready', id, model: opts.profile.model, effort: opts.profile.effort });
    return {
      id, events, can: { steer: false, fork: true, compact: false },
      async send(input) {
        if (closing || ended) throw new Error('Claude session is closed.');
        if (active) throw new Error('Claude cannot steer an active turn. Interrupt it or wait for it to finish.');
        const content = input.map((item) => {
          return item.type === 'text' ? { type: 'text', text: item.text } : imageBlock(item.path);
        });
        if (!content.length) throw new Error('Send at least one message or image to Claude.');
        streamedText = false;
        const uuid = randomUUID();
        await new Promise<void>((resolve, reject) => {
          const deadline = setTimeout(() => {
            reject(new Error('Claude did not acknowledge the user message.'));
            void close();
          }, 30_000);
          active = {
            uuid, accepted: false,
            resolve() { clearTimeout(deadline); resolve(); },
            reject(error) { clearTimeout(deadline); reject(error); },
          };
          try {
            write({ type: 'user', uuid, session_id: id, parent_tool_use_id: null, message: { role: 'user', content } });
          } catch (error) {
            active.reject(error as Error);
            active = undefined;
          }
        });
        return 'started';
      },
      async interrupt() {
        if (!active || closing || ended || interrupted) return;
        interrupted = true;
        try { await control('interrupt'); }
        catch (error) { interrupted = false; throw error; }
      },
      async compact() { throw new Error('Claude stream-json compaction is not supported.'); },
      async fork() {
        if (closing || ended) throw new Error('Claude session is closed.');
        if (active) throw new Error('Wait for the active Claude turn before forking.');
        return openClaudeSession(bin, { ...opts, resume: { id, fork: true } }, flags);
      },
      async answer(requestId, answer) {
        const pending = approvals.get(requestId);
        if (!pending) throw new Error('No pending Claude request with that ID.');
        pending.answer(answer);
        approvals.delete(requestId);
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
