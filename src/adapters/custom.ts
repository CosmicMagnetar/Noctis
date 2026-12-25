import { streamLines } from '../core/exec.js';
import { briefFor, kaizenBrief, now, type Adapter, type AdapterResult, type RunOptions } from './types.js';

/**
 * Agents the person adds by hand in config, for tools that do not speak ACP:
 *  - cli: any command line agent. `{prompt}` (and `{model}`) in args are filled in; the agent's
 *    stdout is its handoff. Example: { "command": "aider", "args": ["--yes-always", "--message", "{prompt}"] }.
 *  - api: any OpenAI-compatible chat model (DeepSeek, Groq, a local server, a hosted Lloyd). It cannot
 *    touch files, so Noctis only gives it read-only work: plans, reviews, explanations, research.
 */

export interface CliSpec {
  id: string;
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface ApiSpec {
  id: string;
  name: string;
  endpoint: string;
  model: string;
  apiKeyEnv?: string;
}

export function fillArgs(args: string[], vars: Record<string, string | undefined>): string[] {
  const out: string[] = [];
  for (const a of args) {
    // An argument that is only a missing optional placeholder is dropped with its flag before it.
    const m = a.match(/^\{(\w+)\}$/);
    if (m && vars[m[1]!] === undefined) {
      if (out.length && out.at(-1)!.startsWith('-')) out.pop();
      continue;
    }
    out.push(a.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? ''));
  }
  return out;
}

export function cliAdapter(spec: CliSpec): Adapter {
  return {
    id: spec.id,
    name: spec.name,
    bin: spec.command,
    configDir: '',
    runnable: true,
    ignores: ['effort', 'connectors'],
    async run(opts: RunOptions): Promise<AdapterResult> {
      const prompt = `${briefFor({ ...opts, tools: undefined }, false)}\n\nTask: ${opts.prompt}`;
      const out: string[] = [];
      const exitCode = await streamLines(spec.command, fillArgs(spec.args, { prompt, model: opts.profile.model }), {
        cwd: opts.cwd,
        signal: opts.signal,
        env: spec.env,
        onLine: (line) => {
          out.push(line);
          opts.onEvent({ t: now(), kind: 'log', state: 'thinking', text: line.slice(0, 160) });
        },
        onStderr: (line) => opts.onEvent({ t: now(), kind: 'log', text: line.slice(0, 200) }),
      });
      const ok = exitCode === 0;
      opts.onEvent({ t: now(), kind: ok ? 'result' : 'error', state: ok ? 'happy' : 'sad', text: ok ? 'agent finished' : `${spec.name} exited ${exitCode}` });
      return { exitCode, summary: out.join('\n').trim().slice(-4000) || undefined, failed: !ok };
    },
  };
}

export function apiAdapter(spec: ApiSpec): Adapter {
  return {
    id: spec.id,
    name: spec.name,
    bin: '',
    configDir: '',
    runnable: true,
    ignores: ['effort', 'connectors'],
    async run(opts: RunOptions): Promise<AdapterResult> {
      const key = spec.apiKeyEnv ? process.env[spec.apiKeyEnv] : undefined;
      if (spec.apiKeyEnv && !key) {
        opts.onEvent({ t: now(), kind: 'error', state: 'sad', text: `${spec.name}: set ${spec.apiKeyEnv} first` });
        return { exitCode: 1, failed: true };
      }
      opts.onEvent({ t: now(), kind: 'state', state: 'thinking', text: `${spec.name} (${spec.model}) thinking` });
      try {
        const res = await fetch(`${spec.endpoint.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          signal: opts.signal,
          headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
          body: JSON.stringify({
            model: opts.profile.model ?? spec.model,
            messages: [
              { role: 'system', content: `${kaizenBrief(undefined, true)}\nYou cannot open or change files; answer from what you are given.` },
              { role: 'user', content: opts.prompt },
            ],
          }),
        });
        if (!res.ok) throw new Error(`answered ${res.status}`);
        const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
        const text = (j.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
        const usage = { inputTokens: j.usage?.prompt_tokens, outputTokens: j.usage?.completion_tokens };
        opts.onEvent({ t: now(), kind: 'usage', usage });
        opts.onEvent({ t: now(), kind: 'result', state: 'happy', text: 'agent finished' });
        return { exitCode: 0, summary: text, usage, failed: !text };
      } catch (err) {
        opts.onEvent({ t: now(), kind: 'error', state: 'sad', text: `${spec.name}: ${(err as Error).message}` });
        return { exitCode: 1, failed: true };
      }
    },
  };
}
