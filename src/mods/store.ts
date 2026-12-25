import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { kaizenHome } from '../core/ledger.js';
import { hashDir, scanSkill } from '../skills/store.js';
import { pluginFolder } from './claude-plugin.js';
import { loadMod, modRuns, type Mod } from './format.js';
import { compile, defaultHomes, HARNESSES, place, unplace, type CompileResult, type HarnessHomes, type ModHarness, type Placement } from './compile.js';

/**
 * The mod store, with the same rules as skills: a mod is scanned before it is kept, its bytes are
 * pinned by hash, and a mod that changed after it was pinned is refused until it is added again.
 *   ~/.kaizen/mods/<name>/          the source, as added
 *   ~/.kaizen/mods-build/<name>/<h> compiled for harness h (what per-run mods load)
 *   ~/.kaizen/mods-lock.json        hash, source, what was approved and where it is installed
 */
export const modsRoot = () => join(kaizenHome(), 'mods');
export const buildRoot = () => join(kaizenHome(), 'mods-build');
const lockFile = () => join(kaizenHome(), 'mods-lock.json');

export interface ModLock {
  version: string;
  sha256: string;
  source: string;
  addedAt: string;
  /** Hash the person approved the hooks and MCP commands at. Absent: nothing approved yet. */
  approvedSha?: string;
  /** harness -> what was placed there */
  installed?: Partial<Record<ModHarness, Placement>>;
}

export async function readModLock(): Promise<Record<string, ModLock>> {
  try {
    return JSON.parse(await readFile(lockFile(), 'utf8')) as Record<string, ModLock>;
  } catch {
    return {};
  }
}

async function writeModLock(lock: Record<string, ModLock>): Promise<void> {
  await mkdir(kaizenHome(), { recursive: true });
  await writeFile(lockFile(), JSON.stringify(lock, null, 2) + '\n');
}

/** Add a mod from a folder or a git URL: check, scan, copy into the store and pin. */
export async function addMod(src: string, opts: { force?: boolean } = {}): Promise<Mod> {
  let dir = src;
  let cleanup: string | undefined;
  if (isGitUrl(src)) {
    cleanup = await mkdtemp(join(tmpdir(), 'kaizen-mod-'));
    dir = join(cleanup, 'src');
    // No hooks or submodules run during the clone; the mod is only read until the person approves it.
    await promisify(execFile)('git', ['-c', 'core.hooksPath=/dev/null', 'clone', '--depth', '1', '--no-recurse-submodules', '--', src, dir], { timeout: 120_000 });
    await rm(join(dir, '.git'), { recursive: true, force: true });
  }
  try {
    dir = await pluginFolder(dir);
    const mod = await loadMod(dir);
    // The pin covers files, not what a link points at.
    for (const f of await readdir(dir, { recursive: true })) {
      if (!f.split(/[\\/]/).includes('.git') && (await lstat(join(dir, f))).isSymbolicLink()) throw new Error(`Not added: ${f} is a link. Noctis pins a mod's files, and a link can point at something else later.`);
    }
    const findings = await scanSkill(dir);
    if (findings.length && !opts.force) throw new Error(`Not added: the scan found risky content. Read it, then re-run with --force if you trust it.\n- ${findings.join('\n- ')}`);
    const dest = join(modsRoot(), mod.manifest.name);
    await rm(dest, { recursive: true, force: true });
    await mkdir(modsRoot(), { recursive: true });
    await cp(dir, dest, { recursive: true, filter: (p) => !p.split(/[\\/]/).includes('.git') });
    const lock = await readModLock();
    const prev = lock[mod.manifest.name];
    lock[mod.manifest.name] = { version: mod.manifest.version, sha256: await hashDir(dest), source: src, addedAt: new Date().toISOString(), installed: prev?.installed };
    await writeModLock(lock);
    return { ...mod, dir: dest };
  } finally {
    if (cleanup) await rm(cleanup, { recursive: true, force: true });
  }
}

export function isGitUrl(s: string): boolean {
  return /^(https:\/\/|git@|ssh:\/\/|git:\/\/)/.test(s) || /\.git$/.test(s);
}

