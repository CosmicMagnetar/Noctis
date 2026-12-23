import { ProviderSwitches, SWITCH_DECISIONS } from '../daemon/provider-switch.js';
import { ACTIVITY_FACE, ACTIVITY_KAI, ACTIVITY_LABEL, activityOf, type Activity } from '../core/activity.js';
import { Box, render, Static, Text, useApp, useInput } from 'ink';
import { createElement as h, useEffect, useRef, useState, type ReactElement } from 'react';
import { availableHarnesses } from '../adapters/index.js';
import { classifyIntent, deliberate, fastReply, pickBackends, type Backends, type ChatEvent, type Turn } from '../core/chat.js';
import { loadConfig } from '../core/config.js';
import { loadProfiles, type AgentProfiles } from '../core/profiles.js';
import { doctor, type DoctorReport } from '../core/doctor.js';
import { currentBranch } from '../core/git.js';
import { keepOrDrop } from '../core/verdict.js';
import { cheapStart, runAndClimb } from '../core/climb.js';
import { runWithFallback } from '../core/fallback.js';
import { lazyAsk, routeOrForge } from '../core/forge.js';
import { executeRun } from '../core/run.js';
import { availableManager, awaitingManager, isResume, managerTurn, setApprove, type ManagerEvent } from '../core/turn.js';
import { loadMemory, memoryFile, remember } from '../core/memory.js';
import { enabled, needsFlag } from '../core/features.js';
import { speak, stopSpeaking } from '../core/voice.js';
import { updateConfig } from '../core/config.js';
import { RunStore } from '../core/store.js';
import type { KaiState, RunRecord, TaskKind } from '../core/types.js';
import { EXPRESSION_LABEL, KAI_COLORS, KAI_SAYS, KAI_SIZES, isExpression, terminalKaiCells, kaiExpression, type Expression, type KaiSize } from './kai.js';
import { EXPRESSIONS, FOR_ACTIVITY } from './face.js';
import { authText, MARK, TONE } from './report.js';
import { fmtUsage } from './view.js';
import { atWord, edit, emptyEditor, loadHistory, saveHistoryLine, slashMatches, type EditorState, type SlashCommand } from './editor.js';
import { renderMarkdown } from './markdown.js';
import { gauges, tokensOf, when, type Gauge } from '../core/ledger.js';
import { homedir } from 'node:os';
import { agentsText, changedFiles, completeMention, diffPreview, diffText, tokenMeter, expandMentions, fileExists, mentionMatches, parseRunTarget, repoFiles, skillsText, usageText } from './commands.js';
import { afterRunKey, applyModel, choiceFor, frameLimiter, layoutFor, loadTheme, modelChoices, panelSections, pickTheme, saveTheme, THEME_NAMES, THEMES, type ModelChoice, type ThemeName } from './tui.js';
import { configuredProviders } from '../core/providers.js';
import { exclusions } from '../core/exclude.js';
import { discoverSkills, loadsNatively, matchSkillCommand, skillHarness, skillPrompt, type FoundSkill } from '../skills/discover.js';
import { which } from '../core/exec.js';

/**
 * `kaizen` with no arguments: a chat with Kai, like Claude Code.
 * Every message picks a lane: fast (small model, streamed), think (two models argue, a manager decides),
 * or task (isolated, verified run). Tab switches auto/think. The dashboard shows on the welcome screen.
 */

type Mode = 'auto' | 'think';

interface Msg {
  id: number;
  who: 'you' | 'kai' | 'note';
  text: string;
  meta?: string;
  voices?: Array<{ model: string; text: string; role: string }>;
  tone?: keyof typeof TONE;
  portrait?: Expression;
  portraitSize?: KaiSize;
  mono?: boolean;
}

const HELP: Array<[string, string]> = [
  ['hello, any question', 'fast answer from the quickest model you have'],
  ['Tab', 'switch auto / think. Think: two models argue, a manager model decides'],
  ['/think <question>', 'think about one message;  /deep for two rounds of argument'],
  ['fix …, add …, build …', 'Kai manages it: asks what matters, splits the work across your agents, runs them in parallel, verifies'],
  ['/work <task>', 'start a managed work request'],
  ['/chat <text>', 'chat without continuing a pending plan'],
  ['/run <task>', 'skip the manager: one agent, one verified run;  /fast <msg> forces a quick answer'],
  ['/run @codex <task>', 'the same, on the agent you name (any one /agents lists)'],
  ['@path', 'point Kai and the agents at a file; Tab completes the path'],
  ['/diff  [id]', 'the changes of the latest finished plan or run, before you keep them'],
  ['/keep  /drop  [id]', 'merge or discard the latest finished plan or run;  right after one: k keeps, d drops, v shows the diff'],
  ['/model  [name]   ctrl+o', 'what Kai thinks with this session: auto, Codex or a provider you set up'],
  ['ctrl+b', 'side panel: model, limits, tokens, plan and changed files'],
  ['/theme  [dark|light|mono]', 'colours of the app; saved for next time'],
  ['/usage', 'each agent\'s limit windows, resets and what Noctis spent'],
  ['/agents', 'your agents, sign-ins and what Kai sends each first'],
  ['/skills  [add <dir> | sync]', 'skills every agent shares, and your Claude Code and Codex skills, commands and MCP servers'],
  ['/<skill> [args]', 'run a Claude Code or Codex skill, command or prompt: on its own agent, or inlined for another'],
  ['/doctor', 'agents, versions, sign-ins and setup checks'],
  ['/start', 'run the plan Kai proposed (or just say "start")'],
  ['/resume', 'carry on the last plan that did not fully pass (or say "continue", "try again")'],
  ...(enabled('voice') ? [['/voice', 'Kai talks back (short, spoken replies); dictate with Wispr Flow or system dictation'] as [string, string]] : []),
  ['/auto', 'toggle: wait for your Start (default) or start plans right away'],
  ['/notes  [forget <text>]', 'what Kai remembers about this project; drop a wrong note'],
  ['/clear', 'start a new conversation'],
  ['/kai [list|expression] [size]', 'preview Kai’s expressions and sizes; omit the name to cycle'],
  ['/quit', 'leave (or Ctrl+C twice)'],
  ['↑ ↓  ctrl+a/e/w/u', 'history and line editing, as in your shell;  alt+enter for a new line'],
];

/** The slash menu: shown while the line is "/word", Tab or Enter picks. */
const SLASH: SlashCommand[] = [
  { name: '/help', hint: 'what Kai can do' },
  { name: '/think', hint: 'two models argue, a third decides' },
  { name: '/deep', hint: 'think, with two rounds of argument' },
  { name: '/fast', hint: 'a quick answer from the fastest model' },
  { name: '/work', hint: 'start a managed work request' },
  { name: '/chat', hint: 'chat without continuing a pending plan' },
  { name: '/run', hint: 'one agent, one verified run, no manager' },
  { name: '/start', hint: 'run the plan Kai proposed' },
  { name: '/resume', hint: 'carry on the last unfinished plan' },
  { name: '/diff', hint: 'see the changes before you keep them' },
  { name: '/keep', hint: 'merge the latest finished plan or run' },
  { name: '/drop', hint: 'discard the latest finished plan or run' },
  { name: '/model', hint: 'what Kai thinks with (ctrl+o)' },
  { name: '/theme', hint: 'dark, light or mono' },
  { name: '/usage', hint: 'each agent\'s limits, resets and spend' },
  { name: '/agents', hint: 'your agents and what each gets first' },
  { name: '/skills', hint: 'shared skills, plus Claude Code and Codex ones with their source' },
  { name: '/doctor', hint: 'agents, sign-ins and setup checks' },
  { name: '/notes', hint: 'what Kai remembers about this project' },
  { name: '/auto', hint: 'start plans without waiting for you' },
  { name: '/exclude', hint: 'switch agents or providers off: /exclude claude codex, /exclude closed' },
  { name: '/include', hint: 'switch them back on: /include claude, /include all' },
  ...(enabled('voice') ? [{ name: '/voice', hint: 'Kai talks back' }] : []),
  { name: '/clear', hint: 'start a new conversation' },
  { name: '/kai', hint: "preview Kai’s expressions" },
  { name: '/quit', hint: 'leave' },
];

