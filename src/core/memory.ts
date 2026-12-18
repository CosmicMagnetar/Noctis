import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kaizenDir } from './config.js';

/**
 * The manager's own understanding of a project, in .kaizen/project.md. It is what lets Ellery
 * "know the project" whichever harness does the work. Seeded from the repo without any model
 * call, then grown by facts the manager chooses to remember. Kept small: it is read every turn.
 */
export const MEMORY_LIMIT = 3000;
const NOTES_HEADER = '## Remembered';

export function memoryFile(repo: string): string {
  return join(kaizenDir(repo), 'project.md');
}

async function read(file: string): Promise<string> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return '';
  }
}

/** Cheap facts any agent would otherwise spend tokens rediscovering. */
export async function seedMemory(repo: string): Promise<string> {
  const name = repo.split('/').pop() ?? 'project';
  const lines = [`# ${name}`, ''];
  const pkg = await read(join(repo, 'package.json'));
  if (pkg) {
    try {
      const p = JSON.parse(pkg) as { name?: string; description?: string; scripts?: Record<string, string>; dependencies?: Record<string, string> };
      if (p.description) lines.push(p.description);
      if (p.scripts) lines.push(`Scripts: ${Object.keys(p.scripts).slice(0, 12).join(', ')}`);
      if (p.dependencies) lines.push(`Main dependencies: ${Object.keys(p.dependencies).slice(0, 12).join(', ')}`);
    } catch {
      // not JSON
    }
  }
  const markers: Array<[string, string]> = [['Cargo.toml', 'Rust'], ['go.mod', 'Go'], ['pyproject.toml', 'Python'], ['tsconfig.json', 'TypeScript'], ['Package.swift', 'Swift'], ['pom.xml', 'Java']];
  const stack = markers.filter(([f]) => existsSync(join(repo, f))).map(([, s]) => s);
  if (stack.length) lines.push(`Stack: ${stack.join(', ')}`);
  try {
    const top = (await readdir(repo, { withFileTypes: true })).filter((e) => !e.name.startsWith('.') && e.name !== 'node_modules').map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
    lines.push(`Top level: ${top.slice(0, 25).join(' ')}`);
  } catch {
    // unreadable
  }
  const readme = (await read(join(repo, 'README.md'))).split('\n').filter((l) => l.trim() && !l.startsWith('#') && !l.startsWith('!') && !l.startsWith('<')).slice(0, 3).join(' ');
  if (readme) lines.push(`README: ${readme.slice(0, 400)}`);
  lines.push('', NOTES_HEADER, '');
  return lines.join('\n');
}

export async function loadMemory(repo?: string): Promise<string> {
  if (!repo) return '';
  const file = memoryFile(repo);
  if (!existsSync(file)) {
    const seeded = await seedMemory(repo);
    await mkdir(kaizenDir(repo), { recursive: true });
    await writeFile(file, seeded);
    return seeded;
  }
  return (await read(file)).slice(0, MEMORY_LIMIT);
}

/**
 * Add facts as bullets under "Remembered", skipping ones already there. When the file grows past
 * the limit, the oldest remembered bullets go first; the seeded header stays.
 */
export function mergeNotes(current: string, notes: string[]): string {
  const clean = notes.map((n) => n.replace(/\s+/g, ' ').trim()).filter((n) => n.length > 3 && n.length < 300);
  let doc = current.includes(NOTES_HEADER) ? current : `${current.trimEnd()}\n\n${NOTES_HEADER}\n`;
  const have = new Set(doc.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2).toLowerCase()));
  for (const n of clean) if (!have.has(n.toLowerCase())) doc = `${doc.trimEnd()}\n- ${n}`, have.add(n.toLowerCase());
  while (doc.length > MEMORY_LIMIT) {
    const [head, tail = ''] = doc.split(NOTES_HEADER);
    const bullets = tail.split('\n').filter((l) => l.startsWith('- '));
    if (!bullets.length) return doc.slice(0, MEMORY_LIMIT);
    bullets.shift();
    doc = `${head}${NOTES_HEADER}\n${bullets.join('\n')}`;
  }
  return doc.trimEnd() + '\n';
}

/** Drop remembered bullets that contain any of these phrases (case-insensitive). The seeded header stays. */
export function forgetNotes(current: string, phrases: string[]): string {
  const keys = phrases.map((p) => p.replace(/^[-\s"']+|["'\s]+$/g, '').toLowerCase()).filter((p) => p.length > 3);
  if (!keys.length || !current.includes(NOTES_HEADER)) return current;
  const [head, tail = ''] = current.split(NOTES_HEADER);
  const kept = tail.split('\n').filter((l) => !(l.startsWith('- ') && keys.some((k) => l.toLowerCase().includes(k))));
  return `${head}${NOTES_HEADER}${kept.join('\n')}`.trimEnd() + '\n';
}

export async function remember(repo: string | undefined, notes: string[] | undefined, forget?: string[]): Promise<void> {
  if (!repo || (!notes?.length && !forget?.length)) return;
  let next = await loadMemory(repo);
  if (forget?.length) next = forgetNotes(next, forget);
  if (notes?.length) next = mergeNotes(next, notes);
  await writeFile(memoryFile(repo), next);
}
