export function createStore() {
  const todos = [];
  let next = 1;
  return {
    add(title) {
      const t = { id: next++, title, done: false };
      todos.push(t);
      return t;
    },
    list() {
      return [...todos];
    },
  };
}
