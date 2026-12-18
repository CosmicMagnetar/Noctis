# Jobs beyond code, and one hub for every device

Status: steps 1 to 3 built (task jobs, the gate, drafts, automations) · 2026-11-27. Steps 4 and 5 proposed.

**Automations as built:** `kaizen serve` runs `~/.kaizen/automations.json` (a JSON array of `{ id, when, request, node?, approve?, enabled?, repo? }`;
`when` is a 5-field cron, `{"webhook": true}` or `{"file": "~/Inbox/*.pdf"}`). Webhook tokens live in `~/.kaizen/automation-tokens.json` (0600).
Each run is logged to `~/.kaizen/automations-log.jsonl`. When every agent is out of usage a part ends as `error` with `waiting` and the
earliest reset; interactive plans say when to retry, automations run again at that reset. Times missed while the hub sleeps are skipped.

**As built:** connectors live in `~/.kaizen/connectors.json` (or `"connectors"` in `.kaizen/config.json`):
`{ "gmail": { "command": "npx", "args": ["…"], "envFrom": ["GMAIL_TOKEN"], "description": "read and draft email", "read": [], "act": [] } }`.
Parts that use a connector run on this machine (not on nodes) and only on agents that take MCP servers (not Hermes).
Dropping a plan drops its pending drafts; keeping a plan sends nothing.

**Step 4 as built (device jobs):** `NodeInfo.abilities` (`src/node/abilities.ts`): OS, always-on, installed app names (`/Applications`, Start-menu shortcuts; names only), computer use (an agent named in `~/.kaizen/device.json` `computerUseAgent`, or `osascript`/`shortcuts`/`powershell.exe`), tested local models, connectors. Parts with `"job":"device"` go to their node with no bundle; the node gives its agent `src/daemon/device.ts` (MCP: `screenshot`, `list_apps`, `list_windows`, `read_file` for named files, and acts `open_app`, `type_text`, `click`, `run_shortcut` on macOS, `run_powershell` with an allowlist on Windows). Acts are sorted by `classifyTool` like the gate and become drafts on the node unless `device.json` `trustedApps` lists the app (`"shortcut:<name>"`, `"powershell:<Cmdlet>"` for those). The hub's `/api/drafts` merges each node's device drafts (tagged `node`); `POST /api/drafts/<id>/send?node=<name>` approves on that node. Windows commands are built as PowerShell `-EncodedCommand` and tested on every platform, but have not run on a real Windows machine. Dropping a plan does not yet drop its drafts on nodes. Task jobs still need a Ellery project folder to start from (a repo); planning outside one is follow-up work.

## Problem

Ellery's unit of work is a **run**: a git worktree, a coding agent, Ellery's own verify command, and
keep/drop. That is why it only feels right for code. "Email the three people who replied", "every
Monday, summarise my calendar", "rename the photos on my Windows laptop" have no repo, no tests and,
worst, an outbound action that cannot be undone. Ellery has nowhere to put any of that today.

## The idea in one line

**Agents may read anything they are given, but nothing leaves the machine until you approve it.** Every
outbound action (send, post, pay, delete, click in an app) becomes a *draft* that you keep or drop,
exactly as you keep or drop a code run today.

## Shape: hub, hands and a remote

```mermaid
flowchart LR
  P[Phone: remote, approver, voice] <--> H
  subgraph H[Hub: always-on Mac or VPS · kaizen serve]
    K[Kai manager] --> J[Jobs]
    J --> G[Gate: MCP proxy]
    S[Scheduler and triggers] --> K
    L[(Ledger, memory, drafts)]
  end
  G --> C[Connectors: Gmail, Calendar, Slack, Notion… as MCP servers]
  J --> N1[Hand: Mac node · apps, files, computer use]
  J --> N2[Hand: Windows node · apps, files, computer use]
  J --> A[Agents: Claude Code, Codex, Hermes, ACP, local models]
```

- **Hub**: one always-on Ellery. It holds the conversation, memory, ledger, schedules and the draft
  queue. If your Mac sleeps, automations miss their time, so the hub wants an always-on box (a VPS, or a Mac with keep-awake).
- **Hands**: linked nodes (they exist today). They do the work that needs that machine: its apps, its files, its logins.
  **Credentials stay on the machine that owns them**: a job that needs your Windows Outlook runs on the Windows node, so the hub never holds that login.
- **Remote**: the phone. It talks, approves drafts and gets notifications. It never runs work.

## Jobs

A job is a run with three parts that can vary:

