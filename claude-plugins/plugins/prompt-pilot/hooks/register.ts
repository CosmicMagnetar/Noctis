import type { Register } from 'claude-code'

// Each route: when its pattern matches the prompt, it contributes a type,
// curated skills, and mod hints. Order = priority.
type Route = { type: string; re: RegExp; skills: string[]; mods: string[] }

const ROUTES: Route[] = [
  { type: 'debug', re: /\b(bug|error|crash|fails?|failing|broken|not working|stack ?trace|exception|fix)\b/i, skills: ['kaizen-debug'], mods: ['filetree'] },
  { type: 'review', re: /\b(review|audit|pr\b|pull request|diff)\b/i, skills: ['kaizen-review'], mods: ['filetree'] },
  { type: 'reverse', re: /\b(reverse[- ]?engineer\w*|decompil\w*|disassembl\w*|ghidra|firmware|apk|electron app)\b/i, skills: ['reverse-engineer-anything'], mods: ['filetree'] },
  { type: 'codebase', re: /\b(codebase|code base|architecture|how does .{1,40} work|where is|explore (the )?(repo|project)|large repo|onboard)\b/i, skills: ['graphify'], mods: ['filetree'] },
  { type: 'game', re: /\b(game|player|sprite|level design|unity|godot|phaser|pixi|three\.?js|webgl)\b/i, skills: [], mods: ['filetree', 'browser'] },
  { type: 'frontend', re: /\b(ui|ux|page|landing|website|component|css|tailwind|react|next\.?js|design|layout|animation)\b/i, skills: ['hallmark:hallmark', 'impeccable:impeccable'], mods: ['filetree', 'browser'] },
  { type: 'backend', re: /\b(api|endpoint|server|database|db|sql|postgres|supabase|auth|backend|schema)\b/i, skills: [], mods: ['filetree'] },
  { type: 'research', re: /\b(research|compare|find out|look up|which is best|alternatives|market)\b/i, skills: ['search-first'], mods: ['browser'] },
  { type: 'plan', re: /\b(plan|break (it )?down|roadmap|tasks|spec)\b/i, skills: ['kaizen-plan'], mods: ['diagram'] },
  { type: 'docs', re: /\b(docx|word doc|pptx|slides|deck|xlsx|spreadsheet|pdf)\b/i, skills: ['hallmark:hallmark'], mods: [] },
]

const EXTRA: { re: RegExp; skill?: string; mod?: string }[] = [
  { re: /figma\.com\//i, skill: 'figma:figma-design-to-code' },
  { re: /\b(three\.?js|webgl)\b/i, skill: 'threejs-webgl:threejs-webgl' },
  { re: /\b(pixi|2d game)\b/i, skill: 'pixijs-2d:pixijs-2d' },
  { re: /\bgsap|scroll ?trigger\b/i, skill: 'gsap-scrolltrigger:gsap-scrolltrigger' },
  { re: /\b(pptx|slides|deck)\b/i, skill: 'anthropic-skills:pptx' },
  { re: /\b(slop|generic|ugly|premium|polish|taste|art direction|redesign)\b/i, skill: 'taste-skill:design-taste-frontend' },
  { re: /\b(docx|word doc)\b/i, skill: 'anthropic-skills:docx' },
  { re: /\b(xlsx|spreadsheet|excel)\b/i, skill: 'anthropic-skills:xlsx' },
  { re: /\bpdf\b/i, skill: 'anthropic-skills:pdf' },
  { re: /\b(hooks?|settings\.json|permissions?|every time i|whenever i|from now on)\b/i, skill: 'update-config' },
  { re: /\b(api[ _-]?key|token|secret|password)\b/i, mod: 'secret' },
  { re: /\b(deploy|vercel)\b/i, mod: 'vercel' },
  { re: /\b(rm -rf|delete|clean ?up|remove files)\b/i, mod: 'blast' },
  { re: /\b(parallel|subagents?|agents)\b/i, mod: 'agents' },
  { re: /\b(diagram|flow ?chart|architecture)\b/i, mod: 'diagram' },
]

const MOD_HINT: Record<string, string> = {
  filetree: 'filetree pane shows touched files',
  browser: 'preview pages in terminal-browser (/open <url>)',
  diagram: 'draw a mermaid diagram when structure helps (diagram-pane pins it)',
  secret: 'never take secrets in chat; use secret-box request_secret',
  vercel: 'vercel-deploy-status shows the deploy queue',
  blast: 'destructive: list exact targets and confirm with the user before deleting (blast-radius also holds rm -rf)',
  agents: 'savvy-progress tracks agents; give each a clear 3-8 step plan',
}

const URL = /\bhttps?:\/\/(localhost|127\.0\.0\.1|\[::1\]|[\w.-]+\.(localhost|test))(:\d+)?[^\s)]*/i
const SKIP = /^\s*(y|yes|no|n|ok|okay|go|done|thanks?|continue|next|sure|1|2|3)[.!]?\s*$/i

