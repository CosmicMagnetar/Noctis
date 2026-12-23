/** Every method waits for `delay` first, like a call to a server. */
export function createStore(initial = {}, { delay = async () => {} } = {}) {
  const data = new Map(Object.entries(initial));
  return {
    async get(id) {
      await delay();
      return data.get(id);
    },
    async set(id, value) {
      await delay();
      data.set(id, value);
    },
    async list() {
      await delay();
      return [...data.keys()];
    },
    async remove(id) {
      await delay();
      return data.delete(id);
    },
  };
}
