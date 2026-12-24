import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';
import { frontmatter, type HookEvent, type Mod, type ModCommand, type ModHook, type ModMcp } from './format.js';

/**
 * A plugin written for Claude Code (.claude-plugin/plugin.json), including one with an interface mod
 * (a hooks module). Claude Code gets the folder exactly as it is. Codex and OpenCode get the parts
 * they can run; everything else is listed as a gap.
 */
export const CLAUDE_MANIFEST = join('.claude-plugin', 'plugin.json');
const MARKETPLACE = join('.claude-plugin', 'marketplace.json');

const EVENTS: Record<string, HookEvent> = { PreToolUse: 'before-tool', PostToolUse: 'after-tool', SessionStart: 'session-start', Stop: 'stop' };
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ROOT = '${CLAUDE_PLUGIN_ROOT}';

const isObject = (x: unknown): x is Record<string, any> => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
const list = (x: unknown): unknown[] => (x === undefined ? [] : Array.isArray(x) ? x : [x]);

async function readObject(dir: string, rel: string): Promise<Record<string, any>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(join(dir, rel), 'utf8'));
  } catch (e) {
    throw new Error(`${rel} cannot be read: ${(e as Error).message}`);
  }
  if (!isObject(parsed)) throw new Error(`${rel} must be an object`);
  return parsed;
}

const inside = (rel: string) => !isAbsolute(rel) && !normalize(rel).startsWith('..');

/** The folder to add: `dir` itself, or the one plugin a marketplace repository holds. */
export async function pluginFolder(dir: string): Promise<string> {
  if (existsSync(join(dir, 'kaizen-mod.json')) || existsSync(join(dir, CLAUDE_MANIFEST)) || !existsSync(join(dir, MARKETPLACE))) return dir;
  const local = list((await readObject(dir, MARKETPLACE)).plugins)
    .map((p) => (isObject(p) ? p.source : undefined))
    .filter((s): s is string => typeof s === 'string' && inside(s));
  if (!local.length) throw new Error('This marketplace has no plugin inside its own repository. Add the plugin\'s own repository instead.');
  if (local.length > 1) throw new Error(`This marketplace holds several plugins. Clone it and add the folder of the one you want: ${local.join(', ')}`);
  return join(dir, local[0]!);
}

