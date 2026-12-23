import { segments } from './match.js';

export function createRouter() {
  const routes = [];
  return {
    on(method, pattern, handler) {
      routes.push({ method, parts: segments(pattern), handler });
      return this;
    },
    handle(method, url) {
      const parts = segments(url);
      const r = routes.find((x) => x.method === method && x.parts.join('/') === parts.join('/'));
      return r ? { status: 200, params: {}, query: {}, handler: r.handler } : { status: 404 };
    },
  };
}
