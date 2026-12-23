import { existsSync } from 'node:fs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { availableHarnesses } from '../adapters/index.js';
import { applyProfiles, scanCapabilities, summarizeCapabilities } from './capabilities.js';
import type { ApproveProviderSwitch } from './provider-switch.js';
import { exclusions } from './exclude.js';
import { discoverMcp, discoverSkills, sharedSetupLine } from '../skills/discover.js';
import { loadProfiles } from './profiles.js';
import { loadParts, routingHistory } from './learn.js';
import { adapt, chainToSolo, forcedMode, loadPerson, noteFinished, noteMessage, personLine, updatePerson, type Adapted, type WorkMode } from './adapt.js';
import { gaugeLine, gauges, sumUsage } from './ledger.js';
import { loadConnectors, summarizeConnectors } from './connectors.js';
import type { FuelMap } from './router.js';
import type { Backend, Backends, ChatEvent, Turn } from './chat.js';
import { accountUnavailable, detectLimit } from './limits.js';
import { inFolder, metered } from './chat.js';
import { kaizenDir, loadConfig, updateConfig, type KaizenConfig } from './config.js';
import { decide, formatQuestions, managerBrain, managerSystem, type Decision, type Question, type Subtask } from './manager.js';
import { ignoreInKaizen, logManager } from './log.js';
import { loadMemory, remember } from './memory.js';
import { canResume, getPlan, latestPlan, orchestrate, planHeadline, planReport, savePlan, type OrchestraEvent, type PlanRecord } from './orchestrate.js';
import { loadPersona } from './persona.js';
import { listNodes, nodesSummary } from '../node/client.js';
import { classify } from './router.js';
import { signInStates, type AuthInfo } from './doctor.js';
import type { HarnessId, Usage } from './types.js';

/**
 * One turn with the manager, shared by the terminal, the browser/phone view and the Mac app:
 * understand → ask | reply | propose a plan → (on Start) run it. With `manager.approve: "auto"`
 * a plan starts at once. The caller shows events and supplies the person's answers when an
 * agent's question has to go to them.
 */
export type ManagerEvent =
  | ChatEvent
  | { type: 'ask'; text: string; questions: Question[] }
  | { type: 'proposal'; text: string; subtasks: Subtask[]; auto: false }
  /** The shape Noctis took for this request (solo = Kai codes, team = Kai manages) and why. */
  | { type: 'adapt'; mode: WorkMode; size: Adapted['size']; why: string }
  | { type: 'orchestra'; event: OrchestraEvent };

export interface ManagerTurn {
  message: string;
  history: Turn[];
  repo?: string;
  backends: Backends;
  emit: (e: ManagerEvent) => void;
  askPerson?: (question: string, subtaskId: string) => Promise<string | undefined>;
  approveProviderSwitch?: ApproveProviderSwitch;
  approveWorker?: Parameters<typeof orchestrate>[0]['approveWorker'];
  signal?: AbortSignal;
  /** The person spoke this and will hear the reply: keep it short and speakable. */
  voice?: boolean;
  /** Start a plan at once whatever `manager.approve` says (automations: no one is there to press Start). */
  autoStart?: boolean;
  /** The person picked a shape; otherwise Noctis adapts. */
  mode?: WorkMode;
  /** Whether this Noctis is running that plan now; lets "/resume plan-…" pick up one stopped mid-run. */
  isLive?: (planId: string) => boolean;
}

export interface TurnResult {
  decision: Decision;
  /** What to keep in the conversation history for this turn. */
  text: string;
  plan?: PlanRecord;
  /** A plan is waiting for Start or changes. */
  proposal?: boolean;
  /** No model could take this turn (signed out, nothing connected). Scripts need to see a failure. */
  unavailable?: boolean;
}

interface Pending {
  request: string;
  text: string;
  subtasks: Subtask[];
  at: number;
  /** What the planning call used, charged to the plan when it starts. */
  planning?: Usage;
  adapt?: Pick<Adapted, 'mode' | 'size'>;
}

let capsCache: { key: string; at: number; value: string } | undefined;

