import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { acpAdapter } from '../adapters/acp.js';
import { apiAdapter, cliAdapter } from '../adapters/custom.js';
import { assertFreeCloud, nativeAdapter } from '../adapters/native.js';
import type { Adapter } from '../adapters/types.js';
import { loadConfig } from '../core/config.js';
import { which } from '../core/exec.js';
import { TIERS, type TierModels } from '../core/tiers.js';
import { kaizenHome } from '../node/client.js';

/**
 * Agents beyond the built-in ones. Any of three kinds, defined in ~/.kaizen/agents.json (yours,
 * every repo) or under "agents" in a repo's .kaizen/config.json (that repo; wins on a clash):
 *   { "goose":    { "name": "Goose", "acp": { "command": "goose", "args": ["acp"] }, "strengths": "…" } }
 *   { "aider":    { "name": "Aider", "cli": { "command": "aider", "args": ["--yes-always", "--message", "{prompt}"] } } }
 *   { "deepseek": { "name": "DeepSeek", "api": { "endpoint": "https://api.deepseek.com/v1", "model": "deepseek-chat", "apiKeyEnv": "DEEPSEEK_API_KEY" } } }
 * ACP registry agents are added with `kaizen agents add <id>`, which writes the acp form for you.
 * The same id as a built-in (say "hermes" over ACP) replaces the built-in.
 */
export interface AgentDef {
  name?: string;
  strengths?: string;
  acp?: { command: string; args?: string[]; env?: Record<string, string> };
  cli?: { command: string; args: string[]; env?: Record<string, string> };
  api?: { endpoint: string; model: string; apiKeyEnv?: string };
  /** Ellery's own agent: files and commands over any OpenAI-compatible API. Only from ~/.kaizen/agents.json, never a repo. */
  native?: { endpoint?: string; endpoints?: Partial<Record<keyof TierModels, string>>; apiKeyEnv?: string; models: TierModels; freeOnly?: boolean };
  /** The ACP registry id it came from, if any. */
  registry?: string;
}

export interface Extra {
  id: string;
  def: AgentDef;
  adapter: Adapter;
  /** api agents cannot change files: Ellery only gives them read-only work. */
  readOnly: boolean;
  strengths: string;
}

export const OPENROUTER = 'https://openrouter.ai/api/v1';
const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
let extras = new Map<string, Extra>();

const agentsFile = () => join(kaizenHome(), 'agents.json');

async function readAgentsFile(): Promise<Record<string, AgentDef>> {
  if (!existsSync(agentsFile())) return {};
  try {
    return ((JSON.parse(await readFile(agentsFile(), 'utf8')) as { agents?: Record<string, AgentDef> }).agents ?? {});
  } catch {
    return {};
  }
}

export function toExtra(id: string, def: AgentDef): Extra | undefined {
  if (!ID.test(id)) return undefined;
  const name = def.name ?? id;
  if (def.acp?.command) return { id, def, readOnly: false, strengths: def.strengths ?? 'an ACP coding agent', adapter: acpAdapter({ id, name, command: def.acp.command, args: def.acp.args ?? [], env: def.acp.env }) };
  if (def.cli?.command) return { id, def, readOnly: false, strengths: def.strengths ?? 'a command-line coding agent', adapter: cliAdapter({ id, name, command: def.cli.command, args: def.cli.args ?? ['{prompt}'], env: def.cli.env }) };
  if (def.native) {
    const n = def.native;
    if (!TIERS.every((t) => typeof n.models?.[t] === 'string' && n.models[t])) return undefined;
    return { id, def, readOnly: false, strengths: def.strengths ?? `Ellery's own agent: light ${n.models.light}, medium ${n.models.medium}, hard ${n.models.hard}`, adapter: nativeAdapter({ id, name, endpoint: n.endpoint ?? OPENROUTER, apiKeyEnv: n.apiKeyEnv ?? 'OPENROUTER_API_KEY', models: n.models, endpoints: n.endpoints, freeOnly: n.freeOnly }) };
  }
  if (def.api?.endpoint && def.api.model) {
    return { id, def, readOnly: true, strengths: `${def.strengths ?? 'a chat model'} (chat only: cannot open or change files; give it plans, reviews, explanations, research)`, adapter: apiAdapter({ id, name, endpoint: def.api.endpoint, model: def.api.model, apiKeyEnv: def.api.apiKeyEnv }) };
  }
  return undefined;
}