const uniq = <T,>(a: T[]) => [...new Set(a)]
// Skills bundled with Claude Code itself (not on disk, so discovery cannot see them).
const BUILTIN = new Set(['update-config', 'keybindings-help', 'code-review', 'simplify', 'security-review', 'loop', 'schedule', 'claude-api', 'run'])

// ---------- Auto-discovery: score every installed skill's description ----------

type Skill = { name: string; words: Set<string>; nameWords: Set<string> }

// Meta/always-on skills that only add noise when auto-picked.
const NEVER = new Set(['superpowers:using-superpowers', 'caveman:caveman', 'caveman:caveman-help', 'context-budget', 'strategic-compact'])
const STOP = new Set(('the and for with this that when use used uses using user users your you any all are from into its not but can our out who how what why does like over only also each more most such than then them they these those which while about after before other some will would should could just make makes made want wants need needs task tasks work works help skill skills claude code file files thing things mention asks says turn create build full new run runs way ones one two get set yes had has have been being ' +
  'there their here where very much many well good best better even ever every both same done able trigger triggers').split(' '))

const stem = (w: string) => w.replace(/(ings?|ed|es|s)$/, '').slice(0, 7)
const words = (t: string) =>
  (t.toLowerCase().match(/[a-z][a-z0-9.+-]{2,}/g) ?? [])
    .map(w => w.replace(/[.+-]+$/, ''))
    .filter(w => w.length >= 3 && !STOP.has(w))
    .map(stem)