async function capabilities(available: HarnessId[], repo: string | undefined, config?: KaizenConfig): Promise<string> {
  const profiles = await loadProfiles(config);
  // An edited profile shows up on the next turn, not after the cache expires.
  const key = `${repo ?? ''}|${available.join(',')}|${JSON.stringify(profiles)}`;
  if (capsCache && capsCache.key === key && Date.now() - capsCache.at < 300_000) return capsCache.value;
  const ex = exclusions(repo);
  const [skills, mcp] = await Promise.all([discoverSkills({ repo, exclude: ex }).catch(() => []), discoverMcp({ repo, exclude: ex }).catch(() => [])]);
  const value = [summarizeCapabilities(applyProfiles(await scanCapabilities(available, repo), profiles)), sharedSetupLine(skills, mcp)].filter(Boolean).join('\n');
  capsCache = { key, at: Date.now(), value };
  return value;
}

/** True when Kai's last turn asked something or proposed a plan, so the reply goes back to the manager. */
export function awaitingManager(history: Turn[]): boolean {
  const last = history.at(-1);
  return last?.role === 'kai' && (last.ask === true || last.proposal === true);
}

const ABOUT_PLAN = /\b(plans?|parts?|steps?|again|instead|as (you|we|i) said|you (said|asked|mentioned))\b/i;

/**
 * True when a message carries on the conversation even though Kai's last turn was neither a question
 * nor a proposal ("I'm holding the plan until Codex is back"): it talks about the plan or says which
 * agent does what. Read on its own it can look like one small job, and planning would be skipped.
 */
export function repliesToKai(message: string, history: Turn[], agents: Iterable<string>): boolean {
  if (history.at(-1)?.role !== 'kai') return false;
  return ABOUT_PLAN.test(message) || [...agents].some((a) => new RegExp(`\\b${a.replace(/[^\w-]/g, '')}\\b`, 'i').test(message));
}

const START = /^\s*(\/start|start( it)?|go( ahead)?|yes|yep|yeah|y|ok(ay)?|sure|do it|ship it|lgtm|sounds good|run it)\s*[.!]*\s*$/i;

/** "/start", or a short yes right after a proposal. Anything longer is feedback on the plan. */
const RESUME = /^\s*(\/resume|resume( it| the plan)?|continue( the plan| it)?|carry on|keep going|try again|retry( it| the plan)?|pick up where (it|you) (left off|stopped))\s*[.!]*\s*$/i;

/** "/resume plan-…": that plan, from the app's Resume button. */
const RESUME_ID = /^\s*\/resume\s+(plan-[\w-]+)\s*$/i;

/** "/resume", "continue", "try again": the person wants the last unfinished plan carried on. */
export function isResume(message: string): boolean {
  return RESUME.test(message) || RESUME_ID.test(message);
}

/** The plan "/resume plan-…" names, if any. */
export function resumeTarget(message: string): string | undefined {
  return RESUME_ID.exec(message)?.[1];
}

export function isStart(message: string, history: Turn[]): boolean {
  if (/^\s*\/start\b/i.test(message)) return true;
  return history.at(-1)?.role === 'kai' && history.at(-1)?.proposal === true && START.test(message);
}

const pendingFile = (repo: string) => join(kaizenDir(repo), 'pending-plan.json');
const PENDING_TTL = 24 * 3600_000;

export async function loadPending(repo?: string): Promise<Pending | undefined> {
  if (!repo || !existsSync(pendingFile(repo))) return undefined;
  try {
    const p = JSON.parse(await readFile(pendingFile(repo), 'utf8')) as Pending;
    return Date.now() - p.at < PENDING_TTL ? p : undefined;
  } catch {
    return undefined;
  }
}

async function savePending(repo: string, p: Pending | undefined): Promise<void> {
  if (!p) {
    await unlink(pendingFile(repo)).catch(() => undefined);
    return;
  }
  await mkdir(kaizenDir(repo), { recursive: true });
  await ignoreInKaizen(repo, 'pending-plan.json');
  await writeFile(pendingFile(repo), JSON.stringify(p, null, 2));
}

