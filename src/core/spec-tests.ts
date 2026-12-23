import { randomBytes } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import type { Backend } from './chat.js';
import { capture } from './exec.js';
import type { VerifyResult } from './types.js';
import { runVerify } from './verify.js';

/**
 * Tests written from the request, by a model that never saw the solution. They run once against the
 * finished work and are then removed. A failure is evidence for the reviewer and never a verdict:
 * the model that wrote a test can misread the request as easily as the one that wrote the code.
 */
export interface SpecRunner {
  /** Folder the test file goes in, relative to the repo: next to an existing test, so imports look alike. */
  dir: string;
  ext: string;
  framework: string;
  command(file: string): string;
  /** An existing test the writer copies the style and imports from. */
  example?: string;
}

const TEST_FILE = /(^|\/)([^/]+\.(test|spec)\.[cm]?[jt]sx?|test_[^/]+\.py|[^/]+_test\.py)$/;
/** One shell word. cmd.exe knows only double quotes, and a Windows file name cannot contain one. */
export const quote = (s: string, platform = process.platform) => (platform === 'win32' ? `"${s}"` : `'${s.replace(/'/g, `'\\''`)}'`);

/** How to run one extra test file here; undefined when that is not clear, and then this step is left out. */
export function specRunner(files: string[], pkg: { type?: string; scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | undefined, verify = ''): SpecRunner | undefined {
  const tests = files.filter((f) => TEST_FILE.test(f) && !f.includes('node_modules/')).sort((a, b) => a.length - b.length);
  const js = tests.find((f) => /\.[cm]?[jt]sx?$/.test(f));
  const at = (f: string | undefined) => (f && dirname(f) !== '.' ? dirname(f) : '');
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  for (const framework of ['vitest', 'jest']) {
    if (js && deps[framework]) return { framework, dir: at(js), ext: extname(js), example: js, command: (f) => `npx --no-install ${framework} ${framework === 'vitest' ? 'run ' : ''}${quote(f)}` };
  }
  const says = `${verify} ${Object.values(pkg?.scripts ?? {}).join(' ')}`;
  // Node's own runner, on plain JavaScript only: TypeScript would need this project's build first.
  if (/\bnode\b[^&|;]*--test\b/.test(says) && (!js || /js$/.test(extname(js)))) {
    return { framework: 'node:test with node:assert/strict', dir: at(js), ext: js ? extname(js) : pkg?.type === 'module' ? '.js' : '.mjs', ...(js ? { example: js } : {}), command: (f) => `node --test ${quote(f)}` };
  }
  const py = tests.find((f) => f.endsWith('.py'));
  if (py && /pytest/.test(verify)) return { framework: 'pytest', dir: at(py), ext: '.py', example: py, command: (f) => `python -m pytest -q ${quote(f)}` };
  return undefined;
}

export const SPEC_SYSTEM = `You write acceptance tests for a change that another developer is making right now. You see the request and the code as it was BEFORE the change. You will never see their solution.
Test only what the request states: its rules, limits, edge cases and error cases, through the exported names and signatures it names. Prefer the requirements that are easy to overlook. Never test internals, wording the request does not give, or anything you had to guess.
Write one self-contained test file, at most 12 short tests, each named after the requirement it checks. No network, no new packages, no waiting longer than a second.
Answer with one fenced code block that holds the whole file, and nothing else. If the request gives nothing that such tests could check, answer NONE.`;

export interface SpecTests { code: string; runner: SpecRunner }

const git = async (repo: string, ...args: string[]) => {
  const r = await capture('git', args, { cwd: repo });
  return r.code === 0 ? r.stdout : '';
};

/** Source the writer needs: files the part or the request names first, then small ones, within `max` characters. */
async function sources(repo: string, ref: string, files: string[], wanted: string[], max = 16_000): Promise<string> {
  const named = (f: string) => wanted.some((w) => f === w.replace(/^\.\//, '') || f.endsWith(`/${w}`));
  const code = files.filter((f) => /\.([cm]?[jt]sx?|py)$/.test(f) && !TEST_FILE.test(f));
  const order = [...code.filter(named), ...(code.length <= 12 ? code.filter((f) => !named(f)) : [])];
  let out = '';
  for (const f of order.slice(0, 12)) {
    const text = await git(repo, 'show', `${ref}:${f}`);
    if (text && out.length + text.length <= max) out += `--- ${f}\n${text}\n`;
  }
  return out;
}

export async function writeSpecTests(writer: Backend, input: { repo: string; ref: string; task: string; files?: string[]; verify?: string }, signal?: AbortSignal): Promise<SpecTests | undefined> {
  try {
    const files = (await git(input.repo, 'ls-tree', '-r', '--name-only', input.ref)).split('\n').filter(Boolean);
    const manifest = files.includes('package.json') ? await git(input.repo, 'show', `${input.ref}:package.json`) : '';
    const runner = specRunner(files, manifest ? JSON.parse(manifest) : undefined, input.verify);
    if (!runner) return undefined;
    const named = [...(input.files ?? []), ...(input.task.match(/[\w./-]+\.(?:[cm]?[jt]sx?|py)\b/g) ?? [])];
    const code = await sources(input.repo, input.ref, files, named);
    if (!code) return undefined;
    const example = runner.example ? (await git(input.repo, 'show', `${input.ref}:${runner.example}`)).slice(0, 5000) : '';
    const prompt = `Request:\n${input.task.slice(0, 5000)}\n\nTest framework: ${runner.framework}. Your file will be saved in ${runner.dir ? `the folder ${runner.dir}/` : "the repository's root"}, so import from there.\n\nCode before the change:\n${code}${example ? `\nAn existing test, for style and imports (${runner.example}):\n${example}` : ''}`;
    const raw = await writer.ask(prompt, { system: SPEC_SYSTEM, tier: 'strong', light: true, ...(signal ? { signal } : {}) });
    const body = raw.match(/```[\w-]*\n([\s\S]*?)\n```/)?.[1];
    return body && /\b(test|it|def test_\w*)\s*\(/.test(body) ? { code: body, runner } : undefined;
  } catch {
    return undefined; // an extra check: work is never held up because it could not be written
  }
}

/** Run them in the finished checkout and leave nothing behind. */
export async function runSpecTests(cwd: string, spec: SpecTests, timeoutMs = 60_000): Promise<VerifyResult> {
  const id = randomBytes(4).toString('hex');
  const name = spec.runner.ext === '.py' ? `test_noctis_${id}.py` : `noctis-${id}.test${spec.runner.ext}`;
  const file = join(spec.runner.dir, name);
  try {
    await writeFile(join(cwd, file), spec.code);
    return await runVerify(spec.runner.command(file), cwd, timeoutMs);
  } finally {
    await rm(join(cwd, file), { force: true });
  }
}
