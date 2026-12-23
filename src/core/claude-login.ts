import { capture } from './exec.js';

/** What Claude Code bills instead of the person's plan when it finds them in the environment. */
const KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] as const;
const probes = new Map<string, { at: number; plan: Promise<boolean> }>();

/**
 * Environment changes for starting Claude Code: a key left in the shell for another program must not
 * replace the plan the person signed in with. The key stays when there is no plan login, when it belongs
 * to another server (ANTHROPIC_BASE_URL), or when they choose it with ELLERY_CLAUDE_KEY=1.
 * `undefined` as a value removes that variable from the child process.
 */
export async function planEnv(bin: string, env: NodeJS.ProcessEnv = process.env): Promise<NodeJS.ProcessEnv> {
  if (!KEYS.some((k) => env[k]) || otherServer(env.ANTHROPIC_BASE_URL) || env.ELLERY_CLAUDE_KEY === '1') return {};
  const without = Object.fromEntries(KEYS.map((k) => [k, undefined]));
  let hit = probes.get(bin);
  if (!hit || Date.now() - hit.at > 120_000) {
    // Asked without the key, so the answer is about the plan and not about the key.
    const plan = capture(bin, ['auth', 'status', '--json'], { timeoutMs: 8000, env: { ...env, ...without } }).then((r) => onPlan(r.stdout));
    probes.set(bin, (hit = { at: Date.now(), plan }));
  }
  return (await hit.plan) ? without : {};
}

/** Claude Code sets ANTHROPIC_BASE_URL to Anthropic's own address for programs it starts; that is no other server. */
function otherServer(url: string | undefined): boolean {
  return Boolean(url) && !/^https:\/\/api\.anthropic\.com(\/|$)/.test(url!);
}

/** Does `claude auth status --json` describe a claude.ai plan login? */
export function onPlan(status: string): boolean {
  try {
    const j = JSON.parse(status) as { loggedIn?: boolean; authMethod?: string; apiProvider?: string };
    return j.loggedIn === true && j.authMethod === 'claude.ai' && (j.apiProvider ?? 'firstParty') === 'firstParty';
  } catch {
    return false;
  }
}
