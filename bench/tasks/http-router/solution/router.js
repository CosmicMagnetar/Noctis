import { match, moreExact, segments } from './match.js';

export function createRouter() {
  const routes = [];
  return {
    on(method, pattern, handler) {
      const parts = segments(pattern);
      if (parts.some((p, i) => p[0] === '*' && i < parts.length - 1)) throw new Error(`"*" must come last: ${pattern}`);
      const shape = JSON.stringify(parts.map((p) => (p[0] === ':' || p[0] === '*' ? p[0] : `=${p}`)));
      if (routes.some((r) => r.method === method && r.shape === shape)) throw new Error(`${method} ${pattern} is already registered`);
      routes.push({ method, parts, shape, handler });
      return this;
    },
    handle(method, url) {
      const cut = url.indexOf('?');
      let path;
      try {
        path = segments(cut < 0 ? url : url.slice(0, cut)).map(decodeURIComponent);
      } catch {
        return { status: 400 };
      }
      const fits = routes.map((r) => ({ ...r, params: match(r.parts, path) })).filter((r) => r.params).sort((a, b) => moreExact(a.parts, b.parts));
      if (!fits.length) return { status: 404 };
      const best = fits.find((r) => r.method === method) ?? (method === 'HEAD' ? fits.find((r) => r.method === 'GET') : undefined);
      if (!best) {
        const allow = new Set(fits.map((r) => r.method));
        if (allow.has('GET')) allow.add('HEAD');
        return { status: 405, allow: [...allow].sort() };
      }
      const query = {};
      for (const [k, v] of new URLSearchParams(cut < 0 ? '' : url.slice(cut + 1))) {
        query[k] = Object.hasOwn(query, k) ? [query[k], v].flat() : v;
      }
      return { status: 200, params: best.params, query, handler: best.handler };
    },
  };
}
