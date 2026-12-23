export function open(store, id, owner) {
  if (store.get(id)) throw new Error(`account ${id} exists`);
  store.set(id, { owner, balance: 0 });
  return store.get(id);
}

export function deposit(store, id, cents) {
  const account = store.get(id);
  if (!account) throw new Error(`no account ${id}`);
  store.set(id, { ...account, balance: account.balance + cents });
}

export function transfer(store, from, to, cents) {
  const a = store.get(from);
  const b = store.get(to);
  if (!a || !b) throw new Error('no such account');
  if (a.balance < cents) throw new Error('insufficient funds');
  store.set(from, { ...a, balance: a.balance - cents });
  store.set(to, { ...b, balance: b.balance + cents });
}

/** Close every empty account; returns the ids closed. */
export function closeEmpty(store) {
  const closed = [];
  store.list().forEach((id) => {
    if (store.get(id).balance === 0) {
      store.remove(id);
      closed.push(id);
    }
  });
  return closed;
}
