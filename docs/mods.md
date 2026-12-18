# Ellery mods

Write a mod once; Ellery compiles it into each harness's own plugin layout and installs it there.

## Format

```
mods/<name>/kaizen-mod.json
mods/<name>/skills/<skill>/SKILL.md     agentskills.io skills (default: every skills/*/SKILL.md)
mods/<name>/commands/<command>.md       slash-command prompts; frontmatter description, argument-hint; $ARGUMENTS
mods/<name>/...                         scripts that hooks and MCP servers run
```

```json
{
  "name": "sample",
  "version": "0.1.0",
  "description": "What it does.",
  "hooks": [
    { "event": "before-tool", "matcher": "Bash", "command": "node \"${MOD_ROOT}/bin/guard.mjs\"" },
    { "event": "session-start", "command": "echo hi" }
  ],
  "mcp": { "notes": { "command": "node", "args": ["${MOD_ROOT}/bin/notes.mjs"] } },
  "panel": { "title": "Sample", "entry": "panel/index.html" }
}
```

Hook events: `before-tool`, `after-tool`, `session-start`, `stop`. A hook gets the harness's event as JSON on
stdin; exit 2 from a `before-tool` hook blocks the tool. `${MOD_ROOT}` is the mod's installed folder.
`commands` and `skills` may also be listed explicitly. `panel` is for Ellery's own app only.

## Commands

```
kaizen mods add <dir|git url> [--force]       check, scan and pin by hash (same rules as skills)
kaizen mods list [--json]                     what is stored, whether it changed, where it is installed, what it runs
kaizen mods install <name> [--to claude,codex,opencode] [--yes]
kaizen mods remove <name> [--to …]            uninstall (everywhere and from the store, or only from --to)
kaizen mods build <dir|name> [--to …]         compile into ./dist-mods/<name>/<harness> without installing
kaizen mods statusline [--off]                Claude's 5h and weekly % for the fuel gauge
```

A mod with hooks or MCP servers runs code, so `install` shows every command it would run and asks first.
The answer is pinned to the mod's hash: a changed mod is refused until it is added again and approved again.
Config files Ellery merges into are backed up once as `<file>.kaizen-backup`; removal takes out exactly what
install put in.

## What each harness gets

Checked against Claude Code 2.1.332, Codex CLI 0.169.0 and OpenCode 1.18.11 (November 2026).

| | Claude Code | Codex | OpenCode |
|---|---|---|---|
| Layout | plugin folder: `.claude-plugin/plugin.json`, `commands/`, `skills/`, `hooks/hooks.json`, `.mcp.json` | plugin: `.codex-plugin/plugin.json`, `skills/`, `.mcp.json` | config tree: `commands/`, `skills/`, `plugins/kaizen-mod-<name>.js`, `opencode.json` (`mcp`) |
| Installed to | `~/.claude/skills/<name>/` (loads as `<name>@skills-dir`) | `~/.agents/plugins/<name>/` + entry in `~/.agents/plugins/marketplace.json` | `~/.config/opencode/…` (files listed in the lock) and `mcp` merged into `opencode.json` |
| Skills | yes | yes | yes |
| Commands | yes | **no slash commands in plugins**: each becomes a skill (`$name`) | yes |
| Hooks | yes, `${CLAUDE_PLUGIN_ROOT}` | **not from a plugin**: merged into `~/.codex/hooks.json`; trust them in `/hooks` | yes, through a generated JS plugin (`tool.execute.before/after`, `session.created`, `session.idle`) |
| MCP servers | yes | yes | yes |
| Panel | no | no | no |
| Per-run (agent profile `mods`) | `--plugin-dir` | MCP servers only (`-c mcp_servers…`); skills and hooks need install | `OPENCODE_CONFIG_DIR` (several mods merged into one folder) |
| Still to do by hand | nothing (`/reload-plugins` to load now) | install from `/plugins` (Personal marketplace) | nothing |

Per-run mods: in `~/.kaizen/profiles.json`, an agent's `mods` entry is a path (Claude only, used as is) or the
name of a stored mod. A stored mod that runs code loads only after it was approved at its current hash.

## The kaizen mod

`mods/kaizen` gives a harness:

- `/kaizen <task>`: runs `kaizen run "<task>"`, which routes the task to the best agent with fuel left, runs it
  in its own worktree and verifies it. You merge with `kaizen keep <id>`.
- `/kaizen-usage`: `kaizen usage --json` as one line per agent.
- the `kaizen-delegate` skill, for when the agent decides a task is better handed over.
- `bin/statusline.mjs`: Claude Code shows its plan percentages only to the status line command (`rate_limits.five_hour`
  and `seven_day`: `used_percentage`, `resets_at` in epoch seconds). The script saves that payload to
  `~/.kaizen/claude-statusline.json`, which `kaizen usage` reads for Claude's 5h and weekly gauge, then prints your
  previous status line unchanged (or a short `5h 42% · week 18%`).

```
kaizen mods add ./mods/kaizen
kaizen mods install kaizen --to claude          # or claude,codex,opencode
kaizen mods statusline                          # shows the settings change and asks; --off restores yours
```

`kaizen mods statusline` changes `~/.claude/settings.json`, so it prints the old and new `statusLine`, asks, and
backs the file up first. Plugins cannot set a status line in Claude Code, so this is a separate step.
