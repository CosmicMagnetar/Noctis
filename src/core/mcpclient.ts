import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';

/**
 * A minimal stdio MCP client: start a server, initialize, list and call tools. No dependencies,
 * so the gate can run inside the Mac app bundle as-is.
 */
export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean; title?: string };
}

export interface McpServerSpec {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export class McpClient {
  private child: ChildProcess;
  private next = 1;
  private waiting = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();
  private closed = false;
  /** Server-to-client notifications, forwarded by the gate. */
  onNotification?: (msg: object) => void;
  stderrTail: string[] = [];

  constructor(spec: McpServerSpec) {
    this.child = spawn(spec.command, spec.args ?? [], { env: { ...process.env, ...spec.env }, cwd: spec.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    createInterface({ input: this.child.stdout! }).on('line', (line) => {
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.id !== undefined && this.waiting.has(msg.id)) {
        const w = this.waiting.get(msg.id)!;
        this.waiting.delete(msg.id);
        if (msg.error) w.fail(Object.assign(new Error(msg.error.message ?? 'MCP error'), { rpc: msg.error }));
        else w.ok(msg.result);
      } else if (msg.method && msg.id === undefined) this.onNotification?.(msg);
    });
    createInterface({ input: this.child.stderr! }).on('line', (l) => {
      this.stderrTail.push(l.slice(0, 300));
      if (this.stderrTail.length > 10) this.stderrTail.shift();
    });
    const end = (why: string) => {
      this.closed = true;
      for (const w of this.waiting.values()) w.fail(new Error(why));
      this.waiting.clear();
    };
    this.child.on('exit', (code) => end(`connector exited (${code ?? 'signal'})${this.stderrTail.length ? `: ${this.stderrTail.at(-1)}` : ''}`));
    this.child.on('error', (err) => end(`connector did not start: ${err.message}`));
  }

  request(method: string, params?: unknown, timeoutMs = 120_000): Promise<any> {
    if (this.closed) return Promise.reject(new Error('connector is not running'));
    const id = this.next++;
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        fail(new Error(`connector did not answer ${method} in ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      timer.unref?.();
      this.waiting.set(id, { ok: (v) => (clearTimeout(timer), ok(v)), fail: (e) => (clearTimeout(timer), fail(e)) });
      this.child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) }) + '\n');
    });
  }

  notify(method: string, params?: unknown): void {
    if (!this.closed) this.child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) }) + '\n');
  }

  async initialize(protocolVersion = '2025-06-18'): Promise<any> {
    const r = await this.request('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'kaizen-gate', version: '1' } }, 60_000);
    this.notify('notifications/initialized');
    return r;
  }

  async listTools(): Promise<McpTool[]> {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const r = await this.request('tools/list', cursor ? { cursor } : {});
      tools.push(...((r?.tools as McpTool[]) ?? []));
      cursor = r?.nextCursor;
      if (!cursor) break;
    }
    return tools;
  }

  callTool(name: string, args: unknown): Promise<any> {
    return this.request('tools/call', { name, arguments: args ?? {} }, 600_000);
  }

  close(): void {
    this.closed = true;
    this.child.stdin?.end();
    this.child.kill();
  }
}

/** The text of an MCP tool result, for logs and summaries. */
export function resultText(r: any): string {
  const parts = Array.isArray(r?.content) ? r.content : [];
  return parts.map((c: any) => (c?.type === 'text' ? String(c.text) : `[${c?.type ?? 'content'}]`)).join('\n').trim();
}
