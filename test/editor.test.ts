import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { edit, emptyEditor, loadHistory, saveHistoryLine, slashMatches, type EditorState, type Keys } from '../src/cli/editor.js';

const CMDS = [{ name: '/help', hint: '' }, { name: '/doctor', hint: '' }, { name: '/drop', hint: '' }, { name: '/deep', hint: '' }];

function type(s: EditorState, ...steps: Array<string | [string, Keys]>): EditorState {
  for (const st of steps) s = typeof st === 'string' ? edit(s, st, {}, CMDS)[0] : edit(s, st[0], st[1], CMDS)[0];
  return s;
}

test('editor: the cursor moves and edits in place, with the keys people know from their shell', () => {
  let s = type(emptyEditor(), 'hello world');
  assert.equal(s.cursor, 11);
  s = type(s, ['a', { ctrl: true }], 'X');
  assert.equal(s.text, 'Xhello world');
  s = type(s, ['e', { ctrl: true }], ['w', { ctrl: true }]);
  assert.equal(s.text, 'Xhello ');
  s = type(s, ['', { leftArrow: true }], ['', { leftArrow: true }], ['', { backspace: true }]);
  assert.equal(s.text, 'Xhelo ');
  assert.equal(s.cursor, 4);
  s = type(s, ['u', { ctrl: true }]);
  assert.equal(s.text, 'o ');
  s = type(s, ['k', { ctrl: true }]);
  assert.equal(s.text, '');
  // Alt+Enter adds a line instead of sending.
  s = type(s, 'one', ['\r', { return: true, meta: true }], 'two');
  assert.equal(s.text, 'one\ntwo');
});

test('editor: Enter sends and remembers; ↑ and ↓ walk history and bring back the unsent line', () => {
  let [s, act] = edit(type(emptyEditor(['older']), 'first'), '\r', { return: true }, CMDS);
  assert.deepEqual(act, { type: 'submit', line: 'first' });
  assert.equal(s.text, '');
  assert.deepEqual(s.history, ['older', 'first']);
  s = type(s, 'draft', ['', { upArrow: true }]);
  assert.equal(s.text, 'first');
  s = type(s, ['', { upArrow: true }], ['', { upArrow: true }]);
  assert.equal(s.text, 'older');
  s = type(s, ['', { downArrow: true }], ['', { downArrow: true }]);
  assert.equal(s.text, 'draft');
});

test('editor: "/" opens a menu of commands; arrows pick, Tab completes, Enter runs, Tab otherwise switches mode', () => {
  assert.deepEqual(slashMatches('/d', CMDS).map((c) => c.name), ['/doctor', '/drop', '/deep']);
  assert.deepEqual(slashMatches('/help', CMDS), []);
  assert.deepEqual(slashMatches('/think about it', CMDS), []);
  let s = type(emptyEditor(), '/d', ['', { downArrow: true }]);
  assert.equal(s.pick, 1);
  const [done] = edit(s, '', { tab: true }, CMDS);
  assert.equal(done.text, '/drop ');
  const [, run] = edit(s, '\r', { return: true }, CMDS);
  assert.deepEqual(run, { type: 'submit', line: '/drop' });
  assert.deepEqual(edit(emptyEditor(), '', { tab: true }, CMDS)[1], { type: 'toggle-mode' });
});

test('editor: history is kept across sessions in one file, one line each, newlines included', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'ellery-hist-')), 'history');
  await saveHistoryLine('build a landing page', file);
  await saveHistoryLine('two\nlines', file);
  await saveHistoryLine('   ', file);
  assert.deepEqual(loadHistory(file), ['build a landing page', 'two\nlines']);
});
