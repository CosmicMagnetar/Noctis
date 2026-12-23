import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Connectors } from './connectors.js';
import { exclusions } from './exclude.js';
import type { AgentProfiles } from './profiles.js';
import type { LearnConfig } from './learn.js';
import type { Profile, TaskKind } from './types.js';

export interface KaizenConfig {
  /** One command that proves the work: format + typecheck + lint + tests. Noctis runs it, not the agent. */
  verify?: string;
  /** Prefer free models for routine work. Paid models only through your own login or keys. */
  freeFirst: boolean;
  /** Per-kind overrides of the router, e.g. { "review": { "harness": "codex" } }. */
  profiles: Partial<Record<TaskKind, Partial<Profile>>>;
  /** Hard stop per run, passed to harnesses that support it (Claude Code: --max-budget-usd). */
  maxBudgetUsd?: number;
  /** Work in an isolated git worktree (default). Turn off only for repos where worktrees break. */
  worktrees: boolean;
  /** Build a makeshift agent when no installed one fits a task (default on). */
  forge?: boolean;
  /**
   * The manager's brain. Default: the strongest model you are signed in to.
   * `model` alone: a local Ollama model (e.g. "lloyd"). `endpoint` + `model`: an OpenAI-compatible server;
   * `apiKeyEnv` names the environment variable holding its key (never the key itself).
   */
  /** Open-source agents (OpenCode, Aider, Goose, Qwen Code, Hermes…) go first. On by default when the closed vendors are switched off. */
  preferOpen?: boolean;
  /** Share of parts (0–1) given to another open agent to learn from (default 0.1 with preferOpen, else 0). */
  explore?: number;
  /** Harnesses and providers switched off for this repo, e.g. ["closed"] or ["claude", "codex"] (see exclude.ts). */
  exclude?: string[];
  /** false: parts go to linked machines only when Kai names one, never because this computer is busy. */
  pool?: boolean;
  manager?: {
    model?: string;
    endpoint?: string;
    apiKeyEnv?: string;
    /** Parts running at once (default 3). */
    parallel?: number;
    /** Most parts in one plan (default 5, at most 12). */
    maxParts?: number;
    /** Times a failed part is re-planned and retried (default 2). */
    retries?: number;
    /** When a review part reports high-severity findings, add a part that fixes them (default true). */
    fixReviews?: boolean;
    /** Hard stop for a whole plan, in US dollars as the harnesses report cost. */
    maxPlanUsd?: number;
    /**
     * Tokens (input + output, as the fuel ledger counts them) one plan may use. At 80% Kai warns; at
     * 100% no new part starts and running parts finish. Off when unset.
     */
    tokenBudget?: number;
    /** Keep .kaizen/manager-log.jsonl, Lloyd's training data (default true). */
    log?: boolean;
    /** "ask" (default): show the plan and wait for Start. "auto": start right away. */
    approve?: 'ask' | 'auto';
    /** true (default): pick solo or team per request and learn from results. "solo" or "team" fixes it; false always plans. */
    adapt?: boolean | 'solo' | 'team';
    /**
     * While an agent codes, a model that never sees its work writes tests from the request alone; the
     * reviewer weighs their result (spec-tests.ts). Off by default: it adds a model call to each code part.
     */
    specTests?: boolean;
    /** After a code part's tests pass, a reviewer from another vendor grades the diff against the part's "done" checks (default true). */
    reviewCode?: boolean;
  };
  /** This machine's name when it serves as a node for other Kaizens (default: its host name). */
  nodeName?: string;
  /** The manager's voice: a file path (relative to the repo) or the text itself. Default: Kai. */
  persona?: string;
  /**
   * Voice. `speak`: Kai reads replies aloud in the terminal. `sayVoice`: a system voice name.
   * Transcription for windows without dictation: `sttEndpoint` (OpenAI-compatible, key in the env
   * var named by `apiKeyEnv`, model `sttModel`) or local whisper.cpp with `whisperModel`.
   * `tts`: the call voice engine to prefer (chatterbox, kokoro, elevenlabs, hume, openai); ELLERY_TTS wins.
   */
  voice?: { speak?: boolean; sayVoice?: string; sttEndpoint?: string; sttModel?: string; apiKeyEnv?: string; whisperModel?: string; tts?: string; kaiProfile?: { voice: string; speed: number } };
  /** Per-harness strength overrides shown to the manager, e.g. { "opencode": "free Kimi model, good at UI" }. */
  strengths?: Partial<Record<string, string>>;
  /**
   * Start code work on a cheaper model of the same agent and move up when tests or the review fail
   * (climb.ts). Default true; false starts on the strong model.
   */
  startCheap?: boolean;
  /**
   * Usage limits. `lowPct`: a window this full counts as low (default 85). `failover`: a part whose agent
   * hits its limit continues on another agent (default true). `prefer`: order among equally full agents.
   */
  fuel?: { lowPct?: number; failover?: boolean; prefer?: string[] };
  /**
   * When a plan or run finishes, write a short Markdown handoff to .kaizen/handoffs/ (and latest.md)
   * and show the latest one to every new part. Default true.
   */
  handoff?: boolean;
  /** Connectors (MCP servers) for this project, on top of ~/.kaizen/connectors.json. Agents reach them only through the gate. */
  connectors?: Connectors;
  /** Per-repo agent profile overrides, on top of ~/.kaizen/profiles.json (see profiles.ts). */
  agentProfiles?: AgentProfiles;
  /** Local model servers beyond auto-detection, e.g. { "lab": "http://192.168.1.5:8080/v1" } (see local.ts). */
  local?: { endpoints?: Record<string, string>; /** Path to llama-server, when it is not on PATH. */ llamaServer?: string };
  /**
   * The learning router (learn.ts): reorders the router's candidates from verified results once a task
   * kind has `minRows` labelled parts (default 30). false turns it off.
   */
  learn?: LearnConfig;
}

