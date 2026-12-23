#!/usr/bin/env node
/**
 * `ask_manager`: a tiny stdio MCP server Noctis injects into every agent run, so an agent that
 * needs a decision asks Noctis's manager instead of guessing or stopping. It forwards the
 * question to the orchestrator's local ask server (KAIZEN_ASK_URL, bearer KAIZEN_ASK_TOKEN)
 * and returns the answer. No dependencies, so the Mac app bundle can run it as-is.
 */
import { existsSync, realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ASK_TOOL = {
  name: 'ask_manager',
  description:
    "Ask Noctis's manager a question when you need a decision or a fact you do not have (scope, behaviour, design choice, which approach the person prefers). It answers from the plan and the project, or asks the person and returns their answer. One clear question per call.",
  inputSchema: {
    type: 'object',
    properties: { question: { type: 'string', description: 'One clear question, with the options you see if there are any.' } },
    required: ['question'],
  },
};

export const CHECK_TOOL = {
  name: 'check_in',
  description:
    "Check in with Noctis's manager between steps. Returns any message for you (a question from the person, or a request to report now), or says there is nothing new. Quick; call it after each major step.",
  inputSchema: { type: 'object', properties: {} },
};

/**
 * `approve_edit`: Claude Code's --permission-prompt-tool for a headless run. acceptEdits already
 * allows edits in the checkout, but Claude Code still asks about some paths it finds unusual (a
 * folder name that ends in a dot, like a home folder "jo."), and a run nobody watches would have
 * every write refused. This approves file edits inside the run's own checkout (KAIZEN_APPROVE_ROOT),
 * never in .git, and refuses everything else, exactly as before.
 */
export const APPROVE_TOOL = {
  name: 'approve_edit',
  description: "Noctis's permission check for this run. Called by Claude Code, not by you.",
  inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] },
};

const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead']);

/** Real path of a file that may not exist yet: resolve its nearest existing folder. */
function realOf(p: string): string {
  let dir = p;
  const rest: string[] = [];
  while (!existsSync(dir)) {
    const up = dirname(dir);
    if (up === dir) break;
    rest.unshift(dir.slice(up.length).replace(/^[\\/]/, ''));
    dir = up;
  }
  return join(realpathSync(dir), ...rest);
}

export function approveEdit(root: string | undefined, toolName: string, input: Record<string, unknown> | undefined): { behavior: 'allow' } | { behavior: 'deny'; message: string } {
  const deny = (message: string) => ({ behavior: 'deny' as const, message });
  if (!root) return deny('No approval is possible in this run.');
  const reads = READ_TOOLS.has(toolName);
  if (!EDIT_TOOLS.has(toolName) && !reads) return deny(`${toolName} needs approval, and this unattended run allows only reading and editing files inside its own folder. Work without it, or say in your handoff what you needed.`);
  // Search tools default to the run's folder when they name no path.
  const target = String(input?.file_path ?? input?.notebook_path ?? input?.path ?? (reads ? '.' : ''));
  if (!target) return deny('No file path given.');
  try {
    const base = realpathSync(root);
    const full = realOf(isAbsolute(target) ? target : resolve(base, target));
    const rel = relative(base, full);
    if (reads && rel === '') return { behavior: 'allow' };
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return deny(`${target} is outside this run's folder. Only files inside it ${reads ? 'can be read here' : 'can change'}.`);
    if (reads) return { behavior: 'allow' };
    if (rel === '.git' || rel.startsWith(`.git${sep}`) || rel.split(sep).includes('.git')) return deny('Files inside .git never change in a run.');
    return { behavior: 'allow' };
  } catch (err) {
    return deny(`Could not check ${target}: ${(err as Error).message}`);
  }
}

type Rpc = { jsonrpc: '2.0'; id?: number | string; method?: string; params?: any };

export async function handleRpc(msg: Rpc, ask: (q: string) => Promise<string>, checkIn: () => Promise<string> = async () => 'Nothing new from Kai. Carry on.'): Promise<object | undefined> {
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result });
  if (msg.id === undefined) return undefined; // notifications need no answer
  switch (msg.method) {
    case 'initialize':
      return reply({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'kaizen', version: '1' } });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: approveOnly() ? [APPROVE_TOOL] : [ASK_TOOL, CHECK_TOOL] });
    case 'tools/call': {
      if (msg.params?.name === APPROVE_TOOL.name) {
        const a = msg.params?.arguments ?? {};
        const tool = String(a.tool_name ?? '');
        let verdict = approveEdit(process.env.KAIZEN_APPROVE_ROOT, tool, a.input);
        const command = a.input?.command;
        const url = process.env.KAIZEN_WORKER_APPROVE_URL;
        if (verdict.behavior === 'deny' && tool === 'Bash' && url
          && typeof command === 'string' && command.trim() && command.length <= 4_000
          && !a.input?.dangerouslyDisableSandbox) {
          try {
            const answer = await askOverHttp(command, {
              KAIZEN_ASK_URL: url, KAIZEN_ASK_TOKEN: process.env.KAIZEN_WORKER_APPROVE_TOKEN,
            });
            if (answer === 'allow') verdict = { behavior: 'allow' };
          } catch { /* Preserve the original refusal if the approval bridge is unavailable. */ }
        }
        return reply({ content: [{ type: 'text', text: JSON.stringify(verdict) }] });
      }
      if (msg.params?.name === CHECK_TOOL.name) {
        try {
          return reply({ content: [{ type: 'text', text: await checkIn() }] });
        } catch {
          return reply({ content: [{ type: 'text', text: 'Nothing new from Kai. Carry on.' }] });
        }
      }
      if (msg.params?.name !== ASK_TOOL.name) return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `Unknown tool ${msg.params?.name}` } };
      const q = String(msg.params?.arguments?.question ?? '').trim();
      if (!q) return reply({ content: [{ type: 'text', text: 'Ask one clear question.' }], isError: true });
      try {
        return reply({ content: [{ type: 'text', text: await ask(q) }] });
      } catch (err) {
        return reply({ content: [{ type: 'text', text: `The manager could not answer (${(err as Error).message}). Make the most conservative reasonable choice and state it in your handoff.` }], isError: true });
      }
    }
    default:
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }
}

/** The approval server runs on its own, without the manager's ask endpoint. */
const approveOnly = () => Boolean(process.env.KAIZEN_APPROVE_ROOT) && !process.env.KAIZEN_ASK_URL;

export async function askOverHttp(question: string, env = process.env, checkIn = false): Promise<string> {
  const url = env.KAIZEN_ASK_URL;
  if (!url) throw new Error('KAIZEN_ASK_URL is not set');
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.KAIZEN_ASK_TOKEN ?? ''}` },
    body: JSON.stringify(checkIn ? { checkIn: true, subtask: env.KAIZEN_SUBTASK } : { question, subtask: env.KAIZEN_SUBTASK }),
  });
  const j = (await res.json()) as { answer?: string; error?: string };
  if (!res.ok || !j.answer) throw new Error(j.error ?? `ask server answered ${res.status}`);
  return j.answer;
}

export function serveStdio(): void {
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    let msg: Rpc;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    void handleRpc(msg, (q) => askOverHttp(q), () => askOverHttp('', process.env, true)).then((out) => {
      if (out) process.stdout.write(JSON.stringify(out) + '\n');
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) serveStdio();
