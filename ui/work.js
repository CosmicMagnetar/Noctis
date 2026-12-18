/* The Work board: every plan and run in one of four lanes (Running, Needs you, Review, Done), and a
   review pane to read what each part changed and keep only the parts you want. Keyboard first:
   h/l move between lanes, j/k between cards, Enter opens, and in the pane j/k pick a file, space
   ticks a part, K keeps, D drops, R resumes, Esc closes. "?" shows every key. Click a line of the
   diff to tell the part's agent what to fix there. */
'use strict';
(() => {
  const K = () => window.kaizen;
  const $ = (id) => document.getElementById(id);
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const LANES = [
    { id: 'running', name: 'Running', glyph: '◐' },
    { id: 'needs-you', name: 'Needs you', glyph: '!' },
    { id: 'review', name: 'Review', glyph: '◇' },
    { id: 'done', name: 'Done', glyph: '✓' },
  ];
  const MARK = { passed: '✓', kept: '✓', running: '◐', pending: '○', failed: '✗', error: '✗', dropped: '–', waiting: '…' };
  const knownAgent = (h) => (['claude', 'codex', 'opencode', 'hermes', 'gemini', 'aider', 'goose'].includes(h) ? h : 'other');
  const tok = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n || 0));
  const ago = (iso) => {
    const s = (Date.now() - Date.parse(iso || '')) / 1000;
    if (!isFinite(s)) return '';
    return s < 60 ? 'now' : s < 3600 ? Math.floor(s / 60) + 'm' : s < 86400 ? Math.floor(s / 3600) + 'h' : Math.floor(s / 86400) + 'd';
  };

  let list = [];
  let focus = { lane: 0, card: 0 };
  let timer = 0;
  let review = null; // { session, part, files, patch, picked: Set, fileIdx, cache: Map }

  // ---------- data ----------
  let loadId = 0;
  async function load() {
    const id = ++loadId;
    try {
      const sessions = await K().api('/api/sessions');
      if (id !== loadId) return;
      list = sessions;
    } catch (err) {
      if (err.message !== 'auth') console.warn('sessions', err);
      return;
    }
    document.dispatchEvent(new CustomEvent('kz:sessions', { detail: list }));
    renderSide();
    if (!$('work').hidden) renderBoard();
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(async () => { if (!document.hidden) await load(); schedule(); }, $('work').hidden ? 12000 : 4000);
  }
  const inLane = (id) => list.filter((s) => s.lane === id);

  // ---------- sidebar: counts per lane ----------
  function renderSide() {
    const el = $('session-lanes');
    if (!el) return;
    el.innerHTML = LANES.slice(0, 3).map((l, i) => {
      const n = inLane(l.id).length;
      return `<li><button data-lane="${i}" class="lane-chip ${l.id}${n ? '' : ' empty'}"><span class="g">${l.glyph}</span><span class="label">${l.name}</span><b>${n}</b></button></li>`;
    }).join('');
    el.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { focus = { lane: Number(b.dataset.lane), card: 0 }; open(); K().closeDrawers(); }));
    const needs = inLane('needs-you').length + inLane('review').length;
    const dot = $('work-count');
    if (dot) { dot.hidden = !needs; dot.textContent = needs; }
  }

  // ---------- board ----------
  function partsBar(s) {
    return s.parts.filter((p) => !p.combine).map((p) => `<i class="pb ${esc(p.status)}" title="${esc(p.title)}: ${esc(p.status)}"></i>`).join('');
  }
  function card(s, li, ci) {
    const agents = [...new Set(s.parts.map((p) => p.harness).filter(Boolean))];
    const files = s.parts.reduce((n, p) => n + (p.files || 0), 0);
    const on = focus.lane === li && focus.card === ci;
    return `<li><button class="wcard${on ? ' focus' : ''}" data-id="${esc(s.id)}" data-li="${li}" data-ci="${ci}" aria-current="${on}">
      <span class="wc-top">${agents.map((a) => `<span class="ag" data-agent="${knownAgent(a)}">${esc(a)}</span>`).join('') || '<span class="ag" data-agent="other">kai</span>'}<span class="spacer"></span><time>${esc(ago(s.startedAt))}</time></span>
      <span class="wc-title">${esc(s.title)}</span>
      <span class="wc-bar">${partsBar(s)}</span>
      <span class="wc-meta"><span>${esc(s.why)}</span><span class="spacer"></span>${files ? `<span>${files} file${files === 1 ? '' : 's'}</span>` : ''}<span>${tok(s.tokens)} tok</span>${s.costUsd ? `<span>$${s.costUsd.toFixed(2)}</span>` : ''}</span>
    </button></li>`;
  }
  function renderBoard() {
    const totalTok = list.reduce((n, s) => n + (s.tokens || 0), 0);
    const f = window.kaizenFuel?.summary();
    $('work-sum').textContent = `${list.length} session${list.length === 1 ? '' : 's'} · ${tok(totalTok)} tokens${f && f.off !== null ? ` · ${f.off}% off Claude this week` : ''}`;
    focus.lane = Math.min(focus.lane, LANES.length - 1);
    const cards = inLane(LANES[focus.lane].id);
    focus.card = Math.max(0, Math.min(focus.card, cards.length - 1));
    $('lanes').innerHTML = LANES.map((l, li) => {
      const ss = inLane(l.id).slice(0, l.id === 'done' ? 25 : 50);
      return `<section class="wlane ${l.id}${focus.lane === li ? ' here' : ''}" aria-label="${l.name}">
        <h3><span class="g">${l.glyph}</span>${l.name}<b>${inLane(l.id).length}</b></h3>
        <ol>${ss.map((s, ci) => card(s, li, ci)).join('') || `<li class="lane-empty">${l.id === 'needs-you' ? 'Nothing waits on you.' : l.id === 'review' ? 'No work to review.' : l.id === 'running' ? 'Idle. Ask Kai for something.' : 'Nothing yet.'}</li>`}</ol>
      </section>`;
    }).join('');
    $('lanes').querySelectorAll('.wcard').forEach((b) => b.addEventListener('click', () => {
      focus = { lane: Number(b.dataset.li), card: Number(b.dataset.ci) };
      if (window.kaizenResult) window.kaizenResult.open(b.dataset.id);
      else openReview(b.dataset.id);
    }));
  }
  function open() {
    K().setView('work');
  }
  document.addEventListener('kz:fuel', () => { if (!$('work').hidden) renderBoard(); });
  document.addEventListener('kz:view', (e) => {
    if (e.detail === 'work') { renderBoard(); load(); }
    schedule();
  });

  // ---------- review pane ----------
  async function openReview(id) {
    const project = K().projectId();
    const s = list.find((x) => x.id === id) ?? await K().api(`/api/sessions/${encodeURIComponent(id)}`).catch(() => undefined);
    if (!s || project !== K().projectId()) return;
    const combined = s.parts.some((p) => p.combine && p.status === 'passed');
    const keepable = s.parts.filter((p) => p.status === 'passed' && !p.combine);
    const withBranch = s.parts.filter((p) => p.branch);
    review = { session: s, part: (combined ? s.parts.find((p) => p.combine) : withBranch[0])?.id, files: [], patch: '', fileIdx: 0, cache: new Map(), combined, picked: new Set(keepable.map((p) => p.id)) };
    renderPane();
    $('review').hidden = false;
    $('review').focus();
    if (review.part) await loadChanges(review.part);
  }
  function closeReview() {
    review = null;
    $('review').hidden = true;
  }
  async function loadChanges(partId) {
    const r = review;
    if (!r) return;
    r.part = partId;
    r.fileIdx = 0;
    if (!r.cache.has(partId)) {
      r.files = null;
      renderPane();
      const q = r.session.kind === 'plan' ? `?part=${encodeURIComponent(partId)}` : '';
      try {
        r.cache.set(partId, await K().api(`/api/sessions/${encodeURIComponent(r.session.id)}/changes${q}`));
      } catch (err) {
        r.cache.set(partId, { error: err.message, files: [], patch: '' });
      }
    }
    if (review !== r) return;
    const c = r.cache.get(partId);
    r.files = c.files;
    r.patch = c.patch;
    r.error = c.error;
    r.cut = c.cut;
    r.split = splitPatch(c.patch);
    renderPane();
  }
  /** One entry per file: its path and its lines with old/new numbers. */
  function splitPatch(patch) {
    const out = new Map();
    let cur = null;
    let o = 0;
    let n = 0;
    for (const line of (patch || '').split('\n')) {
      const d = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      if (d) { cur = []; out.set(d[2], cur); continue; }
      if (!cur) continue;
      const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
      if (h) { o = Number(h[1]); n = Number(h[2]); cur.push({ t: 'h', s: line }); continue; }
      if (!cur.some((x) => x.t === 'h')) continue; // file header lines before the first hunk
      if (line.startsWith('+')) cur.push({ t: 'a', n: n++, s: line.slice(1) });
      else if (line.startsWith('-')) cur.push({ t: 'd', o: o++, s: line.slice(1) });
      else if (line.startsWith(' ')) cur.push({ t: 'c', o: o++, n: n++, s: line.slice(1) });
      else if (line.startsWith('\\')) cur.push({ t: 'h', s: line });
    }
    return out;
  }
  function renderPane() {
    const r = review;
    if (!r) return;
    const s = r.session;
    const lane = LANES.find((l) => l.id === s.lane);
    const canDecide = s.lane === 'review';
    const parts = s.parts.map((p) => {
      const pick = p.status === 'passed' && !p.combine && !r.combined && canDecide;
      return `<li class="rp-part${p.id === r.part ? ' here' : ''}">
        ${pick ? `<input type="checkbox" data-pick="${esc(p.id)}" ${r.picked.has(p.id) ? 'checked' : ''} aria-label="Keep ${esc(p.title)}">` : `<span class="mk ${esc(p.status)}">${MARK[p.status] || '·'}</span>`}
        <button data-part="${esc(p.id)}" ${p.branch ? '' : 'disabled'}><span class="label">${esc(p.title)}</span><small>${p.harness ? `<span class="ag" data-agent="${knownAgent(p.harness)}">${esc(p.harness)}</span>` : ''}${p.combine ? 'combines the parts · ' : ''}${esc(p.status)}${p.files ? ` · ${p.files} files` : ''}${p.tokens ? ` · ${tok(p.tokens)} tok` : ''}</small></button>
      </li>`;
    }).join('');
    const files = r.files === null ? '<li class="muted">Reading the diff…</li>'
      : r.error ? `<li class="muted">${esc(r.error)}</li>`
      : (r.files || []).map((f, i) => `<li><button data-file="${i}" class="${i === r.fileIdx ? 'here' : ''}"><span class="label">${esc(f.path)}</span><span class="add">+${f.add}</span><span class="del">−${f.del}</span></button></li>`).join('') || '<li class="muted">No changes on this branch.</li>';
    const f = (r.files || [])[r.fileIdx];
    const lines = f && r.split ? r.split.get(f.path) || [] : [];
    // A line of a verified part with a branch can take a comment, which goes to that part's agent.
    const cur = s.parts.find((p) => p.id === r.part);
    const fixable = canDecide && cur && cur.status === 'passed' && cur.branch && !cur.combine && cur.harness;
    const noteRow = (i) => r.note?.file === f.path && r.note.i === i
      ? `<tr class="note"><td colspan="3"><form class="rp-note" id="rp-note">
          <textarea id="rp-note-text" rows="3" maxlength="2000" placeholder="What should ${esc(cur.harness)} change here?" aria-label="Fix for line ${esc(lines[i].n)}">${esc(r.note.text || '')}</textarea>
          ${r.note.error ? `<p class="bad-note">${esc(r.note.error)}</p>` : ''}
          <div class="rp-note-act"><button type="submit" class="btn primary" ${r.note.busy ? 'disabled' : ''}>${r.note.busy ? 'Sending…' : `Send to ${esc(cur.harness)}`}</button><button type="button" class="btn" id="rp-note-cancel">Cancel</button><small class="muted">It fixes this on its own branch; the fix joins this part once it passes verify.</small></div>
        </form></td></tr>`
      : '';
    const diff = !f ? '' : `<div class="rp-file"><b>${esc(f.path)}</b><span class="add">+${f.add}</span><span class="del">−${f.del}</span></div>
      <table class="rp-diff"><tbody>${lines.map((l, i) => l.t === 'h'
        ? `<tr class="h"><td></td><td></td><td>${esc(l.s)}</td></tr>`
        : `<tr class="${l.t}${fixable && l.n ? ' fixable' : ''}"${fixable && l.n ? ` data-ln="${i}" title="Comment to send a fix to ${esc(cur.harness)}"` : ''}><td>${l.o ?? ''}</td><td>${l.n ?? ''}</td><td><span class="sg">${l.t === 'a' ? '+' : l.t === 'd' ? '−' : ' '}</span>${esc(l.s)}</td></tr>${noteRow(i)}`).join('')}</tbody></table>
      ${r.cut ? '<p class="muted">The diff was cut at 400 kB.</p>' : ''}`;
    const sent = (r.sent || []).filter((x) => x.part === r.part);
    const picked = r.picked.size;
    const resumeBtn = s.resumable ? `<button class="btn${s.lane === 'review' ? '' : ' primary'}" id="rp-resume" title="Run the parts that did not pass again, from where they got to">Resume <kbd>R</kbd></button>` : '';
    const actions = resumeBtn + (s.lane === 'review'
      ? `<button class="btn primary" id="rp-keep" ${r.combined || picked ? '' : 'disabled'}>Keep ${r.combined || s.kind === 'run' ? 'it' : `${picked} part${picked === 1 ? '' : 's'}`} <kbd>K</kbd></button><button class="btn" id="rp-drop">Drop <kbd>D</kbd></button>`
      : s.lane === 'running' ? `<button class="btn" id="rp-office">Watch in the Office</button>`
      : s.lane === 'needs-you' && !s.resumable ? `<button class="btn primary" id="rp-chat">Answer in chat</button>`
      : '');
    $('review').innerHTML = `<header class="rp-head">
        <div><p class="rp-lane ${s.lane}">${lane.glyph} ${lane.name} · ${esc(s.why)}</p><h2>${esc(s.title)}</h2>
        <p class="muted">${s.kind === 'plan' ? `${s.parts.filter((p) => !p.combine).length} parts` : 'one run'} · ${tok(s.tokens)} tokens${s.costUsd ? ` · $${s.costUsd.toFixed(2)}` : ''} · ${esc(s.id)}</p></div>
        <div class="rp-actions">${actions}<button class="icon-btn" id="rp-close" aria-label="Close review" title="Close (Esc)">✕</button></div>
      </header>
      <div class="rp-body">
        <aside class="rp-side"><h3>Parts</h3><ul>${parts}</ul><h3>Files</h3><ul class="rp-files">${files}</ul></aside>
        <section class="rp-main" tabindex="0" aria-label="Diff">${sent.map((x) => `<p class="rp-sent">${esc(x.text)}</p>`).join('')}${diff || '<p class="muted rp-none">Pick a part with a branch to read its changes.</p>'}</section>
      </div>
      <footer class="rp-keys"><kbd>j</kbd><kbd>k</kbd> file <kbd>[</kbd><kbd>]</kbd> part <kbd>space</kbd> tick part ${canDecide ? '<kbd>K</kbd> keep <kbd>D</kbd> drop ' : ''}${s.resumable ? '<kbd>R</kbd> resume ' : ''}${fixable ? 'click a line to ask for a fix ' : ''}<kbd>esc</kbd> close</footer>`;
    const q = (sel) => $('review').querySelector(sel);
    q('#rp-close').addEventListener('click', closeReview);
    q('#rp-keep')?.addEventListener('click', () => decide(true));
    q('#rp-drop')?.addEventListener('click', () => decide(false));
    q('#rp-office')?.addEventListener('click', () => { closeReview(); K().setView('team'); });
    q('#rp-chat')?.addEventListener('click', () => { closeReview(); K().setView('chat'); });
    q('#rp-resume')?.addEventListener('click', resume);
    $('review').querySelectorAll('[data-ln]').forEach((tr) => tr.addEventListener('click', () => {
      if (window.getSelection()?.toString()) return; // selecting text to copy is not a click on the line
      r.note = { file: f.path, i: Number(tr.dataset.ln), text: r.note?.text || '' };
      renderPane();
      q('#rp-note-text')?.focus();
    }));
    const ta = q('#rp-note-text');
    ta?.addEventListener('input', () => { r.note.text = ta.value; });
    ta?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); r.note = null; renderPane(); }
      else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendFix(); }
    });
    q('#rp-note-cancel')?.addEventListener('click', () => { r.note = null; renderPane(); });
    q('#rp-note')?.addEventListener('submit', (e) => { e.preventDefault(); sendFix(); });
    $('review').querySelectorAll('[data-part]').forEach((b) => b.addEventListener('click', () => loadChanges(b.dataset.part)));
    $('review').querySelectorAll('[data-file]').forEach((b) => b.addEventListener('click', () => { r.fileIdx = Number(b.dataset.file); renderPane(); }));
    $('review').querySelectorAll('[data-pick]').forEach((c) => c.addEventListener('change', () => { c.checked ? r.picked.add(c.dataset.pick) : r.picked.delete(c.dataset.pick); renderPane(); }));
  }
  /** The comment on a diff line goes to the part's agent as a fix on its own branch. */
  async function sendFix() {
    const r = review;
    const n = r?.note;
    if (!n || n.busy || !n.text.trim()) return;
    const s = r.session;
    const p = s.parts.find((x) => x.id === r.part);
    const l = (r.split.get(n.file) || [])[n.i];
    n.busy = true;
    n.error = '';
    renderPane();
    try {
      await K().api(`/api/sessions/${encodeURIComponent(s.id)}/fix`, { method: 'POST', body: JSON.stringify({ part: s.kind === 'plan' ? p.id : undefined, file: n.file, line: l?.n, code: l?.s, text: n.text.trim() }) });
      (r.sent ||= []).push({ part: p.id, text: `Sent to ${p.harness}: "${n.text.trim().slice(0, 140)}" on ${n.file}:${l?.n}. It works on its own branch; reopen this once it passes to see the fix here.` });
      r.cache.delete(p.id); // the part's branch moves when the fix joins it
      r.note = null;
      load();
    } catch (err) {
      n.busy = false;
      n.error = err.message;
    }
    if (review === r) renderPane();
  }
  /** "/resume plan-…" in the chat: the parts that did not pass run again from where they got to. */
  function resume() {
    const s = review?.session;
    if (!s?.resumable) return;
    closeReview();
    K().say(`/resume ${s.id}`);
  }
  async function decide(keep) {
    const r = review;
    if (!r || r.session.lane !== 'review' || r.busy) return;
    const s = r.session;
    const all = s.parts.filter((p) => p.status === 'passed' && !p.combine).length;
    if (keep && !r.combined && s.kind === 'plan' && !r.picked.size) return;
    if (!keep && !confirm(`Drop "${s.title}"? Its branches are deleted.`)) return;
    r.busy = true;
    const only = keep && s.kind === 'plan' && !r.combined && r.picked.size < all ? { parts: [...r.picked] } : null;
    const base = s.kind === 'plan' ? `/api/plans/${encodeURIComponent(s.id)}` : `/api/runs/${encodeURIComponent(s.id)}`;
    try {
      await K().api(base + (keep ? '/keep' : '/drop'), { method: 'POST', ...(only ? { body: JSON.stringify(only) } : {}) });
      celebrate(keep);
      closeReview();
      await load();
    } catch (err) {
      r.busy = false;
      alert(err.message);
    }
  }
  /** A small burst on keep: the one moment of fanfare in the app. */
  function celebrate(keep) {
    if (!keep || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const b = document.createElement('div');
    b.className = 'kept-burst';
    b.setAttribute('aria-hidden', 'true');
    b.innerHTML = '<span>✓ kept</span>' + Array.from({ length: 14 }, (_, i) => `<i class="p${i % 7}"></i>`).join('');
    document.body.append(b);
    setTimeout(() => b.remove(), 1200);
  }

  // ---------- keys ----------
  const typing = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') || document.activeElement?.isContentEditable;
  /** The key as a letter, upper case with Shift, with [ and ] from the key's place on the board when key is empty. */
  const keyOf = (e) => {
    const k = e.key || (e.code === 'BracketRight' ? ']' : e.code === 'BracketLeft' ? '[' : '');
    return k.length === 1 && e.shiftKey ? k.toUpperCase() : k;
  };
  addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || typing()) return;
    const key = keyOf(e);
    if (review) {
      const r = review;
      const files = r.files || [];
      const withBranch = r.session.parts.filter((p) => p.branch);
      const pi = withBranch.findIndex((p) => p.id === r.part);
      const k = key;
      if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); closeReview(); }
      else if (k === 'j' || k === 'k') { if (files.length) { r.fileIdx = (r.fileIdx + (k === 'j' ? 1 : files.length - 1)) % files.length; renderPane(); } }
      else if ((k === ']' || k === '[') && withBranch.length) loadChanges(withBranch[(pi + (k === ']' ? 1 : withBranch.length - 1)) % withBranch.length].id);
      else if (k === ' ' && r.part && !r.combined) {
        e.preventDefault();
        const p = r.session.parts.find((x) => x.id === r.part);
        if (p?.status === 'passed' && !p.combine) { r.picked.has(p.id) ? r.picked.delete(p.id) : r.picked.add(p.id); renderPane(); }
      }
      else if (k === 'K') decide(true);
      else if (k === 'R') resume();
      else if (k === 'D') decide(false);
      else return;
      return;
    }
    if (key === 'W' || (key === 'w' && $('work').hidden)) { e.preventDefault(); open(); return; }
    if ($('work').hidden) return;
    const k = key;
    if (k === 'h' || k === 'ArrowLeft') focus = { lane: (focus.lane + LANES.length - 1) % LANES.length, card: 0 };
    else if (k === 'l' || k === 'ArrowRight') focus = { lane: (focus.lane + 1) % LANES.length, card: 0 };
    else if (k === 'j' || k === 'ArrowDown') focus.card++;
    else if (k === 'k' || k === 'ArrowUp') focus.card = Math.max(0, focus.card - 1);
    else if (k === 'Enter') { const s = inLane(LANES[focus.lane].id)[focus.card]; if (s) { if (window.kaizenResult) window.kaizenResult.open(s.id); else openReview(s.id); } return; }
    else if (k === '?') { $('work-keys').hidden = !$('work-keys').hidden; return; }
    else return;
    e.preventDefault();
    renderBoard();
    $('lanes').querySelector('.wcard.focus')?.scrollIntoView({ block: 'nearest' });
  });

  // First load once the page has its token; app.js boots before us.
  addEventListener('load', () => { load(); schedule(); });
  window.kaizenWork = { load, open, openReview, splitPatch };
})();
