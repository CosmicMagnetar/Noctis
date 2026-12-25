#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { join, resolve } from 'node:path';
import { adapterFor, availableHarnesses, detectAll } from '../adapters/index.js';
import { loadConfig } from '../core/config.js';
import { ask, askJson } from './ask.js';
import { repoRoot } from '../core/git.js';
import { enabled, needsFlag } from '../core/features.js';
import { decide, settle } from '../core/review.js';
import { classify } from '../core/router.js';
import { forge, lazyAsk, listForged, routeOrForge } from '../core/forge.js';
import { executeRun } from '../core/run.js';
import { RunStore } from '../core/store.js';
import type { Effort, HarnessId, KaiState, RunRecord, TaskKind } from '../core/types.js';
import { runVerify } from '../core/verify.js';
import { printPairing, serve } from '../daemon/server.js';
import { listDevices, publicDevice, revokeDevice } from '../daemon/devices.js';
import { initRepo } from '../init/init.js';
import { addSkill, checkLock, GLOBAL_STORE, globalTargets, linkSkills, listSkills, portabilityNote, projectTargets } from '../skills/store.js';
import { askLine, checkPins, fillGap } from '../skills/gaps.js';
import { KAI_SAYS, KAI_SIZES, KAI_STATES, kaiAnsi, type Expression } from './kai.js';
import { EXPRESSIONS } from './face.js';
import { installPet } from './pet.js';
import { fmtUsage, LiveView } from './view.js';
import { doctor, kaizenVersion } from '../core/doctor.js';
import { formatReport } from './report.js';
import { setup, signInHelp } from './setup.js';
import { signInStates } from '../core/doctor.js';
import { cheapStart, runAndClimb } from '../core/climb.js';
import { runWithFallback } from '../core/fallback.js';
import { codexModelProblem } from '../adapters/codex.js';
import { runHome } from './home.js';
import { decidePlan } from '../core/orchestrate.js';
import { homedir } from 'node:os';
import { linkNode, listNodes, nodeInfo, pairNode, unlinkNode, validNodeUrl } from '../node/client.js';
import { networkInterfaces } from 'node:os';
import { discover } from '../node/discover.js';
import { shareThis } from '../daemon/pool.js';
import { connect } from './connect.js';
import { ensureWorkspace } from '../node/serve.js';
import { gauges } from '../core/ledger.js';
import { loadConnectors } from '../core/connectors.js';
import { dropDraft, listDrafts, sendDraft } from '../core/drafts.js';
import { fuelRow } from './fuel.js';
import { scanRepoAgentConfig, trustRepo } from '../core/trust.js';
import { loadProfiles, profilesFile, readProfilesFile, saveProfilesFile, DEFAULT_PROFILES } from '../core/profiles.js';
import { assignRoles, detectHardware, detectServers, loadLocal, saveLocal, testModel, TIER_ADVICE, type ModelResult } from '../core/local.js';
import { automationsCommand } from './automations.js';
import { extraAgents, fetchRegistry, launchFor, loadAgents, removeAgent, saveAgent } from '../agents/registry.js';

const QUICK_HELP = `noctis — work with your AI agents

  noctis setup                     check agent sign-in and first-run steps
  noctis                           open the interactive workspace
  noctis with <agent>              talk directly with an agent
  noctis ask "<request>"           ask Kai to plan or start work
  noctis ask "resume"              continue interrupted work
  noctis keep <id>                 accept verified changes
  noctis drop <id>                 discard a run or plan
  noctis doctor                    diagnose agent and project setup

  noctis help all                  show every command and option`;

