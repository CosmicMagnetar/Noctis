import { closeEmpty, deposit, open, transfer } from './accounts.js';
import { report, total } from './report.js';

/** Runs one command line and returns what to print. Errors become "error: ..." text. */
export async function run(store, line) {
  const [command, ...args] = line.split(' ');
  try {
    switch (command) {
      case 'open': return `opened for ${(await open(store, args[0], args[1])).owner}`;
      case 'deposit': await deposit(store, args[0], Number(args[1])); return 'ok';
      case 'transfer': await transfer(store, args[0], args[1], Number(args[2])); return 'ok';
      case 'close-empty': return (await closeEmpty(store)).join(',') || 'none';
      case 'report': return await report(store);
      case 'total': return String(await total(store));
      default: return `error: unknown command ${command}`;
    }
  } catch (err) {
    return `error: ${err.message}`;
  }
}
