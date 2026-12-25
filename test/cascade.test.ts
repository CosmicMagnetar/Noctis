import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { classifyDecision, confidence, decide, difficultyDecision, learnThreshold, learnThresholds, loadHistory, planDecision, saveRecords, tally, type CompleteRequest, type Decision, type Record_, type Rung } from '../src/core/cascade.js';
import { classify } from '../src/core/router.js';
import { difficulty } from '../src/core/tiers.js';
import { seeded } from '../src/core/learn.js';

/** A rung that answers from a script, counting calls. */
function scripted(id: string, answers: string[] | ((i: number) => string), price = { input: 0, output: 0 }, opts: { fail?: boolean; ms?: number; logprob?: number } = {}): Rung & { calls: number } {
  const r = {
    id, price, calls: 0,
    async complete() {
      const i = r.calls++;
      if (opts.fail) throw new Error(`${id} is down`);
      if (opts.ms) await new Promise((ok) => setTimeout(ok, opts.ms));
      const text = typeof answers === 'function' ? answers(i) : answers[i % answers.length]!;
      return { text, usage: { inputTokens: 100, outputTokens: 2 }, ms: opts.ms ?? 1, ...(opts.logprob !== undefined ? { meanLogprob: opts.logprob } : {}) };
    },
  };
  return r;
}

const BIG = { input: 3, output: 15 };
const d = (over: Partial<Decision> = {}): Decision => ({ ...classifyDecision('The login test fails with a null pointer'), ...over });

test('tally and confidence', () => {
  assert.deepEqual(tally(['a', 'b', 'a', undefined]), { answer: 'a', agree: 2 });
  assert.deepEqual(tally([undefined]), { answer: undefined, agree: 0 });
  assert.equal(confidence(2, 3), 2 / 3);
  assert.equal(confidence(1, 1, Math.log(0.5)), 0.5, 'one vote: token probability');
  assert.ok(confidence(3, 3, Math.log(0.2)) < 1 && confidence(3, 3, Math.log(0.2)) > 0.85, 'several votes: logprob only nudges');
});

test('a confident small model settles it alone, with early-stopped votes', async () => {
  const small = scripted('small', ['debug']);
  const big = scripted('big', ['debug'], BIG);
  const out = await decide(d(), [small, big], { random: () => 1 });
  assert.equal(out.answer, 'debug');
  assert.equal(out.rung, 'small');
  assert.equal(small.calls, 2, 'two of three votes already settle the default threshold');
  assert.equal(big.calls, 0);
  assert.equal(out.costUsd, 0);
});

test('disagreeing votes, invalid answers and errors move up a rung', async () => {
  const split = await decide(d(), [scripted('small', ['debug', 'plan', 'review']), scripted('big', ['debug'], BIG)], { random: () => 1 });
  assert.equal(split.rung, 'big');
  assert.equal(split.steps[0]!.escalated, 'low confidence');
  const junk = await decide(d(), [scripted('small', ['banana']), scripted('big', ['debug'], BIG)], { random: () => 1 });
  assert.equal(junk.steps[0]!.escalated, 'invalid answer');
  assert.equal(junk.answer, 'debug');
  const down = await decide(d(), [scripted('small', ['x'], undefined, { fail: true }), scripted('big', ['debug'], BIG)]);
  assert.equal(down.steps[0]!.escalated, 'error');
  assert.match(down.steps[0]!.error!, /down/);
  assert.equal(down.answer, 'debug');
});

test('a failed check moves up even when the small model is sure', async () => {
  const out = await decide(d({ verify: (a) => a === 'debug' }), [scripted('small', ['plan']), scripted('big', ['debug'], BIG)]);
  assert.equal(out.steps[0]!.escalated, 'failed check');
  assert.equal(out.steps[0]!.verified, false);
  assert.equal(out.answer, 'debug');
  assert.equal(out.steps[1]!.verified, true);
});

test('hard work skips the small rung', async () => {
  const small = scripted('small', ['debug']);
  const out = await decide(d({ difficulty: 'hard' }), [small, scripted('big', ['debug'], BIG)]);
  assert.equal(small.calls, 0);
  assert.equal(out.skipped, 1);
  assert.equal(out.rung, 'big');
});

