#!/usr/bin/env bash
# Scaffold a new Claude Code plugin in claude-plugins/ and list it in the my-mods marketplace.
#
#   bash scripts/new-plugin.sh <name> "<one-line description>"
#
# Then try it for one session without installing:  claude --plugin-dir claude-plugins/plugins/<name>
# and check it:                                     claude plugin validate claude-plugins
set -euo pipefail
NAME="${1:?usage: new-plugin.sh <name> \"<description>\"}"
DESC="${2:-A Claude Code plugin}"
[[ "$NAME" =~ ^[a-z0-9][a-z0-9._-]*$ ]] || { echo "name must be lowercase letters, digits, . _ -" >&2; exit 1; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)/claude-plugins"
DIR="$ROOT/plugins/$NAME"
[[ -e "$DIR" ]] && { echo "$DIR already exists" >&2; exit 1; }

mkdir -p "$DIR/.claude-plugin" "$DIR/skills/$NAME"
node -e '
const [dir, name, desc] = process.argv.slice(1);
require("fs").writeFileSync(dir + "/.claude-plugin/plugin.json",
  JSON.stringify({ name, version: "0.1.0", description: desc, license: "MIT" }, null, 2) + "\n");
' "$DIR" "$NAME" "$DESC"
cat > "$DIR/skills/$NAME/SKILL.md" <<EOF
---
name: $NAME
description: $DESC. Use when <say exactly when Claude should load this skill>.
---

# $NAME

Steps Claude follows when this skill is used.
EOF

node -e '
const fs = require("fs"); const [file, name, desc] = process.argv.slice(1);
const m = JSON.parse(fs.readFileSync(file, "utf8"));
m.plugins.push({ name, source: "./plugins/" + name, description: desc });
fs.writeFileSync(file, JSON.stringify(m, null, 2) + "\n");
' "$ROOT/.claude-plugin/marketplace.json" "$NAME" "$DESC"

echo "Created $DIR"
echo "Try it:   claude --plugin-dir $DIR"
echo "Enable it for the repo: add \"$NAME@my-mods\": true to enabledPlugins in .claude/settings.json"
