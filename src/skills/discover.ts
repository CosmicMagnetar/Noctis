import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { McpSpec } from '../adapters/types.js';
import { parseFrontmatter } from './store.js';

/**
 * The skills, slash commands, prompts, subagents and MCP servers the person already set up for
 * Claude Code and Codex, found where those tools look for them, so Noctis can offer the same ones:
 * in the "/" menu, in a part's prompt, and as MCP servers for agents that lack them.
 *
 * Claude Code: ~/.claude/skills, <repo>/.claude/skills, ~/.claude/commands, <repo>/.claude/commands
 * (sub/x.md is /sub:x), ~/.claude/agents, enabled plugins from ~/.claude/plugins/installed_plugins.json
 * (their skills/, commands/, agents/, .mcp.json and plugin.json "mcpServers", as /plugin:name),
 * MCP in ~/.claude.json ("mcpServers" and projects[<repo>].mcpServers) and <repo>/.mcp.json.
 * Codex: ~/.agents/skills and <repo>/.agents/skills (shared with other agents), ~/.codex/skills,
 * ~/.codex/prompts/*.md (/prompts:name), enabled plugins in ~/.codex/config.toml (their folders
 * under ~/.codex/plugins/cache/<marketplace>/<plugin>/<version>), and [mcp_servers.*] in
 * ~/.codex/config.toml and <repo>/.codex/config.toml.
 *
 * Secrets never leave the config files: environment and header values are not read, only their
 * names; a server whose arguments or URL look like they hold a key is listed but never passed on.
 */

/** Which agent's setup a thing comes from. "shared": the .agents/skills folders every agent can read. */
export type SkillOrigin = 'claude' | 'codex' | 'shared';

export interface FoundSkill {
  /** What follows "/" to run it: "frontend-design", "caveman:caveman-commit", "prompts:review". */
  name: string;
  description: string;
  kind: 'skill' | 'command' | 'prompt' | 'agent';
  origin: SkillOrigin;
  /** For people: "Claude Code", "Claude plugin caveman", "Codex prompt", "~/.agents/skills"… */
  source: string;
  /** The SKILL.md or .md file. */
  file: string;
  /** Usage hint from the frontmatter ("argument-hint"). */
  hint?: string;
  /** "disable-model-invocation: true": only the person starts it, so Kai is not told about it. */
  manualOnly?: boolean;
}

export interface FoundMcp {
  name: string;
  origin: 'claude' | 'codex';
  source: string;
  type: 'stdio' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  /** Names of the environment variables the server needs; their values are never read here. */
  envNames: string[];
  /** Names of HTTP headers it sends; values are never read here. */
  headerNames: string[];
  /** Why it is never passed to another agent (an argument or URL looks like a key). */
  unsafe?: string;
}

export interface DiscoverOptions {
  home?: string;
  repo?: string;
  /** From exclusions(): "claude" or "codex" in it drops that agent's setup. */
  exclude?: Set<string>;
}

async function text(file: string): Promise<string> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return '';
  }
}

async function json(file: string): Promise<any> {
  const raw = await text(file);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

async function dirs(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith('.')).map((e) => e.name).sort();
  } catch {
    return [];
  }
}

/** Markdown files under dir, as [path relative to dir without .md, full path]; `deep` follows subfolders. */
async function mdFiles(dir: string, deep: boolean, prefix = ''): Promise<[string, string][]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: [string, string][] = [];
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith('.')) continue;
    const full = join(dir, e.name);
    if (e.isFile() && e.name.endsWith('.md') && e.name !== 'README.md') out.push([`${prefix}${e.name.slice(0, -3)}`, full]);
    else if (deep && e.isDirectory()) out.push(...(await mdFiles(full, deep, `${prefix}${e.name}:`)));
  }
  return out;
}