export async function loadClaudePlugin(dir: string): Promise<Mod> {
  const m = await readObject(dir, CLAUDE_MANIFEST);
  if (typeof m.name !== 'string' || !NAME.test(m.name) || m.name.length > 64) throw new Error(`${CLAUDE_MANIFEST}: name must be lowercase words joined by hyphens, at most 64 characters`);
  // Claude Code loads the whole folder, and more than this list knows can run code in it, so it always asks.
  const runs: string[] = [`Claude Code plugin "${m.name}": Claude Code loads the whole folder and may run any code in it`];
  const gaps: string[] = [];
  const hooks: ModHook[] = [];
  const mcp: Record<string, ModMcp> = {};
  /** ${CLAUDE_PLUGIN_ROOT} is the only variable other agents can be given. */
  const portable = (s: string) => !/\$\{(CLAUDE_(?!PLUGIN_ROOT\})|user_config)/.test(s);
  const own = (s: string) => s.replaceAll(ROOT, '${MOD_ROOT}');

  const hookFiles: Record<string, any>[] = existsSync(join(dir, 'hooks', 'hooks.json')) ? [await readObject(dir, 'hooks/hooks.json')] : [];
  for (const h of list(m.hooks)) {
    if (isObject(h)) hookFiles.push(h.hooks || h.modules ? h : { hooks: h });
    else if (typeof h === 'string' && inside(h) && normalize(h) !== normalize('hooks/hooks.json')) hookFiles.push(await readObject(dir, h));
  }
  for (const file of hookFiles) {
    for (const module of list(file.modules)) {
      const path = normalize(join('hooks', String(module)));
      runs.push(`interface mod: ${path}`);
      gaps.push(`interface mod (${path}): only Claude Code has these`);
    }
    for (const [event, groups] of Object.entries(isObject(file.hooks) ? file.hooks : {})) {
      for (const g of list(groups).filter(isObject)) {
        for (const h of list(g.hooks).filter(isObject)) {
          const type = String(h.type ?? 'command');
          const what = String(h.command ?? h.prompt ?? h.url ?? '');
          runs.push(`${event}${g.matcher ? ` (${g.matcher})` : ''} ${type} hook: ${[what, ...list(h.args)].join(' ')}`);
          const ours = EVENTS[event];
          const matcher = typeof g.matcher === 'string' && g.matcher && g.matcher !== '*' ? g.matcher : undefined;
          const tool = ours === 'before-tool' || ours === 'after-tool';
          if (!ours) gaps.push(`${event} hook: only Claude Code has this event`);
          else if (type !== 'command' || !h.command) gaps.push(`${event} ${type} hook: only Claude Code runs these`);
          else if (h.if || h.args || (matcher && !tool) || !portable(what)) gaps.push(`${event} hook (${what.slice(0, 60)}): uses settings only Claude Code has`);
          else hooks.push({ event: ours, command: own(what), ...(matcher ? { matcher } : {}), ...(typeof h.timeout === 'number' ? { timeoutSec: h.timeout } : {}) });
        }
      }
    }
  }

  const servers: Record<string, any> = {};
  const addServers = (x: Record<string, any>) => Object.assign(servers, isObject(x.mcpServers) ? x.mcpServers : x);
  if (existsSync(join(dir, '.mcp.json'))) addServers(await readObject(dir, '.mcp.json'));
  for (const s of list(m.mcpServers)) {
    if (isObject(s)) addServers(s);
    else if (typeof s === 'string' && inside(s) && s.endsWith('.json')) addServers(await readObject(dir, s));
  }
  for (const [name, s] of Object.entries(servers)) {
    const args = list(s?.args).map(String);
    const env = Object.fromEntries(Object.entries(isObject(s?.env) ? s.env : {}).map(([k, v]) => [k, String(v)]));
    runs.push(`MCP server "${name}": ${s?.command ? [s.command, ...args].join(' ') : s?.url ?? 'unknown'}${Object.keys(env).length ? ` (env: ${Object.keys(env).join(', ')})` : ''}`);
    if (typeof s?.command !== 'string' || !/^[\w-]+$/.test(name)) gaps.push(`MCP server ${name}: not a local command, so only Claude Code gets it`);
    // A ${VAR} is filled in by Claude Code; the others would pass the text on as it stands.
    else if ([s.command, ...args, ...Object.values(env)].some((v) => v.replaceAll(ROOT, '').includes('${'))) gaps.push(`MCP server ${name}: uses variables only Claude Code fills in`);
    else mcp[name] = { command: own(s.command), args: args.map(own), env: Object.fromEntries(Object.entries(env).map(([k, v]) => [k, own(v)])) };
  }

  const entries = async (sub: string) => (existsSync(join(dir, sub)) ? (await readdir(join(dir, sub))).sort() : []);
  const skills = (await entries('skills')).filter((n) => existsSync(join(dir, 'skills', n, 'SKILL.md'))).map((n) => `skills/${n}`);
  const commands: ModCommand[] = [];
  for (const f of await entries('commands')) {
    const name = f.replace(/\.md$/, '');
    if (!f.endsWith('.md') || !NAME.test(name)) {
      gaps.push(`command ${f}: only Claude Code takes it`);
      continue;
    }
    const fm = frontmatter(await readFile(join(dir, 'commands', f), 'utf8'));
    commands.push({ name, description: fm.description || `Run ${name}`, file: `commands/${f}`, argumentHint: fm['argument-hint'] });
  }
  const agents = (await entries('agents')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
  if (agents.length) gaps.push(`subagents (${agents.join(', ')}): only Claude Code gets them`);
  for (const key of ['skills', 'commands', 'agents', 'lspServers', 'outputStyles'] as const) if (m[key]) gaps.push(`"${key}" set in plugin.json: only Claude Code reads it`);
  if (existsSync(join(dir, '.lsp.json'))) gaps.push('language servers (.lsp.json): only Claude Code gets them');

  return {
    dir,
    skills,
    commands,
    claude: { gaps },
    manifest: {
      name: m.name,
      version: typeof m.version === 'string' && /^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(m.version) ? m.version : '0.0.0',
      description: typeof m.description === 'string' && m.description.trim() ? m.description : `Claude Code plugin ${m.name}`,
      ...(typeof m.author?.name === 'string' ? { author: m.author.name } : {}),
      hooks,
      mcp,
      runs,
    },
  };
}
