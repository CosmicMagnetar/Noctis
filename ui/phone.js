/* Noctis on a phone: pairing, the installable app (service worker), push, and the Inbox, where the
   person approves drafts, answers agents, starts or stops a plan and sees fuel. Loaded before
   app.js; uses window.kaizen (its API helper) once app.js has run. No inline styles or scripts. */
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const K = () => window.kaizen;
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const deviceName = () => (/iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Android/.test(navigator.userAgent) ? 'Android phone' : 'Browser');
  const AGENTS = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', hermes: 'Hermes', gemini: 'Gemini' };
  const CALL_COLORS = { claude: '#ff9a6b', codex: '#8fb8ff', opencode: '#4fe0a0', hermes: '#b98bff', gemini: '#7fd0ff' };
  let inboxPlan;


  // ---------- pairing ----------
  async function claim(code) {
    const r = await fetch('/api/pair/claim', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: deviceName() }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Pairing failed.');
    // The token goes to storage and the Authorization header only, never into a URL.
    localStorage.setItem('kz:device', JSON.stringify(j.token));
    sessionStorage.removeItem('kz');
    return j;
  }
  if (location.hash.startsWith('#pair=')) {
    const code = decodeURIComponent(location.hash.slice(6));
    history.replaceState(null, '', location.pathname + location.search); // the code leaves the address bar at once
    window.kzPairing = claim(code).catch((err) => { window.kzPairError = err.message; throw err; });
  }
  addEventListener('DOMContentLoaded', () => {
    $('pair-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button');
      btn.disabled = true;
      try { await claim(new FormData(e.target).get('code')); location.replace('/'); } catch (err) { $('pair-error').textContent = err.message; btn.disabled = false; }
    });
    if (window.kzPairing) window.kzPairing.catch(() => { $('pair-error').textContent = window.kzPairError || 'Pairing failed.'; });
    for (const id of ['tab-inbox', 'view-inbox']) $(id).addEventListener('click', () => { K().closeDrawers(); K().setView('inbox'); });
    document.addEventListener('kz:view', (event) => { if (event.detail === 'inbox') { loadInbox(); refreshDirect(); } });
    document.addEventListener('kz:project', () => { inboxPlan = undefined; resetDirect(); $('inbox-approvals').replaceChildren(); approvalKey = ''; loadInbox(); });
    $('direct-start').addEventListener('submit', (e) => {
      e.preventDefault();
      void directAction('/api/direct', { harness: $('direct-agent').value }, e.submitter);
    });
    $('direct-send').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('direct-message');
      const text = input.value.trim();
      if (text && await sendDirect('send', e.submitter, text) && input.value.trim() === text) input.value = '';
    });
    for (const action of ['interrupt', 'close']) $('direct-' + action).addEventListener('click', (e) => { void sendDirect(action, e.currentTarget); });
    $('inbox-refresh').addEventListener('click', () => { void loadInbox(); void loadInboxAgents(); });
    $('inbox-call-kai').addEventListener('click', () => callKai(inboxPlan));
    $('chat-call-kai').addEventListener('click', () => callKai(currentPlan()));
    $('inbox-agent-form').addEventListener('submit', (event) => {
      event.preventDefault();
      const id = $('inbox-agent').value;
      if (id) K().compose(`/run @${id} `);
    });
    document.addEventListener('kz:view', (event) => { if (event.detail === 'inbox') void loadInboxAgents(); });
    $('open-phone').addEventListener('click', openPhoneSheet);
  });

  function currentPlan() {
    return window.kaizenTeam?.plan() ?? inboxPlan;
  }

  function callKai(plan) {
    window.kaizenCall?.open({ id: 'kai', name: 'Kai', char: 'kai', hue: '#5b8cff', plan: plan?.id, task: plan?.text, status: '' });
  }

  // ---------- installable app ----------
  // Service workers only run on HTTPS (or localhost). The worker caches the app shell, never /api/.
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    addEventListener('load', () => { navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {}); });
  }
  const pushable = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const b64 = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };

  async function pushState() {
    if (!pushable()) return 'unsupported';
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = reg && (await reg.pushManager.getSubscription());
    return sub && Notification.permission === 'granted' ? 'on' : Notification.permission === 'denied' ? 'denied' : 'off';
  }
  async function enablePush() {
    // Must run from a tap: iOS asks only in response to one.
    if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked for this app. Turn them on in Settings.');
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
    const { publicKey } = await K().api('/api/push/key');
    const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(publicKey) }));
    await K().api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON() }) });
  }
  async function disablePush() {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = reg && (await reg.pushManager.getSubscription());
    if (sub) await sub.unsubscribe();
    await K().api('/api/push/subscribe', { method: 'DELETE' });
  }

  // ---------- the Phone sheet ----------
  async function openPhoneSheet() {
    const d = $('phone-sheet');
    if (!d.open) d.showModal();
    d.querySelector('[data-close]').onclick = () => d.close();
    const b = $('phone-body');
    b.innerHTML = '<p class="muted">Loading…</p>';
    if (K().isDevice()) return renderThisPhone(b);
    let pair;
    try { pair = await K().api('/api/pair', { method: 'POST', body: '{}' }); } catch { /* Show the connection recovery below. */ }
    b.innerHTML = pair
      ? `<p class="muted">Scan with your phone's camera. The phone gets its own key; you never type the token.</p>
         <div class="qr" aria-hidden="false">${pair.svg}</div>
         <div class="row-end"><button type="button" class="btn primary" id="phone-copy-link">Copy connection link</button><button type="button" class="btn" id="phone-new-link">New code</button></div>
         <p class="note" id="phone-link-status" role="status"></p>
         <details class="pair-code"><summary>Enter the code manually</summary><p>Open <b>${esc(pair.url)}</b> and enter <code>${esc(pair.display)}</code>.</p></details>
         <p class="note">The code expires in 5 minutes and works once.</p>${pair.lan
           ? '<p class="muted">Keep your phone on the same Wi-Fi. Home-screen installation and notifications require a secure connection.</p>'
           : '<p class="muted">To install, use Share → Add to Home Screen on iPhone, or Install app on Android.</p>'}`
      : `<h3>Phone connection unavailable</h3>
         <p class="muted">This workspace needs an address your phone can reach. Open Noctis from your shared workspace address, then try again.</p>
         <div class="row-end"><button type="button" class="btn primary" id="phone-retry">Try again</button></div>`;
    $('phone-retry')?.addEventListener('click', openPhoneSheet);
    if (pair) {
      $('phone-new-link').addEventListener('click', openPhoneSheet);
      $('phone-copy-link').addEventListener('click', async () => {
        const status = $('phone-link-status');
        if (Date.now() >= pair.expires) { status.textContent = 'This link expired. Choose New code.'; return; }
        try { await navigator.clipboard.writeText(pair.link); status.textContent = 'Link copied. Open it on your phone.'; }
        catch {
          const field = document.createElement('input');
          field.readOnly = true;
          field.value = pair.link;
          field.setAttribute('aria-label', 'Connection link');
          status.replaceChildren(field);
          field.select();
          field.focus();
        }
      });
    }
    b.insertAdjacentHTML('beforeend', '<h3>Paired phones</h3><ul class="devices" id="device-list"></ul>');
    renderDevices(true);
  }
  async function renderThisPhone(b) {
    const st = await pushState().catch(() => 'unavailable');
    const label = { unavailable: 'Notifications are unavailable', on: 'Notifications are on', off: 'Notifications are off', denied: 'Notifications are blocked in Settings', unsupported: standalone() ? 'This browser cannot get notifications' : 'Install the app first (Share → Add to Home Screen), then open it from the home screen' }[st];
    const microphone = !window.isSecureContext
      ? 'Open this Noctis server over HTTPS to use the microphone. You can type in the call here.'
      : 'Allow microphone access when prompted, or type in the call.';
    b.innerHTML = `${document.documentElement.dataset.voiceCalls === 'true' ? `<h3>Call Kai</h3>
      <p class="muted">${esc(microphone)}</p>
      <div class="big-actions"><button type="button" class="btn big" data-phone-call>Call Kai</button></div>` : ''}
      <h3>Notifications</h3><p><b>${esc(label)}</b></p>
      <p class="muted">You get a short line when a plan is ready, an agent needs you, drafts wait, a run finishes or fails, or an agent runs out of usage. Never the content of a draft.</p>
      <div class="big-actions">
        ${st === 'on' ? '<button class="btn big" data-p="test">Send a test</button><button class="btn big" data-p="off">Turn off</button>' : st === 'off' ? '<button class="btn big primary" data-p="on">Turn on notifications</button>' : ''}
      </div>
      <p class="form-error" id="push-error" role="alert"></p>
      <h3>Paired devices</h3><ul class="devices" id="device-list"></ul>`;
    b.querySelector('[data-phone-call]')?.addEventListener('click', () => {
      $('phone-sheet').close();
      callKai(currentPlan());
    });
    b.querySelectorAll('[data-p]').forEach((x) => x.addEventListener('click', async () => {
      x.disabled = true;
      try {
        if (x.dataset.p === 'on') await enablePush();
        if (x.dataset.p === 'off') await disablePush();
        if (x.dataset.p === 'test') await K().api('/api/push/test', { method: 'POST', body: '{}' });
        renderThisPhone(b);
      } catch (e) { $('push-error').textContent = e.message; x.disabled = false; }
    }));
    renderDevices(false);
  }
  async function renderDevices(owner) {
    const ul = $('device-list');
    const list = await K().api('/api/devices').catch(() => []);
    ul.innerHTML = list.length ? list.map((d) => `<li class="device" data-id="${esc(d.id)}"><span class="label">${esc(d.name)}${d.you ? ' <small>(this one)</small>' : ''}<small>paired ${esc(new Date(d.at).toLocaleDateString())}${d.seen ? ' · seen ' + esc(new Date(d.seen).toLocaleString()) : ''}${d.push ? ' · push on' : ''}</small></span>${owner || d.you ? `<button class="btn" data-revoke>${d.you ? 'Unpair' : 'Revoke'}</button>` : ''}</li>`).join('') : '<li class="empty">No paired phones yet.</li>';
    ul.querySelectorAll('[data-revoke]').forEach((x) => x.addEventListener('click', async () => {
      const li = x.closest('[data-id]');
      if (x.dataset.sure !== '1') { x.dataset.sure = '1'; x.textContent = 'Sure?'; return; }
      await K().api(`/api/devices/${li.dataset.id}`, { method: 'DELETE' }).catch(() => {});
      if (li.textContent.includes('(this one)')) { localStorage.removeItem('kz:device'); location.replace('/'); return; }
      renderDevices(owner);
    }));
  }

  // ---------- Inbox ----------
  let busy = false;
  let approvalKey = '';
  let directId = '';
  let cursor = 0;
  let directBusy = false;
  function resetDirect() {
    directId = '';
    cursor = 0;
    $('direct-text').textContent = '';
    $('direct-status').textContent = '';
    $('direct-text').hidden = true;
    $('direct-start').hidden = K()?.isDevice() ?? false;
    $('direct-send').hidden = true;
  }
  async function sendDirect(action, btn, text) {
    if (directId) return directAction('/api/direct/' + encodeURIComponent(directId), { action, text }, btn);
    return false;
  }
  async function directAction(path, body, btn) {
    const project = K().projectId();
    btn.disabled = true;
    try {
      await K().api(path, { method: 'POST', body: JSON.stringify(body) });
      if (K().projectId() !== project) return false;
      await refreshDirect();
      return true;
    } catch (err) {
      if (K().projectId() === project) $('direct-status').textContent = err.message;
      return false;
    } finally { btn.disabled = false; }
  }
  async function refreshDirect() {
    if (!K() || K().isDevice() || directBusy || document.body.dataset.view !== 'inbox') return;
    directBusy = true;
    const project = K().projectId();
    try {
      const { session } = await K().api('/api/direct');
      if (project !== K().projectId()) return;
      if (session && session.id !== directId) { resetDirect(); directId = session.id; $('direct-panel').open = true; }
      if (!directId) return;
      const item = await K().api(`/api/direct/${encodeURIComponent(directId)}?after=${cursor}`);
      if (project !== K().projectId() || directId !== item.id) return;
      cursor = item.cursor;
      $('direct-start').hidden = !item.closed;
      $('direct-send').hidden = item.closed;
      $('direct-text').hidden = false;
      $('direct-status').textContent = item.closed ? 'Session closed' : `${AGENTS[item.harness] || item.harness} · live`;
      const transcript = $('direct-text');
      const follow = transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop < 24;
      const lines = item.events.map(({ event }) => event.type === 'text' ? event.delta
        : event.type === 'diff' ? `\n${event.path}\n${event.patch}\n`
        : event.type === 'tool' && event.state === 'running' ? `\nTool · ${event.name}\n`
        : event.type === 'closed' && event.error ? `\n${event.error}\n`
        : event.type === 'turn' && event.state !== 'started' ? `\n${event.error || event.state}\n` : '').join('');
      if (lines) transcript.textContent = (transcript.textContent + lines).slice(-100_000);
      if (follow) transcript.scrollTop = transcript.scrollHeight;
      if (item.closed) directId = '';
    } catch (err) {
      if (project === K().projectId() && err.message !== 'auth') $('direct-status').textContent = err.message;
    } finally { directBusy = false; }
  }
  function renderApprovals(approvals) {
    const project = K().projectId();
    const key = JSON.stringify([project, approvals]);
    if (key === approvalKey) return;
    approvalKey = key;
    const host = $('inbox-approvals');
    host.innerHTML = approvals.map((request) => `<form class="card big-card" data-request="${esc(request.id)}">
      <h3>${esc(AGENTS[request.harness] || request.harness)} · ${esc(request.kind)} request</h3>
      ${request.title ? `<p>${esc(request.title)}</p>` : ''}
      <pre class="approval-text">${esc(request.text)}</pre>
      ${request.kind === 'question' ? '<textarea aria-label="Your answer" rows="2" maxlength="4000"></textarea><button class="btn primary" value="text">Answer</button>'
        : '<button class="btn primary" value="allow">Allow once</button>'}
      <button class="btn" value="refuse">Refuse</button></form>`).join('');
    host.querySelectorAll('form').forEach((form) => form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (K().projectId() !== project) return;
      const action = event.submitter?.value;
      if (!action) return;
      const text = form.querySelector('textarea')?.value.trim();
      if (action === 'text' && !text) return;
      void act(event.submitter, () => K().api('/api/direct/answer', { method: 'POST', body: JSON.stringify({ id: form.dataset.request, action, text }) }), 'Response sent.');
    }));
  }

  const status = (t, bad) => { const s = $('inbox-status'); s.textContent = t || ''; s.classList.toggle('bad', Boolean(bad)); };
  async function act(btn, fn, okText) {
    btn.disabled = true;
    try {
      await fn();
      if (okText) status(okText);
      await loadInbox();
    } catch (err) {
      status(err.message, true);
    } finally { btn.disabled = false; }
  }
  async function loadInboxAgents() {
    const project = K().projectId();
    const select = $('inbox-agent');
    const button = $('inbox-agent-compose');
    select.disabled = button.disabled = true;
    try {
      const [profiles, doctor] = await Promise.all([K().api('/api/profiles'), K().api('/api/doctor').catch(() => ({}))]);
      if (project !== K().projectId()) return;
      const labels = new Map((doctor.clis ?? []).map((agent) => [agent.id, agent.name]));
      const agents = profiles.available ?? [];
      select.innerHTML = agents.length
        ? agents.map((id) => `<option value="${esc(id)}">${esc(labels.get(id) || id)}</option>`).join('')
        : '<option value="">No available agents</option>';
      select.disabled = button.disabled = agents.length === 0;
    } catch {
      if (project === K().projectId()) select.innerHTML = '<option value="">Could not load agents</option>';
    }
  }
  async function loadInbox() {
    if (busy || !K()) return;
    busy = true;
    const project = K().projectId();
    try {
      const [box, fuel] = await Promise.all([K().api('/api/inbox'), K().api('/api/fuel').catch(() => [])]);
      if (project === K().projectId()) renderInbox(box, fuel);
    } catch (err) { if (err.message !== 'auth') status(err.message, true); } finally { busy = false; }
  }
  function renderInbox(box, fuel) {
    const approvals = box.approvals || [];
    renderApprovals(approvals);
    const n = approvals.length + box.asks.length + box.drafts.length + (box.proposal ? 1 : 0);
    $('inbox-count').hidden = !n;
    $('inbox-count').textContent = String(n);
    $('desktop-inbox-count').hidden = !n;
    $('desktop-inbox-count').textContent = String(n);
    $('inbox-empty').hidden = Boolean(n || box.running);

    $('inbox-asks').innerHTML = box.asks.map((a) => `<form class="card ask big-card" data-ask="${esc(a.askId)}"><b>An agent needs you</b>${a.title ? `<div class="note">${esc(a.title)}</div>` : ''}<p>${esc(a.question)}</p>
      <textarea rows="2" aria-label="Your answer" placeholder="Your answer (a letter is fine)" required></textarea><button class="btn primary big">Answer</button></form>`).join('');
    $('inbox-asks').querySelectorAll('[data-ask]').forEach((f) => f.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = f.querySelector('textarea').value.trim();
      if (text) act(f.querySelector('button'), () => K().api('/api/answer', { method: 'POST', body: JSON.stringify({ id: f.dataset.ask, text }) }), 'Answered.');
    }));

    const p = box.plan;
    inboxPlan = p?.status === 'running' ? p : undefined;
    let plan = '';
    if (box.proposal) {
      plan = `<div class="card big-card"><h4>Plan ready</h4><p>${esc(box.proposal.text)}</p>${box.proposal.subtasks.map((s, i) => `<div class="row"><span class="avatar" data-agent="${esc(s.harness || '')}">${i + 1}</span><span class="label">${esc(s.title)}<small>${esc(AGENTS[s.harness] || s.harness || 'Kai picks')}</small></span></div>`).join('')}
        <div class="big-actions"><button class="btn primary big" data-plan="start" ${box.running ? 'disabled' : ''}>Start</button></div><p class="note">To change it, tell Kai in Chat.</p></div>`;
    }
    if (p && p.status === 'running') {
      const done = p.parts.filter((x) => x.status === 'passed').length;
      plan += `<div class="card big-card"><h4>Running</h4><p>${esc(p.text)}</p><p class="note">${done} of ${p.parts.length} parts verified</p>${p.parts.map((x) => `<div class="row"><span class="label">${esc(x.title)}</span><span class="pill ${esc(x.status)}">${esc(x.status)}</span>${box.stoppable && x.status === 'running' ? `<button type="button" class="btn" data-call-part="${esc(x.id)}" aria-label="Call agent working on ${esc(x.title)}">Call</button>` : ''}</div>`).join('')}
        ${box.stoppable ? '<div class="big-actions"><button class="btn big" data-plan="stop">Stop</button></div>' : ''}</div>`;
    }
    $('inbox-plan').innerHTML = plan;
    $('inbox-plan').querySelectorAll('[data-call-part]').forEach((button) => button.addEventListener('click', () => {
      const part = p?.parts.find((x) => x.id === button.dataset.callPart);
      if (!part) return;
      const harness = part.harness;
      const hue = CALL_COLORS[harness];
      window.kaizenCall?.open({ id: part.id, name: AGENTS[harness] || harness || 'Agent', char: hue ? harness : 'other',
        hue: hue ?? '#5b8cff', plan: p.id, task: part.title, status: 'Working' });
    }));
    $('inbox-plan').querySelectorAll('[data-plan]').forEach((x) => x.addEventListener('click', () => {
      if (x.dataset.plan === 'stop' && x.dataset.sure !== '1') { x.dataset.sure = '1'; x.textContent = 'Tap again to stop'; return; }
      act(x, () => K().api(`/api/plan/${x.dataset.plan}`, { method: 'POST', body: '{}' }), x.dataset.plan === 'start' ? 'Started. You will get a notification when it needs you.' : 'Stopping.');
    }));

    // Drafts, grouped by plan, each with Approve all.
    const groups = new Map();
    for (const d of box.drafts) { const k = d.planId || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(d); }
    $('inbox-drafts').innerHTML = [...groups.entries()].map(([planId, ds]) => `<section class="card big-card drafts-group" data-plan-id="${esc(planId)}">
      <h4>${ds.length} draft${ds.length > 1 ? 's' : ''}${p && planId === p.id ? ' from this plan' : ''}</h4><p class="note">Nothing has been sent. Approve sends exactly this call, once.</p>
      ${ds.map((d) => `<div class="draft" data-id="${esc(d.id)}"><div class="what"><b>${esc(d.connector)}</b> · ${esc(d.tool)}${d.title ? ` <small class="muted">for ${esc(d.title)}</small>` : ''}</div><div class="said">${esc(String(d.summary).replace(/^[^—]*—\s*/, ''))}</div>
        <div class="big-actions"><button class="btn big" data-draft="drop">Drop</button><button class="btn primary big" data-draft="send">Approve</button></div></div>`).join('')}
      ${ds.length > 1 ? '<div class="big-actions"><button class="btn primary big" data-all>Approve all</button></div>' : ''}</section>`).join('');
    $('inbox-drafts').querySelectorAll('[data-draft]').forEach((x) => x.addEventListener('click', () => {
      const id = x.closest('[data-id]').dataset.id;
      act(x, async () => { const d = await K().api(`/api/drafts/${id}/${x.dataset.draft}`, { method: 'POST' }); if (d.status === 'failed') throw new Error(`Could not send: ${d.result || 'the connector failed'}`); }, x.dataset.draft === 'send' ? 'Sent.' : 'Dropped.');
    }));
    $('inbox-drafts').querySelectorAll('[data-all]').forEach((x) => x.addEventListener('click', () => {
      const ids = [...x.closest('section').querySelectorAll('[data-id]')].map((e) => e.dataset.id);
      // Sending is outbound and cannot be undone: a second tap confirms.
      if (x.dataset.sure !== '1') { x.dataset.sure = '1'; x.textContent = `Send all ${ids.length}? Tap again`; return; }
      act(x, async () => {
        const failed = [];
        for (const id of ids) { const d = await K().api(`/api/drafts/${id}/send`, { method: 'POST' }); if (d.status === 'failed') failed.push(d.tool); }
        if (failed.length) throw new Error(`${failed.length} could not be sent: ${failed.join(', ')}`);
      }, `Sent ${ids.length}.`);
    }));

    const gauges = (fuel || []).filter((g) => g.state !== 'unknown' || g.spent5h?.runs);
    $('inbox-fuel').innerHTML = gauges.length ? gauges.map((g) => {
      const pct = Math.max(2, Math.min(100, Math.round(g.usedPct ?? (g.state === 'out' ? 100 : 0))));
      return `<li><span class="label">${esc(AGENTS[g.harness] || g.harness)}<small>${esc(g.reason || g.state)}${g.resetsAt ? ' · resets ' + esc(new Date(g.resetsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })) : ''}</small></span><span class="fuel big-fuel" data-state="${esc(g.state)}" data-fill="${Math.ceil(pct / 10)}" role="meter" aria-label="${esc(g.harness)} usage" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i></i></span></li>`;
    }).join('') : '<li class="empty">No usage known yet.</li>';
  }

  // Called by app.js once signed in.
  window.kzPhone = {
    boot() {
      const tab = new URLSearchParams(location.search).get('tab');
      if (tab === 'inbox') { K().setView('inbox'); }
      if (tab === 'plan') document.getElementById('tab-plan').click();
      $('direct-panel').hidden = K().isDevice();
      loadInbox();
      setInterval(() => { if (!document.hidden) refreshDirect(); }, 1_000);
      setInterval(() => { if (!document.hidden) loadInbox(); }, 10_000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) loadInbox(); });
      // A notification tapped while the app is open.
      if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'open' && e.data.tab === 'inbox') { K().setView('inbox'); loadInbox(); } });
    },
  };
})();
