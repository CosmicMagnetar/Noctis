#!/usr/bin/env bash
# Noctis setup for macOS: a lean, token-efficient agent setup.
#
#   ./setup/install.sh            do it
#   ./setup/install.sh --dry-run  show what would change, change nothing
#
# What it installs, and why (sources in docs/research/):
#   1. Noctis CLI (`noctis`), linked globally from this folder.
#   2. 8 skills, shared by Claude Code, Codex, OpenCode and Hermes: Noctis's 4 plus 4 low-cost
#      skills from Everything Claude Code. Skills load only when used; no always-on rules.
#   3. Two output caps in ~/.claude/settings.json, so one noisy test run can't flood the context.
#   4. RTK, which compresses shell output (tests, git, builds) before the model sees it.
#      Hook-only mode: it adds nothing to your always-loaded instructions.
#   5. Kai as a Codex pet.
#   6. The Noctis Mac app (Noctis.dmg), built on this Mac. Skip with --no-app.
# Every file it changes is backed up first. Nothing here reads, stores or moves your logins.

set -euo pipefail
DRY=0; APP=1
for a in "$@"; do case "$a" in --dry-run) DRY=1;; --no-app) APP=0;; esac; done
ask() { [[ $DRY == 1 || ! -t 0 ]] && return 1; read -r -p "  $1 [y/N] " r; [[ "$r" =~ ^[Yy] ]]; }
HERE="$(cd "$(dirname "$0")/.." && pwd)"
STAMP="$(date +%Y%m%d-%H%M%S)"
blue=$'\033[38;2;74;123;255m'; dim=$'\033[2m'; bold=$'\033[1m'; amber=$'\033[38;2;255;193;77m'; off=$'\033[0m'

say()  { printf "\n${blue}${bold}%s${off}\n" "$1"; }
note() { printf "  ${dim}%s${off}\n" "$1"; }
warn() { printf "  ${amber}%s${off}\n" "$1"; }
run()  { printf "  \$ %s\n" "$*"; [[ $DRY == 1 ]] || "$@"; }
backup() { [[ -f "$1" ]] && run cp "$1" "$1.kaizen-backup-$STAMP" || true; }

say "Checking what you have"
command -v node >/dev/null || { warn "Node.js 22.5+ is required: brew install node"; exit 1; }
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=5)?0:1)' \
  || { warn "Node $(node -v) is too old; Noctis needs 22.5+ (built-in SQLite). brew upgrade node"; exit 1; }
command -v git >/dev/null || { warn "git is required: xcode-select --install"; exit 1; }
for h in claude codex opencode hermes gemini; do
  if command -v "$h" >/dev/null; then note "found $h"; else note "no $h (fine; Noctis uses what you have)"; fi
done

say "1. Noctis CLI"
cd "$HERE"
run npm install --no-audit --no-fund
run npm run build
run npm test --silent
run npm link

# Another program called "kaizen" (an older project, an alias, a function) would run instead of this one.
if [[ $DRY == 0 ]]; then
  hash -r
  OURS="$(node -e 'console.log(require("fs").realpathSync(process.argv[1]))' "$HERE/dist/src/cli/main.js")"
  realp() { node -e 'try{console.log(require("fs").realpathSync(process.argv[1]))}catch{console.log(process.argv[1])}' "$1"; }
  # Your interactive shell may define kaizen as an alias or function, which no PATH check can see.
  SHELL_SAYS="$("${SHELL:-/bin/zsh}" -ic 'whence -v kaizen 2>/dev/null || type kaizen 2>/dev/null' 2>/dev/null | tail -1 || true)"
  if [[ "$SHELL_SAYS" == *alias* || "$SHELL_SAYS" == *function* ]]; then
    warn "Your shell defines kaizen itself: $SHELL_SAYS"
    warn "Remove that alias or function from ~/.zshrc (or ~/.bashrc), then open a new terminal."
    note "Until then, use: kz"
  else
    FIRST="$(command -v kaizen || true)"
    if [[ -n "$FIRST" && "$(realp "$FIRST")" != "$OURS" ]]; then
      warn "Another program runs when you type kaizen: $FIRST"
      note "All kaizen commands on your PATH, in order:"; type -a kaizen | sed 's/^/    /'
      if ask "Rename it to kaizen-old so this Noctis runs?"; then
        if mv "$FIRST" "$FIRST-old" 2>/dev/null || sudo mv "$FIRST" "$FIRST-old"; then note "Renamed. The old one still works as kaizen-old."; fi
      else
        note "Left it alone. This Noctis is always available as: kz"
      fi
    else
      note "kaizen → $(command -v kaizen)"
    fi
  fi