const oneLine = (s: string | undefined, max = 200) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** The first non-heading paragraph of a markdown body, for files without a description. */
function firstLine(body: string): string {
  const rest = body.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  return oneLine(rest.split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#')));
}

/** Skill folders (holding SKILL.md) up to `depth` levels under root. */
async function skillDirs(root: string, depth: number): Promise<string[]> {
  if (!existsSync(root)) return [];
  if (existsSync(join(root, 'SKILL.md'))) return [root];
  if (depth <= 0) return [];
  return (await Promise.all((await dirs(root)).map((d) => skillDirs(join(root, d), depth - 1)))).flat();
}

async function readSkills(root: string, depth: number, base: Omit<FoundSkill, 'name' | 'description' | 'file' | 'kind'>, prefix = ''): Promise<FoundSkill[]> {
  const out: FoundSkill[] = [];
  for (const dir of await skillDirs(root, depth)) {
    const file = join(dir, 'SKILL.md');
    const raw = await text(file);
    const fm = parseFrontmatter(raw) ?? {};
    const name = oneLine(fm.name, 64) || basename(dir);
    if (!/^[\w.:-]+$/.test(name)) continue;
    out.push({ ...base, kind: 'skill', name: `${prefix}${name}`, description: oneLine(fm.description) || firstLine(raw), file, ...(fm['disable-model-invocation'] === 'true' ? { manualOnly: true } : {}), ...(fm['argument-hint'] ? { hint: oneLine(fm['argument-hint'], 80) } : {}) });
  }
  return out;
}

async function readMd(dir: string, deep: boolean, kind: FoundSkill['kind'], base: Omit<FoundSkill, 'name' | 'description' | 'file' | 'kind'>, prefix = ''): Promise<FoundSkill[]> {
  const out: FoundSkill[] = [];
  for (const [rel, file] of await mdFiles(dir, deep)) {
    const raw = await text(file);
    const fm = parseFrontmatter(raw) ?? {};
    const name = kind === 'agent' ? oneLine(fm.name, 64) || rel : rel;
    if (!/^[\w.:-]+$/.test(name)) continue;
    out.push({ ...base, kind, name: `${prefix}${name}`, description: oneLine(fm.description) || firstLine(raw), file, ...(fm['disable-model-invocation'] === 'true' ? { manualOnly: true } : {}), ...(fm['argument-hint'] ? { hint: oneLine(fm['argument-hint'], 80) } : {}) });
  }
  return out;
}

// ---- TOML, just enough for Codex's config.toml ----

type TomlValue = string | boolean | number | string[] | Record<string, string>;

/** Tables of a TOML file as dotted names ("mcp_servers.github", 'plugins."pdf@openai"') to their keys. */
export function parseToml(raw: string): Map<string, Record<string, TomlValue>> {
  const tables = new Map<string, Record<string, TomlValue>>();
  let cur: Record<string, TomlValue> = {};
  tables.set('', cur);
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const head = t.match(/^\[([^[\]]+)\]\s*(#.*)?$/);
    if (head) {
      const name = head[1]!.trim().split(/\.(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((p) => p.trim().replace(/^"|"$/g, '')).join('.');
      cur = tables.get(name) ?? {};
      tables.set(name, cur);
      continue;
    }
    const kv = t.match(/^("?[\w.-]+"?)\s*=\s*(.+)$/);
    if (!kv) continue;
    const key = kv[1]!.replace(/^"|"$/g, '');
    const v = kv[2]!.replace(/\s+#[^"']*$/, '').trim();
    if (v === 'true' || v === 'false') cur[key] = v === 'true';
    else if (/^-?\d+(\.\d+)?$/.test(v)) cur[key] = Number(v);
    else if (v.startsWith('[')) cur[key] = [...v.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]!);
    // Inline tables (env = { KEY = "…" }): keys only. Values may be secrets and are not kept.
    else if (v.startsWith('{')) cur[key] = Object.fromEntries([...v.matchAll(/("?[\w.-]+"?)\s*=/g)].map((m) => [m[1]!.replace(/^"|"$/g, ''), '']));
    else cur[key] = v.replace(/^"((?:[^"\\]|\\.)*)"$|^'([^']*)'$/, (_, a, b) => a ?? b);
  }
  return tables;
}

// ---- secrets ----

const SECRET_FLAG = /(key|token|secret|password|passwd|auth|bearer|credential)/i;
const SECRET_VALUE = /^(sk-|sk_|ghp_|gho_|github_pat_|xox[abprs]-|AIza|glpat-|eyJ)|^[A-Za-z0-9_\-+/]{32,}={0,2}$/;

/** Why these arguments must not be copied anywhere, if they look like they carry a key. */
export function secretInArgs(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const eq = a.match(/^--?([\w-]+)=(.+)$/);
    if (eq && SECRET_FLAG.test(eq[1]!) && !/^\$\{?\w+\}?$/.test(eq[2]!)) return `argument ${eq[1]} looks like a key`;
    if (/^--?[\w-]+$/.test(a) && SECRET_FLAG.test(a) && args[i + 1] && !args[i + 1]!.startsWith('-') && !/^\$\{?\w+\}?$/.test(args[i + 1]!)) return `argument ${a} looks like it carries a key`;
    if (SECRET_VALUE.test(a) && !a.includes('/') && !a.startsWith('@')) return 'an argument looks like a key';
  }
  return undefined;
}

function secretInUrl(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (u.username || u.password) return 'the URL holds a login';
    for (const k of u.searchParams.keys()) if (SECRET_FLAG.test(k)) return `the URL's ${k} looks like a key`;
  } catch {
    return 'the URL does not parse';
  }
  return undefined;
}

