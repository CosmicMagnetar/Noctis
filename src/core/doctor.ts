import { accessSync, constants, existsSync, readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir, platform, release } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLock, GLOBAL_STORE, listSkills } from '../skills/store.js';
import { planEnv } from './claude-login.js';
import { loadConfig } from './config.js';
import { probeGeminiKey, probeHermes, probesOn } from './probe.js';
import { realpathSync } from 'node:fs';
import { capture, which, whichAll } from './exec.js';

/**
 * `noctis doctor`: what is installed, what is signed in, and how lean the setup is.
 * Secrets are never read into the report: auth is reported as a method ("ChatGPT",
 * "API key (env)"), and anything shaped like a key is scrubbed before display.
 */

export interface ToolInfo {
  id: string;
  name: string;
  kind: 'cli' | 'app';
  installed: boolean;
  /** Noctis can drive it headless today. */
  drivable?: boolean;
  version?: string;
  path?: string;
  auth?: AuthInfo;
}

export interface AuthInfo {
  state: 'signed-in' | 'signed-out' | 'unknown';
  /** How, never the credential itself: "Claude account", "ChatGPT", "API key (env)". */
  method?: string;
  /** Why a sign-in that looks present does not work: a refused key, a retired model, a server that is down. */
  problem?: string;
}

export interface Check {
  id: string;
  label: string;
  status: 'good' | 'warn' | 'off' | 'info';
  detail: string;
  /** One command that fixes it, when there is one. */
  fix?: string;
}

export interface DoctorReport {
  kaizen: { version: string; node: string; os: string; git?: string };
  clis: ToolInfo[];
  apps: ToolInfo[];
  tokens: Check[];
  /** Agents that are set up (config folder present) but have no command on PATH, e.g. IDE agents. */
  configs?: string[];
  repo?: { root: string; verify?: string; alwaysLoadedTokens: number };
}

// ---------- redaction ----------

const SECRETISH = [
  /sk-[A-Za-z0-9_\-*]{4,}/g, // OpenAI / Anthropic style, including masked forms like sk-proj-***ABCDE
  /sk-ant-[A-Za-z0-9_\-*]+/g,
  /AIza[0-9A-Za-z_\-]{10,}/g, // Google
  /gh[pousr]_[A-Za-z0-9]{10,}/g, // GitHub
  /xox[abpr]-[A-Za-z0-9-]{10,}/g, // Slack
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, // AWS access key ids
  /\bBearer\s+[A-Za-z0-9._~+/\-]{16,}=*/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /[\w.+-]+@[\w-]+\.[\w.]+/g, // email addresses
];
const LONG_TOKEN = /\b[A-Za-z0-9_\-]{32,}\b/g; // long opaque tokens (also hides hashes and long names)

/** Known credential shapes and emails only: for logs, where commit hashes and long names must survive. */
export function redactSecrets(text: string): string {
  return SECRETISH.reduce((t, re) => t.replace(re, '[hidden]'), text);
}

/** Remove anything that looks like a credential or an email before it reaches the screen. */
export function redact(text: string): string {
  return redactSecrets(text).replace(LONG_TOKEN, '[hidden]');
}

// ---------- tools ----------

interface CliSpec {
  id: string;
  name: string;
  bins: string[];
  drivable?: boolean;
  versionArgs?: string[];
  auth?: () => Promise<AuthInfo>;
}

const env = (...names: string[]) => names.find((n) => Boolean(process.env[n]));
const home = (...p: string[]) => join(homedir(), ...p);

async function claudeAuth(bin: string): Promise<AuthInfo> {
  const key = env('ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN');
  const res = await capture(bin, ['auth', 'status', '--json'], { timeoutMs: 8000 });
  try {
    const j = JSON.parse(res.stdout) as { loggedIn?: boolean; authMethod?: string; apiProvider?: string };
    const provider = j.apiProvider && j.apiProvider !== 'firstParty' ? ` via ${j.apiProvider}` : '';
    const unused = 'ANTHROPIC_API_KEY' in (await planEnv(bin)) ? ', not the API key in your shell' : '';
    if (j.loggedIn) return { state: 'signed-in', method: claudeMethod(j.authMethod) + provider + unused };
    if (key) return { state: 'signed-in', method: `API key (${key})` };
    // Known Claude Code quirk: JSON can say false while a credentials file works. Fall back to text mode.
    const text = await capture(bin, ['auth', 'status', '--text'], { timeoutMs: 8000 });
    if (/login method|profile:/i.test(text.stdout)) return { state: 'signed-in', method: claudeMethod(text.stdout) };
    return { state: 'signed-out' };
  } catch {
    return key ? { state: 'signed-in', method: `API key (${key})` } : { state: 'unknown' };
  }
}

