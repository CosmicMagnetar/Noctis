const OPS = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => { if (b === 0) throw new Error('division by zero'); return a / b; }, '^': (a, b) => a ** b };
export function evaluate(expr) {
  const st = [];
  const pop = (tok) => {
    if (!st.length) throw new Error(`too few operands for ${tok}`);
    return st.pop();
  };
  for (const tok of expr.trim().split(/\s+/).filter(Boolean)) {
    if (/^-?(\d+\.?\d*|\.\d+)$/.test(tok)) st.push(Number(tok));
    else if (tok in OPS) { const b = pop(tok); const a = pop(tok); st.push(OPS[tok](a, b)); }
    else if (tok === 'dup') { const a = pop(tok); st.push(a, a); }
    else if (tok === 'swap') { const b = pop(tok); const a = pop(tok); st.push(b, a); }
    else throw new Error(`unknown token ${tok}`);
  }
  if (st.length !== 1) throw new Error(st.length ? `too many values left: ${st.length}` : 'too few operands: empty expression');
  return st[0];
}
