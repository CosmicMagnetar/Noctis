import { existsSync } from 'node:fs';
import { cp, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The packaged assets/ folder, found from either src/ or dist/src/. */
export function assetsDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++) {
    if (existsSync(join(dir, 'assets', 'codex-pet', 'kai', 'pet.json'))) return join(dir, 'assets');
    dir = dirname(dir);
  }
  throw new Error('Noctis assets not found next to the package.');
}

/**
 * Copy Kai into Codex's pets folder ($CODEX_HOME/pets/kai). Codex reads pet.json +
 * spritesheet.webp (1536x1872, 8 columns x 9 rows of 192x208 cells).
 */
export async function installPet(opts: { codexHome?: string; force?: boolean } = {}): Promise<{ dir: string }> {
  const home = opts.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), '.codex');
  const dest = join(home, 'pets', 'kai');
  if (existsSync(dest) && !opts.force) {
    const current = JSON.parse(await readFile(join(dest, 'pet.json'), 'utf8')) as { id?: string };
    if (current.id !== 'kai') throw new Error(`${dest} holds another pet. Re-run with --force to replace it.`);
  }
  await mkdir(dest, { recursive: true });
  await cp(join(assetsDir(), 'codex-pet', 'kai'), dest, { recursive: true });
  return { dir: dest };
}