function claudeMethod(raw = ''): string {
  if (/max/i.test(raw)) return 'Claude Max';
  if (/pro\b/i.test(raw)) return 'Claude Pro';
  if (/team|enterprise/i.test(raw)) return 'Claude Team';
  if (/api[_ ]?key/i.test(raw)) return 'API key';
  if (/oauth|claude\.?ai|account|user_oauth/i.test(raw)) return 'Claude account';
  return 'signed in';
}

async function codexAuth(bin: string): Promise<AuthInfo> {
  const res = await capture(bin, ['login', 'status'], { timeoutMs: 8000 });
  return parseCodexLogin(`${res.stdout}\n${res.stderr}`);
}

/** Map `codex login status` output to a method. The masked key Codex prints is never kept. */
export function parseCodexLogin(out: string): AuthInfo {
  if (/not logged in/i.test(out)) return env('OPENAI_API_KEY') ? { state: 'signed-in', method: 'API key (OPENAI_API_KEY)' } : { state: 'signed-out' };
  if (/chatgpt/i.test(out)) return { state: 'signed-in', method: 'ChatGPT' };
  if (/api key/i.test(out)) return { state: 'signed-in', method: 'API key' }; // the masked key Codex prints is dropped
  if (/logged in/i.test(out)) return { state: 'signed-in', method: 'signed in' };
  return { state: 'unknown' };
}

export { claudeMethod };

function fileOrEnv(files: string[], envs: string[], fileMethod: string): () => Promise<AuthInfo> {
  return async () => {
    const e = env(...envs);
    if (e) return { state: 'signed-in', method: `API key (${e})` };
    if (files.some((f) => existsSync(f))) return { state: 'signed-in', method: fileMethod };
    return { state: 'unknown' };
  };
}

