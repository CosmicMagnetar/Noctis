const norm = (e) => String(e ?? '').trim().toLowerCase();
export function findByEmail(db, email) {
  const e = norm(email);
  return db.users.find((u) => u.email === e) ?? null;
}
export function createUser(db, username, email) {
  const e = norm(email);
  if (!e.includes('@')) throw new Error(`Not an email: ${email}`);
  if (findByEmail(db, e)) throw new Error(`Email already used: ${e}`);
  const user = { id: db.users.length + 1, username, active: true, email: e };
  db.users.push(user);
  return user;
}
