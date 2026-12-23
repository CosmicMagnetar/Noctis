# Changelog

## Unreleased

- Renamed the project to **Noctis** (was Ellery, and Kaizen before that). The `ellery`, `kaizen` and `kz` commands still work, data stays in `.kaizen/`, and the `ELLERY_*` and `KAIZEN_*` environment variables keep their names.
- The installer says so plainly when there is no bundle for your platform, instead of stopping on a bare download error.

## 0.3.0

- Renamed the project to **Ellery** (was Kaizen). The `kaizen` and `kz` commands still work; data stays in `.kaizen/`.
- **The forge:** when no installed agent fits, or a part needs a skill none has, Ellery builds a makeshift specialist (a written system prompt, plus generated glue code for chat-only models). `ellery forged`, `ellery forge`, `ellery run --as`.
- Routing falls through to every agent on the machine, ranked by strengths, before giving up.
- Merged the studio work: fuel gauges, approval gate, agent profiles, learning router and bench, automations, device jobs, mods, the office, the phone remote.
- Open-source basics: MIT license, contributing guide, code of conduct, security policy, roadmap.
