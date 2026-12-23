/** Applies one edit to a Map of notes. A removed note stays in it as null, so nothing can bring it back. */
export function applyEdit(notes, { type, id, field, value }) {
  const note = notes.get(id);
  if (note === null) return false;
  if (type === 'remove') {
    notes.set(id, null);
    return true;
  }
  const fields = new Map(Object.entries(note ?? {}));
  const old = fields.get(field);
  fields.set(field, type === 'add' ? (typeof old === 'number' ? old : 0) + value : value);
  notes.set(id, Object.fromEntries(fields));
  return true;
}
/** What people see: every note that is not removed. */
export const visible = (notes) => structuredClone(Object.fromEntries([...notes].filter(([, note]) => note !== null)));