/** The plan as the person sees it before it runs. */
export function formatProposal(text: string, subtasks: Subtask[]): string {
  const lines = subtasks.map((s, i) => `${i + 1}. ${s.title}${s.forge ? ` → makeshift ${s.forge.role}` : s.harness ? ` → ${s.harness}` : ''}${s.dependsOn?.length ? ` (after ${s.dependsOn.join(', ')})` : ''}`);
  return `${text}\n${lines.join('\n')}\nSay "start" to run it, or tell me what to change.`;
}

function requestOf(message: string, history: Turn[]): string {
  return history.length ? `${history.slice(-4).map((h) => `${h.role === 'user' ? 'Person' : 'Kai'}: ${h.text.slice(0, 300)}`).join('\n')}\nPerson: ${message}` : message;
}

const authReady = (b: Backend, auth: ReadonlyMap<string, AuthInfo>) => auth.get(b.id.split(':')[0]!)?.state !== 'signed-out';

export function availableManager(backends: Array<Backend | undefined>, auth: ReadonlyMap<string, AuthInfo>, status: (text: string) => void, approveSwitch?: ApproveProviderSwitch): Backend | undefined {
  const candidates = [...new Map(backends.filter((b): b is Backend => Boolean(b)).map((b) => [b.id, b])).values()];
  const ready = candidates.filter((b) => authReady(b, auth));
  if (!ready.length) return undefined;
  const unavailable = new Set<string>();
  const declined = new Set<string>();
  let current = candidates[0]!;
  return {
    get id() { return authReady(current, auth) ? current.id : ready[0]!.id; },
    get label() { return authReady(current, auth) ? current.label : ready[0]!.label; },
    async ask(prompt, opts) {
      let failed: Backend | undefined = unavailable.has(current.id) || !authReady(current, auth) ? current : undefined;
      for (const backend of [current, ...ready.filter((b) => b.id !== current.id)]) {
        if (!authReady(backend, auth) || unavailable.has(backend.id) || declined.has(backend.id)) continue;
        if (failed && approveSwitch && !(await approveSwitch({ from: failed, to: backend, signal: opts.signal }))) {
          declined.add(backend.id);
          continue;
        }
        if (opts.signal?.aborted) throw opts.signal.reason;
        current = backend;
        let streamed = false;
        try {
          return await backend.ask(prompt, {
            ...opts,
            onDelta: opts.onDelta && ((text) => { streamed = true; opts.onDelta?.(text); }),
          });
        } catch (err) {
          const message = (err as Error).message;
          const account = accountUnavailable(message);
          const limit = account ? undefined : detectLimit(message);
          if (opts.signal?.aborted || streamed || !(account || limit || /\b(?:401|402|403|429|50[234]|unauthorized|unauthenticated|overloaded|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOENT)\b|sign[ -]?in|log[ -]?in|not authenticated|fetch failed|Claude Code exited|Codex returned nothing/i.test(message))) throw err;
          unavailable.add(backend.id);
          failed = backend;
        }
      }
      const guidance = 'Open Settings to connect a model, then try again.';
      status(guidance);
      throw new ManagerUnavailable(guidance);
    },
  };
}

class ManagerUnavailable extends Error {}

