import { pickBackends } from '../core/chat.js';
import { repoRoot } from '../core/git.js';
import { when } from '../core/ledger.js';
import {
  addAutomation, automationsFile, automationStatus, loadAutomations, removeAutomation, runAutomation, setEnabled,
  type Automation, type AutomationLogEntry, type When,
} from '../core/automations.js';

export interface AutomationFlags {
  when?: string;
  request?: string;
  webhook?: boolean;
  file?: string;
  node?: string;
  approve?: string;
  json?: boolean;
}

const MARK: Record<string, string> = { done: '✓', partial: '◐', failed: '✗', waiting: '⏸', asked: '?', replied: '·', error: '!' };

export function lastLine(e: AutomationLogEntry | undefined): string {
  if (!e) return 'never ran';
  const drafts = e.drafts ? ` · ${e.drafts} draft${e.drafts > 1 ? 's' : ''}` : '';
  return `${MARK[e.result] ?? '·'} ${e.result} ${when(e.at)} (${e.trigger})${drafts}${e.retryAt ? ` · retries ${when(e.retryAt)}` : ''}`;
}

/** `noctis automations [list|add|run <id>|enable|disable|remove]` */
export async function automationsCommand(args: string[], f: AutomationFlags): Promise<number> {
  const [sub = 'list', id] = args;
  const need = () => {
    if (!id) throw new Error(`Give the automation id: noctis automations ${sub} <id>`);
    return id;
  };
  switch (sub) {
    case 'list': {
      const { automations, problems } = await automationStatus();
      if (f.json) return void console.log(JSON.stringify({ automations, problems }, null, 2)), 0;
      for (const p of problems) console.log(`! ${p}`);
      if (!automations.length) {
        console.log(`No automations yet. Add one:\n  noctis automations add monday-brief --when "0 8 * * 1" --request "Summarise this week's calendar"\nThey run inside "noctis serve" (${automationsFile()}).`);
        return 0;
      }
      for (const a of automations) {
        console.log(`${a.enabled === false ? '○' : '●'} ${a.id.padEnd(20)} ${a.label.padEnd(22)} next: ${a.nextAt ? when(a.nextAt) : a.kind === 'cron' ? '—' : 'on trigger'}  last: ${lastLine(a.last)}${a.draftsWaiting ? `  ${a.draftsWaiting} draft${a.draftsWaiting > 1 ? 's' : ''} waiting` : ''}`);
        console.log(`  ${' '.repeat(20)} ${a.request.split('\n')[0]!.slice(0, 90)}`);
      }
      console.log('\nRuns happen inside "noctis serve". Nothing they draft is sent until you approve it (noctis drafts).');
      return 0;
    }
    case 'add': {
      const kinds = [f.when, f.webhook, f.file].filter(Boolean).length;
      if (kinds !== 1) throw new Error('Say when, with exactly one of: --when "<cron>", --webhook, --file "<folder/*.ext>".');
      const w: When = f.webhook ? { webhook: true } : f.file ? { file: f.file } : f.when!;
      const repo = await repoRoot(process.cwd()).catch(() => undefined);
      const { automation, token } = await addAutomation({
        id: need(), when: w, request: f.request, ...(f.node ? { node: f.node } : {}), ...(repo ? { repo } : {}),
        ...(f.approve ? { approve: f.approve as Automation['approve'] } : {}),
      });
      console.log(`Added ${automation.id}${repo ? ` (plans in ${repo})` : ''}. It runs inside "noctis serve".`);
      if (token) {
        console.log(`\nWebhook: POST /api/hooks/${automation.id} on your noctis serve address, with the header\n  Authorization: Bearer ${token}`);
        console.log('This token starts only this automation. It is kept in ~/.kaizen/automation-tokens.json (readable only by you).');
      }
      return 0;
    }
    case 'run': {
      const a = (await loadAutomations()).automations.find((x) => x.id === need());
      if (!a) throw new Error(`No automation ${id}. See "noctis automations".`);
      const repo = a.repo ?? (await repoRoot(process.cwd()));
      console.log(`Running ${a.id} now: ${a.request.split('\n')[0]!.slice(0, 80)}`);
      const e = await runAutomation({
        automation: a, trigger: 'manual', repo, backends: await pickBackends(),
        emit: (ev) => { if (ev.type === 'status') console.log(`  ${ev.text.split('\n')[0]}`); },
      });
      console.log(`\n${lastLine(e)}\n${e.summary}`);
      if (e.drafts) console.log(`\n${e.drafts} draft${e.drafts > 1 ? 's' : ''} wait for you; nothing was sent: noctis drafts`);
      if (e.planId) console.log(`Plan ${e.planId}: noctis keep ${e.planId}  or  noctis drop ${e.planId}`);
      return e.result === 'error' || e.result === 'failed' ? 1 : 0;
    }
    case 'enable':
    case 'disable': {
      const a = await setEnabled(need(), sub === 'enable');
      console.log(`${a.id} is ${sub}d.`);
      return 0;
    }
    case 'remove': {
      console.log((await removeAutomation(need())) ? `Removed ${id} and its webhook token.` : `No automation ${id}.`);
      return 0;
    }
    default:
      throw new Error('Use: noctis automations [list | add <id> | run <id> | enable <id> | disable <id> | remove <id>]');
  }
}
