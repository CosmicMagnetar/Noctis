/* Noctis app: chat with Kai, the live plan board, and the Team board where you watch the agents
   work as a company around Kai. Plain JavaScript, no build step. Talks only to this server. */
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const md = (t) => esc(t)
    .replace(/```[\w-]*\n([\s\S]*?)```/g, (_, c) => `<pre>${c}</pre>`)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  const when = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const clock = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } },
  };
  const params = new URLSearchParams(location.search);
  // The Mac app hides the title bar, so the top bar leaves room for the window buttons.
  if (['mac', '1'].includes(params.get('app'))) document.body.classList.add('desktop-app');
  if (params.get('app') === 'mac') document.body.classList.add('app');

  // ---------- auth and api ----------
  // A paired phone keeps its own device token (phone.js); the serve token lives only for the tab.
  let token = sessionStorage.getItem('kz') || store.get('kz:device', '');
  function takeTokenFromHash() {
    if (!location.hash.startsWith('#token=')) return;
    token = decodeURIComponent(location.hash.slice(7));
    sessionStorage.setItem('kz', token);
    history.replaceState(null, '', location.pathname + location.search);
  }
  takeTokenFromHash();
  const pairing = window.kzPairing?.then((device) => { token = device.token; }, () => {});
  let project = store.get('kz:project', '');
  async function api(path, opts = {}) {
    if (pairing) await pairing;
    const requestToken = token;
    const headers = { authorization: 'Bearer ' + requestToken, ...(project ? { 'x-kaizen-project': project } : {}), ...(opts.body && !opts.rawBody ? { 'content-type': 'application/json' } : {}), ...(opts.headers || {}) };
    const r = await fetch(path, { method: opts.method || 'GET', headers, body: opts.body, signal: opts.signal });
    if (r.status === 401) {
      if (requestToken === token) {
        token = '';
        sessionStorage.removeItem('kz');
        if (requestToken === store.get('kz:device', '')) {
          try { localStorage.removeItem('kz:device'); } catch { /* blocked */ }
        }
        showLogin();
      }
      throw new Error('auth');
    }
    if (opts.raw) return r;
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  }
  function showLogin() {
    const d = $('login');
    if (!d.open) d.showModal();
  }
  $('login-form').addEventListener('submit', (e) => {
    e.preventDefault();
    token = new FormData(e.target).get('token').trim();
    sessionStorage.setItem('kz', token);
    $('login').close();
    boot();
  });

  // ---------- theme and layout ----------
  const root = document.documentElement;
  function applyTheme(t) { if (t === 'dark' || t === 'light') root.dataset.theme = t; else delete root.dataset.theme; }
  const systemDark = matchMedia('(prefers-color-scheme: dark)');
  const effectiveDark = () => root.dataset.theme ? root.dataset.theme === 'dark' : systemDark.matches;
  function updateThemeButton() {
    const label = effectiveDark() ? 'Switch to light mode' : 'Switch to dark mode';
    $('toggle-theme').dataset.activeTheme = effectiveDark() ? 'dark' : 'light';
    $('toggle-theme').title = label;
    $('toggle-theme').setAttribute('aria-label', label);
    document.dispatchEvent(new CustomEvent('kz:theme'));
  }
  applyTheme(store.get('kz:theme', ''));
  updateThemeButton();
  systemDark.addEventListener('change', updateThemeButton);
  addEventListener('storage', (event) => {
    if (event.key !== 'kz:theme') return;
    applyTheme(store.get('kz:theme', ''));
    updateThemeButton();
    if ($('setup-theme')) $('setup-theme').value = root.dataset.theme ?? '';
  });
  $('toggle-theme').addEventListener('click', () => {
    const dark = effectiveDark();
    const next = dark ? 'light' : 'dark';
    applyTheme(next);
    store.set('kz:theme', next);
    updateThemeButton();
  });
  document.body.dataset.layout = store.get('kz:layout', 'panes');
  let characterTheme = store.get('kz:character-office', true) === true;
  let officeModule;
  document.body.dataset.characterTheme = String(characterTheme);
  function setCharacterTheme(enabled) {
    characterTheme = enabled;
    store.set('kz:character-office', enabled);
    document.body.dataset.characterTheme = String(enabled);
    renderPlan();
    renderTeam();
    loadCharacterOffice();
  }
  $('edit-office-characters').addEventListener('click', async () => {
    const dialog = $('office-looks-sheet');
    $('looks-body').textContent = 'Loading the 3D preview…';
    dialog.showModal();
    try { await import('/looks3d.js'); window.kaizenLooks3d.open(); }
    catch { $('looks-body').textContent = 'The 3D editor could not load. Close it and try again.'; }
  });
  $('enable-character-office').addEventListener('click', () => setCharacterTheme(true));
  function loadCharacterOffice() {
    if (!characterTheme) return;
    if (document.body.dataset.view === 'team') {
      window.kaizenOffice?.render();
      officeModule ??= import('/office3d.js').catch(() => { officeModule = undefined; });
    }
  }

  $('toggle-layout').addEventListener('click', () => {
    const next = document.body.dataset.layout === 'panes' ? 'drawer' : 'panes';
    document.body.dataset.layout = next;
    store.set('kz:layout', next);
    closeDrawers();
    if (document.body.dataset.view === 'result') setView('chat');
    drawWires();
  });
  const wide = () => matchMedia('(min-width: 1100px)').matches;
  function closeDrawers() {
    document.body.classList.remove('side-open', 'board-open');
    $('scrim').hidden = true;
    $('open-side').setAttribute('aria-expanded', 'false');
    $('toggle-board').setAttribute('aria-expanded', 'false');
  }
  function openDrawer(which) {
    closeDrawers();
    document.body.classList.add(which + '-open');
    $('scrim').hidden = false;
    (which === 'side' ? $('open-side') : $('toggle-board')).setAttribute('aria-expanded', 'true');
  }
  $('open-side').addEventListener('click', () => (document.body.classList.contains('side-open') ? closeDrawers() : openDrawer('side')));
  $('toggle-board').addEventListener('click', () => (document.body.classList.contains('board-open') ? closeDrawers() : openDrawer('board')));
  $('close-board').addEventListener('click', closeDrawers);
  $('scrim').addEventListener('click', closeDrawers);
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDrawers();
    // Cmd/Ctrl+K, or "/" outside a text field, jumps to the message box from anywhere.
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') || document.activeElement?.isContentEditable;
    if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !typing)) { e.preventDefault(); closeDrawers(); ta.focus(); }
  });

  function setView(v) {
    if (v === 'result' && wide() && !new URLSearchParams(location.search).has('result')) v = 'chat';
    document.body.dataset.view = v;
    $('view-result').setAttribute('aria-pressed', v === 'result');
    $('chat').hidden = v !== 'chat';
    $('team').hidden = v !== 'team';
    $('work').hidden = v !== 'work';
    $('crew').hidden = v !== 'agents';
    $('view-agents').setAttribute('aria-pressed', v === 'agents');
    $('view-work').setAttribute('aria-pressed', v === 'work');
    $('view-chat').setAttribute('aria-pressed', v === 'chat');
    $('view-team').setAttribute('aria-pressed', v === 'team');
    $('tab-chat').setAttribute('aria-pressed', v === 'chat');
    $('tab-team').setAttribute('aria-pressed', v === 'team');
    $('tab-work').setAttribute('aria-pressed', v === 'work');
    $('tab-plan').setAttribute('aria-pressed', v === 'result');
    $('inbox').hidden = v !== 'inbox';
    $('tab-inbox').setAttribute('aria-pressed', v === 'inbox');
    $('view-inbox').setAttribute('aria-pressed', v === 'inbox');
    if (v === 'team') { requestAnimationFrame(drawWires); loadCharacterOffice(); }
    document.dispatchEvent(new CustomEvent('kz:view', { detail: v }));
  }
  $('view-chat').addEventListener('click', () => setView('chat'));
  $('view-team').addEventListener('click', () => setView('team'));
  $('view-work').addEventListener('click', () => setView('work'));
  $('view-agents').addEventListener('click', () => setView('agents'));
  $('manage-agents').addEventListener('click', () => { closeDrawers(); setView('agents'); });
  $('tab-chat').addEventListener('click', () => { closeDrawers(); setView('chat'); });
  $('tab-team').addEventListener('click', () => { closeDrawers(); setView('team'); });
  $('tab-work').addEventListener('click', () => { closeDrawers(); setView('work'); });
  $('tab-plan').addEventListener('click', () => { closeDrawers(); setView('result'); });
  $('view-result').addEventListener('click', () => setView('result'));
  let wasWide = wide();
  addEventListener('resize', () => {
    if (wide() !== wasWide) { wasWide = wide(); closeDrawers(); if (wasWide && document.body.dataset.view === 'result' && !new URLSearchParams(location.search).has('result')) setView('chat'); }
    drawWires();
  });

  // ---------- Kai ----------
  // Kai's anime face in chat: the same expressions as on a call.
  const FACES = { idle: 0, calling: 1, blink: 3, thinking: 4, love: 5, proud: 5 };
  const REACTIONS = { focused: 0, skeptical: 1, sad: 2, surprised: 3, happy: 4, tired: 5 };
  function kaiFace(emote) {
    const f = document.createElement('span');
    f.className = 'kai-face face';
    f.dataset.char = 'kai';
    f.setAttribute('aria-hidden', 'true');
    mood(f, emote);
    return f;
  }
  function mood(el, emote) {
    if (el?.dataset.char === 'kai') {
      const reaction = REACTIONS[emote];
      const i = reaction ?? FACES[emote] ?? 0;
      el.dataset.atlas = reaction === undefined ? 'speech' : 'reactions';
      el.style.setProperty('--col', i % 3);
      el.style.setProperty('--row', Math.floor(i / 3));
    }
  }
  /** Illustrated portraits for agent slots in the character theme. */
  function faceHtml(harness) {
    const portrait = window.kaizenFace?.portrait;
    if (!characterTheme || !portrait) return '';
    if (harness === 'kai') return '<span class="kai-face face" data-char="kai" aria-hidden="true"></span>';
    return `<img class="agent-portrait" src="${portrait(harness)}" alt="" width="32" height="32">`;
  }
  function moodAll(emote) {
    mood($('brand-kai'), emote);
    mood($('team-kai'), emote);
    $('ellery-brand').dataset.mood = emote;
  }
  loadCharacterOffice();
  const kaiEl = (cls, emote) => {
    const portrait = kaiFace(emote);
    portrait.classList.add(cls);
    return portrait;
  };



  // ---------- projects ----------
  let projects = [];
  async function loadProjects(preferred) {
    projects = await api('/api/projects');
    if (projects.some((p) => p.id === preferred)) project = preferred;
    if (!projects.some((p) => p.id === project)) project = projects[0]?.id || '';
    store.set('kz:project', project);
    const cur = projects.find((p) => p.id === project);
    const projectName = cur?.name?.split(/[/\\]/).filter(Boolean).at(-1) ?? '';
    $('crumb').textContent = projectName;
    $('crumb').title = projectName;
    $('projects').innerHTML = projects.map((p) => `<li><button data-id="${esc(p.id)}" aria-current="${p.id === project}" title="${esc(p.path)}"><span class="avatar">${esc(p.name.slice(0, 1).toUpperCase())}</span><span class="label">${esc(p.name)}</span></button></li>`).join('');
    $('projects').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => switchProject(b.dataset.id)));
  }
  async function switchProject(id) {
    if (id === project || busy) return;
    project = id;
    store.set('kz:project', id);
    plan = null;
    renderPlan();
    renderTeam();
    document.dispatchEvent(new CustomEvent('kz:project'));
    await loadProjects();
    openConvo(currentConvoId());
    loadRuns();
    closeDrawers();
  }
  $('add-project').addEventListener('click', () => { $('project-error').textContent = ''; $('project-sheet').showModal(); });
  $('project-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const p = await api('/api/projects', { method: 'POST', body: JSON.stringify({ path: new FormData(e.target).get('path').trim() }) });
      $('project-sheet').close();
      e.target.reset();
      await switchProject(p.id);
    } catch (err) { $('project-error').textContent = err.message; }
  });
  window.kaizenProjectsChanged = () => loadProjects().catch(() => {});

  // ---------- conversations (kept in this browser, per project) ----------
  const convosKey = () => 'kz:convos:' + project;
  const convos = () => store.get(convosKey(), []);
  const saveConvos = (list) => store.set(convosKey(), list.slice(0, 30));
  const currentConvoId = () => store.get('kz:convo:' + project, '') || (convos()[0] || {}).id || newConvo();
  let convo = null; // { id, title, updated, turns: [] }
  function newConvo() {
    const c = { id: 'c' + Date.now().toString(36), title: 'New conversation', updated: Date.now(), turns: [] };
    saveConvos([c, ...convos()]);
    return c.id;
  }
  function saveConvo() {
    if (!convo) return;
    convo.updated = Date.now();
    convo.turns = convo.turns.slice(-100);
    saveConvos([convo, ...convos().filter((c) => c.id !== convo.id)]);
    renderConvos();
  }
  function renderConvos() {
    const list = convos();
    $('convos').innerHTML = list.length
      ? list.map((c) => `<li><button data-id="${esc(c.id)}" aria-current="${convo && c.id === convo.id}"><span class="label">${esc(c.title)}</span><small>${esc(when(c.updated))}</small></button></li>`).join('')
      : '<li class="empty">No conversations yet.</li>';
    $('convos').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { if (!busy) { openConvo(b.dataset.id); closeDrawers(); } }));
  }
  function openConvo(id) {
    convo = convos().find((c) => c.id === id) || convos()[0];
    if (!convo) { newConvo(); convo = convos()[0]; }
    store.set('kz:convo:' + project, convo.id);
    $('msgs').innerHTML = '';
    if (!convo.turns.length) renderWelcome();
    convo.turns.forEach((t, i) => (t.role === 'user' ? addYou(t.text, false) : addKaiDone(t, i === convo.turns.length - 1)));
    renderConvos();
    scrollEnd();
  }
  $('new-convo').addEventListener('click', () => { if (!busy) { openConvo(newConvo()); closeDrawers(); $('composer-input').focus(); } });

  // ---------- chat ----------
  let mode = 'auto';
  let busy = false;
  const ta = $('composer-input');
  const intentButtons = [...document.querySelectorAll('[data-intent]')];
  const intentPrompts = { auto: 'Ask anything, or say what you want done', chat: 'Ask a question or talk through an idea', work: 'Describe the work to plan and verify' };
  const intentContext = { auto: 'Chooses a mode from your request', chat: 'Conversation only', work: 'Plan, run, and review repository work' };
  let composeIntent = 'auto';
  function setComposeIntent(value) {
    if (!Object.hasOwn(intentPrompts, value)) return;
    composeIntent = value;
    ta.placeholder = intentPrompts[value];
    $('composer-context').textContent = intentContext[value];
    for (const button of intentButtons) button.setAttribute('aria-pressed', String(button.dataset.intent === value));
    $('shape').disabled = value === 'chat';
    $('m-think').disabled = value !== 'auto';
    if (value !== 'auto') setMode('auto');
  }
  for (const button of intentButtons) button.addEventListener('click', () => {
    setComposeIntent(button.dataset.intent);
    ta.focus();
  });
  function setMode(m) {
    mode = m;
    $('m-think').setAttribute('aria-pressed', m === 'think');
    $('box').classList.toggle('think', m === 'think');
  }
  $('m-think').addEventListener('click', () => setMode(mode === 'think' ? 'auto' : 'think'));
  function grow() { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, innerHeight * 0.34) + 'px'; }
  ta.addEventListener('input', grow);

  // "/" in the box: Noctis's own commands, then the person's Claude Code and Codex skills,
  // commands and prompts (GET /api/skills/found). Up/Down moves, Tab or Enter picks, Esc closes.
  const OWN = [['/run', 'one agent, one verified run, no manager'], ['/start', 'run the plan Kai proposed'], ['/resume', 'carry on the last unfinished plan'], ['/keep', 'merge the latest finished work'], ['/drop', 'discard the latest finished work']];
  let slashAll = OWN.map(([name, hint]) => ({ name, hint }));
  let slashHits = [];
  let slashPick = 0;
  async function loadSlash() {
    try {
      const { skills = [] } = await api('/api/skills/found');
      slashAll = [...OWN.map(([name, hint]) => ({ name, hint })), ...skills.filter((s) => s.kind !== 'agent').map((s) => ({ name: '/' + s.name, hint: `${s.source} · ${s.description}` }))];
    } catch { /* the menu keeps Noctis's own commands */ }
  }
  function slashMenu() {
    let m = $('slash-menu');
    const word = /^\/[\w.:-]*$/.test(ta.value) ? ta.value.slice(1).toLowerCase() : null;
    slashHits = word === null ? [] : slashAll.filter((c) => c.name.slice(1).toLowerCase().startsWith(word) && c.name !== ta.value).slice(0, 8);
    if (!slashHits.length) { if (m) m.hidden = true; return; }
    if (!m) {
      m = document.createElement('ul');
      m.id = 'slash-menu';
      m.className = 'slash-menu';
      m.setAttribute('role', 'listbox');
      m.setAttribute('aria-label', 'Commands and skills');
      $('box').prepend(m);
      m.addEventListener('mousedown', (e) => { const li = e.target.closest('[data-i]'); if (li) { e.preventDefault(); slashPick = Number(li.dataset.i); slashTake(); } });
    }
    slashPick = Math.min(slashPick, slashHits.length - 1);
    m.hidden = false;
    m.innerHTML = slashHits.map((c, i) => `<li role="option" data-i="${i}" aria-selected="${i === slashPick}"><b>${esc(c.name)}</b><span>${esc(c.hint)}</span></li>`).join('');
  }
  function slashTake() {
    const c = slashHits[slashPick];
    if (!c) return;
    ta.value = c.name + ' ';
    slashHits = [];
    $('slash-menu').hidden = true;
    ta.focus();
    grow();
  }
  ta.addEventListener('input', () => { slashPick = 0; slashMenu(); });
  ta.addEventListener('focus', () => { if (slashAll.length <= OWN.length) loadSlash().then(slashMenu); }, { once: true });
  ta.addEventListener('keydown', (e) => {
    if (!slashHits.length || $('slash-menu')?.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopImmediatePropagation(); slashPick = (slashPick + (e.key === 'ArrowUp' ? -1 : 1) + slashHits.length) % slashHits.length; slashMenu(); }
    else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); e.stopImmediatePropagation(); slashTake(); }
    else if (e.key === 'Escape') { e.stopImmediatePropagation(); $('slash-menu').hidden = true; slashHits = []; }
  });
  /** Put text in the box and go to the chat: the Agents page's "Run" uses it. */
  function compose(text) { setView('chat'); ta.value = text; grow(); ta.focus(); ta.setSelectionRange(text.length, text.length); slashMenu(); }

  // Up in an empty box brings back what you sent last, as in other agent apps.
  let lastSent = '';
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' && !ta.value && lastSent) { e.preventDefault(); ta.value = lastSent; grow(); ta.setSelectionRange(ta.value.length, ta.value.length); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  $('composer').addEventListener('submit', (e) => { e.preventDefault(); send(); });
  function scrollEnd() { const t = $('thread'); t.scrollTop = t.scrollHeight; }

  // A small, deterministic panorama. The scene lives only as long as the welcome screen.
  function twilight() {
    const repeat = (n, draw) => Array.from({ length: n }, (_, i) => draw(i)).join('');
    const water = repeat(3, band => `<g class="current">${repeat(27, i => {
      const x = i < 12 ? 562 + i * 13 % 52 : i * 137 % 720;
      const y = 113 + (i * 13 + band * 11) % 52;
      return `<path d="M${x} ${y}h${4 + i * 17 % 18}" opacity="${i < 12 ? .77 : .23}"/>`;
    })}</g>`);
    return `<svg class="twilight" aria-hidden="true" viewBox="0 0 720 170" preserveAspectRatio="xMidYMid slice">
      <g stroke="#ffd698" opacity=".38" stroke-width=".7">${water}</g>
      <g class="fireflies" fill="var(--lamp)">${repeat(19,i=>`<circle cx="${i*107%720}" cy="${112+i*17%54}" r="${1+i%3*.35}"/>`)}</g>
    </svg>`;
  }

  ta.addEventListener('input', () => mood($('msgs').querySelector('.welcome-identity .kai-face'), ta.value.trim() ? 'thinking' : 'idle'));
  function renderWelcome() {
    const w = document.createElement('div');
    w.className = 'welcome';
    w.insertAdjacentHTML('beforeend', `<div class="welcome-identity">${twilight()}<button type="button" class="sky-toggle" aria-label="Pause scenery" title="Pause scenery">Ⅱ</button></div>
      <h1>What are we working on?</h1>
      <p>Chat with Kai, or plan, build, and review with your coding agents.</p>
      <div class="starters">
        <button type="button" data-starter="chat" data-say="Help me think through a release checklist."><strong>Start a conversation</strong><small>Ask, brainstorm, or draft</small></button>
        <button type="button" data-starter="work" data-say="Investigate the failing tests and propose a fix."><strong>Plan repository work</strong><small>Inspect, implement, and verify</small></button>
      </div>`);
    const scene = w.querySelector('.twilight');
    const toggle = w.querySelector('.sky-toggle');
    toggle.addEventListener('click', () => {
      const paused = scene.classList.toggle('paused');
      toggle.textContent = paused ? '▶' : 'Ⅱ';
      toggle.title = paused ? 'Play scenery' : 'Pause scenery';
      toggle.setAttribute('aria-label', toggle.title);
    });
    scene.addEventListener('pointermove', (e) => {
      if (scene.classList.contains('paused') || e.pointerType !== 'mouse' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const bounds = scene.getBoundingClientRect();
      scene.style.setProperty('--drift', ((e.clientX - bounds.left) / bounds.width - .5) * 18 + 'px');
    });
    scene.addEventListener('pointerleave', () => scene.style.removeProperty('--drift'));
    const companion = kaiFace('idle');
    w.querySelector('.welcome-identity').append(companion);
    const react = () => mood(companion, ta.value.trim() ? 'thinking' : 'idle');
    react();
    w.querySelectorAll('[data-starter]').forEach((button) => button.addEventListener('click', () => {
      setComposeIntent(button.dataset.starter);
      ta.value = button.dataset.say;
      react();
      grow();
      ta.focus();
    }));
    $('msgs').append(w);
  }
  function addYou(text, save = true) {
    $('msgs').querySelector('.welcome')?.remove();
    const el = document.createElement('div');
    el.className = 'msg you';
    el.innerHTML = `<div class="bubble">${esc(text)}</div>`;
    $('msgs').append(el);
    if (save) {
      convo.turns.push({ role: 'user', text });
      if (convo.title === 'New conversation') convo.title = text.slice(0, 60);
      saveConvo();
    }
    scrollEnd();
  }
  function kaiShell() {
    const el = document.createElement('div');
    el.className = 'msg kai-msg';
    el.append(kaiFace('thinking'));
    el.insertAdjacentHTML('beforeend', '<div class="body"><div class="thinking">Kai is thinking</div><div class="debate-slot"></div><div class="text"></div><div class="cards"></div><div class="meta"></div></div>');
    $('msgs').append(el);
    scrollEnd();
    return el;
  }
  function showChatFailure(out, message) {
    const connect = /failed to authenticate|oauth (?:session|token).*expired|connect a (?:chat |working )?model|no (?:chat )?model|start ollama/i.test(message);
    const note = document.createElement('span');
    note.className = 'note bad';
    note.textContent = connect ? 'Connect a working model in Settings, then try again.' : message;
    out.replaceChildren(note);
    if (connect) {
      const settings = document.createElement('button');
      settings.type = 'button';
      settings.className = 'text-btn';
      settings.textContent = 'Settings';
      settings.addEventListener('click', () => openSetup(false));
      out.append(' ', settings);
    }
    return note.textContent;
  }
  function addKaiDone(t, last) {
    const el = kaiShell();
    el.querySelector('.thinking').remove();
    const output = el.querySelector('.text');
    if (t.failed) showChatFailure(output, t.text);
    else output.innerHTML = md(t.proposal ? t.text.split('\n')[0] : t.text);
    el.querySelector('.meta').textContent = t.meta || '';
    mood(el.querySelector('.kai-face'), t.failed ? 'sad' : t.proposal ? 'skeptical' : t.ask ? 'calling' : 'happy');
    if (last && t.proposal) proposalCard(el, { subtasks: t.subtasks || [] });
  }

  async function send() {
    const text = ta.value.trim();
    if (!text || busy) return;
    lastSent = text;
    ta.value = '';
    grow();
    busy = true;
    $('send').disabled = true;
    addYou(text);
    const el = kaiShell();
    const body = el.querySelector('.body');
    const think = body.querySelector('.thinking');
    const out = body.querySelector('.text');
    const meta = body.querySelector('.meta');
    const face = el.querySelector('.kai-face');
    const turn = { role: 'kai', text: '' };
    let voices = [];
    moodAll(mode === 'think' ? 'thinking' : 'focused');
    const history = convo.turns.slice(0, -1).slice(-8).map((t) => ({ role: t.role, text: t.text, ...(t.ask ? { ask: true } : {}), ...(t.proposal ? { proposal: true } : {}) }));
    try {
      const r = await api('/api/chat', { method: 'POST', raw: true, body: JSON.stringify({ message: text, mode, intent: composeIntent, shape: $('shape').value || undefined, voice: lastVoice, history }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (!line.trim()) continue;
          const e = JSON.parse(line);
          if (e.type === 'lane') think.textContent = e.lane === 'think' ? `Thinking it through${e.depth === 2 ? ' deeply' : ''}` : e.lane === 'task' ? `${e.model} is on it` : e.model;
          else if (e.type === 'status') think.textContent = e.text;
          else if (e.type === 'provider-status') {
            let notice = body.querySelector('.provider-notice');
            if (!notice) {
              notice = document.createElement('div');
              notice.className = 'provider-notice';
              notice.setAttribute('role', 'status');
              out.before(notice);
            }
            notice.innerHTML = `<span>${esc(e.text)}</span> <button class="text-btn" type="button">Settings</button>`;
            notice.querySelector('button').addEventListener('click', () => openSetup(false));
          }
          else if (e.type === 'adapt') body.querySelector('.debate-slot').innerHTML = `<p class="shape-chip is-${esc(e.mode)}"><b>${e.mode === 'solo' ? 'Solo' : 'Team'}</b> ${esc(e.why)}</p>`;
          else if (e.type === 'voice' && e.role !== 'manager') {
            voices.push(e);
            body.querySelector('.debate-slot').innerHTML = `<details class="debate"><summary>How Kai decided · ${voices.length} argument${voices.length > 1 ? 's' : ''}</summary>${voices.map((v) => `<p><b>${v.role === 'critic' ? 'Pushback' : 'Proposal'} · ${esc(v.model)}</b><br>${esc(v.text)}</p>`).join('')}</details>`;
          } else if (e.type === 'delta') { turn.text += e.text; out.innerHTML = md(turn.text); think.hidden = true; scrollEnd(); }
          else if (e.type === 'ask') { turn.ask = true; askCard(el, e.questions); mood(face, 'calling'); moodAll('calling'); notify('Kai has a question', e.text); }
          else if (e.type === 'proposal') { turn.proposal = true; turn.subtasks = e.subtasks; proposalCard(el, e); mood(face, 'skeptical'); moodAll('calling'); notify('Plan ready', e.text.split('\n')[0]); }
          else if (e.type === 'orchestra') onPlanEvent(e.event, el);
          else if (e.type === 'agent-ask') agentAskCard(el, e);
          else if (e.type === 'run') { runCard(el, e, text); turn.text = 'Running it as one verified task.'; }
          else if (e.type === 'final') {
            turn.text = e.text;
            turn.meta = `${e.model} · ${(e.ms / 1000).toFixed(1)}s${voices.length ? ` · ${voices.length} arguments weighed` : ''}`;
            out.innerHTML = md(turn.proposal ? e.text.split('\n')[0] : e.text);
            meta.textContent = turn.meta;
            think.hidden = true;
            if (!turn.ask && !turn.proposal) { mood(face, 'happy'); moodAll('happy'); }
            say(turn.proposal ? e.text.split('\n')[0] + ' Say start, or tell me what to change.' : e.text, relisten);
          } else if (e.type === 'error') { think.hidden = true; mood(face, 'sad'); turn.failed = true; turn.text = showChatFailure(out, e.text); }
          scrollEnd();
        }
      }
    } catch (err) {
      if (err.message !== 'auth') { think.hidden = true; mood(face, 'sad'); turn.failed = true; turn.text = showChatFailure(out, err.message); }
    } finally {
      convo.turns.push(turn);
      saveConvo();
      busy = false;
      lastVoice = false;
      $('send').disabled = false;
      ta.focus();
      if (talk && !listening && !(window.speechSynthesis && speechSynthesis.speaking)) setTimeout(relisten, 500);
    }
  }

  function askCard(el, questions) {
    const c = document.createElement('div');
    c.className = 'card';
    const picks = [];
    c.innerHTML = questions.map((q, qi) => `<div class="q" data-q="${qi}"><b>${questions.length > 1 ? qi + 1 + '. ' : ''}${esc(q.q)}</b><div class="choices">${q.options.map((o, oi) => `<button type="button" data-o="${oi}"><b>${String.fromCharCode(97 + oi)}</b>${esc(o)}</button>`).join('')}</div></div>`).join('') + '<p class="note">Pick an option, or type your own answer below.</p>';
    c.querySelectorAll('.q').forEach((qEl) => qEl.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      const qi = +qEl.dataset.q;
      const oi = +b.dataset.o;
      picks[qi] = `${questions.length > 1 ? qi + 1 + ': ' : ''}${questions[qi].options[oi]}`;
      qEl.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === b));
      if (questions.every((_, i) => picks[i])) { ta.value = picks.join('; '); send(); c.querySelectorAll('button').forEach((x) => (x.disabled = true)); }
    })));
    el.querySelector('.cards').append(c);
  }

  async function proposalCard(el, e) {
    const c = document.createElement('div');
    c.className = 'card';
    c.innerHTML = `<h4>Plan ready</h4>${(e.subtasks || []).map((t, i) => `<div class="row"><span class="avatar" data-agent="${esc(t.harness || '')}">${i + 1}</span><span class="label">${esc(t.title)}<small>${esc(agentName(t.harness, t.node))}${t.dependsOn && t.dependsOn.length ? ' · after ' + esc(t.dependsOn.join(', ')) : ''}</small></span></div>`).join('')}
      <div class="actions"><button type="button" class="btn primary" data-act="start">Start</button><button type="button" class="btn" data-act="change">Change</button><span class="spacer"></span><label class="check"><input type="checkbox" data-act="auto"> Auto-start next time</label></div>`;
    el.querySelector('.cards').append(c);
    try { c.querySelector('[data-act="auto"]').checked = (await api('/api/settings')).approve === 'auto'; } catch { /* offline */ }
    c.querySelector('[data-act="auto"]').addEventListener('change', async (ev) => {
      try { await api('/api/settings', { method: 'POST', body: JSON.stringify({ approve: ev.target.checked ? 'auto' : 'ask' }) }); } catch { ev.target.checked = !ev.target.checked; }
    });
    c.querySelector('[data-act="start"]').addEventListener('click', () => { c.querySelector('.actions').innerHTML = '<span class="note">Starting…</span>'; ta.value = '/start'; send(); });
    c.querySelector('[data-act="change"]').addEventListener('click', () => { ta.placeholder = 'What should change in the plan?'; ta.focus(); });
  }

  function agentAskCard(el, e) {
    const part = plan?.parts.get(e.id);
    const c = document.createElement('div');
    c.className = 'card ask';
    c.innerHTML = `<b>${esc(part ? agentName(part.harness, part.node) : 'An agent')} needs you</b><div class="note">${esc(part ? part.title : '')}</div><p>${esc(e.question)}</p><form><input aria-label="Your answer" placeholder="Your answer (a letter is fine)"><button class="btn primary">Answer</button></form>`;
    el.querySelector('.cards').append(c);
    if (part) feedPush({ from: part.id, to: 'kai', text: 'Has a question only you can answer.', kind: 'ask' });
    feedPush({ from: 'kai', to: 'you', text: e.question, kind: 'ask' });
    notify('An agent needs you', e.question);
    say('An agent needs you. ' + e.question);
    const f = c.querySelector('form');
    const inp = c.querySelector('input');
    inp.focus();
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const text = inp.value.trim();
      if (!text) return;
      f.querySelector('button').disabled = true;
      try {
        await api('/api/answer', { method: 'POST', body: JSON.stringify({ id: e.askId, text }) });
        c.innerHTML = `<span class="note">You answered: ${esc(text)}</span>`;
        feedPush({ from: 'you', to: 'kai', text, kind: 'answer' });
      } catch (err) { f.querySelector('button').disabled = false; c.insertAdjacentHTML('beforeend', `<p class="note bad">${esc(err.message)}</p>`); }
    });
  }

  function runCard(el, e, task) {
    const c = document.createElement('div');
    c.className = 'card';
    c.innerHTML = `<div class="row"><span class="label">${esc(task)}<small>${esc(e.kind)} · one agent, verified</small></span><span class="pill running">running</span></div><div class="actions"><button type="button" class="btn">Open run</button></div>`;
    c.querySelector('button').addEventListener('click', () => openRun(e.id));
    el.querySelector('.cards').append(c);
    const t = setInterval(async () => {
      try {
        const r = await api('/api/runs/' + e.id);
        c.querySelector('.pill').className = 'pill ' + r.status;
        c.querySelector('.pill').textContent = r.status;
        if (r.status !== 'running') { clearInterval(t); loadRuns(); notify('Run finished', `${r.title || r.task}: ${r.status}`); }
      } catch { clearInterval(t); }
    }, 2000);
  }

  // The same dialog can answer a switch from chat, a call, or a detached plan.
  const switchDialog = $('provider-switch');
  let switchRequest;
  let answeringSwitch = false;
  async function refreshProviderSwitches() {
    if (!token || document.hidden || answeringSwitch) return;
    const projectAtRequest = project;
    try {
      const data = await api('/api/provider-switches');
      if (projectAtRequest !== project || answeringSwitch || $('login').open) return;
      const next = data.requests[0];
      if (next?.id === switchRequest?.id) return;
      switchRequest = next;
      if (!next) { if (switchDialog.open) switchDialog.close(); return; }
      $('provider-switch-summary').textContent = `${next.from.label} could not continue. Switch to ${next.to.label}?`;
      $('provider-switch-error').textContent = '';
      if (!switchDialog.open) switchDialog.showModal();
    } catch { /* a disconnected session can recover on the next poll */ }
  }
  async function answerProviderSwitch(decision) {
    if (!switchRequest || answeringSwitch) return;
    answeringSwitch = true;
    const buttons = [...switchDialog.querySelectorAll('[data-switch]')];
    buttons.forEach((button) => { button.disabled = true; });
    try {
      await api('/api/provider-switches', { method: 'POST', body: JSON.stringify({ id: switchRequest.id, decision }) });
      switchRequest = undefined;
      switchDialog.close();
    } catch (err) { $('provider-switch-error').textContent = err.message; }
    finally {
      answeringSwitch = false;
      buttons.forEach((button) => { button.disabled = false; });
      void refreshProviderSwitches();
    }
  }
  switchDialog.addEventListener('cancel', (event) => { event.preventDefault(); void answerProviderSwitch('deny-once'); });
  switchDialog.querySelectorAll('[data-switch]').forEach((button) =>
    button.addEventListener('click', () => { void answerProviderSwitch(button.dataset.switch); }));
  setInterval(() => { void refreshProviderSwitches(); }, 1500);
  document.addEventListener('kz:project', () => {
    switchRequest = undefined;
    if (switchDialog.open) switchDialog.close();
    void refreshProviderSwitches();
  });

  // ---------- plans: right board and the Team board ----------
  const AGENTS = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', hermes: 'Hermes', gemini: 'Gemini CLI' };
  function agentName(h, node) { return `${AGENTS[h] || h || 'Agent'}${node ? ' @' + node : ''}`; }
  let plan = null; // { id, text, parts: Map, feed: [], report, spent }

  // Opened again while a plan runs (a reload, the phone): show it, and keep it current until it ends.
  async function restorePlan() {
    if (busy) return;
    let p;
    try { p = await api('/api/plans/latest'); } catch { return; }
    if (busy || !p || !['running', 'done'].includes(p.status) || Date.now() - Date.parse(p.startedAt) > 3 * 3600e3) return;
    const dead = p.status === 'running' && p.live === false;
    if (dead) for (const s of p.subtasks) if (['running', 'pending'].includes(s.status)) s.status = s.status === 'running' ? 'error' : 'skipped';
    const same = plan && plan.id === p.id;
    if (!same) plan = { id: p.id, text: p.text, parts: new Map(), feed: [], done: false };
    for (const s of p.subtasks) {
      const old = plan.parts.get(s.id);
      plan.parts.set(s.id, { line: '', ...old, id: s.id, title: s.title, harness: s.profile?.harness || s.harness, node: s.node, status: s.status, runId: s.runId, diff: s.diff });
      if (old && old.status !== s.status) feedPush({ from: s.id, to: 'kai', text: s.status === 'passed' ? 'Done and verified.' : s.status === 'running' ? 'Started' : `Now ${STATUS[s.status] || s.status}`, kind: s.status === 'passed' ? 'answer' : ['failed', 'error'].includes(s.status) ? 'bad' : 'info' });
    }
    plan.status = p.status;
    plan.spent = p.usage;
    plan.tokens = budgetFrom(p);
    plan.done = dead || p.status !== 'running';
    $('team-live').hidden = plan.done;
    renderPlan();
    renderTeam();
    if (!plan.done) setTimeout(restorePlan, 3000);
  }
  function onPlanEvent(o, el) {
    if (o.type === 'plan') {
      plan = { id: o.plan.id, text: o.plan.text, tokens: budgetFrom(o.plan), parts: new Map(), feed: [], done: false };
      for (const s of o.plan.subtasks) plan.parts.set(s.id, { id: s.id, title: s.title, harness: s.harness, node: s.node, status: 'pending', line: '' });
      feedPush({ from: 'you', to: 'kai', text: 'Approved the plan', kind: 'answer' });
      for (const s of o.plan.subtasks) feedPush({ from: 'kai', to: s.id, text: `Take "${s.title}"`, kind: 'assign' });
      $('team-live').hidden = false;
      if (!wide()) $('tab-team').classList.add('has-news');
    }
    if (!plan) return;
    const p = o.id ? plan.parts.get(o.id) : undefined;
    if (o.type === 'subtask' && p) {
      const before = p.status;
      p.status = o.status;
      if (o.label) { p.label = o.label; const m = o.label.match(/via (\S+)/); if (m) p.harness = m[1]; }
      if (o.runId) p.runId = o.runId;
      if (o.status === 'running' && before !== 'running') feedPush({ from: p.id, to: 'kai', text: 'Started', kind: 'info' });
      if (o.status === 'passed') feedPush({ from: p.id, to: 'kai', text: 'Done. Noctis ran the tests: passed.', kind: 'answer' });
      if (o.status === 'failed') feedPush({ from: p.id, to: 'kai', text: 'Finished, but the tests failed.', kind: 'bad' });
      if (o.status === 'error') feedPush({ from: p.id, to: 'kai', text: 'Stopped before finishing.', kind: 'bad' });
    } else if (o.type === 'run-event' && p && o.event.text) {
      p.line = (o.event.kind === 'tool' ? '› ' : '') + o.event.text;
      if (o.activity) { p.activity = o.activity; p.activityAt = Date.now(); }
    } else if (o.type === 'added') {
      plan.parts.set(o.subtask.id, { id: o.subtask.id, title: o.subtask.title, harness: o.subtask.harness, node: o.subtask.node, status: 'pending', line: '' });
      feedPush({ from: 'kai', to: o.subtask.id, text: `New part: "${o.subtask.title}"`, kind: 'assign' });
    } else if (o.type === 'agent-answer' && p) {
      feedPush({ from: p.id, to: 'kai', text: o.question, kind: 'ask' });
      feedPush({ from: 'kai', to: p.id, text: o.answer, kind: 'answer', note: o.by === 'person' ? 'your answer, made precise' : '' });
    } else if (o.type === 'recover') {
      feedPush({ from: 'kai', to: o.id, text: o.note, kind: o.action === 'give_up' ? 'bad' : 'assign' });
    } else if (o.type === 'skill') {
      // The gap filler: a skill installed (or not) for this part's agent before it ran.
      if (o.status !== 'present') feedPush({ from: 'kai', to: o.id, text: `${o.need} for ${agentName(o.agent)}: ${o.note}`, kind: o.status === 'installed' ? 'info' : 'bad' });
    } else if (o.type === 'forged') {
      if (p) { p.harness = o.agent; p.forged = o.role; }
      feedPush({ from: 'kai', to: o.id, text: `No agent here is ${o.role}. Built a makeshift one on ${o.engine}.`, kind: 'forge' });
    } else if (o.type === 'conflict') {
      feedPush({ from: 'kai', to: 'team', text: `Parts clash on ${o.files.join(', ') || 'some files'}. Adding a part to combine them.`, kind: 'bad' });
    } else if (o.type === 'budget') {
      feedPush({ from: 'kai', to: 'you', text: `Budget used up: $${o.spentUsd.toFixed(2)} of $${o.limitUsd.toFixed(2)}. Stopping new work.`, kind: 'bad' });
    } else if (o.type === 'plan-usage') {
      plan.tokens = { used: o.used, limit: o.limit };
    } else if (o.type === 'tokens') {
      // The plan's token budget (manager.tokenBudget): a warning at 80%, no new parts at 100%.
      plan.tokens = { used: o.used, limit: o.limit };
      const n = (x) => x.toLocaleString('en-US');
      feedPush({ from: 'kai', to: 'you', text: o.level === 'out' ? `Token budget used up: ${n(o.used)} of ${n(o.limit)}. No new part starts; running parts finish.` : `Token budget at ${Math.round((100 * o.used) / o.limit)}%: ${n(o.used)} of ${n(o.limit)} tokens.`, kind: o.level === 'out' ? 'bad' : 'info' });
    } else if (o.type === 'done') {
      plan.done = true;
      plan.status = o.plan.status;
      plan.spent = o.plan.usage;
      plan.tokens = budgetFrom(o.plan);
      for (const s of o.plan.subtasks) { const x = plan.parts.get(s.id); if (x) { x.status = s.status; x.runId = s.runId; x.diff = s.diff; } }
      const ok = o.plan.subtasks.filter((s) => s.status === 'passed').length;
      const reviewed = o.plan.subtasks.filter((s) => s.status === 'passed' && s.check).length;
      feedPush({ from: 'kai', to: 'you', text: `${ok} of ${o.plan.subtasks.length} parts ${reviewed ? (reviewed === ok ? 'checked by review' : 'done (some checked by review, not tests)') : 'verified'}. Keep or drop?`, kind: ok ? 'answer' : 'bad' });
      if (o.plan.drafts) feedPush({ from: 'kai', to: 'you', text: `${o.plan.drafts} draft${o.plan.drafts > 1 ? 's' : ''} wait for your approval. Nothing was sent.`, kind: 'ask' });
      $('team-live').hidden = true;
      notify('Plan finished', `${ok} of ${o.plan.subtasks.length} parts verified`);
      loadRuns();
    }
    window.kaizenOffice?.event(o);
    renderPlan();
    renderTeam();
  }

  function budgetFrom(p) {
    if (p.limitTokens) return { limit: p.limitTokens, used: (p.usage?.inputTokens ?? 0) + (p.usage?.outputTokens ?? 0) };
  }

  function renderBudget() {
    const row = $('composer-budget');
    const budget = plan?.tokens;
    row.hidden = !budget;
    if (!budget) return;
    const exhausted = budget.used >= budget.limit;
    row.dataset.exhausted = String(exhausted);
    $('composer-budget-label').textContent = exhausted ? 'Plan budget reached' : 'Plan tokens';
    $('composer-budget-count').textContent = `${budget.used.toLocaleString()} / ${budget.limit.toLocaleString()}`;
    const meter = $('composer-budget-meter');
    meter.max = budget.limit;
    meter.value = budget.used;
  }

  function renderPlan() {
    renderBudget();
    document.dispatchEvent(new CustomEvent('kz:plan')); // the result panel (result.js) follows the plan
    const b = $('plan-board');
    if (!plan) { b.innerHTML = '<p class="empty-note">Plans appear here as Kai makes them. Parts, agents and checks update live.</p>'; return; }
    const parts = [...plan.parts.values()];
    const spent = plan.spent && (plan.spent.costUsd || plan.spent.inputTokens) ? `<p class="spent">Spent ${plan.spent.costUsd ? '$' + plan.spent.costUsd.toFixed(2) : ''}${plan.spent.inputTokens ? ' · ' + ((plan.spent.inputTokens || 0) + (plan.spent.outputTokens || 0)).toLocaleString() + ' tokens' : ''}</p>` : '';
    b.innerHTML = `<p class="plan-title">${esc(plan.text)}</p>${parts.map((p) => `<article class="part ${esc(p.status)}"><header><span class="avatar has-face" data-agent="${esc(p.harness || '')}">${faceHtml(p.harness) || esc((AGENTS[p.harness] || p.harness || '?').slice(0, 1))}</span><span class="label">${esc(p.title)}</span><span class="pill ${esc(p.status)}">${esc(STATUS[p.status] || p.status)}</span></header><div class="who">${esc(agentName(p.harness, p.node))}${p.diff ? ` · +${p.diff.insertions}/−${p.diff.deletions}` : ''}</div>${p.line && p.status === 'running' ? `<div class="line">${esc(p.line)}</div>` : ''}</article>`).join('')}${spent}
      ${plan.done && plan.status === 'done' && (parts.some((p) => p.status === 'passed') || parts.some((p) => p.status !== 'passed')) ? `<div class="actions row-end">${parts.some((p) => p.status === 'passed') ? '<button class="btn" data-plan="drop">Drop</button>' : ''}${parts.some((p) => p.status !== 'passed') ? `<button class="btn${parts.every((p) => p.status !== 'passed') ? ' primary' : ''}" data-plan="resume" title="Run the parts that did not pass again, from where they got to">Resume</button>` : ''}${parts.some((p) => p.status === 'passed') ? '<button class="btn primary" data-plan="keep">Keep and merge</button>' : ''}</div>` : ''}
      ${plan.status === 'kept' ? '<p class="note">Merged.</p>' : plan.status === 'dropped' ? '<p class="note">Dropped.</p>' : ''}`;
    b.querySelectorAll('[data-plan]').forEach((btn) => btn.addEventListener('click', () => decidePlan(btn.dataset.plan)));
  }
  const STATUS = { pending: 'waiting', running: 'working', passed: 'verified', failed: 'tests failed', error: 'stopped', skipped: 'skipped', kept: 'merged', dropped: 'dropped' };
  async function decidePlan(what) {
    if (what === 'resume') { ta.value = '/resume'; send(); return; }
    try {
      const p = await api(`/api/plans/${plan.id}/${what}`, { method: 'POST' });
      plan.status = p.status;
      feedPush({ from: 'you', to: 'kai', text: what === 'keep' ? 'Keep it' : 'Drop it', kind: 'answer' });
      moodAll(what === 'keep' ? 'proud' : 'idle');
      renderPlan();
      loadRuns();
    } catch (err) { alertNote(err.message); }
  }

  /** Keep or drop a session from the result panel. The plan on screen also tells the office and the plan board. */
  async function decide(s, what) {
    const r = await api(`/api/${s.kind === 'plan' ? 'plans' : 'runs'}/${encodeURIComponent(s.id)}/${what}`, { method: 'POST' });
    if (plan?.id === s.id) {
      plan.status = r.status;
      feedPush({ from: 'you', to: 'kai', text: what === 'keep' ? 'Keep it' : 'Drop it', kind: 'answer' });
      renderPlan();
    }
    moodAll(what === 'keep' ? 'proud' : 'idle');
    loadRuns();
  }

  let teamFrame = 0;
  let mapMessages = [];
  function feedPush(m) {
    if (!plan) return;
    const message = { ...m, t: Date.now() };
    plan.feed.push(message);
    mapMessages.push({ plan, message });
    if (plan.feed.length > 200) plan.feed.shift();
    // Several messages often arrive together: draw once per frame.
    cancelAnimationFrame(teamFrame);
    teamFrame = requestAnimationFrame(() => {
      const batch = mapMessages;
      mapMessages = [];
      renderTeam();
      flashDesk(m.from === 'kai' ? m.to : m.from);
      for (const event of batch) {
        if (event.plan === plan) window.kaizenMap?.say(event.message);
      }
    });
    window.kaizenOffice?.say(m);
  }
  function who(id) {
    if (id === 'kai') return 'Kai';
    if (id === 'you') return 'You';
    if (id === 'team') return 'the team';
    const p = plan?.parts.get(id);
    return p ? agentName(p.harness, p.node) : id;
  }
  function renderTeam() {
    if (!plan) {
      $('team-title').textContent = 'No plan running';
      $('team-sub').textContent = 'Watch agents in the Office, follow their connections, or read the timeline.';
      $('desks').innerHTML = deskHtml({ id: 'you', title: 'You', you: true, doing: 'You set the goal and approve plans.' });
      $('feed').innerHTML = '<li class="empty">Nothing yet.</li>';
      $('team-stats').innerHTML = '';
      $('kai-role').textContent = 'manager · waiting for work';
      window.kaizenOffice?.render();
      window.kaizenMap?.render();
      requestAnimationFrame(drawWires);
      return;
    }
    const parts = [...plan.parts.values()];
    const count = (s) => parts.filter((p) => p.status === s).length;
    $('team-title').textContent = plan.text;
    const people = new Set(parts.map((p) => agentName(p.harness, p.node))).size;
    $('team-sub').textContent = `${parts.length} part${parts.length > 1 ? 's' : ''} · ${people} agent${people > 1 ? 's' : ''}`;
    $('team-stats').innerHTML = [['running', 'working'], ['passed', 'verified'], ['failed', 'failed'], ['pending', 'waiting']].filter(([s]) => count(s)).map(([s, l]) => `<span class="pill ${s}">${count(s)} ${l}</span>`).join('');
    $('kai-role').textContent = plan.done ? 'manager · reported back' : 'manager · coordinating';
    $('desks').innerHTML = deskHtml({ id: 'you', title: 'You', you: true, doing: plan.done ? 'Your call: keep or drop.' : 'Kai asks you only what it cannot decide.' })
      + parts.map((p) => deskHtml({ id: p.id, title: agentName(p.harness, p.node), who: p.title, status: p.status, doing: p.status === 'running' && p.activity ? (ACTIVITY_WORD[p.activity] || STATUS[p.status]) : STATUS[p.status] || p.status, line: p.status === 'running' ? p.line : '' })).join('');
    window.kaizenOffice?.render();
    window.kaizenMap?.render();
    $('feed').innerHTML = plan.feed.slice().reverse().map((m) => `<li class="f-${esc(m.kind)}"><span class="route">${esc(who(m.from))}<span class="arrow">→</span>${esc(who(m.to))}</span><time>${esc(clock(m.t))}</time><span class="said">${esc(m.text)}${m.note ? ` <em class="muted">(${esc(m.note)})</em>` : ''}</span></li>`).join('');
    requestAnimationFrame(drawWires);
  }
  const ACTIVITY_WORD = { search: 'Searching the code', read: 'Reading', edit: 'Writing code', test: 'Running tests', run: 'Running a command', web: 'Looking it up online', think: 'Thinking', ask: 'Asking a question', error: 'Stuck', done: 'Done' };
  function deskHtml(d) {
    const dot = { running: 'live', passed: 'good', failed: 'bad', error: 'bad', pending: '', skipped: '' }[d.status] ?? '';
    const initial = d.you ? 'Y' : (d.title || '?').slice(0, 1);
    const agent = d.you ? '' : (plan?.parts.get(d.id)?.harness || '');
    return `<div class="desk${d.you ? ' you' : ''}" data-desk="${esc(d.id)}"><span class="avatar${agent ? ' has-face' : ''}" data-agent="${esc(agent)}">${(agent && faceHtml(agent)) || esc(initial)}</span><div class="body"><div class="title">${esc(d.title)}${agent ? fuelBar(agent) : ''}</div>${d.who ? `<div class="who">${esc(d.who)}</div>` : ''}<div class="doing">${d.status ? `<span class="status ${dot}"></span> ` : ''}${esc(d.doing || '')}</div>${d.line ? `<div class="line">${esc(d.line)}</div>` : ''}</div></div>`;
  }
  let hot = new Map();
  function flashDesk(id) {
    hot.set(id, Date.now());
    setTimeout(() => { renderWires(); }, 1700);
    requestAnimationFrame(() => {
      const d = document.querySelector(`[data-desk="${CSS.escape(id)}"]`);
      if (d) { d.classList.add('flash'); setTimeout(() => d.classList.remove('flash'), 1600); }
      renderWires();
    });
  }
  function drawWires() { renderWires(); }
  function renderWires() {
    const svg = $('wires');
    if ($('team').hidden) return;
    const floor = $('floor').getBoundingClientRect();
    const k = $('desk-kai').getBoundingClientRect();
    const kx = k.left + k.width / 2 - floor.left;
    const ky = k.bottom - floor.top;
    svg.setAttribute('viewBox', `0 0 ${floor.width} ${floor.height}`);
    svg.innerHTML = [...document.querySelectorAll('[data-desk]')].map((d) => {
      const r = d.getBoundingClientRect();
      const x = r.left + r.width / 2 - floor.left;
      const y = r.top - floor.top;
      const isHot = Date.now() - (hot.get(d.dataset.desk) || 0) < 1600;
      return `<path class="${isHot ? 'hot' : ''}" d="M${kx},${ky} C${kx},${(ky + y) / 2} ${x},${(ky + y) / 2} ${x},${y}"/>`;
    }).join('');
  }

  // ---------- runs ----------
  // Drafts: outbound actions (send, post, delete…) the gate held back. Only a press here makes them happen.
  let draftCount = 0;
  async function loadDrafts() {
    try {
      const list = await api('/api/drafts');
      $('drafts-block').hidden = !list.length;
      $('drafts-count').textContent = list.length ? String(list.length) : '';
      if (list.length > draftCount) notify('Drafts need you', `${list.length} action${list.length > 1 ? 's' : ''} wait for your approval.`);
      draftCount = list.length;
      $('drafts').innerHTML = list.map((d) => `<li class="draft" data-id="${esc(d.id)}"${d.node ? ` data-node="${esc(d.node)}"` : ''}>
          <div class="what"><b>${esc(d.connector)}${d.node ? `@${esc(d.node)}` : ''}</b> · ${esc(d.tool)}${d.title ? ` <small class="muted">for ${esc(d.title)}</small>` : ''}</div>
          <div class="said">${esc(d.summary.replace(/^[^—]*—\s*/, ''))}</div>
          <details><summary>Exact call</summary><pre class="log">${esc(JSON.stringify(d.args, null, 2))}</pre></details>
          <div class="row-end"><button class="btn" data-draft="drop">Drop</button><button class="btn primary" data-draft="send">Send</button></div>
        </li>`).join('');
      $('drafts').querySelectorAll('[data-draft]').forEach((b) => b.addEventListener('click', async () => {
        const li = b.closest('[data-id]');
        li.querySelectorAll('button').forEach((x) => { x.disabled = true; });
        try {
          const d = await api(`/api/drafts/${li.dataset.id}/${b.dataset.draft}${li.dataset.node ? `?node=${encodeURIComponent(li.dataset.node)}` : ''}`, { method: 'POST' });
          if (d.status === 'failed') alertNote(`Could not send: ${d.result || 'the connector failed'}`);
        } catch (err) { alertNote(err.message); }
        loadDrafts();
      }));
    } catch { /* older server */ }
  }
  // Automations: what Kai runs on a schedule, a webhook or a new file, with the next run, the last result and drafts waiting.
  const RESULT = { done: 'passed', partial: 'running', failed: 'failed', waiting: 'running', asked: 'error', replied: 'passed', error: 'error' };
  function fmtWhen(t) {
    const d = new Date(t);
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return Math.abs(t - Date.now()) < 20 * 3600e3 ? time : `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} ${time}`;
  }
  async function loadAutomations() {
    try {
      const { automations: list } = await api('/api/automations');
      $('automations-block').hidden = !list.length;
      $('automations').innerHTML = list.map((a) => {
        const last = a.last;
        const next = a.enabled === false ? 'off' : a.running ? 'running now' : a.retryAt ? `retries ${fmtWhen(a.retryAt)} (agents out of usage)` : a.nextAt ? `next ${fmtWhen(a.nextAt)}` : a.kind === 'webhook' ? 'on webhook' : 'on new file';
        return `<li class="automation${a.enabled === false ? ' off' : ''}" data-id="${esc(a.id)}">
          <div class="what"><b>${esc(a.id)}</b> <small class="muted">${esc(a.label)}</small></div>
          <div class="said">${esc(a.request.split('\n')[0].slice(0, 140))}</div>
          <div class="meta">${esc(next)}${last ? ` · last <span class="pill ${esc(RESULT[last.result] || 'pending')}">${esc(last.result)}</span> ${esc(fmtWhen(last.at))}` : ' · never ran'}${a.draftsWaiting ? ` · <b>${a.draftsWaiting} draft${a.draftsWaiting > 1 ? 's' : ''} waiting</b>` : ''}</div>
          <div class="row-end"><button class="btn" data-auto="${a.enabled === false ? 'enable' : 'disable'}">${a.enabled === false ? 'Turn on' : 'Turn off'}</button><button class="btn primary" data-auto="run"${a.running || a.enabled === false ? ' disabled' : ''}>Run now</button></div>
        </li>`;
      }).join('');
      $('automations').querySelectorAll('[data-auto]').forEach((b) => b.addEventListener('click', async () => {
        const li = b.closest('[data-id]');
        b.disabled = true;
        try { await api(`/api/automations/${li.dataset.id}/${b.dataset.auto}`, { method: 'POST' }); } catch (err) { alertNote(err.message); }
        loadAutomations();
      }));
    } catch { /* older server */ }
  }
  async function loadRuns() {
    loadDrafts();
    loadAutomations();
    try {
      const runs = await api('/api/runs');
      $('runs').innerHTML = runs.length
        ? runs.slice(0, 8).map((r) => `<li><button data-id="${esc(r.id)}"><span class="avatar" data-agent="${esc(r.profile.harness)}">${esc((AGENTS[r.profile.harness] || r.profile.harness).slice(0, 1))}</span><span class="label">${esc(r.title || r.task)}</span><span class="pill ${esc(r.status)}">${esc(r.status)}</span></button></li>`).join('')
        : '<li class="empty">No runs yet.</li>';
      $('runs').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => openRun(b.dataset.id)));
    } catch { /* shown elsewhere */ }
  }
  async function openRun(id) {
    const [r, ev] = await Promise.all([api('/api/runs/' + id), api('/api/runs/' + id + '/events')]);
    $('run-title').textContent = r.title || r.task.split('\n')[0].slice(0, 80);
    const can = r.status === 'passed' || r.status === 'failed';
    $('run-body').innerHTML = `<p class="muted">${esc(r.kind)} via ${esc(agentName(r.profile.harness, r.node))} · <span class="pill ${esc(r.status)}">${esc(r.status)}</span>${r.diff ? ` · ${r.diff.files} file${r.diff.files === 1 ? '' : 's'}, +${r.diff.insertions}/−${r.diff.deletions}` : ''}</p>
      ${r.profile.why || r.profile.forged ? `<p class="note">${r.profile.forged ? `Makeshift agent <code>${esc(r.profile.forged)}</code> built for this job` : `${esc(agentName(r.profile.harness, r.node))} got this: ${esc(r.profile.why)}`}.</p>` : ''}
      ${r.blocked ? `<p class="note warn">Changed nothing: ${esc(r.blocked)}</p>` : ''}
      ${can && !r.planId ? '<div class="row-end"><button class="btn" data-act="drop">Drop</button><button class="btn primary" data-act="keep">Keep and merge</button></div>' : ''}
      ${r.planId && can ? '<p class="note">Part of a plan: keep or drop it from the plan board.</p>' : ''}
      ${r.verify ? `<h3>Tests ${r.verify.passed ? 'passed' : 'failed'}</h3><div class="log">${esc(r.verify.command)}${r.verify.passed ? '' : '\n\n' + esc(r.verify.tail)}</div>` : ''}
      ${r.check ? `<h3>${r.check.passed ? 'Checked by review' : 'Review found a problem'}</h3><p class="note">${esc(r.check.reason)}${r.check.by ? ` <small class="muted">(${esc(r.check.by)}; a review is weaker than tests)</small>` : ''}</p>` : ''}
      ${r.workspace ? `<p class="muted">Outputs: <code>${esc(r.workspace)}</code></p>` : ''}
      ${r.summary ? `<h3>Handoff</h3><div class="log">${esc(r.summary)}</div>` : ''}
      <h3>Activity</h3><div class="log">${ev.filter((e) => e.text).map((e) => `<div class="${esc(e.kind)}">${esc(e.text)}</div>`).join('') || 'No activity yet.'}</div>`;
    $('run-body').querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true;
      try { await api(`/api/runs/${id}/${b.dataset.act}`, { method: 'POST' }); openRun(id); loadRuns(); } catch (err) { alertNote(err.message); b.disabled = false; }
    }));
    if (!$('run-sheet').open) $('run-sheet').showModal();
  }
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

  // ---------- side: machines and agents ----------
  async function loadNodes() {
    try {
      const nodes = await api('/api/nodes');
      $('nodes').innerHTML = (nodes.length ? nodes.map((n) => `<li><button data-name="${esc(n.name)}" title="${esc(n.url)}"><span class="status ${n.up ? 'good' : 'bad'}"></span><span class="label">${esc(n.name)}</span><small>${esc(n.up ? n.platform + ' · ' + n.harnesses.length + ' agents' : 'not answering')}</small></button></li>`).join('') : '') + '<li class="empty">This machine' + (nodes.length ? '' : ' only. Link a VPS or PC to give it parts.') + '</li>';
    } catch { /* ignore */ }
  }
  $('node-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await api('/api/nodes', { method: 'POST', body: JSON.stringify({ name: f.get('name').trim(), url: f.get('url').trim(), token: f.get('token').trim() }) });
      $('node-sheet').close();
      e.target.reset();
      loadNodes();
    } catch (err) { $('node-error').textContent = err.message; }
  });
  let doctorCache = null;
  // Each agent's fuel from /api/fuel: how much of its usage limit is used, and when it resets.
  let fuel = new Map();
  async function loadFuel() {
    try { fuel = new Map((await api('/api/fuel')).map((g) => [g.harness, g])); } catch { /* older server */ }
  }
  function fuelText(g) {
    const t = g.resetsAt ? new Date(g.resetsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
    if (g.state === 'out') return `out of usage${t ? ` until ${t}` : ''}`;
    return [g.reason, t && g.state === 'low' ? `resets ${t}` : ''].filter(Boolean).join(' · ');
  }
  function fuelBar(id) {
    const g = fuel.get(id);
    if (!g || g.state === 'unknown') return '';
    const pct = Math.max(2, Math.min(100, Math.round(g.usedPct ?? (g.state === 'out' ? 100 : 0))));
    // Tenths, drawn by the stylesheet: the content policy allows no inline styles.
    return `<span class="fuel" data-state="${esc(g.state)}" data-fill="${Math.ceil(pct / 10)}" title="${esc(fuelText(g))}" role="meter" aria-label="${esc(id)} usage" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i></i></span>`;
  }
  async function loadAgents() {
    try {
      [doctorCache] = await Promise.all([api('/api/doctor'), loadFuel()]);
      const found = doctorCache.clis.filter((c) => c.installed);
      window.kaizenOffice?.render();
      $('agents').innerHTML = found.length ? found.map((c) => {
        const g = fuel.get(c.id);
        const st = g && g.state === 'out' ? ['bad', fuelText(g)]
          : !c.auth || c.auth.state === 'unknown' ? ['', g && g.state === 'low' ? fuelText(g) : 'sign-in unknown']
          : c.auth.state === 'signed-out' ? ['warn', 'not signed in']
          : [g && g.state === 'low' ? 'warn' : 'good', g && g.state === 'low' ? fuelText(g) : c.auth.method || 'signed in'];
        return `<li title="${esc([c.version, g && fuelText(g)].filter(Boolean).join(' · '))}"><span class="status ${st[0]}"></span><span class="label">${esc(c.name)}${fuelBar(c.id)}</span><small>${esc(st[1])}</small></li>`;
      }).join('') : '<li class="empty">No coding agents found.</li>';
    } catch { /* ignore */ }
  }

  // ---------- voice ----------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let srBroken = false;
  let voiceCaps = { stt: 'none' };
  let speakOn = store.get('kz:speak', false);
  let talk = false;
  let listening = null;
  let lastVoice = false;
  function setSpk(on) {
    speakOn = on;
    $('spk').setAttribute('aria-pressed', on);
    store.set('kz:speak', on);
    if (!on && !talk && window.speechSynthesis) speechSynthesis.cancel();
  }
  setSpk(speakOn);
  const speakable = (t) => String(t).replace(/```[\s\S]*?```/g, ' ').replace(/`([^`]+)`/g, '$1').replace(/https?:\/\/\S+/g, '').replace(/^\s*(\d+\.|[-*•✓✗!–·…]|[a-d]\))\s+/gm, '').replace(/[*_#>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 320);
  function say(t, then) {
    if (!(speakOn || talk) || !window.speechSynthesis || !speakable(t)) { if (then) then(); return; }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(speakable(t));
    u.rate = 1.05;
    u.onend = u.onerror = () => { if (then) then(); };
    speechSynthesis.speak(u);
  }
  function relisten() { if (talk) setTimeout(() => { if (!busy && !listening) listen(); }, 300); }
  function flash(t) {
    const h = $('hint');
    if (!h.dataset.o) h.dataset.o = h.textContent;
    h.textContent = t;
    h.classList.add('warn');
    clearTimeout(h._t);
    h._t = setTimeout(() => { h.textContent = h.dataset.o; h.classList.remove('warn'); }, 7000);
  }
  const alertNote = flash;
  function setMic(on) { $('mic').classList.toggle('on', on); $('mic').setAttribute('aria-label', on ? 'Stop listening' : 'Speak a message'); }
  function stopListen() { if (listening) listening.stop(); }
  async function listen() {
    if (listening) return stopListen();
    if (busy) return;
    if (window.speechSynthesis) speechSynthesis.cancel();
    if (SR && !srBroken) return srListen();
    if (voiceCaps.stt !== 'none') return recListen();
    flash('No speech recognition in this window. Dictate with Wispr Flow or your system dictation, or set up whisper.cpp for Noctis.');
  }
  function srListen() {
    const r = new SR();
    r.lang = navigator.language || 'en-US';
    r.interimResults = true;
    r.continuous = false;
    listening = { stop: () => r.stop() };
    setMic(true);
    r.onresult = (e) => { let t = ''; for (const x of e.results) t += x[0].transcript; ta.value = t; grow(); };
    r.onerror = (e) => {
      if (e.error === 'network') {
        srBroken = true;
        if (voiceCaps.stt !== 'none') { listening = null; setMic(false); recListen(); return; }
        flash('Speech recognition is not available here. Use Wispr Flow or system dictation.');
      } else if (e.error === 'not-allowed' || e.error === 'service-not-allowed') flash('Microphone blocked. Allow it in your browser or system settings.');
    };
    r.onend = () => { if (!listening) return; listening = null; setMic(false); if (ta.value.trim()) { lastVoice = true; send(); } else relisten(); };
    try { r.start(); } catch { listening = null; setMic(false); }
  }
  async function recListen() {
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { return flash('Microphone blocked. Allow it in your browser or system settings.'); }
    const rec = new MediaRecorder(stream);
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const ac = new AudioContext();
    const an = ac.createAnalyser();
    ac.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.fftSize);
    let heard = false;
    let quiet = 0;
    const stop = () => { if (rec.state !== 'inactive') rec.stop(); };
    // Stops by itself after about 1.4 s of quiet once you have said something.
    const iv = setInterval(() => { an.getByteTimeDomainData(buf); let sum = 0; for (const v of buf) sum += (v - 128) * (v - 128); if (Math.sqrt(sum / buf.length) > 6) { heard = true; quiet = 0; } else if (heard && (quiet += 100) > 1400) stop(); }, 100);
    const ph = ta.placeholder;
    listening = { stop };
    setMic(true);
    ta.placeholder = 'Listening…';
    rec.onstop = async () => {
      clearInterval(iv);
      stream.getTracks().forEach((t) => t.stop());
      ac.close();
      listening = null;
      setMic(false);
      ta.placeholder = ph;
      if (!heard) return relisten();
      const blob = new Blob(chunks, { type: (rec.mimeType || 'audio/webm').split(';')[0] });
      ta.placeholder = 'Transcribing…';
      try {
        const j = await api('/api/voice/transcribe', { method: 'POST', body: blob, rawBody: true, headers: { 'content-type': blob.type } });
        if (j.text) { ta.value = j.text; grow(); lastVoice = true; send(); } else relisten();
      } catch (err) { flash(err.message); } finally { ta.placeholder = ph; }
    };
    rec.start();
    setTimeout(stop, 60000);
  }
  $('mic').addEventListener('click', () => listen());
  $('spk').addEventListener('click', () => setSpk(!speakOn));
  function setTalk(on) {
    talk = on;
    $('m-talk').setAttribute('aria-pressed', on);
    if (on) { flash('Talk is on: speak, Kai answers out loud, then listens again.'); listen(); } else { stopListen(); if (!speakOn && window.speechSynthesis) speechSynthesis.cancel(); }
  }
  if (document.documentElement.dataset.voiceCalls === 'true') $('m-talk').addEventListener('click', () => setTalk(!talk));
  // The desktop app's global shortcut calls this.
  window.kaizenTalk = () => { if (document.documentElement.dataset.voiceCalls !== 'true') return; setView('chat'); if (!talk) setTalk(true); else listen(); };

  // ---------- notifications ----------
  function notify(title, bodyText) {
    if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
    try { new Notification(title, { body: String(bodyText || '').slice(0, 160), silent: false }); } catch { /* not allowed here */ }
  }

  // ---------- first run and settings ----------
  const STEPS = ['Welcome', 'Agents', 'Voice', 'Machines', 'How Kai works', 'Agent roles'];
  let step = 0;
  const INSTALL = { claude: 'npm install -g @anthropic-ai/claude-code', codex: 'npm install -g @openai/codex', opencode: 'npm install -g opencode-ai', gemini: 'npm install -g @google/gemini-cli', hermes: 'see hermes-agent install docs' };
  async function openSetup(first, target = 0) {
    $('setup-title').textContent = first ? 'Welcome to Noctis' : 'Setup';
    step = target;
    if (target === 2) voiceCaps = await api('/api/voice').catch(() => voiceCaps);
    await renderStep();
    if (!$('setup').open) $('setup').showModal();
  }
  // What Noctis has learned about you, and how solo and team have been doing. Counts only.
  async function renderAdapt(reset) {
    let r;
    try { r = await api('/api/adapt', reset ? { method: 'POST', body: '{}' } : {}); } catch { return; }
    const box = $('adapt');
    if (!box) return;
    box.innerHTML = `<h3>How Noctis adapts to you</h3>${r.traits.length ? `<ul>${r.traits.map((t) => `<li><b>${esc(t.label)}</b> <small>${esc(t.evidence)}</small></li>`).join('')}</ul>` : '<p class="note">Still learning. It notices how you answer questions, change plans and speak, after a handful of turns.</p>'}
      ${r.modes.length ? `<table><thead><tr><th>Shape</th><th>Runs</th><th>Passed</th><th>Tokens each</th></tr></thead><tbody>${r.modes.map((m) => `<tr><td>${m.mode === 'solo' ? 'Solo' : 'Team'}, ${esc(m.size)}</td><td>${m.runs}</td><td>${m.passedPct}%</td><td>${m.avgTokens >= 1000 ? Math.round(m.avgTokens / 1000) + 'k' : m.avgTokens}</td></tr>`).join('')}</tbody></table>` : ''}
      <p class="note">Stored on this computer as counts, never your words. <button type="button" class="text-btn" id="adapt-reset">Forget all of it</button></p>`;
    $('adapt-reset').addEventListener('click', (e) => { if (!e.currentTarget.dataset.sure) { e.currentTarget.dataset.sure = '1'; e.currentTarget.textContent = 'Press again to forget'; } else renderAdapt(true); });
  }
  async function renderStep() {
    $('setup-steps').innerHTML = STEPS.map((s, i) => `<li${i === step ? ' aria-current="step"' : ''} class="${i < step ? 'done' : ''}">${i + 1}. ${esc(s)}</li>`).join('');
    $('setup-back').disabled = step === 0;
    $('setup-next').textContent = step === STEPS.length - 1 ? 'Start using Noctis' : 'Next';
    const b = $('setup-body');
    b.scrollTop = 0;
    if (step === 0) {
      b.innerHTML = '';
      const w = document.createElement('div');
      w.className = 'welcome';
      w.insertAdjacentHTML('beforeend', '<div class="setup-kai"><span class="kai-face face kai-welcome" data-char="kai" aria-hidden="true"></span></div>');
      w.insertAdjacentHTML('beforeend', '<h1>Hi, I am Kai.</h1><p>I run your coding agents like a team: you tell me what you want in plain words, I ask what matters, split the work across Claude Code, Codex, OpenCode and the rest, check it with your tests, and only merge what you keep.</p>');
      b.append(w);
    } else if (step === 1) {
      b.innerHTML = '<p class="muted">Checking your agents…</p>';
      const d = doctorCache || (await api('/api/doctor').catch(() => null));
      if (!d) { b.innerHTML = '<p class="note bad">Could not check agents.</p>'; return; }
      const rows = d.clis.filter((c) => c.installed || INSTALL[c.id]).map((c) => {
        const signed = c.auth && c.auth.state === 'signed-in';
        const st = !c.installed ? 'bad' : signed ? 'good' : c.auth && c.auth.state === 'signed-out' ? 'warn' : '';
        const text = !c.installed ? `not installed<code>${esc(INSTALL[c.id] || '')}</code>` : signed ? `ready · ${esc(c.auth.method || 'signed in')}` : c.auth && c.auth.state === 'signed-out' ? `installed, not signed in<code>run ${esc(c.id)} once in a terminal to sign in</code>` : 'installed';
        return `<li><span class="status ${st}"></span><div><b>${esc(c.name)}</b> <small class="muted">${esc(c.version || '')}</small><div class="muted">${text}</div></div></li>`;
      }).join('');
      b.innerHTML = `<p class="muted">Kai uses the agents you already have, with your own logins. Each agent handles its own sign-in.</p><ul class="setup-list">${rows}</ul><p class="note"><a href="/launch#install-agents" target="_blank" rel="noopener">Agent installation guides</a> · <code>noctis agents</code> lists available adapters.</p>`;
    } else if (step === 2) {
      b.innerHTML = `<p class="muted">Talk to Kai instead of typing. Dictation apps such as Wispr Flow work everywhere; Kai can also talk back.</p>
        <div class="choice-cards">
          <button type="button" data-v="speak" aria-pressed="${speakOn}">Kai reads replies aloud<small>Short, spoken answers with your system voice.</small></button>
          <button type="button" data-v="notify" aria-pressed="${'Notification' in window && Notification.permission === 'granted'}">Notify me<small>When a plan is ready, an agent needs you, or work finishes.</small></button>
        </div>
        <p class="note">Speech to text here: ${esc(SR && !srBroken ? 'your browser' : voiceCaps.stt !== 'none' ? voiceCaps.label || 'Noctis transcriber' : 'no transcriber connected. For local call speech, configure whisper.cpp with a GGML model')}.</p>
        <section class="setup-group" id="call-voice-settings"><h3>Kai’s voice</h3><p class="note">Checking voice engines…</p></section>`;
      b.querySelector('[data-v="speak"]').addEventListener('click', (e) => { setSpk(!speakOn); e.currentTarget.setAttribute('aria-pressed', speakOn); });
      b.querySelector('[data-v="notify"]').addEventListener('click', async (e) => { if ('Notification' in window) { const p = await Notification.requestPermission(); e.currentTarget.setAttribute('aria-pressed', p === 'granted'); } });
      if (document.documentElement.dataset.voiceCalls !== 'true') return;
      const voicePanel = b.querySelector('#call-voice-settings');
      void api('/api/voice/engines').then((v) => {
        if (!voicePanel.isConnected) return;
        voicePanel.innerHTML = `<h3>Kai’s voice</h3>
          <label class="setup-field">Voice profile <select id="kai-voice-profile"></select></label>
          <label class="setup-field">Speed <input id="kai-voice-speed" type="range" min="0.8" max="1.2" step="0.05"><output id="kai-voice-speed-label"></output></label>
          <p class="note" id="kai-voice-source"></p>
          <div class="row-end"><button type="button" class="btn" id="kai-voice-preview">Preview Kai</button></div>
          <label class="setup-field">Voice engine
            <select id="call-engine" ${v.locked ? 'disabled' : ''}>
              <option value="auto">Automatic (local first)</option>
              <option value="browser">System voice</option>
              ${v.engines.map((e) => `<option value="${esc(e.id)}" ${e.available ? '' : 'disabled'}>${esc(e.label)}${e.available ? '' : ' — setup needed'}</option>`).join('')}
            </select>
          </label>
          <p class="note">${v.locked ? 'This computer sets the voice through ELLERY_TTS.' : 'For more expressive local speech, connect Qwen3-TTS VoiceDesign or Chatterbox. Hosted engines receive spoken reply text when selected.'}</p>
          <p class="note" role="status" id="call-engine-status"></p>`;
        const select = voicePanel.querySelector('#call-engine');
        const status = voicePanel.querySelector('[role="status"]');
        const profile = voicePanel.querySelector('#kai-voice-profile');
        const speed = voicePanel.querySelector('#kai-voice-speed');
        const preview = voicePanel.querySelector('#kai-voice-preview');
        let info = v;
        let chosen = v.profile || { voice: '', speed: 1 };
        const statusSource = voicePanel.querySelector('#kai-voice-source');
        const refreshVoices = () => {
          const voices = window.kaizenCall.installedVoices();
          profile.replaceChildren(new Option('Warm conversational', ''));
          for (const voice of voices) {
            if (voice.voiceURI && voice.voiceURI.length <= 256) profile.add(new Option(`${voice.name} · ${voice.lang}`, voice.voiceURI));
          }
          const missing = chosen.voice && ![...profile.options].some((x) => x.value === chosen.voice);
          if (missing) profile.add(new Option('Saved voice unavailable', chosen.voice));
          profile.value = chosen.voice;
          const local = info.engines.find((e) => e.id === info.order?.[0] && e.local);
          statusSource.textContent = missing ? 'The saved voice is missing on this device. Kai will try an installed fallback.'
            : chosen.voice ? 'Using your selected installed voice.'
            : local ? `Automatic voice · ${local.label}`
            : 'Preview uses an installed system voice. Enable Qwen3-TTS VoiceDesign or Chatterbox on the host for more expressive local speech.';
        };
        const showSpeed = () => { voicePanel.querySelector('#kai-voice-speed-label').textContent = `${Number(speed.value).toFixed(2)}×`; };
        speed.value = chosen.speed;
        showSpeed();
        refreshVoices();
        const voicesChanged = () => {
          if (voicePanel.isConnected) refreshVoices();
          else window.speechSynthesis?.removeEventListener('voiceschanged', voicesChanged);
        };
        window.speechSynthesis?.addEventListener('voiceschanged', voicesChanged);
        $('setup').addEventListener('close', () => window.speechSynthesis?.removeEventListener('voiceschanged', voicesChanged), { once: true });
        const paired = window.kaizen.isDevice();
        profile.disabled = speed.disabled = paired;
        if (paired) select.disabled = true;
        const saveProfile = async () => {
          profile.disabled = speed.disabled = preview.disabled = select.disabled = true;
          try {
            info = await api('/api/voice/engines', { method: 'POST', body: JSON.stringify({ profile: { voice: profile.value, speed: Number(speed.value) } }) });
            chosen = info.profile;
            status.textContent = 'Voice profile saved.';
          } catch (error) { status.textContent = error.message; }
          finally {
            speed.value = chosen.speed;
            showSpeed();
            refreshVoices();
            profile.disabled = speed.disabled = preview.disabled = false;
            select.disabled = Boolean(info.locked);
          }
        };
        speed.addEventListener('input', showSpeed);
        speed.addEventListener('change', saveProfile);
        profile.addEventListener('change', saveProfile);
        preview.addEventListener('click', () => {
          $('setup').close();
          window.kaizenCall.preview({ ...info, profile: { voice: profile.value, speed: Number(speed.value) } });
        });
        let saved = v.picked || 'auto';
        select.value = saved;
        select.addEventListener('change', async () => {
          select.disabled = true;
          try {
            const result = await api('/api/voice/engines', { method: 'POST', body: JSON.stringify({ engine: select.value }) });
            info = result;
            refreshVoices();
            saved = result.picked || 'auto';
            status.textContent = 'Saved for the next call.';
          } catch (error) { status.textContent = error.message; }
          finally { select.value = saved; select.disabled = false; }
        });
      }).catch(() => { if (voicePanel.isConnected) voicePanel.textContent = 'Could not check the voice engines.'; });
    } else if (step === 3) {
      b.innerHTML = '<p class="muted">Optional. Link an always-on VPS (Hostinger or any), a Windows PC or another Mac, and Kai can send it parts of a plan. Results are always checked here before you keep them.</p><ul class="list" id="setup-nodes"></ul><div class="row-end"><button type="button" class="btn" id="setup-link">Link a machine</button></div><p class="note"><a href="/launch#hosting" target="_blank" rel="noopener">Hostinger, Docker, and private hosting guides</a>.</p>';
      const nodes = await api('/api/nodes').catch(() => []);
      $('setup-nodes').innerHTML = nodes.length ? nodes.map((n) => `<li><span class="status ${n.up ? 'good' : 'bad'}"></span> ${esc(n.name)} <small>${esc(n.url)}</small></li>`).join('') : '<li class="empty">No machines linked. That is fine: everything runs here.</li>';
      $('setup-link').addEventListener('click', () => { $('setup').close(); $('link-node').click(); });
    } else if (step === 4) {
      let approve = 'ask';
      let st = {};
      try { st = await api('/api/settings'); approve = st.approve; } catch { /* default */ }
      b.innerHTML = `<p class="muted">When you ask for work, Kai shows the plan first.</p>
        <div class="choice-cards">
          <button type="button" data-a="ask" aria-pressed="${approve === 'ask'}">Show me the plan and wait for Start<small>Recommended. You can still change it or say "start".</small></button>
          <button type="button" data-a="auto" aria-pressed="${approve === 'auto'}">Start right away<small>Kai still asks when something is really your call.</small></button>
        </div><p class="note">Nothing ever merges until you press Keep.</p>
        <section class="setup-group" aria-labelledby="appearance-heading">
          <h3 id="appearance-heading">Appearance</h3>
          <label class="setup-field">Theme<select id="setup-theme"><option value="">Match system</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
          <label class="setup-check"><input type="checkbox" id="character-office-toggle" ${characterTheme ? 'checked' : ''}> Character portraits and 3D office</label>
        </section>
        <section class="setup-group" aria-labelledby="provider-heading">
          <h3 id="provider-heading">Provider switching</h3>
          <label class="setup-field">When a provider cannot continue
            <select id="provider-switch-mode"><option value="ask">Ask first</option><option value="auto">Switch automatically</option></select>
          </label>
          <div class="provider-choice-actions"><span id="provider-switch-count" class="muted"></span><button type="button" class="text-btn" id="provider-switch-reset" hidden>Clear choices</button></div>
          <p id="provider-switch-settings-status" class="note" role="status"></p>
        </section>
        <h3 class="sub">Excluded from routing</h3>
        <p class="muted">Select an agent or provider to exclude it. You can change this here at any time.</p>
        <div class="chips" id="exclude-chips"></div><section class="adapt" id="adapt"></section>`;
      renderExclude(st);
      renderAdapt();
      $('character-office-toggle').addEventListener('change', (event) => setCharacterTheme(event.target.checked));
      const themeSelect = $('setup-theme');
      themeSelect.value = root.dataset.theme ?? '';
      themeSelect.addEventListener('change', () => {
        applyTheme(themeSelect.value);
        store.set('kz:theme', themeSelect.value);
        updateThemeButton();
      });
      const switchMode = $('provider-switch-mode');
      const switchReset = $('provider-switch-reset');
      const switchStatus = $('provider-switch-settings-status');
      const updateSwitchSettings = async (patch) => {
        try {
          const data = await api('/api/provider-switches', patch ? { method: 'POST', body: JSON.stringify(patch) } : {});
          switchMode.value = data.mode;
          const remembered = Object.keys(data.rules).length;
          switchReset.hidden = remembered === 0;
          $('provider-switch-count').textContent = remembered ? `${remembered} remembered ${remembered === 1 ? 'choice' : 'choices'}` : 'No remembered choices';
          switchStatus.textContent = patch ? 'Provider preferences saved.' : '';
        } catch { switchStatus.textContent = 'Could not load or save provider preferences.'; }
      };
      switchMode.addEventListener('change', () => { void updateSwitchSettings({ mode: switchMode.value }); });
      switchReset.addEventListener('click', () => { void updateSwitchSettings({ clear: true }); });
      void updateSwitchSettings();
      b.querySelectorAll('[data-a]').forEach((x) => x.addEventListener('click', async () => {
        try { await api('/api/settings', { method: 'POST', body: JSON.stringify({ approve: x.dataset.a }) }); b.querySelectorAll('[data-a]').forEach((y) => y.setAttribute('aria-pressed', y === x)); } catch (err) { alertNote(err.message); }
      }));
    } else if (step === 5) {
      b.innerHTML = '<p class="muted">Loading agent roles…</p>';
      let data;
      try { data = await api('/api/profiles'); } catch (err) { b.innerHTML = `<p class="note bad">${esc(err.message)}</p>`; return; }
      renderProfiles(b, data);
      void api('/api/plugins').then((catalog) => renderPlugins(b, catalog)).catch(() => {
        const plugins = b.querySelector('#plugin-catalog');
        if (plugins) plugins.textContent = 'Could not load local plugins. Reopen Settings to try again.';
      });
    }
  }

  // Switch agents and providers off (~/.kaizen/exclude.json): for open-model only work and benchmarks.
  function renderExclude(st) {
    const box = $('exclude-chips');
    if (!box || !st.switchable) return;
    let list = st.exclude || [];
    const names = ['closed', ...new Set([...st.switchable.agents, ...st.switchable.providers])];
    const paint = () => {
      box.innerHTML = names.map((n) => `<button type="button" class="chip" data-x="${esc(n)}" aria-pressed="${list.includes(n)}" title="${n === 'closed' ? 'Claude, Codex, Gemini and their vendors' : ''}">${n === 'closed' ? 'All closed models' : esc(n)}</button>`).join('');
      box.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', async () => {
        const n = b.dataset.x;
        const next = list.includes(n) ? list.filter((x) => x !== n) : [...list, n];
        try { list = (await api('/api/settings', { method: 'POST', body: JSON.stringify({ exclude: next }) })).exclude; paint(); } catch (err) { alertNote(err.message); }
      }));
    };
    paint();
  }

  // Agent roles: what each agent is good at, how much shell it gets, and its skills and mods.
  // Saved to ~/.kaizen/profiles.json; a repo's "agentProfiles" in .kaizen/config.json still overrides it.
  const SHELL_HELP = { sandboxed: 'any command, inside the run’s folder only', allowlist: 'only git, the test command and the extra commands listed', open: 'any command, anywhere (disposable machines only)' };
  const csv = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
  $('open-addons').addEventListener('click', openPlugins);

  function workspaceLibrary(body) {
    const nav = document.createElement('section');
    nav.innerHTML = `<h3>Workspace library</h3><div class="mill-tools">
      <button>3D office</button><button>Characters</button><button>Pixel estate</button>
      <button>Agents & skills</button><button>Pair phone</button><button>Call Kai</button></div>
      <div class="estate"></div>`;
    body.prepend(nav);
    const sheet = $('plugins-sheet');
    const stage = nav.querySelector('.estate');
    const [office, characters, pixel, agents, phone, call] = nav.querySelectorAll('button');
    const openOffice = () => {
      sheet.close();
      setCharacterTheme(true);
      setView('team');
      document.querySelector('[data-show="office"]').click();
    };
    office.onclick = openOffice;
    characters.onclick = () => { openOffice(); $('edit-office-characters').click(); };
    agents.onclick = () => { sheet.close(); setView('agents'); };
    phone.onclick = () => { sheet.close(); $('open-phone').click(); };
    call.hidden = document.documentElement.dataset.voiceCalls !== 'true';
    call.onclick = () => { sheet.close(); $('chat-call-kai').click(); };
    let dispose;
    function stop() { dispose?.(); dispose = undefined; stage.replaceChildren(); }
    sheet.addEventListener('close',stop,{once:true});
    pixel.onclick = async () => {
      if(stage.childElementCount) { stop(); return; }
      pixel.disabled = true;
      try {
        const { estate } = await import('/estate.js');
        if(sheet.open && stage.isConnected) dispose = estate(stage);
      } catch { stage.textContent = 'Could not load the studio. Try again.'; }
      finally { pixel.disabled = false; }
    };
  }

  function pluginLibrary(body) {
    const library = document.createElement('section');
    library.className = 'native-library';
    library.innerHTML = `<h3>Plugin library</h3>
      <div><select aria-label="Plugin provider"><option value="skills">Claude skills</option><option value="claude">Claude Code</option><option value="codex">Codex</option><option value="chatgpt">ChatGPT</option></select>
      <input type="search" aria-label="Search plugins" placeholder="Search plugins"></div>
      <p role="status"></p><div class="plugin-results"></div>`;
    body.prepend(library);
    const provider = library.querySelector('select');
    const search = library.querySelector('input');
    const status = library.querySelector('p');
    const list = library.querySelector('.plugin-results');
    let plugins = [], version = 0;
    function render() {
      const query = search.value.trim().toLowerCase();
      const matches = plugins.filter(p => (p.id + ' ' + p.description).toLowerCase().includes(query));
      status.textContent = matches.length + ' of ' + plugins.length + (provider.value === 'skills' ? ' installed skills' : ' plugins from your CLI');
      list.innerHTML = matches.map(p => `<article><div><strong>${esc(p.name)}</strong> · ${esc(p.marketplace)}
        <small>${esc(p.description)}</small></div>${p.skill ? '<button type="button">Use</button>' : p.installed ? '<span>Installed</span>'  : '<button type="button">Install</button>'}</article>`).join('');
      list.querySelectorAll('article').forEach((row,i) => {
        row.querySelector('button')?.addEventListener('click', async () => {
          const plugin = matches[i];
          if (plugin.skill) {
            $('plugins-sheet').close();
            compose('/' + plugin.name + ' ');
            return;
          }
          if (!confirm('Install ' + plugin.id + ' for ' + provider.selectedOptions[0].text + '? Plugins can run code. Continue only if you trust this source.')) return;
          search.disabled = provider.disabled = list.inert = true;
          status.textContent = 'Installing ' + plugin.name + '…';
          try {
            const result = await api('/api/marketplace/install', { method:'POST', body:JSON.stringify({provider:provider.value,id:plugin.id,confirm:true}) });
            plugin.installed = true;
            render();
            status.textContent = result.message;
          } catch (error) { status.textContent = error.message; }
          finally { search.disabled = provider.disabled = list.inert = false; }
        });
      });
    }
    async function load() {
      const current = ++version;
      list.replaceChildren();
      search.value = '';
      search.disabled = true;
      search.hidden = provider.value === 'chatgpt';
      if (search.hidden) {
        status.textContent = 'Connect apps in your ChatGPT account.';
        list.innerHTML = '<a href="https://chatgpt.com/apps" target="_blank" rel="noopener noreferrer">Open ChatGPT app directory ↗</a>';
        return;
      }
      status.textContent = 'Loading plugins…';
      try {
        const skills = provider.value === 'skills';
        const data = await api(skills ? '/api/skills/found' : '/api/marketplace?provider=' + provider.value);
        if (version !== current) return;
        plugins = skills ? data.skills.filter(s => s.origin === 'claude' && s.kind !== 'agent')
          .map(s => ({ ...s, skill:true, id:s.name, marketplace:s.source })) : data.plugins;
        search.disabled = false;
        render();
      } catch (error) {
        if (version !== current) return;
        status.textContent = error.message;
        list.innerHTML = '<button type="button">Retry</button>';
        list.firstChild.onclick = load;
      }
    }
    provider.onchange = load;
    search.oninput = render;
    load();
  }

  async function openPlugins() {
    const sheet = $('plugins-sheet');
    const body = $('plugins-body');
    body.innerHTML = '<section data-plugin-catalog aria-label="Local plugins">Loading local plugins…</section>';
    if (!sheet.open) sheet.showModal();
    if (window.kaizen.isDevice()) {
      body.textContent = 'View local plugins from the computer running Noctis.';
      return;
    }
    pluginLibrary(body);
    workspaceLibrary(body);
    const local = body.querySelector('[data-plugin-catalog]');
    try {
      const catalog = await api('/api/plugins');
      if (sheet.open && local.isConnected) renderPlugins(body, catalog);
    }
    catch { local.textContent = 'Could not load add-ons. Reopen Add-ons to retry.'; }
  }

  function renderPlugins(body, catalog) {
    const section = body.querySelector('[data-plugin-catalog]');
    if (!section) return;
    const installed = (plugin) => plugin.installed?.length ? plugin.installed.join(', ') : 'No native installs';
    section.innerHTML = `<h3>Local plugins</h3>
      <details class="setup-group"><summary>Chrome for agents</summary>
        <p>Use an isolated Chrome profile for project work, or connect to your existing profile with Chrome’s approval.</p>
        <p><code>noctis mods add chrome-workspace</code> then <code>noctis mods install chrome-workspace</code>.</p>
        <p>For your existing Chrome profile, use <code>chrome-profile</code> in both commands and enable remote debugging at <code>chrome://inspect/#remote-debugging</code>. Add the installed plugin name to an agent’s Mods field for Noctis runs.</p>
      </details>
      <p class="note">Components: ${esc(catalog.components.join(', '))}. Native targets: ${esc(catalog.nativeTargets.join(', '))}.</p>
      ${catalog.plugins.length ? `<ul class="setup-list">${catalog.plugins.map((plugin) => `<li>
        <strong>${esc(plugin.name)}</strong> <small>${esc(plugin.version)}</small>
        ${plugin.description ? `<p>${esc(plugin.description)}</p>` : ''}
        <small>${esc(plugin.components.join(', '))} · ${esc(installed(plugin))}${plugin.requiresApproval ? ' · Approval required' : ''}</small>
      </li>`).join('')}</ul>` : '<p class="empty-note">No local plugins registered. Add one with <code>noctis mods add &lt;folder&gt;</code>.</p>'}`;
  }

  function renderProfiles(b, data) {
    const ids = Object.keys(data.profiles).sort((a, c) => (data.available.includes(c) ? 1 : 0) - (data.available.includes(a) ? 1 : 0));
    const hw = data.local && data.local.hardware;
    const roles = data.local && data.local.roles;
    b.innerHTML = `<p class="muted">Kai sends each kind of work to the agents marked good at it, and runs every agent with the shell access set here.</p>
      ${hw ? `<p class="note">This machine: ${esc(hw.chip || hw.arch)}, ${esc(hw.totalGB)} GB. Local quick work: ${esc((roles && roles.fast && roles.fast.model) || 'none (cloud)')}. Run <code>kaizen local test</code> to re-check.</p>` : '<p class="note">Local models: run <code>kaizen local test</code> to find and check any you have (Ollama, llama.cpp, LM Studio, MLX, vLLM).</p>'}
      <section id="plugin-catalog" data-plugin-catalog aria-label="Local plugins">Loading local plugins…</section>
      <form class="profiles" id="profiles-form">${ids.map((id) => profileCard(id, data.profiles[id], data.available.includes(id), id === ids[0])).join('')}
      <div class="row-end"><span class="muted" id="profiles-msg"></span><button type="submit" class="btn primary">Save roles</button></div></form>
      <details class="profile-storage"><summary>Configuration file</summary><code>${esc(data.file)}</code></details>`;
    b.querySelectorAll('select[name="shell"]').forEach((s) => s.addEventListener('change', () => { s.closest('fieldset').querySelector('.shell-help').textContent = SHELL_HELP[s.value]; }));
    $('profiles-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const out = {};
      e.target.querySelectorAll('fieldset[data-agent]').forEach((f) => {
        const v = (n) => f.querySelector(`[name="${n}"]`);
        out[f.dataset.agent] = {
          enabled: v('enabled').checked,
          shell: v('shell').value,
          network: v('network').checked,
          goodAt: csv(v('goodAt').value),
          strengths: v('strengths').value.trim(),
          skills: csv(v('skills').value),
          mods: csv(v('mods').value),
          allow: csv(v('allow').value),
        };
      });
      const msg = $('profiles-msg');
      try { const r = await api('/api/profiles', { method: 'POST', body: JSON.stringify({ profiles: out }) }); msg.textContent = 'Saved. Kai uses these from the next message.'; data.profiles = r.profiles; }
      catch (err) { msg.textContent = err.message; }
    });
  }
  function profileCard(id, p, installed, expanded) {
    const sh = p.shell || 'sandboxed';
    const label = agentName(id);
    return `<details class="profile-entry" ${expanded ? 'open' : ''}>
      <summary><b>${esc(label)}</b><small>${installed ? 'Available' : 'Unavailable'}</small></summary>
      <fieldset class="profile" data-agent="${esc(id)}" aria-label="${esc(label)} roles">
      <label class="check wide"><input type="checkbox" name="enabled" ${p.enabled === false ? '' : 'checked'}> Enabled for routing</label>
      <label class="wide">Strengths<textarea name="strengths" rows="2">${esc(p.strengths || '')}</textarea></label>
      <label>Good at<input name="goodAt" value="${esc((p.goodAt || []).join(', '))}" placeholder="ui, writing, data, research, long-context, browse…"></label>
      <label>Shell<select name="shell">${['sandboxed', 'allowlist', 'open'].map((s) => `<option value="${s}" ${s === sh ? 'selected' : ''}>${s}</option>`).join('')}</select><small class="shell-help muted">${esc(SHELL_HELP[sh])}</small></label>
      <label class="check"><input type="checkbox" name="network" ${p.network ? 'checked' : ''}> Network inside the sandbox</label>
      <label>Extra allowed commands<input name="allow" value="${esc((p.allow || []).join(', '))}" placeholder="npm run lint"></label>
      <label>Skills to use<input name="skills" value="${esc((p.skills || []).join(', '))}" placeholder="frontend-design, tdd"></label>
      <label>Mods (plugin folders)<input name="mods" value="${esc((p.mods || []).join(', '))}" placeholder="~/plugins/my-mod"></label>
    </fieldset></details>`;
  }
  $('setup-back').addEventListener('click', () => { if (step > 0) { step--; renderStep(); } });
  $('setup-next').addEventListener('click', async () => {
    if (step < STEPS.length - 1) { step++; return renderStep(); }
    await api('/api/setup', { method: 'POST', body: '{}' }).catch(() => {});
    $('setup').close();
    ta.focus();
  });
  $('open-settings').addEventListener('click', () => openSetup(false));

  // The office (office.js) and the mascot builder (mascot.js) read the team through this.
  window.kaizenTeam = { api, plan: () => plan, decide, feedPush, who, agentName, fuelBar, STATUS, mood, kaiEl, agents: async () => (doctorCache || (doctorCache = await api('/api/doctor'))).clis };

  // ---------- boot ----------
  async function boot() {
    // Opened from the pairing QR: wait for phone.js to trade the code for this phone's token.
    if (pairing) await pairing;
    if (!token) return showLogin();
    const link = new URLSearchParams(location.search);
    try {
      await loadProjects(link.has('result') ? link.get('project') : undefined);
    } catch (err) {
      if (err.message !== 'auth') flash(err.message);
      return;
    }
    openConvo(currentConvoId());
    renderPlan();
    renderTeam();
    loadRuns();
    loadNodes();
    loadAgents();
    restorePlan();
    window.kaizenMascot?.load();
    api('/api/voice').then((v) => { voiceCaps = v; }).catch(() => {});
    setInterval(() => { if (!document.hidden) loadRuns(); }, 8000);
    const s = await api('/api/setup').catch(() => ({ done: true }));
    if (!s.done && !link.has('result') && !window.kaizen.isDevice()) openSetup(true);
    if (link.has('talk') && !link.has('result')) window.kaizenTalk();
    document.dispatchEvent(new Event('kz:ready'));
    if (window.kzPhone) window.kzPhone.boot();
    if (!link.has('result')) ta.focus();
  }
  addEventListener('hashchange', () => { takeTokenFromHash(); });
  // phone.js (the inbox, pairing and push) uses the same API helper and views.
  window.kaizen = { api, openVoiceSettings: () => openSetup(false, 2), projectId: () => project, setView, compose, openPlugins, esc, md, closeDrawers, loadNodes, say: (text) => { setView('chat'); ta.value = text; send(); }, isDevice: () => Boolean(token) && token === store.get('kz:device', '') };
  setView('chat');
  boot();
})();
