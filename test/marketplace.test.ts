import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { installPlugin, marketplace, localMarketplace } from '../src/daemon/marketplace.js';

const listing = JSON.stringify({
  available: [
    { pluginId: 'git@official', description: 'Git tools', source: 'secret' },
    { pluginId: 'safe@official', installPolicy: 'AVAILABLE' },
    { pluginId: 'disabled@official', installPolicy: 'NOT_AVAILABLE' },
    { pluginId: '--flag@official' },
  ],
  installed: [{ id: 'git@official', installPath: 'private' }, { pluginId: 'git@official' }],
});

test('native marketplaces expose only public metadata and use provider-specific commands', async () => {
  for (const provider of ['claude', 'codex']) {
    const calls: string[][] = [];
    const run = async (cmd: string, args: string[]) => { calls.push([cmd, ...args]); return listing; };
    assert.deepEqual(await marketplace(provider, run), [
      { id: 'git@official', name: 'git', marketplace: 'official', description: 'Git tools', installed: true },
      { id: 'safe@official', name: 'safe', marketplace: 'official', description: '', installed: false },
    ]);
    const list = [provider,'plugin','list','--json','--available'];
    await installPlugin({ provider, id: 'safe@official', confirm: true }, run);
    assert.deepEqual(calls, [list, list, [provider,'plugin',provider === 'claude' ? 'install' : 'add','safe@official']]);
  }
});

test('only explicitly confirmed plugins from the current provider list are installable', async () => {
  const run = async (_cmd: string, args: string[]) => { assert.equal(args[1], 'list'); return listing; };
  const valid = { provider: 'codex', id: 'safe@official', confirm: true };
  for (const change of [{ confirm: 'true' }, { provider: 'sh' }, { id: '--flag@official' }, { id: 'disabled@official' }, { id: 'other@official' }]) {
    await assert.rejects(installPlugin({ ...valid, ...change }, run));
  }
  await installPlugin({ ...valid, id: 'git@official' }, run);
});

test('plugin administration rejects remote or proxied requests', () => {
  const request = (remoteAddress: string, headers = {}) => ({socket:{remoteAddress},headers:{host:'localhost:4317',...headers}} as IncomingMessage);
  assert.ok(localMarketplace(request('127.0.0.1')));
  assert.ok(!localMarketplace(request('192.168.1.1')));
  for (const headers of [{origin:'https://example.org'}, {host:'example.org'}, {'x-forwarded-for':'10.1.1.1'}]) {
    assert.ok(!localMarketplace(request('::1', headers)));
  }
});
