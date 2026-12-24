import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { body, type HookEvent, type Mod, type ModHook } from './format.js';

/**
 * Compilers from one Noctis mod to each harness's native layout. Each produces only what that
 * harness supports and lists the rest as gaps, so nothing is silently dropped. Checked against
 * Claude Code 2.1.357, Codex CLI 0.169.0 (layout only), OpenCode 1.18.11 (layout only) and OpenCode 2.4.4.
 */
export type ModHarness = 'claude' | 'codex' | 'opencode';
export const HARNESSES: ModHarness[] = ['claude', 'codex', 'opencode'];

/** Where each harness keeps its own config. Tests pass temp folders; nothing else should. */
export interface HarnessHomes {
  claude: string;
  codex: string;
  /** ~/.agents: Codex's personal plugin marketplace and the shared skills folder. */
  agents: string;
  opencode: string;
}

export function defaultHomes(): HarnessHomes {
  const h = homedir();
  return { claude: join(h, '.claude'), codex: join(h, '.codex'), agents: join(h, '.agents'), opencode: join(h, '.config', 'opencode') };
}

export interface CompileResult {
  harness: ModHarness;
  /** Files written, relative to the output folder. */
  files: string[];
  /** What the mod has that this harness cannot take, in plain words. */
  gaps: string[];
}

/** Marks a folder as written by Noctis, so install never overwrites something the person made. */
export const MARKER = '.kaizen-mod.json';

const CLAUDE_EVENTS: Record<HookEvent, string> = { 'before-tool': 'PreToolUse', 'after-tool': 'PostToolUse', 'session-start': 'SessionStart', stop: 'Stop' };
// Codex uses the same event names and hooks.json shape as Claude Code.
const CODEX_EVENTS = CLAUDE_EVENTS;

/**
 * Compile `mod` into `out`. `root` is where the compiled files will live when they run (defaults to
 * `out`); Claude Code resolves its own ${CLAUDE_PLUGIN_ROOT}, the others need the absolute path.
 */
export async function compile(mod: Mod, out: string, h: ModHarness, opts: { root?: string } = {}): Promise<CompileResult> {
  const root = opts.root ?? out;
  await mkdir(out, { recursive: true });
  const res: CompileResult = { harness: h, files: [], gaps: [] };
  const write = async (rel: string, text: string) => {
    await mkdir(dirname(join(out, rel)), { recursive: true });
    await writeFile(join(out, rel), text);
    res.files.push(rel);
  };
  if (h === 'claude' && mod.claude) {
    await copyPayload(mod, out, res);
  } else if (h === 'claude') await compileClaude(mod, out, write, res);
  else if (h === 'codex') await compileCodex(mod, out, root, write, res);
  else await compileOpenCode(mod, out, root, write, res);
  if (mod.claude && h !== 'claude') res.gaps.push(...mod.claude.gaps);
  if (mod.manifest.panel) res.gaps.push(`panel "${mod.manifest.panel.title}": shown in Noctis's own app only; ${h} has no place for it`);
  await write(MARKER, JSON.stringify({ name: mod.manifest.name, version: mod.manifest.version, harness: h }, null, 2) + '\n');
  return res;
}

/** Files of a Claude Code plugin that only Claude Code reads. Codex would take the same hooks.json for its own. */
const CLAUDE_ONLY = /^(\.claude-plugin|agents|hooks\/hooks\.json|\.mcp\.json|\.lsp\.json)(\/|$)/;

type Write = (rel: string, text: string) => Promise<void>;

/** Copy every file of the mod except its manifest, so the scripts hooks and MCP servers call are there. */
async function copyPayload(mod: Mod, out: string, res: CompileResult, skip: (rel: string) => boolean = () => false): Promise<void> {
  await cp(mod.dir, out, {
    recursive: true,
    filter: (src) => {
      const rel = src.slice(mod.dir.length).replace(/^[\\/]/, '');
      if (!rel) return true;
      return rel !== 'kaizen-mod.json' && !rel.split(/[\\/]/).includes('.git') && !skip(rel.replace(/\\/g, '/')) && !(mod.claude && res.harness !== 'claude' && CLAUDE_ONLY.test(rel.replace(/\\/g, '/')));
    },
  });
  res.files.push('(mod files)');
}