test('budget applies before the first call, each vote, and optional audits', async () => {
  const paid = { input: 0, output: 15 };
  const hard = scripted('big', ['debug'], paid);
  const skipped = await decide(d({ difficulty: 'hard' }), [scripted('small', ['debug']), hard], { policy: { maxCostUsd: 0 } });
  assert.equal(skipped.limited, 'budget');
  assert.equal(hard.calls, 0);

  const small = scripted('small', ['debug'], paid);
  const partial = await decide(d(), [small, hard], { policy: { maxCostUsd: 0.00013 } });
  assert.equal(partial.limited, 'budget');
  assert.equal(partial.answer, 'debug');
  assert.equal(small.calls, 1);
  assert.equal(hard.calls, 0);

  const audited = await decide(d(), [scripted('small', ['debug']), hard], { policy: { maxCostUsd: 0 }, random: () => 0 });
  assert.equal(audited.rung, 'small');
  assert.equal(hard.calls, 0);
});

test('a deadline aborts an in-flight vote and prevents further calls', async () => {
  const small = scripted('small', ['debug'], undefined, { ms: 2000 });
  const big = scripted('big', ['debug']);
  // Long enough for the first call to start on a slow machine, well short of its answer.
  const out = await decide(d(), [small, big], { policy: { maxLatencyMs: 250 } });
  assert.equal(out.limited, 'latency');
  assert.equal(out.answer, undefined);
  assert.equal(small.calls, 1);
  assert.equal(big.calls, 0);
});

test('when verification rejects every candidate there is no answer', async () => {
  const out = await decide(d({ verify: () => false }), [scripted('small', ['plan']), scripted('big', ['debug'])]);
  assert.equal(out.answer, undefined);
  assert.deepEqual(out.steps.map((s) => s.escalated), ['failed check', 'failed check']);
});

test('planning votes agree on normalized steps and malformed plans escalate', async () => {
  const plan = planDecision('Fix the README typo', 'light');
  const valid = '["Fix the typo","Review the diff"]';
  const big = scripted('big', [valid]);
  const small = scripted('small', ['[ " Fix the typo ", "Review  the diff" ]', valid]);
  assert.equal((await decide(plan, [small, big], { random: () => 1 })).rung, 'small');
  const out = await decide(plan, [scripted('small', ['[""]']), big]);
  assert.equal(out.steps[0]?.escalated, 'invalid answer');
  assert.equal(out.steps[0]?.calls, 2);
  assert.equal(out.rung, 'big');
  assert.equal(out.answer, valid);
});

test('a malformed plan gets one strict JSON retry, then falls back to the rules', async () => {
  const plan = planDecision('Fix the README typo', 'light');
  const requests: CompleteRequest[] = [];
  const small: Rung = {
    id: 'small', price: { input: 0, output: 0 },
    async complete(req) {
      requests.push(req);
      return { text: req.json ? '{"steps":["Fix the typo"]}' : 'Here is a plan', usage: { inputTokens: 1, outputTokens: 1 }, ms: 1 };
    },
  };
  const recovered = await decide(plan, [small]);
  assert.equal(recovered.rung, 'small');
  assert.equal(recovered.answer, '["Fix the typo"]');
  assert.equal(recovered.calls, 2);
  assert.equal(requests[1]?.json, true);
  assert.match(requests[1]!.messages[0]!.content, /"steps"/);

  const fallback = await decide(plan, [scripted('small', ['bad'])]);
  assert.equal(fallback.rung, 'rules');
  assert.equal(fallback.calls, 2);
  assert.equal(JSON.parse(fallback.answer!)[0], 'Fix the README typo');
});

test('confident hard-task underestimates and read-versus-edit disagreements defer to rules or big', async () => {
  const hard = 'redesign the distributed scheduler for multi-region failover';
  const typo = 'fix a typo in README';
  const cases = [
    [difficultyDecision(hard, difficulty(hard, classify(hard)).tier), 'medium', 'hard'],
    [difficultyDecision(hard, 'hard'), 'light', 'hard'],
    [classifyDecision(typo, difficulty(typo, classify(typo)).tier, classify(typo)), 'explain', 'mechanical'],
  ] as const;
  for (const [decision, wrong, expected] of cases) {
    const small = scripted('small', [wrong], undefined, { logprob: -0.05 });
    const fallback = await decide(decision, [small]);
    assert.equal(fallback.steps[0]?.confidence, 0);
    assert.equal(fallback.steps[0]?.escalated, 'low confidence');
    assert.equal(fallback.rung, 'rules');
    assert.equal(fallback.answer, expected);
    const big = scripted('big', [expected]);
    const escalated = await decide(decision, [small, big]);
    assert.equal(escalated.rung, 'big');
    assert.equal(escalated.answer, expected);
    const implicit = await decide(decision, [small, big], { escalateRuleDisagreement: false });
    assert.equal(implicit.rung, 'rules');
    assert.equal(big.calls, 1);
  }
});