export const CLI_SPECS: CliSpec[] = [
  { id: 'claude', name: 'Claude Code', bins: ['claude'], drivable: true },
  { id: 'codex', name: 'Codex CLI', bins: ['codex'], drivable: true },
  { id: 'opencode', name: 'OpenCode', bins: ['opencode'], drivable: true,
    auth: fileOrEnv([home('.local', 'share', 'opencode', 'auth.json')], ['OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY'], 'providers configured') },
  { id: 'hermes', name: 'Hermes Agent', bins: ['hermes'], drivable: true, auth: fileOrEnv([home('.hermes', '.env'), home('.hermes', 'auth.json')], ['OPENROUTER_API_KEY', 'NOUS_API_KEY'], 'configured') },
  { id: 'gemini', name: 'Gemini CLI', bins: ['gemini'], drivable: true, auth: fileOrEnv([home('.gemini', 'oauth_creds.json')], ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], 'Google account') },
  { id: 'cursor', name: 'Cursor Agent', bins: ['cursor-agent', 'agent'], auth: fileOrEnv([], ['CURSOR_API_KEY'], '') },
  { id: 'copilot', name: 'Copilot CLI', bins: ['copilot'], auth: fileOrEnv([home('.copilot', 'config.json')], ['GH_TOKEN', 'GITHUB_TOKEN'], 'GitHub account') },
  { id: 'qwen', name: 'Qwen Code', bins: ['qwen'], auth: fileOrEnv([home('.qwen', 'oauth_creds.json')], ['DASHSCOPE_API_KEY'], 'Qwen account') },
  { id: 'kilo', name: 'Kilo Code', bins: ['kilocode', 'kilo'] },
  { id: 'aider', name: 'Aider', bins: ['aider'], auth: fileOrEnv([], ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY'], '') },
  { id: 'amp', name: 'Amp', bins: ['amp'], auth: fileOrEnv([], ['AMP_API_KEY'], '') },
  { id: 'droid', name: 'Factory Droid', bins: ['droid'], auth: fileOrEnv([], ['FACTORY_API_KEY'], '') },
  { id: 'goose', name: 'Goose', bins: ['goose'] },
  { id: 'crush', name: 'Crush', bins: ['crush'] },
  { id: 'cline', name: 'Cline CLI', bins: ['cline'] },
  { id: 'continue', name: 'Continue CLI', bins: ['cn'] },
  { id: 'auggie', name: 'Augment (auggie)', bins: ['auggie'] },
  { id: 'kiro', name: 'Kiro CLI', bins: ['kiro-cli', 'kiro'] },
  { id: 'junie', name: 'Junie CLI', bins: ['junie'] },
  { id: 'qodo', name: 'Qodo Command', bins: ['qodo'] },
  { id: 'lmstudio', name: 'LM Studio (lms)', bins: ['lms'], auth: async () => ({ state: 'signed-in', method: 'local, no key' }) },
  { id: 'ollama', name: 'Ollama (local models)', bins: ['ollama'], auth: async () => ({ state: 'signed-in', method: 'local, no key' }) },
];

/** Desktop apps worth knowing about (macOS). Version comes from the app bundle. */
export const APP_SPECS: Array<{ id: string; name: string; bundles: string[] }> = [
  { id: 'claude-app', name: 'Claude', bundles: ['Claude.app'] },
  { id: 'codex-app', name: 'Codex', bundles: ['Codex.app'] },
  { id: 'chatgpt-app', name: 'ChatGPT', bundles: ['ChatGPT.app'] },
  { id: 'cursor-app', name: 'Cursor', bundles: ['Cursor.app'] },
  { id: 'windsurf-app', name: 'Windsurf', bundles: ['Windsurf.app'] },
  { id: 'antigravity-app', name: 'Antigravity', bundles: ['Antigravity.app'] },
  { id: 'vscode-app', name: 'VS Code', bundles: ['Visual Studio Code.app'] },
  { id: 'zed-app', name: 'Zed', bundles: ['Zed.app'] },
  { id: 'ghostty-app', name: 'Ghostty', bundles: ['Ghostty.app'] },
];

export function cleanVersion(raw: string): string | undefined {
  const line = raw.trim().split('\n').find((l) => /\d+\.\d+/.test(l)) ?? raw.trim().split('\n')[0];
  if (!line) return undefined;
  const m = line.match(/v?(\d+\.\d+(?:\.\d+)?(?:[-.][\w.]+)?)/);
  // No version number means the tool printed something else (an error, a wrapper's notice): show nothing rather than noise.
  return m ? m[1] : undefined;
}

/**
 * Where agent CLIs install themselves. A terminal sees these via your shell profile, but the Mac app,
 * cron and other non-login processes often do not, so look in them directly.
 */
export function extraBinDirs(): string[] {
  const dirs = [
    home('.local', 'bin'), home('.bun', 'bin'), home('.npm-global', 'bin'), home('.cargo', 'bin'), home('.volta', 'bin'),
    home('Library', 'pnpm'), home('.opencode', 'bin'), home('.claude', 'local'), home('.deno', 'bin'), home('go', 'bin'),
    '/opt/homebrew/bin', '/usr/local/bin',
  ];
  const nvm = home('.nvm', 'versions', 'node');
  try {
    for (const v of readdirSync(nvm).sort().reverse()) dirs.push(join(nvm, v, 'bin'));
  } catch {
    // no nvm
  }
  return dirs;
}

async function findBin(bin: string): Promise<string | undefined> {
  const onPath = await which(bin);
  if (onPath) return onPath;
  for (const d of extraBinDirs()) {
    const full = join(d, bin);
    try {
      accessSync(full, constants.X_OK);
      return full;
    } catch {
      // keep looking
    }
  }
  return undefined;
}

/** After a sign-in or an install, ask again. */
export function forgetSignIn(id: string): void {
  signInCache.delete(id);
}

/** Config folders of agents, by display name. Present folder + no CLI = "also set up". */
export const CONFIG_DIRS: Array<[string, string]> = [
  ['Cursor', '.cursor'], ['Windsurf', '.windsurf'], ['Cline', '.cline'], ['Junie', '.junie'], ['Qoder', '.qoder'],
  ['Devin', '.devin'], ['Kilo Code', '.kilo'], ['Antigravity', '.antigravity'], ['Codeium', '.codeium'], ['Continue', '.continue'],
  ['Z Code', '.zcode'], ['MiniMax Agent', '.minimax-agent'], ['Gemini', '.gemini'], ['Qwen Code', '.qwen'], ['Copilot', '.copilot'],
  ['Hermes', '.hermes'], ['Codex', '.codex'], ['OpenCode', '.config/opencode'], ['Ollama', '.ollama'], ['Void', '.void-editor'], ['Builder', '.builder'],
];

/**
 * Sign-in state of each installed agent, as doctor reports it. The manager plans with this: an agent
 * with no gauge but a known sign-in is usable, and one whose sign-in cannot be told is a last resort.
 */
const signInCache = new Map<string, { at: number; auth: AuthInfo }>();
export async function signInStates(ids: string[], maxAgeMs = 120_000): Promise<Map<string, AuthInfo>> {
  const out = new Map<string, AuthInfo>();
  await Promise.all(CLI_SPECS.filter((s) => ids.includes(s.id)).map(async (spec) => {
    const hit = signInCache.get(spec.id);
    if (hit && Date.now() - hit.at < maxAgeMs) return void out.set(spec.id, hit.auth);
    const auth = (await detectCli(spec).catch(() => undefined))?.auth ?? { state: 'unknown' as const };
    signInCache.set(spec.id, { at: Date.now(), auth });
    out.set(spec.id, auth);
  }));
  for (const id of ids) if (!out.has(id)) out.set(id, { state: 'unknown' });
  return out;
}

async function detectCli(spec: CliSpec): Promise<ToolInfo> {
  for (const bin of spec.bins) {
    const path = await findBin(bin);
    if (!path) continue;
    const v = await capture(path, spec.versionArgs ?? ['--version'], { timeoutMs: 8000 });
    const info: ToolInfo = { id: spec.id, name: spec.name, kind: 'cli', installed: true, drivable: spec.drivable, path, version: cleanVersion(`${v.stdout}\n${v.stderr}`) };
    if (spec.id === 'claude') info.auth = await claudeAuth(path);
    else if (spec.id === 'codex') info.auth = await codexAuth(path);
    else if (spec.auth) info.auth = await spec.auth();
    // A key or config that is present can still be dead (no billing, revoked, a retired model).
    if (info.auth?.state === 'signed-in' && probesOn()) {
      const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
      const probe = spec.id === 'gemini' && key && /API key/.test(info.auth.method ?? '') ? await probeGeminiKey(key)
        : spec.id === 'hermes' ? await probeHermes() : undefined;
      if (probe && !probe.ok) info.auth = { state: 'signed-out', method: info.auth.method, problem: probe.detail };
    }
    return info;
  }
  return { id: spec.id, name: spec.name, kind: 'cli', installed: false, drivable: spec.drivable };
}

async function detectApp(spec: (typeof APP_SPECS)[number]): Promise<ToolInfo> {
  if (platform() !== 'darwin') return { id: spec.id, name: spec.name, kind: 'app', installed: false };
  for (const bundle of spec.bundles) {
    for (const dir of ['/Applications', home('Applications')]) {
      const plist = join(dir, bundle, 'Contents', 'Info.plist');
      if (!existsSync(plist)) continue;
      const v = await capture('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', plist], { timeoutMs: 5000 });
      return { id: spec.id, name: spec.name, kind: 'app', installed: true, path: join(dir, bundle), version: v.stdout.trim() || undefined };
    }
  }
  return { id: spec.id, name: spec.name, kind: 'app', installed: false };
}

