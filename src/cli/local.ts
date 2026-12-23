import { classify } from '../core/router.js';
import { difficulty } from '../core/tiers.js';
import { classifyDecision, decide, difficultyDecision, historyFile, learnThresholds, loadHistory, openAiRung, planDecision, routeDecision, saveRecords, DEFAULT_POLICY, type Record_, type Rung } from '../core/cascade.js';
import { findGgufs, llamaModels, pickGguf, startLlamaServer } from '../core/llamacpp.js';
import { detectServers, loadLocal } from '../core/local.js';
import type { KaizenConfig } from '../core/config.js';

/** `noctis local models | serve | route | thresholds`: llama.cpp models and the adaptive cascade. */
export interface LocalFlags { json?: boolean; port?: string; ctx?: string; small?: string; 'small-model'?: string; big?: string; 'big-model'?: string; votes?: string; budget?: string; 'latency-ms'?: string }

const gb = (b: number) => `${(b / 2 ** 30).toFixed(1)} GB`;

export async function localSub(sub: string, rest: string[], f: LocalFlags, config?: KaizenConfig): Promise<number | undefined> {
  switch (sub) {
    case 'models': {
      const all = await findGgufs();
      if (f.json) return void console.log(JSON.stringify(all, null, 2)), 0;
      if (!all.length) return void console.log('No GGUF models found. Noctis looks in ~/models, llama.cpp\'s cache, LM Studio, the Hugging Face cache and Ollama\'s store, plus KAIZEN_GGUF_DIRS.'), 0;
      for (const g of all) console.log(`${g.projector ? '◌' : '●'} ${g.name.padEnd(36)} ${gb(g.bytes).padStart(8)}  ${[g.sizeLabel, g.quant, g.arch, g.contextLength ? `${g.contextLength / 1024}K ctx` : '', g.source].filter(Boolean).join(' · ')}`);
      console.log('\nfl local serve <name> starts llama-server on one of these.');
      return 0;
    }

    case 'serve': {
      const want = rest[0];
      if (!want) throw new Error('Usage: noctis local serve <model name or .gguf path> [--port 8080] [--ctx 8192]');
      const g = pickGguf(await findGgufs(), want) ?? (/\.gguf$/i.test(want) || want.includes('/') || want.includes('\\') ? { path: want, name: want } : undefined);
      if (!g) throw new Error(`No single GGUF model matches "${want}". See: noctis local models`);
      console.log(`Starting llama-server on ${g.path}…`);
      const s = await startLlamaServer({ model: g.path, alias: g.name.replace(/[^\w.:-]/g, '-'), port: f.port ? Number(f.port) : 8080, ctx: f.ctx ? Number(f.ctx) : undefined, parallel: 3, bin: config?.local?.llamaServer });
      console.log(`Serving ${s.alias} at ${s.url} (OpenAI-compatible). Noctis finds it there automatically; Ctrl+C stops it.`);
      await new Promise<void>((r) => { process.once('SIGINT', r); process.once('SIGTERM', r); s.child.once('exit', () => r()); });
      await s.stop();
      return 0;
    }

    case 'route':
    case 'plan': {
      const task = rest.join(' ').trim();
      if (!task) throw new Error(`Usage: noctis local ${sub} "<task>" [--small <url>] [--big <url>]`);
      const votes = Number(f.votes ?? DEFAULT_POLICY.votes);
      const budget = f.budget === undefined ? undefined : Number(f.budget);
      const latency = f['latency-ms'] === undefined ? undefined : Number(f['latency-ms']);
      if (!Number.isSafeInteger(votes) || votes < 1 || votes % 2 === 0) throw new Error('--votes needs a positive odd integer.');
      if (budget !== undefined && (!f.budget?.trim() || !Number.isFinite(budget) || budget < 0)) throw new Error('--budget needs a nonnegative dollar amount.');
      if (latency !== undefined && (!f['latency-ms']?.trim() || !Number.isInteger(latency) || latency < 0 || latency > 0x7fffffff)) throw new Error('--latency-ms needs an integer between 0 and 2147483647.');
      const ladder = await ladderFor(f, config, sub === 'route');
      if (!ladder.length && sub === 'route') throw new Error('No model to ask. Start one (noctis local serve <model>), or pass --small <url> --small-model <name>.');
      const history = await loadHistory();
      const thresholds = learnThresholds(history, DEFAULT_POLICY);
      const kind = classify(task);
      const rules = difficulty(task, kind);
      const fresh: Record_[] = [];
      const decisions = sub === 'plan' ? [planDecision(task, rules.tier)] : [classifyDecision(task, rules.tier, kind), routeDecision(task, rules.tier), difficultyDecision(task, rules.tier)];
      const results = [];
      const started = Date.now();
      let spent = 0;
      for (const d of decisions) {
        const policy = {
          votes,
          ...(sub === 'plan' ? { hardSkip: 0 } : {}),
          maxCostUsd: budget === undefined ? undefined : Math.max(0, budget - spent),
          maxLatencyMs: latency === undefined ? undefined : Math.max(0, latency - (Date.now() - started)),
        };
        const out = await decide(d, ladder, { thresholds, policy, escalateRuleDisagreement: Boolean(f.big), onRecords: (r) => fresh.push(...r) });
        spent += out.costUsd;
        results.push(out);
      }
      await saveRecords(fresh);
      if (f.json) return void console.log(JSON.stringify({ ladder: ladder.map((r) => r.id), rules, results }, null, 2)), 0;
      console.log(`Ladder: ${ladder.map((r) => `${r.id}${r.local ? ' (local)' : ''}`).join(' → ')}   rules say: ${rules.tier} (${rules.why})`);
      for (const o of results) {
        const trail = o.steps.map((s) => `${s.rung} [${s.votes.map((v) => v ?? '?').join(',')}] ${Math.round(s.confidence * 100)}%${s.escalated ? ` ↑ ${s.escalated}` : ''}`).join('  ');
        console.log(`  ${o.kind.padEnd(10)} ${String(o.answer ?? '—').padEnd(10)} via ${o.rung ?? 'none'}${o.limited ? ` (stopped: ${o.limited})` : ''}  $${o.costUsd.toFixed(5)}  ${o.ms} ms   ${trail}`);
      }
      if (fresh.length) console.log(`\n${fresh.length} labelled answer(s) added to ${historyFile()}.`);
      return 0;
    }

    case 'thresholds': {
      const history = await loadHistory();
      const learned = learnThresholds(history, DEFAULT_POLICY);
      if (f.json) return void console.log(JSON.stringify({ records: history.length, learned }, null, 2)), 0;
      console.log(`${history.length} labelled small-model answers in ${historyFile()}.`);
      const groups = new Map<string, Record_[]>();
      for (const r of history) groups.set(`${r.kind}@${r.rung}`, [...(groups.get(`${r.kind}@${r.rung}`) ?? []), r]);
      for (const [k, rs] of groups) {
        const t = learned[k];
        console.log(`  ${k.padEnd(32)} ${String(rs.length).padStart(4)} answers, ${Math.round((rs.filter((r) => r.correct).length / rs.length) * 100)}% right · ${t === undefined ? `default ${DEFAULT_POLICY.threshold} until ${DEFAULT_POLICY.minHistory}` : t > 1 ? 'not trusted: always asks a bigger model' : `accepts at ${Math.round(t * 100)}% agreement`}`);
      }
      return 0;
    }
  }
  return undefined;
}

