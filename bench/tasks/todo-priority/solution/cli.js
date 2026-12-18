import { formatTodo } from './format.js';
export function runCli(store, argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'add') {
    const i = rest.indexOf('--priority');
    const priority = i >= 0 ? rest[i + 1] : undefined;
    return formatTodo(store.add(rest[0], priority));
  }
  if (cmd === 'list') return store.list().map(formatTodo).join('\n');
  throw new Error(`unknown command ${cmd}`);
}
