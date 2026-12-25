import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { forgetSignIn } from './doctor.js';
import { spawnSpec, which } from './exec.js';

/**
 * Install Claude Code or Codex, and sign in to it, for a person who does not use a terminal. Noctis runs
 * the company's own installer and the agent's own sign-in, and only after the person pressed the button.
 * It never sees or keeps the login. Both installers need no npm and no administrator, check what they
 * download, and put the program in ~/.local/bin.
 */
export type SetupAgent = 'claude' | 'codex';
export interface SetupState {
  step: 'idle' | 'installing' | 'signing-in' | 'failed' | 'done';
  error?: string;
  /** The sign-in page, for when the browser did not open by itself. */
  url?: string;
}

interface Spec { script: { unix: string; windows: string }; shell: string; signIn: string[]; hosts: RegExp }
const SPECS: Record<SetupAgent, Spec> = {
  claude: {
    script: { unix: 'https://claude.ai/install.sh', windows: 'https://claude.ai/install.ps1' },
    shell: 'bash', signIn: ['auth', 'login'], hosts: /^https:\/\/(claude\.ai|claude\.com|console\.anthropic\.com|platform\.claude\.com)\//,
  },
  codex: {
    script: { unix: 'https://chatgpt.com/codex/install.sh', windows: 'https://chatgpt.com/codex/install.ps1' },
    shell: 'sh', signIn: ['login'], hosts: /^https:\/\/auth\.openai\.com\//,
  },
};
export const isSetupAgent = (id: unknown): id is SetupAgent => id === 'claude' || id === 'codex';

const LIMIT_MS = 15 * 60_000;
const KEEP = 20_000;

/** Where both installers put the program. An app opened from the Dock, or before the install, does not look there. */
export function useLocalBin(home = homedir()): void {
  const dir = join(home, '.local', 'bin');
  const path = process.env.PATH ?? '';
  if (existsSync(dir) && !path.split(delimiter).includes(dir)) process.env.PATH = [path, dir].filter(Boolean).join(delimiter);
}

/** The sign-in page in an agent's output. Only the company's own address is ever shown as a link. */
export function signInUrl(agent: SetupAgent, output: string): string | undefined {
  return output.match(/https:\/\/[^\s"'<>\u001b]+/g)?.find((u) => SPECS[agent].hosts.test(u));
}

/** The last lines a person can use, without colours, progress bars or the home folder's name. */
function lastWords(output: string): string {
  const lines = output.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').split(/[\r\n]+/).map((l) => l.trim()).filter((l) => /[a-z]{3}/i.test(l) && !/https?:\/\//.test(l));
  return lines.slice(-2).join(' ').replaceAll(homedir(), '~').slice(0, 300);
}

export type FetchText = (url: string) => Promise<string>;
const download: FetchText = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok || !res.url.startsWith('https://')) throw new Error(`The installer could not be downloaded (${res.status}).`);
  return res.text();
};

export class AgentSetup {
  private states = new Map<SetupAgent, SetupState>();
  private running = new Map<SetupAgent, { child?: ChildProcess; stopped: boolean }>();

  constructor(private readonly fetchText: FetchText = download, private readonly home = homedir()) {}

  state(agent: SetupAgent): SetupState {
    return this.states.get(agent) ?? { step: 'idle' };
  }

  /** Begin, and return at once. `state` says how it goes. */
  start(agent: SetupAgent, action: 'install' | 'sign-in'): SetupState {
    if (this.running.has(agent)) return this.state(agent);
    const job: { child?: ChildProcess; stopped: boolean } = { stopped: false };
    this.running.set(agent, job);
    this.states.set(agent, { step: action === 'install' ? 'installing' : 'signing-in' });
    void (action === 'install' ? this.install(agent, job) : this.signIn(agent, job))
      .then(() => this.states.set(agent, { step: 'done' }))
      .catch((err: Error) => this.states.set(agent, job.stopped ? { step: 'idle' } : { step: 'failed', error: err.message }))
      .finally(() => { this.running.delete(agent); forgetSignIn(agent); });
    return this.state(agent);
  }

  stop(agent?: SetupAgent): void {
    for (const [id, job] of this.running) {
      if (agent && id !== agent) continue;
      job.stopped = true;
      kill(job.child);
    }
  }

  private async install(agent: SetupAgent, job: { child?: ChildProcess; stopped: boolean }): Promise<void> {
    const spec = SPECS[agent];
    const windows = process.platform === 'win32';
    let script: string;
    try {
      script = await this.fetchText(windows ? spec.script.windows : spec.script.unix);
    } catch (err) {
      throw new Error(`Noctis could not reach the installer. Check your internet connection and try again. ${(err as Error).message}`);
    }
    // A login page or an error page is not an installer. The whole script is here before any of it runs.
    if (!script.trim() || /^\s*</.test(script) || (!windows && !script.startsWith('#!'))) throw new Error('The installer could not be downloaded. A network sign-in page may be in the way.');
    if (job.stopped) throw new Error('Stopped.');
    const dir = await mkdtemp(join(tmpdir(), 'noctis-install-'));
    try {
      const file = join(dir, windows ? 'install.ps1' : 'install.sh');
      await writeFile(file, script, { mode: 0o600 });
      const [cmd, args] = windows ? ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file]] as const : [spec.shell, [file]] as const;
      const { code, output } = await this.run(job, cmd, [...args]);
      if (code !== 0) throw new Error(`The installer stopped before it finished. ${lastWords(output)}`.trim());
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    useLocalBin(this.home);
    if (!(await which(agent))) throw new Error('The installer finished, but Noctis cannot find the program. Quit Noctis, open it again and press Check again.');
  }

  private async signIn(agent: SetupAgent, job: { child?: ChildProcess; stopped: boolean }): Promise<void> {
    useLocalBin(this.home);
    const bin = await which(agent);
    if (!bin) throw new Error('Install it first.');
    const { code, output } = await this.run(job, bin, SPECS[agent].signIn, (sofar) => {
      const url = signInUrl(agent, sofar);
      if (url && !job.stopped) this.states.set(agent, { step: 'signing-in', url });
    });
    if (code !== 0) throw new Error(`Sign-in did not finish. ${lastWords(output)}`.trim());
  }

  private run(job: { child?: ChildProcess; stopped: boolean }, cmd: string, args: string[], onOutput?: (sofar: string) => void): Promise<{ code: number | null; output: string }> {
    return new Promise((resolve, reject) => {
      if (job.stopped) return reject(new Error('Stopped.'));
      const s = spawnSpec(cmd, args);
      // Its own process group, so that stopping also ends what the installer started. No terminal, so no questions.
      const child = spawn(s.file, s.args, { ...s.options, cwd: this.home, env: { ...process.env, CODEX_NON_INTERACTIVE: '1' }, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
      job.child = child;
      let output = '';
      const take = (d: Buffer) => { output = (output + d.toString()).slice(-KEEP); onOutput?.(output); };
      child.stdout!.on('data', take);
      child.stderr!.on('data', take);
      const timer = setTimeout(() => { output += '\nIt took too long.'; kill(child); }, LIMIT_MS);
      child.on('error', (err) => { clearTimeout(timer); reject(err); });
      child.on('close', (code) => { clearTimeout(timer); resolve({ code, output }); });
    });
  }
}

function kill(child?: ChildProcess): void {
  if (!child?.pid || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') child.kill();
    else process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill();
  }
}
