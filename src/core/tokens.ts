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

export function countBrain(u: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } | undefined, chars?: { in: number; out: number }): void {
  tally.calls++;
  // Providers that report no usage: estimate at four characters a token.
  tally.input += u?.prompt_tokens ?? Math.round((chars?.in ?? 0) / 4);
  tally.output += u?.completion_tokens ?? Math.round((chars?.out ?? 0) / 4);
  tally.cached += u?.prompt_tokens_details?.cached_tokens ?? 0;
}

export function brainTokens(): BrainTokens {
  return { ...tally };
}

export function resetBrainTokens(): void {
  Object.assign(tally, { calls: 0, input: 0, output: 0, cached: 0 });
}
