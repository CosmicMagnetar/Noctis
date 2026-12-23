import { isReadOnlyAgent } from '../adapters/index.js';
import { OPEN_SOURCE } from '../agents/registry.js';
import type { KaizenConfig } from './config.js';
import { when, type Gauge } from './ledger.js';
import { rankFor, type AgentProfile, type AgentProfiles, type Specialty } from './profiles.js';
import type { HarnessId, Profile, TaskKind } from './types.js';

/**
 * Cheap, transparent task classification. Rules first, by design: research found
 * learned routers rarely beat a simple baseline until they have outcome data,
 * and Noctis's run records will supply that data later.
 */
const RULES: Array<[TaskKind, RegExp]> = [
  ['review', /\b(review|audit|critique|second opinion|look over)\b/i],
  ['plan', /\b(plan|design|architect|architecture|propose|spec|roadmap)\b/i],
  ['explain', /^(explain|why|how does|how do|where is|where does|what does|find where)\b/i],
  // Before debug: "fix a typo" is a text edit and "add error handling" is new code, though both use a debugging word.
  ['mechanical', /^(?![^]*\b(?:bug|fail\w*|crash\w*|broken|regression|exception|error)\b)[^]*\b(?:typos?|misspell\w*|spelling)\b/i],
  ['implement', /^(?:please\s+)?(?:add|implement|create|build|write|introduce)\b[^.\n]*\b(?:error|exception)[- ](?:handling|messages?|pages?|states?|boundar(?:y|ies)|codes?|logging)\b/i],
  ['debug', /\b(fix|bug|error|failing|fails|crash|broken|regression|exception)\b/i],
  ['mechanical', /\b(rename|typo|reformat|format|bump|upgrade (a )?dep|update (the )?readme|docs?|comment(?! (?:box|section|form|thread|system|feature|field|button|list|count|api|endpoint|model|table)\b)|changelog)\b/i],
];

export function classify(task: string): TaskKind {
  for (const [kind, re] of RULES) if (re.test(task)) return kind;
  return 'implement';
}

/** Code words: "write a function" is code, not writing. */
const CODE = /(\b[\w-]+\.(txt|md|json|ya?ml|ts|tsx|js|py|rs|go|java|sh|html|css)\b|\b(function|class|method|test|tests|bug|api|endpoint|script|module|component|regex|query|schema|migration|repo|codebase|typescript|python|rust|golang|java|sql)\b)/i;

