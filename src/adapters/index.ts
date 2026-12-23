import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { extraAgent, extraAgents, extraReady, loadAgents } from '../agents/registry.js';
import { versionOf, which } from '../core/exec.js';
import { exclusions } from '../core/exclude.js';
import type { HarnessId } from '../core/types.js';
import { acpAdapter } from './acp.js';
import { claudeAdapter } from './claude.js';
import { codexAdapter } from './codex.js';
import { hermesAdapter } from './hermes.js';
import { opencodeAdapter } from './opencode.js';
import type { Adapter, Detection } from './types.js';

/** Gemini CLI speaks ACP natively (`gemini --acp`), so it is driven through the ACP client. */
const gemini: Adapter = { ...acpAdapter({ id: 'gemini', name: 'Gemini CLI', command: 'gemini', args: ['--acp'] }), configDir: join(homedir(), '.gemini') };

export const ADAPTERS: Adapter[] = [claudeAdapter, codexAdapter, opencodeAdapter, hermesAdapter, gemini];

/** An added agent with the same id replaces the built-in one (say, Hermes over ACP). */
export function adapterFor(id: HarnessId): Adapter {
  const a = extraAgent(id)?.adapter ?? ADAPTERS.find((x) => x.id === id);
  if (!a) throw new Error(`Unknown agent "${id}". Add it with "noctis agents add" or under "agents" in .kaizen/config.json.`);
  return a;
}

/** Added agents that cannot change files (chat models over an API) only get read-only work. */
export function isReadOnlyAgent(id: HarnessId): boolean {
  return extraAgent(id)?.readOnly === true;
}

export async function detectAll(repo?: string): Promise<Detection[]> {
  await loadAgents(repo);
  const builtins = ADAPTERS.filter((a) => !extraAgent(a.id));
  const found = await Promise.all(
    builtins.map(async (a): Promise<Detection> => {
      const path = await which(a.bin);
      if (!path) return { id: a.id, name: a.name, installed: false, runnable: a.runnable };
      const version = await versionOf(path);
      return { id: a.id, name: a.name, installed: true, runnable: a.runnable, path, version, configDir: existsSync(a.configDir) ? a.configDir : undefined };
    }),
  );
  const added = await Promise.all(
    extraAgents().map(async (x): Promise<Detection> => ({ id: x.id, name: x.adapter.name, installed: await extraReady(x), runnable: true, path: x.adapter.bin || undefined, version: x.def.native ? `native · ${x.def.native.models.medium}` : x.def.api ? `api · ${x.def.api.model}` : x.def.acp ? 'acp' : 'cli' })),
  );
  return [...found, ...added];
}

/** `ELLERY_AGENTS=opencode,codex` limits Noctis to those agents, e.g. to keep a nearly spent plan untouched. */
export function agentAllowList(env: NodeJS.ProcessEnv = process.env): Set<string> | undefined {
  const ids = (env.ELLERY_AGENTS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return ids.length ? new Set(ids) : undefined;
}

export async function availableHarnesses(repo?: string): Promise<Set<HarnessId>> {
  const only = agentAllowList();
  const off = exclusions(repo);
  return new Set((await detectAll(repo)).filter((d) => d.installed && d.runnable && (!only || only.has(d.id)) && !off.has(d.id.toLowerCase())).map((d) => d.id));
}
