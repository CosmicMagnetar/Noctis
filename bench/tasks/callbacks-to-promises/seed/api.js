import { fetchRow } from './db.js';
export function readUser(id, cb) {
  fetchRow(id, (err, row) => (err ? cb(err) : cb(null, row)));
}
export function readUsers(ids, cb) {
  const out = [];
  let i = 0;
  const next = () => {
    if (i === ids.length) return cb(null, out);
    readUser(ids[i++], (err, u) => {
      if (err) return cb(err);
      out.push(u);
      next();
    });
  };
  next();
}
