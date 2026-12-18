// After a build from a clone: say how to get `noctis` on PATH if it is not there yet.
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
if (process.env.CI || process.env.npm_command === 'test') process.exit(0);
let where = '';
try {
  where = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['noctis'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
} catch {}
if (!where) {
  console.log(`\nBuilt. To run \`noctis\` from anywhere, link it once:\n\n  npm link\n\nor run it from here: node ${join('dist', 'src', 'cli', 'main.js')}\n`);
}