/** Checked in order: the first that matches wins. Plain English only, like classify(). */
const SPECIALTIES: Array<[Specialty, RegExp]> = [
  ['browse', /(https?:\/\/|\b(browse|scrape|log ?in to|sign in to|fill (in|out) (the |a |this )?form|click (on|the)|open (the |this )?(site|website|page))\b)/i],
  ['automation', /\b(every (day|morning|evening|night|week|month|hour|monday|tuesday|wednesday|thursday|friday)|each (day|morning|week)|daily|weekly|on a schedule|remind me|automate|whenever)\b/i],
  ['long-context', /\b((the )?(whole|entire) (repo|repository|codebase|book|document|thread|folder)|all (of )?(the )?files|long (pdf|document|report|transcript)|(summari[sz]e|read) (this|the|a) (book|pdf|paper|report|transcript))\b/i],
  ['data', /\b(csv|spreadsheets?|excel|xlsx|datasets?|charts?|plots?|graphs? of|pivot|statistics|regression analysis|analy[sz]e (the |this |my )?(data|numbers|sales|results|survey))\b/i],
  ['ui', /\b(ui|ux|frontend|front-end|landing page|web ?site|web page|homepage|css|tailwind|layout|dashboard|screen design|restyle|redesign|make it look)\b/i],
  ['research', /\b(research|find out|look up|look into|compare|comparison|which is (the )?best|pros and cons|sources|market|competitors?|latest news|what('s| is) new)\b/i],
  ['writing', /\b(write|draft|rewrite|proofread|edit my|essay|e-?mail|letter|blog|post|speech|cover letter|story|poem|copy ?writing|newsletter|announcement|bio|resume|cv)\b/i],
];

/**
 * The kind of work, beyond its task kind, that decides who is best at it: a long PDF goes to the
 * agent good at long context, a landing page to the one good at UI. Undefined for plain code work.
 */
export function specialty(task: string): Specialty | undefined {
  for (const [tag, re] of SPECIALTIES) {
    if (!re.test(task)) continue;
    if ((tag === 'writing' || tag === 'research') && CODE.test(task)) continue;
    return tag;
  }
  return undefined;
}

/**
 * The agent that is best at this specialty, when one here says so in its profile ("goodAt").
 * Agents that can only chat get it only for work that changes no files.
 */
export function specialist(tag: Specialty, kind: TaskKind, available: Set<HarnessId>, agents: AgentProfiles, fuel?: FuelMap): HarnessId | undefined {
  const writes = !READ_ONLY_KINDS.includes(kind) && tag !== 'research' && tag !== 'long-context';
  const live = [...available].filter((h) => fuel?.get(h)?.state !== 'out' && agents[h]?.goodAt?.includes(tag) && (!writes || !isReadOnlyAgent(h)));
  const ranked = rankFor(tag, live, agents);
  // A low agent only when no ok one has the skill.
  return ranked.find((h) => fuel?.get(h)?.state !== 'low') ?? ranked[0];
}

/**
 * Default profiles, in order of preference. One model per task: switching
 * mid-task breaks the prompt cache, which is the only large proven saving.
 */
const DEFAULTS: Record<TaskKind, Profile[]> = {
  plan: [
    { harness: 'claude', model: 'opus', effort: 'high', readOnly: true },
    { harness: 'codex', effort: 'high', readOnly: true },
  ],
  implement: [{ harness: 'claude', model: 'opus', effort: 'medium' }, { harness: 'codex', effort: 'medium' }, { harness: 'opencode' }],
  debug: [{ harness: 'claude', model: 'opus', effort: 'high' }, { harness: 'codex', effort: 'high' }],
  mechanical: [{ harness: 'opencode' }, { harness: 'claude', model: 'haiku', effort: 'low' }, { harness: 'codex', effort: 'low' }],
  // A reviewer from a different vendor catches different bugs.
  review: [{ harness: 'codex', effort: 'medium', readOnly: true }, { harness: 'claude', model: 'opus', effort: 'medium', readOnly: true }],
  explain: [{ harness: 'claude', model: 'sonnet', effort: 'low', readOnly: true }, { harness: 'codex', effort: 'low', readOnly: true }, { harness: 'opencode', readOnly: true }],
};

const FREE_FIRST_KINDS: TaskKind[] = ['implement', 'mechanical', 'explain'];

/** Each agent's fuel state; agents not in it count as ok. */
export type FuelMap = Map<HarnessId, Pick<Gauge, 'state' | 'resetsAt'>>;

/**
 * The learning router's hook (learn.ts): given the best-fuel candidates in rule order, return them reordered.
 * Never called when an agent is named (forced, or a config profile names one).
 */
let random = Math.random;
/** Tests pin exploration with a fixed sequence. */
export function setRandom(r: () => number): void {
  random = r;
}

export type Reorder = (kind: TaskKind, candidates: HarnessId[]) => HarnessId[];

export function route(kind: TaskKind, available: Set<HarnessId>, config: KaizenConfig, forced?: Partial<Profile>, fuel?: FuelMap, agents?: AgentProfiles, learn?: Reorder, tag?: Specialty): Profile {
  if (agents) available = new Set([...available].filter((h) => agents[h]?.enabled !== false));
  const override = { ...config.profiles[kind], ...stripUndefined(forced ?? {}) };
  const out = (h: HarnessId) => fuel?.get(h)?.state === 'out';
  // Every agent has its own use: the one whose profile names this kind of work goes first, whether or
  // not it is one of the three the defaults below know. Fuel and the learner can still move it.
  const spec = !override.harness && tag && agents ? specialist(tag, kind, available, agents, fuel) : undefined;
  if (override.harness) {
    if (!available.has(override.harness)) throw new Error(`${override.harness} is not installed (run "noctis detect").`);
    if (out(override.harness)) {
      const r = fuel!.get(override.harness)!.resetsAt;
      throw new Error(`${override.harness} is out of usage${r ? ` until ${when(r)}` : ''}. Pick another agent or wait.`);
    }
    const base = DEFAULTS[kind].find((p) => p.harness === override.harness) ?? { harness: override.harness };
    // A named agent still gets its profile's model; a model named with it wins.
    return { ...withModel(base as Profile, agents?.[override.harness], kind), ...override } as Profile;
  }
  // Noctis's own agent goes last: it works with only an API key, and picks its model by difficulty itself.
  let candidates: Profile[] = [...DEFAULTS[kind], { harness: 'ellery', ...(DEFAULTS[kind][0]!.readOnly ? { readOnly: true } : {}) }];
  if (agents) {
    // The profiles' "goodAt" decides who goes first for this kind of work.
    const order = rankFor(kind, candidates.map((p) => p.harness), agents);
    candidates = order.map((h) => candidates.find((p) => p.harness === h)!).map((p) => withModel(p, agents[p.harness], kind));
  }
  if (spec) {
    const base = candidates.find((p) => p.harness === spec) ?? withModel({ harness: spec, ...(READ_ONLY_KINDS.includes(kind) || isReadOnlyAgent(spec) ? { readOnly: true } : {}) }, agents![spec], kind);
    candidates = [base, ...candidates.filter((p) => p.harness !== spec)];
  }
  if (config.freeFirst && FREE_FIRST_KINDS.includes(kind)) {
    candidates = [...candidates.filter((p) => p.harness === 'opencode'), ...candidates.filter((p) => p.harness !== 'opencode')];
  }
  if (fuel) {
    // Out agents drop; low ones go last. Among equals, fuel.prefer sets the order, else the defaults do.
    const rank = (h: HarnessId) => (fuel.get(h)?.state === 'low' ? 1 : 0);
    const prefer = config.fuel?.prefer ?? [];
    const pref = (h: HarnessId) => (prefer.includes(h) ? prefer.indexOf(h) : prefer.length);
    candidates = candidates.filter((p) => !out(p.harness)).map((p, i) => ({ p, i })).sort((a, b) => rank(a.p.harness) - rank(b.p.harness) || pref(a.p.harness) - pref(b.p.harness) || a.i - b.i).map((x) => x.p);
  }
  if (learn) {
    // Only within the best fuel tier, so low agents still go last and the learner's choice is the one that runs.
    const tier = (h: HarnessId) => (fuel?.get(h)?.state === 'low' ? 1 : 0);
    const usable = candidates.filter((p) => available.has(p.harness));
    const best = Math.min(...usable.map((p) => tier(p.harness)));
    const top = usable.filter((p) => tier(p.harness) === best);
    if (top.length) {
      const order = learn(kind, top.map((p) => p.harness)).filter((h) => top.some((p) => p.harness === h));
      const reordered = [...order, ...top.map((p) => p.harness).filter((h) => !order.includes(h))].map((h) => top.find((p) => p.harness === h)!);
      candidates = [...reordered, ...usable.filter((p) => !top.includes(p))];
    }
  }
  if (config.preferOpen) {
    // Open-source agents first, including ones the defaults do not name (Aider, Goose, Qwen Code…).
    const readOnly = READ_ONLY_KINDS.includes(kind);
    const extra = [...available].filter((h) => OPEN_SOURCE.has(h) && !candidates.some((p) => p.harness === h) && !out(h) && (readOnly || !isReadOnlyAgent(h)));
    const all = [...candidates, ...extra.map((h) => withModel({ harness: h, ...(readOnly ? { readOnly: true } : {}) }, agents?.[h], kind))];
    candidates = [...all.filter((p) => OPEN_SOURCE.has(p.harness)), ...all.filter((p) => !OPEN_SOURCE.has(p.harness))];
  }
  let pick = candidates.find((p) => available.has(p.harness));
  // On-the-fly testing: now and then another open agent gets the part, so the learning router has
  // results for every agent instead of only the favourite. A failed try is retried like any failure.
  const rate = config.explore ?? (config.preferOpen ? 0.1 : 0);
  const tryOut = candidates.filter((p) => p !== pick && available.has(p.harness) && OPEN_SOURCE.has(p.harness));
  if (pick && rate > 0 && tryOut.length && random() < rate) pick = { ...tryOut[Math.floor(random() * tryOut.length)]!, why: 'trying it out, so Noctis learns what it is good at' };
  if (!pick) {
    // Next by priority: any other agent here (Gemini, Hermes, an ACP/CLI agent you added, a makeshift
    // one the forge built earlier), ranked by its profile's strengths. Chat-only agents only get work
    // that changes no files.
    const readOnly = READ_ONLY_KINDS.includes(kind);
    let others = [...available].filter((h) => !CURATED.has(h) && !out(h) && (readOnly || !isReadOnlyAgent(h)));
    if (agents) others = rankFor(kind, others, agents);
    const real = others.filter((h) => !h.startsWith('forged-'));
    const other = real.find((h) => h !== 'ollama-worker') ?? real[0] ?? others.find((h) => h.endsWith('-ro') === readOnly);
    if (other) return { harness: other, ...(readOnly ? { readOnly: true } : {}), ...override };
    if (fuel && [...DEFAULTS[kind], { harness: 'ellery' }].some((p) => available.has(p.harness))) throw new Error(`Every agent that can do a ${kind} task is out of usage right now (see "noctis usage").`);
    throw new NoHarnessError(kind);
  }
  return { ...pick, ...override, ...(spec && pick.harness === spec ? { why: `good at ${TAG_WORDS[tag!]}` } : {}) };
}

const READ_ONLY_KINDS: TaskKind[] = ['plan', 'review', 'explain'];
const TAG_WORDS: Record<Specialty, string> = {
  ui: 'UI and design', browse: 'using websites', research: 'research', automation: 'automations',
  'long-context': 'reading long material', writing: 'writing', data: 'data and spreadsheets',
};
/** Agents the defaults above already place on purpose: leaving one out of a kind is a choice. */
const CURATED = new Set<HarnessId>(['claude', 'codex', 'opencode', 'ellery']);

/** Nothing here can take the work: the forge (forge.ts) can build a makeshift agent instead. */
export class NoHarnessError extends Error {
  constructor(readonly kind: TaskKind) {
    super(`No supported harness found for a ${kind} task. Install Claude Code, Codex or OpenCode, add an API key for the built-in agent, or run Ollama so Noctis can build a makeshift agent.`);
  }
}

/** A profile's own model names: "light" for mechanical and explain work, "default" for the rest. */
function withModel(p: Profile, a: AgentProfile | undefined, kind: TaskKind): Profile {
  const m = kind === 'mechanical' || kind === 'explain' ? a?.model?.light ?? a?.model?.default : a?.model?.default;
  return m ? { ...p, model: m } : p;
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
