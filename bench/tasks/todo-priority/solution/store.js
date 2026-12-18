const RANK = { high: 0, normal: 1, low: 2 };
export function createStore() {
  const todos = [];
  let next = 1;
  return {
    add(title, priority = 'normal') {
      if (!(priority in RANK)) throw new Error(`Unknown priority: ${priority}`);
      const t = { id: next++, title, done: false, priority };
      todos.push(t);
      return t;
    },
    list() {
      return [...todos].sort((a, b) => RANK[a.priority] - RANK[b.priority] || a.id - b.id);
    },
  };
}
