export function formatTodo(t) {
  return `${t.done ? '[x]' : '[ ]'} ${t.title}`;
}
