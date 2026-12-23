/* The result beside the chat: what the team made, what changed and how it was checked, with the steps
   along the bottom. It follows the running plan; picking a step shows that part's work.
   Reads /api/sessions (through work.js), /api/plans, /api/runs and the live plan in app.js. */
'use strict';
(() => {
  const K = () => window.kaizen;
  const $ = (id) => document.getElementById(id);
  const esc = (t) => K().esc(t);
  const AGENTS = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', hermes: 'Hermes', gemini: 'Gemini', aider: 'Aider', goose: 'Goose', qwen: 'Qwen' };
  const agent = (h) => AGENTS[h] || h || 'An agent';
  const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const DONE = ['passed', 'kept'];
  const BAD = ['failed', 'error'];

  let list = [];
  let pickedRecord;
  let pickedError = '';
  let picked = ''; // a session the person opened, instead of the one that is current
  let part = ''; // a step the person picked, instead of the newest finished one
  let tab = ''; // a tab the person picked
  let fileIdx = 0;
  let busy = false;
  let problem = '';
  let drawn = '';
  let projectVersion = 0;
  const cache = new Map(); // what the server said about a session, part or run in a given state

  const live = () => window.kaizenTeam?.plan() || null;

  /** The session on show: the one picked, else the running plan, else whatever waits on the person. */
  function current() {
    const p = live();
    const find = (f) => list.find(f);
    if (picked) return pickedError ? null : find((s) => s.id === picked) ?? pickedRecord ?? null;
    return (p && !['kept', 'dropped'].includes(p.status) && find((s) => s.id === p.id)) || find((s) => s.lane === 'running') || find((s) => s.lane === 'needs-you') || find((s) => s.lane === 'review') || null;
  }
  function resultAddress(id) {
    const url = new URL(location.href);
    if (id) {
      url.searchParams.set('result', id);
      const project = K().projectId();
      if (project) url.searchParams.set('project', project);
    } else {
      url.searchParams.delete('result');
      url.searchParams.delete('project');
    }
    history.replaceState(history.state, '', url);
  }

  async function openResult(id, { linkedProject, writeAddress = true } = {}) {
    picked = id;
    pickedRecord = undefined;
    pickedError = linkedProject && linkedProject !== K().projectId() ? 'The project in this link is unavailable.' : '';
    part = '';
    tab = '';
    fileIdx = 0;
    problem = '';
    if (writeAddress) resultAddress(id);
    K().setView('result');
    const version = projectVersion;
    draw();
    $('result').focus({ preventScroll: true });
    if (pickedError) return;
    try {
      if (!id || list.some((session) => session.id === id)) return;
      const found = await K().api(`/api/sessions/${encodeURIComponent(id)}`);
      if (version === projectVersion && picked === id) pickedRecord = found;
    } catch (err) {
      if (version === projectVersion && picked === id && err.message !== 'auth') pickedError = err.message;
    }
    draw();
  }

  /** The session's parts with what is newer in the live plan: status, agent and the latest line. */
  function partsOf(s) {
    const p = live();
    return s.parts.map((x) => {
      const l = p && p.id === s.id ? p.parts.get(x.id) : null;
      return l ? { ...x, status: l.status, harness: l.harness || x.harness, line: l.line } : x;
    });
  }
  function shownPart(parts) {
    const mine = parts.find((p) => p.id === part);
    if (mine) return mine;
    const ready = parts.filter((p) => p.branch);
    return ready.find((p) => p.combine && DONE.includes(p.status)) || ready.filter((p) => DONE.includes(p.status)).at(-1) || ready.at(-1) || parts.find((p) => p.status === 'running') || parts[0];
  }
  /** Ask once per state: a part that moved on is asked about again. Draws again when the answer is in. */
  function ask(key, path) {
    if (cache.has(key)) return cache.get(key);
    if (cache.size > 80) cache.clear();
    cache.set(key, null);
    const version = projectVersion;
    const save = (value) => {
      if (version !== projectVersion) return;
      cache.set(key, value);
      draw();
    };
    K().api(path).then(save, (err) => save({ failed: err.message }));
    return null;
  }

  // ---------- steps ----------
  function stepNote(p) {
    if (p.status === 'running') return `${agent(p.harness)} is working`;
    if (p.status === 'pending') return p.harness ? `${agent(p.harness)} is next` : 'Not started';
    if (p.status === 'waiting') return 'Waiting for usage to come back';
    if (p.status === 'failed') return `${agent(p.harness)}, did not pass`;
    if (p.status === 'error') return `${agent(p.harness)} stopped early`;
    if (p.status === 'skipped') return 'Skipped';
    if (p.status === 'dropped') return 'Dropped';
    return `${agent(p.harness)}, ${p.files ? `changed ${count(p.files, 'file')}` : 'done'}`;
  }
  const steps = (parts, on) => `<ol class="rs-steps" aria-label="Steps">${parts.map((p) => `<li class="${esc(p.status)}"><button data-part="${esc(p.id)}" aria-pressed="${p.id === on?.id}"><b>${esc(p.combine ? 'Combine the parts' : p.title)}</b><span>${esc(stepNote(p))}</span></button></li>`).join('')}</ol>`;

  // ---------- tabs ----------
  function summary(s, parts) {
    const full = s.kind === 'plan'
      ? ask(`plan ${s.id} ${parts.map((p) => p.status).join()}`, `/api/plans/${encodeURIComponent(s.id)}`)?.subtasks
      : [ask(`run ${s.id} ${s.status}`, `/api/runs/${encodeURIComponent(s.id)}`)].filter(Boolean).map((r) => ({ ...r, id: s.id }));
    const said = (id) => full?.find((x) => x.id === id)?.summary;
    const now = parts.filter((p) => p.status === 'running');
    const done = parts.filter((p) => said(p.id)).reverse();
    return `<div class="rs-read"><h2>${esc(s.title)}</h2>
      ${now.map((p) => `<div class="rs-now"><b>${esc(agent(p.harness))} is working on “${esc(p.title)}”</b>${p.line ? `<p>${esc(p.line.slice(0, 300))}</p>` : ''}</div>`).join('')}
      ${done.map((p) => `<section><h3>${esc(p.title)}</h3><div class="rs-said">${K().md(said(p.id))}</div></section>`).join('')}
      ${!now.length && !done.length ? `<p class="muted">${full ? 'No agent has reported back yet.' : 'Reading what the agents reported…'}</p>` : ''}</div>`;
  }
  const changesOf = (s, p) => (p?.branch ? ask(`diff ${s.id} ${p.id} ${p.runId || ''} ${p.status}`, `/api/sessions/${encodeURIComponent(s.id)}/changes${s.kind === 'plan' ? `?part=${encodeURIComponent(p.id)}` : ''}`) : undefined);
  function changes(p, c) {
    if (c === undefined) return `<p class="rs-empty">${p?.status === 'running' ? 'The changes appear here when this step is done.' : 'This step has no changes to show.'}</p>`;
    if (c === null) return '<p class="rs-empty">Reading the changes…</p>';
    if (c.failed) return `<p class="rs-empty">The changes could not be read. ${esc(c.failed)}</p>`;
    if (!c.files.length) return '<p class="rs-empty">This step changed no files.</p>';
    fileIdx = Math.min(fileIdx, c.files.length - 1);
    const f = c.files[fileIdx];
    const lines = (c.split ||= window.kaizenWork.splitPatch(c.patch)).get(f.path) || [];
    const some = lines.slice(0, 1500);
    return `<div class="rs-diff"><ul class="rs-files" aria-label="Files">${c.files.map((x, i) => `<li><button data-file="${i}" aria-pressed="${i === fileIdx}" title="${esc(x.path)}"><span>${esc(x.path.split('/').at(-1))}</span><small>${esc(x.path.split('/').slice(0, -1).join('/'))}</small><i class="add">+${x.add}</i><i class="del">−${x.del}</i></button></li>`).join('')}</ul>
      <div class="rs-code" tabindex="0" aria-label="Changes in ${esc(f.path)}">${some.length ? `<table class="rp-diff"><tbody>${some.map((l) => (l.t === 'h' ? '<tr class="gap"><td colspan="2"></td><td></td></tr>' : `<tr class="${l.t}"><td>${l.n ?? l.o ?? ''}</td><td><span class="sg">${l.t === 'a' ? '+' : l.t === 'd' ? '−' : ''}</span></td><td>${esc(l.s)}</td></tr>`)).join('')}</tbody></table>` : '<p class="rs-empty">This file has no lines to show. It may be an image, or only renamed.</p>'}
      ${lines.length > some.length || c.cut ? '<p class="rs-empty">This change is long. Open the full review to read the rest.</p>' : ''}</div></div>`;
  }
  const runOf = (p, s) => (p?.runId || s.kind === 'run' ? ask(`run ${p.runId || s.id} ${p.status}`, `/api/runs/${encodeURIComponent(p.runId || s.id)}`) : undefined);
  function checks(p, r) {
    if (r === undefined) return '<p class="rs-empty">This step has not been checked yet.</p>';
    if (r === null) return '<p class="rs-empty">Reading the checks…</p>';
    if (r.failed) return `<p class="rs-empty">The checks could not be read. ${esc(r.failed)}</p>`;
    const v = r.verify;
    const c = r.check;
    if (!v && !c) return `<p class="rs-empty">${p.status === 'running' ? 'Noctis checks the work when the agent is done.' : 'Nothing was checked in this step.'}</p>`;
    return `<div class="rs-read"><h2>${esc(p.title)}</h2>
      ${v ? `<section class="rs-check ${v.passed ? 'ok' : 'no'}"><h3>${v.passed ? 'Tests passed' : 'Tests failed'}</h3><p>Noctis ran <code>${esc(v.command)}</code> itself.</p>${!v.passed && v.tail ? `<pre>${esc(v.tail.slice(-3000))}</pre>` : ''}</section>` : ''}
      ${c ? `<section class="rs-check ${c.passed ? 'ok' : 'no'}"><h3>${c.passed ? 'Passed review' : 'Review found something missing'}</h3><p>${c.by ? `Reviewed by ${esc(c.by)}. ` : ''}${esc(c.reason)}</p>
        ${c.checks?.length ? `<ul>${c.checks.map((x) => `<li class="${x.met ? 'ok' : 'no'}"><b>${x.met ? 'Met' : 'Not met'}</b><span>${esc(x.check)}${x.why ? `<small>${esc(x.why)}</small>` : ''}</span></li>`).join('')}</ul>` : ''}</section>` : ''}</div>`;
  }

  // ---------- what the person can do now ----------
  function actions(s, parts) {
    const ok = parts.filter((p) => p.status === 'passed' && !p.combine).length;
    const all = parts.filter((p) => !p.combine).length;
    const review = parts.some((p) => p.branch) ? '<button class="text-btn" data-do="review">Full review</button>' : '';
    const resume = s.resumable ? `<button class="btn${ok ? '' : ' primary'}" data-do="resume">Resume</button>` : '';
    if (s.lane === 'running') return `${review}<span class="muted">You can keep it when the team is done</span>`;
    if (s.lane === 'needs-you') return `${review}<span class="muted">${esc(s.why)}</span>${resume}`;
    if (s.lane === 'review') return `${review}${resume}<button class="btn" data-do="drop" ${busy ? 'disabled' : ''}>Drop</button>${ok ? `<button class="btn primary" data-do="keep" ${busy ? 'disabled' : ''}>${ok < all ? `Keep ${ok} of ${all} steps` : 'Keep this version'}</button>` : ''}`;
    return `<span class="muted">${s.status === 'kept' ? 'Kept in your project' : s.status === 'dropped' ? 'Dropped' : esc(s.why)}</span>`;
  }
  async function decide(s, what) {
    if (busy) return;
    if (what === 'drop' && !confirm(`Drop “${s.title}”? Its changes are deleted.`)) return;
    const version = projectVersion;
    busy = true;
    problem = '';
    draw();
    try {
      await window.kaizenTeam.decide(s, what);
      if (version === projectVersion) void openResult(s.id);
    } catch (err) {
      if (version === projectVersion) problem = err.message;
    }
    busy = false;
    draw();
    await window.kaizenWork.load();
  }

  // ---------- drawing ----------
  function nothing() {
    const recent = list.slice(0, 6);
    return `<div class="rs-start"><h2>Review work</h2><p>Inspect the changes and checks before you decide what to keep.</p>
      <ul class="rs-review-guide"><li><b>Changes</b><span>Files and diffs from each part</span></li><li><b>Checks</b><span>Test results and review findings</span></li><li><b>Decision</b><span>Keep verified work or drop it</span></li></ul>
      ${recent.length ? `<h3>Earlier work</h3><ul>${recent.map((s) => `<li><button data-open="${esc(s.id)}"><b>${esc(s.title)}</b><span>${esc(s.why)}</span></button></li>`).join('')}</ul>` : ''}</div>`;
  }
  function html() {
    const s = current();
    if (!s && picked) return `<div class="rs-start"><h2>${pickedError ? 'Work item unavailable' : 'Opening work item…'}</h2>
      ${pickedError ? `<p>${esc(pickedError)}</p>` : ''}<button class="btn" data-do="back">Back to current</button></div>`;
    if (!s) return nothing();
    const parts = partsOf(s);
    const p = shownPart(parts);
    const c = changesOf(s, p);
    const t = tab || (p?.branch ? 'changes' : 'summary');
    const r = t === 'checks' ? runOf(p, s) : undefined;
    const tabs = [['summary', 'Summary'], ['changes', c?.files ? `Changes in ${count(c.files.length, 'file')}` : 'Changes'], ['checks', 'Checks']];
    return `<header class="rs-head"><div class="rs-tabs" role="group" aria-label="Result">${tabs.map(([id, name]) => `<button data-tab="${id}" aria-pressed="${id === t}">${name}</button>`).join('')}</div><div class="rs-do">${actions(s, parts)}${problem ? `<span class="rs-bad" role="alert">${esc(problem)}</span>` : ''}${picked ? '<button class="text-btn" data-do="back">Back to current</button>' : ''}</div></header>
      <div class="rs-body" data-tab="${t}">${t === 'summary' ? summary(s, parts) : t === 'changes' ? changes(p, c) : checks(p, r)}</div>
      ${steps(parts, t === 'summary' ? null : p)}`;
  }
  function draw() {
    const el = $('result');
    if (!el || !window.kaizenWork || !window.kaizenTeam) return;
    el.dataset.hasWork = String(Boolean(current() || picked));
    const next = html();
    if (next === drawn) return; // nothing new: leave the scroll position and the focus alone
    // A live line redraws often, so put back where the person was.
    const at = [...el.querySelectorAll('.rs-code, .rs-files, .rs-read, .rs-steps')].map((x) => [x.className, x.getAttribute('aria-label'), x.scrollTop, x.scrollLeft]);
    const f = el.contains(document.activeElement) ? document.activeElement : null;
    const sel = f && Object.entries(f.dataset)[0];
    drawn = next;
    el.innerHTML = next;
    for (const [cls, label, top, left] of at) {
      const x = el.querySelector('.' + cls.split(' ')[0]);
      if (x && x.getAttribute('aria-label') === label) { x.scrollTop = top; x.scrollLeft = left; }
    }
    if (sel) el.querySelector(`[data-${sel[0]}="${CSS.escape(sel[1])}"]`)?.focus({ preventScroll: true });
  }

  $('result').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    const s = current();
    if (d.open || d.do === 'back') problem = '';
    if (d.open) { void openResult(d.open); return; }
    else if (d.tab) tab = d.tab;
    else if (d.file) fileIdx = Number(d.file);
    else if (d.part) { part = d.part; fileIdx = 0; if ((tab || 'summary') === 'summary') tab = 'changes'; }
    else if (d.do === 'back') {
      picked = ''; pickedRecord = undefined; pickedError = ''; part = ''; tab = ''; fileIdx = 0;
      resultAddress('');
    }
    else if (d.do === 'review') { K().setView('work'); window.kaizenWork.openReview(s.id); }
    else if (d.do === 'resume') K().say(`/resume ${s.id}`);
    else if (d.do === 'keep' || d.do === 'drop') { decide(s, d.do); return; }
    draw();
  });

  let planId = '';
  let states = '';
  document.addEventListener('kz:plan', () => {
    const p = live();
    if (!picked && p && p.id !== planId) { part = ''; tab = ''; fileIdx = 0; }
    planId = p?.id || '';
    const now = p ? p.id + p.status + [...p.parts.values()].map((x) => x.status).join() : '';
    if (now !== states) { states = now; window.kaizenWork?.load(); } // a step moved on: its branch is new too
    draw();
  });
  document.addEventListener('kz:sessions', (e) => { list = e.detail; draw(); });
  document.addEventListener('kz:project', () => {
    projectVersion++;
    list = [];
    picked = '';
    pickedRecord = undefined;
    pickedError = '';
    resultAddress('');
    part = '';
    tab = '';
    fileIdx = 0;
    problem = '';
    cache.clear();
    draw();
    window.kaizenWork?.load();
  });
  window.kaizenResult = { open: openResult };
  document.addEventListener('kz:ready', () => {
    const params = new URLSearchParams(location.search);
    if (params.has('result')) void openResult(params.get('result'), { linkedProject: params.get('project'), writeAddress: false });
  });
  addEventListener('load', draw);
})();
