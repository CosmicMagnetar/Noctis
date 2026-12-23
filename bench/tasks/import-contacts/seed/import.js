import { parseCsv } from './parse.js';
import { validate } from './validate.js';

/** db is { contacts: Map<email, { name, email, phone }>, save(): Promise<void> } */
export async function importContacts(text, db) {
  const [, ...rows] = parseCsv(text);
  for (const { fields } of rows) {
    const { value } = validate({ name: fields[0], email: fields[1], phone: fields[2] });
    db.contacts.set(value.email, value);
  }
  await db.save();
  return { added: rows.length, updated: 0, unchanged: 0, errors: [] };
}
