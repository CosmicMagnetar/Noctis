/** `delay` is awaited nowhere yet: methods must wait for it once they are async. */
export function createStore(initial = {}, { delay = async () => {} } = {}) {
  const data = new Map(Object.entries(initial));
  return {
    get(id) {
      return data.get(id);
    },
    set(id, value) {
      data.set(id, value);
    },
    list() {
      return [...data.keys()];
    },
    remove(id) {
      return data.delete(id);
    },
  };
}
