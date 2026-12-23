import { adapterFor, availableHarnesses } from '../adapters/index.js';
import { loadConfig } from './config.js';
import { loadProfiles, shellOf } from './profiles.js';
import { assertTrusted } from './trust.js';
import type { Effort, HarnessId } from './types.js';

export async function openDirectSession(repo: string, harness: HarnessId, options: { model?: string; effort?: Effort; resume?: string } = {}) {
  await assertTrusted(repo);
  const available = await availableHarnesses(repo);
  if (!available.has(harness)) throw new Error(`${harness} is unavailable. Run noctis setup to check your agents.`);
  const adapter = adapterFor(harness);
  if (!adapter.open) throw new Error(`${adapter.name} supports one task at a time. Use noctis run --harness ${harness}.`);
  const profile = (await loadProfiles(await loadConfig(repo)))[harness];
  return adapter.open({
    cwd: repo,
    profile: { harness, model: options.model ?? profile?.model?.default, effort: options.effort },
    shell: { policy: shellOf(profile), network: profile?.network === true, allow: profile?.allow ?? [], domains: profile?.domains },
    ...(options.resume ? { resume: { id: options.resume } } : {}),
  });
}
