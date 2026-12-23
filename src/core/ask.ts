import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { McpSpec } from '../adapters/types.js';

/**
 * The local endpoint behind `ask_manager`. Bound to 127.0.0.1 on a random port with a random
 * token for one orchestration, so only the agents Noctis started can reach it.
 */
export interface AskServer {
  url: string;
  spec(subtaskId: string): McpSpec;
  close(): Promise<void>;
}

export type AskHandler = (question: string, subtaskId: string) => Promise<string>;
/** Messages waiting for a part (the person's questions, a report request); empty when none. */
export type InboxHandler = (subtaskId: string) => string;
export const NOTHING_NEW = 'Nothing new from Kai. Carry on.';

/** Path to the dependency-free MCP entry, next to this file in dist/. */
export function mcpEntry(): string {
  return process.env.KAIZEN_MCP_ENTRY ?? fileURLToPath(new URL('../daemon/mcp.js', import.meta.url));
}

export async function startAskServer(handler: AskHandler, inbox?: InboxHandler): Promise<AskServer> {
  const token = randomBytes(18).toString('base64url');
  const want = Buffer.from(`Bearer ${token}`);
  const server = createServer(async (req, res) => {
    const got = Buffer.from(req.headers.authorization ?? '');
    const out = (status: number, body: object) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST' || got.length !== want.length || !timingSafeEqual(got, want)) return out(401, { error: 'unauthorised' });
    let raw = '';
    for await (const c of req) {
      raw += c;
      if (raw.length > 16_384) return out(413, { error: 'too large' });
    }
    try {
      const { question, subtask, checkIn } = JSON.parse(raw) as { question?: string; subtask?: string; checkIn?: boolean };
      if (checkIn) return out(200, { answer: inbox?.(String(subtask ?? '')) || NOTHING_NEW });
      if (!question?.trim()) return out(400, { error: 'no question' });
      out(200, { answer: await handler(question.trim().slice(0, 4000), String(subtask ?? '')) });
    } catch (err) {
      out(500, { error: (err as Error).message });
    }
  });
  // Agents may wait minutes for the person; never time the socket out from this side.
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  await new Promise<void>((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/ask`;
  const electron = Boolean(process.versions.electron);
  return {
    url,
    spec: (subtaskId) => ({
      name: 'kaizen',
      command: process.execPath,
      args: [mcpEntry()],
      env: { KAIZEN_ASK_URL: url, KAIZEN_ASK_TOKEN: token, KAIZEN_SUBTASK: subtaskId, ...(electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
    }),
    close: () => new Promise((ok) => server.close(() => ok())),
  };
}