test('escalations and audits label the small model; learned thresholds come from them', async () => {
  const recs: Record_[] = [];
  // Wrong small answer, escalated: labelled incorrect.
  await decide(d(), [scripted('small', ['plan', 'review', 'explain']), scripted('big', ['debug'], BIG)], { onRecords: (r) => recs.push(...r) });
  assert.equal(recs.length, 1);
  assert.equal(recs[0]!.correct, false);
  assert.equal(recs[0]!.source, 'escalation');
  // Accepted and audited: labelled by the top rung's answer.
  recs.length = 0;
  await decide(d(), [scripted('small', ['debug']), scripted('big', ['debug'], BIG)], { random: () => 0, onRecords: (r) => recs.push(...r) });
  assert.deepEqual(recs.map((r) => [r.source, r.correct]), [['audit', true]]);
});

test('learnThreshold: the lowest confidence whose accepted answers are reliably right', () => {
  const rows = [
    ...Array.from({ length: 40 }, () => ({ confidence: 1, correct: true })),
    ...Array.from({ length: 20 }, (_, i) => ({ confidence: 0.67, correct: i < 10 })),
  ];
  assert.equal(learnThreshold(rows, 0.9, 20), 1, 'two-of-three agreement is right half the time here: only unanimity is trusted');
  assert.equal(learnThreshold(rows.slice(0, 5), 0.9, 20), undefined, 'not enough history');
  const bad = Array.from({ length: 30 }, (_, i) => ({ confidence: 1, correct: i % 2 === 0 }));
  assert.equal(learnThreshold(bad, 0.9, 20), 1.01, 'a rung that is often wrong even when unanimous is never trusted');
  const good = Array.from({ length: 60 }, (_, i) => ({ confidence: i % 2 ? 0.67 : 1, correct: true }));
  assert.equal(learnThreshold(good, 0.9, 20), 0.67);
});

test('a learned "never" threshold sends the decision up after one vote', async () => {
  const small = scripted('small', ['plan']);
  const out = await decide(d(), [small, scripted('big', ['debug'], BIG)], { thresholds: { 'classify@small': 1.01 } });
  assert.equal(small.calls, 1);
  assert.equal(out.rung, 'big');
});

test('history round-trips through a file and learns per kind and rung', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'kz-casc-')), 'cascade.jsonl');
  const rec = (kind: string, c: number, ok: boolean): Record_ => ({ at: 'x', kind, rung: 'small', confidence: c, correct: ok, source: 'audit' });
  await saveRecords([...Array.from({ length: 30 }, () => rec('route', 1, true)), rec('classify', 1, true)], file);
  const h = await loadHistory(file);
  assert.equal(h.length, 31);
  assert.deepEqual(learnThresholds(h, { target: 0.85, minHistory: 20 }), { 'route@small': 1 });
  assert.deepEqual(await loadHistory(join(file, 'missing')), []);
});

test('correlated small-model errors: learned thresholds restore accuracy that plain voting loses', async () => {
  const rnd = seeded(7);
  const truth = ['debug', 'plan', 'review', 'implement', 'explain', 'mechanical'];
  let item = 0;
  // Right 85% of the time per sample; when wrong, always the same wrong label (errors correlate, as in real models).
  const wrongOf = (t: string) => truth[(truth.indexOf(t) + 1) % truth.length]!;
  const small = scripted('small', () => (rnd() < 0.85 ? truth[item % 6]! : wrongOf(truth[item % 6]!)));
  const big = scripted('big', () => truth[item % 6]!, BIG);
  const dec = { ...d(), normalize: (t: string) => t };
  const run = async (n: number, o: Parameters<typeof decide>[2]) => {
    let ok = 0;
    let cost = 0;
    for (let j = 0; j < n; j++, item++) {
      const out = await decide(dec, [small, big], { random: rnd, ...o });
      ok += Number(out.answer === truth[item % 6]);
      cost += out.costUsd;
    }
    return { acc: ok / n, cost };
  };
  const plain = await run(120, { policy: { auditRate: 0.3 } });
  const history: Record_[] = [];
  await run(200, { policy: { auditRate: 0.3 }, onRecords: (r) => history.push(...r) });
  const thresholds = learnThresholds(history, { target: 0.85, minHistory: 20 });
  assert.equal(thresholds['classify@small'], 1, 'only unanimous small answers are trusted');
  const learned = await run(120, { thresholds, policy: { auditRate: 0 } });
  const bigOnly = 120 * ((100 * BIG.input + 2 * BIG.output) / 1e6);
  assert.ok(learned.acc > plain.acc, `plain voting ${plain.acc}, learned ${learned.acc}`);
  assert.ok(learned.acc > 0.95, `learned ${learned.acc}`);
  assert.ok(learned.cost < bigOnly * 0.6, `learned cost ${learned.cost} vs big-only ${bigOnly}`);
});
