import { DEFAULTS } from './defaults.js';
export function loadConfig(env = process.env) {
  return { ...DEFAULTS };
}