/**
 * Simple open-source coding agents Ellery drives out of the box when they are installed, so Kai can
 * spread work over them and learn which does what best. Your own definition with the same id wins.
 */
export const OPEN_PRESETS: Record<string, AgentDef> = {
  aider: { name: 'Aider', cli: { command: 'aider', args: ['--yes-always', '--no-auto-commits', '--no-pretty', '--no-stream', '--message', '{prompt}'] }, strengths: 'small, focused edits to a few files; open source, any model' },
  goose: { name: 'Goose', cli: { command: 'goose', args: ['run', '--no-session', '-t', '{prompt}'] }, strengths: 'general tasks with tools and extensions; open source, any model' },
  grok: { name: 'Grok Build', acp: { command: 'grok', args: ['agent', 'stdio'] }, strengths: 'coding and repository tasks through Grok Build' },
  qwen: { name: 'Qwen Code', cli: { command: 'qwen', args: ['--yolo', '-p', '{prompt}'] }, strengths: 'multi-file coding on Qwen models; open source' },
};

/** Open-source agents: preferred when "preferOpen" is on, and the ones exploration tries. */
export const OPEN_SOURCE = new Set(['opencode', 'aider', 'goose', 'qwen', 'crush', 'hermes', 'cline', 'continue', 'kilo']);

const LOCAL_WORKER = 'ollama-worker';

function localWorker(): AgentDef | undefined {
  const model = process.env.ELLERY_LOCAL_WORKER_MODEL?.trim();
  if (!model || /[:/-]cloud(?:$|[:/-])/i.test(model)) return undefined;
  try {
    const host = new URL(process.env.OLLAMA_HOST || 'http://127.0.0.1:11434');
    if (!['http:', 'https:'].includes(host.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(host.hostname)) return undefined;
    return {
      name: 'Local Ollama worker',
      native: {
        endpoint: `${host.origin}/v1`,
        apiKeyEnv: 'ELLERY_LOCAL_WORKER_UNUSED_KEY',
        models: { light: model, medium: model, hard: model },
      },
    };
  } catch { return undefined; }
}

async function localWorkerReady(worker: NonNullable<AgentDef['native']>): Promise<boolean> {
  const endpoint = new URL('/api/show', worker.endpoint);
  try {
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: worker.models.medium }),
      signal: AbortSignal.timeout(1000), redirect: 'error',
    });
    if (!response.ok) return false;
    const info = await response.json() as { capabilities?: string[]; remote_host?: string; remote_model?: string };
    return !info.remote_host && !info.remote_model && (info.capabilities?.includes('tools') ?? false);
  } catch { return false; }
}

/** Read every added agent (global, then repo) into the live table the adapters use. */
export async function loadAgents(repo?: string): Promise<Extra[]> {
  const presets = await Promise.all(Object.entries(OPEN_PRESETS).map(async ([id, definition]) => {
    const command = definition.acp?.command ?? definition.cli?.command;
    return command && await which(command) ? [[id, definition] as const] : [];
  }));
  const defs: Record<string, AgentDef> = { ...Object.fromEntries(presets.flat()), ...(await readAgentsFile()) };
  const local = localWorker();
  if (local) defs[LOCAL_WORKER] = local;
  if (repo) {
    // A repo must not be able to point your API key at its own server, so it cannot define or replace a native agent.
    const own = ((await loadConfig(repo)) as { agents?: Record<string, AgentDef> }).agents ?? {};
    for (const [id, def] of Object.entries(own)) if (!def?.native && !defs[id]?.native) defs[id] = def;
  }
  const next = new Map<string, Extra>();
  for (const [id, def] of Object.entries(defs)) {
    const x = toExtra(id, def);
    if (x) next.set(id, x);
  }
  extras = next;
  return [...next.values()];
}

/** The built-in agent's saved settings, read without touching the live table. */
export async function nativeDef(): Promise<AgentDef['native']> {
  return (await readAgentsFile()).ellery?.native;
}

export function extraAgent(id: string): Extra | undefined {
  return extras.get(id);
}

export function extraAgents(): Extra[] {
  return [...extras.values()];
}

