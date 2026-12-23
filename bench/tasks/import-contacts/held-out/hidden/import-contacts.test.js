import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importContacts } from '../import.js';
import { parseCsv } from '../parse.js';
import { validate } from '../validate.js';

const db = (...list) => ({ contacts: new Map(list.map((c) => [c.email, c])), saves: 0, async save() { this.saves++; } });
const ann = { name: 'Ann', email: 'ann@x.io', phone: '5550102030' };

test('CRLF, byte order mark, newlines inside quotes, untrimmed quoted fields', () => {
  assert.deepEqual(parseCsv('\uFEFFa,b\r\n"x\ny"," z "\r\nlast,1'), [
    { line: 1, fields: ['a', 'b'] }, { line: 2, fields: ['x\ny', ' z '] }, { line: 4, fields: ['last', '1'] },
  ]);
  assert.throws(() => parseCsv('a,b\nc,"never\nclosed'), (e) => e.line === 2);
});

test('validate lists every problem in order', () => {
  assert.deepEqual(validate({ name: '', email: 'a b@x.io', phone: '123' }).errors, ['name', 'email', 'phone']);
  assert.deepEqual(validate({ name: 'A', email: 'A@X.io' }), { value: { name: 'A', email: 'a@x.io', phone: '' }, errors: [] });
  assert.deepEqual(validate({ name: 'A', email: 'a@x', phone: '1234567890123456' }).errors, ['email', 'phone']);
});

test('columns in any order and case, unknown ones ignored, required ones checked first', async () => {
  const d = db();
  await importContacts('Age,NAME,eMail\n5,Ann,ann@x.io', d);
  assert.deepEqual(d.contacts.get('ann@x.io'), { name: 'Ann', email: 'ann@x.io', phone: '' });
  const e = db();
  await assert.rejects(importContacts('name,phone\nAnn,5550102030', e));
  assert.deepEqual([e.contacts.size, e.saves], [0, 0]);
});

test('the last valid row wins, in the first one\'s place, counted once', async () => {
  const d = db();
  const r = await importContacts('name,email\nAnn,ann@x.io\nBo,bo@x.io\nAnna,ANN@x.io\n,ann@x.io', d);
  assert.deepEqual(r, { added: 2, updated: 0, unchanged: 0, errors: [{ line: 5, fields: ['name'] }] });
  assert.deepEqual([...d.contacts.values()].map((c) => c.name), ['Anna', 'Bo']);
});

test('existing contacts: unchanged, updated, and a stored phone is kept', async () => {
  const d = db({ ...ann }, { name: 'Bo', email: 'bo@x.io', phone: '' });
  const r = await importContacts('name,email,phone\nAnn,ann@x.io,\nBob,bo@x.io,', d);
  assert.deepEqual(r, { added: 0, updated: 1, unchanged: 1, errors: [] });
  assert.equal(d.contacts.get('ann@x.io').phone, '5550102030');
  assert.equal(d.saves, 1);
});

test('nothing to save: save is not called', async () => {
  const d = db({ ...ann });
  await importContacts('name,email\nAnn,ann@x.io\nbad,bad', d);
  assert.equal(d.saves, 0);
});

test('a failed save restores changed contacts and their order', async () => {
  const d = db({ ...ann }, { name: 'Bo', email: 'bo@x.io', phone: '' });
  const before = structuredClone([...d.contacts]);
  d.save = async () => { throw new Error('disk full'); };
  await assert.rejects(importContacts('name,email\nZed,zed@x.io\nAnna,ann@x.io', d), /disk full/);
  assert.deepEqual([...d.contacts], before);
});
