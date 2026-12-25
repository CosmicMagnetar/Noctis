/**
 * Is there a newer Noctis? Asks GitHub for the latest published release and compares version numbers.
 * Nothing is downloaded or installed, and nothing about the person or the project is sent.
 */
export const DOWNLOADS_URL = 'https://noctis-launch.vercel.app/install.html#downloads';
const LATEST_URL = 'https://api.github.com/repos/CosmicMagnetar/Noctis/releases/latest';
const DAY_MS = 24 * 60 * 60_000;

/** What the desktop app remembers between starts. */
export interface UpdateMemory {
  /** `false` switches the daily check off. */
  auto?: boolean;
  checkedAt?: number;
  /** The version the person was already told about. */
  told?: string;
}

const parts = (version: string): number[] | undefined => {
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(version.trim());
  return m ? m.slice(1).map(Number) : undefined;
};

/** Is `candidate` a finished version newer than `current`? Anything that is not x.y.z never is. */
export function isNewer(candidate: string, current: string): boolean {
  const a = parts(candidate);
  const b = parts(current);
  if (!a || !b) return false;
  const i = a.findIndex((n, at) => n !== b[at]);
  return i >= 0 && a[i]! > b[i]!;
}

/** The latest published version, such as `0.4.0`. GitHub leaves drafts and previews out of this address. */
export async function latestVersion(ask: typeof fetch = fetch, url = LATEST_URL): Promise<string> {
  const res = await ask(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'noctis-app' }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
  const release = (await res.json()) as { tag_name?: unknown; draft?: unknown; prerelease?: unknown };
  const tag = typeof release.tag_name === 'string' ? release.tag_name : '';
  if (!parts(tag) || release.draft || release.prerelease) throw new Error('GitHub did not name a finished version.');
  return tag.trim().replace(/^v/, '');
}

/** Is it time for the daily check? A clock that was set back does not stop it. */
export function updateCheckDue(memory: UpdateMemory, now = Date.now()): boolean {
  if (memory.auto === false) return false;
  const since = now - (memory.checkedAt ?? 0);
  return since >= DAY_MS || since < 0;
}

/** Should the app mention this version by itself? Once per version, and only when it is newer. */
export function shouldTell(latest: string, current: string, memory: UpdateMemory): boolean {
  return memory.auto !== false && memory.told !== latest && isNewer(latest, current);
}
