import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Mode } from '../types'

const mode = atom({ plugin: 'tandem', key: 'mode' } as const, 'all')

// Band order, top to bottom. Rows from mods not listed keep their order after these.
const ORDER = [
  'minecraft-hud', // usage: hearts weekly, hunger 5h, XP context
  'savvy-progress', // what each agent is doing
  'cache-tax', // prompt cache countdown
  'reflect-mod', // learnings queue
  'secret-box',
  'vercel-deploy-status',
  'skins',
]
// focus: usage + agents. quiet: usage only.
const KEEP: Record<Mode, readonly string[] | null> = {
  all: null,
  focus: ['minecraft-hud', 'savvy-progress', 'cache-tax'],
  quiet: ['minecraft-hud'],
}

const CHEATSHEET = [
  'Mods working together (managed by tandem):',
  '  Usage HUD    minecraft-hud   /hud            hearts = weekly, hunger = 5h, XP = context',
  '  Agents       savvy-progress  /progress /agents-info',
  '  Cache        cache-tax       /cache-tax /keepwarm',
  '  Learnings    reflect-mod     /reflect-queue /reflect-pause',
  '  Files        filetree        /filetree       side pane of touched files',
  '  Browser      terminal-browser /open <url> /browser /close',
  '  Choices      decision-tree   /explain',
  '  Diagrams     diagram-pane    /diagram',
  '  Secrets      secret-box, transcript-redactor (automatic)',
  '  Deploys      vercel-deploy-status (automatic in Vercel projects)',
  '  Safety       blast-radius (holds rm -rf, shows files first)',
  '  History      replay-theater (step through edits)',
  '  Looks        skins           /skin <name>    e.g. /skin gruvbox, /skin mono',
  '  Side agent   you-should-know (built in)',
  '',
  'Band modes: /tandem all | focus | quiet   (now: %MODE%)',
].join('\n')

function rank(plugin: string): number {
  const i = ORDER.indexOf(plugin)
  return i === -1 ? ORDER.length : i
}

function isMode(s: string): s is Mode {
  return s === 'all' || s === 'focus' || s === 'quiet'
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const saved = await $.store.get('mode')
    if (typeof saved === 'string' && isMode(saved)) await update($, mode, () => saved)
    await $.command.register({ name: 'tandem', description: 'Band mode for mod rows: all, focus or quiet' })
    await $.command.register({ name: 'mods', description: 'Cheat sheet of every installed mod and its commands' })
    return next(e)
  })

  on('command.run', { command: 'tandem' }, async ($, e) => {
    const want = e.args.trim().toLowerCase()
    if (!isMode(want)) {
      return { text: `Usage: /tandem all | focus | quiet (now: ${await read($, mode)})` }
    }
    await update($, mode, () => want)
    await $.store.set('mode', want)
    return { text: `Band mode: ${want}.` }
  })

  on('command.run', { command: 'mods' }, async $ => ({
    text: CHEATSHEET.replace('%MODE%', await read($, mode)),
  }))

  on('ui.render', { component: 'AbovePromptList' }, async ($, e, next) => {
    const m = await read($, mode)
    const keep = KEEP[m]
    const rows = e.props.rows
      .map((row, i) => ({ row, i }))
      .filter(({ row }) => keep === null || keep.includes(row.plugin))
      .sort((a, b) => rank(a.row.plugin) - rank(b.row.plugin) || a.i - b.i)
      .map(({ row }) => row)
    return next({ ...e, props: { ...e.props, rows } })
  }).catch(($, e, next) => next(e))
}
