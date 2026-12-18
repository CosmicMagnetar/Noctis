const USERS = { 1: 'Ada', 2: 'Linus' };
export function getUser(id) {
  return USERS[id] ?? null;
}