const HELP = `noctis — one manager for every AI agent on your computer

  noctis                           chat with Kai: it asks what matters, splits work across your agents, verifies
  noctis setup [--json]            check agent sign-in, planning model and first-run steps
  noctis with <agent> [session-id] open or resume a live session in the current checkout
  noctis doctor [--json]           agents and apps with versions, sign-in status, token checks
  noctis detect                    which agents are installed and drivable
  noctis agents [search <text>]    every ACP agent in the public registry, and the ones you added
  noctis agents add <id> [--yes]   add a registry agent (Goose, Qwen Code, Kiro, Copilot, …) for Kai to use
  noctis agents remove <id>        stop using an added agent
  noctis init                      set up this repo for every harness (AGENTS.md, CLAUDE.md, skills)
  noctis ask "<message>" [--json] [--yes] [--new]   one turn with Kai, no terminal app: for scripts, CI and other harnesses
                                   (keeps the conversation per repo, so "start", answers and "resume" work; --yes starts plans at once)
  noctis run "<task>"              route, run in an isolated worktree, verify, record
      --harness claude|codex|opencode|hermes   --model <name>   --effort low|medium|high|xhigh
      --kind plan|implement|debug|mechanical|review|explain   --in-place   --plain
  noctis usage [--json]            each agent's fuel: limit windows, resets, Noctis spend
  noctis trust [--yes]             allow agents to run this repo's own hooks and MCP servers
  noctis profiles [init]           each agent's strengths, shell policy, skills and mods (~/.kaizen/profiles.json)
  noctis learn [--json]            what the learning router learned per task kind and agent ("learn": false turns it off)
  noctis bench [--dry-run] [--k 3] [--tasks a,b] [--agents claude,codex] [--retries 2]   benchmark agents vs Noctis routing, with the noise floor
      --suite core                     the fixed 20 tasks for results worth quoting; stop and go on with --resume <file.json>, cap with --max-usd 20
      --suite hard                     10 fixed tasks that need careful reasoning, to see where a cheaper model stops being enough
      --suite builds                   small real products from a brief, graded by hidden acceptance tests
      --coder <model> --manager <model>   open-weight models on OpenRouter (OPENROUTER_API_KEY); --free-models lists them
  noctis bench --cascade [--k 5] [--live --small <url> --big <url>]   small-only vs big-only vs adaptive on routing decisions
  noctis stop                      stop every running part on this computer now (they can continue later)
  noctis exclude [add|remove|clear] [names]   switch harnesses or providers off without uninstalling them
      names: claude, codex, gemini, opencode…, anthropic, openai, openrouter, omniroute, qwen…, or "closed" (all closed-weight vendors)
      ELLERY_EXCLUDE=claude,codex does the same for one command
  noctis providers                 open model providers Kai can think with (Qwen, Ornith, OmniRoute, OpenRouter, custom)
  noctis local                     hardware and local model servers (Ollama, llama.cpp, LM Studio, MLX, vLLM)
  noctis local test [model] [--port <port>] [--url <url>]   test local models and assign roles
  noctis local models [--json]     GGUF models on this machine (llama.cpp cache, ~/models, LM Studio, Hugging Face, Ollama)
  noctis local serve <model> [--port 8080] [--ctx 8192]   start llama-server on one; Ctrl+C stops it
  noctis local route "<task>" [--small <url>] [--big <url>] [--votes 3] [--budget <usd>] [--latency-ms <ms>]
                                   prefer the small model and learn when to escalate
  noctis local plan "<task>"       draft a short plan using the same cascade options
  noctis local thresholds          what the cascade learned about each small model
  noctis drafts [--all]            outbound actions agents queued (send, post, delete…): nothing sent yet
  noctis drafts send|drop <id|all> do them, exactly as queued, or discard them
  noctis automations [list]        requests Kai runs on a schedule, a webhook or a new file (inside noctis serve)
  noctis automations add <id> --request "<text>" --when "<cron>" | --webhook | --file "<folder/*.ext>"
      [--node <name>] [--approve drafts|auto-read]
  noctis automations run|enable|disable|remove <id>
      --as "<role>"                 run it as a makeshift specialist, e.g. --as "a data analyst"
  noctis forged                    makeshift agents Noctis built when none of yours fit
  noctis forge "<task>" [--as <role>]   build (or reuse) one now and print its prompt, without running it
  noctis runs                      recent runs
  noctis show <id>                 one run: verify output and the agent's handoff
  noctis keep <id> | drop <id>     merge or discard a finished run, or a whole plan (plan-…)
  noctis verify                    run this repo's verify command
  noctis skills list|add <dir>|sync|check [--global]
  noctis mods list|add <dir|git url>|install <name> [--to claude,codex,opencode]|remove <name>|build <dir>
  noctis mods statusline [--off]   Claude's 5h and weekly % for the fuel gauge (asks before changing settings)
  noctis skills need <agent> <skill>  install a skill an agent lacks (scanned, pinned; asks unless local or vetted)
  noctis serve [--port 4317] [--host 127.0.0.1]   browser view (also serves as a node)
  noctis connect [--here]          finds or hosts other machines here
  noctis connect <host> [--to ip:port] | list | revoke <id|name>   join a host | linked machines | end one
  noctis link <name> <url>         link another Noctis (VPS, PC) so Kai can send it parts; asks for its token
  noctis share                     share this machine with your other ones, no cable or VPN; shows a one-time code
  noctis link <name> --code <code> pair a machine that is sharing | noctis find  machines on this network
  noctis nodes | unlink <name>     linked nodes and whether they answer | forget one
  noctis node [dir]                run this machine as a dedicated node (workspace default ~/kaizen-node)
  noctis kai [expression|all] [small|portrait|large|detailed|full]   preview Kai
  noctis pet                       install Kai as a Codex pet
`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      harness: { type: 'string' },
      model: { type: 'string' },
      effort: { type: 'string' },
      kind: { type: 'string' },
      'in-place': { type: 'boolean' },
      as: { type: 'string' },
      plain: { type: 'boolean' },
      global: { type: 'boolean' },
      force: { type: 'boolean' },
      to: { type: 'string' },
      off: { type: 'boolean' },
      port: { type: 'string' },
      url: { type: 'string' },
      host: { type: 'string' },
      json: { type: 'boolean' },
      all: { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' },
      when: { type: 'string' },
      request: { type: 'string' },
      webhook: { type: 'boolean' },
      file: { type: 'string' },
      node: { type: 'string' },
      approve: { type: 'string' },
      'dry-run': { type: 'boolean' },
      resume: { type: 'string' },
      'max-usd': { type: 'string' },
      new: { type: 'boolean' },
      k: { type: 'string' },
      tasks: { type: 'string' },
      retries: { type: 'string' },
      agents: { type: 'string' },
      suite: { type: 'string' },
      coder: { type: 'string' },
      manager: { type: 'string' },
      'free-models': { type: 'boolean' },
      small: { type: 'string' },
      'small-model': { type: 'string' },
      big: { type: 'string' },
      'big-model': { type: 'string' },
      ctx: { type: 'string' },
      votes: { type: 'string' },
      budget: { type: 'string' },
      'latency-ms': { type: 'string' },
      cascade: { type: 'boolean' },
      live: { type: 'boolean' },
        code: { type: 'string' },
      here: { type: 'boolean' },
      revoke: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  const [cmd, ...rest] = positionals;
  if (values.version) return void console.log(kaizenVersion()), 0;
  if (values.help || cmd === 'help') {
    console.log(values.help || rest[0] === 'all' ? HELP : QUICK_HELP);
    return 0;
  }
  if (!cmd) {
    const repo = await repoRoot(process.cwd()).catch(() => undefined);
    if (process.stdout.isTTY && process.stdin.isTTY && !values.plain) {
      await runHome(repo);
      return 0;
    }
    console.log(formatReport(await doctor(repo)));
    console.log('\n' + QUICK_HELP);
    return 0;
  }

  switch (cmd) {
    case 'setup': {
      const repo = await repoRoot(process.cwd()).catch(() => undefined);
      const result = await setup(repo);
      if (values.json) console.log(JSON.stringify(result, null, 2));
      else {
        console.log(result.ready ? 'Noctis is configured for this project' : 'Set up Noctis');
        console.log(`Planning model: ${result.manager ?? 'needs a connection'}`);
        for (const agent of result.agents) console.log(`  ${agent.id} · ${agent.state === 'unknown' ? 'sign-in unverified' : agent.state}`);
        for (const step of result.next) console.log(step);
      }
      return 0;
    }
    case 'doctor':
    case 'status': {
      const repo = await repoRoot(process.cwd()).catch(() => undefined);
      const r = await doctor(repo);
      if (values.json) return void console.log(JSON.stringify(r, null, 2)), 0;
      console.log(formatReport(r));
      return r.clis.some((c) => c.installed && c.drivable) ? 0 : 1;
    }

    case 'stop': {
      const { requestStop } = await import('../core/guard.js');
      await requestStop();
      console.log('Stop sent: every running plan on this computer stops its parts within a few seconds. Say "continue" to pick up later.');
      return 0;
    }

    case 'exclude': {
      const { exclusions, savedExclusions, saveExclusions, describeExclusions, excludeFile } = await import('../core/exclude.js');
      const [verb, ...names] = rest;
      let list = savedExclusions();
      if (verb === 'add') list = await saveExclusions([...list, ...names]);
      else if (verb === 'remove') list = await saveExclusions(list.filter((x) => !names.includes(x)));
      else if (verb === 'clear') list = await saveExclusions([]);
      else if (verb) throw new Error('Use: noctis exclude [add|remove|clear] <names>');
      const repo = await repoRoot(process.cwd()).catch(() => undefined);
      const all = exclusions(repo);
      if (values.json) return void console.log(JSON.stringify({ saved: list, effective: [...all] }, null, 2)), 0;
      console.log(`${describeExclusions(all)}\n  saved in ${excludeFile()}: ${list.join(', ') || 'none'}${process.env.ELLERY_EXCLUDE ? `\n  ELLERY_EXCLUDE: ${process.env.ELLERY_EXCLUDE}` : ''}`);
      return 0;
    }

    case 'providers': {
      const { PROVIDERS, resolveModel, configuredProviders } = await import('../core/providers.js');
      const { exclusions } = await import('../core/exclude.js');
      const ex = exclusions(await repoRoot(process.cwd()).catch(() => undefined));
      const ready = new Set(configuredProviders(ex).map((r) => r.provider.id));
      for (const p of PROVIDERS) {
        const r = resolveModel(p.id);
        const mark = ex.has(p.id) ? '⊘' : ready.has(p.id) ? '●' : '○';
        console.log(`${mark} ${p.id.padEnd(11)} ${r ? `${r.model} at ${r.url}` : `not set up${p.keyEnv ? ` (needs ${p.keyEnv})` : ''}`}${ex.has(p.id) ? '  (switched off)' : ''}`);
      }
      console.log('\nKai thinks with the first ● one. Pick one: ELLERY_BRAIN=qwen (or qwen/<model>, ornith/<model>, openrouter/<model>).');
      return 0;
    }

    case 'version':
      return void console.log(kaizenVersion()), 0;

    case 'detect': {
      const found = await detectAll(await repoRoot(process.cwd()).catch(() => undefined));
      if (values.json) return void console.log(JSON.stringify(found, null, 2)), 0;
      for (const d of found) {
        const mark = d.installed ? (d.runnable ? '●' : '◐') : '○';
        console.log(`${mark} ${d.name.padEnd(13)} ${d.installed ? (d.version ?? 'installed') : 'not found'}${d.installed && !d.runnable ? '  (detected; not drivable yet)' : ''}`);
      }
      return found.some((d) => d.installed && d.runnable) ? 0 : 1;
    }

    case 'init': {
      const repo = await repoRoot(process.cwd());
      const r = await initRepo(repo);
      for (const f of r.written) console.log(`  wrote   ${f}`);
      for (const f of r.skipped) console.log(`  kept    ${f} (already exists)`);
      if (r.skills.length) console.log(`  skills  ${r.skills.join(', ')}`);
      console.log(r.verify ? `\nVerify command: ${r.verify}` : '\nNo verify command found. Set "verify" in .kaizen/config.json.');
      return 0;
    }

    case 'with': {
      const [harness, resume, extra] = rest;
      if (!harness || extra) throw new Error('Usage: noctis with <agent> [session-id]');
      const { runDirect } = await import('./direct.js');
      return runDirect(await repoRoot(process.cwd()), harness as HarnessId, { model: values.model, effort: values.effort as Effort | undefined, resume });
    }

    case 'ask': {
      const message = rest.join(' ').trim() || (!process.stdin.isTTY ? (await readStdin()).trim() : '');
      if (!message) throw new Error('Give a message: noctis ask "add a dark mode toggle" (or pipe it in)');
      const repo = await repoRoot(process.cwd()).catch(() => undefined);
      // "/keep" and "/drop" are commands, as in the terminal app, not messages for Kai.
      const verdict = message.match(/^\/?(keep|drop)(?:\s+(\S+))?$/i);
      if (verdict && repo) {
        const { keepOrDrop } = await import('../core/verdict.js');
        const r = await keepOrDrop(repo, verdict[1]!.toLowerCase() === 'keep', verdict[2]);
        console.log(values.json ? JSON.stringify({ action: verdict[1]!.toLowerCase(), text: r.text, target: r.target }, null, 2) : r.text);
        return 0;
      }
      const { result, exitCode } = await ask(message, { repo, json: values.json, yes: values.yes, fresh: values.new });
      console.log(values.json ? JSON.stringify(askJson(result), null, 2) : result.proposal ? `${result.decision.text}\n\nRun it: noctis ask start` : result.text);
      return exitCode;
    }

    case 'run': {
      const task = rest.join(' ').trim();
      if (!task) throw new Error('Give a task: noctis run "fix the failing date test"');
      const repo = await repoRoot(process.cwd());
      const config = await loadConfig(repo);
      const kind = (values.kind as TaskKind | undefined) ?? classify(task);
      const installed = await availableHarnesses(repo);
      // Setup already knows who is signed out: say so now instead of starting an agent that cannot work.
      const auth = await signInStates([...installed]).catch(() => new Map());
      const signedOut = (id: string) => auth.get(id)?.state === 'signed-out';
      if (values.harness && signedOut(values.harness)) throw new Error(`${values.harness} is signed out. ${signInHelp(values.harness)}`);
      const available = new Set([...installed].filter((id) => !signedOut(id)));
      if (installed.size && !available.size) throw new Error(`No agent is signed in. ${[...installed].map(signInHelp).join(' ')}`);
      const fuel = new Map((await gauges([...available], { lowPct: config.fuel?.lowPct }).catch(() => [])).map((g) => [g.harness, g]));
      const agents = await loadProfiles(config);
      const profile = await routeOrForge(kind, task, available, config, {
        harness: values.harness as HarnessId | undefined,
        model: values.model,
        effort: values.effort as Effort | undefined,
      }, {
        fuel, agents, forgeHint: values.as ? { role: values.as } : undefined, design: lazyAsk(),
        onForge: (a) => console.log(`Noctis built a makeshift agent: ${a.role} (${a.id}, on ${a.engine.type === 'harness' ? a.engine.harness : a.engine.label}).`),
      });
      if (profile.why) console.log(`${profile.harness} gets this: ${profile.why}.`);
      const ac = new AbortController();
      for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(sig, () => ac.abort());
      const run = await runWithFallback({
        profile, available, config, signal: ac.signal,
        // In-place edits stay in the person's own files, so a second agent must not start on top of them.
        pinned: Boolean(values.harness || values.model || values.as || config.profiles[kind]?.harness || (values['in-place'] && !profile.readOnly)),
        blocked: async (p) => p.harness === 'codex' && !p.model ? codexModelProblem() : undefined,
        next: (left) => routeOrForge(kind, task, left, { ...config, forge: false }, { effort: values.effort as Effort | undefined }, { fuel, agents }),
        execute: async (p) => {
          // Starting cheap needs tests to judge the result and a checkout the strong model can carry on in.
          const start = config.verify && config.worktrees && !values.model && !values['in-place'] ? cheapStart(p, kind, config, agents) : p;
          return runAndClimb({
            repo, task, profile: start, signal: ac.signal, maxBudgetUsd: config.maxBudgetUsd,
            execute: async (profile, more) => {
              const view = new LiveView(task, profile, values.plain);
              const r = await executeRun({ repo, kind, profile, config, inPlace: values['in-place'], onEvent: (e) => view.push(e), signal: ac.signal, ...more });
              view.finish();
              return r;
            },
            onClimb: (from, to, r) => console.log(`${from.model} did not pass the tests${r.usage ? ` (${fmtUsage(r.usage)})` : ''}, so ${to.model} carries on${r.diff?.files ? ' from its work' : ''}.`),
          });
        },
        onSwitch: async (from, to, why, failed) => {
          console.log(`${from.harness} cannot do this right now, so ${to.harness} takes over.${why ? `\n  ${why}` : ''}`);
          // Its checkout is empty: nothing to keep or drop.
          if (failed?.branch) await decide(repo, failed.id, false).catch(() => undefined);
        },
      });
      printRun(run);
      return run.status === 'passed' ? 0 : 1;
    }

    case 'trust': {
      const repo = await repoRoot(process.cwd());
      const scan = await scanRepoAgentConfig(repo);
      if (!scan.found.length) return void console.log('This repo has no agent hooks or MCP servers of its own. Nothing to trust.'), 0;
      console.log('Agents started here would run:');
      for (const f of scan.found) console.log(`  ${f.path}: ${f.runs.join(', ')}`);
      if (!values.yes) {
        if (!process.stdin.isTTY) throw new Error('Read those files, then run "noctis trust --yes".');
        const { createInterface } = await import('node:readline/promises');
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        const a = (await rl.question('Have you read them, and do you trust them? [y/N] ')).trim().toLowerCase();
        rl.close();
        if (a !== 'y' && a !== 'yes') return void console.log('Not trusted. Noctis will not start agents here.'), 1;
      }
      await trustRepo(repo);
      console.log('Trusted as they are now. Noctis asks again if they change.');
      return 0;
    }

    case 'drafts': {
      const [sub, arg] = rest;
      if (sub === 'send' || sub === 'drop') {
        const repo = await repoRoot(process.cwd()).catch(() => undefined);
        const connectors = await loadConnectors(repo ? await loadConfig(repo) : undefined);
        const ids = arg === 'all' ? (await listDrafts({ status: 'pending' })).map((d) => d.id) : [need(arg, 'draft id (or "all")')];
        if (!ids.length) return void console.log('No drafts waiting.'), 0;
        let bad = 0;
        for (const id of ids) {
          const d = sub === 'send' ? await sendDraft(id, { connectors }) : await dropDraft(id);
          if (d.status === 'failed') bad++;
          console.log(`${d.status === 'sent' ? '✓ sent   ' : d.status === 'dropped' ? '– dropped' : '✗ failed '} ${d.id}  ${d.summary}${d.status === 'failed' && d.result ? `\n            ${d.result.split('\n')[0]}` : ''}`);
        }
        return bad ? 1 : 0;
      }
      if (sub) throw new Error('Use: noctis drafts [send <id|all> | drop <id|all>] [--all]');
      const list = await listDrafts({ status: values.all ? undefined : 'pending' });
      if (values.json) return void console.log(JSON.stringify(list, null, 2)), 0;
      if (!list.length) return void console.log('No drafts waiting. Agents\' outbound actions (send, post, delete…) show up here for your approval.'), 0;
      for (const d of list) console.log(`${d.status === 'pending' ? '·' : d.status === 'sent' ? '✓' : d.status === 'dropped' ? '–' : '✗'} ${d.id}  ${d.summary}${d.title ? `  (${d.title})` : ''}`);
      if (list.some((d) => d.status === 'pending')) console.log('\nNothing above has happened yet. noctis drafts send <id|all> to do it, noctis drafts drop <id|all> to discard.');
      return 0;
    }

    case 'profiles': {
      const repo = await repoRoot(process.cwd()).catch(() => undefined);
      if (rest[0] === 'init') {
        if (Object.keys(await readProfilesFile()).length && !values.force) throw new Error(`${profilesFile()} already exists. Edit it, or pass --force to start again from the defaults.`);
        await saveProfilesFile(DEFAULT_PROFILES);
        console.log(`Wrote ${profilesFile()} with the researched defaults. Edit any field; yours win over the defaults.`);
        return 0;
      }
      const merged = await loadProfiles(repo ? await loadConfig(repo) : undefined);
      if (values.json) return void console.log(JSON.stringify(merged, null, 2)), 0;
      for (const [id, p] of Object.entries(merged)) {
        console.log(`${p.enabled === false ? '○' : '●'} ${id.padEnd(9)} shell: ${(p.shell ?? 'sandboxed').padEnd(9)} good at: ${(p.goodAt ?? []).join(', ') || '—'}`);
        if (p.strengths) console.log(`            ${p.strengths}`);
        if (p.skills?.length || p.mods?.length) console.log(`            skills: ${(p.skills ?? []).join(', ') || '—'} · mods: ${(p.mods ?? []).join(', ') || '—'}`);
      }
      console.log(`\nEdit ${profilesFile()} (noctis profiles init writes a starting copy), or the Agents page in the app.`);
      return 0;
    }

    case 'learn': {
      const { loadLearner, learnReport } = await import('../core/learn.js');
      const repo = await repoRoot(process.cwd()).catch(() => undefined);
      const config = repo ? await loadConfig(repo) : undefined;
      const learner = await loadLearner(config?.learn === false ? {} : config, repo ? [repo] : []);
      if (values.json) return void console.log(JSON.stringify(learner!.stats(), null, 2)), 0;
      if (config?.learn === false) console.log('The learning router is off for this repo ("learn": false); this is what it would use.\n');
      console.log(learnReport(learner!));
      return 0;
    }

    case 'bench': {
      if (values.cascade) {
        const { runCascadeBench, cascadeReport, saveCascadeReport } = await import('../core/cascade-bench.js');
        let live;
        if (values.live) {
          const { openAiRung } = await import('../core/cascade.js');
          const { llamaModels } = await import('../core/llamacpp.js');
          if (!values.small || !values.big) throw new Error('--live needs --small <url> and --big <url> (OpenAI-compatible servers, e.g. two llama-servers).');
          const at = async (url: string, model?: string) => ({ url: url.replace(/\/$/, '').replace(/(?<!\/v1)$/, '/v1'), model: model ?? (await llamaModels(url))?.[0] ?? '' });
          const s = await at(values.small, values['small-model']);
          const b = await at(values.big, values['big-model']);
          if (!s.model || !b.model) throw new Error('Nothing answers at one of those addresses.');
          live = { small: openAiRung({ ...s, local: true }), big: openAiRung({ ...b, id: `${b.model}@big`, apiKey: process.env.KAIZEN_BIG_API_KEY }) };
        }
        const r = await runCascadeBench({ seeds: values.k === undefined ? undefined : Number(values.k), live });
        console.log(cascadeReport(r));
        console.log(`\nSaved ${await saveCascadeReport(r)}`);
        return 0;
      }
      const { benchCommand, freeModels } = await import('../core/bench.js');
      if (values['free-models']) {
        const list = await freeModels();
        if (!list.length) console.log('OpenRouter lists no free models with tool calling right now.');
        for (const m of list) console.log(`${m.id.padEnd(56)} ${Math.round(m.context / 1000)}k context`);
        return 0;
      }
      if (values.suite && values.suite !== 'tasks' && values.suite !== 'builds' && values.suite !== 'core' && values.suite !== 'hard') throw new Error('--suite is "core", "hard", "tasks" or "builds".');
      const maxUsd = values['max-usd'] === undefined ? undefined : Number(values['max-usd']);
      if (maxUsd !== undefined && !(maxUsd > 0)) throw new Error('--max-usd needs an amount above 0.');
      if (Boolean(values.coder) !== Boolean(values.manager)) throw new Error('Open-model runs need both --coder and --manager (see noctis bench --free-models).');
      const num = (v: string | undefined, name: string) => {
        if (v === undefined) return undefined;
        const n = Number(v);
        if (!Number.isInteger(n) || n < 0) throw new Error(`--${name} needs a whole number.`);
        return n;
      };
      // Without this, Ctrl+C ends Noctis and leaves the agent running on the person's plan.
      const stop = new AbortController();
      for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(sig, () => stop.abort());
      const file = await benchCommand({
        signal: stop.signal, dryRun: values['dry-run'], yes: values.yes, k: num(values.k, 'k'), retries: num(values.retries, 'retries'),
        tasks: values.tasks?.split(',').map((t) => t.trim()).filter(Boolean),
        agents: values.agents?.split(',').map((t) => t.trim()).filter(Boolean),
        suite: values.suite as 'tasks' | 'builds' | 'core' | 'hard' | undefined,
        ...(values.resume ? { resume: values.resume } : {}), ...(maxUsd !== undefined ? { maxUsd } : {}),
        ...(values.coder && values.manager ? { open: { coder: values.coder, manager: values.manager } } : {}),
      });
      return file ? 0 : 1;
    }

    case 'local': {
      const repo = await repoRoot(process.cwd()).catch(() => undefined);
      const config = await loadConfig(repo ?? process.cwd());
      if (rest[0] && rest[0] !== 'test') {
        const { localSub } = await import('./local.js');
        const code = await localSub(rest[0], rest.slice(1), values, config);
        if (code === undefined) throw new Error(`Unknown: noctis local ${rest[0]}. Try models, serve, route, plan, thresholds or test.`);
        return code;
      }
      const endpoints = values.url ? [values.url] : [];
      if (values.port !== undefined) {
        const port = Number(values.port);
        if (!/^\d+$/.test(values.port) || port < 1 || port > 65535) throw new Error('--port needs an integer between 1 and 65535.');
        endpoints.push(`http://127.0.0.1:${port}`);
      }
      const [hw, servers, saved] = await Promise.all([detectHardware(), detectServers(config, undefined, endpoints), loadLocal()]);
      console.log(`${hw.chip ?? hw.arch} · ${hw.totalGB} GB RAM${hw.gpus.length ? ` · ${hw.gpus.map((g) => `${g.name} ${g.vramGB} GB`).join(', ')}` : ''} · about ${hw.modelGB} GB for models (${hw.tier})`);
      console.log(`Suggested: ${TIER_ADVICE[hw.tier]}.`);
      if (!servers.length) {
        console.log('\nNo local model server answered. Noctis checks for Ollama (11434), LM Studio (1234), llama.cpp or MLX (8080) and vLLM (8000),\nplus "local": { "endpoints": { … } } in .kaizen/config.json. For a non-default port such as 8089, use --port 8089 or --url <url>.');
        return 0;
      }
      for (const s of servers) console.log(`\n${s.runtime} at ${s.url}: ${s.models.join(', ')}`);
      if (rest[0] !== 'test') {
        if (saved?.results.length) {
          console.log(`\nTested ${saved.at.slice(0, 10)}:`);
          for (const r of saved.results) console.log(`  ${r.model.padEnd(28)} ${Math.round(r.score * 100)}%${r.tokPerSec ? ` · ${r.tokPerSec} tok/s` : ''}${r.error ? ` · ${r.error.slice(0, 60)}` : ''}`);
          console.log(`Roles: quick work ${saved.roles.fast?.model ?? 'none (cloud)'}; summaries ${saved.roles.summarize?.model ?? 'none (cloud)'}.`);
        } else console.log('\nRun "noctis local test" to check which of these can take quick work (about a minute per model).');
        return 0;
      }
      const only = rest[1];
      const results: ModelResult[] = [];
      for (const s of servers) {
        for (const model of s.models.filter((m) => !only || m === only)) {
          if (/embed|rerank|whisper|tts/i.test(model)) continue;
          process.stdout.write(`  testing ${model} (${s.runtime})… `);
          const r = await testModel(s, model);
          results.push(r);
          console.log(r.error ? `error: ${r.error.slice(0, 80)}` : `${Math.round(r.score * 100)}%${r.tokPerSec ? ` · ${r.tokPerSec} tok/s` : ''}${r.failed.length ? ` · missed: ${r.failed.join(', ')}` : ''}`);
        }
      }
      const roles = assignRoles(results);
      await saveLocal({ hardware: hw, results, roles, at: new Date().toISOString() });
      console.log(`\nQuick work (chat, routing, classifying): ${roles.fast?.model ?? 'no local model passed; cloud handles it'}.`);
      console.log(`Summaries and JSON: ${roles.summarize?.model ?? 'no local model passed; cloud handles it'}.`);
      console.log('Coding parts stay with cloud agents: small local models fail on multi-file work at every tier.');
      return 0;
    }

    case 'usage':
    case 'fuel': {
      const repo = await repoRoot(process.cwd()).catch(() => undefined);
      const config = repo ? await loadConfig(repo) : undefined;
      const list = await gauges([...(await availableHarnesses(repo))], { lowPct: config?.fuel?.lowPct });
      if (values.json) return void console.log(JSON.stringify(list, null, 2)), 0;
      if (!list.length) return void console.log('No drivable agents found. Run "noctis detect".'), 0;
      const color = process.stdout.isTTY && !process.env.NO_COLOR;
      for (const g of list) console.log(fuelRow(g, color));
      console.log('\nFrom what the agents report, plus Noctis\'s own runs. Spend counts only runs Noctis started.');
      return list.some((g) => g.state === 'out') ? 1 : 0;
    }

    case 'forged': {
      const all = await listForged();
      if (values.json) return void console.log(JSON.stringify(all, null, 2)), 0;
      if (!all.length) return void console.log('No makeshift agents yet. Noctis builds one when none of your agents fits a task.'), 0;
      for (const a of all) console.log(`${a.id.padEnd(30)} ${a.role.padEnd(44)} on ${a.engine.type === 'harness' ? a.engine.harness : a.engine.label} · used ${a.uses}×`);
      return 0;
    }

    case 'forge': {
      const task = rest.join(' ').trim();
      if (!task) throw new Error('Describe the job: noctis forge "turn sales.csv into a monthly chart"');
      const repo = await repoRoot(process.cwd()).catch(() => undefined);
      const kind = (values.kind as TaskKind | undefined) ?? classify(task);
      const { agent } = await forge({ task, kind, available: await availableHarnesses(repo), ...(values.as ? { role: values.as } : { design: lazyAsk() }) });
      console.log(`${agent.id} · ${agent.role} · on ${agent.engine.type === 'harness' ? agent.engine.harness : agent.engine.label}\n\n${agent.brief}`);
      return 0;
    }

    case 'runs': {
      const repo = await repoRoot(process.cwd());
      const runs = await Promise.all((await new RunStore(repo).list(20)).map((r) => settle(repo, r)));
      if (!runs.length) return void console.log('No runs yet. Try: noctis run "<task>"'), 0;
      for (const r of runs) {
        const d = r.diff ? `+${r.diff.insertions}/-${r.diff.deletions}` : '';
        console.log(`${statusMark(r)} ${r.id}  ${statusWord(r).padEnd(7)} ${r.profile.harness.padEnd(8)} ${d.padEnd(10)} ${(r.title ?? r.task).slice(0, 50)}`);
      }
      return 0;
    }

    case 'show': {
      const repo = await repoRoot(process.cwd());
      const found = await new RunStore(repo).get(need(rest[0], 'run id'));
      if (!found) throw new Error(`No run ${rest[0]}`);
      const run = await settle(repo, found);
      printRun(run, true);
      return 0;
    }

    case 'keep':
    case 'drop': {
      const repo = await repoRoot(process.cwd());
      const id = need(rest[0], 'run or plan id');
      if (id.startsWith('plan-')) {
        const p = await decidePlan(repo, id, cmd === 'keep');
        console.log(cmd === 'keep' ? `Merged ${p.subtasks.filter((s) => s.status === 'kept').length} verified part(s) of ${p.id}.` : `Dropped ${p.id}.`);
        return 0;
      }
      const run = await decide(repo, id, cmd === 'keep');
      console.log(cmd === 'keep' ? `Merged ${run.branch} into ${run.baseBranch}.` : `Dropped ${run.id}.`);
      return 0;
    }

    case 'verify': {
      const repo = await repoRoot(process.cwd());
      const config = await loadConfig(repo);
      if (!config.verify) throw new Error('No verify command. Set "verify" in .kaizen/config.json.');
      const v = await runVerify(config.verify, repo);
      console.log(v.tail);
      console.log(`\n${v.passed ? 'passed' : 'FAILED'}: ${v.command} (${Math.round(v.durationMs / 1000)}s)`);
      return v.passed ? 0 : 1;
    }

    case 'mods':
      return (await import('./mods.js')).modsCommand(rest, { to: values.to, yes: Boolean(values.yes), force: Boolean(values.force), json: Boolean(values.json), off: Boolean(values.off) });

    case 'skills':
      return skills(rest, Boolean(values.global), Boolean(values.force));

    case 'serve': {
      const repo = await repoRoot(process.cwd());
      await serve({ repo, port: Number(values.port ?? 4317), host: values.host ?? '127.0.0.1' });
      return new Promise(() => {}); // runs until Ctrl-C
    }

    case 'pair':
      if (!enabled('phone')) throw new Error(needsFlag('phone', 'Phone pairing'));
      await printPairing(Number(values.port ?? 4317));
      return 0;

    case 'devices': {
      if (rest[0] === 'revoke') {
        if (!rest[1]) throw new Error('Usage: noctis devices revoke <id>');
        const ok = await revokeDevice(rest[1]);
        console.log(ok ? `Revoked ${rest[1]}. That phone is signed out now.` : `No device ${rest[1]}.`);
        return ok ? 0 : 1;
      }
      const list = (await listDevices()).map(publicDevice);
      if (!list.length) return void console.log('No paired phones. Run "noctis pair".'), 0;
      for (const d of list) console.log(`${d.id}  ${d.name.padEnd(20)}  paired ${new Date(d.at).toLocaleDateString()}  ${d.seen ? `seen ${new Date(d.seen).toLocaleString()}` : 'never used'}  ${d.push ? 'push on' : 'push off'}`);
      return 0;
    }

    case 'agents':
      return agents(rest, Boolean(values.yes));

    case 'automations':
      return automationsCommand(rest, values);

    case 'link': {
      const [name, url] = rest;
      if (name && !url && values.code) {
        // Paired over the local network: the other machine runs "noctis share" and shows the code.
        const [addr, id] = (values.host ?? '').split('#');
        let target = id ? { id, host: addr!.split(':')[0]!, port: Number(addr!.split(':')[1] ?? 4327) } : undefined;
        if (!target) {
          console.log('Looking for machines on this network…');
          const open = (await discover()).filter((b) => b.pairing);
          const hit = open.find((b) => b.name.toLowerCase() === name) ?? (open.length === 1 ? open[0] : undefined);
          if (!hit) throw new Error(open.length ? `Several machines are waiting: ${open.map((b) => `${b.name} (${b.platform})`).join(', ')}. Use one of those names.` : 'No machine is showing a code. Run "noctis share" on it (same Wi-Fi or network), or pass --host <address>#<id> as it prints.');
          target = hit;
        }
        const info = await pairNode(name, target, values.code);
        console.log(`Paired ${name}: ${info.platform}, agents ${info.harnesses.join(', ') || 'none'}. Kai can now send it parts.`);
        return 0;
      }
      if (!name || !url) throw new Error('Usage: noctis link <name> <url>, e.g. noctis link vps https://kaizen.example.com');
      // Refuse an unsafe address before anyone types a token for it.
      if (!validNodeUrl(url)) throw new Error('Use an https:// address (or http:// to localhost or a Tailscale address), so the token is never sent in the clear.');
      const token = process.env.KAIZEN_NODE_TOKEN ?? (await readSecret(`Token for ${name} (from "noctis serve" on that machine): `));
      const info = await linkNode(name, url, token);
      console.log(`Linked ${name}: ${info.platform}, agents ${info.harnesses.join(', ') || 'none'}. Kai can now send it parts.`);
      return 0;
    }

    case 'unlink': {
      const name = need(rest[0], 'node name');
      console.log((await unlinkNode(name)) ? `Unlinked ${name}.` : `No node named ${name}.`);
      return 0;
    }

    case 'nodes': {
      const nodes = await listNodes();
      if (!nodes.length) return void console.log('No linked nodes. Link one: noctis link <name> <url>'), 0;
      for (const n of nodes) {
        const info = await nodeInfo(n);
        console.log(`${info ? '●' : '○'} ${n.name.padEnd(14)} ${n.url.padEnd(40)} ${info ? `${info.platform} · ${info.harnesses.join(', ') || 'no agents'}` : 'not answering'}`);
      }
      return 0;
    }

    case 'node': {
      const dir = resolve(rest[0] ?? join(homedir(), 'kaizen-node'));
      await ensureWorkspace(dir);
      console.log(`Node workspace: ${dir} (parts from any project run here in their own worktrees).`);
      await serve({ repo: dir, port: Number(values.port ?? 4317), host: values.host ?? '127.0.0.1' });
      return new Promise(() => {});
    }

    case 'connect': {
      const repo = await repoRoot(process.cwd()).catch(() => process.cwd());
      return connect(rest, { repo, port: Number(values.port ?? 4317), ...(values.here ? { here: true } : {}), ...(values.to ? { to: values.to } : {}), ...(values.revoke ? { revoke: values.revoke } : {}) });
    }

    case 'share': {
      const s = await shareThis({ ...(values.port ? { port: Number(values.port) } : {}), ...(values.host ? { host: values.host } : {}) });
      const { code } = s.pair();
      const ip = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
      console.log(`Sharing this machine on the local network (encrypted, port ${s.port}).\n\n  Code: ${code}   (5 minutes, one use)\n\nOn your main machine: noctis link <a-name> --code ${code}${ip ? `\nIf it is not found:   noctis link <a-name> --code ${code} --host ${ip}:${s.port}#${s.id}` : ''}\nA machine you pair can run agents here, with this machine's logins. Ctrl+C stops sharing; pairings stay.`);
      return new Promise(() => {});
    }

    case 'find': {
      const found = await discover();
      if (!found.length) return void console.log('No Noctis machines announced themselves. Run "noctis share" on the other one, on the same network.'), 0;
      for (const b of found) console.log(`${b.pairing ? '●' : '○'} ${b.name.padEnd(16)} ${b.platform.padEnd(8)} ${b.host}:${b.port}${b.pairing ? '  showing a code' : ''}`);
      return 0;
    }

    case 'kai': {
      const size = KAI_SIZES.find((candidate) => rest.includes(candidate)) ?? 'small';
      const pick = rest.find((arg) => !(KAI_SIZES as readonly string[]).includes(arg));
      if (pick === 'all') {
        for (const expression of EXPRESSIONS) {
          console.log(`\n  ${expression}`);
          for (const line of kaiAnsi(expression, size)) console.log('  ' + line);
        }
        return 0;
      }
      if (pick && (EXPRESSIONS as readonly string[]).includes(pick) && !(KAI_STATES as string[]).includes(pick)) {
        for (const l of kaiAnsi(pick as Expression, size)) console.log('  ' + l);
        return 0;
      }
      const states = KAI_STATES.filter((st) => !pick || st === pick);
      if (!states.length) throw new Error(`Kai has no "${pick}" face. Try: ${[...new Set([...KAI_STATES, ...EXPRESSIONS])].join(', ')}, or all. To talk to Kai: noctis ask "${pick}"`);
      for (const st of states) {
        console.log(`\n  ${st} — ${KAI_SAYS[st]}`);
        for (const l of kaiAnsi(st, size)) console.log('  ' + l);
      }
      return 0;
    }

    case 'pet': {
      const r = await installPet({ force: Boolean(values.force) });
      console.log(`Installed Kai as a Codex pet in ${r.dir}`);
      console.log('Codex app: Settings → Appearance → Pets → Kai → Select. Codex CLI: /pet to wake or tuck it away.');
      return 0;
    }

    default:
      console.error(`Unknown command "${cmd}".\n`);
      console.log(HELP);
      return 2;
  }
}

async function skills(args: string[], global: boolean, force: boolean): Promise<number> {
  const [sub, arg] = args;
  const repo = global ? undefined : await repoRoot(process.cwd()).catch(() => undefined);
  const store = global || !repo ? GLOBAL_STORE : join(repo, '.agents', 'skills');
  const targets = global || !repo ? globalTargets() : projectTargets(repo);
  switch (sub ?? 'list') {
    case 'list': {
      const list = await listSkills(store);
      console.log(`${store}${list.length ? '' : '  (empty)'}`);
      for (const s of list) {
        const note = portabilityNote(s.extraKeys);
        console.log(`  ${s.problems.length ? '✗' : '✓'} ${s.name.padEnd(22)} ${s.description.slice(0, 70)}`);
        for (const p of s.problems) console.log(`      ${p}`);
        if (note) console.log(`      ${note}`);
      }
      if (list.length > 20) console.log(`\n  ${list.length} skills: selection accuracy drops past about 20. Consider trimming.`);
      return 0;
    }
    case 'add': {
      const s = await addSkill(resolve(need(arg, 'skill folder')), store, { force });
      await linkSkills(store, targets);
      console.log(`Installed ${s.name} into ${store} and linked it for every harness.`);
      return 0;
    }
    case 'sync': {
      for (const r of await linkSkills(store, targets)) if (r.status !== 'exists') console.log(`  ${r.status.padEnd(7)} ${r.target}`);
      console.log('Skills linked.');
      return 0;
    }
    case 'need': {
      // noctis skills need <agent> <skill>: give that agent the skill now, the same way a plan part would.
      const r = await fillGap(need(arg, 'agent') as HarnessId, need(args[2], 'skill'), { repo, ask: askLine });
      console.log(`${r.status === 'installed' || r.status === 'present' ? '✓' : '✗'} ${r.note}`);
      return r.status === 'installed' || r.status === 'present' ? 0 : 1;
    }
    case 'check': {
      const changed = [...(await checkLock(store)), ...(await checkPins())];
      if (!changed.length) return void console.log('All skills match their pinned hashes.'), 0;
      console.log(`Changed since install (review before use): ${changed.join(', ')}`);
      return 1;
    }
    default:
      throw new Error(`Unknown: noctis skills ${sub}`);
  }
}

function printRun(r: RunRecord, full = false): void {
  console.log(`\n${statusMark(r)} ${statusWord(r)}  ${r.id}  ${r.kind} via ${adapterFor(r.profile.harness).name}`);
  if (r.diff) console.log(`  diff    ${r.diff.files} ${r.diff.files === 1 ? 'file' : 'files'}, +${r.diff.insertions}/-${r.diff.deletions}`);
  if (r.blocked) console.log(`  blocked ${r.blocked}`);
  if (r.verify) console.log(`  verify  ${r.verify.passed ? 'passed' : 'failed'}: ${r.verify.command}`);
  else if (unchecked(r)) console.log('  verify  not checked: this repo has no test command. Set "verify" in .kaizen/config.json');
  if (r.usage) console.log(`  usage   ${fmtUsage(r.usage)}`);
  if (full && r.verify && !r.verify.passed) console.log(`\n${r.verify.tail}`);
  if (full && r.summary) console.log(`\n${r.summary}`);
  if (r.status === 'passed' && r.branch) console.log(`\n  noctis keep ${r.id}    or    noctis drop ${r.id}`);
  if ((r.status === 'error' || r.status === 'failed') && r.branch && !r.planId) {
    console.log(r.diff?.files
      ? `\n  The unfinished work is saved on branch ${r.branch}.\n  noctis keep ${r.id}  merges it as it is    noctis drop ${r.id}  discards it`
      : `\n  Nothing was changed. noctis drop ${r.id} clears this run away.`);
  }
}

/** Finished with changes, but the repo has no command to prove them. */
const unchecked = (r: RunRecord) => r.status === 'passed' && !r.verify && !r.profile.readOnly && r.job !== 'task';
const statusWord = (r: RunRecord) => (unchecked(r) ? 'done' : r.status);

function statusMark(r: RunRecord): string {
  return { running: '…', passed: '✓', failed: '✗', error: '!', kept: '♥', dropped: '–' }[r.status];
}

async function agents(args: string[], yes: boolean): Promise<number> {
  const [sub, arg] = args;
  await loadAgents(await repoRoot(process.cwd()).catch(() => undefined));
  const added = new Map(extraAgents().map((x) => [x.id, x]));
  if (sub === 'remove') {
    const id = need(arg, 'agent id');
    console.log((await removeAgent(id)) ? `Removed ${id}.` : `${id} was not added (agents in a repo's .kaizen/config.json are edited there).`);
    return 0;
  }
  const registry = await fetchRegistry().catch((err: Error) => {
    console.error(`Could not read the ACP registry (${err.message}). Showing only agents you added.`);
    return [];
  });
  if (sub === 'add') {
    const id = need(arg, 'agent id');
    const e = registry.find((x) => x.id === id);
    if (!e) throw new Error(`No "${id}" in the ACP registry. See "noctis agents". Agents outside it go under "agents" in ~/.kaizen/agents.json.`);
    const launch = await launchFor(e);
    if (!launch) throw new Error(`${e.name} is not installed here and has no npx/uvx package. Install it first${e.website || e.repository ? `: ${e.website ?? e.repository}` : ''}, then run this again.`);
    if (launch.via !== 'installed' && !yes) {
      const ok = await confirm(`Noctis will start ${e.name} with "${launch.command} ${launch.args.join(' ')}", which downloads it from ${launch.via === 'npx' ? 'npm' : 'PyPI'} on first use. Add it? [y/N] `);
      if (!ok) return void console.log('Not added.'), 1;
    }
    await saveAgent(e.id, { name: e.name, strengths: e.description, registry: e.id, acp: { command: launch.command, args: launch.args, ...(launch.env ? { env: launch.env } : {}) } });
    console.log(`Added ${e.name} (${launch.via === 'installed' ? launch.command : launch.via}). Kai can now give it parts; sign in to it once in a terminal if it needs an account.`);
    return 0;
  }
  const q = sub === 'search' ? (arg ?? '').toLowerCase() : '';
  const rows = await Promise.all(registry.filter((e) => !q || `${e.id} ${e.name} ${e.description}`.toLowerCase().includes(q)).map(async (e) => ({ e, launch: await launchFor(e) })));
  const mark = (id: string, via?: string) => (added.has(id) ? '●' : via === 'installed' ? '◐' : via ? '○' : '·');
  for (const x of extraAgents().filter((x) => !registry.some((e) => e.id === x.id))) console.log(`● ${x.id.padEnd(20)} ${x.adapter.name} (yours, ${x.def.api ? 'api' : x.def.acp ? 'acp' : 'cli'})`);
  for (const { e, launch } of rows.sort((a, b) => Number(added.has(b.e.id)) - Number(added.has(a.e.id)) || Number(b.launch?.via === 'installed') - Number(a.launch?.via === 'installed'))) {
    console.log(`${mark(e.id, launch?.via)} ${e.id.padEnd(20)} ${e.description.slice(0, 70)}`);
  }
  console.log('\n● added  ◐ installed here (noctis agents add <id>)  ○ runs via npx/uvx once added  · install it first');
  return 0;
}

function confirm(question: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY) return resolve(false);
    process.stdout.write(question);
    process.stdin.resume();
    process.stdin.once('data', (d) => {
      process.stdin.pause();
      resolve(/^y(es)?$/i.test(d.toString().trim()));
    });
  });
}

/** Read a secret from the terminal without echoing it. */
function readSecret(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) return reject(new Error('No terminal to type the token into. Set KAIZEN_NODE_TOKEN instead.'));
    process.stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    let value = '';
    const onData = (d: Buffer) => {
      for (const ch of d.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stdout.write('\n');
          return resolve(value.trim());
        }
        if (ch === '\u0003') {
          stdin.setRawMode(false);
          return reject(new Error('Cancelled.'));
        }
        if (ch === '\u007f') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

function need(v: string | undefined, what: string): string {
  if (!v) throw new Error(`Missing ${what}.`);
  return v;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: Error) => {
    console.error(`noctis: ${err.message}`);
    process.exit(1);
  },
);

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}