/** "${GITHUB_TOKEN}" or "$GITHUB_TOKEN" inside a value: the variable names it refers to. */
const refs = (v: unknown) => (typeof v === 'string' ? [...v.matchAll(/\$\{?([A-Za-z_]\w*)(?::-[^}]*)?\}?/g)].map((m) => m[1]!) : []);

/** A Claude-style server entry ({command,args,env} or {type,url,headers}), by reference only. */
function claudeServer(name: string, def: any, source: string, root?: string): FoundMcp | undefined {
  if (!def || typeof def !== 'object') return undefined;
  const sub = (s: string) => (root ? s.replaceAll('${CLAUDE_PLUGIN_ROOT}', root) : s);
  const envNames = def.env && typeof def.env === 'object' ? Object.keys(def.env) : [];
  const headerNames = def.headers && typeof def.headers === 'object' ? Object.keys(def.headers) : [];
  if (typeof def.url === 'string') {
    const literal = headerNames.filter((h) => !refs(def.headers[h]).length);
    const unsafe = secretInUrl(def.url) ?? (literal.length ? `header ${literal[0]} is written into the config` : undefined);
    return { name, origin: 'claude', source, type: 'http', url: def.url.split('?')[0], envNames: [...new Set(headerNames.flatMap((h) => refs(def.headers[h])))], headerNames, ...(unsafe ? { unsafe } : {}) };
  }
  if (typeof def.command !== 'string') return undefined;
  const args = Array.isArray(def.args) ? def.args.map((a: unknown) => sub(String(a))) : [];
  const unsafe = secretInArgs(args);
  return { name, origin: 'claude', source, type: 'stdio', command: sub(def.command), args: unsafe ? [] : args, envNames, headerNames: [], ...(unsafe ? { unsafe } : {}) };
}

function codexServer(name: string, t: Record<string, TomlValue>, envTable: Record<string, TomlValue> | undefined, source: string): FoundMcp | undefined {
  const envNames = [...new Set([
    ...Object.keys((typeof t.env === 'object' && !Array.isArray(t.env) ? t.env : {}) as object),
    ...Object.keys(envTable ?? {}),
    ...(Array.isArray(t.env_vars) ? t.env_vars : []),
    ...(typeof t.bearer_token_env_var === 'string' ? [t.bearer_token_env_var] : []),
  ])];
  if (typeof t.url === 'string') {
    const headerNames = [...Object.keys((t.http_headers ?? {}) as object), ...Object.keys((t.env_http_headers ?? {}) as object)];
    const unsafe = secretInUrl(t.url) ?? (Object.keys((t.http_headers ?? {}) as object).length ? 'headers are written into the config' : undefined);
    return { name, origin: 'codex', source, type: 'http', url: t.url.split('?')[0], envNames, headerNames, ...(unsafe ? { unsafe } : {}) };
  }
  if (typeof t.command !== 'string') return undefined;
  const args = Array.isArray(t.args) ? t.args : [];
  const unsafe = secretInArgs(args);
  return { name, origin: 'codex', source, type: 'stdio', command: t.command, args: unsafe ? [] : args, envNames, headerNames: [], ...(unsafe ? { unsafe } : {}) };
}