// ---- Claude Code: a plugin folder. Loads with --plugin-dir, or from ~/.claude/skills/<name> as <name>@skills-dir. ----

async function compileClaude(mod: Mod, out: string, write: Write, res: CompileResult): Promise<void> {
  const m = mod.manifest;
  await copyPayload(mod, out, res, (rel) => rel.startsWith('commands/') || rel.startsWith('skills/'));
  await write('.claude-plugin/plugin.json', json({ name: m.name, version: m.version, description: m.description, ...(m.author ? { author: { name: m.author } } : {}) }));
  for (const s of mod.skills) await copySkill(mod, s, join(out, 'skills', s.split('/').pop()!), res);
  for (const c of mod.commands) {
    const text = await readFile(join(mod.dir, c.file), 'utf8');
    await write(`commands/${c.name}.md`, `---\ndescription: ${yamlStr(c.description)}\n${c.argumentHint ? `argument-hint: ${yamlStr(c.argumentHint)}\n` : ''}---\n\n${body(text)}\n`);
  }
  if (m.hooks?.length) await write('hooks/hooks.json', json({ hooks: hooksJson(m.hooks, CLAUDE_EVENTS, '${CLAUDE_PLUGIN_ROOT}') }));
  if (m.mcp && Object.keys(m.mcp).length) await write('.mcp.json', json({ mcpServers: mcpJson(m.mcp, '${CLAUDE_PLUGIN_ROOT}') }));
}

// ---- Codex: a plugin (.codex-plugin/plugin.json) with skills and MCP servers, plus hooks for hooks.json. ----

async function compileCodex(mod: Mod, out: string, root: string, write: Write, res: CompileResult): Promise<void> {
  const m = mod.manifest;
  await copyPayload(mod, out, res, (rel) => rel.startsWith('commands/') || rel.startsWith('skills/'));
  for (const s of mod.skills) await copySkill(mod, s, join(out, 'skills', s.split('/').pop()!), res, root);
  // Codex plugins carry no slash commands: each command becomes a skill of the same name ($name).
  for (const c of mod.commands) {
    const text = body(await readFile(join(mod.dir, c.file), 'utf8')).replaceAll('${CLAUDE_PLUGIN_ROOT}', root).replaceAll('$ARGUMENTS', 'the text the person gave with the request');
    await write(`skills/${c.name}/SKILL.md`, `---\nname: ${c.name}\ndescription: ${yamlStr(`Use when the person types /${c.name} or $${c.name}, or asks to: ${c.description}`)}\n---\n\n${text}\n`);
  }
  if (mod.commands.length) res.gaps.push(`commands (${mod.commands.map((c) => '/' + c.name).join(', ')}): Codex plugins have no slash commands, so each is a skill; invoke it as $${mod.commands[0]!.name}`);
  const hasMcp = Boolean(m.mcp && Object.keys(m.mcp).length);
  if (hasMcp) await write('.mcp.json', json({ mcpServers: mcpJson(m.mcp!, root) }));
  await write(
    '.codex-plugin/plugin.json',
    json({
      name: m.name,
      version: m.version,
      description: m.description,
      ...(m.author ? { author: { name: m.author } } : {}),
      ...(mod.skills.length || mod.commands.length ? { skills: './skills/' } : {}),
      ...(hasMcp ? { mcpServers: './.mcp.json' } : {}),
      interface: { displayName: m.name, shortDescription: m.description.slice(0, 120) },
    }),
  );
  if (m.hooks?.length) {
    // Plugins installed from the CLI do not bring hooks; install merges these into ~/.codex/hooks.json.
    await write('hooks/hooks.json', json({ hooks: hooksJson(m.hooks, CODEX_EVENTS, root, m.name) }));
    res.gaps.push('hooks: not loaded from a Codex plugin; install adds them to ~/.codex/hooks.json, and Codex asks you to trust them in /hooks');
  }
}

