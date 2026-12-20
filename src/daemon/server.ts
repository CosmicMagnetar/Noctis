import { ProviderSwitches, SWITCH_DECISIONS } from './provider-switch.js';
import { DirectSessions } from './direct.js';
import { openDirectSession } from '../core/direct-session.js';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { assetsDir } from '../cli/pet.js';
import { kaizenDir } from '../core/config.js';
import { loadLayout, saveLayout } from '../core/officeLayout.js';
import { decide } from '../core/review.js';
import { keepOrDrop, VERDICT } from '../core/verdict.js';
import { availableHarnesses, detectAll } from '../adapters/index.js';
import { exclusions, savedExclusions, saveExclusions } from '../core/exclude.js';
import { PROVIDERS } from '../core/providers.js';
import { loadConfig, updateConfig } from '../core/config.js';
import { gauges } from '../core/ledger.js';
import { loadProfiles, profilesFile, saveProfilesFile, type AgentProfiles } from '../core/profiles.js';
import { loadLocal } from '../core/local.js';
import { loadConnectors } from '../core/connectors.js';
import { dropDraft, listDrafts, sendDraft } from '../core/drafts.js';
import { doctor, type DoctorReport } from '../core/doctor.js';
import { pluginCatalog } from '../mods/store.js';
import { classify } from '../core/router.js';
import { parseRunTarget } from '../cli/commands.js';
import { routeOrForge } from '../core/forge.js';
import { executeRun } from '../core/run.js';
import { fixPrompt, foldFix } from '../core/fix.js';
import type { HarnessId } from '../core/types.js';
import { classifyIntent, deliberate, fastReply, pickBackends, type Backends, type ChatEvent, type Turn } from '../core/chat.js';
import { RunStore } from '../core/store.js';
import { decidePlan, getPlan, latestPlan } from '../core/orchestrate.js';
import { branchChanges, listPlans, planSession, runSession, sessions } from '../core/sessions.js';
import { catalog, shareAll, shareSkill } from '../skills/catalog.js';
import { discoverMcp, discoverSkills, matchSkillCommand, skillHarness, skillPrompt } from '../skills/discover.js';
import { loadPerson, personReport, resetPerson } from '../core/adapt.js';
import { callTurn, spokenStatus, type CallContext } from '../core/call.js';
import { interruptPart, livePlan, messagePart, SteerError } from '../core/steer.js';
import { availableManager, awaitingManager, loadPending, managerTurn, setApprove, type ManagerEvent } from '../core/turn.js';
import { pickTranscriber } from '../core/voice.js';
import { detectEngines, ENGINES, engineOrder, parseSpeak, parseKaiVoice, DEFAULT_KAI_VOICE, synthesize } from '../core/tts.js';
import { nodeRoutes } from '../node/serve.js';
import { allDrafts, decideNodeDraft } from '../node/client.js';
import { createApp } from './app.js';
import { automationStatus, checkHookToken, loadAutomations, Scheduler, setEnabled, whenKind } from '../core/automations.js';
import { installPlugin, localMarketplace, marketplace } from './marketplace.js';
import { authorise } from './devices.js';
import { keysVersion } from '../core/keys.js';
import { httpsStatus } from './https.js';
import { newPairing, notify, setServePort } from './phone.js';
import { qrTerminal } from './qr.js';

export interface ServeOptions {
  repo: string;
  port: number;
  host: string;
  /** Run ~/.kaizen/automations.json here. Default true. */
  automations?: boolean;
}

/** A stable per-repo token, kept in .kaizen/ (git-ignored). Sent as a bearer header, never in a query string. */
export async function loadToken(repo: string): Promise<string> {
  const file = join(kaizenDir(repo), 'serve-token');
  await ensureIgnored(repo);
  if (existsSync(file)) return (await readFile(file, 'utf8')).trim();
  const token = randomBytes(18).toString('base64url');
  await mkdir(kaizenDir(repo), { recursive: true });
  await writeFile(file, token + '\n', { mode: 0o600 });
  return token;
}

/** Keep secrets and scratch out of git even in repos that never ran `kaizen init`. */
export async function ensureIgnored(repo: string): Promise<void> {
  const file = join(kaizenDir(repo), '.gitignore');
  const want = ['serve-token', 'worktrees/', 'runs/'];
  const have = existsSync(file) ? (await readFile(file, 'utf8')).split('\n') : [];
  const missing = want.filter((w) => !have.includes(w));
  if (!missing.length) return;
  await mkdir(kaizenDir(repo), { recursive: true });
  await writeFile(file, [...have.filter(Boolean), ...missing].join('\n') + '\n');
}

function send(res: ServerResponse, status: number, body: unknown, type = 'application/json'): void {
  // The sprite is served separately; everything else is no-store.
  res.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

async function readBody(req: IncomingMessage, limit = 16_384): Promise<any> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new Error('Request too large.');
    chunks.push(c as Buffer);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

async function readRaw(req: IncomingMessage, limit: number): Promise<Buffer> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new Error('Recording too long.');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

/** POST /api/hooks/<id> with "Authorization: Bearer <that automation's token>". The same answer for an unknown id and a wrong token. */
async function hook(req: IncomingMessage, res: ServerResponse, id: string, scheduler?: Scheduler): Promise<void> {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST to start this automation.' });
  const given = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '') || String(req.headers['x-kaizen-hook-token'] ?? '');
  const a = (await loadAutomations()).automations.find((x) => x.id === id);
  const ok = await checkHookToken(id, given);
  if (!a || !ok || whenKind(a.when) !== 'webhook') return send(res, 401, { error: 'Unknown hook or wrong token.' });
  if (a.enabled === false) return send(res, 409, { error: `${id} is disabled.` });
  if (!scheduler) return send(res, 503, { error: 'Automations run only inside "kaizen serve".' });
  const body = (await readRaw(req, 16_384)).toString('utf8').trim();
  void scheduler.trigger(id, 'webhook', body || undefined);
  return send(res, 202, { queued: true, id });
}

