import { spawn, type SpawnOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access, constants, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';

// ---------- Windows ----------
// npm installs CLIs on Windows as .cmd shims, which Node will only start through cmd.exe. Arguments
// then pass through cmd's parser, so they are escaped the way cross-spawn does it: a prompt with
// quotes, & or | stays one argument and can never become a second command.
const META = /([()\][%!^"`<>&|;, *?])/g;

export function escapeCmdArg(arg: string, doubleEscape = false): string {
  let a = String(arg);
  a = a.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"'); // backslashes before a quote double, then escape the quote
  a = a.replace(/(?=(\\+?)?)\1$/, '$1$1'); // trailing backslashes double (they precede the closing quote)
  a = `"${a}"`;
  a = a.replace(META, '^$1');
  return doubleEscape ? a.replace(META, '^$1') : a;
}

export function escapeCmdCommand(cmd: string): string {
  return cmd.replace(META, '^$1');
}

/** On Windows, find the real file for a bare command name, trying each PATHEXT extension. */
export function winResolve(cmd: string, env = process.env): string | undefined {
  const exts = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const dirs = isAbsolute(cmd) || /[\\/]/.test(cmd) ? [''] : (env.PATH ?? env.Path ?? '').split(';').filter(Boolean);
  for (const d of dirs) {
    const base = d ? join(d, cmd) : cmd;
    if (/\.[a-z0-9]+$/i.test(cmd) && existsSync(base)) return base;
    for (const e of exts) if (existsSync(base + e.toLowerCase()) || existsSync(base + e)) return existsSync(base + e.toLowerCase()) ? base + e.toLowerCase() : base + e;
  }
  return undefined;
}

/** How to spawn `cmd args` on this platform: unchanged elsewhere; through cmd.exe, safely escaped, for Windows shims. */
export function spawnSpec(cmd: string, args: string[], platform = process.platform, resolve = winResolve): { file: string; args: string[]; options: SpawnOptions } {
  if (platform !== 'win32') return { file: cmd, args, options: {} };
  const file = resolve(cmd) ?? cmd;
  if (!/\.(cmd|bat)$/i.test(file)) return { file, args, options: {} };
  const shim = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(file);
  const line = [escapeCmdCommand(file), ...args.map((a) => escapeCmdArg(a, shim))].join(' ');
  return { file: process.env.comspec ?? 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], options: { windowsVerbatimArguments: true } };
}

export interface CaptureResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Run a command to completion and capture its output. Never throws on non-zero exit. */
export function capture(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; shell?: boolean; env?: NodeJS.ProcessEnv } = {},
): Promise<CaptureResult> {
  return new Promise((resolve) => {
    const s = opts.shell ? { file: cmd, args, options: { shell: true } } : spawnSpec(cmd, args);
    const child = spawn(s.file, s.args, { ...s.options, cwd: opts.cwd, env: opts.env ?? process.env });
    let stdout = '';
    let stderr = '';
    const timer = opts.timeoutMs ? setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs) : undefined;
    child.stdout!.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr!.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      resolve({ code: null, stdout, stderr: stderr + String(err) });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/**
 * Spawn a long-running command and hand every stdout line to onLine as it arrives.
 * stderr lines go to onStderr. Resolves with the exit code.
 */
export function streamLines(
  cmd: string,
  args: string[],
  opts: { cwd: string; onLine: (line: string) => void; onStderr?: (line: string) => void; signal?: AbortSignal; env?: NodeJS.ProcessEnv },
): Promise<number | null> {
  return new Promise((resolve) => {
    const s = spawnSpec(cmd, args);
    const child = spawn(s.file, s.args, { ...s.options, cwd: opts.cwd, env: opts.env ? { ...process.env, ...opts.env } : process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    // A stop can arrive while the agent is still being set up: an aborted signal never fires again.
    if (opts.signal?.aborted) child.kill('SIGTERM');
    opts.signal?.addEventListener('abort', () => child.kill('SIGTERM'), { once: true });
    const split = (handler: (l: string) => void) => {
      let buf = '';
      return (d: Buffer) => {
        buf += d.toString();
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).replace(/\r$/, '');
          buf = buf.slice(i + 1);
          if (line.length) handler(line);
        }
      };
    };
    child.stdout.on('data', split(opts.onLine));
    child.stderr.on('data', split(opts.onStderr ?? (() => {})));
    child.on('error', (err) => {
      opts.onStderr?.(String(err));
      resolve(null);
    });
    child.on('close', (code) => resolve(code));
  });
}

/**
 * The last few stderr lines of an agent process, without terminal colours. An agent that exits
 * non-zero with no output usually says why only there ("Database is not empty…"), and the manager
 * needs that to choose between a better prompt and another agent.
 */
export function stderrTail(keep = 6): { push: (line: string) => void; text: () => string } {
  const lines: string[] = [];
  return {
    push: (line) => {
      const clean = line.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').trim();
      if (!clean) return;
      lines.push(clean.slice(0, 300));
      if (lines.length > keep) lines.shift();
    },
    text: () => lines.join(' | '),
  };
}

/**
 * Claude Code or Codex inside its Mac desktop app, for people who never installed the command:
 * Claude keeps `claude-code/<version>/[<build>/]claude.app`, newest version first; ChatGPT ships `codex-cli`.
 */
export async function inDesktopApp(bin: string, home = homedir(), apps = ['/Applications', join(home, 'Applications')]): Promise<string | undefined> {
  const found: string[] = [];
  if (bin === 'codex') found.push(...apps.map((d) => join(d, 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli', 'bin', 'codex')));
  if (bin === 'claude') {
    const root = join(home, 'Library', 'Application Support', 'Claude', 'claude-code');
    const list = (d: string) => readdir(d).catch(() => [] as string[]);
    for (const v of (await list(root)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))) {
      for (const d of [join(root, v), ...(await list(join(root, v))).map((b) => join(root, v, b))]) found.push(join(d, 'claude.app', 'Contents', 'MacOS', 'claude'));
    }
  }
  for (const f of found) if (await access(f, constants.X_OK).then(() => true, () => false)) return f;
  return undefined;
}

/** Find an executable on PATH without spawning a shell (PATHEXT-aware on Windows). */
export async function which(bin: string): Promise<string | undefined> {
  if (process.platform === 'win32') return winResolve(bin);
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const full = join(dir, bin);
    try {
      await access(full, constants.X_OK);
      return full;
    } catch {
      // keep looking
    }
  }
  // Tests and dry runs choose their agents through PATH and must never reach the real ones.
  if (process.platform !== 'darwin' || process.env.NODE_TEST_CONTEXT || process.env.KAIZEN_DESKTOP_AGENTS === 'off') return undefined;
  const app = await inDesktopApp(bin);
  // Adapters start agents by name, so the folder joins the end of PATH.
  if (app) process.env.PATH = [process.env.PATH, dirname(app)].filter(Boolean).join(delimiter);
  return app;
}

/** Every executable with this name on PATH, in the order the shell would try them. */
export async function whichAll(bin: string): Promise<string[]> {
  const out: string[] = [];
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const full = join(dir, bin);
    try {
      await access(full, constants.X_OK);
      if (!out.includes(full)) out.push(full);
    } catch {
      // not here
    }
  }
  return out;
}

const versions = new Map<string, { stamp: string; text: Promise<string> }>();

/** A binary's first version line, asked once and kept until the file itself changes. Starting a CLI only to learn its version took most of every chat turn's setup. */
export async function versionOf(path: string, args: string[] = ['--version']): Promise<string> {
  let stamp = '';
  try {
    const real = await realpath(path);
    const s = await stat(real);
    stamp = `${real}:${s.mtimeMs}:${s.size}`;
  } catch {
    // unreadable: ask every time
  }
  const key = `${path} ${args.join(' ')}`;
  const hit = versions.get(key);
  if (hit && stamp && hit.stamp === stamp) return hit.text;
  const text = capture(path, args, { timeoutMs: 8_000 }).then((v) => (v.stdout || v.stderr).trim().split('\n')[0]?.slice(0, 60) ?? '');
  versions.set(key, { stamp, text });
  // A failed probe (nothing printed) is asked again next time.
  void text.then((t) => { if (!t) versions.delete(key); });
  return text;
}

/** Keep the last n lines of a long output, for logs and reports. */
export function tail(text: string, n = 40): string {
  const lines = text.trimEnd().split('\n');
  return lines.slice(-n).join('\n');
}
