/* The Live view: one open conversation with Claude or Codex in the project's own files. Every step is
   shown as it happens, requests are answered in place, and Stop or Esc ends the turn at once.
   src/daemon/direct.ts keeps the history, so a reload shows the whole conversation again. */
'use strict';
(() => {
  const K = () => window.kaizen;
  const $ = (id) => document.getElementById(id);
  const NAMES = { claude: 'Claude', codex: 'Codex' };
  const DID = { allow: 'You allowed', refuse: 'You refused', text: 'You answered', expired: 'No answer in time, so refused', cancelled: 'No longer needed' };
  const WANTS = { command: 'run a command', network: 'use the internet', file: 'change a file', question: 'ask you something' };

  let id = '';
  let harness = '';
  let steer = false;
  let turn = false;
  let ended = false;
  let cursor = 0;
  let project = '';
  let busy = false;
  let acting = false;
  let asksKey = '';
  let reply = null; // the text block still growing: { el, text }
  let tools = new Map();
  let files = new Map(); // path -> patches, oldest first
  let picked = '';

  let agents = null; // id -> 'ready' | 'missing' | 'signed-out' | 'unknown', once checked
  let looking = null;
  let chosen = false; // the person picked an agent, so do not pick one for them

  const visible = () => document.body.dataset.view === 'live';
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const say = (where, err) => { $(where).textContent = err && err.message !== 'auth' ? err.message || String(err) : ''; };

  function reset() {
    id = ''; harness = ''; steer = false; turn = false; ended = false; cursor = 0; asksKey = ''; reply = null; picked = '';
    tools = new Map();
    files = new Map();
    $('live-log').replaceChildren();
    $('live-asks').replaceChildren();
    say('live-error');
    renderFiles();
    renderState();
  }

  function renderState() {
    $('live-start').hidden = Boolean(id);
    $('live-session').hidden = !id;
    $('live-dot').hidden = !id || ended;
    $('live-title').textContent = NAMES[harness] || harness;
    $('live-state').textContent = ended ? 'Ended' : $('live-asks').childElementCount ? 'Needs you' : turn ? 'Working' : 'Waiting for you';
    $('live-state').dataset.state = ended ? 'ended' : $('live-asks').childElementCount ? 'ask' : turn ? 'work' : 'idle';
    $('live-close').textContent = ended ? 'Start another' : 'End session';
    $('live-send').hidden = ended;
    $('live-stop').hidden = !turn;
    $('live-go').textContent = !turn ? 'Send' : steer ? 'Send now' : 'Stop and send';
    $('live-message').placeholder = turn ? 'Change what it is doing' : 'What next?';
  }

  // ---------- the conversation ----------
  /** A tool call in a few words: the command, the file or what it looks for. */
  function gist(name, input) {
    let v = input || '';
    try {
      const o = JSON.parse(v);
      if (o && typeof o === 'object') v = o.command ?? o.file_path ?? o.path ?? o.pattern ?? o.query ?? o.url ?? o.description ?? v;
    } catch { /* already plain text */ }
    return `${name}  ${String(v).split('\n')[0].slice(0, 160)}`;
  }

  /** What a request is about, without the wrapping: a shell command as it will run, anything else in full.
      A command that asks for more, such as running outside the sandbox, stays in full so nobody allows that unseen. */
  function plain(text) {
    const site = text.match(/^SandboxNetworkAccess \{"host":"([^"\\]+)"\}$/);
    if (site) return `Connect to ${site[1]}`;
    const m = text.match(/^Bash (\{[\s\S]*\})$/);
    try {
      const { command, description, timeout, ...more } = JSON.parse(m[1]);
      return command && !Object.keys(more).length ? command : text;
    } catch { return text; }
  }

  function toolRow(e) {
    let row = tools.get(e.id);
    if (!row) {
      row = el('details', 'live-tool');
      row.append(el('summary'), el('pre', 'in'), el('pre', 'out'));
      row.dataset.name = gist(e.name, e.input);
      tools.set(e.id, row);
      $('live-log').append(row);
      reply = null;
    }
    row.dataset.state = e.state;
    const [head, input, output] = row.children;
    head.textContent = `${{ running: '◐', done: '✓', failed: '✗', stopped: '–' }[e.state]} ${row.dataset.name}${e.state === 'failed' ? ' · failed' : ''}`;
    if (e.input) input.textContent = e.input.slice(0, 20_000);
    if (e.output) output.textContent = e.output.slice(0, 20_000);
    input.hidden = !input.textContent;
    output.hidden = !output.textContent;
  }

  function line(cls, text) { reply = null; $('live-log').append(el('p', cls, text)); }

  function show(e) {
    if (e.type === 'text') {
      if (!reply) { reply = { el: el('div', 'live-reply'), text: '' }; $('live-log').append(reply.el); }
      reply.text += e.delta;
      reply.el.innerHTML = K().md(reply.text);
    } else if (e.type === 'tool') toolRow(e);
    else if (e.type === 'sent') line('live-you', e.text);
    else if (e.type === 'unsent') line('live-line bad', `Not sent: ${e.error}`);
    else if (e.type === 'answered') line('live-line', `${DID[e.answer]}: ${(e.reply ?? plain(e.text)).split('\n')[0].slice(0, 200)}`);
    else if (e.type === 'diff') {
      if (!files.has(e.path)) files.set(e.path, []);
      files.get(e.path).push(e.patch);
      picked = e.path;
    } else if (e.type === 'turn') {
      // Steps cut off by a stop never report an end.
      if (e.state !== 'started') for (const [key, row] of tools) if (row.dataset.state === 'running') toolRow({ id: key, state: 'stopped' });
      if (e.state === 'interrupted') line('live-line', 'Stopped.');
      if (e.state === 'failed') line('live-line bad', e.error);
      reply = null;
    } else if (e.type === 'closed') line(e.error ? 'live-line bad' : 'live-line', e.error || 'Session ended.');
  }

  // ---------- files changed ----------
  function renderFiles() {
    const host = $('live-files');
    host.replaceChildren(el('h3', '', files.size ? `Files changed · ${files.size}` : 'Files changed'));
    if (!files.size) return host.append(el('p', 'muted', 'Nothing yet.'));
    const list = el('ul');
    for (const path of files.keys()) {
      const b = el('button', '', path.split('/').slice(-2).join('/'));
      b.type = 'button';
      b.title = path;
      b.setAttribute('aria-pressed', path === picked);
      b.addEventListener('click', () => { picked = path; renderFiles(); });
      const li = el('li');
      li.append(b);
      list.append(li);
    }
    const pre = el('pre', 'live-diff');
    pre.tabIndex = 0;
    pre.setAttribute('aria-label', `Changes in ${picked}`);
    for (const l of (files.get(picked) || []).join('\n').split('\n').slice(0, 2000)) {
      pre.append(el('span', l.startsWith('@@') ? 'h' : l.startsWith('+') ? 'a' : l.startsWith('-') ? 'd' : '', l + '\n'));
    }
    host.append(list, pre);
  }

  // ---------- requests ----------
  function renderAsks(requests) {
    const key = requests.map((r) => r.id).join();
    if (key === asksKey) return; // keeps an answer being typed
    asksKey = key;
    $('live-asks').replaceChildren(...requests.map((r) => {
      const form = el('form', 'live-ask');
      form.append(el('b', '', `${NAMES[r.harness] || r.harness} wants to ${WANTS[r.kind]}`), el('pre', '', plain(r.text)));
      const row = el('div', 'live-ask-row');
      const button = (label, value, cls) => { const b = el('button', cls, label); b.value = value; row.append(b); };
      if (r.kind === 'question') {
        const t = el('textarea');
        t.rows = 2; t.maxLength = 4000;
        t.setAttribute('aria-label', 'Your answer');
        form.append(t);
        button('Answer', 'text', 'btn primary');
      } else button('Allow once', 'allow', 'btn primary');
      button('Refuse', 'refuse', 'btn');
      form.append(row);
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const action = ev.submitter?.value;
        const text = form.querySelector('textarea')?.value.trim();
        if (!action || (action === 'text' && !text)) return;
        void act(() => K().api('/api/direct/answer', { method: 'POST', body: JSON.stringify({ id: r.id, action, text }) }));
      });
      return form;
    }));
  }

  // ---------- talking to the server ----------
  async function refresh() {
    if (busy || !K()) return;
    if (K().isDevice()) { $('view-live').hidden = $('tab-live').hidden = true; return; } // Live sessions are run from the computer.
    busy = true;
    const at = K().projectId();
    try {
      if (at !== project) { project = at; reset(); }
      if (!id) {
        const { session } = await K().api('/api/direct');
        if (at !== K().projectId() || !session) return;
        id = session.id;
      }
      if (ended) return;
      const s = await K().api(`/api/direct/${encodeURIComponent(id)}?after=${cursor}`);
      if (at !== K().projectId() || s.id !== id) return;
      if (s.truncated && !cursor) line('live-line', 'The start of this long session is no longer shown.');
      ({ harness, turn, cursor } = s);
      steer = s.can.steer;
      ended = s.closed;
      const log = $('live-log');
      const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 40;
      const changed = s.events.some((x) => x.event.type === 'diff');
      for (const { event } of s.events) show(event);
      if (changed) renderFiles();
      renderAsks(s.requests);
      renderState();
      if (follow) log.scrollTop = log.scrollHeight;
    } catch (err) {
      if (at === K().projectId()) say('live-error', err);
    } finally { busy = false; }
  }

  // ---------- can the chosen agent work? ----------
  const SIGN_IN = { claude: 'claude auth login', codex: 'codex login' };

  /** Ask once per page, or again when the person says they fixed it. A failed check never blocks. */
  function checkAgents(fresh) {
    if (!K() || K().isDevice() || (looking && !fresh)) return looking;
    looking = (async () => {
      if (fresh) renderAgent('Checking…');
      try {
        setups = await K().api('/api/agent-setup').catch(() => ({})); // An install goes on while this page is reloaded.
        const { clis } = await K().api(`/api/doctor${fresh ? '?fresh=1' : ''}`);
        agents = Object.fromEntries(Object.keys(NAMES).map((name) => {
          const c = clis.find((x) => x.id === name);
          return [name, !c || !c.installed ? 'missing' : { 'signed-in': 'ready', 'signed-out': 'signed-out' }[c.auth?.state] || 'unknown'];
        }));
        const pick = $('live-agent');
        const works = (name) => agents[name] === 'ready' || agents[name] === 'unknown';
        if (!chosen && !works(pick.value)) pick.value = Object.keys(NAMES).find(works) || pick.value;
      } catch { agents = null; looking = null; }
      renderAgent();
      void watchSetup();
    })();
    return looking;
  }

  const COMPANY = { claude: 'Anthropic', codex: 'OpenAI' };
  const ACCOUNT = { claude: 'You need a paid Claude plan or an Anthropic Console account.', codex: 'You need a ChatGPT account.' };
  const ALSO = { claude: '', codex: ' It also adds a line to your shell settings, so Terminal finds it.' };
  // The same installers the button runs, for people who would rather do it themselves.
  const WINDOWS = /Win/.test(navigator.platform);
  const BY_HAND = WINDOWS
    ? { claude: 'irm https://claude.ai/install.ps1 | iex', codex: 'irm https://chatgpt.com/codex/install.ps1 | iex' }
    : { claude: 'curl -fsSL https://claude.ai/install.sh | bash', codex: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh' };
  let setups = {}; // agent -> how its install or sign-in is going, from the server
  let watching = false;

  function button(label, onClick, cls = 'btn') {
    const b = el('button', cls, label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  async function setUp(agent, action) {
    try {
      setups = await K().api('/api/agent-setup', { method: 'POST', body: JSON.stringify({ agent, action }) });
    } catch (err) {
      setups = { ...setups, [agent]: { step: 'failed', error: err.message } };
    }
    renderAgent();
    void watchSetup();
  }

  /** Follow a running install or sign-in until it ends, then look at the agents again. */
  async function watchSetup() {
    if (watching) return;
    watching = true;
    const busyNow = () => Object.values(setups).some((s) => s.step === 'installing' || s.step === 'signing-in');
    let changed = false;
    try {
      while (busyNow()) {
        changed = true;
        await new Promise((r) => setTimeout(r, 1000));
        const before = JSON.stringify(setups);
        setups = await K().api('/api/agent-setup').catch(() => setups);
        if (JSON.stringify(setups) !== before) renderAgent();
      }
    } finally { watching = false; }
    if (changed) await checkAgents(true);
  }

  function renderAgent(note) {
    const host = $('live-agent-state');
    const name = $('live-agent').value;
    const label = NAMES[name];
    const state = agents?.[name];
    const setup = setups[name] || { step: 'idle' };
    const blocked = state === 'missing' || state === 'signed-out';
    $('live-begin').dataset.blocked = blocked || '';
    $('live-begin').disabled = acting || blocked;
    if (note) { host.textContent = note; return; }
    if (!blocked) { host.textContent = state === 'ready' ? `${label} is ready.` : ''; return; }

    const row = el('div', 'live-fix');
    if (setup.step === 'installing' || setup.step === 'signing-in') {
      row.append(button('Cancel', () => void setUp(name, 'stop')));
      const parts = [el('p', '', setup.step === 'installing'
        ? `Installing ${label}. This can take a few minutes.`
        : `Finish signing in to ${label} in your browser. This page notices when you are done.`)];
      if (setup.url) {
        const open = el('a', '', 'Browser did not open? Open the sign-in page');
        open.href = setup.url;
        open.target = '_blank';
        open.rel = 'noopener noreferrer';
        row.append(open);
      }
      host.replaceChildren(...parts, row);
      return;
    }

    const missing = state === 'missing';
    row.append(
      button(missing ? `Install ${label}` : `Sign in to ${label}`, () => void setUp(name, missing ? 'install' : 'sign-in'), 'btn primary'),
      button('Check again', () => void checkAgents(true)),
    );
    const parts = [
      el('p', '', missing ? `${label} is not installed on this computer.` : `${label} is installed. Sign in once to use it.`),
      row,
      el('p', 'live-more', missing
        ? `Downloads and runs ${COMPANY[name]}’s own installer. It goes in your own folder and needs no administrator password.${WINDOWS ? '' : ALSO[name]} ${ACCOUNT[name]}`
        : `Opens ${COMPANY[name]}’s sign-in page in your browser. Noctis never sees your password. ${ACCOUNT[name]}`),
    ];
    if (setup.step === 'failed') parts.unshift(el('p', 'live-error', setup.error));

    const own = el('details', 'live-more');
    const code = el('code', '', missing ? BY_HAND[name] : SIGN_IN[name]);
    const copy = button('Copy', () => {
      // The desktop app refuses the clipboard permission; copying a selection needs none.
      getSelection().selectAllChildren(code);
      copy.textContent = document.execCommand('copy') ? 'Copied' : 'Press Ctrl or ⌘ + C';
    });
    const line = el('div', 'live-fix');
    line.append(code, copy);
    own.append(el('summary', '', `Do it in ${WINDOWS ? 'PowerShell' : 'Terminal'} instead`), line);
    parts.push(own);
    host.replaceChildren(...parts);
  }

  /** One action at a time, then the newest state. Returns whether it worked. */
  async function act(fn, where = 'live-error') {
    if (acting) return false;
    acting = true;
    say(where);
    for (const b of $('live').querySelectorAll('button[type=submit], .live-ask button')) b.disabled = true;
    try { await fn(); return true; } catch (err) { say(where, err); return false; } finally {
      acting = false;
      for (const b of $('live').querySelectorAll('button[type=submit], .live-ask button')) b.disabled = Boolean(b.dataset.blocked);
      await refresh();
    }
  }
  const control = (action, text) => K().api(`/api/direct/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ action, text }) });
  async function stop() {
    if (!turn || !id) return;
    $('live-stop').disabled = true; // Not through act(): Stop works while a message is on its way.
    try { await control('interrupt'); } catch (err) { say('live-error', err); }
    $('live-stop').disabled = false;
    await refresh();
  }

  addEventListener('DOMContentLoaded', () => {
    $('live-start').addEventListener('submit', (e) => {
      e.preventDefault();
      const text = $('live-first').value.trim();
      if (!text || $('live-begin').disabled) return;
      $('live-begin').textContent = 'Starting…'; // An agent takes a few seconds to open.
      void act(async () => {
        const opened = await K().api('/api/direct', { method: 'POST', body: JSON.stringify({ harness: $('live-agent').value }) });
        id = opened.id;
        harness = opened.harness;
        renderState();
        await control('send', text);
        $('live-first').value = '';
      }, 'live-start-error').then((ok) => { $('live-begin').textContent = 'Start'; if (ok) $('live-message').focus(); else if (id) { say('live-error', { message: $('live-start-error').textContent }); say('live-start-error'); } });
    });
    $('live-send').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = $('live-message');
      const text = input.value.trim();
      if (text) void act(() => control(turn ? 'redirect' : 'send', text)).then((ok) => { if (ok && input.value.trim() === text) input.value = ''; });
    });
    for (const [box, form] of [['live-message', 'live-send'], ['live-first', 'live-start']]) $(box).addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $(form).requestSubmit(); }
    });
    $('live-stop').addEventListener('click', () => void stop());
    $('live-close').addEventListener('click', () => { if (ended) { reset(); $('live-first').focus(); } else void act(() => control('close')); });
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && visible() && turn && !e.isComposing) { e.preventDefault(); void stop(); } });
    $('live-agent').addEventListener('change', () => { chosen = true; renderAgent(); });
    $('live-examples').addEventListener('click', (e) => {
      if (!e.target.matches('.chip')) return;
      $('live-first').value = e.target.textContent;
      $('live-first').focus();
    });
    document.addEventListener('kz:view', () => { if (visible()) { void refresh(); void checkAgents(); } });
    document.addEventListener('kz:ready', () => { if (visible()) void checkAgents(); });
    document.addEventListener('kz:project', () => void refresh());
    // Fast while it is on screen; slow otherwise, to light the dot in the tab.
    let ticks = 0;
    setInterval(() => { if (!document.hidden && (visible() || ticks++ % 10 === 0)) void refresh(); }, 500);
  });
})();
