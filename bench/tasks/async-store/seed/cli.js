import { closeEmpty, deposit, open, transfer } from './accounts.js';
import { report, total } from './report.js';

/** Runs one command line and returns what to print. Errors become "error: ..." text. */
export function run(store, line) {
  const [command, ...args] = line.split(' ');
  try {
    switch (command) {
      case 'open': return `opened for ${open(store, args[0], args[1]).owner}`;
      case 'deposit': deposit(store, args[0], Number(args[1])); return 'ok';
      case 'transfer': transfer(store, args[0], args[1], Number(args[2])); return 'ok';
      case 'close-empty': return closeEmpty(store).join(',') || 'none';
      case 'report': return report(store);
      case 'total': return String(total(store));
      default: return `error: unknown command ${command}`;
    }
  } catch (err) {
    return `error: ${err.message}`;
  }
}
