#!/usr/bin/env bash
# Run the Noctis bench on a cloud machine (a Codespace) instead of your own computer.
#
#   bash scripts/bench-cloud.sh          the 15-run smoke test: 5 tasks, Claude alone, Codex alone, Noctis
#   bash scripts/bench-cloud.sh --full   all 40 tasks once each (about 120 runs; spread it over days)
#
# It checks both agents are signed in first and asks before spending any usage.
set -uo pipefail
cd "$(dirname "$0")/.."
SMOKE="fizzbuzz,slugify,csv-quotes,todo-priority,cart-pricing"
ellery doctor | sed -n '/Coding agents/,/^$/p'
for a in claude codex; do
  if ! ellery doctor --json | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8'));const c=r.clis.find(x=>x.id==='$a');process.exit(c&&c.auth&&c.auth.state==='signed-in'?0:1)"; then
    echo "$a is not signed in. See bench/CLOUD.md, then run this again." >&2
    exit 1
  fi
done
if [[ "${1:-}" == "--full" ]]; then
  ellery bench --k 1 --agents claude,codex
else
  ellery bench --k 1 --agents claude,codex --tasks "$SMOKE"
fi
echo "Reports are in bench/results/. Download them from the file tree, or commit them on a branch."
