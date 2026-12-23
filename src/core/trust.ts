import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { kaizenHome } from './ledger.js';

/**
 * A repo can carry its own agent configuration that runs code the moment an agent starts there:
 * MCP servers (.mcp.json), Claude Code hooks, status line or key helper (.claude/settings.json),
 * Codex MCP servers (.codex/config.toml), OpenCode MCP servers and plugins. Run headless, the
 * agents start these without asking. Noctis asks once per repo and again whenever they change.
 */
const FILES: Array<{ path: string; risky: (text: string) => string[] }> = [
  { path: '.mcp.json', risky: (t) => keysUnder(t, 'mcpServers').map((k) => `MCP server "${k}"`) },
  {
    path: '.claude/settings.json',
    risky: (t) => [
      ...keysUnder(t, 'hooks').map((k) => `${k} hook`),
      ...['statusLine', 'apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'otelHeadersHelper'].filter((k) => hasKey(t, k)).map((k) => `${k} command`),
      ...keysUnder(t, 'mcpServers').map((k) => `MCP server "${k}"`),
      ...(hasKey(t, 'enableAllProjectMcpServers') ? ['auto-enabled project MCP servers'] : []),
    ],
  },
  { path: '.codex/config.toml', risky: (t) => [...t.matchAll(/^\s*\[(mcp_servers\.[^\]]+|hooks[^\]]*)\]/gm)].map((m) => `[${m[1]}]`) },
  { path: 'opencode.json', risky: (t) => [...keysUnder(t, 'mcp').map((k) => `MCP server "${k}"`), ...(hasKey(t, 'plugin') ? ['plugins'] : [])] },
  { path: 'opencode.jsonc', risky: (t) => [...keysUnder(t, 'mcp').map((k) => `MCP server "${k}"`), ...(hasKey(t, 'plugin') ? ['plugins'] : [])] },
];

export interface RepoAgentConfig {
  /** Files that would run something, with what they would run. */
  found: Array<{ path: string; runs: string[] }>;
  /** Hash over those files' contents; trust is recorded against it. */
  hash: string;
}

export async function scanRepoAgentConfig(repo: string): Promise<RepoAgentConfig> {
  const h = createHash('sha256');
  const found: RepoAgentConfig['found'] = [];
  for (const f of FILES) {
    const file = join(repo, f.path);
    if (!existsSync(file)) continue;
    const text = await readFile(file, 'utf8').catch(() => '');
    const runs = f.risky(text);
    if (!runs.length) continue;
    found.push({ path: f.path, runs });
    h.update(`${f.path}\0${text}\0`);
  }
  return { found, hash: found.length ? h.digest('hex') : '' };
}

const trustFile = () => join(kaizenHome(), 'trusted-repos.json');

async function loadTrust(): Promise<Record<string, string>> {
  try {
    return JSON.parse(await readFile(trustFile(), 'utf8')) as Record<string, string>;
  } catch {
    return {};
  }
}

/** Record that the person reviewed this repo's agent configuration as it is now. */
export async function trustRepo(repo: string): Promise<RepoAgentConfig> {
  const scan = await scanRepoAgentConfig(repo);
  const all = await loadTrust();
  all[resolve(repo)] = scan.hash;
  await mkdir(dirname(trustFile()), { recursive: true });
  await writeFile(trustFile(), JSON.stringify(all, null, 2) + '\n', { mode: 0o600 });
  return scan;
}

export class UntrustedRepoError extends Error {
  constructor(public scan: RepoAgentConfig, repo: string) {
    super(
      `This repo has its own agent configuration that agents would run without asking:\n` +
        scan.found.map((f) => `  ${f.path}: ${f.runs.join(', ')}`).join('\n') +
        `\nRead those files, then run "noctis trust" in ${repo} (again after they change).`,
    );
  }
}

/** Throws UntrustedRepoError unless the repo runs nothing or the person trusted it as it is now. */
export async function assertTrusted(repo: string): Promise<void> {
  const scan = await scanRepoAgentConfig(repo);
  if (!scan.found.length) return;
  if ((await loadTrust())[resolve(repo)] === scan.hash) return;
  throw new UntrustedRepoError(scan, repo);
}

function parseLoose(text: string): any {
  try {
    // JSONC: drop // and /* */ comments outside strings, and trailing commas.
    const stripped = text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, s) => s ?? '').replace(/,(\s*[}\]])/g, '$1');
    return JSON.parse(stripped);
  } catch {
    return undefined;
  }
}

function keysUnder(text: string, key: string): string[] {
  const j = parseLoose(text);
  if (j === undefined) return text.includes(`"${key}"`) ? [`(unreadable ${key})`] : [];
  const v = j?.[key];
  return v && typeof v === 'object' ? Object.keys(v) : [];
}

function hasKey(text: string, key: string): boolean {
  const j = parseLoose(text);
  return j === undefined ? text.includes(`"${key}"`) : j?.[key] !== undefined && j?.[key] !== false && j?.[key] !== null;
}
