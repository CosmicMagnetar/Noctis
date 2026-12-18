# Working on Ellery in a cloud session

Cloud Claude Code sessions start from a fresh clone, so anything that lives only in `~/.claude`
on your computer is missing there. This repository carries the setup with it.

## What the repository brings

| What | Where | How it reaches a cloud session |
| :- | :- | :- |
| 22 skills (design flow, graphify, prompt refiner, verification loop, Ellery's own…) | `.claude/skills/` | Loaded from the clone, nothing to do |
| The `scout` subagent | `.claude/agents/` | Loaded from the clone |
| 50 plugins and mods from 16 marketplaces | `.claude/settings.json` | Installed by `scripts/claude-cloud-setup.sh` |
| Your own mods (`prompt-pilot`, `tandem`) and new plugins you write | `claude-plugins/` | Same script, as the `my-mods` marketplace |

Cloud sessions don't add marketplaces from a repository's settings on their own, which is why
the script exists. It adds each marketplace, then installs each enabled plugin at project scope,
and skips anything already installed.

## Turn it on

Pick one. The first is the most reliable.

1. **Environment setup script** (works in every cloud session, project threads included). Run
   `bash scripts/claude-cloud-setup.sh --print-setup` on your computer and paste what it prints
   into the cloud environment's **Setup script** box. It installs every public plugin at user
   scope before Claude starts (about two and a half minutes, then cached), and never fails the
   session. The environment's network access must allow github.com.

2. **SessionStart hook** (already committed). In a single-repository cloud session the hook in
   `.claude/settings.json` runs the script, which also adds your own `my-mods` plugins from `claude-plugins/`. Plugins it installs load after `/reload-plugins`
   or in the next session. On your own computer the hook does nothing.

3. **claude.ai account**. Plugins you add at [claude.ai/customize/plugins](https://claude.ai/customize/plugins)
   sync to every cloud session without the script.

To check: run `claude plugin list` in the session, or `/plugin` and open **Installed**.

## What doesn't carry over

- Mods that draw panes, bands and toasts need the desktop app. They install in the cloud but
  only show in the app.
- `paper-desktop` talks to the Paper desktop app on your machine, so it's left out.
- MCP servers that need a sign-in (Figma, Context7) need you to sign in again in that session.
- Your personal `~/.claude/CLAUDE.md` stays on your computer. To bring it, add to the setup script:
  `mkdir -p ~/.claude && cat > ~/.claude/CLAUDE.md <<'EOF'` … `EOF`.

## Writing a new plugin

```bash
bash scripts/new-plugin.sh my-plugin "What it does in one line"
claude --plugin-dir claude-plugins/plugins/my-plugin   # try it for one session
claude plugin validate claude-plugins                  # check the marketplace
```

Then add `"my-plugin@my-mods": true` to `enabledPlugins` in `.claude/settings.json`. Every cloud
session gets it from then on. See [claude-plugins/README.md](../claude-plugins/README.md).

## Keeping it in step with your computer

When you add plugins or skills locally, copy them in:

- Plugins: add the marketplace (GitHub or git source) to `extraKnownMarketplaces` and the
  plugin to `enabledPlugins`. For a marketplace that lives in a subfolder of a repository, or
  whose name clashes with another, add a row to `LOCAL_MARKETS` in the script instead.
- Skills: copy the folder into `.claude/skills/`. Never commit a skill that holds a key or token.
