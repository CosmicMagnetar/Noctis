import { fetchRow } from './db.js';
export function readUser(id) {
  return new Promise((resolve, reject) => fetchRow(id, (err, row) => (err ? reject(err) : resolve(row))));
}
export async function readUsers(ids) {
  const out = [];
  for (const id of ids) out.push(await readUser(id));
  return out;
}
