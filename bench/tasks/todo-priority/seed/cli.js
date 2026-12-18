import { formatTodo } from './format.js';
export function runCli(store, argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'add') return formatTodo(store.add(rest[0]));
  if (cmd === 'list') return store.list().map(formatTodo).join('\n');
  throw new Error(`unknown command ${cmd}`);
}
