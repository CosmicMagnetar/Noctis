/**
 * API keys for the built-in agent. A key lives in this process's environment only; the desktop app adds
 * a saver that keeps it in the system keychain (Electron safeStorage). Never in a repo, a log or a page.
 */
let saver: ((name: string, value: string) => Promise<void> | void) | undefined;
let version = 0;
const held = new Set(['OPENROUTER_API_KEY']);

/** Remember a variable that holds one of Ellery's own keys. */
export const holdKey = (name: string): void => void held.add(name);

/** The environment for code an agent may have written (a test run): everything but Ellery's own keys. */
export const withoutKeys = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([k]) => !held.has(k)));

export const KEY_NAME = /^[A-Z][A-Z0-9_]{2,60}_(API_)?KEY$/;

export function onSaveKey(fn: typeof saver): void {
  saver = fn;
}

export async function setKey(name: string, value: string): Promise<{ kept: 'keychain' | 'session' }> {
  if (!KEY_NAME.test(name)) throw new Error('A key name looks like OPENROUTER_API_KEY.');
  if (value && !/^[\x21-\x7e]{8,400}$/.test(value)) throw new Error('That does not look like an API key.');
  // Save first: a key the app failed to keep should not look saved.
  await saver?.(name, value);
  if (value) process.env[name] = value;
  else delete process.env[name];
  version++;
  return { kept: saver ? 'keychain' : 'session' };
}

/** Goes up whenever a key changes, so cached model choices can be made again. */
export const keysVersion = (): number => version;