| | Code job (today) | Task job (new) | Device job (new) |
|---|---|---|---|
| Workspace | git worktree | scratch folder `~/.kaizen/jobs/<id>/` | a node's own desktop and files |
| Tools | the agent's own | the agent's own, plus connectors through the gate | the node's computer use or OS scripting, through the gate |
| Check | your verify command | rubric review by a different-vendor model, plus exact checks when they exist (file exists, JSON shape, count) | screenshot or state check after the action |
| Keep | merge the branch | send the drafts, copy outputs where you said | approve each action, or a trusted-apps list per device |

The manager already plans and splits work. It gets one new field per part, `"job": "code" | "task" | "device"`,
and the plan rules learn that outbound actions are drafts.

A rubric review is weaker than tests, so the app labels the check honestly: **verified by tests** versus **checked by review**.

## The gate (the core of this design)

`kaizen gate` is an MCP proxy. Ellery injects it into an agent's run the way it injects `ask_manager` today, in front of each connector:

1. It starts the real MCP server (Gmail, Slack, a filesystem…) and forwards `tools/list`, trimmed to the tools this job needs.
   That trimming also saves tokens: every tool schema costs context on every turn.
2. It sorts each tool into **read** or **act**: from the MCP tool annotations (`readOnlyHint`, `destructiveHint`)
   where the server sets them, otherwise by name (`send|post|create|update|delete|pay|invite|share…` = act). Unknown = act.
3. Read calls pass straight through.
4. An act call is **not executed**. It is stored as a draft (server, tool, exact arguments, a one-line human summary),
   and the agent gets back "queued as draft d-12 for the person's approval; carry on".
5. You approve drafts in the app or on the phone. Ellery then makes exactly the recorded call itself, through the same proxy,
   and logs the result. Approving can be "this one", "this plan" or a standing rule ("replies to threads I started: send").

This gives non-code work the same safety property code already has: agents never act on the world on their own.
It also gives one place for logging, budgets and tool trimming across every harness.

## Automations

`kaizen serve` gets a scheduler. `~/.kaizen/automations.json`:

```json
{ "id": "monday-brief", "when": "0 8 * * 1", "request": "Summarise this week's calendar and unread mail from my team", "node": "mac", "approve": "drafts" }
```

- **Triggers**: cron, a webhook (`POST /api/hooks/<id>` with its own token, so Zapier, n8n or a phone shortcut can start one), or a file appearing in a folder.
- **Runs** go through the normal manager with no person present: questions get the conservative default, and drafts wait in the queue.
- **Approve modes**: `drafts` (default: everything outbound waits), or `auto-read` (read-only jobs report straight back).
  No mode sends without you, unless you write a standing rule for that exact action.

## Open connections: what to use for what

| Connection | Use it for | State |
|---|---|---|
| MCP | Tools and connectors. Thousands exist; the gate makes them safe | Used for `ask_manager`; the gate is new |
| ACP | Driving other agents (Goose, Qwen Code, Kiro, Copilot…) | Built |
| Ellery node protocol | Your own devices: hub and hands | Built (code only); gets device jobs |
| OpenAI-compatible APIs | Cheap or local models for small steps | Built for chat and the manager |
| Webhooks in and out | Bridge to n8n or Zapier rather than writing 1,000 integrations | New, with automations |
| A2A | Talking to other people's agent systems | Later; little to gain yet |

## What is deliberately not in this design

- **No new connectors written by Ellery.** Use existing MCP servers; the gate is the value.
- **No credential storage on the hub.** Logins stay with each MCP server or node, in its own keychain.
- **No native phone app yet.** An installable web app (PWA) with web push over a Tailscale HTTPS address covers it.

## Build order

1. **Task jobs**: scratch workspace, `job` field in plans, rubric check by a different vendor, labelled honestly in the app.
2. **Gate**: the MCP proxy, read/act sorting, the draft queue, approve and drop from the app and phone. This is the riskiest and most valuable step; it gets the most tests.
3. **Automations**: scheduler, cron and webhook triggers, the drafts queue as the inbox.
4. **Device jobs**: nodes advertise abilities (OS, computer use available, apps, always-on); device actions go through the gate.
5. **Phone as remote**: PWA install, web push for drafts and agents' questions.

Done for step 1 and 2 when: a plan that reads mail and drafts three replies leaves three drafts, sends nothing until
approved, sends exactly those calls on approval, and `npm test` covers the read/act sorting and the approve path with a fake MCP server.
