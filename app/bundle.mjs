// Copy the built Noctis core into app/kaizen so the Mac app is self-contained.
// The server path has no runtime dependencies (no Ink or React), so nothing else is needed.
import { execSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const out = join(import.meta.dirname, 'kaizen');
execSync('npm run build', { cwd: root, stdio: 'inherit' });
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, 'dist', 'src'), join(out, 'dist', 'src'), { recursive: true });
cpSync(join(root, 'assets', 'codex-pet'), join(out, 'assets', 'codex-pet'), { recursive: true });
cpSync(join(root, 'assets', 'kai-sheet.png'), join(out, 'assets', 'kai-sheet.png'));
cpSync(join(root, 'skills'), join(out, 'skills'), { recursive: true });
cpSync(join(root, 'mods'), join(out, 'mods'), { recursive: true });
cpSync(join(root, 'ui'), join(out, 'ui'), { recursive: true });
cpSync(join(root, 'package.json'), join(out, 'package.json'));
console.log('Bundled Noctis core into app/kaizen');
