export const MIGRATIONS = [
  { version: 1, up: (db) => { db.users = []; } },
  { version: 2, up: (db) => { for (const u of db.users) u.active = true; } },
];
export function migrate(db) {
  db.version ??= 0;
  for (const m of MIGRATIONS) {
    if (m.version > db.version) {
      m.up(db);
      db.version = m.version;
    }
  }
  return db;
}
