import { readUsers } from './api.js';
export async function summary(ids) {
  const users = await readUsers(ids);
  return `${users.length} users: ${users.map((u) => u.name).join(', ')}`;
}
