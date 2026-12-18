import { existsSync, readFileSync } from 'node:fs';
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { kaizenHome } from '../core/ledger.js';

/**
 * The prompt's line editor, kept free of Ink so it can be tested: a cursor that moves, the editing
 * keys people know from their shell and from other agent harnesses, history on ↑ and ↓, and a menu
 * of slash commands while the line starts with "/".
 */

export interface EditorState {
  text: string;
  /** Cursor position, 0..text.length. */
  cursor: number;
  /** Earlier lines, oldest first. */
  history: string[];
  /** Where ↑ has walked to in history; history.length means "the line being typed". */
  at: number;
  /** The line being typed before ↑ was pressed, restored by ↓. */
  draft: string;
  /** Selected row in the slash menu. */
  pick: number;
}

/** The subset of Ink's key object the editor reads. */
export interface Keys {
  leftArrow?: boolean; rightArrow?: boolean; upArrow?: boolean; downArrow?: boolean;
  return?: boolean; backspace?: boolean; delete?: boolean; escape?: boolean; tab?: boolean;
  ctrl?: boolean; meta?: boolean; shift?: boolean;
}

export type EditAction = { type: 'none' } | { type: 'submit'; line: string } | { type: 'toggle-mode' } | { type: 'interrupt' };

export interface SlashCommand { name: string; hint: string }

export function emptyEditor(history: string[] = []): EditorState {
  return { text: '', cursor: 0, history, at: history.length, draft: '', pick: 0 };
}

/** Slash commands that start with what is typed so far, while the line is only "/word". */
export function slashMatches(text: string, commands: SlashCommand[]): SlashCommand[] {
  if (!/^\/[\w.:-]*$/.test(text)) return [];
  const word = text.slice(1).toLowerCase();
  return commands.filter((c) => c.name.slice(1).toLowerCase().startsWith(word) && c.name !== text);
}

const set = (s: EditorState, text: string, cursor: number): EditorState => ({ ...s, text, cursor: Math.max(0, Math.min(cursor, text.length)), pick: 0 });

/** Start of the word before the cursor, for Ctrl+W and Alt+←. */
function wordStart(text: string, from: number): number {
  let i = from;
  while (i > 0 && text[i - 1] === ' ') i--;
  while (i > 0 && text[i - 1] !== ' ') i--;
  return i;
}
function wordEnd(text: string, from: number): number {
  let i = from;
  while (i < text.length && text[i] === ' ') i++;
  while (i < text.length && text[i] !== ' ') i++;
  return i;
}

/** The "@word" the cursor is in or just after, with where it starts; undefined when there is none. */
export function atWord(text: string, cursor: number): { start: number; word: string } | undefined {
  let i = cursor;
  while (i > 0 && !/\s/.test(text[i - 1]!)) i--;
  const word = text.slice(i, cursor);
  return word.startsWith('@') ? { start: i, word: word.slice(1) } : undefined;
}

/**
 * One key press. Returns the new state and what the prompt should do.
 * `complete` finishes an "@path" mention on Tab (the app passes the repo's files).
 */