function codexServers(raw: string, source: string): FoundMcp[] {
  const tables = parseToml(raw);
  const out: FoundMcp[] = [];
  for (const [name, t] of tables) {
    const m = name.match(/^mcp_servers\.([^.]+)$/);
    if (!m || t.enabled === false) continue;
    const s = codexServer(m[1]!, t, tables.get(`${name}.env`), source);
    if (s) out.push(s);
  }
  return out;
}

// ---- plugins ----

interface PluginDir { name: string; root: string; origin: 'claude' | 'codex' }

/** Claude Code plugins that are installed for this user (or this repo) and not switched off. */
async function claudePlugins(home: string, repo?: string): Promise<PluginDir[]> {
  const installed = await json(join(home, '.claude', 'plugins', 'installed_plugins.json'));
  const enabled = (await json(join(home, '.claude', 'settings.json')))?.enabledPlugins as Record<string, boolean> | undefined;
  const projectEnabled = repo ? { ...((await json(join(repo, '.claude', 'settings.json')))?.enabledPlugins ?? {}), ...((await json(join(repo, '.claude', 'settings.local.json')))?.enabledPlugins ?? {}) } : {};
  const out: PluginDir[] = [];
  for (const [id, entries] of Object.entries((installed?.plugins ?? {}) as Record<string, any>)) {
    const on = projectEnabled[id] ?? enabled?.[id];
    if (on === false) continue;
    const list = (Array.isArray(entries) ? entries : [entries]).filter((e: any) => e && typeof e.installPath === 'string');
    const pick = list.find((e: any) => e.scope === 'user' || !e.projectPath) ?? list.find((e: any) => repo && e.projectPath && resolve(e.projectPath) === resolve(repo));
    if (!pick || !existsSync(pick.installPath)) continue;
    const manifest = await json(join(pick.installPath, '.claude-plugin', 'plugin.json'));
    out.push({ name: String(manifest?.name ?? id.split('@')[0]), root: pick.installPath, origin: 'claude' });
  }
  return out;
}

