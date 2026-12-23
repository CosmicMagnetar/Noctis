import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
  discoverMcp, discoverSkills, fillArguments, foundSkillsText, inlineSkill, loadsNatively, matchSkillCommand, parseToml,
  secretInArgs, sharedSetupLine, shareableMcp, skillHarness, skillPrompt, skillsForPart,
} from '../src/skills/discover.js';

/**
 * test/fixtures/discover holds a home folder with every source Claude Code and Codex read
 * (skills, commands, subagents, plugins, ~/.claude.json, config.toml, prompts) and a repo with
 * project-level ones. Copied to a temp folder because installed_plugins.json needs absolute paths.
 */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'ellery-discover-'));
  cpSync(resolve(process.cwd(), 'test', 'fixtures', 'discover'), root, { recursive: true });
  const home = join(root, 'home');
  const repo = join(root, 'repo');
  for (const f of [join(home, '.claude', 'plugins', 'installed_plugins.json'), join(home, '.claude.json')]) {
    writeFileSync(f, readFileSync(f, 'utf8').replaceAll('PLUGIN_ROOT', join(home, '.claude', 'plugins', 'cache')).replaceAll('REPO_ROOT', repo));
  }
  return { home, repo };
}

test('discover: Claude Code skills, commands, subagents and enabled plugins, with their source', async () => {
  const { home, repo } = setup();
  const found = await discoverSkills({ home, repo });
  const by = (n: string) => found.find((s) => s.name === n);
  assert.equal(by('tdd')?.description, 'Project version of tdd wins.', 'the project skill beats the personal one');
  assert.equal(by('tdd')?.source, 'Claude Code, this project');
  assert.equal(by('ship')?.kind, 'command');
  assert.equal(by('ship')?.hint, '<message>');
  assert.equal(by('frontend:component')?.kind, 'command', 'a nested command is /dir:name');
  assert.equal(by('frontend:component')?.description, 'Create a React component named $1.');
  assert.equal(by('deploy')?.source, 'Claude command, this project');
  assert.equal(by('scout')?.kind, 'agent');
  assert.equal(by('caveman:caveman-commit')?.description, 'Terse commit messages.');
  assert.equal(by('caveman:caveman-commit')?.source, 'Claude plugin caveman');
  assert.equal(by('caveman:compress')?.kind, 'command');
  assert.equal(by('caveman:cavecrew-builder')?.kind, 'agent');
  assert.equal(by('hidden'), undefined, 'a switched-off plugin is skipped');
  assert.equal(by('caveman:hidden'), undefined);
  assert.ok(!found.some((s) => s.name.endsWith('elsewhere')), 'a plugin installed for another project is skipped');
});

test('discover: Codex skills, prompts, plugins and the shared .agents/skills folders', async () => {
  const { home, repo } = setup();
  const found = await discoverSkills({ home, repo });
  const by = (n: string) => found.find((s) => s.name === n);
  assert.equal(by('find-skills')?.origin, 'shared');
  assert.equal(by('repo-skill')?.source, '.agents/skills, this project');
  assert.equal(by('lint-fix')?.origin, 'codex', 'skills one folder down (grouped) are found');
  assert.equal(by('skill-creator'), undefined, 'dot folders (.system) are not listed');
  assert.equal(by('prompts:review')?.kind, 'prompt');
  assert.equal(by('prompts:review')?.hint, 'FILE=<path>');
  assert.equal(by('pdf:pdf')?.source, 'Codex plugin pdf');
  assert.equal(by('pdf:old'), undefined, 'only the newest installed version of a plugin');
  assert.equal(by('sheets:sheets'), undefined, 'a disabled Codex plugin is skipped');
});

