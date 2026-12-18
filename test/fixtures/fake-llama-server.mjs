#!/usr/bin/env node
// A stand-in for llama.cpp's llama-server: same flags it is started with, same HTTP API
// (/health answering 503 while "loading", /v1/models, /v1/chat/completions with tool calls,
// JSON mode and logprobs). Answers are rules, so tests and benchmarks are deterministic.
// FAKE_LLAMA_WRONG=<word> makes every one-word answer that word (a confidently wrong small model).
// FAKE_LLAMA_FAIL=1 exits at once (a server that cannot load its model).
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';

const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const model = flag('-m');
const port = Number(flag('--port', '8080'));
const host = flag('--host', '127.0.0.1');
const alias = flag('--alias', model ? model.split(/[\\/]/).pop().replace(/\.gguf$/i, '') : 'fake');
if (process.env.FAKE_LLAMA_FAIL || !model || !existsSync(model)) {
  console.error(`error: failed to load model '${model}'`);
  process.exit(1);
}
const readyAt = Date.now() + Number(process.env.FAKE_LLAMA_LOAD_MS ?? 300);
let calls = 0;

function answer(body) {
  const sys = body.messages.find((m) => m.role === 'system')?.content ?? '';
  const user = [...body.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const wrong = process.env.FAKE_LLAMA_WRONG;
  if (body.tools?.length) {
    if (/open|look at/i.test(user)) return { tool: { name: 'read_file', args: { path: (user.match(/[\w./-]+\.\w+/) ?? ['src/app.ts'])[0] } } };
    if (/tests? pass/i.test(user)) return { tool: { name: 'run_tests', args: {} } };
    if (body.tools.some((t) => t.function.name === 'list') && !body.messages.some((m) => m.role === 'tool')) return { tool: { name: 'list', args: { path: '.' } } };
  }
  if (/404/.test(user)) return { text: 'HTTP 404 means Not Found: the server has no such resource.' };
  if (body.response_format?.type === 'json_object' || /JSON only/i.test(sys)) {
    const count = Number(user.match(/\d+/)?.[0] ?? 0);
    const name = user.match(/the (\w+) app/i)?.[1] ?? 'x';
    return { text: JSON.stringify({ name, count }) };
  }
  if (/Propose one to three/i.test(sys)) return { text: wrong ?? JSON.stringify(['Correct the typo', 'Review the diff']) };
  if (/Classify/i.test(sys)) {
    if (wrong) return { text: wrong };
    const k = /fail|error|bug|crash|null/i.test(user) ? 'debug' : /rename|format|typo/i.test(user) ? 'mechanical' : /review/i.test(user) ? 'review' : /explain|what does/i.test(user) ? 'explain' : /plan|design/i.test(user) ? 'plan' : 'implement';
    return { text: k };
  }
  if (/route/i.test(sys)) return { text: wrong ?? (/\d{2,} files|across|refactor|architecture/i.test(user) ? 'cloud' : 'local') };
  if (/how hard/i.test(sys)) return { text: wrong ?? (/concurren|security|across/i.test(user) ? 'hard' : /fix|bug/i.test(user) ? 'medium' : 'light') };
  return { text: `Done. I looked at it with ${alias}.` };
}

const server = createServer((req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.url === '/health') return Date.now() < readyAt ? send(503, { error: { message: 'Loading model' } }) : send(200, { status: 'ok' });
  if (Date.now() < readyAt) return send(503, { error: { message: 'Loading model' } });
  if (req.method === 'GET' && req.url === '/v1/models') return send(200, { object: 'list', data: [{ id: alias, object: 'model', owned_by: 'llamacpp' }] });
  if (req.method === 'GET' && req.url === '/calls') return send(200, { calls });
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      calls++;
      const body = JSON.parse(raw);
      const a = answer(body);
      const message = a.tool
        ? { role: 'assistant', content: null, tool_calls: [{ id: `call_${calls}`, type: 'function', function: { name: a.tool.name, arguments: JSON.stringify(a.tool.args) } }] }
        : { role: 'assistant', content: a.text };
      const words = (a.text ?? '').split(/\s+/).filter(Boolean);
      send(200, {
        id: `chatcmpl-${calls}`, object: 'chat.completion', model: alias,
        choices: [{ index: 0, finish_reason: a.tool ? 'tool_calls' : 'stop', message, ...(body.logprobs ? { logprobs: { content: words.map((w) => ({ token: w, logprob: -0.05 })) } } : {}) }],
        usage: { prompt_tokens: Math.ceil(raw.length / 4), completion_tokens: Math.max(1, words.length), total_tokens: Math.ceil(raw.length / 4) + words.length },
      });
    });
    return;
  }
  send(404, { error: { message: 'File Not Found' } });
});
server.listen(port, host, () => console.log(`main: server is listening on http://${host}:${port} - starting the main loop`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => server.close(() => process.exit(0)));
