/** One line per account, richest first; equal balances by id. */
export function report(store) {
  return store
    .list()
    .filter((id) => store.get(id).balance > 0)
    .sort((x, y) => store.get(y).balance - store.get(x).balance || x.localeCompare(y))
    .map((id) => `${id} ${store.get(id).owner} ${(store.get(id).balance / 100).toFixed(2)}`)
    .join('\n');
}

export function total(store) {
  return store.list().reduce((sum, id) => sum + store.get(id).balance, 0);
}
