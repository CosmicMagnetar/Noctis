import { basename } from 'node:path';
import { inspectFolder, setUpFolder, type Skipped } from './first-save.js';

export interface Question { message: string; detail: string; buttons: string[] }
export interface FolderDialogs {
  /** Show a question; the index of the button pressed. The last button is always Cancel. */
  ask(q: Question): Promise<number>;
  choose(): Promise<string | undefined>;
  /** Open the system's way to get Git. */
  getGit(): Promise<void>;
}

const count = (n: number, one: string) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;

/** What stays out of the first save, by name, short enough for a dialog. */
export function leftOut(skipped: Skipped[]): string {
  const why = { secret: 'may hold passwords or keys', large: 'over 50 MB', rebuildable: 'made again by your tools' };
  return (['secret', 'large', 'rebuildable'] as const).flatMap((kind) => {
    const names = skipped.filter((s) => s.why === kind).map((s) => s.path);
    if (!names.length) return [];
    return [`${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''} (${why[kind]})`];
  }).join('\n');
}

function gitQuestion(platform: NodeJS.Platform): Question {
  const lead = 'Noctis uses Git, a free tool, to keep a copy of your work so any change can be undone.';
  if (platform === 'darwin') return { message: 'Noctis needs Git', detail: `${lead} Apple provides it: press Install Git, follow Apple's window, then press Check again.`, buttons: ['Install Git', 'Check again', 'Cancel'] };
  if (platform === 'win32') return { message: 'Noctis needs Git', detail: `${lead} Press Get Git and run the installer. Then quit Noctis and open it again.`, buttons: ['Get Git', 'Check again', 'Cancel'] };
  return { message: 'Noctis needs Git', detail: `${lead} Install the package named "git" with your system's software app, then press Check again.`, buttons: ['Check again', 'Cancel'] };
}

/** Take a chosen folder to a project agents can work in, asking before anything is written. Undefined when the person stops. */
export async function prepareFolder(folder: string, ui: FolderDialogs, platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
  let at: string | undefined = folder;
  while (at) {
    const look = await inspectFolder(at);
    if (look.state === 'ready') return look.root;
    if (look.state === 'no-git') {
      const q = gitQuestion(platform);
      const pressed = q.buttons[await ui.ask(q)];
      if (pressed === 'Install Git' || pressed === 'Get Git') await ui.getGit();
      else if (pressed !== 'Check again') return undefined;
      continue;
    }
    if (look.state === 'refused') {
      if (await ui.ask({ message: 'Noctis cannot use that folder', detail: look.reason, buttons: ['Choose another folder', 'Cancel'] }) !== 0) return undefined;
      at = await ui.choose();
      continue;
    }
    const out = leftOut(look.skipped);
    const pressed = await ui.ask({
      message: `Set up "${basename(look.root)}"?`,
      detail: `Noctis will save a first version of ${count(look.files, 'file')} in this folder, so any change an agent makes can be undone. It stays on this computer.${out ? `\n\nLeft out of the save and listed in a file named .gitignore:\n${out}` : '\n\nIt also adds a small file named .gitignore, which keeps private files out.'}`,
      buttons: ['Set up this folder', 'Choose another folder', 'Cancel'],
    });
    if (pressed === 1) at = await ui.choose();
    else if (pressed !== 0) return undefined;
    else {
      try {
        return await setUpFolder(at);
      } catch (err) {
        if (await ui.ask({ message: 'The folder was not set up', detail: `${(err as Error).message}\n\nYour files are as they were.`, buttons: ['Choose another folder', 'Cancel'] }) !== 0) return undefined;
        at = await ui.choose();
      }
    }
  }
  return undefined;
}