// ---- OpenCode: a config-folder tree (commands/, skills/, plugins/*.js, opencode.json with mcp). ----

async function compileOpenCode(mod: Mod, out: string, root: string, write: Write, res: CompileResult): Promise<void> {
  const m = mod.manifest;
  const own = join(out, 'kaizen-mods', m.name);
  // Scripts live in their own folder so nothing else in the config folder is touched.
  await copyPayload(mod, own, res, (rel) => rel.startsWith('commands/') || rel.startsWith('skills/'));
  const modRoot = join(root, 'kaizen-mods', m.name);
  for (const s of mod.skills) await copySkill(mod, s, join(out, 'skills', s.split('/').pop()!), res, modRoot);
  for (const c of mod.commands) {
    const text = await readFile(join(mod.dir, c.file), 'utf8');
    await write(`commands/${c.name}.md`, `---\ndescription: ${yamlStr(c.description)}\n---\n\n${body(text).replaceAll('${CLAUDE_PLUGIN_ROOT}', modRoot)}\n`);
  }
  if (m.hooks?.length) await write(`plugins/kaizen-mod-${m.name}.js`, openCodePlugin(m.name, m.hooks, modRoot));
  if (m.mcp && Object.keys(m.mcp).length) {
    const mcp = Object.fromEntries(Object.entries(mcpJson(m.mcp, modRoot)).map(([n, s]) => [n, { type: 'local', command: [s.command, ...s.args], environment: s.env, enabled: true }]));
    await write('opencode.json', json({ $schema: 'https://opencode.ai/config.json', mcp }));
  }
}

/**
 * An OpenCode plugin that runs the mod's hook commands. OpenCode 1 calls `server`, OpenCode 2 calls `setup`.
 * Hooks are written with Claude Code's tool names, so the payload on stdin carries those too (`tool_name`,
 * `tool_input`) beside OpenCode's own (`tool`, `args`). Exit 2 or a JSON "deny" from a before-tool hook
 * blocks the tool.
 */
