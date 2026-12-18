const ROWS = { 1: { id: 1, name: 'Ada' }, 2: { id: 2, name: 'Lin' } };
export function fetchRow(id, cb) {
  setImmediate(() => (ROWS[id] ? cb(null, { ...ROWS[id] }) : cb(new Error(`no user ${id}`))));
}
