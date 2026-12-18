#!/usr/bin/env bash
# Codespace / dev container setup: Ellery built and linked, plus the agent CLIs the bench compares.
# Nothing here signs in or spends usage; bench/CLOUD.md says what to run next.
set -euo pipefail
# Claude Code's sandbox on Linux needs bubblewrap and socat.
sudo apt-get update -qq && sudo apt-get install -y -qq bubblewrap socat ripgrep >/dev/null
npm ci --no-audit --no-fund
npm run build
npm link
npm install -g --no-audit --no-fund @anthropic-ai/claude-code @openai/codex
git config --global user.name >/dev/null || git config --global user.name "Ellery bench"
git config --global user.email >/dev/null || git config --global user.email "bench@ellery.local"
echo "Ready. Next: sign in (see bench/CLOUD.md), then: bash scripts/bench-cloud.sh"