export function openCodePlugin(name: string, hooks: ModHook[], root: string): string {
  return `// Generated by Noctis from mod "${name}". Edit the mod, not this file.
import { spawnSync } from "node:child_process";

const NAME = ${JSON.stringify(name)};
const ROOT = ${JSON.stringify(root)};
const HOOKS = ${JSON.stringify(hooks.map((h) => ({ ...h, command: h.command.replaceAll('${MOD_ROOT}', root) })))};
const CLAUDE = { bash: ["Bash"], shell: ["Bash"], edit: ["Edit"], patch: ["Edit", "Write"], apply_patch: ["Edit", "Write"], write: ["Write"], read: ["Read"], glob: ["Glob"], grep: ["Grep"], webfetch: ["WebFetch"], websearch: ["WebSearch"], task: ["Task", "Agent"], subagent: ["Task", "Agent"], skill: ["Skill"], todowrite: ["TodoWrite"] };
const EVENTS = { "before-tool": "PreToolUse", "after-tool": "PostToolUse", "session-start": "SessionStart", stop: "Stop" };

function run(h, payload) {
  return spawnSync(h.command, { shell: true, input: JSON.stringify(payload), encoding: "utf8", timeout: (h.timeoutSec ?? 60) * 1000, env: { ...process.env, MOD_ROOT: ROOT, CLAUDE_PLUGIN_ROOT: ROOT } });
}
function matching(event, tool) {
  const names = [tool ?? "", ...(CLAUDE[tool] ?? [])];
  return HOOKS.filter((h) => h.event === event && (!h.matcher || h.matcher === "*" || names.some((n) => new RegExp("^(" + h.matcher + ")$", "i").test(n))));
}
function toolPayload(event, session, cwd, tool, args) {
  const a = args && typeof args === "object" ? args : {};
  const file = a.filePath ?? a.path;
  const input = { ...a, ...(file !== undefined ? { file_path: file } : {}), ...(a.oldString !== undefined ? { old_string: a.oldString } : {}), ...(a.newString !== undefined ? { new_string: a.newString } : {}) };
  return { event, session, tool, args, hook_event_name: EVENTS[event], session_id: session, cwd, tool_name: CLAUDE[tool]?.[0] ?? tool, tool_input: input };
}
function refusal(r) {
  if (r.status === 2) return (r.stderr || "blocked by " + NAME).trim();
  if (r.status !== 0) return undefined;
  let out;
  try { out = JSON.parse(r.stdout); } catch { return undefined; }
  const own = out?.hookSpecificOutput;
  if (own?.permissionDecision === "deny") return own.permissionDecisionReason || "blocked by " + NAME;
  if (out?.decision === "block") return out.reason || "blocked by " + NAME;
}
function before(session, cwd, tool, args) {
  for (const h of matching("before-tool", tool)) {
    const why = refusal(run(h, toolPayload("before-tool", session, cwd, tool, args)));
    if (why) throw new Error(why);
  }
}
function after(session, cwd, tool, args, output) {
  for (const h of matching("after-tool", tool)) run(h, { ...toolPayload("after-tool", session, cwd, tool, args), output, tool_response: output });
}
function lifecycle(event, session, cwd) {
  for (const h of matching(event)) run(h, { event, session, hook_event_name: EVENTS[event], session_id: session, cwd });
}

export const KaizenMod = async (host) => ({
  "tool.execute.before": async (input, output) => before(input.sessionID, host?.directory, input.tool, output.args),
  "tool.execute.after": async (input, output) => after(input.sessionID, host?.directory, input.tool, input.args, output?.output),
  event: async ({ event }) => {
    const which = event?.type === "session.created" ? "session-start" : event?.type === "session.idle" ? "stop" : undefined;
    if (which) lifecycle(which, event.properties?.info?.id ?? event.properties?.sessionID, host?.directory);
  },
});

export default {
  id: ${JSON.stringify(`kaizen-mod-${name}`)},
  server: KaizenMod,
  setup: async (ctx) => {
    const cwd = ctx.location?.directory;
    const started = new Set();
    // OpenCode 2 creates the session before plugins can listen, so the start hook runs on its first model call or tool.
    const start = (session) => {
      if (started.has(session)) return;
      started.add(session);
      lifecycle("session-start", session, cwd);
    };
    await ctx.tool.hook("execute.before", (e) => { start(e.sessionID); before(e.sessionID, cwd, e.tool, e.input); });
    await ctx.tool.hook("execute.after", (e) => after(e.sessionID, cwd, e.tool, e.input, e.status === "completed" ? e.result?.output : e.error?.message));
    if (HOOKS.some((h) => h.event === "session-start")) await ctx.session.hook("context", (e) => start(e.sessionID));
    // Marked experimental by OpenCode: without it only the stop hooks are lost, so the guards must still load.
    if (HOOKS.some((h) => h.event === "stop")) await Promise.resolve(ctx.session.hook("experimental.idle", (e) => lifecycle("stop", e.sessionID, cwd))).catch(() => {});
  },
};
`;
}

function hooksJson(hooks: ModHook[], events: Record<HookEvent, string>, root: string, owner?: string): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const h of hooks) {
    const handler = { type: 'command', command: h.command.replaceAll('${MOD_ROOT}', root), ...(h.timeoutSec ? { timeout: h.timeoutSec } : {}), ...(owner ? { statusMessage: `kaizen mod ${owner}` } : {}) };
    (out[events[h.event]] ??= []).push({ ...(h.matcher ? { matcher: h.matcher } : {}), hooks: [handler] });
  }
  return out;
}

