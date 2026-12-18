import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const FILE = process.env.NOTES_FILE || './notes.json';
const load = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : { next: 1, notes: [] });
const save = (db) => writeFileSync(FILE, JSON.stringify(db, null, 2));
const fail = (msg) => { process.stderr.write(msg + '\n'); process.exit(1); };
const show = (n) => `#${n.id} [${n.done ? 'x' : ' '}] ${n.text}${n.tags.map((t) => ` #${t}`).join('')}`;

const [cmd, ...args] = process.argv.slice(2);
const db = load();
const flag = (name) => {
  const out = [];
  for (let i = 0; i < args.length; i++) if (args[i] === name) { if (args[i + 1] === undefined) fail(`${name} needs a value`); out.push(args[i + 1]); args.splice(i, 2); i--; }
  return out;
};
const find = (raw) => {
  const id = Number(raw);
  const n = db.notes.find((x) => x.id === id);
  if (!raw || !n) fail(`No note #${raw ?? ''}`);
  return n;
};
switch (cmd) {
  case 'add': {
    const tags = flag('--tag');
    const text = args.join(' ').trim();
    if (!text) fail('add needs some text');
    const n = { id: db.next++, text, tags, done: false };
    db.notes.push(n);
    save(db);
    console.log(`Added #${n.id}`);
    break;
  }
  case 'list': {
    const all = args.includes('--all');
    const [tag] = flag('--tag');
    const rows = db.notes.filter((n) => (all || !n.done) && (!tag || n.tags.includes(tag)));
    console.log(rows.length ? rows.map(show).join('\n') : 'No notes.');
    break;
  }
  case 'done': { const n = find(args[0]); n.done = true; save(db); console.log(`Done #${n.id}`); break; }
  case 'rm': { const n = find(args[0]); db.notes = db.notes.filter((x) => x !== n); save(db); console.log(`Removed #${n.id}`); break; }
  case 'search': {
    const words = args.join(' ').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) fail('search needs words');
    const rows = db.notes.filter((n) => words.every((w) => n.text.toLowerCase().includes(w)));
    console.log(rows.length ? rows.map(show).join('\n') : 'No notes.');
    break;
  }
  default: fail(`Unknown command: ${cmd ?? '(none)'}`);
}
