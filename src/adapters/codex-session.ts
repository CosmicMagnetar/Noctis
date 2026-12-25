import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { EventFeed, type AgentSession, type SessionAnswer, type SessionEvent, type SessionOptions } from '../core/session.js';
import { appLimit, codexAppPlan } from './codex-app.js';

type Reply = (response: { result: unknown } | { error: { code: number; message: string } }) => void;

/** Codex sends a real diff for an edit, but only the plain content for a file it adds or deletes. */
export function codexPatch(change: { diff: string; kind?: { type?: string } }): string {
  const mark = change.kind?.type === 'add' ? '+' : change.kind?.type === 'delete' ? '-' : '';
  if (!mark || !change.diff || change.diff.startsWith('@@')) return change.diff;
  const lines = change.diff.replace(/\n$/, '').split('\n');
  const range = `1,${lines.length}`;
  return [mark === '+' ? `@@ -0,0 +${range} @@` : `@@ -${range} +0,0 @@`, ...lines.map((l) => mark + l)].join('\n');
}

export async function openCodexSession(bin: string, opts: SessionOptions): Promise<AgentSession> {
  const plan = codexAppPlan(opts);
  const child = spawn(bin, plan.args, { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  const events = new EventFeed();
  let id: string | undefined;
  let active: string | undefined;
  let lastCompleted: string | undefined;
  let completeCompaction: ((error?: Error) => void) | undefined;
  let closing = false;
  let ended = false;
  let nextId = 1;
  let operations = Promise.resolve();
  const early: Array<{ method: string; params: any }> = [];
  const streamed = new Set<string>();
  const waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  const approvals = new Map<string, (answer: SessionAnswer) => void>();
  const enqueue = <T>(action: () => Promise<T>): Promise<T> => {
    const result = operations.then(action);
    operations = result.then(() => undefined, () => undefined);
    return result;
  };

  const write = (message: object): void => {
    if (ended || !child.stdin.writable) throw new Error('Codex session is closed.');
    child.stdin.write(JSON.stringify(message) + '\n');
  };
  const request = (method: string, params: object): Promise<any> => new Promise((resolve, reject) => {
    if (closing) return reject(new Error('Codex session is closing.'));
    const requestId = nextId++;
    const deadline = setTimeout(() => {
      waiting.delete(requestId);
      reject(new Error(`Codex did not reply to ${method}.`));
    }, 15_000);
    waiting.set(requestId, {
      resolve(value) { clearTimeout(deadline); resolve(value); },
      reject(error) { clearTimeout(deadline); reject(error); },
    });
    try {
      write({ id: requestId, method, params });
    } catch (error) {
      waiting.get(requestId)?.reject(error as Error);
      waiting.delete(requestId);
    }
  });

  const finish = (error?: string) => {
    if (ended) return;
    ended = true;
    for (const call of waiting.values()) call.reject(new Error(error ?? 'Codex session is closed.'));
    waiting.clear();
    completeCompaction?.(new Error(error ?? 'Codex session is closed.'));
    completeCompaction = undefined;
    approvals.clear();
    events.push({ type: 'closed', ...(error ? { error } : {}) });
  };
  let stderr = '';
  createInterface({ input: child.stderr }).on('line', (line) => { stderr = line; });
  child.stdin.on('error', (error) => finish(error.message));
  child.on('error', (error) => finish(error.message));
  const exited = new Promise<void>((resolve) => child.once('close', (code, signal) => {
    finish(closing ? undefined : stderr || `Codex app-server exited (${code ?? signal}).`);
    resolve();
  }));

  function handleRequest(method: string, p: any, reply: Reply, key: string): void {
    if (closing) return reply({ error: { code: -32000, message: 'Noctis session is closing.' } });
    let kind: Extract<SessionEvent, { type: 'request' }>['kind'];
    let text: string;
    switch (method) {
      case 'item/commandExecution/requestApproval':
        kind = p.networkApprovalContext ? 'network' : 'command';
        text = [p.command, p.networkApprovalContext?.host, p.reason].filter(Boolean).join('\n');
        break;
      case 'item/fileChange/requestApproval':
        if (opts.profile.readOnly) return reply({ result: { decision: 'decline' } });
        kind = 'file';
        text = p.reason ?? p.grantRoot ?? 'Apply file changes';
        break;
      case 'item/tool/requestUserInput': {
        const questions = p.questions ?? [];
        if (!questions.length) return reply({ result: { answers: {} } });
        const answers: Record<string, { answers: string[] }> = Object.create(null);
        let remaining = questions.length;
        for (const [index, question] of questions.entries()) {
          const requestId = `${key}:${index}`;
          approvals.set(requestId, (answer) => {
            if (answer.type === 'allow') throw new Error('This question needs a text answer or refusal.');
            answers[question.id] = { answers: answer.type === 'text' ? [answer.text] : [] };
            if (--remaining === 0) reply({ result: { answers } });
          });
          const text = [question.question, ...(question.options ?? []).map((option: any) => option.label)].filter(Boolean).join('\n');
          events.push({ type: 'request', id: requestId, kind: 'question', text });
        }
        return;
      }
      default:
        return reply({ error: { code: -32601, message: `Noctis does not support answering ${method} here.` } });
    }
    approvals.set(key, (answer) => {
      if (answer.type === 'text') throw new Error('This request needs allow or refuse.');
      reply({ result: { decision: answer.type === 'allow' ? 'accept' : 'decline' } });
    });
    events.push({ type: 'request', id: key, kind, text: text || method });
  }

  function notify(method: string, p: any): void {
    if (p.threadId && id && p.threadId !== id) return;
    if (method === 'turn/started') {
      active = p.turn.id;
      events.push({ type: 'turn', state: 'started' });
    } else if (method === 'turn/completed') {
      lastCompleted = p.turn.id;
      if (active === lastCompleted) active = undefined;
      completeCompaction?.(p.turn.status === 'completed'
        ? undefined
        : new Error(p.turn.error?.message ?? `Codex compaction ${p.turn.status}.`));
      completeCompaction = undefined;
      streamed.clear();
      if (p.turn.status === 'failed') {
        events.push({ type: 'turn', state: 'failed', error: p.turn.error?.message ?? 'Codex turn failed.', limitHit: appLimit(p.turn.error) ?? undefined });
      } else {
        events.push({ type: 'turn', state: p.turn.status === 'interrupted' ? 'interrupted' : 'done' });
      }
    } else if (method === 'item/agentMessage/delta' && typeof p.delta === 'string') {
      streamed.add(p.itemId);
      events.push({ type: 'text', delta: p.delta });
    } else if (method === 'item/started' || method === 'item/completed') {
      const item = p.item;
      const done = method === 'item/completed';
      if (item.type === 'agentMessage' && done && !streamed.has(item.id) && item.text) {
        events.push({ type: 'text', delta: item.text });
      }
      emitTool(events, item, done);
    } else if (method === 'thread/tokenUsage/updated' && p.tokenUsage?.total) {
      const total = p.tokenUsage.total;
      events.push({ type: 'usage', usage: { inputTokens: total.inputTokens, cachedTokens: total.cachedInputTokens, outputTokens: total.outputTokens } });
    }
  }

  createInterface({ input: child.stdout }).on('line', (line) => {
    if (ended) return;
    try {
      const message = JSON.parse(line);
      if (message.method && message.id !== undefined) {
        handleRequest(message.method, message.params ?? {}, (response) => write({ id: message.id, ...response }), JSON.stringify(message.id));
      } else if (message.id !== undefined) {
        const call = waiting.get(message.id);
        waiting.delete(message.id);
        if (message.error) call?.reject(new Error(message.error.message));
        else call?.resolve(message.result);
      } else if (message.method) {
        if (id) notify(message.method, message.params ?? {});
        else early.push({ method: message.method, params: message.params ?? {} });
      }
    } catch (error) {
      finish(`Invalid Codex app-server message: ${(error as Error).message}`);
      child.kill();
    }
  });

  let closeResult: Promise<void> | undefined;
  function close(): Promise<void> {
    if (closeResult) return closeResult;
    closing = true;
    for (const reply of approvals.values()) {
      try { reply({ type: 'refuse' }); } catch { /* transport already closed */ }
    }
    approvals.clear();
    child.stdin.end();
    const terminate = setTimeout(() => child.kill('SIGTERM'), 1_000).unref();
    const kill = setTimeout(() => child.kill('SIGKILL'), 3_000).unref();
    closeResult = exited.finally(() => { clearTimeout(terminate); clearTimeout(kill); });
    return closeResult;
  }

  try {
    await request('initialize', { clientInfo: { name: 'ellery', title: 'Noctis', version: '1' }, capabilities: null });
    write({ method: 'initialized' });
    const method = opts.resume?.fork ? 'thread/fork' : opts.resume ? 'thread/resume' : 'thread/start';
    const result = await request(method, {
      cwd: opts.cwd,
      sandbox: plan.sandbox,
      approvalPolicy: plan.approvalPolicy,
      ...(opts.profile.model ? { model: opts.profile.model } : {}),
      ...(opts.resume ? { threadId: opts.resume.id, excludeTurns: true } : {}),
    });
    const threadId = result?.thread?.id;
    if (typeof threadId !== 'string' || !threadId) throw new Error(`Codex did not return a thread ID for ${method}.`);
    id = threadId;
    events.push({ type: 'ready', id: threadId, model: result.model, effort: result.reasoningEffort ?? opts.profile.effort });
    for (const { method, params } of early.splice(0)) notify(method, params);

    return {
      id: threadId, events, can: { steer: true, fork: true, compact: true },
      send: (input) => enqueue(async () => {
        if (completeCompaction) throw new Error('Codex is compacting this session.');
        const items = input.map((item) => item.type === 'text'
          ? { type: 'text', text: item.text, text_elements: [] }
          : { type: 'localImage', path: item.path });
        if (active) {
          await request('turn/steer', { threadId, expectedTurnId: active, input: items });
          return 'steered';
        }
        const result = await request('turn/start', { threadId, input: items });
        if (result.turn.status === 'inProgress' && lastCompleted !== result.turn.id) active = result.turn.id;
        return 'started';
      }),
      interrupt: () => enqueue(async () => {
        const turnId = active;
        // turn/start can acknowledge before the engine has registered the interruptible turn.
        for (let attempt = 0; turnId && active === turnId; attempt++) {
          try {
            await request('turn/interrupt', { threadId, turnId });
            return;
          } catch (error) {
            if ((error as Error).message !== 'no active turn to interrupt' || attempt === 5) throw error;
            await delay(50);
          }
        }
      }),
      compact: () => enqueue(async () => {
        if (active || completeCompaction) throw new Error('Wait for the active Codex turn before compacting.');
        const completed = new Promise<Error | undefined>((resolve) => { completeCompaction = resolve; });
        try { await request('thread/compact/start', { threadId }); }
        catch (error) { completeCompaction = undefined; throw error; }
        return { completed };
      }).then(async ({ completed }) => {
        const error = await completed;
        if (error) throw error;
      }),
      fork: () => enqueue(async () => {
        if (closing || ended) throw new Error('Codex session is closed.');
        if (active || completeCompaction) throw new Error('Wait for the active Codex turn before forking.');
        return openCodexSession(bin, { ...opts, resume: { id: threadId, fork: true } });
      }),
      async answer(requestId, answer) {
        const reply = approvals.get(requestId);
        if (!reply) throw new Error('No pending Codex request with that ID.');
        reply(answer);
        approvals.delete(requestId);
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

function emitTool(events: EventFeed, item: any, done: boolean): void {
  let name: string;
  let input: string | undefined;
  let output: string | undefined;
  switch (item.type) {
    case 'commandExecution':
      name = 'Bash';
      input = item.command;
      output = item.aggregatedOutput ?? undefined;
      break;
    case 'fileChange':
      name = 'Edit';
      if (done) for (const change of item.changes ?? []) {
        events.push({ type: 'diff', path: change.path, patch: codexPatch(change) });
      }
      break;
    case 'mcpToolCall':
    case 'dynamicToolCall':
      name = item.server ? `${item.server}.${item.tool}` : item.tool;
      input = JSON.stringify(item.arguments);
      if (done) output = JSON.stringify(item.result ?? item.contentItems ?? item.error ?? undefined);
      break;
    case 'webSearch':
      name = 'WebSearch';
      input = item.query;
      break;
    case 'contextCompaction':
      name = 'Compact';
      break;
    default:
      return;
  }
  const failed = item.status === 'failed' || item.status === 'declined' || item.success === false;
  events.push({ type: 'tool', id: item.id, name, state: done ? failed ? 'failed' : 'done' : 'running', input, output });
}