/** Both closed agent vendors switched off: Noctis is running on open models. */
function closedOff(repo: string): boolean {
  const ex = exclusions(repo);
  return ex.has('claude') && ex.has('codex');
}

export const DEFAULT_CONFIG: KaizenConfig = { freeFirst: false, profiles: {}, worktrees: true };

export function kaizenDir(repo: string): string {
  return join(repo, '.kaizen');
}

/** Merge `patch` into .kaizen/config.json, keeping everything else the person set. */
export async function updateConfig(repo: string, patch: (raw: Record<string, any>) => void): Promise<void> {
  const file = join(kaizenDir(repo), 'config.json');
  const raw = existsSync(file) ? (JSON.parse(await readFile(file, 'utf8')) as Record<string, any>) : {};
  patch(raw);
  await mkdir(kaizenDir(repo), { recursive: true });
  await writeFile(file, JSON.stringify(raw, null, 2) + '\n');
}

export async function loadConfig(repo: string): Promise<KaizenConfig> {
  const file = join(kaizenDir(repo), 'config.json');
  if (!existsSync(file)) return { ...DEFAULT_CONFIG, verify: await detectVerify(repo), preferOpen: closedOff(repo) };
  const raw = JSON.parse(await readFile(file, 'utf8')) as Partial<KaizenConfig>;
  const merged = { ...DEFAULT_CONFIG, ...raw, profiles: { ...raw.profiles } };
  merged.verify ??= await detectVerify(repo);
  merged.preferOpen ??= closedOff(repo);
  return merged;
}

type Scripts = Record<string, string>;

/**
 * Guess the repo's one-command verify. Prefers an explicit "verify" script,
 * then chains whichever of typecheck / lint / test exist.
 */
export async function detectVerify(repo: string): Promise<string | undefined> {
  const pkgFile = join(repo, 'package.json');
  if (existsSync(pkgFile)) {
    const pkg = JSON.parse(await readFile(pkgFile, 'utf8')) as { scripts?: Scripts };
    const pm = detectPackageManager(repo);
    return verifyFromScripts(pkg.scripts ?? {}, pm);
  }
  if (existsSync(join(repo, 'Makefile'))) {
    const mk = await readFile(join(repo, 'Makefile'), 'utf8');
    if (/^verify:/m.test(mk)) return 'make verify';
    if (/^test:/m.test(mk)) return 'make test';
  }
  if (existsSync(join(repo, 'Cargo.toml'))) return 'cargo fmt --check && cargo clippy -- -D warnings && cargo test';
  if (existsSync(join(repo, 'go.mod'))) return 'go vet ./... && go test ./...';
  if (existsSync(join(repo, 'pyproject.toml'))) return 'python -m pytest -q';
  return undefined;
}

export function verifyFromScripts(scripts: Scripts, pm: string): string | undefined {
  const run = (s: string) => (pm === 'npm' ? `npm run ${s}` : `${pm} ${s}`);
  if (scripts.verify) return run('verify');
  const parts = ['typecheck', 'lint', 'test'].filter((s) => scripts[s]).map(run);
  return parts.length ? parts.join(' && ') : undefined;
}

export function detectPackageManager(repo: string): string {
  if (existsSync(join(repo, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(repo, 'bun.lock')) || existsSync(join(repo, 'bun.lockb'))) return 'bun';
  if (existsSync(join(repo, 'yarn.lock'))) return 'yarn';
  return 'npm';
}
