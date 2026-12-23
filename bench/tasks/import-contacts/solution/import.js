import { parseCsv } from './parse.js';
import { validate } from './validate.js';

/** db is { contacts: Map<email, { name, email, phone }>, save(): Promise<void> } */
export async function importContacts(text, db) {
  const [header, ...rows] = parseCsv(text);
  const names = (header?.fields ?? []).map((f) => f.trim().toLowerCase());
  const at = { name: names.indexOf('name'), email: names.indexOf('email'), phone: names.indexOf('phone') };
  for (const need of ['name', 'email']) if (at[need] < 0) throw new Error(`missing column: ${need}`);

  const errors = [];
  const valid = new Map();
  for (const { line, fields } of rows) {
    const pick = (i) => (i < 0 ? '' : fields[i] ?? '');
    const { value, errors: bad } = validate({ name: pick(at.name), email: pick(at.email), phone: pick(at.phone) });
    if (bad.length) errors.push({ line, fields: bad });
    else valid.set(value.email, value);
  }

  const before = new Map(db.contacts);
  const counts = { added: 0, updated: 0, unchanged: 0 };
  for (const value of valid.values()) {
    const old = before.get(value.email);
    const next = { ...old, ...value, phone: value.phone || (old?.phone ?? '') };
    if (old && old.name === next.name && (old.phone ?? '') === next.phone) {
      counts.unchanged++;
      continue;
    }
    counts[old ? 'updated' : 'added']++;
    db.contacts.set(value.email, next);
  }
  if (counts.added || counts.updated) {
    try {
      await db.save();
    } catch (err) {
      db.contacts.clear();
      for (const [k, v] of before) db.contacts.set(k, v);
      throw err;
    }
  }
  return { ...counts, errors };
}