/** Ready to use: its command is on PATH, or (api) its key is set. */
export async function extraReady(x: Extra): Promise<boolean> {
  if (x.id === LOCAL_WORKER && x.def.native) return localWorkerReady(x.def.native);
  if (x.def.native) return Boolean(process.env[x.def.native.apiKeyEnv ?? 'OPENROUTER_API_KEY']);
  if (x.def.api) return !x.def.api.apiKeyEnv || Boolean(process.env[x.def.api.apiKeyEnv]);
  return Boolean(await which(x.adapter.bin));
}

// ---------- the ACP registry ----------

export interface RegistryEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  website?: string;
  repository?: string;
  distribution: {
    npx?: { package: string; args?: string[]; env?: Record<string, string> };
    uvx?: { package: string; args?: string[]; env?: Record<string, string> };
    binary?: Record<string, { archive: string; cmd: string; args?: string[]; env?: Record<string, string> }>;
  };
}

const REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';
const cacheFile = () => join(kaizenHome(), 'acp-registry.json');

/** The registry, cached for a day. KAIZEN_ACP_REGISTRY may point at a file or another URL. */
export async function fetchRegistry(opts: { fresh?: boolean } = {}): Promise<RegistryEntry[]> {
  const src = process.env.KAIZEN_ACP_REGISTRY ?? REGISTRY_URL;
  if (!/^https?:/.test(src)) return parseRegistry(await readFile(src, 'utf8'));
  if (!opts.fresh && existsSync(cacheFile())) {
    const cached = JSON.parse(await readFile(cacheFile(), 'utf8')) as { at: number; body: string };
    if (Date.now() - cached.at < 24 * 3600_000) return parseRegistry(cached.body);
  }
  const res = await fetch(src, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`ACP registry answered ${res.status}`);
  const body = await res.text();
  await mkdir(kaizenHome(), { recursive: true });
  await writeFile(cacheFile(), JSON.stringify({ at: Date.now(), body }));
  return parseRegistry(body);
}

export function parseRegistry(body: string): RegistryEntry[] {
  const j = JSON.parse(body) as { agents?: RegistryEntry[] };
  return (j.agents ?? []).filter((a) => a && ID.test(a.id) && a.distribution);
}

export function platformKey(platform = process.platform, arch = process.arch): string {
  const os = platform === 'win32' ? 'windows' : platform;
  return `${os}-${arch === 'arm64' ? 'aarch64' : 'x86_64'}`;
}

/**
 * How to start a registry agent here. A binary counts only if it is already installed (its
 * command is on PATH): Ellery never downloads and runs archives itself. npx and uvx packages are
 * pinned to the registry's version and only used after you add the agent.
 */
export async function launchFor(e: RegistryEntry, platform = process.platform, arch = process.arch): Promise<{ via: 'installed' | 'npx' | 'uvx'; command: string; args: string[]; env?: Record<string, string> } | undefined> {
  const bin = e.distribution.binary?.[platformKey(platform, arch)];
  if (bin) {
    const name = bin.cmd.replace(/^\.\//, '').replace(/\.exe$/, '').split('/').pop()!;
    if (await which(name)) return { via: 'installed', command: name, args: bin.args ?? [], env: bin.env };
  }
  if (e.distribution.npx && (await which('npx'))) return { via: 'npx', command: 'npx', args: ['-y', e.distribution.npx.package, ...(e.distribution.npx.args ?? [])], env: e.distribution.npx.env };
  if (e.distribution.uvx && (await which('uvx'))) return { via: 'uvx', command: 'uvx', args: [e.distribution.uvx.package, ...(e.distribution.uvx.args ?? [])], env: e.distribution.uvx.env };
  return undefined;
}

export async function saveAgent(id: string, def: AgentDef): Promise<void> {
  if (!ID.test(id)) throw new Error(`Bad agent id "${id}".`);
  if (def.native?.freeOnly) assertFreeCloud({ endpoint: def.native.endpoint ?? OPENROUTER, endpoints: def.native.endpoints, models: def.native.models });
  const all = await readAgentsFile();
  all[id] = def;
  await mkdir(kaizenHome(), { recursive: true });
  await writeFile(agentsFile(), JSON.stringify({ agents: all }, null, 2));
}

export async function removeAgent(id: string): Promise<boolean> {
  const all = await readAgentsFile();
  if (!(id in all)) return false;
  delete all[id];
  await writeFile(agentsFile(), JSON.stringify({ agents: all }, null, 2));
  return true;
}
