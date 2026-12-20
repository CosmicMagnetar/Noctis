// Train small intent centroids in memory from authored examples. No call logs are collected.
// Predictions affect phrasing only. They cannot grant permissions or dispatch work.
const examples = [
  ['Lead with the last verified result and what is still pending.',
    'how far along are you', 'what is the progress', 'give me a status update', 'any news yet', 'are we done yet', 'what is left to do', 'how is it going', 'did the tests pass'],
  ['Acknowledge the correction briefly and address the revised request.',
    'no that is wrong', 'wait I meant this instead', 'sorry I meant the other one', 'actually change that', 'let me correct that', 'no I said the other one', 'that is not what I meant', 'hold on start over'],
  ['Use one concrete example and familiar words. Check whether the confusing point is clear.',
    'please explain that', 'I am confused', 'what does that mean', 'break it down', 'can you explain why', 'I do not understand', 'that makes no sense', 'give me an example'],
  ['Restate the key point once, more slowly and in fewer words.',
    'can you repeat that', 'say that again', 'I missed that', 'please slow down', 'come again', 'one more time', 'could you repeat the last part', 'I did not hear you'],
] as const;

function features(text: string) {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  return new Set([...words.filter(w => w.length > 2 && !['the','you','that','can','please','what','are'].includes(w)),
    ...words.slice(1).map((w,i) => words[i] + ' ' + w)]);
}

const model = examples.map(([hint,...rows]) => {
  const weights = new Map<string, number>();
  for (const row of rows) for (const term of features(row)) weights.set(term, (weights.get(term) ?? 0) + 1);
  const norm = Math.hypot(...weights.values());
  return { hint, weights, norm };
});

export function callStyle(text: string): string {
  const terms = features(text.slice(-500));
  if (!terms.size) return '';
  const ranked = model.map(({hint, weights, norm}) => ({
    hint, score: [...terms].reduce((sum, term) => sum + (weights.get(term) ?? 0), 0) / (norm * Math.sqrt(terms.size)),
  })).sort((a,b) => b.score - a.score);
  const best = ranked[0]!;
  return best.score >= .16 && best.score - ranked[1]!.score >= .07 ? best.hint : '';
}
