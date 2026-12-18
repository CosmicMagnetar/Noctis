import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activityOf } from '../src/core/activity.js';

const tool = (text: string, state?: 'focused' | 'thinking') => activityOf({ kind: 'tool', text, state });

test('activity from Claude Code tool names', () => {
  assert.equal(tool('Grep useState'), 'search');
  assert.equal(tool('Glob src/**/*.ts'), 'search');
  assert.equal(tool('Read /repo/src/a.ts'), 'read');
  assert.equal(tool('Edit /repo/src/a.ts', 'focused'), 'edit');
  assert.equal(tool('Bash npm test'), 'test');
  assert.equal(tool('Bash rg -n foo src'), 'search');
  assert.equal(tool('Bash git diff'), 'read');
  assert.equal(tool('Bash npm run build'), 'run');
  assert.equal(tool('WebSearch ink react'), 'web');
});

test('activity from Codex and ACP events', () => {
  assert.equal(tool('run pytest -q', 'focused'), 'test');
  assert.equal(tool('run sed -n 1,40p a.py', 'focused'), 'read');
  assert.equal(tool('edit src/a.ts, src/b.ts', 'focused'), 'edit');
  assert.equal(tool('web search node test runner', 'thinking'), 'web');
  assert.equal(tool('write src/a.ts', 'focused'), 'edit');
  assert.equal(tool('github.search_issues', 'thinking'), 'think');
});

test('activity from non-tool events', () => {
  assert.equal(activityOf({ kind: 'log', text: 'Looking at the router' }), 'think');
  assert.equal(activityOf({ kind: 'verify', text: 'npm test' }), 'test');
  assert.equal(activityOf({ kind: 'error', text: 'boom' }), 'error');
  assert.equal(activityOf({ kind: 'usage' }), undefined);
});