const PLUGIN_COMPONENTS = ['skills', 'commands', 'hooks', 'mcp', 'panel'] as const;

export interface ModInfo {
  name: string;
  version: string;
  description: string;
  changed: boolean;
  runs: string[];
  installed: ModHarness[];
  components: (typeof PLUGIN_COMPONENTS)[number][];
}

export async function listMods(): Promise<ModInfo[]> {
  if (!existsSync(modsRoot())) return [];
  const lock = await readModLock();
  const out: ModInfo[] = [];
  for (const name of (await readdir(modsRoot())).sort()) {
    const mod = await loadMod(join(modsRoot(), name)).catch(() => undefined);
    if (!mod) continue;
    out.push({
      name,
      version: mod.manifest.version,
      description: mod.manifest.description,
      changed: !lock[name] || lock[name]!.sha256 !== (await hashDir(mod.dir)),
      runs: modRuns(mod.manifest),
      components: PLUGIN_COMPONENTS.filter((component) => {
        switch (component) {
          case 'skills': return mod.skills.length > 0;
          case 'commands': return mod.commands.length > 0;
          case 'hooks': return Boolean(mod.manifest.hooks?.length);
          case 'mcp': return Object.keys(mod.manifest.mcp ?? {}).length > 0;
          case 'panel': return Boolean(mod.manifest.panel);
        }
      }),
      installed: Object.keys(lock[name]?.installed ?? {}) as ModHarness[],
    });
  }
  return out;
}

/** Public catalog metadata. Shell commands, environment and local paths stay in the store. */
export async function pluginCatalog() {
  const plugins = (await listMods()).map(({ runs, ...info }) => ({
    ...info,
    requiresApproval: runs.length > 0,
  }));
  return { components: PLUGIN_COMPONENTS, nativeTargets: HARNESSES, plugins };
}

/** A stored mod, refused if its bytes changed since it was pinned. */
export async function storedMod(name: string): Promise<{ mod: Mod; lock: ModLock }> {
  const dir = join(modsRoot(), name);
  if (!existsSync(dir)) throw new Error(`No mod "${name}". Add it first: noctis mods add <dir|git url>`);
  const lock = (await readModLock())[name];
  if (!lock || lock.sha256 !== (await hashDir(dir))) throw new Error(`Mod "${name}" changed since it was added. Read it, then add it again.`);
  return { mod: await loadMod(dir), lock };
}

export interface InstallResult {
  harness: ModHarness;
  placement: Placement;
  compiled: CompileResult;
}

/**
 * Compile a stored mod and place it in each harness's folders. A mod with hooks or MCP servers runs
 * code, so `approve` is asked with exactly what it would run; it is asked again whenever the mod changes.
 */
export async function installMod(
  name: string,
  opts: { to?: ModHarness[]; homes?: Partial<HarnessHomes>; approve: (runs: string[]) => Promise<boolean> },
): Promise<InstallResult[]> {
  const { mod, lock } = await storedMod(name);
  await approveMod(name, mod, lock, opts.approve);
  const homes = { ...defaultHomes(), ...opts.homes };
  const results: InstallResult[] = [];
  const entry: ModLock = { ...lock, approvedSha: lock.sha256, installed: { ...lock.installed } };
  for (const h of opts.to ?? HARNESSES) {
    // Compile where it will run, so absolute paths in hooks and MCP commands are right.
    const target = installRoot(h, name, homes);
    const staging = join(buildRoot(), name, `${h}-install`);
    await rm(staging, { recursive: true, force: true });
    const compiled = await compile(mod, staging, h, { root: target });
    const placement = await place(h, staging, name, homes, lock.installed?.[h]);
    await rm(staging, { recursive: true, force: true });
    entry.installed![h] = placement;
    results.push({ harness: h, placement, compiled });
  }
  const all = await readModLock();
  all[name] = entry;
  await writeModLock(all);
  return results;
}

/** The folder a harness's compiled files run from once installed (what ${MOD_ROOT} means there). */
function installRoot(h: ModHarness, name: string, homes: HarnessHomes): string {
  if (h === 'claude') return join(homes.claude, 'skills', name);
  if (h === 'codex') return join(homes.agents, 'plugins', name);
  return homes.opencode;
}

