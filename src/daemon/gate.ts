#!/usr/bin/env node
/**
 * `kaizen gate`: a stdio MCP proxy in front of one connector (Gmail, Slack, a filesystem…).
 * Read tools pass straight through. Act tools (send, post, delete…) never run: each call is saved
 * as a draft the person approves later, and the agent is told so. Configured by KAIZEN_GATE (JSON,
 * see GateConfig). No dependencies, so the Mac app bundle can run it as-is.
 */
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { classifyTool, type GateConfig } from '../core/connectors.js';
import { saveDraft, summarizeCall } from '../core/drafts.js';
import { McpClient, type McpTool } from '../core/mcpclient.js';

type Rpc = { jsonrpc: '2.0'; id?: number | string; method?: string; params?: any };

export const ACT_NOTE = "Needs the person's approval: calling this does not do it now. Ellery saves the call as a draft and the person sends or drops it later.";

export class Gate {
  private client?: McpClient;
  private tools = new Map<string, 'read' | 'act'>();
  constructor(
    private cfg: GateConfig,
    private write: (msg: object) => void,
    private connect: (cfg: GateConfig) => McpClient = (c) => new McpClient(c.server),
  ) {}

  async handle(msg: Rpc): Promise<void> {
    if (msg.id === undefined) {
      // Notifications from the agent: pass them on once the connector is up.
      if (msg.method && msg.method !== 'notifications/initialized') this.client?.notify(msg.method, msg.params);
      return;
    }
    try {
      this.write({ jsonrpc: '2.0', id: msg.id, result: await this.answer(msg) });
    } catch (err) {
      const e = err as Error & { rpc?: { code: number; message: string } };
      this.write({ jsonrpc: '2.0', id: msg.id, error: e.rpc ?? { code: -32603, message: e.message } });
    }
  }

  private async answer(msg: Rpc): Promise<unknown> {
    switch (msg.method) {
      case 'initialize': {
        this.client = this.connect(this.cfg);
        this.client.onNotification = (n) => this.write(n);
        const r = await this.client.initialize(msg.params?.protocolVersion);
        return { ...r, serverInfo: { name: `kaizen-gate:${this.cfg.name}`, version: '1' }, capabilities: { ...(r?.capabilities ?? {}), tools: {} } };
      }
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: await this.list() };
      case 'tools/call':
        return this.call(String(msg.params?.name ?? ''), (msg.params?.arguments ?? {}) as Record<string, unknown>);
      default:
        return this.up().request(msg.method ?? '', msg.params);
    }
  }

  private up(): McpClient {
    if (!this.client) throw Object.assign(new Error('not initialized'), { rpc: { code: -32002, message: 'Server not initialized' } });
    return this.client;
  }

  async list(): Promise<McpTool[]> {
    const all = await this.up().listTools();
    const shown = this.cfg.tools?.length ? all.filter((t) => this.cfg.tools!.includes(t.name)) : all;
    this.tools.clear();
    return shown.map((t) => {
      const kind = classifyTool(t, this.cfg);
      this.tools.set(t.name, kind);
      return kind === 'act' ? { ...t, description: `${ACT_NOTE}\n${t.description ?? ''}`.trim() } : t;
    });
  }

  private async call(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (!this.tools.size) await this.list();
    const kind = this.tools.get(name);
    if (!kind) return { content: [{ type: 'text', text: `Unknown tool ${name} on ${this.cfg.name}.` }], isError: true };
    if (kind === 'read') return this.up().callTool(name, args);
    const d = await saveDraft(
      { connector: this.cfg.name, tool: name, args, summary: summarizeCall(this.cfg.name, name, args), planId: this.cfg.planId, subtaskId: this.cfg.subtaskId, title: this.cfg.title },
      this.cfg.draftsDir,
    );
    return { content: [{ type: 'text', text: `Queued as draft ${d.id} for the person's approval; it has not been sent. Carry on, and list the draft ids in your handoff.` }] };
  }

  close(): void {
    this.client?.close();
  }
}

export function serveGate(env = process.env): void {
  let cfg: GateConfig;
  try {
    cfg = JSON.parse(env.KAIZEN_GATE ?? '') as GateConfig;
  } catch {
    process.stderr.write('kaizen gate: KAIZEN_GATE is missing or not JSON\n');
    process.exit(2);
  }
  const gate = new Gate(cfg, (m) => process.stdout.write(JSON.stringify(m) + '\n'));
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    let msg: Rpc;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    void gate.handle(msg);
  });
  rl.on('close', () => {
    gate.close();
    process.exit(0);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) serveGate();