fi

say "2. Skills (shared by every harness)"
for s in skills/kaizen-plan skills/kaizen-debug skills/kaizen-review skills/kaizen-handoff \
         vendor/ecc-skills/strategic-compact vendor/ecc-skills/context-budget \
         vendor/ecc-skills/verification-loop vendor/ecc-skills/search-first; do
  name="$(basename "$s")"
  if [[ -d "$HOME/.kaizen/skills/$name" ]]; then note "already installed: $name"; continue; fi
  run kaizen skills add "$s" --global
done
run kaizen skills sync --global
note "Store: ~/.kaizen/skills, linked into ~/.claude/skills and ~/.agents/skills. Pinned by hash: kaizen skills check"

say "3. Output caps for Claude Code"
SETTINGS="$HOME/.claude/settings.json"
mkdir -p "$HOME/.claude"
backup "$SETTINGS"
if [[ $DRY == 0 ]]; then
  node - "$SETTINGS" <<'JS'
const fs = require('fs'); const f = process.argv[2];
const s = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
s.env ??= {};
const want = { BASH_MAX_OUTPUT_LENGTH: '20000', MAX_MCP_OUTPUT_TOKENS: '10000' };
for (const [k, v] of Object.entries(want)) {
  if (s.env[k] === undefined) { s.env[k] = v; console.log(`  set ${k}=${v}`); }
  else console.log(`  kept your ${k}=${s.env[k]}`);
}
fs.writeFileSync(f, JSON.stringify(s, null, 2) + '\n');
JS
else note "would set BASH_MAX_OUTPUT_LENGTH=20000 and MAX_MCP_OUTPUT_TOKENS=10000 if unset"; fi

say "4. RTK (compresses shell output)"
if command -v rtk >/dev/null; then note "rtk already installed: $(rtk --version 2>/dev/null)";
elif command -v brew >/dev/null; then run brew install rtk;
else warn "Homebrew not found; skipping RTK. Install it later: https://github.com/rtk-ai/rtk"; fi
if command -v rtk >/dev/null || [[ $DRY == 1 ]]; then
  run rtk init -g --hook-only --auto-patch
  command -v codex >/dev/null && run rtk init -g --codex || true
  note "Check it: rtk init --show   See savings: rtk gain"
fi

say "5. Kai, the Codex pet"
backup "$HOME/.codex/pets/kai/pet.json"
run kaizen pet --force

if [[ $APP == 1 ]]; then
  say "6. Noctis for Mac"
  if [[ "$(uname)" != "Darwin" ]]; then note "Not a Mac; skipping the app.";
  else
    cd "$HERE/app"
    run npm install --no-audit --no-fund
    ARCH="$(uname -m)"; [[ "$ARCH" == "arm64" ]] && T=dmg || T=dmg:intel
    run npm run "$T"
    DMG="$(ls -t release/*.dmg 2>/dev/null | head -1 || true)"
    if [[ -n "$DMG" ]]; then
      note "Built: $HERE/app/$DMG"
      APPDIR="$(ls -d release/mac*/Noctis.app 2>/dev/null | head -1 || true)"
      if [[ -n "$APPDIR" ]] && ask "Copy Noctis.app into /Applications now?"; then
        run rm -rf /Applications/Noctis.app
        run cp -R "$APPDIR" /Applications/
        note "Installed. Open it from Launchpad or Spotlight: Noctis"
      else
        note "Open the DMG and drag Noctis to Applications: open \"$HERE/app/$DMG\""
      fi
      note "The app is not signed by Apple. If macOS blocks it: right-click Noctis → Open, once."
    elif [[ $DRY == 0 ]]; then warn "The app build did not produce a DMG; see the messages above."; fi
    cd "$HERE"
  fi
fi

say "Done"
printf "  Restart Claude Code and Codex so they pick up the new skills and hooks.\n"
printf "  Then, in any repo:  ${bold}kaizen init${off}  and  ${bold}kaizen run \"fix the failing test\"${off}\n"
printf "  Home screen:        ${bold}kaizen${off}   (or ${bold}kz${off})\n"
printf "  Check everything:   ${bold}kaizen doctor${off}\n"
printf "  Meet Kai:           ${bold}kaizen kai${off}\n"
printf "  Track spend:        ${bold}npx ccusage${off}   (or /usage inside Claude Code)\n"
[[ $DRY == 1 ]] && printf "\n  ${amber}Dry run: nothing was changed.${off}\n"
exit 0