/** Small rung: --small, else the model `local test` assigned quick work, else the first llama.cpp server. Big rung: --big, else the built-in agent's hard model when enabled. */
async function ladderFor(f: LocalFlags, config: KaizenConfig | undefined, useBuiltInBig: boolean): Promise<Rung[]> {
  const ladder: Rung[] = [];
  if (f.small) {
    const model = f['small-model'] ?? (await llamaModels(f.small))?.[0];
    if (!model) throw new Error(`Nothing answers at ${f.small}.`);
    ladder.push(openAiRung({ url: f.small.replace(/\/$/, '').replace(/(?<!\/v1)$/, '/v1'), model, local: true }));
  } else {
    const fast = (await loadLocal())?.roles.fast;
    const s = fast ? undefined : (await detectServers(config)).find((x) => x.runtime === 'llama.cpp') ?? (await detectServers(config))[0];
    if (fast) ladder.push(openAiRung({ url: fast.url, model: fast.model, local: true }));
    else if (s) ladder.push(openAiRung({ url: s.url, model: s.models[0]!, local: true }));
  }
  if (f.big) {
    const model = f['big-model'] ?? (await llamaModels(f.big))?.[0];
    if (!model) throw new Error(`Nothing answers at ${f.big}.`);
    ladder.push(openAiRung({ id: `${model}@big`, url: f.big.replace(/\/$/, '').replace(/(?<!\/v1)$/, '/v1'), model, local: false }));
  } else if (useBuiltInBig) {
    const { nativeDef, OPENROUTER } = await import('../agents/registry.js');
    const n = await nativeDef();
    const key = n && process.env[n.apiKeyEnv ?? 'OPENROUTER_API_KEY'];
    if (n && key) ladder.push(openAiRung({ url: n.endpoint ?? OPENROUTER, model: n.models.hard, apiKey: key, local: false, price: { input: 1, output: 4 } }));
  }
  return ladder;
}
