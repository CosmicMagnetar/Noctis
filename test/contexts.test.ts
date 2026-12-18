import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { repoContext } from '../src/core/repo-context.js';

/** The contexts in .agents/skills: every case runs against the real code, and nothing a guide names may be gone. */
const ROOT = process.cwd();
const GUIDES = join(ROOT, '.agents', 'skills');
const agentsMd = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8');

interface Case { name: string; module: string; fn: string; args: unknown[]; expected: unknown; why: string }

function matches(got: unknown, want: unknown): boolean {
  if (want === null) return got === undefined || got === null;
  if (typeof want !== 'object') return got === want;
  if (typeof got === 'string') return got.includes((want as { includes: string }).includes);
  return Object.entries(want as object).every(([k, v]) => matches((got as Record<string, unknown> | undefined)?.[k], v));
}

for (const guide of readdirSync(GUIDES)) {
  const text = readFileSync(join(GUIDES, guide, 'SKILL.md'), 'utf8');

  test(`context ${guide}: the guide is listed in AGENTS.md and names only files that exist`, () => {
    assert.ok(agentsMd.includes(`\`${guide}\``), 'AGENTS.md lists it');
    const paths = text.match(/^paths: (.+)$/m)?.[1]?.split(', ') ?? [];
    assert.ok(paths.length, 'it says which files it covers');
    const named = [...text.matchAll(/`((?:src|ui|test|docs|scripts|bench|app)\/[\w./-]+|[A-Z]+\.md)`/g)].map((m) => m[1]!);
    for (const p of [...paths.map((x) => x.replace(/\/\*\*$/, '')), ...named]) assert.ok(existsSync(join(ROOT, p)), `${p} exists`);
  });

  const file = join(GUIDES, guide, 'evals', 'evals.json');
  if (!existsSync(file)) continue;
  for (const c of (JSON.parse(readFileSync(file, 'utf8')) as { evals: Case[] }).evals) {
    test(`context ${guide}: ${c.name}`, async () => {
      const mod = await import(pathToFileURL(resolve(ROOT, 'dist', c.module.replace(/\.ts$/, '.js'))).href) as Record<string, (...a: unknown[]) => unknown>;
      const got = await mod[c.fn]!(...c.args);
      assert.ok(matches(got, c.expected), `${c.why}\n  expected ${JSON.stringify(c.expected)}\n  got      ${JSON.stringify(got)}`);
    });
  }
}

test('the map in AGENTS.md lists every folder, and only folders that exist', () => {
  const map = agentsMd.slice(agentsMd.indexOf('## Map of the repository'), agentsMd.indexOf('## Contexts'));
  const listed = new Set(map.split('\n').filter((l) => l.startsWith('| `')).flatMap((l) => [...l.split('|')[1]!.matchAll(/`([^`]+)\/`/g)].map((m) => m[1]!)));
  for (const d of listed) assert.ok(existsSync(join(ROOT, d)), `${d}/ is in the map but does not exist`);
  let files: string[];
  try {
    files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n');
  } catch {
    return; // a copy without git, such as a downloaded archive
  }
  const real = new Set(files.filter((f) => f.includes('/')).map((f) => f.split('/')).map((p) => (p[0] === 'src' ? p.slice(0, 2).join('/') : p[0]!)));
  for (const d of real) assert.ok(listed.has(d), `${d}/ is missing from the map in AGENTS.md`);
});

test('worker context selects tracked, scoped guides without adding their contents to the prompt', async (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'ellery-context-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  for (const dir of ['src/app', 'src/api', '.agents/skills/app', '.agents/skills/api']) {
    mkdirSync(join(repo, dir), { recursive: true });
  }
  writeFileSync(join(repo, 'AGENTS.md'), 'Root instructions');
  writeFileSync(join(repo, 'src/app/AGENTS.md'), 'Local instructions');
  writeFileSync(join(repo, 'src/api/AGENTS.md'), 'Untracked instructions');
  writeFileSync(join(repo, '.agents/skills/app/SKILL.md'), '---\npaths: src/app/**\n---\nDetailed instructions');
  writeFileSync(join(repo, '.agents/skills/api/SKILL.md'), '---\npaths: src/api/**\n---\nOther instructions');
  execFileSync('git', ['add', '--', 'AGENTS.md', 'src/app/AGENTS.md', '.agents'], { cwd: repo });

  const app = await repoContext(repo, ['src/app/index.ts']);
  assert.match(app, /Read AGENTS\.md/);
  assert.match(app, /Read src\/app\/AGENTS\.md/);
  assert.match(app, /Read \.agents\/skills\/app\/SKILL\.md/);
  assert.doesNotMatch(app, /skills\/api|Detailed instructions/);
  const api = await repoContext(repo, ['src/api/index.ts']);
  assert.match(api, /skills\/api/);
  assert.doesNotMatch(api, /src\/api\/AGENTS\.md/);
});
