import { DEFAULTS } from './defaults.js';
const envName = (k) => 'APP_' + k.replace(/[A-Z]/g, (c) => '_' + c).toUpperCase();
function convert(name, raw, def) {
  if (typeof def === 'number') {
    const n = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(n)) throw new Error(`${name} must be a number, got "${raw}"`);
    return n;
  }
  if (typeof def === 'boolean') {
    const v = raw.toLowerCase();
    if (v === 'true' || v === '1') return true;
    if (v === 'false' || v === '0') return false;
    throw new Error(`${name} must be true or false, got "${raw}"`);
  }
  return raw;
}
export function loadConfig(env = process.env) {
  const out = { ...DEFAULTS };
  for (const [k, def] of Object.entries(DEFAULTS)) {
    const name = envName(k);
    if (env[name] !== undefined) out[k] = convert(name, env[name], def);
  }
  return out;
}
