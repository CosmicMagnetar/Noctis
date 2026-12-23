#!/bin/sh
# Start the node. The published image holds no agents (Claude Code may not be redistributed), so the ones
# named in KAIZEN_AGENTS are installed on the first start, into the home volume, where they survive updates.
# An empty key would hide a sign-in, so an unset one stays unset.
[ -n "$ANTHROPIC_API_KEY" ] || unset ANTHROPIC_API_KEY
[ -n "$OPENAI_API_KEY" ] || unset OPENAI_API_KEY
[ -n "$OPENROUTER_API_KEY" ] || unset OPENROUTER_API_KEY

for agent in $KAIZEN_AGENTS; do
  case "$agent" in
    claude) package=@anthropic-ai/claude-code ;;
    codex) package=@openai/codex ;;
    opencode) package=opencode-ai ;;
    *) echo "Unknown agent \"$agent\" in KAIZEN_AGENTS: use claude, codex or opencode." >&2; continue ;;
  esac
  command -v "$agent" >/dev/null 2>&1 && continue
  echo "Installing $agent..."
  npm install -g "$package" || echo "Could not install $agent. Restart the container to try again." >&2
done
exec noctis node /work --host 0.0.0.0 --port 4317
