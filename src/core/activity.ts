import type { KaizenEvent } from './types.js';

/**
 * What an agent is doing right now, in one word, read from its latest event. The office walks the
 * agent to the matching station and picks a face; the app and terminal show the verb. Every
 * harness names tools differently (Claude `Grep`, Codex `run rg …`, OpenCode `glob`), so this
 * reads the tool name and the command it runs.
 */
export type Activity = 'search' | 'read' | 'edit' | 'test' | 'run' | 'web' | 'think' | 'ask' | 'error' | 'done';

export const ACTIVITY_LABEL: Record<Activity, string> = {
  search: 'searching',
  read: 'reading',
  edit: 'writing code',
  test: 'running tests',
  run: 'running a command',
  web: 'looking it up online',
  think: 'thinking',
  ask: 'asking a question',
  error: 'stuck',
  done: 'done',
};

/** A tiny face per activity for one-line places (the terminal plan board, notifications). */
export const ACTIVITY_FACE: Record<Activity, string> = {
  search: '(⊙_⊙)⌕',
  read: '(・_・)▤',
  edit: '(•̀ᴗ•́)✎',
  test: '(•_•)⚗',
  run: '(•̀_•́)▶',
  web: '(°▽°)◍',
  think: '(・へ・)…',
  ask: '(・o・)?',
  error: '(×_×)!',
  done: '(^▽^)✓',
};

/** The terminal Kai's state for an activity, so the big face matches what the team is doing. */
export const ACTIVITY_KAI: Record<Activity, 'thinking' | 'focused' | 'calling' | 'proud' | 'sad' | 'surprised'> = {
  search: 'surprised', read: 'focused', edit: 'focused', test: 'focused', run: 'focused', web: 'thinking',
  think: 'thinking', ask: 'calling', error: 'sad', done: 'proud',
};

const TEST = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\b(?:pytest|jest|vitest|mocha|go test|cargo test|node --test|rspec|phpunit|tox|ctest|make test)\b/i;
const SEARCH_CMD = /^(?:rg|grep|ag|ack|find|fd|git grep|ls|tree|glob)\b/i;
const READ_CMD = /^(?:cat|head|tail|less|sed -n|bat|nl|wc|git (?:log|show|diff|blame|status))\b/i;
const SEARCH_TOOL = /^(?:grep|glob|search|find|codebase_search|file_search|list|ls|list_dir|lsp)\b/i;
const READ_TOOL = /^(?:read|view|open|cat|read_file|notebookread)\b/i;
const EDIT_TOOL = /^(?:edit|write|multiedit|notebookedit|apply_patch|patch|create|str_replace|replace|insert|edit_file|write_file)\b/i;
const WEB_TOOL = /^(?:web ?search|web ?fetch|fetch|browse|webfetch|websearch)\b|\bweb search\b/i;
const ASK_TOOL = /^(?:ask|askuserquestion|question)\b/i;

/** The activity one event shows, or undefined when the event says nothing about it (usage, plain state). */
export function activityOf(e: Pick<KaizenEvent, 'kind' | 'text' | 'state'>): Activity | undefined {
  if (e.kind === 'error') return 'error';
  if (e.kind === 'verify') return 'test';
  if (e.kind === 'result') return 'done';
  if (e.kind === 'log') return 'think';
  if (e.kind !== 'tool') return undefined;
  const text = (e.text ?? '').trim();
  // "Bash npm test", "run npm test", "shell: pytest -q": the command after the tool name decides.
  const cmd = text.replace(/^(?:bash|shell|run|exec|command|terminal|execute)[:\s]+/i, '').trim();
  const isCmd = cmd !== text;
  if (TEST.test(cmd)) return 'test';
  if (WEB_TOOL.test(text)) return 'web';
  if (ASK_TOOL.test(text)) return 'ask';
  if (isCmd) return SEARCH_CMD.test(cmd) ? 'search' : READ_CMD.test(cmd) ? 'read' : 'run';
  if (SEARCH_TOOL.test(text)) return 'search';
  if (READ_TOOL.test(text)) return 'read';
  if (EDIT_TOOL.test(text) || e.state === 'focused') return 'edit';
  // An MCP call ("server.tool") or anything unknown: the agent is working it out.
  return 'think';
}
