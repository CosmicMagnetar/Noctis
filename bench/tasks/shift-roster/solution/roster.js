/**
 * people: [{ name, min, max, cost: { [shiftId]: number } }], shifts: [{ id, day, need }]
 *
 * A flow of people into places: start -> person -> person on a day -> shift -> end. The largest flow fills
 * the most places; the cheapest of those is the best roster. Each shift up to a person's min is worth more
 * than all costs together, so the promises come before the costs.
 */
export function makeRoster(people, shifts) {
  const edges = []; // pairs: edge e and its way back e ^ 1
  const out = [];
  const node = () => out.push([]) - 1;
  const edge = (from, to, room, cost) => {
    out[from].push(edges.push({ to, room, cost }) - 1);
    out[to].push(edges.push({ to: from, room: 0, cost: -cost }) - 1);
    return edges.length - 2;
  };
  const promise = 1 + 2 * people.reduce((n, p) => n + Object.values(p.cost).reduce((m, c) => m + Math.abs(c), 0), 0);
  const start = node();
  const end = node();
  const places = new Map(shifts.map((s) => [s.id, node()]));
  for (const s of shifts) edge(places.get(s.id), end, s.need, 0);
  const work = [];
  for (const p of people) {
    const person = node();
    if (p.min) edge(start, person, p.min, -promise);
    if (p.max > p.min) edge(start, person, p.max - p.min, 0);
    const days = new Map();
    for (const s of shifts) {
      if (!Object.hasOwn(p.cost, s.id)) continue;
      if (!days.has(s.day)) {
        const day = node();
        days.set(s.day, day);
        edge(person, day, 1, 0);
      }
      work.push({ name: p.name, shift: s.id, edge: edge(days.get(s.day), places.get(s.id), 1, p.cost[s.id]) });
    }
  }

  // Add the cheapest path until none is left; going back over an edge takes an earlier choice back.
  for (;;) {
    const cost = new Array(out.length).fill(Infinity);
    const via = new Array(out.length);
    const queued = new Array(out.length).fill(false);
    cost[start] = 0;
    const queue = [start];
    for (let q = 0; q < queue.length; q++) {
      const from = queue[q];
      queued[from] = false;
      for (const e of out[from]) {
        const { to, room, cost: step } = edges[e];
        if (!room || cost[from] + step >= cost[to]) continue;
        cost[to] = cost[from] + step;
        via[to] = e;
        if (!queued[to]) { queued[to] = true; queue.push(to); }
      }
    }
    if (cost[end] === Infinity) break;
    for (let at = end; at !== start; at = edges[via[at] ^ 1].to) {
      edges[via[at]].room--;
      edges[via[at] ^ 1].room++;
    }
  }

  const names = new Map(shifts.map((s) => [s.id, []]));
  for (const w of work) if (!edges[w.edge].room) names.get(w.shift).push(w.name);
  return Object.fromEntries([...names].map(([id, list]) => [id, list.sort()]));
}
