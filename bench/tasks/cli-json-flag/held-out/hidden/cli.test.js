import assert from 'node:assert/strict';
import { test } from 'node:test';
import { main } from '../cli.js';
const fs = { 'a.txt': 'x\ny', 'b.txt': 'z', 'e.txt': '' };
test('positions, empty, errors', () => {
  assert.deepEqual(JSON.parse(main(['b.txt', '--json'], fs)), { files: 1, lines: 1, largest: 'b.txt' });
  assert.deepEqual(JSON.parse(main(['--json'], fs)), { files: 0, lines: 0, largest: null });
  const out = main(['a.txt', '--json'], fs);
  assert.equal(out.split('\n').length, 1);
  assert.equal(main(['e.txt'], fs), '1 files, 0 lines, largest e.txt');
  assert.throws(() => main(['--json=false', 'a.txt'], fs), /--json/);
  assert.throws(() => main(['--json', '--json'], fs), /--json/);
});
