import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { McpSpec } from '../adapters/types.js';
import type { KaizenConfig } from './config.js';
import { kaizenHome } from './ledger.js';
import type { McpTool } from './mcpclient.js';

/**
 * Connectors: MCP servers (Gmail, Calendar, Slack, a filesystem…) that agents reach only through
 * Ellery's gate. Defined in ~/.kaizen/connectors.json (they belong to the person, not a repo) and
 * optionally in .kaizen/config.json under "connectors". Ellery stores commands and the names of
 * environment variables, never secret values: each server keeps its own login.
 */
export interface Connector {
  /** Command that starts the MCP server over stdio. */
  command: string;
  args?: string[];
  /** Plain, non-secret settings. */
  env?: Record<string, string>;
  /** Names of environment variables to pass through from Ellery's own environment. */
  envFrom?: string[];
  /** One line for the manager: what this connector reaches. */
  description?: string;
  /** Tools that are read-only even though their name or annotations do not say so. */
  read?: string[];
  /** Tools that must always be drafted, even if they claim to be read-only. */
  act?: string[];
}

export type Connectors = Record<string, Connector>;

export const CONNECTOR_NAME = /^[a-z0-9][a-z0-9_-]{0,30}$/;

export function connectorsFile(): string {
  return join(kaizenHome(), 'connectors.json');
}

export async function loadConnectors(config?: Pick<KaizenConfig, 'connectors'>): Promise<Connectors> {
  const file = connectorsFile();
  let global: Connectors = {};
  if (existsSync(file)) {
    try {
      global = JSON.parse(await readFile(file, 'utf8')) as Connectors;
    } catch (err) {
      throw new Error(`${file} is not valid JSON: ${(err as Error).message}`);
    }
  }
  const all = { ...global, ...(config?.connectors ?? {}) };
  return Object.fromEntries(Object.entries(all).filter(([name, c]) => CONNECTOR_NAME.test(name) && c && typeof c.command === 'string'));
}

/** "- gmail: read and draft email" lines for the manager's system prompt. */
export function summarizeConnectors(c: Connectors): string {
  return Object.entries(c).map(([name, x]) => `- ${name}: ${x.description ?? 'MCP connector'}`).join('\n');
}

/** The environment a connector gets: its plain settings plus the variables it names, read from here. */
export function connectorEnv(c: Connector, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = { ...(c.env ?? {}) };
  for (const name of c.envFrom ?? []) if (env[name] !== undefined) out[name] = env[name]!;
  return out;
}

const READ_WORDS = new Set('get list search read fetch find query describe view show lookup count check inspect preview summarize summarise download export whoami status'.split(' '));
const ACT_WORDS = new Set(
  ('send post reply forward create update edit write delete remove trash archive move rename upload share invite pay transfer book cancel submit publish ' +
    'merge push approve accept decline set add insert modify patch put run exec execute click type press open launch schedule subscribe unsubscribe mark ' +
    'label star assign close reopen kill install draft comment react like follow').split(' '),
);

/** "getOrCreate_label" -> ["get", "or", "create", "label"]. */
export function toolWords(name: string): string[] {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * Read or act. Explicit lists win; then the server's hints; then the name's words. Anything unclear
 * is "act": a needless draft costs a click, a wrong "read" could send an email. A read-only hint is
 * not trusted when the name itself says it acts (send_email marked read-only is still drafted).
 */
export function classifyTool(tool: Pick<McpTool, 'name' | 'annotations'>, c?: Pick<Connector, 'read' | 'act'>): 'read' | 'act' {
  if (c?.act?.includes(tool.name)) return 'act';
  if (c?.read?.includes(tool.name)) return 'read';
  const a = tool.annotations ?? {};
  if (a.destructiveHint === true || a.readOnlyHint === false) return 'act';
  const words = toolWords(tool.name);
  const acts = words.some((w) => ACT_WORDS.has(w));
  if (a.readOnlyHint === true && !acts) return 'read';
  if (READ_WORDS.has(words[0] ?? '') && !words.slice(1).some((w) => ACT_WORDS.has(w))) return 'read';
  return 'act';
}

/** What the gate needs to know, passed in one environment variable. */
export interface GateConfig {
  name: string;
  server: { command: string; args: string[]; env: Record<string, string> };
  read?: string[];
  act?: string[];
  /** Only these tools are shown (fewer tool schemas, fewer tokens). Empty or absent: all. */
  tools?: string[];
  draftsDir: string;
  planId?: string;
  subtaskId?: string;
  title?: string;
}

/** Path to the dependency-free gate entry, next to the other daemon entries in dist/. */
export function gateEntry(): string {
  return process.env.KAIZEN_GATE_ENTRY ?? fileURLToPath(new URL('../daemon/gate.js', import.meta.url));
}

/** The MCP server spec an agent gets for one connector: Ellery's gate, wrapping the real server. */
export function gateSpec(name: string, c: Connector, ctx: { draftsDir: string; planId?: string; subtaskId?: string; title?: string; tools?: string[] }): McpSpec {
  const cfg: GateConfig = {
    name,
    server: { command: c.command, args: c.args ?? [], env: connectorEnv(c) },
    read: c.read,
    act: c.act,
    tools: ctx.tools,
    draftsDir: ctx.draftsDir,
    planId: ctx.planId,
    subtaskId: ctx.subtaskId,
    title: ctx.title,
  };
  return { name, command: process.execPath, args: [gateEntry()], env: { KAIZEN_GATE: JSON.stringify(cfg) } };
}
