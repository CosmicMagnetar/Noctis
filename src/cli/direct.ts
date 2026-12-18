import { createInterface } from 'node:readline';
import { openDirectSession } from '../core/direct-session.js';
import { stripVTControlCharacters } from 'node:util';
import type { AgentSession, SessionEvent } from '../core/session.js';
import type { Effort, HarnessId } from '../core/types.js';

type Request = Extract<SessionEvent, { type: 'request' }>;

const safeText = (text: string) => stripVTControlCharacters(text).replace(/[\p{Cc}\p{Cf}]/gu, (character) =>
  character === '\n' || character === '\t' ? character : '',
);

export async function directConversation(session: AgentSession, input: AsyncIterable<string>, write: (text: string) => void, stopInput: () => void, signInHint?: string): Promise<number> {
  const requests = new Map<string, Request>();
  let nextRequest = 1;
  let failed = false;
  const output = (text: string) => write(safeText(text));
  const report = (err: unknown) => output(`\n${err instanceof Error ? err.message : String(err)}\n`);
  const reading = (async () => {
    try {
      for await (const event of session.events) {
        if (event.type === 'ready') output(`Session ${event.id}${event.model ? ` · ${event.model}` : ''}\n`);
        if (event.type === 'text') output(event.delta);
        if (event.type === 'tool' && event.state === 'running') output(`\nTool · ${event.name}\n`);
        if (event.type === 'diff') output(`\n${event.path}\n${event.patch}\n`);
        if (event.type === 'turn' && event.state !== 'started') {
          requests.clear();
          failed = event.state === 'failed';
          output(event.state === 'failed' ? `\nTurn failed · ${event.error}\n` : `\nTurn ${event.state}\n`);
          if (event.state === 'failed' && signInHint && /authenticate|oauth|login|sign.in/i.test(event.error)) output(signInHint + '\n');
        }
        if (event.type === 'request-cancelled') {
          for (const [number, request] of requests) if (request.id === event.id) requests.delete(number);
        }
        if (event.type === 'request') {
          const number = String(nextRequest++);
          requests.set(number, event);
          output(`\nRequest ${number} · ${event.kind}\n${event.text}\n`);
          output(event.kind === 'question' ? `/answer ${number} <text> or /refuse ${number}\n` : `/allow ${number} or /refuse ${number}\n`);
        }
        if (event.type === 'closed' && event.error) {
          failed = true;
          report(event.error);
        }
      }
    } catch (err) {
      failed = true;
      report(err);
    } finally {
      stopInput();
    }
  })();
  try {
    for await (const raw of input) {
      const line = raw.trim();
      if (!line) continue;
      if (line === '/exit') break;
      if (line === '/interrupt') {
        await session.interrupt().catch(report);
        continue;
      }
      if (line === '/compact') {
        await session.compact().catch(report);
        continue;
      }
      const response = /^\/(allow|refuse|answer)(?:\s+(\d+))?(?:\s+(.*))?$/.exec(line);
      if (response) {
        const [, action, number, text] = response;
        const request = number && requests.get(number);
        if (!request || (action === 'allow' && (request.kind === 'question' || text)) ||
          (action === 'answer' && (request.kind !== 'question' || !text)) ||
          (action === 'refuse' && text)) {
          output('Use the action and request number shown above.\n');
          continue;
        }
        requests.delete(number);
        await session.answer(request.id, action === 'allow' ? { type: 'allow' }
          : action === 'refuse' ? { type: 'refuse' } : { type: 'text', text: text! }).catch(report);
        continue;
      }
      void session.send([{ type: 'text', text: line }]).catch(report);
    }
  } finally {
    try {
      await session.close();
    } finally {
      await reading;
    }
  }
  return failed ? 1 : 0;
}

export async function runDirect(repo: string, harness: HarnessId, options: { model?: string; effort?: Effort; resume?: string }): Promise<number> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run ellery with in an interactive terminal.');
  const session = await openDirectSession(repo, harness, options);
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  terminal.once('SIGINT', () => terminal.close());
  process.stdout.write('Live session in your current checkout. Use /interrupt to stop a turn or /exit to close.\n');
  try {
    const signIn = harness === 'claude' ? 'Open Claude Code and run /login, then reconnect.'
      : harness === 'codex' ? 'Run codex login, then reconnect.' : undefined;
    return await directConversation(session, terminal, (text) => process.stdout.write(text), () => terminal.close(), signIn);
  } finally {
    terminal.close();
    process.stdin.unref();
  }
}
