import { getUser } from './users.js';
export function greet(id) {
  const name = getUser(id);
  return name ? `Hello, ${name}` : 'Who are you?';
}
