import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importContacts } from './import.js';
import { parseCsv } from './parse.js';

const db = (...list) => ({ contacts: new Map(list.map((c) => [c.email, c])), saves: 0, async save() { this.saves++; } });

test('quoted fields and line numbers', () => {
  assert.deepEqual(parseCsv('a,"b, ""c"""\n\nd , e\n'), [{ line: 1, fields: ['a', 'b, "c"'] }, { line: 3, fields: ['d', 'e'] }]);
});

test('adds good rows and reports bad ones', async () => {
  const d = db();
  const r = await importContacts('Email,Name,Phone\nANN@x.io,Ann,+1 (555) 010-2030\nbad,Bo,\n', d);
  assert.deepEqual(r, { added: 1, updated: 0, unchanged: 0, errors: [{ line: 3, fields: ['email'] }] });
  assert.deepEqual(d.contacts.get('ann@x.io'), { name: 'Ann', email: 'ann@x.io', phone: '+15550102030' });
});

test('a failed save changes nothing', async () => {
  const d = db();
  d.save = async () => { throw new Error('disk full'); };
  await assert.rejects(importContacts('name,email\nAnn,ann@x.io', d), /disk full/);
  assert.equal(d.contacts.size, 0);
});
