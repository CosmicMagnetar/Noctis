import { readUsers } from './api.js';
export function summary(ids, cb) {
  readUsers(ids, (err, users) => {
    if (err) return cb(err);
    cb(null, `${users.length} users: ${users.map((u) => u.name).join(', ')}`);
  });
}
