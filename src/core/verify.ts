import { delimiter, dirname } from 'node:path';
import { capture, tail } from './exec.js';
import { withoutKeys } from './keys.js';
import type { VerifyResult } from './types.js';

/**
 * Ellery runs the repo's verify command itself, in the run's own checkout.
 * An agent's "tests pass" is a claim; this is the check.
 */
export async function runVerify(command: string, cwd: string, timeoutMs = 15 * 60_000): Promise<VerifyResult> {
  const started = Date.now();
  const res = await capture(command, [], { cwd, shell: true, timeoutMs, env: verifyEnv(withoutKeys()) });
  return {
    command,
    passed: res.code === 0,
    exitCode: res.code,
    durationMs: Date.now() - started,
    tail: tail(`${res.stdout}\n${res.stderr}`, 40),
  };
}

/**
 * Verify runs with the Node that runs Ellery first on PATH. A shell where an old Node (nvm, Volta)
 * comes first otherwise crashes every check before a single test runs, and that looks like broken code.
 */
export function verifyEnv(env: NodeJS.ProcessEnv = process.env, node = process.execPath): NodeJS.ProcessEnv {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...env, [key]: [dirname(node), env[key]].filter(Boolean).join(delimiter) };
}
