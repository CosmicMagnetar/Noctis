/**
 * Parts that are not ready for everyone. Off unless named: NOCTIS_EXPERIMENTAL=office,voice,phone (or "all").
 * Hiding is about not promising what is unproven; it is not a security boundary.
 */
export const FEATURES = ['office', 'voice', 'phone'] as const;
export type Feature = (typeof FEATURES)[number];

export function enabled(feature: Feature, env: NodeJS.ProcessEnv = process.env): boolean {
  const on = (env.NOCTIS_EXPERIMENTAL ?? '').toLowerCase().split(/[\s,]+/);
  return on.includes(feature) || on.includes('all') || (feature === 'voice' && env.NOCTIS_EXPERIMENTAL_CALLS === '1');
}

export const needsFlag = (feature: Feature, what: string) => `${what} is not ready yet, so it is off. To try it anyway: NOCTIS_EXPERIMENTAL=${feature} noctis …`;