export async function managerTurn(t: ManagerTurn): Promise<TurnResult> {
  const t0 = Date.now();
  const [detected, config] = await Promise.all([availableHarnesses(t.repo), t.repo ? loadConfig(t.repo) : Promise.resolve(undefined)]);
  // Keep installed agents with unknown auth eligible for recovery. Known signed-out agents are skipped.
  const signIn = await signInStates([...detected]).catch(() => new Map<string, AuthInfo>());
  const signedIn = [...detected].filter((h) => signIn.get(h)?.state === 'signed-in');
  const unsure = [...detected].filter((h) => (signIn.get(h)?.state ?? 'unknown') === 'unknown');
  const availableSet = new Set<HarnessId>([...signedIn, ...unsure]);
  const available = [...availableSet];
  const status = (text: string) => t.emit({ type: 'provider-status', text });
  const replyWithoutModel = (text: string): TurnResult => {
    t.emit({ type: 'final', text, model: 'Noctis', ms: Date.now() - t0 });
    return { decision: { action: 'reply', text }, text };
  };
  const target = resumeTarget(t.message);
  if (target && t.repo) {
    const plan = await getPlan(t.repo, target);
    if (!plan) return replyWithoutModel('That plan could not be found in this project.');
    if (!canResume(plan, t.isLive)) {
      const text = plan.status === 'running' ? 'This plan is still running.'
        : plan.status === 'kept' ? 'This plan was already kept.'
        : plan.status === 'dropped' ? 'This plan was already dropped.'
        : 'This plan has no remaining steps.';
      return replyWithoutModel(text);
    }
  }
  const found = availableManager(
    [await managerBrain(t.backends, config), t.backends.top, t.backends.strong, t.backends.other, ...(t.backends.additional ?? []), t.backends.local ?? t.backends.fast],
    signIn, status, t.approveProviderSwitch,
  );
  // The brain thinks in this repo's folder, never in whatever folder the server was started from.
  const brain = found && inFolder(found, t.repo);
  if (!brain) {
    const signedOut = [...signIn].filter(([, info]) => info.state === 'signed-out').map(([id]) => id === 'claude' ? 'Claude' : id === 'codex' ? 'Codex' : id);
    const text = signedOut.length ? `${signedOut.join(', ')} ${signedOut.length === 1 ? 'needs' : 'need'} sign-in. Open Settings to reconnect, then try again.`
      : 'Connect an agent in Settings to get started.';
    status(text);
    return { ...replyWithoutModel(text), unavailable: true };
  }
  t.emit({ type: 'lane', lane: 'task', model: brain.label });
  const linked = t.repo ? await listNodes() : [];
  const [caps, memory, persona, nodes, fuelGauges, connectorMap] = await Promise.all([
    capabilities(available, t.repo, config), loadMemory(t.repo), loadPersona(t.repo, config), nodesSummary(linked),
    gauges(available, { lowPct: config?.fuel?.lowPct }).catch(() => []),
    loadConnectors(config).catch(() => ({})),
  ]);
  const connectorNames = Object.keys(connectorMap);
  const connectors = connectorNames.length ? { names: connectorNames, text: summarizeConnectors(connectorMap) } : undefined;
  const fuelMap: FuelMap = new Map(fuelGauges.map((g) => [g.harness, g]));
  const known = fuelGauges.filter((g) => g.state !== 'unknown');
  // An agent with no usage gauge but a confirmed sign-in is ready: say so, or the manager treats a
  // missing gauge as a missing sign-in and refuses a perfectly good agent.
  const gaugeless = available.filter((h) => !known.some((g) => g.harness === h)).map((h) => `- ${h}: ${signIn.get(h)?.state === 'signed-in' ? `signed in${signIn.get(h)?.method ? ` (${signIn.get(h)!.method})` : ''}, ready; no usage gauge, so treat it as available` : 'sign-in could not be confirmed; give it only small parts when nothing else fits'}`);
  const fuel = known.length || gaugeless.length ? [...known.map((g) => `- ${gaugeLine(g)}`), ...gaugeless].join('\n') : undefined;

  const run = async (p: Pending, decision: Decision, resume?: PlanRecord): Promise<TurnResult> => {
    if (!resume) await savePending(t.repo!, undefined);
    t.emit({ type: 'status', text: p.text });
    const plan = await orchestrate({
      repo: t.repo!, request: p.request, text: p.text, subtasks: p.subtasks, config: config!, available: availableSet,
      brain, ...(p.planning ? { planning: p.planning } : {}), fast: t.backends.fast, memory, capabilities: caps, askPerson: t.askPerson, approveWorker: t.approveWorker, approveProviderSwitch: t.approveProviderSwitch, signal: t.signal, nodes: linked, fuel: fuelMap,
      connectors: connectorMap, judge: t.backends.other && authReady(t.backends.other, signIn) ? inFolder(t.backends.other, t.repo) : brain, ...(resume ? { resume } : {}),
      onEvent: (event) => t.emit({ type: 'orchestra', event }),
    });
    if (p.adapt) {
      plan.adapt = { mode: p.adapt.mode, size: p.adapt.size };
      await savePlan(t.repo!, plan);
      // Parts the person stopped, or that ran out of usage, say nothing about the shape.
      if (!plan.stopped && !plan.waiting) {
        const passed = plan.subtasks.length > 0 && plan.subtasks.every((s) => s.status === 'passed');
        const tokens = (plan.usage?.inputTokens ?? 0) + (plan.usage?.outputTokens ?? 0);
        await updatePerson((x) => noteFinished(x, p.adapt!, { passed, tokens, parts: plan.subtasks.length }));
      }
    }
    const text = `${planHeadline(plan)}\n${planReport(plan)}`;
    t.emit({ type: 'final', text, model: brain.label, ms: Date.now() - t0 });
    return { decision, text, plan };
  };

  // "resume", "continue", "try again": carry on the last plan that did not fully pass, without
  // explaining it again. Passed parts stay; the rest run again from where they got to.
  if (t.repo && !isStart(t.message, t.history) && isResume(t.message)) {
    const id = resumeTarget(t.message);
    const last = id ? await getPlan(t.repo, id) : await latestPlan(t.repo, (p) => p.status !== 'running');
    if (id && (!last || !canResume(last, t.isLive))) {
      const text = !last ? `There is no plan called ${id}.`
        : last.status === 'running' ? `${id} is still running.`
        : `${id} has nothing to resume: ${last.status === 'kept' ? 'it was kept' : last.status === 'dropped' ? 'it was dropped' : 'every part passed'}.`;
      t.emit({ type: 'final', text, model: brain.label, ms: Date.now() - t0 });
      return { decision: { action: 'reply', text }, text };
    }
    if (last && canResume(last, t.isLive)) {
      const left = last.subtasks.filter((s) => !s.combine && s.status !== 'passed');
      const text = `Picking up "${last.request.split('\n').at(-1)!.replace(/^Person: /, '').slice(0, 80)}" where it stopped: ${left.length} part${left.length > 1 ? 's' : ''} to go (${left.map((s) => s.title).slice(0, 4).join(', ')}${left.length > 4 ? ', …' : ''}).`;
      return run({ request: last.request, text, subtasks: last.subtasks, at: Date.now() }, { action: 'plan', text, subtasks: last.subtasks }, last);
    }
  }
  const started = isStart(t.message, t.history);
  // Automations are not the person, so they teach nothing about them.
  if (!t.autoStart) await updatePerson((p) => noteMessage(p, t.message, t.history, started, t.voice === true));
  if (started) {
    const p = await loadPending(t.repo);
    if (p) return run(p, { action: 'plan', text: p.text, subtasks: p.subtasks });
    const text = 'There is no plan waiting. Tell me what you want built.';
    t.emit({ type: 'final', text, model: brain.label, ms: Date.now() - t0 });
    return { decision: { action: 'reply', text }, text };
  }

  const person = await loadPerson();
  const forced = forcedMode(t.message);
  const message = forced.message || t.message;
  // A reply to Kai's question or plan belongs to that conversation, so the manager keeps it.
  const set = process.env.KAIZEN_ADAPT === 'off' ? false : config?.manager?.adapt;
  const shape = t.repo && set !== false
    ? adapt(message, person, {
      force: t.mode ?? forced.mode ?? (set === 'solo' || set === 'team' ? set : undefined),
      agents: available.length,
      needsManager: t.autoStart || awaitingManager(t.history) || repliesToKai(message, t.history, available) || !message.trim() || [...linked.map((n) => n.name), ...connectorNames].some((n) => new RegExp(`\\b${n.replace(/[^\w-]/g, '')}\\b`, 'i').test(message)),
    })
    : undefined;
  if (shape) t.emit({ type: 'adapt', mode: shape.mode, size: shape.size, why: shape.why });
  const adapted = shape && { mode: shape.mode, size: shape.size };

  if (shape?.mode === 'solo' && available.length) {
    // Kai codes: the request itself is the one part, no planning call. Routing, worktree, verify,
    // recovery through the manager and keep/drop are exactly as for a plan.
    const subtasks: Subtask[] = [{ id: 'a', title: message.slice(0, 80), kind: classify(message), prompt: message, skills: [], files: [], dependsOn: [] }];
    const text = `On it myself: ${shape.why}.`;
    const pending: Pending = { request: requestOf(message, t.history), text, subtasks, at: Date.now(), adapt: adapted };
    if (config?.manager?.approve === 'auto' || t.autoStart) return run(pending, { action: 'plan', text, subtasks });
    await savePending(t.repo!, pending);
    const said = formatProposal(text, subtasks);
    t.emit({ type: 'proposal', text: said, subtasks, auto: false });
    t.emit({ type: 'final', text: said, model: brain.label, ms: Date.now() - t0 });
    return { decision: { action: 'plan', text, subtasks }, text: said, proposal: true };
  }

  t.emit({ type: 'status', text: `${brain.label} is working out what you need…` });
  const about = personLine(person);
  const record = config?.learn === false ? '' : routingHistory(await loadParts(t.repo ? [t.repo] : []).catch(() => []), message);
  const ctx = { available, capabilities: caps, memory: about ? `${memory}\n${about}` : memory, persona, nodes, fuel, connectors, inRepo: Boolean(t.repo), maxParts: config?.manager?.maxParts, ...(record ? { record } : {}) };
  let result: Awaited<ReturnType<typeof decide>>;
  // Changing a proposal plans again: the calls behind the earlier version still count.
  let planning = t.history.at(-1)?.proposal ? (await loadPending(t.repo))?.planning : undefined;
  try {
    result = await decide(message, t.history, ctx, metered(brain, (u) => { planning = sumUsage(planning, u); }), t.signal, t.voice);
  } catch (err) {
    if (err instanceof ManagerUnavailable) return replyWithoutModel(err.message);
    throw err;
  }
  const { raw, prompt, ...decision } = result;
  await remember(t.repo, decision.remember, decision.forget);
  await logManager(t.repo, { kind: 'decide', prompt, system: managerSystem(ctx), raw, action: decision.action, model: brain.label }, config?.manager?.log !== false);

  if (decision.action === 'reply') {
    t.emit({ type: 'delta', text: decision.text });
    t.emit({ type: 'final', text: decision.text, model: brain.label, ms: Date.now() - t0 });
    return { decision, text: decision.text };
  }
  if (decision.action === 'ask') {
    const text = formatQuestions(decision);
    t.emit({ type: 'ask', text, questions: decision.questions });
    t.emit({ type: 'final', text, model: brain.label, ms: Date.now() - t0 });
    return { decision, text };
  }

  // A chain of dependent parts runs as one: handing off between agents mid-chain only loses context.
  const chain = config?.manager?.adapt === 'team' ? undefined : chainToSolo(decision.subtasks);
  if (chain) {
    decision.text = `${decision.text} These steps each need the one before, so one agent does them in order instead of handing off between them.`;
    decision.subtasks = [chain];
  }
  const pending: Pending = { request: requestOf(message, t.history), text: decision.text, subtasks: decision.subtasks, at: Date.now(), ...(planning ? { planning } : {}), ...(adapted ? { adapt: chain ? { mode: 'solo', size: adapted.size } : adapted } : {}) };
  if (config?.manager?.approve === 'auto' || t.autoStart) return run(pending, decision);
  await savePending(t.repo!, pending);
  const text = formatProposal(decision.text, decision.subtasks);
  t.emit({ type: 'proposal', text, subtasks: decision.subtasks, auto: false });
  t.emit({ type: 'final', text, model: brain.label, ms: Date.now() - t0 });
  return { decision, text, proposal: true };
}

/** Flip auto-start for this repo; returns the new mode. */
export async function setApprove(repo: string, mode: 'ask' | 'auto'): Promise<'ask' | 'auto'> {
  await updateConfig(repo, (raw) => { raw.manager = { ...(raw.manager ?? {}), approve: mode }; });
  return mode;
}