function portraitShade(hex: string | undefined): number {
  if (!hex) return 0;
  const value = Number.parseInt(hex.slice(1), 16);
  return ((value >> 16) * 0.2126 + ((value >> 8) & 255) * 0.7152 + (value & 255) * 0.0722) / 255;
}

function monochromeCell(ch: string, fg?: string, bg?: string): string {
  if (!fg && !bg) return ch;
  const brightness = ch === '█' ? portraitShade(fg)
    : ch === ' ' ? portraitShade(bg)
    : (portraitShade(fg) + portraitShade(bg)) / 2;
  return ' ░▒▓█'[Math.round(brightness * 4)] ?? ' ';
}

export function Kai({ state, size = 'small', mono = false }: { state: KaiState | Expression; size?: KaiSize; mono?: boolean }): ReactElement {
  const lines = terminalKaiCells(state, size).map((cells, y) => {
    const runs: ReactElement[] = [];
    let i = 0;
    while (i < cells.length) {
      const c = cells[i]!;
      let text: string = c.ch;
      while (i + 1 < cells.length && cells[i + 1]!.fg === c.fg && cells[i + 1]!.bg === c.bg && cells[i + 1]!.ch === c.ch) text += cells[++i]!.ch;
      const rendered = mono ? monochromeCell(c.ch, c.fg, c.bg).repeat(text.length) : text;
      runs.push(h(Text, { key: i, color: mono ? undefined : c.fg, backgroundColor: mono ? undefined : c.bg }, rendered));
      i++;
    }
    return h(Text, { key: y }, ...runs);
  });
  return h(Box, { flexDirection: 'column', marginRight: 2, flexShrink: 0 }, ...lines);
}

/** Pick the largest portrait that leaves room for the surrounding controls and transcript. */
function portraitSize(cols: number, rows: number, showPanel = false): KaiSize {
  if (cols >= 140 && rows >= 50 && !showPanel) return 'full';
  if (cols >= 110 && rows >= 38 && !showPanel) return 'detailed';
  if (cols >= 104 && rows >= 32 && !showPanel) return 'portrait';
  return 'small';
}

/** The typed line with a block cursor, as other terminal harnesses draw it. */
function withCursor(ed: EditorState): ReactElement {
  const at = ed.text[ed.cursor];
  return h(Text, null, ed.text.slice(0, ed.cursor), h(Text, { inverse: true }, at === undefined || at === '\n' ? ' ' : at), at === '\n' ? '\n' : '', ed.text.slice(ed.cursor + 1));
}

function kaiTone(s: KaiState): string {
  return s === 'sad' ? TONE.bad : s === 'calling' ? KAI_COLORS.amber : s === 'love' ? KAI_COLORS.blush : KAI_COLORS.hair;
}

function section(title: string, children: Array<ReactElement | null>): ReactElement {
  return h(Box, { flexDirection: 'column', marginTop: 1 }, h(Text, { bold: true, color: KAI_COLORS.light }, title), ...children);
}

/** One agent in the welcome line: a dot in its sign-in colour and a short name. */
const SHORT: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', gemini: 'Gemini', hermes: 'Hermes', qwen: 'Qwen Code', goose: 'Goose', aider: 'Aider' };

function AgentLine({ r }: { r: DoctorReport }): ReactElement {
  const found = r.clis.filter((c) => c.installed && c.drivable);
  if (!found.length) return h(Text, { color: TONE.warn }, 'No coding agent found. Install Claude Code, Codex or OpenCode.');
  return h(Text, { wrap: 'truncate-end' }, ...found.flatMap((c, i) => {
    const a = authText(c);
    return [i ? h(Text, { key: `s${i}` }, '  ') : null, h(Text, { key: c.id, color: TONE[a.tone] }, a.tone === 'good' ? '● ' : '○ '), h(Text, { key: `n${i}`, dimColor: a.tone !== 'good' }, SHORT[c.id] ?? c.name)];
  }));
}

/** "Claude 34% of 5h · Codex out until 1:08 PM": only the agents near or past a limit, or Claude's own window. */
export function fuelLine(list: Gauge[]): string {
  const bits = list.filter((g) => g.state === 'out' || g.state === 'low' || (g.harness === 'claude' && g.usedPct !== undefined)).map((g) => {
    const name = SHORT[g.harness] ?? g.harness;
    if (g.state === 'out') return `${name} out${g.resetsAt ? ` until ${when(g.resetsAt)}` : ''}`;
    return `${name} ${Math.round(g.usedPct ?? 0)}%${g.reason ? ` (${g.reason})` : ''}`;
  });
  return bits.join(' · ');
}

/** Columns the side panel takes beside the chat, so replies wrap short of it. */
let panelCols = 0;

/** A prefix and a body that wraps in its own column, so long lines wrap at word boundaries. */
function row(prefix: ReactElement, body: ReactElement, key?: string | number): ReactElement {
  // An explicit width keeps wrapping inside the terminal, whatever width the prefix glyph is given.
  const width = Math.max(20, (process.stdout.columns || 80) - 8 - panelCols);
  return h(Box, { key, flexDirection: 'row' }, h(Box, { flexShrink: 0 }, prefix), h(Box, { width }, body));
}

function MessageView({ m }: { m: Msg }): ReactElement {
  if (m.who === 'you') return h(Box, { marginTop: 1 }, row(h(Text, { color: KAI_COLORS.hair, bold: true }, '› '), h(Text, { wrap: 'wrap' }, m.text)));
  if (m.portrait) return h(Box, { marginTop: 1, flexDirection: 'column', paddingLeft: 2 },
    h(Text, { bold: true, color: m.mono ? undefined : KAI_COLORS.light }, `Kai · ${m.text}`),
    h(Kai, { state: m.portrait, size: m.portraitSize ?? portraitSize(process.stdout.columns ?? 80, process.stdout.rows ?? 24, panelCols > 0), mono: m.mono }));
  if (m.who === 'note') return row(h(Text, null, '  '), h(Text, { color: TONE[m.tone ?? 'info'], wrap: 'wrap' }, m.text));
  return h(Box, { flexDirection: 'column', marginTop: 1 },
    ...(m.voices ?? []).map((v, i) =>
      row(h(Text, { dimColor: true }, '  ┊ '), h(Text, { dimColor: true, wrap: 'wrap' }, `${v.role === 'critic' ? 'pushback' : 'proposal'} · ${v.model}: ${v.text.replace(/\s+/g, ' ').slice(0, 240)}${v.text.length > 240 ? '…' : ''}`), `v${i}`)),
    row(h(Text, { color: KAI_COLORS.light }, '● '), h(Text, { wrap: 'wrap' }, m.text ? renderMarkdown(m.text, { color: !process.env.NO_COLOR }) : '…')),
    m.meta ? h(Text, { dimColor: true }, `  ${m.meta}`) : null);
}

interface Part {
  title: string;
  label?: string;
  status: string;
  line?: Step;
  /** What the agent is doing now (searching, running tests…), from its latest event. */
  doing?: Activity;
}