function mcpJson(mcp: NonNullable<Mod['manifest']['mcp']>, root: string): Record<string, { command: string; args: string[]; env: Record<string, string> }> {
  const sub = (s: string) => s.replaceAll('${MOD_ROOT}', root);
  return Object.fromEntries(
    Object.entries(mcp).map(([n, s]) => [n, { command: sub(s.command), args: (s.args ?? []).map(sub), env: Object.fromEntries(Object.entries(s.env ?? {}).map(([k, v]) => [k, sub(v)])) }]),
  );
}

async function copySkill(mod: Mod, rel: string, dest: string, res: CompileResult, root?: string): Promise<void> {
  await cp(join(mod.dir, rel), dest, { recursive: true });
  if (mod.claude && root) {
    const file = join(dest, 'SKILL.md');
    await writeFile(file, (await readFile(file, 'utf8')).replaceAll('${CLAUDE_PLUGIN_ROOT}', root));
  }
  res.files.push(`skills/${rel.split('/').pop()}/SKILL.md`);
}

const json = (o: unknown) => JSON.stringify(o, null, 2) + '\n';
const yamlStr = (s: string) => JSON.stringify(s);

// ---- Placing a compiled mod into a harness's own folders, and taking it out again. ----

export interface Placement {
  /** Paths Noctis created (folders or files); removal deletes exactly these. */
  paths: string[];
  /** Config files Noctis merged entries into; removal takes those entries out again. */
  merged: string[];
  /** What the person still has to do in the harness. */
  next: string[];
}

/** Install a compiled build into the harness's folders. Refuses to overwrite anything Noctis did not write. */
export async function place(h: ModHarness, build: string, name: string, homes: HarnessHomes, prev?: Placement): Promise<Placement> {
  const p: Placement = { paths: [], merged: [], next: [] };
  if (h === 'claude') {
    // Claude Code loads ~/.claude/skills/<name>/.claude-plugin as plugin <name>@skills-dir.
    const dir = join(homes.claude, 'skills', name);
    await guard(dir);
    await rm(dir, { recursive: true, force: true });
    await cp(build, dir, { recursive: true });
    p.paths.push(dir);
    p.next.push(`Claude Code loads it next session as ${name}@skills-dir (or run /reload-plugins).`);
  } else if (h === 'codex') {
    const dir = join(homes.agents, 'plugins', name);
    await guard(dir);
    await rm(dir, { recursive: true, force: true });
    await cp(build, dir, { recursive: true });
    p.paths.push(dir);
    const market = join(homes.agents, 'plugins', 'marketplace.json');
    const m = (await readJson(market)) ?? { name: 'personal', interface: { displayName: 'Personal' }, plugins: [] };
    m.plugins = [...(m.plugins ?? []).filter((x: any) => x?.name !== name), { name, source: { source: 'local', path: `./.agents/plugins/${name}` }, policy: { installation: 'AVAILABLE' }, category: 'Noctis' }];
    await writeJsonBackedUp(market, m);
    p.merged.push(market);
    p.next.push(`In Codex, open /plugins and install "${name}" from the Personal marketplace.`);
    const hooks = await readJson(join(build, 'hooks', 'hooks.json'));
    if (hooks) {
      const file = join(homes.codex, 'hooks.json');
      const cur = (await readJson(file)) ?? { hooks: {} };
      cur.hooks = mergeHooks(stripHooks(cur.hooks ?? {}, name), hooks.hooks);
      await writeJsonBackedUp(file, cur);
      p.merged.push(file);
      p.next.push('In Codex, open /hooks and trust the new hooks; Codex does not run hooks you have not trusted.');
    }
  } else {
    const ocHome = homes.opencode;
    for (const rel of ['commands', 'skills', 'plugins', 'kaizen-mods']) {
      const from = join(build, rel);
      if (!existsSync(from)) continue;
      for (const entry of await listTop(from)) {
        const dest = join(ocHome, rel, entry);
        if (existsSync(dest) && !prev?.paths.includes(dest)) throw new Error(`${dest} exists and was not made by Noctis. Move it first.`);
        await mkdir(dirname(dest), { recursive: true });
        await rm(dest, { recursive: true, force: true });
        await cp(join(from, entry), dest, { recursive: true });
        p.paths.push(dest);
      }
    }
    const frag = await readJson(join(build, 'opencode.json'));
    if (frag?.mcp) {
      const file = join(ocHome, 'opencode.json');
      const cur = (await readJson(file)) ?? { $schema: 'https://opencode.ai/config.json' };
      cur.mcp = { ...(cur.mcp ?? {}), ...frag.mcp };
      await writeJsonBackedUp(file, cur);
      p.merged.push(file);
      await writeFile(join(ocHome, 'kaizen-mods', name, '.mcp-keys.json'), JSON.stringify(Object.keys(frag.mcp)));
    }
    p.next.push('OpenCode loads it on its next start.');
  }
  return p;
}