export function createHandler(repo: string, token: string, scheduler?: Scheduler) {
  const store = new RunStore(repo);
  const liveDirect = new DirectSessions();
  const switches = new ProviderSwitches(repo);
  const conversational = (backends: Backends, preferred = backends.fast) =>
    availableManager([preferred, backends.strong, backends.top, backends.other, ...(backends.additional ?? []), backends.local],
      new Map(), () => undefined, switches.approve);
  const approveWorker: NonNullable<Parameters<typeof managerTurn>[0]['approveWorker']> = (scope) => {
    const answer = liveDirect.approveWorker(scope);
    if (!scope.signal.aborted && scope.text.length <= 16_000) notify('agent-ask', { title: scope.title });
    return answer;
  };
  const approving = () => new Set(liveDirect.requests().flatMap(({ planId, subtaskId }) =>
    planId && subtaskId ? [`${planId}:${subtaskId}`] : []));
  let sprite: Buffer | undefined;
  let report: { at: number; value: Promise<DoctorReport> } | undefined;
  let active: string | undefined; // one run at a time per repo
  let cached: { v: number; value: Promise<Backends> } | undefined;
  /** The chat models, chosen once and again after an API key changes. */
  const models = () => (cached?.v === keysVersion() ? cached : (cached = { v: keysVersion(), value: pickBackends() })).value;
  // Questions agents escalated to the person, waiting for POST /api/answer.
  const pending = new Map<string, (answer: string | undefined) => void>();
  // The same questions with what a phone needs to show them after its stream is gone.
  const asks = new Map<string, { askId: string; id: string; question: string; at: number }>();
  // The running plan's stop switch. A plan outlives the page or phone that started it.
  let planAbort: AbortController | undefined;
  /** Push the person when a plan event needs them. Wording is fixed in push.ts; no free text but titles. */
  const pushFor = (e: ManagerEvent) => {
    if (e.type === 'proposal') notify('plan-ready', { count: e.subtasks.length, title: e.text });
    if (e.type !== 'orchestra') return;
    const o = e.event;
    if (o.type === 'done') {
      const ok = o.plan.subtasks.filter((x) => x.status === 'passed').length;
      notify(ok ? 'run-done' : 'run-failed', { title: `${ok} of ${o.plan.subtasks.length} parts verified` });
      if (o.plan.drafts) notify('drafts', { count: o.plan.drafts });
    }
  };
  type AskEvent = { type: 'agent-ask'; askId: string; id: string; question: string };
  const askPerson = (emit: (e: AskEvent) => void, title: (id: string) => string | undefined) => (question: string, id: string) => new Promise<string | undefined>((resolve) => {
    const askId = randomBytes(6).toString('hex');
    const done = (a: string | undefined) => { clearTimeout(timer); pending.delete(askId); asks.delete(askId); resolve(a); };
    const timer = setTimeout(() => done(undefined), 15 * 60_000);
    pending.set(askId, done);
    asks.set(askId, { askId, id, question, at: Date.now() });
    emit({ type: 'agent-ask', askId, id, question });
    notify('agent-ask', { title: title(id) });
  });
  const node = nodeRoutes(repo);
  const startRun = async (task: string, harness?: HarnessId): Promise<string> => {
    if (active) throw Object.assign(new Error(`A run is already in progress (${active}).`), { status: 409 });
    const config = await loadConfig(repo);
    const kind = classify(task);
    const available = await availableHarnesses(repo);
    const fuel = new Map((await gauges([...available], { lowPct: config.fuel?.lowPct }).catch(() => [])).map((g) => [g.harness, g]));
    const profile = await routeOrForge(kind, task, available, config, { harness }, { fuel, agents: await loadProfiles(config) });
    return new Promise<string>((resolve, reject) => {
      executeRun({ repo, task, kind, profile, config, onStart: (id) => { active = id; resolve(id); } })
        .then((r) => notify(r.status === 'passed' ? 'run-done' : 'run-failed', { title: r.title || task }))
        .catch(reject)
        .finally(() => { active = undefined; });
    });
  };
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://local');
    try {
      if (req.method === 'GET' && url.pathname === '/kai.png') {
        sprite ??= await readFile(join(assetsDir(), 'kai-sheet.png'));
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' });
        return void res.end(sprite);
      }
      if (url.pathname === '/favicon.ico') return void res.writeHead(204).end();
      if (!url.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' });
      // Webhooks carry their automation's own token, not the serve token, so Zapier or a phone shortcut never holds the main one.
      const hm = url.pathname.match(/^\/api\/hooks\/([a-z0-9][a-z0-9-]{0,47})$/);
      if (hm) return hook(req, res, hm[1]!, scheduler);
      const who = await authorise(req, token);
      if (!who) return send(res, 401, { error: 'Enter the token printed by "kaizen serve", or pair this phone.' });
      if (who.kind === 'device' && url.pathname.startsWith('/api/node/')) return send(res, 403, { error: 'Phones cannot act as a node.' });
      if (await node(req, res, url)) return;

      if (url.pathname === '/api/office/layout') {
        // Where furniture stands in this project's 3D office. POST { size, pieces }; pieces: null resets that size.
        if (req.method === 'POST') {
          const body = await readBody(req, 32_000);
          try {
            return send(res, 200, { layout: await saveLayout(repo, body.size, body.pieces === null ? null : body.pieces) });
          } catch (err) {
            return send(res, 400, { error: (err as Error).message });
          }
        }
        return send(res, 200, { layout: loadLayout(repo) });
      }
      if (req.method === 'GET' && url.pathname === '/api/runs') return send(res, 200, await store.list(30));
      if (req.method === 'POST' && url.pathname === '/api/runs') {
        const body = await readBody(req);
        const task = String(body.task ?? '').trim();
        if (!task || task.length > 2000) return send(res, 400, { error: 'Give a task between 1 and 2000 characters.' });
        try {
          return send(res, 202, { id: await startRun(task, body.harness) });
        } catch (err) {
          return send(res, (err as { status?: number }).status ?? 400, { error: (err as Error).message });
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/chat') {
        // Streams newline-delimited JSON: lane, deltas, debate voices, then final (or a started run).
        const body = await readBody(req, 64_000);
        const message = String(body.message ?? '').trim();
        if (!message || message.length > 8000) return send(res, 400, { error: 'Say something between 1 and 8000 characters.' });
        const history: Turn[] = Array.isArray(body.history) ? body.history.slice(-8).map((t: Turn) => ({ role: t.role === 'kai' ? 'kai' : 'user', text: String(t.text ?? '').slice(0, 2000), ...(t.ask === true ? { ask: true } : {}), ...(t.proposal === true ? { proposal: true } : {}) })) : [];
        res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        const emit = (e: ChatEvent | ManagerEvent | { type: 'run'; id: string; kind: string } | { type: 'agent-ask'; askId: string; id: string; question: string }) => {
          if (!res.writableEnded) res.write(JSON.stringify(e) + '\n');
        };
        const ac = new AbortController();
        res.on('close', () => { if (!res.writableEnded) ac.abort(); });
        try {
          const voice = body.voice === true;
          // Keep and drop work the same from the phone, the browser and scripts as in the terminal.
          const verdict = VERDICT.exec(message);
          if (verdict) {
            const { text } = await keepOrDrop(repo, verdict[1]!.toLowerCase() === 'keep', verdict[2]);
            emit({ type: 'final', text, model: 'ellery', ms: 0 });
            return void res.end();
          }
          // "/frontend-design …": a Claude Code or Codex skill, command or prompt, run as one task.
          const skill = /^\/(?!(run|task|work|start|resume|think|deep|fast|chat)\b)/i.test(message) ? matchSkillCommand(message, await discoverSkills({ repo, exclude: exclusions(repo) })) : undefined;
          if (skill) {
            const ready = [...(await availableHarnesses(repo))];
            const harness = typeof body.harness === 'string' && ready.includes(body.harness) ? body.harness : skillHarness(skill.skill, ready);
            if (!harness) throw new Error('No agent is ready to run it.');
            const id = await startRun(await skillPrompt(skill.skill, skill.args, harness), harness);
            emit({ type: 'run', id, kind: classify(skill.args || skill.skill.description) });
            return void res.end();
          }
          const chatOnly = body.intent === 'chat' || /^\/(chat|fast)\b/i.test(message);
          const selected = body.intent === 'work' ? 'work' : chatOnly ? 'chat' : body.mode === 'think' ? 'think' : body.mode === 'fast' ? 'fast' : 'auto';
          const intent = classifyIntent(message, selected);
          const answeringPlan = !chatOnly && !/^\/work\b/i.test(message) && awaitingManager(history);
          const direct = /^\/(run|task)\b/i.test(message);
          // "/resume plan-…" from the Work board goes to the manager as it is, like "/start".
          const start = /^\/(start|resume)\b/i.test(message);
          if (!direct && (start || intent.lane === 'task' || answeringPlan)) {
            if (active) throw new Error(`Ellery is still working on ${active}. Wait for it, or answer its question.`);
            active = 'a plan';
            // Closing the page (or locking the phone) no longer stops a plan: Stop does.
            planAbort = new AbortController();
            const stop = planAbort;
            const titles = new Map<string, string>();
            const picked = typeof body.harness === 'string' && body.harness ? `\n(The person picked ${body.harness} for this.)` : '';
            try {
              await managerTurn({
                message: start ? message : (answeringPlan ? message : intent.prompt) + picked,
                history,
                repo,
                mode: body.shape === 'solo' || body.shape === 'team' ? body.shape : undefined,
                backends: await models(),
                signal: stop.signal,
                isLive: (id) => Boolean(livePlan(id)),
                voice,
                emit: (e) => {
                  pushFor(e);
                  if (e.type === 'orchestra' && e.event.type === 'plan') for (const s of e.event.plan.subtasks) titles.set(s.id, s.title);
                  // Run events are many and noisy: send only the ones with text.
                  if (e.type === 'orchestra' && e.event.type === 'run-event' && !e.event.event.text) return;
                  if (e.type === 'orchestra' && e.event.type === 'agent-ask') return; // sent with its answer id below
                  emit(e);
                },
                askPerson: askPerson(emit, (id) => titles.get(id)),
                approveWorker,
                approveProviderSwitch: switches.approve,
              });
            } finally {
              active = undefined;
              if (planAbort === stop) planAbort = undefined;
            }
          } else if (intent.lane === 'task') {
            const selected = direct && intent.prompt.startsWith('@')
              ? parseRunTarget(intent.prompt, await availableHarnesses(repo))
              : { task: intent.prompt, harness: body.harness };
            if ('unknown' in selected && selected.unknown) throw new Error(`Agent ${selected.unknown} is unavailable. Open Agents to see what can run.`);
            if (!selected.task) throw new Error('Enter a task for the selected agent.');
            const id = await startRun(selected.task, selected.harness);
            emit({ type: 'run', id, kind: intent.kind ?? 'implement' });
          } else {
            const b = await models();
            if (intent.lane === 'think') await deliberate(intent.prompt, history, {
              ...b,
              fast: conversational(b),
              strong: conversational(b, b.strong),
              top: conversational(b, b.top),
              other: b.other ? conversational(b, b.other) : undefined,
            }, intent.depth ?? 1, emit, ac.signal, voice);
            else await fastReply(intent.prompt, history, b, emit, ac.signal, voice, switches.approve);
          }
        } catch (err) {
          emit({ type: 'error', text: (err as Error).message });
        }
        return void res.end();
      }
      if (url.pathname === '/api/provider-switches') {
        if (req.method === 'GET') return send(res, 200, { ...(await switches.settings()), requests: switches.requests() });
        if (req.method === 'POST') {
          const body = await readBody(req);
          if (body.mode === 'ask' || body.mode === 'auto') {
            await switches.setMode(body.mode);
          } else if (body.clear === true) {
            await switches.clearRules();
          } else if (typeof body.id === 'string' && SWITCH_DECISIONS.includes(body.decision)) {
            if (!(await switches.answer(body.id, body.decision))) return send(res, 404, { error: 'That switch is no longer waiting.' });
          } else return send(res, 400, { error: 'Choose a provider switch decision or mode.' });
          return send(res, 200, { ...(await switches.settings()), requests: switches.requests() });
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/answer') {
        const body = await readBody(req);
        const resolve = pending.get(String(body.id ?? ''));
        if (!resolve) return send(res, 404, { error: 'That question is no longer waiting.' });
        resolve(String(body.text ?? '').slice(0, 4000));
        return send(res, 200, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/api/direct') return send(res, 200, { session: liveDirect.active() });
      if (req.method === 'POST' && url.pathname === '/api/direct') {
        if (who.kind === 'device') return send(res, 403, { error: 'Start live sessions from the computer.' });
        const body = await readBody(req);
        const harness = body.harness;
        if (harness !== 'claude' && harness !== 'codex') return send(res, 400, { error: 'Choose Claude or Codex for a live session.' });
        const resume = typeof body.resume === 'string' && /^[\w-]{1,128}$/.test(body.resume) ? body.resume : undefined;
        if (body.resume !== undefined && !resume) return send(res, 400, { error: 'Enter a valid native session ID.' });
        return send(res, 201, await liveDirect.open(harness, () => openDirectSession(repo, harness, { resume })));
      }
      if (req.method === 'POST' && url.pathname === '/api/direct/answer') {
        const body = await readBody(req);
        const action = body.action;
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!['allow', 'refuse', 'text'].includes(action) || (action === 'text' && (!text || text.length > 4000))) {
          return send(res, 400, { error: 'Choose Allow once, Refuse, or enter an answer.' });
        }
        const answer = action === 'text' ? { type: 'text' as const, text } : action === 'allow' ? { type: 'allow' as const } : { type: 'refuse' as const };
        if (!await liveDirect.answer(String(body.id ?? ''), answer)) return send(res, 404, { error: 'That request is no longer waiting.' });
        return send(res, 200, { ok: true });
      }
      const liveSession = url.pathname.match(/^\/api\/direct\/([a-f0-9-]{36})$/);
      if (liveSession && req.method === 'GET') {
        const after = Number(url.searchParams.get('after') ?? 0);
        if (!Number.isSafeInteger(after) || after < 0) return send(res, 400, { error: 'Invalid event cursor.' });
        const status = liveDirect.status(liveSession[1]!, after);
        return status ? send(res, 200, status) : send(res, 404, { error: 'This session is unavailable.' });
      }
      if (liveSession && req.method === 'POST') {
        if (who.kind === 'device') return send(res, 403, { error: 'Control the live session from the computer or answer requests from Inbox.' });
        const body = await readBody(req);
        const action = body.action;
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!['send', 'interrupt', 'close'].includes(action) || (action === 'send' && (!text || text.length > 12_000))) {
          return send(res, 400, { error: 'Choose a session action or enter a message.' });
        }
        if (!await liveDirect.control(liveSession[1]!, action, text)) return send(res, 404, { error: 'This session is unavailable.' });
        return send(res, 200, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/api/inbox') {
        // Everything waiting on the person, for the phone: questions, a plan to start, drafts, the plan's state.
        const [proposal, plan, drafts] = await Promise.all([loadPending(repo), latestPlan(repo), listDrafts({ status: 'pending' })]);
        return send(res, 200, {
          approvals: liveDirect.requests(),
          asks: [...asks.values()].map((a) => ({ ...a, title: plan?.subtasks.find((s) => s.id === a.id)?.title ?? null })),
          proposal: proposal ? { text: proposal.text, subtasks: proposal.subtasks.map((s) => ({ title: s.title, harness: s.harness ?? null })), at: proposal.at } : null,
          plan: plan ? { id: plan.id, text: plan.text, status: plan.status, parts: plan.subtasks.map((s) => ({ id: s.id, title: s.title, status: s.status, harness: s.harness })) } : null,
          drafts: drafts.map((d) => ({ id: d.id, connector: d.connector, tool: d.tool, summary: d.summary, title: d.title ?? null, planId: d.planId ?? null, at: d.at })),
          running: Boolean(active),
          stoppable: Boolean(planAbort),
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/plan/start') {
        // Start the plan waiting for Start, without a chat stream: the phone follows it through /api/inbox and push.
        if (active) return send(res, 409, { error: `Ellery is still working on ${active}.` });
        if (!(await loadPending(repo))) return send(res, 404, { error: 'There is no plan waiting.' });
        active = 'a plan';
        planAbort = new AbortController();
        const stop = planAbort;
        const titles = new Map<string, string>();
        void (async () => {
          try {
            await managerTurn({
              message: '/start', history: [], repo, backends: await models(), signal: stop.signal,
              emit: (e) => { pushFor(e); if (e.type === 'orchestra' && e.event.type === 'plan') for (const s of e.event.plan.subtasks) titles.set(s.id, s.title); },
              askPerson: askPerson(() => undefined, (id) => titles.get(id)),
              approveWorker,
              approveProviderSwitch: switches.approve,
            });
          } catch { /* the plan record says what happened */ } finally {
            active = undefined;
            if (planAbort === stop) planAbort = undefined;
          }
        })();
        return send(res, 202, { started: true });
      }
      if (req.method === 'POST' && url.pathname === '/api/plan/stop') {
        if (!planAbort) return send(res, 409, { error: 'No plan is running.' });
        planAbort.abort();
        for (const r of [...pending.values()]) r(undefined);
        return send(res, 200, { stopped: true });
      }
      if (req.method === 'GET' && url.pathname === '/api/voice') {
        const t = await pickTranscriber(await loadConfig(repo));
        return send(res, 200, { stt: t?.kind ?? 'none', label: t?.label ?? null });
      }
      if (req.method === 'POST' && url.pathname === '/api/voice/transcribe') {
        const t = await pickTranscriber(await loadConfig(repo));
        if (!t) return send(res, 501, { error: 'No transcriber set up. Use your dictation app (Wispr Flow, system dictation), or install whisper.cpp.' });
        const mime = String(req.headers['content-type'] ?? 'audio/webm').split(';')[0]!;
        if (!mime.startsWith('audio/')) return send(res, 415, { error: 'Send audio.' });
        const audio = await readRaw(req, 15 * 1024 * 1024);
        if (!audio.length) return send(res, 400, { error: 'No audio.' });
        return send(res, 200, { text: await t.transcribe(audio, mime) });
      }
      // Speech out for calls. Engines are listed without keys: only the name of the variable to set.
      if (url.pathname === '/api/voice/engines' && ['GET', 'POST'].includes(req.method ?? '')) {
        const locked = Boolean(process.env.ELLERY_TTS);
        const engines = await detectEngines();
        if (req.method === 'POST') {
          if (who.kind !== 'owner') return send(res, 403, { error: 'Change the voice from your computer.' });
          const body = await readBody(req);
          if (body.profile !== undefined) {
            const profile = parseKaiVoice(body.profile);
            if (!profile) return send(res, 400, { error: 'Choose an installed voice or Warm conversational, and speed from 0.8 to 1.2.' });
            await updateConfig(repo, (raw) => { raw.voice = { ...raw.voice, kaiProfile: profile }; });
          } else {
            if (locked) return send(res, 409, { error: 'The voice is set by ELLERY_TTS on this computer.' });
            const pick = body.engine;
            if (pick !== 'auto' && pick !== 'browser' && !ENGINES.some((id) => id === pick)) {
              return send(res, 400, { error: 'Choose a voice engine.' });
            }
            if (pick !== 'auto' && pick !== 'browser' && !engines.some((engine) => engine.id === pick && engine.available)) {
              return send(res, 409, { error: 'Connect that voice engine before selecting it.' });
            }
            await updateConfig(repo, (raw) => {
              const voice = raw.voice && typeof raw.voice === 'object' ? { ...raw.voice } : {};
              if (pick === 'auto') delete voice.tts;
              else voice.tts = pick;
              raw.voice = voice;
            });
          }
        }
        const config = await loadConfig(repo);
        const picked = process.env.ELLERY_TTS || config.voice?.tts;
        return send(res, 200, { engines, order: engineOrder(picked, engines), picked: picked ?? null, locked, profile: parseKaiVoice(config.voice?.kaiProfile) ?? DEFAULT_KAI_VOICE, fallback: 'browser' });
      }
      if (req.method === 'POST' && url.pathname === '/api/voice/speak') {
        let body: unknown;
        try {
          body = await readBody(req, 8_192);
        } catch (err) {
          const big = (err as Error).message === 'Request too large.';
          return send(res, big ? 413 : 400, { error: big ? 'Too long.' : 'Send JSON.' });
        }
        const q = parseSpeak(body);
        if (typeof q === 'string') return send(res, 400, { error: q });
        const config = await loadConfig(repo);
        const order = engineOrder(process.env.ELLERY_TTS || config.voice?.tts, await detectEngines());
        const ac = new AbortController();
        res.on('close', () => ac.abort());
        const out = order.length ? await synthesize(q, order, {}, ac.signal) : undefined;
        if (!out) return send(res, 501, { error: 'No voice engine answered; the browser speaks instead.', engine: 'browser' });
        res.writeHead(200, { 'content-type': out.type, 'content-length': out.audio.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-tts-engine': out.engine, 'x-tts-emotion': q.emotion });
        return void res.end(out.audio);
      }
      if (url.pathname === '/api/profiles') {
        if (req.method === 'POST') {
          const body = await readBody(req);
          if (!body.profiles || typeof body.profiles !== 'object') return send(res, 400, { error: 'profiles missing' });
          try {
            await saveProfilesFile(body.profiles as AgentProfiles);
          } catch (err) {
            return send(res, 400, { error: (err as Error).message });
          }
        }
        const [config, local] = await Promise.all([loadConfig(repo), loadLocal()]);
        const available = [...(await availableHarnesses(repo))];
        return send(res, 200, { profiles: await loadProfiles(config), available, file: profilesFile(), local: local ? { hardware: local.hardware, roles: local.roles, at: local.at } : null });
      }
      if (url.pathname === '/api/settings') {
        if (req.method === 'POST') {
          const body = await readBody(req);
          if (Array.isArray(body.exclude)) await saveExclusions(body.exclude.map(String));
          else if (body.approve !== 'ask' && body.approve !== 'auto') return send(res, 400, { error: 'approve must be "ask" or "auto"' });
          else await setApprove(repo, body.approve);
        }
        const config = await loadConfig(repo);
        const agents = (await detectAll(repo)).filter((d) => d.installed).map((d) => d.id);
        return send(res, 200, {
          approve: config.manager?.approve === 'auto' ? 'auto' : 'ask',
          exclude: savedExclusions(),
          excluded: [...exclusions(repo)],
          // What can be switched off: installed agents and the model providers Ellery knows.
          switchable: { agents, providers: ['anthropic', 'openai', 'google', ...PROVIDERS.map((p) => p.id)] },
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/plans/latest') {
        const p = await latestPlan(repo);
        // A plan whose Ellery was closed still says "running" on disk; `live` tells the page the truth.
        return send(res, 200, p ? { ...p, live: Boolean(livePlan(p.id)) } : null);
      }
      const pm = url.pathname.match(/^\/api\/plans\/(plan-[\w-]+)(\/keep|\/drop)?$/);
      if (pm) {
        const [, id, action] = pm;
        if (req.method === 'GET' && !action) {
          const plan = await getPlan(repo, id!);
          return plan ? send(res, 200, plan) : send(res, 404, { error: 'no such plan' });
        }
        if (req.method === 'POST' && action) {
          // {"parts": ["a", "c"]} keeps only those verified parts.
          const body = action === '/keep' ? await readBody(req).catch(() => ({})) : {};
          const only = Array.isArray(body?.parts) ? body.parts.map(String) : undefined;
          return send(res, 200, await decidePlan(repo, id!, action === '/keep', only));
        }
      }
      if (url.pathname === '/api/marketplace' || url.pathname === '/api/marketplace/install') {
        if (who.kind !== 'owner' || !localMarketplace(req)) return send(res, 403, { error: 'Manage plugins from the host computer.' });
        if (req.method === 'GET' && url.pathname === '/api/marketplace') {
          return send(res, 200, { plugins: await marketplace(url.searchParams.get('provider')) });
        }
        if (req.method === 'POST' && url.pathname === '/api/marketplace/install') {
          if (req.headers['content-type']?.split(';')[0] !== 'application/json') return send(res, 415, { error: 'Expected JSON.' });
          return send(res, 200, await installPlugin(await readBody(req, 1024)));
        }
        return send(res, 405, { error: 'Method not allowed.' });
      }
      // Skills on this machine, which agents see each one, and sharing them across.
      if (req.method === 'GET' && url.pathname === '/api/plugins') {
        if (who.kind === 'device') return send(res, 403, { error: 'Open desktop Settings to view local plugins.' });
        return send(res, 200, await pluginCatalog());
      }

      if (req.method === 'GET' && url.pathname === '/api/skills') return send(res, 200, await catalog());
      // What Claude Code and Codex already have, for the "/" menu and the Agents page. Names, sources and
      // descriptions only: no file paths, and for MCP servers only the names of the variables they need.
      if (req.method === 'GET' && url.pathname === '/api/skills/found') {
        const ex = exclusions(repo);
        const [skills, mcp] = await Promise.all([discoverSkills({ repo, exclude: ex }), discoverMcp({ repo, exclude: ex })]);
        return send(res, 200, {
          skills: skills.map(({ name, description, kind, origin, source, hint }) => ({ name, description, kind, origin, source, ...(hint ? { hint } : {}) })),
          mcp: mcp.map(({ name, origin, source, type, envNames, unsafe }) => ({ name, origin, source, type, envNames, ...(unsafe ? { unsafe } : {}) })),
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/skills/share') {
        if (who.kind === 'device') return send(res, 403, { error: 'Share skills from the computer, not a phone.' });
        const body = await readBody(req);
        if (body.all) return send(res, 200, await shareAll());
        return send(res, 200, await shareSkill(String(body.name ?? ''), { force: body.force === true }));
      }
      // The Work board: every plan and every run started on its own, each in its lane.
      if (req.method === 'GET' && url.pathname === '/api/sessions') {
        const asking = new Set([...asks.values()].map((a) => a.id));
        return send(res, 200, sessions(await listPlans(repo), await store.list(40), (id) => Boolean(livePlan(id)), asking, approving()));
      }
      const item = url.pathname.match(/^\/api\/sessions\/([\w-]+)$/);
      if (req.method === 'GET' && item) {
        const id = item[1]!;
        if (id.startsWith('plan-')) {
          const plan = await getPlan(repo, id);
          const asking = new Set([...asks.values()].map((a) => a.id));
          if (plan) return send(res, 200, planSession(plan, Boolean(livePlan(id)), asking, approving()));
        } else {
          const run = await store.get(id);
          if (run && !run.planId) return send(res, 200, runSession(run));
        }
        return send(res, 404, { error: 'This work item is unavailable in this project.' });
      }
      // What one part (or a run) changed: files with line counts, and the patch.
      const cm = url.pathname.match(/^\/api\/sessions\/([\w-]+)\/changes$/);
      if (req.method === 'GET' && cm) {
        const id = cm[1]!;
        const plan = id.startsWith('plan-') ? await getPlan(repo, id) : undefined;
        const part = plan?.subtasks.find((s) => s.id === url.searchParams.get('part'));
        const runId = plan ? part?.runId : id;
        const run = runId ? await store.get(runId) : undefined;
        const branch = part?.branch ?? run?.branch;
        if (!branch || (run?.status === 'dropped' && !run.keptChanges)) return send(res, 404, { error: 'That part has no saved changes.' });
        const { base, head } = run?.keptChanges ?? { base: run?.baseBranch ?? 'HEAD', head: branch };
        return send(res, 200, { branch, ...(await branchChanges(repo, base, head)) });
      }
      // A comment on one line of a part's diff: the agent that wrote the part fixes it on its own
      // branch, and a fix that verifies joins the part (foldFix). Answers at once with the fix's run id.
      const fm = url.pathname.match(/^\/api\/sessions\/([\w-]+)\/fix$/);
      if (req.method === 'POST' && fm) {
        const body = await readBody(req, 16_000);
        const text = String(body.text ?? '').trim();
        const file = String(body.file ?? '').trim();
        if (!text || text.length > 2000) return send(res, 400, { error: 'Say what to fix, in under 2000 characters.' });
        if (!file || file.length > 400 || file.startsWith('/') || file.split('/').includes('..')) return send(res, 400, { error: 'Name the file, as the diff shows it.' });
        const line = Number.isInteger(body.line) && body.line > 0 ? Number(body.line) : undefined;
        const id = fm[1]!;
        const plan = id.startsWith('plan-') ? await getPlan(repo, id) : undefined;
        const sub = plan?.subtasks.find((s) => s.id === String(body.part ?? ''));
        if (plan && (!sub || sub.combine)) return send(res, 400, { error: 'Pick a part of that plan.' });
        if (plan && plan.status !== 'done') return send(res, 409, { error: plan.status === 'running' ? 'The plan is still running.' : `The plan was ${plan.status}.` });
        const run = await store.get(plan ? sub!.runId ?? '' : id);
        const branch = sub?.branch ?? run?.branch;
        if (!run || !branch || run.status !== 'passed' || run.profile?.readOnly) return send(res, 409, { error: 'Only a verified part with changes can take a fix.' });
        if (active) return send(res, 409, { error: `Ellery is busy with ${active}. Try again when it is done.` });
        const config = await loadConfig(repo);
        const title = sub?.title ?? run.title ?? run.task.split('\n')[0]!;
        const task = fixPrompt({ title, file, line, code: typeof body.code === 'string' ? body.code : undefined, text });
        try {
          const fixId = await new Promise<string>((resolve, reject) => {
            executeRun({ repo, task, kind: 'implement', profile: run.profile, config, after: [branch], title: `Fix: ${text.split('\n')[0]!.slice(0, 80)}`, onStart: (rid) => { active = rid; resolve(rid); } })
              .then(async (r) => {
                const f = await foldFix(repo, { runId: run.id, planId: plan?.id, partId: sub?.id }, r.id);
                notify(f.ok ? 'run-done' : 'run-failed', { title: f.ok ? `Fix joined "${title}"` : `Fix for "${title}": ${f.why}` });
              })
              .catch(reject)
              .finally(() => { active = undefined; });
          });
          return send(res, 202, { id: fixId });
        } catch (err) {
          return send(res, 400, { error: (err as Error).message });
        }
      }
      // A voice call with Kai, a worker on the plan, or an agent at its desk with nothing to do.
      if (req.method === 'POST' && url.pathname === '/api/call') {
        const body = await readBody(req, 32_000);
        const said = String(body.text ?? '').trim().slice(0, 2000);
        const name = String(body.name ?? '').replace(/[^\w .@-]/g, '').slice(0, 40) || 'Kai';
        if (!said) return send(res, 400, { error: 'Say something first.' });
        const history: Turn[] = Array.isArray(body.history) ? body.history.slice(-8).map((t: Turn) => ({ role: t.role === 'kai' ? 'kai' : 'user', text: String(t.text ?? '').slice(0, 400) })) : [];
        const planId = /^plan-[\w-]+$/.test(String(body.plan ?? '')) ? String(body.plan) : undefined;
        const saved = planId ? await getPlan(repo, planId) : undefined;
        const live = planId ? livePlan(planId) : undefined;
        const who = String(body.who ?? 'kai');
        const parts = (saved?.subtasks ?? []).filter((part) => who === 'kai' || part.id === who)
          .map((part) => live?.part(part.id) ?? part);
        const status = spokenStatus(said, parts);
        if (status) return send(res, 200, { text: status, model: 'Local status' });
        const line = (s: { title: string; status: string; note?: string; summary?: string }) => `- ${s.title}: ${s.status}${s.note ? ` (${s.note})` : ''}${s.summary ? `. ${s.summary.slice(0, 160)}` : ''}`;
        const ctx: CallContext = { name };
        if (who === 'kai') ctx.plan = saved ? `${saved.text}\n${parts.map(line).join('\n')}` : undefined;
        else {
          const s = saved?.subtasks.find((x) => x.id === who);
          const part = live?.part(who) ?? s;
          if (part) {
            ctx.part = { title: part.title, status: part.status, harness: part.harness, node: part.node, note: part.note, summary: part.summary, prompt: s?.prompt };
            if (part.runId) ctx.events = (await store.events(part.runId)).slice(-60);
          } else ctx.strengths = (await loadProfiles(await loadConfig(repo)))[who.replace(/^agent:/, '')]?.strengths;
        }
        const b = conversational(await models());
        if (!b) return send(res, 503, { error: 'No chat model found. Sign in to Claude Code or Codex, or start Ollama.' });
        const ac = new AbortController();
        res.on('close', () => ac.abort());
        const out = await callTurn(ctx, said, history, b, ac.signal);
        if (ac.signal.aborted || res.destroyed) return;
        // Relayed only while that worker is running; otherwise it is said, not promised.
        let relayed: string | undefined;
        if (out.relay && planId && live?.part(who)?.status === 'running') {
          messagePart(planId, who, 'ask', out.relay);
          relayed = out.relay;
        }
        return send(res, 200, { text: out.text, model: b.label, relayed, notRelayed: Boolean(out.relay && !relayed) });
      }
      if (url.pathname === '/api/adapt') {
        if (req.method === 'POST') await resetPerson();
        return send(res, 200, personReport(await loadPerson()));
      }
      // The office: one part of a plan, its transcript tail, and the person steering it.
      const om = url.pathname.match(/^\/api\/plans\/(plan-[\w-]+)\/parts\/([\w.-]{1,64})(\/interrupt|\/ask|\/report)?$/);
      if (om) {
        const [, planId, partId, action] = om;
        if (req.method === 'GET' && !action) {
          const live = livePlan(planId!);
          const saved = live ? undefined : await getPlan(repo, planId!);
          const s = saved?.subtasks.find((x) => x.id === partId);
          const part = live?.part(partId!) ?? (s && { id: s.id, title: s.title, status: s.status, runId: s.runId, harness: s.profile?.harness ?? s.harness, node: s.node, note: s.note, summary: s.summary });
          if (!part) return send(res, 404, { error: 'No such part in this plan.' });
          const events = part.runId ? (await store.events(part.runId)).filter((e) => e.text).slice(-60) : [];
          return send(res, 200, { part, events, live: Boolean(live), waiting: live?.inbox.get(partId!)?.length ?? 0 });
        }
        if (req.method === 'POST' && action) {
          try {
            if (action === '/interrupt') return send(res, 200, interruptPart(planId!, partId!));
            const body = action === '/ask' ? await readBody(req) : {};
            return send(res, 202, messagePart(planId!, partId!, action === '/ask' ? 'ask' : 'report', String(body.text ?? '')));
          } catch (err) {
            return send(res, err instanceof SteerError ? err.status : 400, { error: (err as Error).message });
          }
        }
      }
      if (req.method === 'GET' && url.pathname === '/api/drafts') {
        // Drafts here plus device drafts held on each linked node, so one place (or the phone) approves them all.
        const status = url.searchParams.get('all') ? undefined : 'pending';
        return send(res, 200, await allDrafts(await listDrafts({ status }), status));
      }
      const dm = url.pathname.match(/^\/api\/drafts\/(d-[a-z0-9]{6,16})\/(send|drop)$/);
      if (dm && req.method === 'POST') {
        const [, id, action] = dm;
        // A node's draft is approved on that node, which acts on its own screen.
        const on = url.searchParams.get('node');
        if (on) return send(res, 200, await decideNodeDraft(on, id!, action === 'send'));
        // Sending is the one place an outbound action really happens: only on the person's explicit request here.
        const d = action === 'send' ? await sendDraft(id!, { connectors: await loadConnectors(await loadConfig(repo)) }) : await dropDraft(id!);
        return send(res, 200, d);
      }
      if (req.method === 'GET' && url.pathname === '/api/automations') return send(res, 200, await automationStatus(scheduler));
      const am = url.pathname.match(/^\/api\/automations\/([a-z0-9][a-z0-9-]{0,47})\/(run|enable|disable)$/);
      if (am && req.method === 'POST') {
        const [, id, action] = am;
        if (action === 'run') {
          if (!scheduler) return send(res, 503, { error: 'Automations run only inside "kaizen serve".' });
          if (!(await loadAutomations()).automations.some((a) => a.id === id)) return send(res, 404, { error: `No automation ${id}.` });
          void scheduler.trigger(id!, 'manual');
          return send(res, 202, { queued: true });
        }
        await setEnabled(id!, action === 'enable');
        return send(res, 200, await automationStatus(scheduler));
      }
      if (req.method === 'GET' && url.pathname === '/api/fuel') {
        const config = await loadConfig(repo);
        return send(res, 200, await gauges([...(await availableHarnesses(repo))], { lowPct: config.fuel?.lowPct }));
      }
      if (req.method === 'GET' && url.pathname === '/api/doctor') {
        // An old report is shown at once while a new one is made; only the first look (or "fresh") waits.
        const old = report;
        if (!report || Date.now() - report.at > 30_000 || url.searchParams.has('fresh')) report = { at: Date.now(), value: doctor(repo) };
        report.value.catch(() => { report = undefined; });
        return send(res, 200, await (old && !url.searchParams.has('fresh') ? old.value : report.value));
      }
      const m = url.pathname.match(/^\/api\/runs\/([\w-]+)(\/events|\/keep|\/drop)?$/);
      if (m) {
        const [, id, action] = m;
        if (req.method === 'GET' && !action) {
          const run = await store.get(id!);
          return run ? send(res, 200, run) : send(res, 404, { error: 'no such run' });
        }
        if (req.method === 'GET' && action === '/events') return send(res, 200, (await store.events(id!)).slice(-200));
        if (req.method === 'POST' && (action === '/keep' || action === '/drop')) return send(res, 200, await decide(repo, id!, action === '/keep'));
      }
      return send(res, 404, { error: 'not found' });
    } catch (err) {
      return send(res, 400, { error: (err as Error).message });
    }
  };
}

/** Start the server in-process (used by `kaizen serve` and the Mac app). Port 0 picks a free port. */
export async function startServer(opts: ServeOptions): Promise<{ url: string; token: string; port: number; close: () => Promise<void> }> {
  const token = await loadToken(opts.repo);
  // The scheduler for ~/.kaizen/automations.json; plans land in the served repo unless an automation names its own.
  let backends: Promise<Backends> | undefined;
  // Tests that start a server without their own KAIZEN_HOME must never run the person's real automations.
  const off = opts.automations === false || (process.env.NODE_TEST_CONTEXT && !process.env.KAIZEN_HOME);
  const scheduler = off ? undefined : new Scheduler({ repo: opts.repo, backends: () => (backends ??= pickBackends()) });
  const handler = createApp(opts.repo, token, (repo) => createHandler(repo, token, repo === opts.repo ? scheduler : undefined));
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((ok, fail) => server.once('error', fail).listen(opts.port, opts.host, ok));
  scheduler?.start();
  const port = (server.address() as { port: number }).port;
  setServePort(port, opts.host);
  return { url: `http://${opts.host}:${port}`, token, port, close: () => { scheduler?.stop(); return new Promise((ok) => server.close(() => ok())); } };
}

export async function serve(opts: ServeOptions): Promise<void> {
  const { token } = await startServer(opts);
  const lan = opts.host === '0.0.0.0' ? Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address : undefined;
  console.log(`Ellery is serving ${opts.repo}`);
  console.log(`  open   http://${lan ?? opts.host}:${opts.port}`);
  console.log(`  token  ${token}`);
  if (opts.host === '127.0.0.1') console.log('  This machine only. For your phone, use Tailscale (below).');
  else console.log('  Reachable from your network. Anyone with the token can start, keep or drop runs.');
  await printPairing(opts.port);
}

/** The phone pairing QR, only for an HTTPS address. Plain HTTP on the LAN cannot install, push or use the mic. */
export async function printPairing(port: number): Promise<void> {
  const https = await httpsStatus(port, true);
  if (!https.url) {
    console.log('\nPhone: needs an HTTPS address, so there is no pairing code yet.');
    if (https.note) console.log(`  ${https.note}`);
    if (https.command) console.log(`  run    ${https.command}`);
    if (https.tailscale.dnsName) console.log(`  then   https://${https.tailscale.dnsName}`);
    console.log('  then   kaizen pair');
    return;
  }
  const p = await newPairing(port);
  console.log(`\nPhone: scan this with the camera, or open ${p.url} and type ${p.display}.`);
  console.log(qrTerminal(p.qr!));
  console.log('  The code works once and expires in 5 minutes. "kaizen pair" makes a new one; "kaizen devices" lists paired phones.');
}
