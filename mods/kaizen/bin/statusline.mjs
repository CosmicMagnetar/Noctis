#!/usr/bin/env node
// Noctis's Claude Code status line. Claude Code pipes a JSON payload on stdin; its rate_limits
// (five_hour, seven_day: used_percentage, resets_at) is the only place Claude's plan limits show.
// Save it for Noctis's fuel ledger, then print the person's previous status line, or a short one.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const home = process.env.KAIZEN_HOME || join(homedir(), '.kaizen');
let input = '';
try { input = readFileSync(0, 'utf8'); } catch {}
let payload = {};
try { payload = JSON.parse(input); } catch {}

if (payload.rate_limits) {
  try {
    mkdirSync(home, { recursive: true });
    const tmp = join(home, `claude-statusline.json.${process.pid}`);
    writeFileSync(tmp, JSON.stringify({ t: Date.now(), rate_limits: payload.rate_limits }) + '\n');
    renameSync(tmp, join(home, 'claude-statusline.json'));
  } catch {}
}

let prev;
try { prev = JSON.parse(readFileSync(join(home, 'claude-statusline-prev.json'), 'utf8')).statusLine; } catch {}
if (prev && prev.type === 'command' && prev.command) {
  const r = spawnSync(prev.command, { shell: true, input, encoding: 'utf8', timeout: 5000 });
  process.stdout.write(r.stdout ?? '');
} else {
  const rl = payload.rate_limits ?? {};
  const pct = (w) => (typeof w?.used_percentage === 'number' ? `${Math.round(w.used_percentage)}%` : '–');
  const model = payload.model?.display_name ? `${payload.model.display_name} · ` : '';
  process.stdout.write(`${model}5h ${pct(rl.five_hour)} · week ${pct(rl.seven_day)}`);
}