export function edit(s: EditorState, ch: string, key: Keys, commands: SlashCommand[] = [], complete?: (word: string) => string | undefined): [EditorState, EditAction] {
  const none = { type: 'none' } as const;
  const menu = slashMatches(s.text, commands);
  const { text, cursor } = s;

  if (key.ctrl && ch === 'c') return [s, { type: 'interrupt' }];
  if (key.tab) {
    // Tab completes a slash command when the menu is open; otherwise it switches auto / think.
    if (menu.length) { const c = menu[Math.min(s.pick, menu.length - 1)]!; return [set(s, c.name + ' ', c.name.length + 1), none]; }
    // In an "@path" mention, Tab completes the path instead.
    const at = complete ? atWord(text, cursor) : undefined;
    if (at) {
      const full = complete!(at.word);
      if (full === undefined || full === at.word) return [s, none];
      return [set(s, text.slice(0, at.start + 1) + full + text.slice(cursor), at.start + 1 + full.length), none];
    }
    return [s, { type: 'toggle-mode' }];
  }
  if (key.return) {
    if (key.meta || key.shift) return [set(s, text.slice(0, cursor) + '\n' + text.slice(cursor), cursor + 1), none];
    // Enter on an open menu runs the highlighted command.
    const line = menu.length ? menu[Math.min(s.pick, menu.length - 1)]!.name : text;
    const history = line.trim() && s.history.at(-1) !== line ? [...s.history, line].slice(-500) : s.history;
    return [{ ...emptyEditor(history) }, { type: 'submit', line }];
  }
  if (key.upArrow) {
    if (menu.length) return [{ ...s, pick: (s.pick - 1 + menu.length) % menu.length }, none];
    if (text.includes('\n') && text.lastIndexOf('\n', cursor - 1) >= 0) return [moveLine(s, -1), none];
    if (s.at === 0) return [s, none];
    const at = s.at - 1;
    const line = s.history[at]!;
    return [{ ...s, at, text: line, cursor: line.length, draft: s.at === s.history.length ? text : s.draft, pick: 0 }, none];
  }
  if (key.downArrow) {
    if (menu.length) return [{ ...s, pick: (s.pick + 1) % menu.length }, none];
    if (text.includes('\n') && text.indexOf('\n', cursor) >= 0) return [moveLine(s, 1), none];
    if (s.at >= s.history.length) return [s, none];
    const at = s.at + 1;
    const line = at === s.history.length ? s.draft : s.history[at]!;
    return [{ ...s, at, text: line, cursor: line.length, pick: 0 }, none];
  }
  if (key.leftArrow) return [{ ...s, cursor: key.meta || key.ctrl ? wordStart(text, cursor) : Math.max(0, cursor - 1) }, none];
  if (key.rightArrow) return [{ ...s, cursor: key.meta || key.ctrl ? wordEnd(text, cursor) : Math.min(text.length, cursor + 1) }, none];
  if (key.escape) return [text ? set(s, '', 0) : s, none];
  // Terminals send Backspace as either code; both delete to the left, as people expect.
  if (key.backspace || key.delete) {
    if (key.meta) { const w = wordStart(text, cursor); return [set(s, text.slice(0, w) + text.slice(cursor), w), none]; }
    return [cursor ? set(s, text.slice(0, cursor - 1) + text.slice(cursor), cursor - 1) : s, none];
  }
  if (key.ctrl) {
    switch (ch) {
      case 'a': return [{ ...s, cursor: lineStart(text, cursor) }, none];
      case 'e': return [{ ...s, cursor: lineEnd(text, cursor) }, none];
      case 'b': return [{ ...s, cursor: Math.max(0, cursor - 1) }, none];
      case 'f': return [{ ...s, cursor: Math.min(text.length, cursor + 1) }, none];
      case 'u': return [set(s, text.slice(cursor), 0), none];
      case 'k': return [set(s, text.slice(0, cursor), cursor), none];
      case 'w': { const w = wordStart(text, cursor); return [set(s, text.slice(0, w) + text.slice(cursor), w), none]; }
      case 'd': return [cursor < text.length ? set(s, text.slice(0, cursor) + text.slice(cursor + 1), cursor) : s, none];
      default: return [s, none];
    }
  }
  if (key.meta && (ch === 'b' || ch === 'f')) return [{ ...s, cursor: ch === 'b' ? wordStart(text, cursor) : wordEnd(text, cursor) }, none];
  if (!ch || key.meta) return [s, none];
  return [set(s, text.slice(0, cursor) + ch + text.slice(cursor), cursor + ch.length), none];
}

function lineStart(text: string, cursor: number): number { return text.lastIndexOf('\n', cursor - 1) + 1; }
function lineEnd(text: string, cursor: number): number { const i = text.indexOf('\n', cursor); return i < 0 ? text.length : i; }
function moveLine(s: EditorState, dir: -1 | 1): EditorState {
  const { text, cursor } = s;
  const col = cursor - lineStart(text, cursor);
  const target = dir < 0 ? lineStart(text, cursor) - 1 : lineEnd(text, cursor) + 1;
  const start = lineStart(text, target);
  return { ...s, cursor: Math.min(start + col, lineEnd(text, start)) };
}

/** Prompt history across sessions: ~/.kaizen/history, one JSON string per line. */
export function historyFile(): string { return join(kaizenHome(), 'history'); }

export function loadHistory(file = historyFile()): string[] {
  if (!existsSync(file)) return [];
  try {
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-500).map((l) => { try { return JSON.parse(l) as string; } catch { return ''; } }).filter(Boolean);
  } catch { return []; }
}

export async function saveHistoryLine(line: string, file = historyFile()): Promise<void> {
  if (!line.trim()) return;
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, JSON.stringify(line) + '\n');
}
