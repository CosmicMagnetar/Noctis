import { execFile } from 'node:child_process';
import { copyFile, lstat, mkdtemp, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, parse, sep } from 'node:path';
import { gitMissing } from './git.js';

/**
 * The first save of an ordinary folder, for people who have never used Git. Agents work from the last
 * commit, so a folder needs one. `inspectFolder` only looks; `setUpFolder` writes `.gitignore` and `.git`
 * and nothing else, and puts both back when a step fails.
 */
export interface Skipped { path: string; why: 'secret' | 'large' | 'rebuildable' }
export type FolderState =
  | { state: 'ready'; root: string }
  | { state: 'setup'; root: string; files: number; skipped: Skipped[] }
  | { state: 'no-git' }
  | { state: 'refused'; reason: string };

const MAX_FILES = 20_000;
const MAX_FILE = 50 * 1024 ** 2;
const MAX_TOTAL = 2 * 1024 ** 3;
const MAX_SCAN = 2 * 1024 ** 2;

// Only folders that are never written by hand. "build", "dist" and "target" can be, so they are saved.
const REBUILDABLE = ['node_modules', '.venv', 'venv', '__pycache__', '.next', '.nuxt', '.gradle', 'Pods', 'DerivedData'];
const ALWAYS_IGNORED = [...REBUILDABLE.map((d) => `${d}/`), '.DS_Store', '.env', '.env.*', '!.env.example', '!.env.sample', '!.env.template', '.kaizen/worktrees/', '.kaizen/runs/', '.kaizen/serve-token'];
const SECRET_NAME = /^(\.env(\..+)?|.+\.(pem|p12|pfx|jks|keystore|kdbx|ovpn)|id_(rsa|dsa|ecdsa|ed25519)|\.netrc|_netrc|\.pypirc|\.git-credentials|\.htpasswd|credentials(\.json)?|secrets\.(json|ya?ml|toml)|service[-_]?account.*\.json|client_secret.*\.json)$/i;
const EXAMPLE_NAME = /^\.env\.(example|sample|template)$/i;
// Stricter than the patterns doctor.ts hides on screen: those also match words such as "task-list",
// and here a wrong match would leave an ordinary file out of the project.
const SECRET_TEXT = [
  /\bsk-(?=[\w-]*\d)[A-Za-z0-9_-]{20,}/,
  /\b[sr]k_live_[A-Za-z0-9]{16,}/,
  /\bAIza[0-9A-Za-z_-]{35}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bxox[abpr]-[A-Za-z0-9-]{20,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /_authToken\s*=\s*[^\s$]{10,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----\s+[A-Za-z0-9+/=]{16,}/,
];

interface GitResult { code: number | null; stdout: string; stderr: string; tooMuch: boolean }

function git(cwd: string, args: string[]): Promise<GitResult> {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C' };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[name];
  return new Promise((resolve) => {
    execFile('git', args, { cwd, env, maxBuffer: 32 * 1024 ** 2, timeout: 120_000 }, (err, stdout, stderr) => {
      const code = !err ? 0 : typeof err.code === 'number' ? err.code : null;
      resolve({ code, stdout, stderr: stderr || (err ? String(err) : ''), tooMuch: Boolean(err?.killed) || (err as NodeJS.ErrnoException | null)?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
    });
  });
}

async function must(cwd: string, ...args: string[]): Promise<string> {
  const res = await git(cwd, args);
  if (res.code !== 0) throw new Error(`Git could not save this folder: ${res.stderr.trim() || res.stdout.trim()}`);
  return res.stdout;
}

/** Folders that hold everything a person has, not one project. */
async function tooBroad(path: string, home: string): Promise<boolean> {
  const real = await realpath(home).catch(() => home);
  const fold = (p: string) => (process.platform === 'linux' ? p : p.toLowerCase());
  const at = fold(path);
  if (path === parse(path).root || at === fold(real) || fold(real).startsWith(at + sep)) return true;
  if (['Desktop', 'Documents', 'Downloads', 'Library', 'Pictures', 'Movies', 'Music', 'Videos', 'Applications', 'OneDrive'].some((d) => at === fold(join(real, d)))) return true;
  const system = process.platform === 'win32'
    ? [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData].filter((p): p is string => Boolean(p))
    : ['/System', '/Library', '/Applications', '/usr', '/bin', '/sbin', '/etc', '/private/etc', '/boot'];
  return [...system, join(real, 'Library')].some((p) => at === fold(p) || at.startsWith(fold(p) + sep));
}

/** The start of a file as text, or undefined when it is not text. */
async function textOf(path: string, size: number): Promise<string | undefined> {
  const file = await open(path, 'r');
  try {
    const buf = Buffer.alloc(Math.min(size, MAX_SCAN));
    const { bytesRead } = await file.read(buf, 0, buf.length, 0);
    const body = buf.subarray(0, bytesRead);
    return body.subarray(0, 8192).includes(0) ? undefined : body.toString('utf8');
  } finally {
    await file.close();
  }
}

async function whySkip(root: string, path: string): Promise<{ size: number; why?: Skipped['why'] }> {
  const full = join(root, path);
  const info = await lstat(full);
  if (!info.isFile()) return { size: 0 }; // Git stores a link as its target's name, never the content.
  const name = basename(path);
  if (SECRET_NAME.test(name) && !EXAMPLE_NAME.test(name)) return { size: 0, why: 'secret' };
  if (info.size > MAX_FILE) return { size: 0, why: 'large' };
  const text = await textOf(full, info.size);
  // ".key" is a private key when it is text and a Keynote file when it is not.
  if (text !== undefined && (/\.key$/i.test(name) || SECRET_TEXT.some((re) => re.test(text)))) return { size: 0, why: 'secret' };
  return { size: info.size };
}

export async function inspectFolder(folder: string, home = homedir()): Promise<FolderState> {
  const refused = (reason: string): FolderState => ({ state: 'refused', reason });
  let path: string;
  try {
    path = await realpath(folder);
    if (!(await stat(path)).isDirectory()) return refused('That is a file. Choose the folder it is in.');
  } catch {
    return refused('Noctis cannot open that folder. It may have been moved, or this app may not be allowed to read it.');
  }

  const top = await git(path, ['rev-parse', '--show-toplevel']);
  if (gitMissing(top)) return { state: 'no-git' };
  if (top.code === 0) {
    path = await realpath(top.stdout.trim());
    if ((await git(path, ['rev-parse', '-q', '--verify', 'HEAD'])).code === 0) return { state: 'ready', root: top.stdout.trim() };
  } else if (!/not a git repository/i.test(top.stderr)) return refused(`Git could not read this folder: ${top.stderr.trim()}`);
  else if (existsSync(join(path, '.git'))) return refused('This folder has a ".git" that Git cannot read. Noctis leaves it alone; repair it or choose another folder.');

  if (await tooBroad(path, home)) return refused('This folder holds much more than one project. Choose the folder of a single project, or make a new one.');

  // Ask Git which files it would save, with a throwaway .git outside the folder, so looking changes nothing.
  const scratch = await mkdtemp(join(tmpdir(), 'noctis-look-'));
  let list: GitResult;
  try {
    await must(scratch, 'init', '-q', '--template=', '.');
    list = await git(path, [`--git-dir=${join(scratch, '.git')}`, `--work-tree=${path}`, 'ls-files', '-o', '-z', '--exclude-standard', ...REBUILDABLE.map((d) => `--exclude=${d}/`), '--exclude=.DS_Store']);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  const tooBig = 'This folder is too big to be one project. Choose a smaller folder, such as the one with only your code or text.';
  if (list.tooMuch) return refused(tooBig);
  if (list.code !== 0) return refused(`Git could not read this folder: ${list.stderr.trim()}`);
  const paths = list.stdout.split('\0').filter(Boolean);
  const nested = paths.find((p) => p.endsWith('/'));
  if (nested) return refused(`This folder has another project inside it ("${nested.slice(0, -1)}"). Open that one, or choose a folder with a single project.`);

  const skipped: Skipped[] = REBUILDABLE.filter((d) => existsSync(join(path, d))).map((d) => ({ path: `${d}/`, why: 'rebuildable' }));
  let files = 0;
  let total = 0;
  for (const p of paths) {
    let found: Awaited<ReturnType<typeof whySkip>>;
    try {
      found = await whySkip(path, p);
    } catch {
      return refused(`Noctis cannot read "${p}", so it cannot save this folder safely.`);
    }
    if (found.why) {
      if (/[\r\n]/.test(p)) return refused('A file that should be left out has a line break in its name. Rename it and try again.');
      skipped.push({ path: p, why: found.why });
    } else {
      files++;
      total += found.size;
    }
    if (files > MAX_FILES || total > MAX_TOTAL) return refused(tooBig);
  }
  return { state: 'setup', root: path, files, skipped };
}

/** One exact path as a line in .gitignore. */
const ignoreLine = (path: string) => `/${path.replace(/[\\*?[\]]/g, '\\$&').replace(/ +$/, (s) => '\\ '.repeat(s.length))}`;

/** Save the folder's first version. Returns the project's root. */
export async function setUpFolder(folder: string, home = homedir()): Promise<string> {
  const look = await inspectFolder(folder, home); // Again: files may have changed since the person was asked.
  if (look.state === 'ready') return look.root;
  if (look.state === 'refused') throw new Error(look.reason);
  if (look.state === 'no-git') throw new Error('Git is not installed on this computer.');
  const { root, skipped } = look;

  const ignore = join(root, '.gitignore');
  const info = await lstat(ignore).catch(() => undefined);
  if (info && !info.isFile()) throw new Error('".gitignore" in this folder is not an ordinary file, so Noctis did not change it.');
  const before = info ? await readFile(ignore) : undefined;
  const hadGit = existsSync(join(root, '.git'));
  const spare = await mkdtemp(join(tmpdir(), 'noctis-save-'));
  const index = hadGit ? (await must(root, 'rev-parse', '--path-format=absolute', '--git-path', 'index')).trim() : undefined;
  const hadIndex = Boolean(index && existsSync(index));
  if (hadIndex) await copyFile(index!, join(spare, 'index'));

  try {
    const old = before?.toString('utf8') ?? '';
    const have = new Set(old.split(/\r?\n/));
    const wanted = [...ALWAYS_IGNORED, ...skipped.filter((s) => s.why !== 'rebuildable' && !/^\.env(\..+)?$/.test(basename(s.path))).map((s) => ignoreLine(s.path))].filter((l) => !have.has(l));
    if (wanted.length) await writeFile(ignore, `${old}${old && !old.endsWith('\n') ? '\n' : ''}${old ? '\n' : ''}# Left out by Noctis: private, very large or rebuilt by itself\n${wanted.join('\n')}\n`);

    if (!hadGit) {
      const named = (await git(root, ['config', 'init.defaultBranch'])).stdout.trim();
      await must(root, ...(named ? [] : ['-c', 'init.defaultBranch=main']), 'init', '-q');
    }
    await must(root, 'read-tree', '--empty'); // Something private may have been staged before.
    await must(root, 'add', '-A', '--', '.');
    // A .gitignore deeper in the folder can bring a file back. Never save it then.
    const staged = new Set((await must(root, 'ls-files', '-z')).split('\0'));
    const leaked = skipped.find((s) => staged.has(s.path));
    if (leaked) throw new Error(`"${leaked.path}" should be left out, but a .gitignore in this folder brings it back. Nothing was saved.`);

    const known = (await git(root, ['config', 'user.name'])).stdout.trim() && (await git(root, ['config', 'user.email'])).stdout.trim();
    const identity = known ? [] : ['-c', 'user.name=Noctis', '-c', 'user.email=noctis@localhost'];
    await must(root, ...identity, '-c', 'commit.gpgsign=false', '-c', `core.hooksPath=${join(spare, 'no-hooks')}`, 'commit', '-q', '--no-verify', '--allow-empty', '-m', 'First version, saved by Noctis');
    return root;
  } catch (err) {
    if (!hadGit) await rm(join(root, '.git'), { recursive: true, force: true });
    else if (hadIndex) await copyFile(join(spare, 'index'), index!);
    else if (index) await rm(index, { force: true });
    if (before) await writeFile(ignore, before);
    else await rm(ignore, { force: true });
    throw err;
  } finally {
    await rm(spare, { recursive: true, force: true });
  }
}
