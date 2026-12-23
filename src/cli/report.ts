import type { Check, DoctorReport, ToolInfo } from '../core/doctor.js';
import { KAI_COLORS } from './kai.js';

/** Plain-text (ANSI) rendering of a doctor report, for `noctis doctor` and non-TTY output. */

const useColor = () => !process.env.NO_COLOR && (process.stdout.isTTY === true || Boolean(process.env.FORCE_COLOR));
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(';');
export const paint = (hex: string, s: string) => (useColor() ? `\x1b[38;2;${rgb(hex)}m${s}\x1b[0m` : s);
export const bold = (s: string) => (useColor() ? `\x1b[1m${s}\x1b[0m` : s);
export const dim = (s: string) => (useColor() ? `\x1b[2m${s}\x1b[0m` : s);

/** Width as the terminal shows it: color codes take no space. */
export const visibleWidth = (s: string) => [...s.replace(/\x1b\[[0-9;]*m/g, '')].length;

export const TONE = { good: '#5fd4ff', warn: KAI_COLORS.amber, off: '#8a94b8', info: KAI_COLORS.light, bad: '#ff6b7a' } as const;
export const MARK: Record<Check['status'], string> = { good: '✓', warn: '!', off: '○', info: '·' };

export function authText(t: ToolInfo): { text: string; tone: keyof typeof TONE } {
  if (!t.auth || t.auth.state === 'unknown') return { text: 'sign-in unknown', tone: 'off' };
  if (t.auth.state === 'signed-out') return { text: t.auth.problem ? 'not working' : 'not signed in', tone: 'warn' };
  return { text: t.auth.method ?? 'signed in', tone: 'good' };
}

export function formatReport(r: DoctorReport): string {
  const out: string[] = [];
  const pad = (s: string, n: number) => s + ' '.repeat(Math.max(1, n - visibleWidth(s)));
  out.push(`${bold(paint(KAI_COLORS.hair, 'Noctis'))} ${r.kaizen.version}  ${dim(`node ${r.kaizen.node} · git ${r.kaizen.git ?? '?'} · ${r.kaizen.os}`)}`);
  if (r.repo) out.push(dim(r.repo.root));

  out.push('', bold('Coding agents'));
  const found = r.clis.filter((c) => c.installed);
  for (const c of found) {
    const a = authText(c);
    const role = c.drivable ? paint(TONE.good, 'drives') : dim('detected');
    out.push(`  ${paint(TONE[a.tone], '●')} ${pad(c.name, 22)}${pad(c.version ?? '?', 14)}${pad(paint(TONE[a.tone], a.text), 34)}${role}`);
    if (c.auth?.problem) out.push(dim(`      ${c.auth.method ? `${c.auth.method}, but ` : ''}${c.auth.problem}`));
  }
  const missing = r.clis.filter((c) => !c.installed).map((c) => c.name);
  if (!found.length) out.push(`  ${paint(TONE.warn, 'None found.')} Install Claude Code, Codex or OpenCode.`);
  if (r.configs?.length) out.push(dim(`  also set up (no command on PATH): ${r.configs.join(', ')}`));
  if (missing.length) out.push(dim(`  not found: ${missing.join(', ')}`));

  const apps = r.apps.filter((a) => a.installed);
  if (apps.length) {
    out.push('', bold('Apps'));
    out.push('  ' + apps.map((a) => `${a.name} ${dim(a.version ?? '')}`).join('   '));
  }

  out.push('', bold('Setup and token saving'));
  for (const c of r.tokens) {
    out.push(`  ${paint(TONE[c.status], MARK[c.status])} ${pad(c.label, 28)}${c.detail}`);
    if (c.fix) out.push(dim(`    fix: ${c.fix}`));
  }
  const issues = r.tokens.filter((c) => c.status === 'warn' || c.status === 'off').length;
  out.push('', issues ? paint(TONE.warn, `${issues} thing${issues === 1 ? '' : 's'} to improve.`) : paint(TONE.good, 'Lean setup. Nothing to fix.'));
  return out.join('\n');
}
