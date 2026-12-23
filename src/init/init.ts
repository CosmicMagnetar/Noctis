import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectVerify } from '../core/config.js';
import { addSkill, linkSkills, projectTargets } from '../skills/store.js';

/** Where the package's own skills/ folder lives (works from src/ via tsx and from dist/). */
export function builtinSkillsDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++) {
    if (existsSync(join(dir, 'skills', 'kaizen-plan'))) return join(dir, 'skills');
    dir = dirname(dir);
  }
  throw new Error('Noctis built-in skills not found next to the package.');
}

const AGENTS_MD = (verify: string) => `# Agent rules

Short on purpose. Every line here is loaded into every session, so each one must earn its place.

## Verify
- Done means \`${verify}\` passes. Run it before you say you are finished.
- Never weaken, skip or delete a test to make it pass. If the task cannot be done as asked, say so.

## Work
- Read a file before you edit it. Make the smallest change that solves the task.
- Do not add dependencies, rename things or refactor unless the task asks.
- Ask one question when ambiguity changes the result; otherwise state your assumption and continue.

## Hand off
- End with: what changed, what you decided, what you ran, what is left (the kaizen-handoff skill).

## Memory
- Lessons for this repo live in docs/ai/MEMORY.md. Read it when a task touches an area it mentions.
- Do not edit MEMORY.md yourself; propose lessons in your handoff.
`;

const MEMORY_MD = `# Repo memory

Itemised lessons, each with an ID so they can be updated or retired one at a time.
Noctis adds an entry only after a person approves it. Retire entries that stop being true.

<!-- Format: - [M-001] Rule. (why, added YYYY-MM-DD, source run) -->
`;

export interface InitResult {
  written: string[];
  skipped: string[];
  skills: string[];
  verify?: string;
}

/**
 * Set up a repo for every harness at once: AGENTS.md (Codex, OpenCode, Cursor, Hermes read it),
 * CLAUDE.md importing it (Claude Code), memory, config and the built-in skills.
 * Never overwrites a file that already exists.
 */
export async function initRepo(repo: string): Promise<InitResult> {
  const verify = await detectVerify(repo);
  const res: InitResult = { written: [], skipped: [], skills: [], verify };
  const put = async (rel: string, content: string) => {
    const file = join(repo, rel);
    if (existsSync(file)) return void res.skipped.push(rel);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
    res.written.push(rel);
  };

  await put('AGENTS.md', AGENTS_MD(verify ?? '<your verify command>'));
  const claudeMd = join(repo, 'CLAUDE.md');
  if (!existsSync(claudeMd)) await put('CLAUDE.md', '@AGENTS.md\n');
  else if (!(await readFile(claudeMd, 'utf8')).includes('@AGENTS.md')) {
    await appendFile(claudeMd, '\n@AGENTS.md\n');
    res.written.push('CLAUDE.md (added @AGENTS.md)');
  } else res.skipped.push('CLAUDE.md');
  await put('docs/ai/MEMORY.md', MEMORY_MD);
  await put('.kaizen/lessons/inbox.md', '# Proposed lessons\n\nKaizen collects lessons from run handoffs here. Approve one by moving it into docs/ai/MEMORY.md.\n');
  await put('.kaizen/config.json', JSON.stringify({ verify, freeFirst: false, worktrees: true, profiles: {} }, null, 2) + '\n');

  const gitignore = join(repo, '.gitignore');
  const ignoreLine = '.kaizen/worktrees/\n.kaizen/runs/\n.kaizen/serve-token\n';
  const current = existsSync(gitignore) ? await readFile(gitignore, 'utf8') : '';
  if (!current.includes('.kaizen/worktrees/')) {
    await appendFile(gitignore, (current && !current.endsWith('\n') ? '\n' : '') + ignoreLine);
    res.written.push('.gitignore (kaizen entries)');
  }

  // Project skills: canonical in .agents/skills, linked into .claude/skills for Claude Code.
  const store = join(repo, '.agents', 'skills');
  for (const name of ['kaizen-plan', 'kaizen-debug', 'kaizen-review', 'kaizen-handoff']) {
    if (existsSync(join(store, name))) continue;
    await addSkill(join(builtinSkillsDir(), name), store);
    res.skills.push(name);
  }
  await linkSkills(store, projectTargets(repo));
  return res;
}
