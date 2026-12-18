export function createUser(db, username) {
  const user = { id: db.users.length + 1, username, active: true };
  db.users.push(user);
  return user;
}
