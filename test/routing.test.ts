import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { DEFAULT_PROFILES, mergeProfiles } from '../src/core/profiles.js';
import { classify, route, specialty, type FuelMap } from '../src/core/router.js';

test('specialty: reads what kind of work a request is, in plain words', () => {
  assert.equal(specialty('summarise this book for me'), 'long-context');
  assert.equal(specialty('read the whole codebase and tell me how auth works'), 'long-context');
  assert.equal(specialty('analyse my sales spreadsheet and make a chart'), 'data');
  assert.equal(specialty('build a landing page for my bakery'), 'ui');
  assert.equal(specialty('compare the three cheapest standing desks'), 'research');
  assert.equal(specialty('draft a cover letter for this job'), 'writing');
  assert.equal(specialty('every morning, send me the weather'), 'automation');
  assert.equal(specialty('log in to https://example.com and download my invoice'), 'browse');
  // Code words keep code work out of the writing and research lanes.
  assert.equal(specialty('write a function that parses dates'), undefined);
  assert.equal(specialty('fix the failing date test'), undefined);
});

test('route: the agent whose profile names the work goes first, even outside the defaults', () => {
  const agents = DEFAULT_PROFILES;
  const all = new Set(['claude', 'codex', 'opencode', 'gemini', 'hermes']);
  const long = route(classify('summarise this book'), all, DEFAULT_CONFIG, undefined, undefined, agents, undefined, 'long-context');
  assert.equal(long.harness, 'gemini');
  assert.match(long.why!, /long material/);
  assert.equal(route('implement', all, DEFAULT_CONFIG, undefined, undefined, agents, undefined, 'data').harness, 'codex');
  assert.equal(route('implement', all, DEFAULT_CONFIG, undefined, undefined, agents, undefined, 'ui').harness, 'claude');
  assert.equal(route('implement', all, DEFAULT_CONFIG, undefined, undefined, agents, undefined, 'automation').harness, 'hermes');
});

test('route: a specialist is skipped when out of usage, named by the person, or unknown', () => {
  const agents = DEFAULT_PROFILES;
  const all = new Set(['claude', 'codex', 'gemini']);
  const fuel: FuelMap = new Map([['gemini', { state: 'out' }]]);
  assert.notEqual(route('explain', all, DEFAULT_CONFIG, undefined, fuel, agents, undefined, 'long-context').harness, 'gemini');
  assert.equal(route('explain', all, DEFAULT_CONFIG, { harness: 'codex' }, undefined, agents, undefined, 'long-context').harness, 'codex');
  // No tag: the defaults decide, as before.
  assert.equal(route('implement', all, DEFAULT_CONFIG, undefined, undefined, agents).harness, 'claude');
  // Nobody claims the work: the defaults decide.
  const none = mergeProfiles(agents, { gemini: { goodAt: [] } });
  assert.notEqual(route('explain', all, DEFAULT_CONFIG, undefined, undefined, none, undefined, 'long-context').harness, 'gemini');
});

test('route: the person can make any agent the specialist in their profiles file', () => {
  const agents = mergeProfiles(DEFAULT_PROFILES, { 'my-writer': { goodAt: ['writing'] } }, { claude: { goodAt: ['ui'] } });
  const p = route('implement', new Set(['claude', 'codex', 'my-writer']), DEFAULT_CONFIG, undefined, undefined, agents, undefined, 'writing');
  assert.equal(p.harness, 'my-writer');
});

test('classify: small text fixes are mechanical, and building error handling is not debugging', () => {
  assert.equal(classify('fix a typo in the README'), 'mechanical');
  assert.equal(classify('correct the spelling in the footer'), 'mechanical');
  assert.equal(classify('fix the crash caused by a typo in config.ts'), 'debug');
  assert.equal(classify('Add error handling to upload'), 'implement');
  assert.equal(classify('fix the error handling in upload'), 'debug');
  assert.equal(classify('add a comment box to the post page'), 'implement');
  assert.equal(classify('add a comment to the parser'), 'mechanical');
});
