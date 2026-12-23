const SPACE = new Set('\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff');
const digit = (c) => c >= '0' && c <= '9';
const word = (c) => digit(c) || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_';
const space = (c) => SPACE.has(c);
const not = (f) => (c) => !f(c);
const SETS = { d: digit, w: word, s: space, D: not(digit), W: not(word), S: not(space) };
const CONTROL = { n: '\n', t: '\t', r: '\r', f: '\f', v: '\v', 0: '\0' };

function parse(p) {
  let i = 0;
  let groups = 0;
  const fail = (why) => { throw new SyntaxError(`Invalid pattern /${p}/: ${why}`); };

  function either() {
    const options = [sequence()];
    while (p[i] === '|') { i++; options.push(sequence()); }
    return options.length > 1 ? { type: 'either', options } : options[0];
  }
  function sequence() {
    const parts = [];
    while (i < p.length && p[i] !== '|' && p[i] !== ')') parts.push(quantified());
    return { type: 'sequence', parts };
  }
  function braces() {
    let j = i + 1;
    const number = () => { const from = j; while (j < p.length && digit(p[j])) j++; return j > from ? Number(p.slice(from, j)) : undefined; };
    const min = number();
    if (min === undefined) return undefined;
    let max = min;
    if (p[j] === ',') { j++; max = number() ?? Infinity; }
    if (p[j] !== '}') return undefined;
    return { min, max, end: j + 1 };
  }
  function quantifier() {
    const c = p[i];
    if (c === '*') return { min: 0, max: Infinity, end: i + 1 };
    if (c === '+') return { min: 1, max: Infinity, end: i + 1 };
    if (c === '?') return { min: 0, max: 1, end: i + 1 };
    return c === '{' ? braces() : undefined;
  }
  function quantified() {
    if (quantifier()) fail('nothing to repeat');
    const firstGroup = groups + 1;
    const part = atom();
    const q = quantifier();
    if (!q) return part;
    if (part.type === 'assert') fail('nothing to repeat');
    if (q.min > q.max) fail('numbers out of order in a quantifier');
    i = q.end;
    const lazy = p[i] === '?';
    if (lazy) i++;
    if (quantifier()) fail('nothing to repeat');
    return { type: 'repeat', part, min: q.min, max: q.max, lazy, firstGroup, lastGroup: groups };
  }
  function atom() {
    const c = p[i++];
    if (c === '(') {
      let group;
      if (p[i] === '?') {
        if (p[i + 1] !== ':') fail('unknown group');
        i += 2;
      } else group = ++groups;
      const part = either();
      if (p[i++] !== ')') fail('unterminated group');
      return group ? { type: 'group', group, part } : part.type === 'assert' ? { type: 'sequence', parts: [part] } : part;
    }
    if (c === '[') return { type: 'char', test: charClass() };
    if (c === '.') return { type: 'char', test: (x) => x !== '\n' && x !== '\r' && x !== '\u2028' && x !== '\u2029' };
    if (c === '^' || c === '$') return { type: 'assert', kind: c };
    if (c === '\\') {
      const e = p[i++];
      if (e === undefined) fail('\\ at the end');
      if (e === 'b' || e === 'B') return { type: 'assert', kind: e };
      if (SETS[e]) return { type: 'char', test: SETS[e] };
      const literal = CONTROL[e] ?? e;
      return { type: 'char', test: (x) => x === literal };
    }
    return { type: 'char', test: (x) => x === c };
  }
  function charClass() {
    const negated = p[i] === '^';
    if (negated) i++;
    const tests = [];
    const one = () => {
      if (i >= p.length) fail('unterminated class');
      const c = p[i++];
      if (c !== '\\') return c;
      const e = p[i++];
      if (e === undefined) fail('unterminated class');
      return SETS[e] ?? (e === 'b' ? '\b' : CONTROL[e] ?? e);
    };
    while (p[i] !== ']') {
      const from = one();
      if (p[i] === '-' && i + 1 < p.length && p[i + 1] !== ']') {
        i++;
        const to = one();
        if (typeof from === 'string' && typeof to === 'string') {
          if (from > to) fail('range out of order');
          tests.push((x) => x >= from && x <= to);
        } else for (const t of [from, '-', to]) tests.push(typeof t === 'string' ? (x) => x === t : t);
      } else tests.push(typeof from === 'string' ? (x) => x === from : from);
    }
    i++;
    const any = (x) => tests.some((t) => t(x));
    return negated ? not(any) : any;
  }

  const tree = either();
  if (i < p.length) fail('unmatched )');
  return { tree, groups };
}

