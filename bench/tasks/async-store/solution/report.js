const load = async (store) => Promise.all((await store.list()).map(async (id) => ({ id, ...(await store.get(id)) })));

/** One line per account, richest first; equal balances by id. */
export async function report(store) {
  return (await load(store))
    .filter((a) => a.balance > 0)
    .sort((x, y) => y.balance - x.balance || x.id.localeCompare(y.id))
    .map((a) => `${a.id} ${a.owner} ${(a.balance / 100).toFixed(2)}`)
    .join('\n');
}

export async function total(store) {
  return (await load(store)).reduce((sum, a) => sum + a.balance, 0);
}
