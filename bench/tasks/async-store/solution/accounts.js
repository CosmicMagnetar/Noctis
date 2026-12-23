export async function open(store, id, owner) {
  if (await store.get(id)) throw new Error(`account ${id} exists`);
  await store.set(id, { owner, balance: 0 });
  return store.get(id);
}

export async function deposit(store, id, cents) {
  const account = await store.get(id);
  if (!account) throw new Error(`no account ${id}`);
  await store.set(id, { ...account, balance: account.balance + cents });
}

/** The last transfer started on each store: the next one waits for it. */
const last = new WeakMap();

export function transfer(store, from, to, cents) {
  const mine = (last.get(store) ?? Promise.resolve()).then(() => move(store, from, to, cents));
  last.set(store, mine.catch(() => {}));
  return mine;
}

async function move(store, from, to, cents) {
  const a = await store.get(from);
  const b = await store.get(to);
  if (!a || !b) throw new Error('no such account');
  if (a.balance < cents) throw new Error('insufficient funds');
  await store.set(from, { ...a, balance: a.balance - cents });
  await store.set(to, { ...b, balance: b.balance + cents });
}

/** Close every empty account; returns the ids closed. */
export async function closeEmpty(store) {
  const closed = [];
  for (const id of await store.list()) {
    if ((await store.get(id)).balance === 0) {
      await store.remove(id);
      closed.push(id);
    }
  }
  return closed;
}