test('discover: the exclude list drops a whole agent\'s setup', async () => {
  const { home, repo } = setup();
  const noClaude = await discoverSkills({ home, repo, exclude: new Set(['claude', 'anthropic']) });
  assert.ok(!noClaude.some((s) => s.origin === 'claude'));
  assert.ok(noClaude.some((s) => s.name === 'lint-fix'));
  const noCodex = await discoverSkills({ home, repo, exclude: new Set(['codex']) });
  assert.ok(!noCodex.some((s) => s.origin === 'codex'));
  assert.ok(noCodex.some((s) => s.name === 'find-skills'), 'shared skills stay');
  const mcp = await discoverMcp({ home, repo, exclude: new Set(['codex', 'github']) });
  assert.ok(!mcp.some((s) => s.origin === 'codex'));
  assert.ok(!mcp.some((s) => s.name === 'github'), 'a server can be switched off by name');
});

test('discover: MCP servers from every scope, by reference, never their secrets', async () => {
  const { home, repo } = setup();
  const mcp = await discoverMcp({ home, repo });
  const by = (n: string) => mcp.find((s) => s.name === n);
  assert.deepEqual(by('github')?.envNames, ['GITHUB_PERSONAL_ACCESS_TOKEN']);
  assert.equal(by('local-db')?.source, 'Claude Code, this project (local)');
  assert.equal(by('project-mcp')?.source, '.mcp.json');
  assert.equal(by('cave-mcp')?.args?.[0], join(home, '.claude', 'plugins', 'cache', 'caveman', 'server.js'), '${CLAUDE_PLUGIN_ROOT} is filled in');
  assert.equal(by('cave-inline')?.source, 'Claude plugin caveman');
  assert.match(by('leaky')?.unsafe ?? '', /key/);
  assert.deepEqual(by('leaky')?.args, [], 'arguments that look like keys are not kept');
  assert.deepEqual(by('remote')?.envNames, ['REMOTE_TOKEN']);
  assert.equal(by('remote')?.unsafe, undefined);
  assert.match(by('pasted')?.unsafe ?? '', /Authorization/);
  assert.deepEqual(by('docs')?.envNames, ['DOCS_API_KEY']);
  assert.deepEqual(by('withenv')?.envNames, ['SERVICE_TOKEN']);
  assert.deepEqual(by('figma')?.envNames, ['FIGMA_TOKEN']);
  assert.equal(by('off'), undefined, 'enabled = false is skipped');
  assert.equal(by('repo-codex')?.source, 'Codex, this project');
  const all = JSON.stringify(mcp);
  for (const secret of ['FAKE-VALUE-THAT-MUST', 'sk-fakefake', 'this-is-secret', 'also-secret', 'abcdefabcdef']) assert.ok(!all.includes(secret), `${secret} never leaves the config`);
});

test('discover: MCP servers are passed to other agents only with values from Noctis\'s environment', async () => {
  const { home, repo } = setup();
  const mcp = await discoverMcp({ home, repo });
  const env = { GITHUB_PERSONAL_ACCESS_TOKEN: 'from-env' };
  const forCodex = shareableMcp(mcp, 'codex', env);
  const names = forCodex.map((s) => s.name);
  assert.ok(names.includes('github'));
  assert.deepEqual(forCodex.find((s) => s.name === 'github')?.env, { GITHUB_PERSONAL_ACCESS_TOKEN: 'from-env' });
  assert.ok(!names.includes('leaky') && !names.includes('remote'), 'unsafe and HTTP servers are not passed');
  assert.ok(!names.includes('docs'), 'Codex already has its own servers');
  assert.ok(!shareableMcp(mcp, 'opencode', {}).some((s) => s.name === 'github'), 'missing variable: left out');
  assert.ok(shareableMcp(mcp, 'opencode', {}).some((s) => s.name === 'project-mcp'));
  assert.ok(!shareableMcp(mcp, 'claude', {}).some((s) => s.name === 'project-mcp' || s.name === 'local-db'), 'Claude already has its own');
  assert.ok(shareableMcp(mcp, 'claude', {}).some((s) => s.name === 'repo-codex'));
});