// ---------- token checks ----------

/** Rough token count: about 4 characters per token for English and code. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

/** Size of an instruction file plus the files it imports with @path (one level, as Claude Code does by default). */
export function instructionTokens(file: string): number {
  if (!existsSync(file)) return 0;
  const text = readFileSync(file, 'utf8');
  let total = estimateTokens(text);
  for (const m of text.matchAll(/^@(\S+)\s*$/gm)) {
    const target = m[1]!.startsWith('~/') ? home(m[1]!.slice(2)) : join(dirname(file), m[1]!);
    if (existsSync(target) && target !== file) total += estimateTokens(readFileSync(target, 'utf8'));
  }
  return total;
}

async function readJson(file: string): Promise<any> {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

export async function tokenChecks(repo?: string): Promise<{ checks: Check[]; alwaysLoaded: number }> {
  const checks: Check[] = [];
  const settings = (await readJson(home('.claude', 'settings.json'))) ?? {};
  const settingsText = JSON.stringify(settings);

  // 1. Always-loaded instructions: paid on every single turn.
  const globalMd = instructionTokens(home('.claude', 'CLAUDE.md'));
  const projectMd = repo ? Math.max(instructionTokens(join(repo, 'CLAUDE.md')), instructionTokens(join(repo, 'AGENTS.md'))) : 0;
  const always = globalMd + projectMd;
  checks.push({
    id: 'instructions',
    label: 'Always-loaded instructions',
    status: always > 3000 ? 'warn' : 'good',
    detail: `about ${always.toLocaleString()} tokens every turn${repo ? ` (global ${globalMd.toLocaleString()}, this repo ${projectMd.toLocaleString()})` : ''}`,
    fix: always > 3000 ? 'Trim CLAUDE.md / AGENTS.md; move detail into skills that load on demand' : undefined,
  });

  // 2. RTK: compresses shell output before the model reads it.
  const rtk = await which('rtk');
  const rtkHooked = /rtk/.test(settingsText);
  checks.push({
    id: 'rtk',
    label: 'RTK output compression',
    status: rtk && rtkHooked ? 'good' : rtk ? 'warn' : 'off',
    detail: rtk ? (rtkHooked ? `on (${cleanVersion((await capture(rtk, ['--version'], { timeoutMs: 5000 })).stdout) ?? 'installed'})` : 'installed but not hooked into Claude Code') : 'not installed',
    fix: rtk ? (rtkHooked ? undefined : 'rtk init -g --hook-only --auto-patch') : 'brew install rtk && rtk init -g --hook-only --auto-patch',
  });

  // 3. Output caps.
  const envs = settings.env ?? {};
  const caps = ['BASH_MAX_OUTPUT_LENGTH', 'MAX_MCP_OUTPUT_TOKENS'].filter((k) => envs[k] ?? process.env[k]);
  checks.push({
    id: 'caps',
    label: 'Tool output caps',
    status: caps.length === 2 ? 'good' : 'warn',
    detail: caps.length ? caps.map((k) => `${k}=${envs[k] ?? process.env[k]}`).join(', ') : 'not set: one noisy command can flood the context',
    fix: caps.length === 2 ? undefined : 'Set BASH_MAX_OUTPUT_LENGTH and MAX_MCP_OUTPUT_TOKENS in Claude Code settings.',
  });

  // 4. MCP servers: their tool definitions load into every session.
  const claudeJson = (await readJson(home('.claude.json'))) ?? {};
  const projectMcp = repo ? ((await readJson(join(repo, '.mcp.json')))?.mcpServers ?? {}) : {};
  const servers = Object.keys(claudeJson.mcpServers ?? {}).length + Object.keys(projectMcp).length;
  checks.push({
    id: 'mcp',
    label: 'MCP servers',
    status: servers > 5 ? 'warn' : 'good',
    detail: `${servers} configured${servers > 5 ? ': each adds tool definitions to every session' : ''}`,
    fix: servers > 5 ? 'Remove servers you rarely use: claude mcp remove <name>' : undefined,
  });

  // 5. Skills: selection degrades past about 20.
  const linked = (await listSkills(home('.claude', 'skills'))).length;
  const changed = await checkLock(GLOBAL_STORE);
  checks.push({
    id: 'skills',
    label: 'Skills',
    status: changed.length ? 'warn' : linked > 20 ? 'warn' : linked ? 'good' : 'off',
    detail: changed.length ? `${changed.join(', ')} changed since install` : `${linked} in ~/.claude/skills${linked > 20 ? ': past about 20 the agent picks the wrong one more often' : ''}`,
    fix: changed.length ? 'noctis skills check' : undefined,
  });

  // 6. Default model and effort: the biggest per-token lever.
  const model = settings.model ?? process.env.ANTHROPIC_MODEL;
  checks.push({
    id: 'model',
    label: 'Default model',
    status: 'info',
    detail: model ? `${model}${settings.effortLevel ? `, effort ${settings.effortLevel}` : ''}` : 'Claude Code default; Noctis picks per task (haiku/sonnet for small work)',
  });

  // 7. Verify command: without it, runs can't be checked.
  if (repo) {
    const cfg = await loadConfig(repo);
    checks.push({
      id: 'verify',
      label: 'Verify command',
      status: cfg.verify ? 'good' : 'warn',
      detail: cfg.verify ?? 'none found; runs cannot be checked',
      fix: cfg.verify ? undefined : 'Set "verify" in .kaizen/config.json',
    });
  }
  return { checks, alwaysLoaded: always };
}

// ---------- report ----------

const CLI_PACKAGE_NAMES = ['@cosmicmagnetar/noctis', 'ellery', 'kaizen-agent'];

export function kaizenVersion(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      const j = JSON.parse(readFileSync(pkg, 'utf8')) as { name?: string; version?: string };
      if (CLI_PACKAGE_NAMES.includes(j.name ?? '')) return j.version ?? '0.0.0';
    }
    dir = dirname(dir);
  }
  return '0.0.0';
}