export async function unplace(h: ModHarness, name: string, placement: Placement, homes: HarnessHomes): Promise<void> {
  if (h === 'opencode') {
    const keysFile = join(homes.opencode, 'kaizen-mods', name, '.mcp-keys.json');
    const keys: string[] = existsSync(keysFile) ? JSON.parse(await readFile(keysFile, 'utf8')) : [];
    const file = join(homes.opencode, 'opencode.json');
    const cur = await readJson(file);
    if (cur?.mcp && keys.length) {
      for (const k of keys) delete cur.mcp[k];
      await writeJsonBackedUp(file, cur);
    }
  }
  if (h === 'codex') {
    const market = join(homes.agents, 'plugins', 'marketplace.json');
    const m = await readJson(market);
    if (m?.plugins) {
      m.plugins = m.plugins.filter((x: any) => x?.name !== name);
      await writeJsonBackedUp(market, m);
    }
    const file = join(homes.codex, 'hooks.json');
    const cur = await readJson(file);
    if (cur?.hooks) {
      cur.hooks = stripHooks(cur.hooks, name);
      await writeJsonBackedUp(file, cur);
    }
  }
  for (const path of placement.paths) await rm(path, { recursive: true, force: true });
}

function mergeHooks(a: Record<string, unknown[]>, b: Record<string, unknown[]>): Record<string, unknown[]> {
  const out = { ...a };
  for (const [ev, list] of Object.entries(b)) out[ev] = [...(out[ev] ?? []), ...list];
  return out;
}

/** Drop the hook groups a mod added (each handler carries statusMessage "kaizen mod <name>"). */
export function stripHooks(hooks: Record<string, any[]>, name: string): Record<string, any[]> {
  const mine = (g: any) => Array.isArray(g?.hooks) && g.hooks.length > 0 && g.hooks.every((x: any) => x?.statusMessage === `kaizen mod ${name}`);
  const out: Record<string, any[]> = {};
  for (const [ev, list] of Object.entries(hooks)) {
    const kept = (list ?? []).filter((g) => !mine(g));
    if (kept.length) out[ev] = kept;
  }
  return out;
}

async function guard(dir: string): Promise<void> {
  if (existsSync(dir) && !existsSync(join(dir, MARKER))) throw new Error(`${dir} exists and was not made by Noctis. Move it first.`);
}

async function listTop(dir: string): Promise<string[]> {
  const { readdir } = await import('node:fs/promises');
  return (await readdir(dir)).filter((n) => n !== MARKER);
}

async function readJson(file: string): Promise<any | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Write a harness config file, keeping the first version Noctis ever saw as <file>.kaizen-backup. */
async function writeJsonBackedUp(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const backup = `${file}.kaizen-backup`;
  if (existsSync(file) && !existsSync(backup)) await copyFile(file, backup);
  await writeFile(file, json(value));
}
