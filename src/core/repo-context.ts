import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { capture } from './exec.js';

const GUIDE = /^\.agents\/skills\/[\w.-]+\/SKILL\.md$/;
const ROOT_GUIDES = ['AGENTS.md', 'CLAUDE.md', '.github/copilot-instructions.md', 'CONTRIBUTING.md', 'ARCHITECTURE.md', 'docs/ARCHITECTURE.md'];

function covers(scope: string, file: string): boolean {
  const path = file.replace(/^\.\//, '').replace(/\/$/, '');
  const prefix = scope.replace(/^\.\//, '').replace(/\/$/, '').replace(/\/\*\*$/, '');
  return Boolean(prefix) && (path === prefix || path.startsWith(prefix + '/') || prefix.startsWith(path + '/'));
}

async function guideScopes(repo: string, guide: string): Promise<string[]> {
  const path = join(repo, guide);
  try {
    if (!(await lstat(path)).isFile()) return [];
    const handle = await open(path, 'r');
    try {
      const header = Buffer.alloc(2048);
      const { bytesRead } = await handle.read(header);
      const frontmatter = header.toString('utf8', 0, bytesRead).match(/^---\r?\n([\s\S]*?)\r?\n---/);
      return (frontmatter?.[1]?.match(/^paths:[ \t]*(.+)$/m)?.[1] ?? '')
        .split(',').map((scope) => scope.trim());
    } finally {
      await handle.close();
    }
  } catch {
    return [];
  }
}

/** Point every harness at the checkout's own guidance, using paths relative to its worktree. */
export async function repoContext(repo: string, files: string[] = []): Promise<string> {
  const tracked = await capture('git', ['ls-files', '-z', '--', ...ROOT_GUIDES, ':(glob)**/AGENTS.md', ':(glob).agents/skills/*/SKILL.md'], { cwd: repo, timeoutMs: 2000 });
  if (tracked.code !== 0) return '';
  const paths = [...new Set(tracked.stdout.split('\0'))];
  const root = ROOT_GUIDES.filter((path) => paths.includes(path));
  // Claude's root instructions commonly import AGENTS.md. Show the canonical entry point first.
  const overview = root.includes('AGENTS.md') ? ['AGENTS.md', ...root.filter((path) => path !== 'CLAUDE.md' && path !== 'AGENTS.md')] : root;
  const nested = paths.filter((path) => /^[\w./-]+\/AGENTS\.md$/.test(path) && files.some((file) => covers(path.slice(0, -10), file)))
    .sort((a, b) => a.split('/').length - b.split('/').length);
  const guides = paths.filter((path) => GUIDE.test(path)).slice(0, 64);
  const scoped = files.length ? (await Promise.all(guides.map(async (path) => ({
    path, scopes: await guideScopes(repo, path),
  })))).filter(({ scopes }) => scopes.some((scope) => files.some((file) => covers(scope, file)))).map(({ path }) => path) : [];
  const selected = [...overview, ...nested.slice(0, 8), ...scoped.slice(0, 8)];
  if (!selected.length && !guides.length) return '';
  return [
    'Repository context',
    ...selected.map((path) => `- Read ${path} for guidance relevant to this task.`),
    ...(!scoped.length && guides.length ? ['- Check the guides under .agents/skills/ for the area you change. Read the relevant guide and its eval cases.'] : []),
    ...(scoped.length ? ['- Check the selected guides for related eval cases and use them to verify your work.'] : []),
  ].join('\n');
}
