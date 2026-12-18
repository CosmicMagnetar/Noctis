# claude-plugins

A Claude Code plugin marketplace named `my-mods`, kept in this repository so the same plugins
work on your computer and in cloud sessions.

| Plugin | What it does |
| :- | :- |
| `prompt-pilot` | Adds a short hidden brief to each prompt (task type, skills and mods to use) and opens the right mod pane |
| `tandem` | Makes installed mods work together: orders the rows above the prompt and gives one cheat sheet of mod commands |

## Add a plugin

```bash
bash scripts/new-plugin.sh <name> "<one-line description>"
```

It creates `plugins/<name>/` with a `plugin.json` and a starter skill, and lists it in
`.claude-plugin/marketplace.json`. A plugin can also hold `commands/`, `agents/`, `hooks/` and an
`.mcp.json`; see the [plugin docs](https://code.claude.com/docs/en/plugins/create).

## Use it locally

```bash
claude plugin marketplace add ./claude-plugins
claude plugin install <name>@my-mods
```

In cloud sessions, `scripts/claude-cloud-setup.sh` does this for you. See
[docs/cloud-sessions.md](../docs/cloud-sessions.md).
