// Reminders for a pull request: guides in .agents/skills whose code changed while they did not, and a
// branch name that does not say what it is for. It prints GitHub warnings and never fails.
// Run: node scripts/context-check.mjs [base] [branch name]
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

const [base = 'origin/dev', branch = ''] = process.argv.slice(2);
const changed = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], { encoding: 'utf8' }).split('\n').filter(Boolean);
const warnings = [];

for (const guide of readdirSync('.agents/skills')) {
  const dir = `.agents/skills/${guide}/`;
  const paths = readFileSync(`${dir}SKILL.md`, 'utf8').match(/^paths: (.+)$/m)?.[1].split(', ') ?? [];
  const covered = changed.filter((f) => paths.some((p) => (p.endsWith('/**') ? f.startsWith(p.slice(0, -2)) : f === p)));
  if (covered.length && !changed.some((f) => f.startsWith(dir))) {
    warnings.push(`${guide}: ${covered.slice(0, 3).join(', ')}${covered.length > 3 ? ` and ${covered.length - 3} more` : ''} changed. Is ${dir}SKILL.md still right, and is there a new case worth adding?`);
  }
}
if (branch && branch !== 'dev' && !/^(feature|fix|docs|chore)\/[a-z0-9]+(-[a-z0-9]+)*$/.test(branch)) {
  warnings.push(`The branch name does not say what it is for. Use feature/, fix/, docs/ or chore/ and a few plain words (see AGENTS.md).`);
}
for (const w of warnings) console.log(process.env.GITHUB_ACTIONS ? `::warning::${w}` : `- ${w}`);
if (!warnings.length) console.log('Contexts and branch name look fine.');
