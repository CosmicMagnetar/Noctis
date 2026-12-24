import { capture } from './exec.js';

/** What Claude Code bills instead of the person's plan when it finds them in the environment. */
const KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] as const;
const probes = new Map<string, { at: number; plan: Promise<boolean | undefined> }>();

/**
 * Environment changes for starting Claude Code: a key left in the shell for another program must not
 * replace the plan the person signed in with. The key stays when there is no plan login, when it belongs
 * to another server (ANTHROPIC_BASE_URL), or when they choose it with ELLERY_CLAUDE_KEY=1.
 * `undefined` as a value removes that variable from the child process. `onUnsure` hears when Claude Code
 * would not say how it is signed in, so the key stays and may be billed.
 */
export async function planEnv(bin: string, env: NodeJS.ProcessEnv = process.env, onUnsure?: (text: string) => void): Promise<NodeJS.ProcessEnv> {
  if (!KEYS.some((k) => env[k]) || otherServer(env.ANTHROPIC_BASE_URL) || env.ELLERY_CLAUDE_KEY === '1') return {};
  const without = Object.fromEntries(KEYS.map((k) => [k, undefined]));
  let hit = probes.get(bin);
  if (!hit || Date.now() - hit.at > 120_000) {
    // Asked without the key, so the answer is about the plan and not about the key.
    const ask = () => capture(bin, ['auth', 'status', '--json'], { timeoutMs: 8000, env: { ...env, ...without } }).then((r) => onPlan(r.stdout));
    probes.set(bin, (hit = { at: Date.now(), plan: ask().then((answer) => answer ?? ask()) }));
  }
  const plan = await hit.plan;
  if (plan === undefined) {
    // No answer is not "no plan": ask again next time instead of remembering it.
    if (probes.get(bin) === hit) probes.delete(bin);
    onUnsure?.('Claude Code did not say how it is signed in, so the API key in your environment is used and may be billed.');
  }
  return plan ? without : {};
}

/**
 * Flags that leave the person's own Claude Code setup out (hooks, CLAUDE.md, plugins, MCP servers), on while
 * a benchmark runs: a memory hook there gave each run the answers of the runs before it. Not --safe-mode,
 * which also drops the MCP servers Noctis passes itself.
 */
export function cleanArgs(flags: Set<string>, env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.KAIZEN_BENCH_CLEAN !== '1') return [];
  if (!flags.has('--setting-sources') || !flags.has('--strict-mcp-config')) throw new Error('This Claude Code cannot leave your own setup out of a benchmark. Update it: claude update');
  return ['--setting-sources', 'project,local', '--strict-mcp-config'];
}

/** Claude Code sets ANTHROPIC_BASE_URL to Anthropic's own address for programs it starts; that is no other server. */
function otherServer(url: string | undefined): boolean {
  return Boolean(url) && !/^https:\/\/api\.anthropic\.com(\/|$)/.test(url!);
}

/** Does `claude auth status --json` describe a plan login: claude.ai, or a long-lived token from `claude setup-token`? Undefined when it gives no answer. */
export function onPlan(status: string): boolean | undefined {
  try {
    const j = JSON.parse(status) as { loggedIn?: boolean; authMethod?: string; apiProvider?: string };
    if (typeof j?.loggedIn !== 'boolean') return undefined;
    return j.loggedIn && ['claude.ai', 'oauth_token'].includes(j.authMethod ?? '') && (j.apiProvider ?? 'firstParty') === 'firstParty';
  } catch {
    return undefined;
  }
}