async function approveMod(name: string, mod: Mod, lock: ModLock, approve: (runs: string[]) => Promise<boolean>): Promise<void> {
  const runs = modRuns(mod.manifest);
  if (!runs.length || lock.approvedSha === lock.sha256) return;
  if (!(await approve(runs))) throw new Error(`Not installed: "${name}" runs commands you did not approve.`);
}

/** Compile into ~/.kaizen/mods-build/<name>/<harness>, the folder per-run mods load. */
export async function buildFor(mod: Mod, h: ModHarness): Promise<{ dir: string; compiled: CompileResult }> {
  const dir = join(buildRoot(), mod.manifest.name, h);
  await rm(dir, { recursive: true, force: true });
  const compiled = await compile(mod, dir, h);
  return { dir, compiled };
}

/** Remove a mod from the harnesses it was installed into and, unless `from` is given, from the store. */
export async function removeMod(name: string, opts: { from?: ModHarness[]; homes?: Partial<HarnessHomes> } = {}): Promise<string[]> {
  const homes = { ...defaultHomes(), ...opts.homes };
  const lock = await readModLock();
  const entry = lock[name];
  if (!entry && !existsSync(join(modsRoot(), name))) throw new Error(`No mod "${name}".`);
  const removed: string[] = [];
  for (const [h, placement] of Object.entries(entry?.installed ?? {}) as Array<[ModHarness, Placement]>) {
    if (opts.from && !opts.from.includes(h)) continue;
    await unplace(h, name, placement, homes);
    removed.push(...placement.paths);
    delete entry!.installed![h];
  }
  if (!opts.from) {
    await rm(join(modsRoot(), name), { recursive: true, force: true });
    await rm(join(buildRoot(), name), { recursive: true, force: true });
    delete lock[name];
  }
  await writeModLock(lock);
  return removed;
}

/**
 * Per-run mods from an agent profile. An entry is a path (used as is, Claude only) or the name of a
 * stored mod, compiled for that harness. Stored mods that run code load only once approved at their
 * current hash. Returns what the adapter loads, plus why anything was left out.
 */
export async function resolveRunMods(harness: string, entries: string[] = []): Promise<{ dirs: string[]; skipped: string[] }> {
  const dirs: string[] = [];
  const skipped: string[] = [];
  for (const e of entries) {
    if (e.includes('/') || e.includes('\\') || e.endsWith('.zip')) {
      dirs.push(e);
      continue;
    }
    if (!(HARNESSES as string[]).includes(harness)) {
      skipped.push(`${e}: ${harness} has no per-run mods`);
      continue;
    }
    try {
      const { mod, lock } = await storedMod(e);
      if (modRuns(mod.manifest).length && lock.approvedSha !== lock.sha256) {
        skipped.push(`${e}: runs commands not yet approved (noctis mods install ${e})`);
        continue;
      }
      dirs.push((await buildFor(mod, harness as ModHarness)).dir);
    } catch (err) {
      skipped.push(`${e}: ${(err as Error).message}`);
    }
  }
  // OpenCode takes one extra config folder per run, so several mods are merged into one.
  if (harness === 'opencode' && dirs.length > 1) return { dirs: [await mergeOpenCode(dirs)], skipped };
  return { dirs, skipped };
}

async function mergeOpenCode(dirs: string[]): Promise<string> {
  const out = join(buildRoot(), '_run', createHash('sha256').update(dirs.join('\0')).digest('hex').slice(0, 12));
  await rm(out, { recursive: true, force: true });
  const mcp: Record<string, unknown> = {};
  for (const d of dirs) {
    await cp(d, out, { recursive: true, filter: (p) => !p.endsWith('opencode.json') });
    const frag = existsSync(join(d, 'opencode.json')) ? JSON.parse(await readFile(join(d, 'opencode.json'), 'utf8')) : undefined;
    Object.assign(mcp, frag?.mcp ?? {});
  }
  if (Object.keys(mcp).length) await writeFile(join(out, 'opencode.json'), JSON.stringify({ mcp }, null, 2));
  return out;
}