/** One step of a run, drawn as a tree: tool calls as ●, their output as ⎿, checks as ✓ or ✗. */
interface Step { kind: string; text: string; ok?: boolean }

const STEP_MARK = (s: Step): [string, string | undefined, boolean] =>
  s.kind === 'tool' ? ['●', KAI_COLORS.light, false]
    : s.kind === 'verify' ? [s.ok ? '✓' : '✗', s.ok ? TONE.good : TONE.bad, false]
      : s.kind === 'error' ? ['!', TONE.bad, false]
        : ['⎿', undefined, true];

function StepView({ s, indent = '  ' }: { s: Step; indent?: string }): ReactElement {
  const [mark, color, dim] = STEP_MARK(s);
  return h(Text, { wrap: 'truncate-end' }, indent, h(Text, { color, dimColor: dim }, `${mark} `), h(Text, { dimColor: dim }, s.text));
}

const toStep = (e: { kind: string; text?: string; state?: KaiState }): Step => ({ kind: e.kind, text: (e.text ?? '').split('\n')[0]!, ok: e.state === 'proud' });

interface Live {
  task: string;
  label: string;
  lines: Step[];
  state: KaiState;
  usage?: RunRecord['usage'];
  started: number;
}

export function Home({ repo }: { repo?: string }): ReactElement {
  const { exit } = useApp();
  const [report, setReport] = useState<DoctorReport>();
  const [profiles, setProfiles] = useState<AgentProfiles>();
  const [branch, setBranch] = useState<string>();
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [done, setDone] = useState<Msg[]>([]); // finished messages: printed once, scroll with the terminal
  const [current, setCurrent] = useState<Msg>(); // the reply being streamed
  const [status, setStatus] = useState<string>();
  const [ed, setEd] = useState<EditorState>(() => emptyEditor(loadHistory()));
  const edRef = useRef(ed);
  const [mode, setMode] = useState<Mode>('auto');
  const [live, setLive] = useState<Live>();
  const [board, setBoard] = useState<Record<string, Part>>();
  const pendingAsk = useRef<{ resolve: (s: string | undefined) => void }>();
  const [, refreshSwitches] = useState(0);
  const [switches] = useState(() => new ProviderSwitches(repo ?? process.cwd(), () => refreshSwitches((n) => n + 1)));
  const switchRequest = switches.requests()[0];

  // Talk-back: Kai reads replies aloud, and keeps them short and speakable. Your dictation app types for you.
  const voiceOn = useRef(false);
  const sayVoice = useRef<string>();
  const speechTurn = useRef(0);
  const [speaking, setSpeaking] = useState(false);
  const stopVoice = () => {
    speechTurn.current++;
    stopSpeaking();
    setSpeaking(false);
  };
  const say = (text: string) => {
    if (!voiceOn.current) return;
    const turn = ++speechTurn.current;
    setSpeaking(true);
    void speak(text, sayVoice.current).finally(() => {
      if (turn === speechTurn.current) setSpeaking(false);
    });
  };
  const [busy, setBusy] = useState(false);
  const [fuel, setFuel] = useState<Gauge[]>([]);
  // Tokens each agent spent this session, for the meter in the footer.
  const spent = useRef<Record<string, number>>({});
  const addSpend = (harness: string | undefined, tokens: number | undefined) => {
    if (!harness || !tokens) return;
    spent.current = { ...spent.current, [harness]: (spent.current[harness] ?? 0) + tokens };
  };
  // The running plan's token budget, for the side panel.
  const budget = useRef<{ used: number; limit: number }>();
  const files = useRef<string[]>([]); // the repo's files, for @ completion
  const found = useRef<FoundSkill[]>([]); // Claude Code and Codex skills, commands and prompts
  /** Noctis's own commands first, then each skill, command and prompt the person has elsewhere. */
  const slashList = (): SlashCommand[] => [
    ...SLASH,
    ...found.current.filter((s) => s.kind !== 'agent' && !SLASH.some((c) => c.name === `/${s.name}`)).map((s) => ({ name: `/${s.name}`, hint: `${s.source} · ${s.hint ? `${s.hint} · ` : ''}${s.description}` })),
  ];
  const [{ kai, expression: liveExpression }, setAvatar] = useState<{ kai: KaiState; expression: Expression }>({
    kai: 'thinking', expression: 'think',
  });
  const setKai = (state: KaiState, expression = kaiExpression(state)) => setAvatar((previous) =>
    previous.kai === state && previous.expression === expression ? previous : { kai: state, expression });
  const previewed = useRef<Expression>();
  const [, tick] = useState(0);
  const abort = useRef<AbortController>();
  const history = useRef<Turn[]>([]);
  const backends = useRef<Promise<Backends>>();
  const nextId = useRef(1);
  const lastCtrlC = useRef(0);
  const [theme, setTheme] = useState<ThemeName>(loadTheme);
  const T = THEMES[theme];
  const [model, setModel] = useState<ModelChoice>();
  const [picker, setPicker] = useState<{ list: ModelChoice[]; pick: number }>();
  const [panel, setPanel] = useState(false);
  const [cols, setCols] = useState(process.stdout.columns || 80);
  const [changed, setChanged] = useState<string[]>([]); // files the session's unkept runs changed
  const afterRun = useRef(false); // finished work waits for keep or drop: k, d and v work
  const [dropArmed, setDropArmed] = useState(false); // d pressed once: a second d drops, any other key cancels
  const sessionStart = useRef(Date.now());

  const push = (m: Omit<Msg, 'id'>) => setDone((d) => [...d, { ...m, id: nextId.current++ }]);
  const note = (text: string, tone: keyof typeof TONE = 'info') => push({ who: 'note', text, tone });

  const refreshFuel = async () => {
    const ids = report?.clis.filter((c) => c.installed && c.drivable).map((c) => c.id) ?? [];
    if (ids.length) setFuel(await gauges(ids, { probe: false }).catch(() => fuel));
  };
  const refresh = async () => {
    setKai('thinking');
    const r = await doctor(repo);
    setReport(r);
    if (repo) {
      setRuns(await new RunStore(repo).list(4));
      setBranch(await currentBranch(repo).catch(() => undefined));
    }
    setKai(r.clis.some((c) => c.installed && c.drivable) ? 'happy' : 'sad');
    void gauges(r.clis.filter((c) => c.installed && c.drivable).map((c) => c.id)).then(setFuel).catch(() => undefined);
    return r;
  };
  useEffect(() => {
    backends.current = pickBackends(); // warm up model discovery while the dashboard loads
    if (repo) void loadConfig(repo).then((c) => { voiceOn.current = c.voice?.speak === true; sayVoice.current = c.voice?.sayVoice; });
    void (repo ? loadConfig(repo).then(loadProfiles) : loadProfiles()).then(setProfiles).catch(() => undefined);
    void refresh();
    if (repo) void repoFiles(repo).then((f) => { files.current = f; });
    // Claude Code and Codex skills, commands and prompts join the "/" menu.
    void discoverSkills({ repo, exclude: exclusions(repo) }).then((f) => { found.current = f; tick((n) => n + 1); }).catch(() => undefined);
  }, []);
  useEffect(() => {
    const onResize = () => setCols(process.stdout.columns || 80);
    process.stdout.on('resize', onResize);
    return () => { process.stdout.off('resize', onResize); };
  }, []);
  const liveClock = Boolean(live);
  useEffect(() => {
    if (!liveClock) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [liveClock]);

  /** The files this session's verified, not yet kept runs changed: the panel's list, and whether k/d/v apply. */
  const refreshChanged = async () => {
    if (!repo) return;
    const waiting = (await new RunStore(repo).list(20)).filter((r) => r.status === 'passed' && r.branch && Date.parse(r.startedAt) >= sessionStart.current);
    const all = new Set<string>();
    for (const r of waiting) for (const f of await changedFiles(repo, r.baseBranch ?? 'HEAD', r.branch!).catch(() => [])) all.add(f);
    setChanged([...all].sort());
    afterRun.current = all.size > 0;
  };

  const loadChoices = async (): Promise<ModelChoice[]> => {
    const ex = exclusions(repo);
    return modelChoices({
      codex: !ex.has('codex') && !!(await which('codex')),
      providers: configuredProviders(ex).map((p) => ({ id: p.provider.id, model: p.model })),
      envBrain: process.env.ELLERY_BRAIN?.trim() || undefined,
    });
  };
  const openPicker = async () => {
    const list = await loadChoices();
    const cur = model?.id ?? (process.env.ELLERY_BRAIN?.trim() || 'auto');
    setPicker({ list, pick: Math.max(0, list.findIndex((c) => c.id === cur)) });
  };
  const chooseModel = (c: ModelChoice) => {
    applyModel(c);
    setModel(c);
    backends.current = pickBackends(c.harness ? { harness: c.harness } : undefined);
    note(`Kai now thinks with ${c.label}. Takes effect on the next message.`, 'good');
  };

  const chat = async (lane: 'fast' | 'think', prompt: string, depth: 1 | 2) => {
    const b = await (backends.current ??= pickBackends());
    const msg: Msg = { id: nextId.current++, who: 'kai', text: '', voices: [] };
    setCurrent({ ...msg });
    setKai(lane === 'think' ? 'thinking' : 'focused');
    abort.current = new AbortController();
    const paint = frameLimiter(() => setCurrent({ ...msg, voices: [...msg.voices!] }));
    const emit = (e: ChatEvent) => {
      if (e.type === 'lane') setStatus(e.lane === 'think' ? `thinking${e.depth === 2 ? ' deeply' : ''} · ${e.model} decides` : e.model);
      if (e.type === 'status') setStatus(e.text);
      if (e.type === 'delta') msg.text += e.text;
      if (e.type === 'voice' && e.role !== 'manager') msg.voices!.push({ model: e.model, text: e.text, role: e.role });
      if (e.type === 'final') {
        msg.text = e.text;
        msg.meta = `${e.model} · ${(e.ms / 1000).toFixed(1)}s${lane === 'think' ? ` · ${msg.voices!.length} arguments weighed` : ''}`;
      }
      paint();
    };
    try {
      const conversational = (preferred = b.fast) =>
        availableManager([preferred, b.strong, b.top, b.other, ...(b.additional ?? []), b.local],
          new Map(), () => undefined, switches.approve);
      const text = lane === 'think'
        ? await deliberate(prompt, history.current, {
          ...b, fast: conversational(), strong: conversational(b.strong), top: conversational(b.top),
          other: b.other ? conversational(b.other) : undefined,
        }, depth, emit, abort.current.signal, voiceOn.current)
        : await fastReply(prompt, history.current, b, emit, abort.current.signal, voiceOn.current, switches.approve);
      say(text);
      history.current.push({ role: 'user', text: prompt }, { role: 'kai', text });
      setDone((d) => [...d, msg]);
      setKai('happy');
    } catch (err) {
      setDone((d) => [...d, { ...msg, text: msg.text || `Couldn't answer: ${(err as Error).message}`, meta: msg.text ? 'stopped' : undefined }]);
      setKai('sad');
    } finally {
      paint.cancel();
      setCurrent(undefined);
      setStatus(undefined);
    }
  };

  const task = async (prompt: string, kind?: TaskKind, harness?: string) => {
    if (!repo) return note('Tasks run inside a git repository. cd into one and start Noctis again.', 'warn');
    const config = await loadConfig(repo);
    const k = kind ?? 'implement';
    const available = await availableHarnesses(repo);
    let profile = await routeOrForge(k, prompt, available, config, harness ? { harness } : undefined, { design: lazyAsk(), onForge: (a) => note(`No agent fits, so Kai built a makeshift agent: ${a.role}.`, 'info') });
    // Starting cheap needs tests to judge the result and a checkout the strong model can carry on in.
    const agents = await loadProfiles(config);
    const cheap = (p: typeof profile) => (config.verify && config.worktrees ? cheapStart(p, k, config, agents) : p);
    profile = cheap(profile);
    const label = (p: typeof profile) => `${k} via ${p.harness}${p.model ? ` · ${p.model}` : ''}${p.effort ? ` · ${p.effort}` : ''}${p.why ? ` · ${p.why}` : ''}`;
    const l: Live = { task: prompt, label: label(profile), lines: [], state: 'thinking', started: Date.now() };
    setLive(l);
    setKai('thinking');
    abort.current = new AbortController();
    const paint = frameLimiter(() => setLive({ ...l }));
    const signal = abort.current.signal;
    const run = await runWithFallback({
      profile, available, config, signal, approve: switches.approve,
      pinned: Boolean(harness || config.profiles[k]?.harness),
      next: (left) => routeOrForge(k, prompt, left, { ...config, forge: false }),
      onSwitch: (from, to) => {
        note(`${from.harness} cannot do this right now, so ${to.harness} takes over.`, 'warn');
        profile = cheap(to);
        l.label = label(profile);
        paint();
      },
      execute: (p) => runAndClimb({
        repo, task: prompt, profile: cheap(p), signal, maxBudgetUsd: config.maxBudgetUsd,
        onClimb: (from, to, r) => {
          note(`${from.model} did not pass the tests${r.usage ? ` (${fmtUsage(r.usage)})` : ''}, so ${to.model} carries on.`);
          profile = to;
          l.label = label(to);
          addSpend(from.harness, (r.usage?.inputTokens ?? 0) + (r.usage?.outputTokens ?? 0));
          paint();
        },
        execute: (step, more) => executeRun({
          repo, kind: k, profile: step, config, signal, ...more,
          onEvent: (e) => {
            if (e.text) l.lines = [...l.lines, toStep(e)].slice(-8);
            if (e.state) l.state = e.state;
            const activity = activityOf(e);
            if (activity) setKai(ACTIVITY_KAI[activity], FOR_ACTIVITY[activity]);
            else if (e.state) setKai(e.state);
            if (e.usage) l.usage = e.usage;
            paint();
          },
        }),
      }),
    }).finally(() => paint.cancel());
    setLive(undefined);
    setRuns(await new RunStore(repo).list(4));
    addSpend(profile.harness, (run.usage?.inputTokens ?? 0) + (run.usage?.outputTokens ?? 0));
    const verdict =
      run.status === 'passed' ? (run.branch ? 'Verified. /keep to merge it, /drop to discard it.' : 'Done.')
      : run.status === 'failed' ? `Verify failed: noctis show ${run.id}`
      : `The agent stopped: noctis show ${run.id}`;
    push({ who: 'kai', text: `${verdict}${run.summary ? `\n${run.summary.split('\n').slice(0, 6).join('\n')}` : ''}`, meta: `${l.label} · ${run.id}${run.usage ? ' · ' + fmtUsage(run.usage) : ''}` });
    if (run.branch && run.diff?.files) {
      const preview = await diffPreview(repo, run.baseBranch ?? 'HEAD', run.branch).catch(() => '');
      if (preview) push({ who: 'note', text: preview, tone: 'off' });
      await refreshChanged();
    }
    setKai(run.status === 'passed' ? (run.branch ? 'calling' : 'proud') : 'sad');
    void refreshFuel();
  };

  /** A request for the manager: it replies, asks, or plans and runs the work across agents. */
  const manage = async (prompt: string) => {
    const b = await (backends.current ??= pickBackends());
    const msg: Msg = { id: nextId.current++, who: 'kai', text: '' };
    setCurrent({ ...msg });
    setKai('thinking');
    abort.current = new AbortController();
    const parts: Record<string, Part> = {};
    const paint = frameLimiter(() => {
      if (Object.keys(parts).length) setBoard({ ...parts });
      setCurrent({ ...msg });
    });
    const emit = (e: ManagerEvent) => {
      if (e.type === 'status') setStatus(e.text);
      else if (e.type === 'delta') msg.text += e.text;
      else if (e.type === 'final') { msg.text = e.text; msg.meta = `manager ${e.model} · ${(e.ms / 1000).toFixed(1)}s`; }
      else if (e.type === 'orchestra') {
        const o = e.event;
        if (o.type === 'plan') {
          for (const st of o.plan.subtasks) parts[st.id] = { title: st.title, status: 'pending', label: st.harness };
          budget.current = o.plan.limitTokens ? { used: tokensOf(o.plan.usage), limit: o.plan.limitTokens } : undefined;
          note(`Plan: ${o.plan.text}\n  ${o.plan.subtasks.map((st, i) => `${i + 1}. ${st.title}${st.harness ? ` → ${st.harness}` : ''}${st.dependsOn?.length ? ` (after ${st.dependsOn.join(', ')})` : ''}`).join('\n  ')}`);
          setKai('focused');
        } else if (o.type === 'subtask' && parts[o.id]) {
          parts[o.id] = { ...parts[o.id]!, status: o.status, label: o.label ?? parts[o.id]!.label };
        } else if (o.type === 'run-event' && o.event.kind === 'usage' && budget.current) {
          budget.current = { ...budget.current, used: budget.current.used + tokensOf(o.event.usage) };
        } else if (o.type === 'plan-usage') {
          budget.current = { used: o.used, limit: o.limit }; // Kai's own calls arrive only here
        } else if (o.type === 'tokens') {
          budget.current = { used: o.used, limit: o.limit };
          note(o.level === 'out'
            ? `Token budget used up: ${o.used.toLocaleString('en-US')} of ${o.limit.toLocaleString('en-US')}. No new part starts; running parts finish. Raise manager.tokenBudget to carry on.`
            : `Token budget at ${Math.round((100 * o.used) / o.limit)}%: ${o.used.toLocaleString('en-US')} of ${o.limit.toLocaleString('en-US')} tokens.`, o.level === 'out' ? 'bad' : 'warn');
        } else if (o.type === 'run-event' && parts[o.id] && o.event.text) {
          parts[o.id]!.line = toStep(o.event);
          if (o.activity) parts[o.id]!.doing = o.activity;
          if (o.activity) setKai(ACTIVITY_KAI[o.activity], FOR_ACTIVITY[o.activity]);
          else if (o.event.state) setKai(o.event.state);
        } else if (o.type === 'agent-ask') {
          note(`${parts[o.id]?.label ?? 'An agent'} needs you (${parts[o.id]?.title ?? o.id}):\n  ${o.question}\n  Type your answer.`, 'warn');
          setKai('calling');
        } else if (o.type === 'added') {
          parts[o.subtask.id] = { title: o.subtask.title, status: 'pending', label: o.subtask.harness };
          note(`Kai added a part: ${o.subtask.title}`, 'info');
        } else if (o.type === 'recover') {
          // Show the assignment without surfacing provider diagnostics.
          if (o.action === 'failover' || o.action === 'placed') note(`${parts[o.id]?.title ?? o.id}: ${o.note}`, 'info');
          else if (o.action === 'stopped' || o.action === 'pressure') note(o.note, 'warn');
          else note(`${parts[o.id]?.title ?? o.id} failed. ${o.action === 'give_up' ? 'Kai gave up on it' : 'Kai is re-planning it'}: ${o.note}`, o.action === 'give_up' ? 'bad' : 'warn');
        } else if (o.type === 'skill') {
          if (o.status !== 'present') note(`${parts[o.id]?.title ?? o.id}: ${o.note}`, o.status === 'installed' ? 'info' : 'warn');
        } else if (o.type === 'forged') {
          if (parts[o.id]) parts[o.id]!.label = o.agent;
          note(`No agent here is ${o.role}, so Kai built a makeshift one on ${o.engine}: ${o.agent}`, 'info');
        } else if (o.type === 'conflict') {
          note(`The parts conflict on ${o.files.join(', ') || 'some files'}. Adding a part to combine them.`, 'warn');
        } else if (o.type === 'budget') {
          note(`Plan budget used up: $${o.spentUsd.toFixed(2)} of $${o.limitUsd.toFixed(2)}. Stopping new work.`, 'bad');
        } else if (o.type === 'agent-answer') {
          note(`${o.by === 'manager' ? 'Kai answered' : 'Passed on your answer to'} ${parts[o.id]?.label ?? 'the agent'}: ${o.answer.split('\n')[0]!.slice(0, 200)}`, 'off');
        }
      }
      paint();
    };
    const askPerson = (question: string) => new Promise<string | undefined>((resolve) => {
      const timer = setTimeout(() => { pendingAsk.current = undefined; resolve(undefined); }, 15 * 60_000);
      pendingAsk.current = { resolve: (s) => { clearTimeout(timer); pendingAsk.current = undefined; resolve(s); } };
    });
    try {
      const r = await managerTurn({ message: prompt, history: history.current, repo, backends: b, emit, askPerson, approveProviderSwitch: switches.approve, signal: abort.current.signal, voice: voiceOn.current });
      say(r.proposal ? `${r.decision.text} Say start, or tell me what to change.` : r.text);
      history.current.push({ role: 'user', text: prompt }, { role: 'kai', text: r.text, ask: r.decision.action === 'ask', proposal: r.proposal });
      setDone((d) => [...d, msg]);
      if (r.proposal) note('enter "start" to run it · type changes to revise · /auto to always start right away', 'off');
      if (r.plan) {
        setRuns(await new RunStore(repo!).list(4));
        for (const st of r.plan.subtasks) for (const a of st.attempts ?? []) addSpend(a.harness, a.tokens);
        void refreshFuel();
        await refreshChanged();
      }
      setKai(r.decision.action === 'ask' || r.proposal ? 'calling' : r.plan ? (r.plan.subtasks.some((st) => st.status === 'passed') ? 'calling' : 'sad') : 'happy');
    } catch (err) {
      setDone((d) => [...d, { ...msg, text: msg.text || `Couldn't manage that: ${(err as Error).message}` }]);
      setKai('sad');
    } finally {
      paint.cancel();
      pendingAsk.current?.resolve(undefined);
      setCurrent(undefined);
      setStatus(undefined);
      setBoard(undefined);
    }
  };

  const command = async (line: string): Promise<boolean> => {
    const [cmd, arg] = line.trim().split(/\s+/);
    switch (cmd) {
      case '/quit': case '/exit': exit(); return true;
      case '/help': push({ who: 'note', text: HELP.map(([a, b]) => `${a.padEnd(26)} ${b}`).join('\n  '), tone: 'info' }); return true;
      case '/clear': setDone([]); history.current = []; setKai('happy'); return true;
      case '/voice': {
        if (!enabled('voice')) { note(needsFlag('voice', 'Voice'), 'warn'); return true; }
        voiceOn.current = !voiceOn.current;
        if (!voiceOn.current) stopVoice();
        if (repo) await updateConfig(repo, (raw) => { raw.voice = { ...(raw.voice ?? {}), speak: voiceOn.current }; });
        note(voiceOn.current ? 'Voice on: Kai talks back and keeps replies short. Dictate with Wispr Flow or your system dictation.' : 'Voice off.', 'good');
        if (voiceOn.current) say("Hey, I'm listening.");
        return true;
      }
      case '/auto': {
        if (!repo) { note('Open a git repository first.', 'warn'); return true; }
        const now = (await loadConfig(repo)).manager?.approve === 'auto' ? 'ask' : 'auto';
        await setApprove(repo, now);
        note(now === 'auto' ? 'Auto-start on: plans run as soon as Kai makes them.' : 'Auto-start off: Kai shows each plan and waits for your Start.', 'good');
        return true;
      }
      case '/exclude': case '/include': {
        const { savedExclusions, saveExclusions, exclusions, describeExclusions } = await import('../core/exclude.js');
        const names = line.trim().split(/\s+/).slice(1).map((x) => x.toLowerCase());
        let list = savedExclusions();
        if (cmd === '/exclude') list = names.length ? await saveExclusions([...list, ...names]) : list;
        else list = await saveExclusions(names.includes('all') ? [] : list.filter((x) => !names.includes(x)));
        note(`${describeExclusions(exclusions(repo))}. Takes effect on the next message.`, 'good');
        void refresh();
        return true;
      }
      case '/notes': {
        if (!repo) { note('Open a git repository first.', 'warn'); return true; }
        const words = line.trim().split(/\s+/).slice(1);
        if (words[0] === 'forget' && words.length > 1) {
          const before = await loadMemory(repo);
          await remember(repo, undefined, [words.slice(1).join(' ')]);
          const after = await loadMemory(repo);
          note(before === after ? 'No note matched that.' : 'Forgot it.', before === after ? 'warn' : 'good');
          return true;
        }
        note((await loadMemory(repo)).trim() + `\n  (${memoryFile(repo)})`);
        return true;
      }
      case '/usage': {
        const config = repo ? await loadConfig(repo) : undefined;
        note(await usageText([...(await availableHarnesses(repo))], config?.fuel?.lowPct));
        return true;
      }
      case '/agents': {
        note(agentsText(report ?? await refresh(), profiles));
        return true;
      }
      case '/skills': {
        try {
          note(await skillsText(repo, line.trim().split(/\s+/).slice(1)), 'info');
        } catch (err) {
          note((err as Error).message, 'bad');
        }
        return true;
      }
      case '/model': {
        if (!arg) { await openPicker(); return true; }
        chooseModel(choiceFor(line.trim().slice(cmd.length), await loadChoices()));
        return true;
      }
      case '/theme': {
        const t = pickTheme(theme, arg);
        if (!t) { note(`No theme called ${arg}. Themes: ${THEME_NAMES.join(', ')}.`, 'warn'); return true; }
        setTheme(t);
        await saveTheme(t).catch(() => undefined);
        note(`Theme: ${t}. Saved for next time.`, 'good');
        return true;
      }
      case '/diff': {
        if (!repo) { note('Open a git repository first.', 'warn'); return true; }
        note(await diffText(repo, arg));
        return true;
      }
      case '/doctor': {
        const r = await refresh();
        const lines = r.tokens.map((c) => `${MARK[c.status]} ${c.label.padEnd(28)} ${c.detail}${c.fix ? `\n      fix: ${c.fix}` : ''}`);
        note(lines.join('\n  '));
        return true;
      }
      case '/kai': {
        const [, name, requestedSize, extra] = line.trim().split(/\s+/);
        const size = KAI_SIZES.find((candidate) => candidate === requestedSize);
        if (name === 'list' || (name && !isExpression(name)) || (requestedSize && !size) || extra) {
          note(`Expressions: ${EXPRESSIONS.join(', ')}.\nSizes: ${KAI_SIZES.join(', ')}.\nTry /kai cheer full.`, 'info');
          return true;
        }
        const current = previewed.current ?? liveExpression;
        const expression = name && isExpression(name) ? name : EXPRESSIONS[(EXPRESSIONS.indexOf(current) + 1) % EXPRESSIONS.length]!;
        previewed.current = expression;
        push({ who: 'note', text: `${EXPRESSION_LABEL[expression]} · /kai ${expression}`, portrait: expression,
          portraitSize: size, mono: theme === 'mono' || Boolean(process.env.NO_COLOR) });
        return true;
      }
      case '/keep': case '/drop': {
        if (!repo) { note('Open a git repository first.', 'warn'); return true; }
        try {
          const r = await keepOrDrop(repo, cmd === '/keep', arg);
          setRuns(await new RunStore(repo).list(4));
          setKai(cmd === '/keep' ? 'love' : 'idle');
          note(r.text, 'good');
          await refreshChanged();
        } catch (err) {
          note((err as Error).message, 'bad');
        }
        return true;
      }
    }
    return false;
  };

  const submit = async (raw: string) => {
    const line = raw.trim();
    if (!line) return;
    if (speaking) stopVoice();
    if (pendingAsk.current) {
      push({ who: 'you', text: line });
      pendingAsk.current.resolve(line);
      setKai('focused');
      return;
    }
    push({ who: 'you', text: line });
    if (!line.startsWith('/')) afterRun.current = false;
    setBusy(true);
    try {
      if (line.startsWith('/') && (await command(line))) return;
      // "/frontend-design make the hero bolder": a Claude Code or Codex skill, command or prompt.
      const skill = line.startsWith('/') && !/^\/(work|chat)\b/i.test(line) ? matchSkillCommand(line, found.current) : undefined;
      if (skill) {
        const ready = [...(await availableHarnesses(repo))];
        const harness = skillHarness(skill.skill, ready);
        if (!harness) return note('No agent is ready to run it.', 'warn');
        note(`/${skill.skill.name} · ${skill.skill.source} · on ${harness}${loadsNatively(harness, skill.skill) ? '' : ' (its instructions go in the prompt)'}`, 'info');
        const prompt = await skillPrompt(skill.skill, skill.args, harness);
        return await task(prompt, classifyIntent(skill.args || skill.skill.description, mode).kind, harness);
      }
      if (line.startsWith('/') && !/^\/(think|deep|fast|chat|work|run|task|start|resume)\b/.test(line)) return note(`Unknown command ${line.split(/\s/)[0]}. Type /help.`, 'warn');
      // /run @codex <task>: that agent, no routing.
      const named = line.match(/^\/(?:run|task)\s+(@[\s\S]*)$/);
      if (named) {
        const agents = await availableHarnesses(repo);
        const t = parseRunTarget(named[1]!, agents);
        if (t.unknown) return note(`No agent called ${t.unknown} is ready. Ready: ${[...agents].join(', ')}.`, 'warn');
        const m = repo ? expandMentions(t.task, fileExists(repo)) : { text: t.task, missing: [] as string[] };
        if (m.missing.length) note(`Not found, left out: ${m.missing.join(', ')}`, 'warn');
        return await task(m.text, classifyIntent(t.task, mode).kind, t.harness);
      }
      const mentioned = repo ? expandMentions(line, fileExists(repo)) : undefined;
      if (mentioned?.missing.length) note(`Not found, left out: ${mentioned.missing.join(', ')}`, 'warn');
      const intent = classifyIntent(mentioned?.text ?? line, mode);
      const direct = /^\/(run|task)\b/.test(line);
      const start = /^\/start\b/.test(line) || isResume(line);
      const answeringPlan = !/^\/(work|chat|fast)\b/i.test(line) && awaitingManager(history.current);
      if (!direct && (start || answeringPlan || intent.lane === 'task')) await manage(start || answeringPlan ? line : intent.prompt);
      else if (intent.lane === 'task') await task(intent.prompt, intent.kind);
      else await chat(intent.lane, intent.prompt, intent.depth ?? 1);
    } catch (err) {
      note((err as Error).message, 'bad');
      setKai('sad');
    } finally {
      setBusy(false);
      setLive(undefined);
    }
  };

  useInput((ch, key) => {
    if (key.ctrl && ch === 'c') {
      if (speaking) { stopVoice(); return; }
      if (busy) { abort.current?.abort(); note('Stopped.', 'warn'); return; }
      if (edRef.current.text) { edRef.current = { ...edRef.current, text: '', cursor: 0 }; setEd(edRef.current); return; }
      if (Date.now() - lastCtrlC.current < 1500) return exit();
      lastCtrlC.current = Date.now();
      return note('Press Ctrl+C again to quit.', 'off');
    }
    if (switchRequest) {
      const decision = key.escape ? 'deny-once' : ch.length === 1 ? SWITCH_DECISIONS['12345'.indexOf(ch)] : undefined;
      if (decision) {
        void switches.answer(switchRequest.id, decision).catch((err) => note((err as Error).message, 'bad'));
      }
      return;
    }
    if (picker) {
      if (key.escape) return setPicker(undefined);
      if (key.upArrow || key.downArrow) return setPicker({ ...picker, pick: (picker.pick + (key.upArrow ? -1 : 1) + picker.list.length) % picker.list.length });
      if (key.return) { setPicker(undefined); chooseModel(picker.list[picker.pick]!); }
      return;
    }
    // Ctrl+B is also "cursor left" while typing, so it toggles the panel only on an empty line.
    if (key.ctrl && ch === 'b' && !edRef.current.text) return setPanel((p) => !p);
    if (key.ctrl && ch === 'o' && !busy) { void openPicker(); return; }
    if (key.tab && !slashMatches(edRef.current.text, slashList()).length && !atWord(edRef.current.text, edRef.current.cursor)) return setMode((m) => (m === 'auto' ? 'think' : 'auto'));
    if (busy && !pendingAsk.current) return;
    const quick = busy ? undefined : afterRunKey(ch, { waiting: afterRun.current, text: edRef.current.text, ctrl: key.ctrl, meta: key.meta, dropArmed });
    if (dropArmed) setDropArmed(false);
    if (quick === 'arm-drop') { setDropArmed(true); return; }
    if (quick) { void submit(quick); return; }
    if (dropArmed && !ch) return; // a lone cancel key (esc, arrows) only cancels the drop
    // A paste arrives as one chunk: keep its lines in one message instead of sending each.
    const chunk = !key.return && ch.length > 1 ? ch.replace(/\r\n|\r/g, '\n') : ch;
    const [next, act] = edit(edRef.current, chunk, key, slashList(), (w) => completeMention(w, files.current));
    edRef.current = next;
    setEd(next);
    if (act.type === 'submit') {
      void saveHistoryLine(act.line).catch(() => undefined);
      void submit(act.line);
    }
  });

  const welcome = done.length === 0;
  const layout = layoutFor(cols);
  panelCols = panel && layout.panelBeside ? layout.panelWidth + 1 : 0;
  const ready = report?.clis.filter((c) => c.installed && c.drivable) ?? [];
  const issues = report?.tokens.filter((c) => c.status === 'warn' || c.status === 'off').length ?? 0;
  const where = repo ? `${repo.replace(homedir(), '~')}${branch ? `  ⎇ ${branch}` : ''}` : 'Not in a git repository: chat only';
  const fuelText = fuelLine(fuel);
  const expression = speaking ? 'happy' : liveExpression;
  const kaiLabel = speaking ? 'Speaking · Ctrl+C to interrupt' : EXPRESSION_LABEL[expression];
  const info = h(Box, { flexDirection: 'column', justifyContent: 'center', flexGrow: 1, flexShrink: 1, minWidth: 0 },
    h(Text, { wrap: 'truncate-end' }, h(Text, { bold: true, color: T.accent }, 'Noctis'), h(Text, { dimColor: true }, report?.kaizen.version ? `  v${report.kaizen.version}` : '')),
    h(Text, { dimColor: true, wrap: 'truncate-end' }, where),
    h(Text, { wrap: 'truncate-end' }, 'What are we working on?'),
    h(Box, { marginTop: 1 }, h(Text, { color: kaiTone(kai), bold: true, wrap: 'truncate-end' }, `Kai · ${kaiLabel}`)),
    report ? h(AgentLine, { r: report }) : h(Text, { color: KAI_COLORS.amber }, 'Checking agents and sign-ins…'),
    fuelText ? h(Text, { dimColor: true, wrap: 'truncate-end' }, `Limits  ${fuelText}`) : null,
    report && issues ? h(Text, { color: T.warn }, `${issues} setup note${issues === 1 ? '' : 's'} · /doctor`) : null,
    h(Box, { marginTop: 1, flexDirection: 'column' },
      h(Text, { wrap: 'truncate-end' }, h(Text, { color: T.accent, bold: true }, '/chat'), h(Text, { dimColor: true }, '  Ask or think through an idea')),
      h(Text, { wrap: 'truncate-end' }, h(Text, { color: T.accent, bold: true }, '/work'), h(Text, { dimColor: true }, '  Plan and review repository work'))));
  const monoPortrait = theme === 'mono' || Boolean(process.env.NO_COLOR);
  const header = welcome
    ? h(Box, { flexDirection: 'row', borderStyle: 'round', borderColor: T.border, paddingX: 1, marginTop: 1 }, layout.narrow ? null : h(Kai, { state: expression, size: portraitSize(cols, process.stdout.rows ?? 24, panel), mono: monoPortrait }), info)
    : h(Box, { marginTop: 1, flexDirection: 'row', alignItems: 'center' },
        busy && !layout.narrow && (process.stdout.rows ?? 24) >= 32
          ? h(Kai, { state: expression, size: 'small', mono: monoPortrait }) : null,
        h(Text, { wrap: 'truncate-end' },
          h(Text, { color: kaiTone(kai), bold: true }, '✦ Kai'),
          h(Text, { dimColor: true }, `  ${kaiLabel} · ${ready.map((c) => SHORT[c.id] ?? c.name).join(', ') || 'no agent'}${repo ? ` · ${repo.split('/').pop()}` : ''}`)));

  const boardParts = board ? Object.entries(board) : [];
  const boardDone = boardParts.filter(([, p]) => p.status === 'passed').length;
  const boardView = board
    ? h(Box, { flexDirection: 'column', marginTop: 1, borderStyle: 'round', borderColor: T.border, paddingX: 1 },
        h(Text, null, h(Text, { bold: true, color: KAI_COLORS.light }, 'Plan'), h(Text, { dimColor: true }, `  ${boardDone}/${boardParts.length} verified`)),
        ...boardParts.map(([id, p]) => h(Box, { key: id, flexDirection: 'column' },
          h(Box, null,
            h(Text, { color: p.status === 'passed' ? TONE.good : p.status === 'failed' || p.status === 'error' ? TONE.bad : p.status === 'running' ? KAI_COLORS.light : undefined, dimColor: p.status === 'pending' || p.status === 'skipped' },
              `${{ passed: '✓', failed: '✗', error: '!', skipped: '–', running: '◐', pending: '○' }[p.status] ?? '○'} `),
            h(Text, { dimColor: p.status === 'pending' || p.status === 'skipped', wrap: 'truncate-end' }, p.title),
            h(Box, { flexGrow: 1 }),
            p.doing && p.status === 'running' ? h(Text, { color: KAI_COLORS.light }, `  ${ACTIVITY_FACE[p.doing]} ${ACTIVITY_LABEL[p.doing]}`) : null,
            p.label ? h(Text, { dimColor: true }, `  ${p.label}`) : null),
          p.line && p.status === 'running' ? h(StepView, { s: p.line, indent: '    ' }) : null)))
    : null;

  const liveView = live
    ? h(Box, { flexDirection: 'column', marginTop: 1 },
        h(Text, { color: KAI_COLORS.light }, `● ${live.task}`),
        h(Text, { dimColor: true }, `  ${live.label} · ${KAI_SAYS[live.state]} · ${Math.round((Date.now() - live.started) / 1000)}s${live.usage ? ' · ' + fmtUsage(live.usage) : ''}`),
        ...live.lines.map((l, i) => h(StepView, { key: i, s: l })))
    : null;

  const menu = busy ? [] : slashMatches(ed.text, slashList());
  const pick = Math.min(ed.pick, Math.max(0, menu.length - 1));
  const shown = menu.slice(Math.max(0, Math.min(pick - 7, menu.length - 8)), Math.max(8, pick + 1));
  const nameWidth = Math.min(34, Math.max(12, ...shown.map((c) => c.name.length + 2)));
  const mention = busy ? undefined : atWord(ed.text, ed.cursor);
  const mentionHits = mention ? mentionMatches(mention.word, files.current) : [];
  const agentsReady = report?.clis.filter((c) => c.installed && c.drivable).length ?? 0;
  const meter = tokenMeter(spent.current);
  // Left: where you are and what this session cost. Right: the keys. The left side gives way first.
  const footer = h(Box, { paddingX: layout.narrow ? 1 : 2 },
    layout.narrow ? null : h(Box, { flexShrink: 1 }, h(Text, { dimColor: true, wrap: 'truncate-end' }, [
      branch ? `⎇ ${branch}` : repo ? '' : 'no repo: chat only',
      report ? (meter || `${agentsReady} agent${agentsReady === 1 ? '' : 's'} ready`) : 'checking agents…',
      welcome ? '' : fuelLine(fuel),
    ].filter(Boolean).join(' · '))),
    h(Box, { flexGrow: 1, minWidth: 2 }),
    h(Box, { flexShrink: 0 }, h(Text, afterRun.current && !ed.text && !busy ? { color: T.warn, bold: !T.warn } : { dimColor: true },
      afterRun.current && !ed.text && !busy ? (dropArmed ? 'drop all changes? d again to drop · any key cancels' : 'k keep · d drop · v diff')
        : ed.text ? (layout.narrow ? 'enter send · esc clear' : 'enter send · alt+enter new line · esc clear')
          : layout.narrow ? '/ commands · ctrl+c×2 quit' : '/ commands · tab think · ctrl+b panel · ctrl+c×2 quit')));
  const chip = mode === 'think'
    ? h(Text, T.warn ? { backgroundColor: T.warn, color: '#0b1020', bold: true } : { inverse: true, bold: true }, ' think ')
    : h(Text, T.chipBg ? { backgroundColor: T.chipBg, color: T.chipFg } : { inverse: true }, ' auto ');
  const prompt = h(Box, { flexDirection: 'column', marginTop: 1 },
    switchRequest ? h(Box, { flexDirection: 'column', borderStyle: 'round', borderColor: T.warn, paddingX: 1 },
      h(Text, { bold: true, color: T.warn }, `${switchRequest.from.label} is unavailable. Switch to ${switchRequest.to.label}?`),
      h(Text, null, 'Approving sends this request to the new provider.'),
      h(Text, null, '1 Allow once · 2 Deny once · 3 Always allow'),
      h(Text, null, '4 Always deny · 5 Enable Auto · Esc Deny once')) : null,
    status && busy ? h(Text, { color: KAI_COLORS.amber }, `  ${['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'][Math.floor(Date.now() / 120) % 10]} ${status}`) : null,
    h(Box, { borderStyle: 'round', borderColor: busy ? (theme === 'mono' ? undefined : TONE.off) : mode === 'think' ? T.warn : T.accent, paddingX: 1 },
      h(Text, { color: T.accent }, '› '),
      busy && pendingAsk.current ? (ed.text ? withCursor(ed) : h(Text, { color: KAI_COLORS.amber }, 'An agent is waiting for your answer'))
        : busy ? h(Text, { dimColor: true }, 'Kai is working…  (Ctrl+C stops)') : ed.text ? withCursor(ed) : h(Text, { dimColor: true }, mode === 'think' ? 'What should Kai think through?' : 'Message Kai, or type / for commands'),
      h(Box, { flexGrow: 1 }),
      chip),
    menu.length ? h(Box, { flexDirection: 'column', paddingX: 2 }, ...shown.map((c) => h(Box, { key: c.name },
      h(Box, { width: nameWidth, flexShrink: 0 }, h(Text, c === menu[pick] ? { color: T.accent, bold: true } : { dimColor: true, wrap: 'truncate-end' }, c.name)),
      h(Text, { dimColor: c !== menu[pick], wrap: 'truncate-end' }, c.hint))),
      menu.length > shown.length ? h(Text, { dimColor: true }, `  ${menu.length} matches · ↑↓ to see more`) : null) : null,
    !menu.length && mentionHits.length ? h(Box, { flexDirection: 'column', paddingX: 2 }, ...mentionHits.map((f) => h(Text, { key: f, dimColor: true, wrap: 'truncate-end' }, `@${f}`))) : null,
    menu.length || mentionHits.length ? null : footer);

  const panelView = panel
    ? h(Box, { flexDirection: 'column', borderStyle: 'round', borderColor: T.border, paddingX: 1, marginTop: 1, marginLeft: layout.panelBeside ? 1 : 0, width: layout.panelBeside ? layout.panelWidth : undefined, flexShrink: 0 },
        ...panelSections({ fuel, spent: spent.current, budget: budget.current, parts: board ? Object.values(board) : undefined, files: changed, model: model?.label ?? process.env.ELLERY_BRAIN?.trim() })
          .map((s, i) => h(Box, { key: i, flexDirection: 'column', marginTop: i ? 1 : 0 },
            h(Text, { bold: true, color: T.accent, wrap: 'truncate-end' }, s.title),
            ...s.lines.map((l, j) => h(Text, { key: j, dimColor: true, wrap: 'truncate-end' }, l)))))
    : null;

  const pickerView = picker
    ? h(Box, { flexDirection: 'column', borderStyle: 'round', borderColor: T.accent, paddingX: 1, marginTop: 1 },
        h(Text, { wrap: 'truncate-end' }, h(Text, { bold: true }, 'Kai thinks with'), h(Text, { dimColor: true }, '   ↑↓ choose · enter use · esc close')),
        ...picker.list.map((c, i) => h(Text, { key: c.id, wrap: 'truncate-end' },
          h(Text, i === picker.pick ? { color: T.accent, bold: true, inverse: !T.accent } : {}, `${i === picker.pick ? '›' : ' '} ${c.label}`),
          layout.narrow ? null : h(Text, { dimColor: true }, `  ${c.hint}`))))
    : null;

  const beside = panel && layout.panelBeside;
  const body = h(Box, { flexDirection: 'column', flexGrow: 1, flexShrink: 1 },
    current ? h(MessageView, { m: current }) : null,
    boardView,
    liveView,
    beside ? null : panelView,
    pickerView,
    prompt);

  return h(Box, { flexDirection: 'column', paddingX: 1 },
    h(Static as any, { items: done, children: (m: Msg) => h(MessageView, { key: m.id, m }) }),
    header,
    beside ? h(Box, { flexDirection: 'row' }, body, panelView) : body);
}

export async function runHome(repo?: string): Promise<void> {
  const app = render(h(Home, { repo }), { exitOnCtrlC: false });
  await app.waitUntilExit();
}
