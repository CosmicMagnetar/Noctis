import { Box, render, Text, type Instance } from 'ink';
import { createElement as h, type ReactElement } from 'react';
import type { KaiState, KaizenEvent, Profile, RunRecord, Usage } from '../core/types.js';
import { KAI_COLORS, KAI_SAYS, terminalKaiCells, kaiColor } from './kai.js';

export interface ViewModel {
  task: string;
  profile: Profile;
  state: KaiState;
  lines: KaizenEvent[];
  usage?: Usage;
  startedAt: number;
  run?: RunRecord;
}

function Kai({ state }: { state: KaiState }): ReactElement {
  // Adjacent cells with the same colors share one <Text>, so a frame is a few dozen nodes.
  const lines = terminalKaiCells(state).map((cells, y) => {
    const runs: ReactElement[] = [];
    let i = 0;
    while (i < cells.length) {
      const c = cells[i]!;
      let text = c.ch as string;
      while (i + 1 < cells.length && cells[i + 1]!.fg === c.fg && cells[i + 1]!.bg === c.bg && cells[i + 1]!.ch === c.ch) text += cells[++i]!.ch;
      runs.push(h(Text, { key: i, color: c.fg, backgroundColor: c.bg }, text));
      i++;
    }
    return h(Text, { key: y }, ...runs);
  });
  return h(Box, { flexDirection: 'column', marginRight: 1 }, ...lines);
}

export function fmtUsage(u?: Usage): string {
  if (!u) return '';
  const parts: string[] = [];
  const k = (n?: number) => (n === undefined ? undefined : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  if (u.inputTokens !== undefined) parts.push(`${k(u.inputTokens)} in`);
  if (u.cachedTokens) parts.push(`${k(u.cachedTokens)} cached`);
  if (u.outputTokens !== undefined) parts.push(`${k(u.outputTokens)} out`);
  if (u.costUsd !== undefined) parts.push(`$${u.costUsd.toFixed(3)}`);
  return parts.join(' · ');
}

function lineColor(e: KaizenEvent): string | undefined {
  if (e.kind === 'error') return 'red';
  if (e.kind === 'verify') return e.state === 'proud' ? 'green' : 'red';
  if (e.kind === 'tool') return KAI_COLORS.light;
  if (e.kind === 'state' && e.state === 'calling') return KAI_COLORS.amber;
  if (e.kind === 'log') return '#c7d2fe';
  return undefined;
}

function RunView(m: ViewModel): ReactElement {
  const secs = Math.round((Date.now() - m.startedAt) / 1000);
  const p = m.profile;
  const header = `${p.harness}${p.model ? ` · ${p.model}` : ''}${p.effort ? ` · ${p.effort}` : ''}${p.readOnly ? ' · read-only' : ''}`;
  return h(
    Box,
    { flexDirection: 'column' },
    h(
      Box,
      { flexDirection: 'row', gap: 2 },
      h(Kai, { state: m.state }),
      h(
        Box,
        { flexDirection: 'column' },
        h(Text, { bold: true }, m.task.length > 70 ? m.task.slice(0, 69) + '…' : m.task),
        h(Text, { dimColor: true }, header),
        h(Text, { color: kaiColor(m.state) }, `${KAI_SAYS[m.state]} · ${secs}s${m.usage ? ' · ' + fmtUsage(m.usage) : ''}`),
      ),
    ),
    h(
      Box,
      { flexDirection: 'column', marginTop: 1 },
      ...m.lines.slice(-8).map((e, i) => h(Text, { key: i, color: lineColor(e), wrap: 'truncate-end' }, `  ${e.kind === 'tool' ? '›' : '·'} ${e.text ?? ''}`)),
    ),
  );
}

/** Live terminal view. Falls back to plain lines when stdout is not a TTY (CI, pipes, phones over SSH). */
export class LiveView {
  private model: ViewModel;
  private ink?: Instance;
  private timer?: NodeJS.Timeout;

  constructor(task: string, profile: Profile, private readonly plain = !process.stdout.isTTY) {
    this.model = { task, profile, state: 'thinking', lines: [], startedAt: Date.now() };
    if (!this.plain) {
      this.ink = render(h(RunView, this.model), { patchConsole: false });
      this.timer = setInterval(() => this.redraw(), 1000);
    } else {
      console.log(`kai: ${task}  [${profile.harness}${profile.model ? '/' + profile.model : ''}]`);
    }
  }

  push(e: KaizenEvent): void {
    if (e.state) this.model.state = e.state;
    if (e.usage) this.model.usage = e.usage;
    if (e.text) this.model.lines.push(e);
    if (this.plain) {
      if (e.text) console.log(`${e.state ? `[${KAI_SAYS[e.state]}] ` : ''}${e.text}`);
      return;
    }
    this.redraw();
  }

  private redraw(): void {
    this.ink?.rerender(h(RunView, { ...this.model }));
  }

  finish(): void {
    if (this.timer) clearInterval(this.timer);
    this.redraw();
    this.ink?.unmount();
  }
}
