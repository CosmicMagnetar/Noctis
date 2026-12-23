import type { Usage } from './types.js';

/**
 * Tokens Kai's own brain spends (planning, answering agents, reviews), counted per process. Agents
 * report their own usage through their adapters; this is the manager's share, which a harness
 * comparison has to include to be fair.
 */
export interface BrainTokens {
  calls: number;
  input: number;
  output: number;
  /** Input the provider served from its prompt cache (cheaper, faster). */
  cached: number;
}

const tally: BrainTokens = { calls: 0, input: 0, output: 0, cached: 0 };

/** Count one call, and return it as the usage a plan is charged. `cost` is OpenRouter's price for the call. */
export function countBrain(u: { prompt_tokens?: number; completion_tokens?: number; cost?: number; prompt_tokens_details?: { cached_tokens?: number } } | undefined, chars?: { in: number; out: number }): Usage {
  tally.calls++;
  // Providers that report no usage: estimate at four characters a token.
  const inputTokens = u?.prompt_tokens ?? Math.round((chars?.in ?? 0) / 4);
  const outputTokens = u?.completion_tokens ?? Math.round((chars?.out ?? 0) / 4);
  const cachedTokens = u?.prompt_tokens_details?.cached_tokens ?? 0;
  tally.input += inputTokens;
  tally.output += outputTokens;
  tally.cached += cachedTokens;
  return { inputTokens, outputTokens, cachedTokens, ...(typeof u?.cost === 'number' ? { costUsd: u.cost } : {}) };
}

export function brainTokens(): BrainTokens {
  return { ...tally };
}

export function resetBrainTokens(): void {
  Object.assign(tally, { calls: 0, input: 0, output: 0, cached: 0 });
}