/** Does this executable belong to a Noctis install (any copy: npm link, global install, the Mac app)? */
export function isKaizenAgent(bin: string): boolean {
  try {
    let dir = dirname(realpathSync(bin));
    for (let i = 0; i < 5; i++) {
      const pkg = join(dir, 'package.json');
      if (existsSync(pkg)) return CLI_PACKAGE_NAMES.includes((JSON.parse(readFileSync(pkg, 'utf8')) as { name?: string }).name ?? '');
      dir = dirname(dir);
    }
  } catch {
    // unreadable: not ours
  }
  return false;
}

/**
 * Is `ellery` on PATH this Noctis? Another tool with the same name would silently run instead.
 * `kaizen` and `kz` are older names for the same program: with no `ellery` on PATH, a `kaizen` that is ours counts.
 */
export async function commandCheck(): Promise<Check> {
  const label = 'noctis command';
  for (const name of ['noctis', 'ellery', 'kaizen']) {
    const all = await whichAll(name);
    if (!all.length) continue;
    if (isKaizenAgent(all[0]!)) {
      const others = all.filter((p) => !isKaizenAgent(p));
      return { id: 'command', label, status: others.length ? 'warn' : 'good', detail: others.length ? `Noctis runs first; also on PATH: ${others.join(', ')}` : all[0]! };
    }
    return { id: 'command', label, status: 'warn', detail: `another program runs as "${name}": ${all[0]}`, fix: `mv ${all[0]} ${all[0]}-old   (or use "kz", the legacy Noctis alias)` };
  }
  return { id: 'command', label, status: 'warn', detail: 'not on PATH', fix: 'Launch Noctis using the CLI package from the release page' };
}

export async function doctor(repo?: string): Promise<DoctorReport> {
  const [clis, apps, tokens, gitV, cmd] = await Promise.all([
    Promise.all(CLI_SPECS.map(detectCli)),
    Promise.all(APP_SPECS.map(detectApp)),
    tokenChecks(repo),
    capture('git', ['--version'], { timeoutMs: 5000 }),
    commandCheck(),
  ]);
  tokens.checks.unshift(cmd);
  const cliNames = clis.filter((c) => c.installed).map((c) => c.name.toLowerCase());
  const configs = CONFIG_DIRS.filter(([name, dir]) => existsSync(home(dir)) && !cliNames.some((n) => n.startsWith(name.toLowerCase().split(' ')[0]!))).map(([name]) => name);
  const verify = tokens.checks.find((c) => c.id === 'verify');
  return {
    kaizen: { version: kaizenVersion(), node: process.versions.node, os: `${platform()} ${release()}`, git: cleanVersion(gitV.stdout) },
    clis,
    apps,
    tokens: tokens.checks,
    configs,
    repo: repo ? { root: repo, verify: verify?.status === 'good' ? verify.detail : undefined, alwaysLoadedTokens: tokens.alwaysLoaded } : undefined,
  };
}
