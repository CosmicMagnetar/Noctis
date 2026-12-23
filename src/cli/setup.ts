import { availableHarnesses } from '../adapters/index.js';
import { codexModelProblem } from '../adapters/codex.js';
import { pickBackends } from '../core/chat.js';
import { loadConfig } from '../core/config.js';
import { signInStates } from '../core/doctor.js';
import { managerBrain } from '../core/manager.js';

/** How to sign in to an agent, in words a person can act on. */
export const signInHelp = (id: string) => id === 'claude' ? 'Open Claude Code and run /login.'
  : id === 'codex' ? 'Run codex login.'
  : id === 'opencode' ? 'Run opencode auth login.'
  : `Sign in to ${id}, then rerun noctis setup.`;

export async function setup(repo?: string) {
  const [installed, config, backends] = await Promise.all([
    availableHarnesses(repo),
    repo ? loadConfig(repo) : undefined,
    pickBackends(),
  ]);
  const auth = await signInStates([...installed]);
  const agents = [...installed].map((id) => ({ id, state: auth.get(id)?.state ?? 'unknown' }));
  const preferred = await managerBrain(backends, config);
  const manager = [preferred, backends.top, backends.strong, backends.other, backends.fast]
    .find((backend) => backend && auth.get(backend.id.split(':')[0]!)?.state !== 'signed-out');
  const worker = agents.some(({ state }) => state !== 'signed-out');
  const needsSignIn = agents.filter(({ state }) => state === 'signed-out');
  const signIn = needsSignIn.map(({ id }) => signInHelp(id));
  const codexModel = agents.some(({ id, state }) => id === 'codex' && state === 'signed-in') ? await codexModelProblem() : undefined;
  const next = !manager || !worker ? [
    ...signIn,
    ...(agents.length ? [] : ['Install Claude Code, Codex, or another compatible agent. Run noctis agents to see available agents.']),
    ...(!manager ? ['Connect a model for planning with Claude Code or Codex, or configure a provider with ELLERY_BRAIN.'] : []),
  ] : !repo ? ['Open a Git project and run noctis.']
    : ['Run noctis to start, or try noctis ask "Explain how to run this project’s tests".'];
  return { repo: repo ?? null, manager: manager?.label ?? null, agents, ready: Boolean(repo && manager && worker), next: codexModel ? [codexModel, ...next] : next };
}
