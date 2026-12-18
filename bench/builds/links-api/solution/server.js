import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';

const FILE = process.env.DATA_FILE || './links.json';
let links = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : [];
const save = () => writeFileSync(FILE, JSON.stringify(links, null, 2));
const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(body === undefined ? '' : JSON.stringify(body));
};
const id = () => { let x; do x = randomBytes(5).toString('base64url').replace(/[^a-zA-Z0-9]/g, '').slice(0, 6); while (!x || links.some((l) => l.id === x)); return x; };
const readBody = (req) => new Promise((resolve) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => resolve(s)); });

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const m = url.pathname.match(/^\/(links|r)(?:\/([^/]+))?$/);
  if (!m) return json(res, 404, { error: 'not found' });
  const [, base, key] = m;
  const link = key && links.find((l) => l.id === key);
  if (base === 'r' && req.method === 'GET' && key) {
    if (!link) return json(res, 404, { error: 'no such link' });
    link.clicks++;
    save();
    res.writeHead(302, { location: link.url });
    return res.end();
  }
  if (base === 'links' && !key && req.method === 'POST') {
    let body;
    try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'body must be JSON' }); }
    let ok = false;
    try { ok = ['http:', 'https:'].includes(new URL(body?.url).protocol); } catch {}
    if (!ok) return json(res, 400, { error: 'url must be an absolute http(s) URL' });
    const l = { id: id(), url: body.url, title: typeof body.title === 'string' ? body.title : '', clicks: 0, at: Date.now() };
    links.push(l);
    save();
    const { at, ...out } = l;
    return json(res, 201, out);
  }
  const view = ({ at, ...l }) => l;
  if (base === 'links' && !key && req.method === 'GET') return json(res, 200, [...links].sort((a, b) => b.at - a.at || links.indexOf(b) - links.indexOf(a)).map(view));
  if (base === 'links' && key && req.method === 'GET') return link ? json(res, 200, view(link)) : json(res, 404, { error: 'no such link' });
  if (base === 'links' && key && req.method === 'DELETE') {
    if (!link) return json(res, 404, { error: 'no such link' });
    links = links.filter((l) => l !== link);
    save();
    res.writeHead(204);
    return res.end();
  }
  return json(res, 404, { error: 'not found' });
}).listen(Number(process.env.PORT) || 3000);
