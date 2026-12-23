---
description: Show Noctis's fuel gauges, how much of each agent's usage limits is left
---

Run `noctis usage --json` with the shell tool and show the result as one short line per agent: name, state (ok, low, out or unknown), percent used and when it resets, if known. Say which agent has the most room left. If `kaizen` is not found, say so and stop.
