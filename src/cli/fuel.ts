import { when, type Gauge } from '../core/ledger.js';

/** "codex      ███████░░░  71%  low     71% of 5h, resets 2:20 PM  ·  5h: $0.42 · 120k tok". The bar is how much is used. */
export function fuelRow(g: Gauge, color = false): string {
  const pct = g.usedPct ?? (g.state === 'out' ? 100 : undefined);
  const filled = pct === undefined ? 0 : Math.round(Math.min(100, pct) / 10);
  const bar = pct === undefined ? '··········' : '█'.repeat(filled) + '░'.repeat(10 - filled);
  const tint = { ok: '32', low: '33', out: '31', unknown: '90' }[g.state];
  const paint = (s: string) => (color ? `\x1b[${tint}m${s}\x1b[0m` : s);
  const spend = g.spent5h.runs ? `5h: ${g.spent5h.costUsd ? `$${g.spent5h.costUsd.toFixed(2)} · ` : ''}${Math.round(g.spent5h.tokens / 1000)}k tok` : '';
  const why = [g.reason, g.resetsAt ? `resets ${when(g.resetsAt)}` : ''].filter(Boolean).join(', ');
  return `${g.harness.padEnd(10)} ${paint(bar)} ${(pct === undefined ? '  ?' : `${Math.round(pct)}%`).padStart(4)}  ${paint(g.state.padEnd(7))} ${[why, spend].filter(Boolean).join('  ·  ')}`.trimEnd();
}