test('skills: "/name args" runs natively on its own agent and inlined on the others', async () => {
  const { home, repo } = setup();
  const found = await discoverSkills({ home, repo });
  const hit = matchSkillCommand('/caveman:compress notes.md', found)!;
  assert.equal(hit.skill.name, 'caveman:compress');
  assert.equal(hit.args, 'notes.md');
  assert.equal(matchSkillCommand('/scout find x', found), undefined, 'subagents are not slash commands');
  assert.equal(matchSkillCommand('/nope', found), undefined);
  assert.equal(skillHarness(hit.skill, ['codex', 'claude']), 'claude');
  assert.equal(skillHarness(hit.skill, ['opencode']), 'opencode');
  assert.equal(await skillPrompt(hit.skill, 'notes.md', 'claude'), '/caveman:compress notes.md');
  const lint = found.find((s) => s.name === 'lint-fix')!;
  assert.equal(await skillPrompt(lint, '', 'codex'), 'Use the $lint-fix skill.');
  const inl = await skillPrompt(hit.skill, 'notes.md', 'opencode');
  assert.match(inl, /<skill name="caveman:compress"/);
  assert.match(inl, /Compress notes\.md\./, '$ARGUMENTS is filled in');
  assert.doesNotMatch(inl, /^---/m, 'frontmatter is dropped');
  assert.match(inl, /Task: notes\.md$/);
  const review = found.find((s) => s.name === 'prompts:review')!;
  assert.equal(loadsNatively('codex', review), false, 'codex exec does not expand prompts');
  assert.match(await skillPrompt(review, 'a.ts', 'codex'), /Review a\.ts for bugs\./);
});

test('skills: a part\'s skills stay names for agents that load them, and are inlined for the rest', async () => {
  const { home, repo } = setup();
  const found = await discoverSkills({ home, repo });
  const oc = await skillsForPart('Fix it.', 'opencode', ['tdd', 'own-hermes-skill'], found);
  assert.deepEqual(oc.skills, ['own-hermes-skill']);
  assert.match(oc.prompt, /<skill name="tdd"[\s\S]*Project rules\.[\s\S]*<\/skill>\n\nFix it\.$/);
  const cl = await skillsForPart('Fix it.', 'claude', ['tdd'], found);
  assert.deepEqual(cl, { prompt: 'Fix it.', skills: ['tdd'] });
  const cx = await skillsForPart('Fix it.', 'codex', ['tdd'], found);
  assert.deepEqual(cx, { prompt: 'Fix it.', skills: ['tdd'] }, 'Codex has a skills folder: a missing skill is installed there, not inlined');
  const long = { ...found[0]!, file: join(home, 'long.md') };
  writeFileSync(long.file, `---\nname: x\n---\n${'word '.repeat(3000)}`);
  assert.match(await inlineSkill(long), /Trimmed\. The full file is/);
});

test('discover: helpers', () => {
  assert.equal(fillArguments('Do $1 then $2 ($ARGUMENTS)', 'a b'), 'Do a then b (a b)');
  assert.equal(fillArguments('No placeholders', 'x'), 'No placeholders');
  assert.equal(secretInArgs(['-y', '@modelcontextprotocol/server-github']), undefined);
  assert.equal(secretInArgs(['--token', '${GH_TOKEN}']), undefined);
  assert.ok(secretInArgs(['--token=abc123']));
  assert.ok(secretInArgs(['x'.repeat(40)]));
  const t = parseToml('[mcp_servers.a]\ncommand = "x" # note\nargs = ["1", \'2\']\n[plugins."p@m"]\nenabled = true\n');
  assert.deepEqual(t.get('mcp_servers.a'), { command: 'x', args: ['1', '2'] });
  assert.deepEqual(t.get('plugins.p@m'), { enabled: true });
  assert.match(foundSkillsText([], []), /No Claude Code or Codex/);
});

test('discover: /skills text lists each with its source', async () => {
  const { home, repo } = setup();
  const text = foundSkillsText(await discoverSkills({ home, repo }), await discoverMcp({ home, repo }));
  assert.match(text, /\/caveman:caveman-commit\s+skill\s+Claude plugin caveman/);
  assert.match(text, /\/lint-fix\s+skill\s+Codex/);
  assert.match(text, /leaky\s+mcp.*not shared/);
});