const frontmatter = (text: string) => {
  const fm = text.match(/^---\s*\n([\s\S]*?)\n---/)?.[1] ?? ''
  const get = (k: string) =>
    fm.match(new RegExp(`^${k}:[ \\t]*(?:[>|]-?)?[ \\t]*\\n?([\\s\\S]*?)(?=\\n[A-Za-z_-]+:|$)`, 'm'))?.[1]
      ?.replace(/\s+/g, ' ').replace(/^["']|["']$/g, '').trim()
  return { name: get('name'), description: get('description'), manualOnly: /^disable-model-invocation:\s*true/m.test(fm) }
}

type Index = { skills: Skill[]; firstSeen: Record<string, number> }
let index: Promise<Index> | undefined

async function readSkillDir($: any, dir: string, prefix: string, out: Skill[]) {
    const entries = await $.fs.list(dir).catch(() => [])
    for (const d of entries) {
      if (d.kind !== 'directory' && !d.isLink) continue
      const text: string | undefined = await $.fs.read(`${dir}/${d.name}/SKILL.md`).catch(() => undefined)
      if (!text) continue
      const fm = frontmatter(text)
      if (fm.manualOnly || !fm.description) continue
      const base = (fm.name ?? d.name).replace(/^.*:/, '')
      const name = prefix ? `${prefix}:${base}` : base
      if (NEVER.has(name)) continue
      out.push({ name, words: new Set(words(fm.description)), nameWords: new Set(words(base.replace(/[-_:]/g, ' '))) })
    }
  }

async function discover($: any): Promise<Skill[]> {
    const out: Skill[] = []
    const home = await $.env.get('HOME')
    const root = `${home}/.claude`
    await readSkillDir($, `${root}/skills`, '', out)
    await readSkillDir($, '.claude/skills', '', out)
    const installed = await $.fs.read(`${root}/plugins/installed_plugins.json`).then(JSON.parse).catch(() => ({ plugins: {} }))
    for (const [key, list] of Object.entries<any>(installed.plugins ?? {})) {
      const path = list?.[0]?.installPath
      if (!path) continue
      const prefix = key.split('@')[0] ?? key
      const before = out.length
      await readSkillDir($, `${path}/skills`, prefix, out)
      if (out.length === before) await readSkillDir($, path, prefix, out) // e.g. hallmark/SKILL.md at the root
    }
    const seen = new Set<string>()
    return out.filter(s => !seen.has(s.name) && !!seen.add(s.name))
  }

  // IDF-weighted overlap between prompt words and each skill's description.
  const rank = (skills: Skill[], text: string, firstSeen: Record<string, number>) => {
    const q = uniq(words(text))
    if (!q.length || !skills.length) return []
    const df = new Map<string, number>()
    for (const s of skills) for (const w of new Set([...s.words, ...s.nameWords])) df.set(w, (df.get(w) ?? 0) + 1)
    const N = skills.length
    const now = Date.now()
    return skills
      .map(s => {
        let score = 0, hits = 0
        for (const w of q) {
          const inName = s.nameWords.has(w)
          if (!inName && !s.words.has(w)) continue
          hits++
          score += Math.log(1 + N / (df.get(w) ?? 1)) * (inName ? 2 : 1)
        }
        if (score > 0 && now - (firstSeen[s.name] ?? 0) < 14 * 864e5) score *= 1.25 // newly installed
        return { name: s.name, score, hits }
      })
      .filter(s => s.hits >= 2 && s.score >= 9)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2)
      .map(s => s.name)
  }

async function build($: any): Promise<Index> {
  const skills = await discover($)
  const firstSeen = ((await $.store.get('firstSeen')) ?? {}) as Record<string, number>
  const isFirstRun = Object.keys(firstSeen).length === 0
  let changed = false
  for (const s of skills) if (!(s.name in firstSeen)) { firstSeen[s.name] = isFirstRun ? 0 : Date.now(); changed = true }
  if (changed) await $.store.set('firstSeen', firstSeen).catch(() => undefined)
  return { skills, firstSeen }
}

function load($: any): Promise<Index> {
  index ??= build($).catch(() => ({ skills: [] as Skill[], firstSeen: {} }))
  return index
}

export const register: Register = on => {
  const opened = new Set<string>()

  on('session.start', async ($, e, next) => {
    void load($)
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const text = e.text ?? ''
    if (e.isMeta || e.command || text.trim().startsWith('/') || SKIP.test(text) || text.trim().length < 12) {
      return next(e)
    }

    const hits = ROUTES.filter(r => r.re.test(text))
    const types = hits.map(r => r.type).slice(0, 2)
    let skills = hits.flatMap(r => r.skills)
    let mods = hits.flatMap(r => r.mods)
    for (const x of EXTRA) {
      if (!x.re.test(text)) continue
      if (x.skill) skills.unshift(x.skill)
      if (x.mod) mods.push(x.mod)
    }

    // Curated picks first (only ones actually installed), then auto-discovered ones up to 3 total.
    const { skills: all, firstSeen } = await load($)
    const known = new Set(all.map(s => s.name))
    skills = uniq(skills).filter(s => known.size === 0 || known.has(s) || s.startsWith('anthropic-skills:') || BUILTIN.has(s)).slice(0, 2)
    const auto = rank(all, text, firstSeen).filter(s => !skills.includes(s))
    skills = uniq([...skills, ...auto]).slice(0, 3)

    mods = uniq(mods).slice(0, 3)
    const isBig = text.length > 280 || /\n.*\n/.test(text) || types.length > 1
    const isVague = text.trim().split(/\s+/).length < 8 && !hits.length

    const url = text.match(URL)?.[0]
    if (url && !opened.has('browser:' + url)) {
      opened.add('browser:' + url)
      void $.command.run({ command: 'open', args: url }).catch(() => undefined)
    } else if (mods.includes('filetree') && !opened.has('filetree')) {
      opened.add('filetree')
      void $.command.run({ command: 'filetree', args: '' }).catch(() => undefined)
    }

    const lines = [
      `[pilot] type: ${types.join('+') || 'general'}.`,
      skills.length ? `Skills (only these unless clearly needed): ${skills.join(', ')}.` : 'No skill needed unless clearly relevant.',
      ...mods.map(m => MOD_HINT[m]).filter(Boolean).map(h => `Mod: ${h}.`),
      isVague
        ? 'Vague prompt: refine it first (prompt-refiner); ask up to 3 multiple-choice questions if intent is unclear.'
        : isBig
          ? 'Multi-step: one line "Refined task: goal / files / done-when", then act. Ask up to 3 multiple-choice questions only if scope or design is truly unclear.'
          : 'Small task: just do it, no refined-task line, no questions unless blocked.',
      'Reply terse.',
    ]
    $.ui.status(`pilot: ${types.join('+') || 'general'}${skills.length ? ' | ' + skills.join(', ') : ''}`)
    return next({ ...e, context: [...(e.context ?? []), lines.join(' ')] })
  }).catch(($, e, next) => next(e))
}
