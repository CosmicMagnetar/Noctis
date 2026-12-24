import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { compile, defaultHomes, HARNESSES, type ModHarness } from '../mods/compile.js';
import { CLAUDE_MANIFEST } from '../mods/claude-plugin.js';
import { loadMod, modRuns } from '../mods/format.js';
import { installStatusline, planStatusline, removeStatusline } from '../mods/statusline.js';
import { addMod, installMod, isGitUrl, listMods, modsRoot, removeMod, storedMod } from '../mods/store.js';

export interface ModsFlags {
  to?: string;
  yes?: boolean;
  force?: boolean;
  json?: boolean;
  off?: boolean;
}

/** noctis mods add|list|install|remove|build|statusline */
export async function modsCommand(args: string[], flags: ModsFlags): Promise<number> {
  const [sub = 'list', target] = args;
  switch (sub) {
    case 'list': {
      const list = await listMods();
      if (flags.json) return void console.log(JSON.stringify(list, null, 2)), 0;
      if (!list.length) return void console.log('No mods yet. Add one: noctis mods add <dir|git url>'), 0;
      for (const m of list) {
        console.log(`${m.name.padEnd(20)} ${m.version.padEnd(8)} ${m.changed ? 'CHANGED since added  ' : ''}${m.installed.length ? `in ${m.installed.join(', ')}` : 'not installed'}`);
        console.log(`  ${m.description}`);
        for (const r of m.runs) console.log(`  runs: ${r}`);
      }
      return 0;
    }
    case 'add': {
      if (!target) throw new Error('Usage: noctis mods add <dir|git url> [--force]');
      const bundled = ['chrome-workspace', 'chrome-profile'].includes(target)
        ? join(import.meta.dirname, '../../../mods', target)
        : undefined;
      const src = isGitUrl(target) ? target : bundled && !existsSync(target) ? bundled : resolve(target);
      const mod = await addMod(src, { force: flags.force });
      console.log(`Added ${mod.manifest.name} ${mod.manifest.version}, pinned by hash.`);
      const runs = modRuns(mod.manifest);
      if (runs.length) console.log(`It runs code once installed (you will be asked):\n  ${runs.join('\n  ')}`);
      console.log(`Install it: noctis mods install ${mod.manifest.name} [--to ${HARNESSES.join(',')}]`);
      return 0;
    }
    case 'install': {
      if (!target) throw new Error('Usage: noctis mods install <name> [--to claude,codex,opencode] [--yes]');
      const to = parseTo(flags.to);
      const results = await installMod(target, { to, approve: (runs) => ask(`"${target}" will run these on your machine:\n  ${runs.join('\n  ')}\nInstall it? [y/N] `, flags.yes) });
      for (const r of results) {
        console.log(`${r.harness}: ${r.placement.paths.join(', ')}`);
        for (const g of r.compiled.gaps) console.log(`  not supported: ${g}`);
        for (const n of r.placement.next) console.log(`  next: ${n}`);
      }
      return 0;
    }
    case 'remove': {
      if (!target) throw new Error('Usage: noctis mods remove <name> [--to <harnesses>]');
      const removed = await removeMod(target, { from: flags.to ? parseTo(flags.to) : undefined });
      console.log(removed.length ? `Removed:\n  ${removed.join('\n  ')}` : 'Nothing was installed.');
      if (!flags.to) console.log(`Deleted ${target} from the store.`);
      return 0;
    }
    case 'build': {
      // Compile without installing: a folder per harness to read, or to pass to claude --plugin-dir.
      if (!target) throw new Error('Usage: noctis mods build <dir|name> [--to …]');
      const mod = existsSync(join(target, 'kaizen-mod.json')) || existsSync(join(target, CLAUDE_MANIFEST)) ? await loadMod(resolve(target)) : (await storedMod(target)).mod;
      for (const h of parseTo(flags.to)) {
        const out = resolve('dist-mods', mod.manifest.name, h);
        const r = await compile(mod, out, h);
        console.log(`${h}: ${out}`);
        for (const g of r.gaps) console.log(`  not supported: ${g}`);
      }
      return 0;
    }
    case 'statusline': {
      const claudeHome = defaultHomes().claude;
      if (flags.off) {
        const prev = await removeStatusline(claudeHome);
        console.log(prev ? 'Restored your previous status line.' : 'Removed Noctis\'s status line.');
        return 0;
      }
      const script = join(modsRoot(), 'kaizen', 'bin', 'statusline.mjs');
      if (!existsSync(script)) throw new Error('Add the kaizen mod first: noctis mods add <path to kaizen>/mods/kaizen');
      await storedMod('kaizen'); // refuses a changed copy
      const plan = await planStatusline(claudeHome, script);
      console.log(`This changes ${plan.settings}:`);
      console.log(`  statusLine now: ${plan.current ? JSON.stringify(plan.current) : '(none)'}`);
      console.log(`  statusLine new: ${JSON.stringify(plan.next)}`);
      console.log(`Your current status line keeps showing: Noctis's runs it after saving Claude's rate limits to ~/.kaizen/claude-statusline.json.`);
      console.log(`Backup: ${plan.backup}. Undo: noctis mods statusline --off`);
      if (!(await ask('Change it? [y/N] ', flags.yes))) return void console.log('Not changed.'), 1;
      await installStatusline(plan);
      console.log('Done. Claude Code picks it up on its next status line refresh.');
      return 0;
    }
    default:
      throw new Error(`Unknown: noctis mods ${sub}`);
  }
}

function parseTo(to?: string): ModHarness[] {
  if (!to) return HARNESSES;
  const list = to.split(',').map((s) => s.trim()).filter(Boolean);
  for (const h of list) if (!(HARNESSES as string[]).includes(h)) throw new Error(`--to takes ${HARNESSES.join(', ')}; got "${h}"`);
  return list as ModHarness[];
}

async function ask(question: string, yes?: boolean): Promise<boolean> {
  if (yes) {
    process.stdout.write(question.replace(/\[y\/N\] $/, '') + '(--yes)\n');
    return true;
  }
  if (!process.stdin.isTTY) throw new Error('This needs your answer. Read the above, then re-run with --yes.');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(question)).trim().toLowerCase();
  rl.close();
  return a === 'y' || a === 'yes';
}
