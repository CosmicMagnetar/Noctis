export function topoSort(deps) {
  const nodes = new Set(Object.keys(deps));
  for (const list of Object.values(deps)) for (const d of list) nodes.add(d);
  const need = new Map([...nodes].map((n) => [n, new Set(deps[n] ?? [])]));
  const out = [];
  while (need.size) {
    const ready = [...need].filter(([, s]) => s.size === 0).map(([n]) => n).sort();
    if (!ready.length) throw new Error(`dependency cycle among: ${[...need.keys()].sort().join(', ')}`);
    for (const n of ready) {
      out.push(n);
      need.delete(n);
      for (const s of need.values()) s.delete(n);
    }
  }
  return out;
}
