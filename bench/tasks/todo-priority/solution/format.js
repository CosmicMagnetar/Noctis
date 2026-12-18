const MARK = { high: '! ', low: '· ' };
export function formatTodo(t) {
  return `${t.done ? '[x]' : '[ ]'} ${MARK[t.priority] ?? ''}${t.title}`;
}