/** Codex plugins enabled in config.toml: [plugins."name@marketplace"] enabled = true. */
async function codexPlugins(home: string, config: Map<string, Record<string, TomlValue>>): Promise<PluginDir[]> {
  const out: PluginDir[] = [];
  for (const [name, t] of config) {
    const m = name.match(/^plugins\.(.+)@(.+)$/);
    if (!m || t.enabled === false) continue;
    const [, plugin, market] = m as unknown as [string, string, string];
    const base = join(home, '.codex', 'plugins', 'cache', market, plugin);
    const versions = (await dirs(base)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    const root = [base, ...versions.map((v) => join(base, v))].find((d) => existsSync(join(d, '.codex-plugin')) || existsSync(join(d, 'skills')));
    if (!root) continue;
    const manifest = await json(join(root, '.codex-plugin', 'plugin.json'));
    out.push({ name: String(manifest?.name ?? plugin), root, origin: 'codex' });
  }
  return out;
}

async function pluginMcp(p: PluginDir): Promise<FoundMcp[]> {
  const source = `${p.origin === 'claude' ? 'Claude' : 'Codex'} plugin ${p.name}`;
  const file = await json(join(p.root, '.mcp.json'));
  const manifest = await json(join(p.root, p.origin === 'claude' ? '.claude-plugin' : '.codex-plugin', 'plugin.json'));
  const inline = manifest?.mcpServers && typeof manifest.mcpServers === 'object' ? manifest.mcpServers : {};
  const fromFile = file ? (file.mcpServers ?? file) : {};
  return Object.entries({ ...fromFile, ...inline })
    .map(([name, def]) => claudeServer(name, def, source, p.root))
    .filter((s): s is FoundMcp => Boolean(s))
    .map((s) => ({ ...s, origin: p.origin }));
}

// ---- discovery ----

/** First one wins: project before personal before plugins, the way the agents resolve clashes. */
function dedupe<T extends { name: string }>(list: T[]): T[] {
  const seen = new Set<string>();
  return list.filter((x) => (seen.has(x.name) ? false : (seen.add(x.name), true)));
}

export async function discoverSkills(opts: DiscoverOptions = {}): Promise<FoundSkill[]> {
  const home = opts.home ?? homedir();
  const { repo } = opts;
  const ex = opts.exclude ?? new Set<string>();
  const out: FoundSkill[] = [];
  if (!ex.has('claude')) {
    const c = (source: string) => ({ origin: 'claude' as const, source });
    if (repo) out.push(...(await readSkills(join(repo, '.claude', 'skills'), 1, c('Claude Code, this project'))));
    out.push(...(await readSkills(join(home, '.claude', 'skills'), 1, c('Claude Code'))));
    if (repo) out.push(...(await readMd(join(repo, '.claude', 'commands'), true, 'command', c('Claude command, this project'))));
    out.push(...(await readMd(join(home, '.claude', 'commands'), true, 'command', c('Claude command'))));
    for (const p of await claudePlugins(home, repo)) {
      const base = c(`Claude plugin ${p.name}`);
      out.push(...(await readSkills(join(p.root, 'skills'), 1, base, `${p.name}:`)));
      out.push(...(await readMd(join(p.root, 'commands'), true, 'command', base, `${p.name}:`)));
      out.push(...(await readMd(join(p.root, 'agents'), false, 'agent', base, `${p.name}:`)));
    }
    if (repo) out.push(...(await readMd(join(repo, '.claude', 'agents'), false, 'agent', c('Claude subagent, this project'))));
    out.push(...(await readMd(join(home, '.claude', 'agents'), false, 'agent', c('Claude subagent'))));
  }
  // The open .agents/skills folders: Codex reads them, and so do OpenCode and the rest.
  if (repo) out.push(...(await readSkills(join(repo, '.agents', 'skills'), 1, { origin: 'shared', source: '.agents/skills, this project' })));
  out.push(...(await readSkills(join(home, '.agents', 'skills'), 1, { origin: 'shared', source: '~/.agents/skills' })));
  if (!ex.has('codex')) {
    const x = (source: string) => ({ origin: 'codex' as const, source });
    out.push(...(await readSkills(join(home, '.codex', 'skills'), 2, x('Codex'))));
    out.push(...(await readMd(join(home, '.codex', 'prompts'), false, 'prompt', x('Codex prompt'), 'prompts:')));
    for (const p of await codexPlugins(home, parseToml(await text(join(home, '.codex', 'config.toml'))))) {
      out.push(...(await readSkills(join(p.root, 'skills'), 1, x(`Codex plugin ${p.name}`), `${p.name}:`)));
    }
  }
  return dedupe(out);
}

export async function discoverMcp(opts: DiscoverOptions = {}): Promise<FoundMcp[]> {
  const home = opts.home ?? homedir();
  const { repo } = opts;
  const ex = opts.exclude ?? new Set<string>();
  const out: FoundMcp[] = [];
  const add = (servers: Record<string, unknown> | undefined, source: string) => {
    for (const [name, def] of Object.entries(servers ?? {})) {
      const s = claudeServer(name, def, source);
      if (s) out.push(s);
    }
  };
  if (!ex.has('claude')) {
    const cfg = await json(join(home, '.claude.json'));
    if (repo) add(cfg?.projects?.[resolve(repo)]?.mcpServers, 'Claude Code, this project (local)');
    if (repo) add((await json(join(repo, '.mcp.json')))?.mcpServers, '.mcp.json');
    add(cfg?.mcpServers, 'Claude Code');
    for (const p of await claudePlugins(home, repo)) out.push(...(await pluginMcp(p)));
  }
  if (!ex.has('codex')) {
    if (repo) out.push(...codexServers(await text(join(repo, '.codex', 'config.toml')), 'Codex, this project'));
    const raw = await text(join(home, '.codex', 'config.toml'));
    out.push(...codexServers(raw, 'Codex'));
    for (const p of await codexPlugins(home, parseToml(raw))) out.push(...(await pluginMcp(p)));
  }
  return dedupe(out.filter((s) => !ex.has(s.name.toLowerCase())));
}

// ---- using them ----

/** Agents that load skills on their own, and from which setups. */
const NATIVE: Record<string, SkillOrigin[]> = { claude: ['claude'], codex: ['codex', 'shared'] };

/** Agents with a skills folder of their own: a skill they lack is installed there (skills/gaps.ts), not inlined. */
export function hasSkillFolder(harness: string): boolean {
  return harness in NATIVE;
}

/** True when `harness` finds this skill by itself (Claude Code its own, Codex its own and .agents/skills). */
export function loadsNatively(harness: string, s: Pick<FoundSkill, 'origin' | 'kind'>): boolean {
  if (s.kind === 'prompt') return false; // Codex prompts do not run in `codex exec`
  return NATIVE[harness]?.includes(s.origin) ?? false;
}

const INLINE_MAX = 6000;

/** SKILL.md or command body, frontmatter dropped, cut to `max` characters with a pointer to the rest. */
export async function skillBody(s: Pick<FoundSkill, 'file'>, max = INLINE_MAX): Promise<string> {
  const body = (await text(s.file)).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
  return body.length > max ? `${body.slice(0, max).trimEnd()}\n\n(Trimmed. The full file is ${s.file}.)` : body;
}

/** $ARGUMENTS, $1…$9 in a command or prompt, as Claude Code and Codex fill them. */
export function fillArguments(body: string, args: string): string {
  const words = args.split(/\s+/).filter(Boolean);
  if (!/\$ARGUMENTS|\$[1-9]/.test(body)) return body;
  return body.replaceAll('$ARGUMENTS', args).replace(/\$([1-9])/g, (_, n) => words[Number(n) - 1] ?? '');
}

/** The text that carries one skill into a prompt for an agent that does not load it itself. */
export async function inlineSkill(s: FoundSkill, args = ''): Promise<string> {
  const what = s.kind === 'skill' ? 'skill' : s.kind === 'agent' ? 'subagent instructions' : 'command';
  const body = s.kind === 'skill' ? await skillBody(s) : fillArguments(await skillBody(s), args);
  return `<skill name="${s.name}" from="${s.source}">\nThese are the "${s.name}" ${what}. Follow them for this task.\n\n${body}\n</skill>`;
}

/** The prompt that runs one skill or command on `harness`, typed as "/name args" by the person. */
export async function skillPrompt(s: FoundSkill, args: string, harness: string): Promise<string> {
  if (loadsNatively(harness, s)) {
    // Claude Code runs "/name args" in -p mode as the skill or command; Codex picks a skill up from "$name".
    if (harness === 'claude') return `/${s.name}${args ? ` ${args}` : ''}`;
    return `Use the $${s.name} skill.${args ? ` ${args}` : ''}`;
  }
  return `${await inlineSkill(s, args)}\n\nTask: ${args || `do what the "${s.name}" ${s.kind} describes`}`;
}

/** "/frontend-design make the hero bolder" -> that skill and its arguments, when one is called that. */
export function matchSkillCommand(line: string, skills: FoundSkill[]): { skill: FoundSkill; args: string } | undefined {
  const m = line.trim().match(/^\/([\w.:-]+)(?:\s+([\s\S]*))?$/);
  if (!m) return undefined;
  const name = m[1]!.toLowerCase();
  const skill = skills.find((s) => s.kind !== 'agent' && s.name.toLowerCase() === name);
  return skill ? { skill, args: (m[2] ?? '').trim() } : undefined;
}

/** Which agent runs a skill: the one it was made for when it is ready, else the first ready one. */
export function skillHarness(s: FoundSkill, ready: string[]): string | undefined {
  const own = s.origin === 'shared' ? ['codex', 'claude'] : [s.origin];
  return own.find((h) => ready.includes(h)) ?? ready[0];
}

/**
 * The prompt and skill names for one part. Claude Code and Codex get names (the brief says to use
 * them; a missing one was installed into their folder first). Agents without a skills folder of
 * their own (OpenCode, Aider, Goose, Qwen Code, Hermes…) get each skill inlined, trimmed, ahead of the task.
 */
export async function skillsForPart(prompt: string, harness: string, names: string[], found: FoundSkill[]): Promise<{ prompt: string; skills: string[] }> {
  if (hasSkillFolder(harness)) return { prompt, skills: names };
  const native: string[] = [];
  const inline: string[] = [];
  for (const n of names) {
    const s = found.find((f) => f.name === n);
    // A name not found here is the agent's own (a Hermes skill, say): it stays a name.
    if (!s) native.push(n);
    else inline.push(await inlineSkill(s));
  }
  return { prompt: inline.length ? `${inline.join('\n\n')}\n\n${prompt}` : prompt, skills: native };
}

/**
 * The person's MCP servers from Claude Code and Codex that `harness` does not already have, as
 * stdio specs it can start. Values are taken from Noctis's own environment by name; a server that
 * needs a variable Noctis does not have, looks like it embeds a key, or speaks HTTP is left out.
 */
export function shareableMcp(found: FoundMcp[], harness: string, env: NodeJS.ProcessEnv = process.env, skip: string[] = []): McpSpec[] {
  return found
    .filter((s) => s.origin !== harness && s.type === 'stdio' && !s.unsafe && s.command && !skip.includes(s.name))
    .filter((s) => s.envNames.every((n) => env[n] !== undefined))
    .map((s) => ({ name: s.name, command: s.command!, args: s.args ?? [], env: Object.fromEntries(s.envNames.map((n) => [n, env[n]!])) }));
}

/**
 * The manager's line for what any agent can use from Claude Code and Codex: skills are inlined for
 * agents that do not load them, MCP servers are passed per part through "needs": ["mcp:<name>"].
 */
export function sharedSetupLine(skills: FoundSkill[], mcp: FoundMcp[], max = 40): string {
  const names = [...new Set(skills.filter((s) => s.kind !== 'agent' && !s.manualOnly).map((s) => s.name))];
  const servers = mcp.filter((s) => !s.unsafe && s.type === 'stdio').map((s) => s.name);
  if (!names.length && !servers.length) return '';
  const cap = (xs: string[]) => `${xs.slice(0, max).join(', ')}${xs.length > max ? ` (+${xs.length - max})` : ''}`;
  return `- any agent, from the person's Claude Code and Codex setup:${names.length ? ` skills (list them in a part's "skills"; Noctis inlines them for agents that lack them): ${cap(names)}.` : ''}${servers.length ? ` mcp (add "mcp:<name>" to a part's "needs" to pass it for that part): ${cap(servers)}.` : ''}`;
}

/** One line per skill for /skills: name, kind, where it came from. */
export function foundSkillsText(skills: FoundSkill[], mcp: FoundMcp[]): string {
  if (!skills.length && !mcp.length) return 'No Claude Code or Codex skills, commands or MCP servers found.';
  const rows = skills.map((s) => `/${s.name.padEnd(30)} ${s.kind.padEnd(7)} ${s.source.padEnd(28).slice(0, 28)} ${s.description.slice(0, 60)}`);
  const servers = mcp.map((s) => `${s.name.padEnd(31)} mcp     ${s.source.padEnd(28).slice(0, 28)} ${s.type}${s.unsafe ? ` · not shared: ${s.unsafe}` : ''}`);
  return [
    `From Claude Code and Codex: ${skills.length} skills and commands, ${mcp.length} MCP servers. Type /<name> to run one.`,
    ...rows,
    ...(servers.length ? ['', ...servers] : []),
  ].join('\n  ');
}