/** Steps for a machine that follows all possible matches at once, best one first. */
function build(tree) {
  const steps = [];
  const add = (step) => steps.push(step) - 1;
  function split(lazy) {
    const at = add({ op: 'split', next: [] });
    const go = steps[at].next;
    return { body: (to) => { go[lazy ? 1 : 0] = to; }, skip: (to) => { go[lazy ? 0 : 1] = to; }, at };
  }
  function emit(n) {
    if (n.type === 'char') add({ op: 'char', test: n.test });
    else if (n.type === 'assert') add({ op: 'assert', kind: n.kind });
    else if (n.type === 'sequence') n.parts.forEach(emit);
    else if (n.type === 'group') {
      add({ op: 'save', slot: 2 * n.group });
      emit(n.part);
      add({ op: 'save', slot: 2 * n.group + 1 });
    } else if (n.type === 'either') {
      const ends = [];
      n.options.forEach((option, k) => {
        if (k === n.options.length - 1) return emit(option);
        const s = split(false);
        s.body(steps.length);
        emit(option);
        ends.push(add({ op: 'jump' }));
        s.skip(steps.length);
      });
      for (const e of ends) steps[e].to = steps.length;
    } else {
      const once = () => {
        if (n.lastGroup >= n.firstGroup) add({ op: 'forget', from: 2 * n.firstGroup, to: 2 * n.lastGroup + 1 });
        emit(n.part);
      };
      for (let k = 0; k < n.min; k++) once();
      if (n.max === Infinity) {
        const s = split(n.lazy);
        s.body(steps.length);
        once();
        add({ op: 'jump', to: s.at });
        s.skip(steps.length);
      } else {
        const skips = [];
        for (let k = n.min; k < n.max; k++) {
          const s = split(n.lazy);
          s.body(steps.length);
          once();
          skips.push(s);
        }
        for (const s of skips) s.skip(steps.length);
      }
    }
  }
  emit(tree);
  add({ op: 'done' });
  return steps;
}

export function compile(pattern) {
  const { tree, groups } = parse(pattern);
  const steps = build(tree);
  const slots = 2 * (groups + 1);

  function exec(text) {
    const seen = new Int32Array(steps.length).fill(-1);
    const holds = (kind, at) => {
      if (kind === '^') return at === 0;
      if (kind === '$') return at === text.length;
      const edge = (at > 0 && word(text[at - 1])) !== (at < text.length && word(text[at]));
      return kind === 'b' ? edge : !edge;
    };
    /** Follow everything that needs no character. The first way to reach a step is the best one. */
    function follow(list, step, saved, at) {
      const todo = [[step, saved]];
      while (todo.length) {
        const [n, s] = todo.pop();
        if (seen[n] === at) continue;
        seen[n] = at;
        const x = steps[n];
        if (x.op === 'char' || x.op === 'done') list.push([n, s]);
        else if (x.op === 'jump') todo.push([x.to, s]);
        else if (x.op === 'split') todo.push([x.next[1], s], [x.next[0], s]);
        else if (x.op === 'assert') { if (holds(x.kind, at)) todo.push([n + 1, s]); }
        else {
          const copy = s.slice();
          if (x.op === 'save') copy[x.slot] = at;
          else copy.fill(undefined, x.from, x.to + 1);
          todo.push([n + 1, copy]);
        }
      }
    }
    let best;
    let now = [];
    for (let at = 0; ; at++) {
      if (!best) {
        const start = new Array(slots).fill(undefined);
        start[0] = at;
        follow(now, 0, start, at);
      }
      const next = [];
      for (const [n, saved] of now) {
        if (steps[n].op === 'done') {
          best = saved.slice();
          best[1] = at;
          break; // everything after this is a worse match
        }
        if (at < text.length && steps[n].test(text[at])) follow(next, n + 1, saved, at + 1);
      }
      now = next;
      if (at >= text.length || (best && !now.length)) break;
    }
    if (!best) return null;
    return { index: best[0], groups: Array.from({ length: groups + 1 }, (_, g) => (best[2 * g + 1] === undefined ? undefined : text.slice(best[2 * g], best[2 * g + 1]))) };
  }
  return { exec };
}