test('/skills: lists the shared store and the Claude Code and Codex skills with their source', async () => {
  const { skillsText } = await import('../src/cli/commands.js');
  const { home, repo } = setup();
  const text = await skillsText(repo, [], home);
  assert.match(text, /\.agents\/skills/);
  assert.match(text, /From Claude Code and Codex/);
  assert.match(text, /\/ship\s+command\s+Claude command/);
  assert.match(text, /\/pdf:pdf\s+skill\s+Codex plugin pdf/);
  assert.match(text, /\/prompts:review\s+prompt\s+Codex prompt/);
  const found = await skillsText(repo, ['found'], home);
  assert.doesNotMatch(found, /No skills in/);
  assert.match(found, /github\s+mcp\s+Claude Code/);
});

test('app: GET /api/skills/found lists names, sources and kinds, never file paths or secret values', async () => {
  const { createServer } = await import('node:http');
  const { createApp } = await import('../src/daemon/app.js');
  const { createHandler } = await import('../src/daemon/server.js');
  const { execFileSync } = await import('node:child_process');
  const { home, repo } = setup();
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const old = { HOME: process.env.HOME, KH: process.env.KAIZEN_HOME };
  process.env.HOME = home;
  process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-apphome-'));
  const handler = createApp(repo, 'tok', (r) => createHandler(r, 'tok'));
  const server = createServer((q, s) => void handler(q, s));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    assert.equal((await fetch(`${base}/api/skills/found`)).status, 401);
    const r = await fetch(`${base}/api/skills/found`, { headers: { authorization: 'Bearer tok' } });
    const raw = await r.text();
    const body = JSON.parse(raw) as { skills: Array<{ name: string; source: string; kind: string }>; mcp: Array<{ name: string; envNames: string[] }> };
    assert.ok(body.skills.some((s) => s.name === 'caveman:caveman-commit' && s.source === 'Claude plugin caveman'));
    assert.ok(body.skills.some((s) => s.name === 'prompts:review' && s.kind === 'prompt'));
    assert.deepEqual(body.mcp.find((m) => m.name === 'github')?.envNames, ['GITHUB_PERSONAL_ACCESS_TOKEN']);
    assert.ok(!raw.includes('SKILL.md') && !raw.includes(home), 'no file paths');
    for (const secret of ['FAKE-VALUE-THAT-MUST', 'sk-fakefake', 'this-is-secret']) assert.ok(!raw.includes(secret));
  } finally {
    server.close();
    process.env.HOME = old.HOME;
    if (old.KH === undefined) delete process.env.KAIZEN_HOME;
    else process.env.KAIZEN_HOME = old.KH;
  }
});

test('planning lists each skill once, leaves out manual-only skills, and stays short', () => {
  const skill = (name: string, manualOnly?: boolean) => ({ name, kind: 'skill' as const, origin: 'claude' as const, file: 'SKILL.md', source: 'Claude Code', description: '', ...(manualOnly ? { manualOnly } : {}) });
  const few = sharedSetupLine([skill('review'), skill('review'), skill('ship', true)], []);
  assert.equal(few.match(/review/g)?.length, 1);
  assert.doesNotMatch(few, /ship/);
  assert.match(sharedSetupLine(Array.from({ length: 52 }, (_, i) => skill(`skill-${i}`)), []), /\(\+12\)/);
});

test('disable-model-invocation marks a skill and a command as manual-only', async () => {
  const home = mkdtempSync(join(tmpdir(), 'manual-'));
  mkdirSync(join(home, '.claude', 'skills', 'ship'), { recursive: true });
  mkdirSync(join(home, '.claude', 'commands'), { recursive: true });
  writeFileSync(join(home, '.claude', 'skills', 'ship', 'SKILL.md'), '---\nname: ship\ndescription: x\ndisable-model-invocation: true\n---\nbody');
  writeFileSync(join(home, '.claude', 'commands', 'deploy.md'), '---\ndescription: x\ndisable-model-invocation: true\n---\nbody');
  const found = await discoverSkills({ repo: home, home });
  for (const name of ['ship', 'deploy']) assert.equal(found.find((s) => s.name === name)?.manualOnly, true, name);
});
