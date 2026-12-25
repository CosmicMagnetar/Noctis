import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isNewer, latestVersion, shouldTell, updateCheckDue } from '../src/core/updates.js';

const DAY = 24 * 60 * 60_000;
const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

test('a version is newer by number, not by letter', () => {
  assert.equal(isNewer('0.4.0', '0.3.2'), true);
  assert.equal(isNewer('v0.10.0', '0.9.9'), true);
  assert.equal(isNewer('1.0.0', '0.99.99'), true);
  for (const [candidate, current] of [['0.3.2', '0.3.2'], ['0.3.1', '0.3.2'], ['0.9.9', '0.10.0'], ['0.4.0-beta.1', '0.3.2'], ['latest', '0.3.2'], ['', '0.3.2'], ['0.4.0', 'dev']] as const) {
    assert.equal(isNewer(candidate, current), false, `${candidate} against ${current}`);
  }
});

test('only a finished release counts', async () => {
  assert.equal(await latestVersion(answer({ tag_name: 'v0.4.0', draft: false, prerelease: false })), '0.4.0');
  for (const body of [{ tag_name: 'v0.4.0', draft: true }, { tag_name: 'v0.4.0', prerelease: true }, { tag_name: 'nightly' }, { tag_name: 4 }, {}]) {
    await assert.rejects(latestVersion(answer(body)), /finished version/);
  }
  await assert.rejects(latestVersion(answer({}, 404)), /404/);
  await assert.rejects(latestVersion((async () => { throw new Error('offline'); }) as typeof fetch), /offline/);
});

test('the request says nothing about the person or the project', async () => {
  let asked: { url: string; init?: RequestInit } | undefined;
  await latestVersion((async (url: string, init?: RequestInit) => { asked = { url, init }; return new Response('{"tag_name":"v1.0.0"}'); }) as typeof fetch);
  assert.equal(asked!.url, 'https://api.github.com/repos/CosmicMagnetar/Noctis/releases/latest');
  assert.deepEqual(Object.keys(asked!.init!.headers!), ['accept', 'user-agent']);
  assert.equal(asked!.init!.body, undefined);
});

test('the app checks once a day, unless that is switched off', () => {
  const now = 1_800_000_000_000;
  assert.equal(updateCheckDue({}, now), true);
  assert.equal(updateCheckDue({ checkedAt: now - DAY + 1 }, now), false);
  assert.equal(updateCheckDue({ checkedAt: now - DAY }, now), true);
  assert.equal(updateCheckDue({ checkedAt: now + 5 * DAY }, now), true, 'the clock was set back');
  assert.equal(updateCheckDue({ auto: false }, now), false);
});

test('the app mentions a version once', () => {
  assert.equal(shouldTell('0.4.0', '0.3.2', {}), true);
  assert.equal(shouldTell('0.4.0', '0.3.2', { told: '0.4.0' }), false);
  assert.equal(shouldTell('0.5.0', '0.3.2', { told: '0.4.0' }), true);
  assert.equal(shouldTell('0.3.2', '0.3.2', {}), false);
  assert.equal(shouldTell('0.4.0', '0.3.2', { auto: false }), false);
});
