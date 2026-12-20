/* The whiteboard: how Kai, you and the agents talk, drawn as a diagram instead of a scene.
   Two drawings of the same conversation (the plan's feed in app.js):
   - Map: who talks to whom. Lines thicken with every message and a dot runs along a line
     the moment someone speaks. Click a person or a line to read what was said.
   - Timeline: a sequence diagram, one row per message, oldest at the top.
   With no plan running, the person can open a worked example.
   No inline styles (the content policy forbids them): colours come from classes in map.css. */
'use strict';
(() => {
  const T = () => window.kaizenTeam;
  const $ = (id) => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const KINDS = { assign: 'Hands over work', ask: 'Asks', answer: 'Answers', forge: 'Builds an agent', review: 'Reviews', bad: 'Problem', info: 'Update' };
  const kindOf = (m) => (KINDS[m.kind] ? m.kind : 'info');
  const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const cut = (t, n) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

  // A plan as the example shows it: the same shape app.js builds from a real one.
  const EXAMPLE = (() => {
    const parts = new Map([
      ['p1', { id: 'p1', title: 'Design the sign-up page', harness: 'claude' }],
      ['p2', { id: 'p2', title: 'Members table in Supabase', harness: 'codex' }],
      ['p3', { id: 'p3', title: 'Welcome email', harness: 'other', forged: 'an email writer' }],
    ]);
    const say = (from, to, kind, text, note) => ({ from, to, kind, text, note });
    const feed = [
      say('you', 'kai', 'assign', 'Build a sign-up page for my club'),
      say('kai', 'you', 'ask', 'Who signs up: members, guests, or both?'),
      say('you', 'kai', 'answer', 'Members only'),
      say('kai', 'p1', 'assign', 'Take "Design the sign-up page"'),
      say('kai', 'p2', 'assign', 'Take "Members table in Supabase"'),
      say('kai', 'p3', 'forge', 'No agent here writes emails. Built a makeshift one.'),
      say('p2', 'kai', 'ask', 'Should emails be unique?'),
      say('kai', 'p2', 'answer', 'Yes, one account per email', 'Kai answered for you'),
      say('p1', 'kai', 'answer', 'Done. Noctis ran the tests: passed.'),
      say('kai', 'p1', 'review', 'A second agent from another company checked it: approved.'),
      say('p3', 'kai', 'answer', 'Done. Draft is waiting for your approval.'),
      say('kai', 'you', 'answer', '3 of 3 parts verified. Keep or drop?'),
    ];
    return { example: true, text: 'Example: a sign-up page for a club', parts, feed };
  })();

  let mode = localStorage.getItem('ellery.team.show') || 'office';
  let showExample = false;
  let pick = null; // { node } or { edge: 'a>b' }
  let lastLen = 0;
  let lastActivityHtml = '';
  let lastNoteHtml = '';
  let built = false;

  function current() {
    const p = T()?.plan();
    return p || (showExample ? EXAMPLE : null);
  }
  function nameOf(plan, id) {
    if (id === 'kai') return 'Kai';
    if (id === 'you') return 'You';
    if (id === 'team') return 'Everyone';
    const p = plan.parts.get(id);
    if (!p) return id;
    if (plan.example) return { claude: 'Claude', codex: 'Codex' }[p.harness] || 'Makeshift agent';
    return T()?.agentName(p.harness, p.node) || p.harness;
  }
  // "team" means every part: one message, one line to each.
  function expand(plan, m) {
    const ids = [...plan.parts.keys()];
    if (m.to === 'team') return ids.map((to) => ({ ...m, to }));
    if (m.from === 'team') return ids.map((from) => ({ ...m, from }));
    return [m];
  }

  function build() {
    const team = $('team');
    if (!team || built) return Boolean(team);
    built = true;
    team.querySelector('.team-show')?.addEventListener('click', (e) => {
      const button = e.target.closest('[data-show]');
      if (button) show(button.dataset.show);
    });
    const board = document.createElement('div');
    board.className = 'board-wrap';
    board.id = 'board-wrap';
    board.innerHTML = `<div class="wb" id="wb">
        <div class="wb-note" id="wb-note"></div>
        <div class="wb-canvas" id="wb-canvas"></div>
        <ul class="wb-legend" id="wb-legend" aria-label="What the lines mean">${Object.entries(KINDS).map(([k, l]) => `<li class="k-${k}"><i></i>${l}</li>`).join('')}</ul>
      </div>
      <aside class="wb-said" id="wb-said" aria-live="polite"></aside>`;
    team.querySelector('.office')?.after(board);
    board.addEventListener('click', onClick);
    board.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-node],[data-edge]')) { e.preventDefault(); onClick(e); } });
    // Draw again whenever the board changes size, including the first time it becomes visible.
    let w0 = 0;
    new ResizeObserver(() => { const w = $('wb-canvas').clientWidth; if (mode !== 'office' && Math.abs(w - w0) > 2) { w0 = w; render(); } }).observe($('wb-canvas'));
    return true;
  }

  function show(m) {
    mode = ['office', 'map', 'timeline'].includes(m) ? m : 'office';
    localStorage.setItem('ellery.team.show', mode);
    if (!build()) return;
    $('team').dataset.show = mode;
    for (const b of document.querySelectorAll('.team-show button')) b.setAttribute('aria-pressed', String(b.dataset.show === mode));
    if (mode === 'office') window.kaizenOffice?.render();
    else render();
  }

  function onClick(e) {
    if (e.target.closest('[data-example]')) {
      showExample = true;
      render();
      $('wb-canvas').querySelector('[data-node]')?.focus({ preventScroll: true });
      return;
    }
    const n = e.target.closest('[data-node]');
    const ed = e.target.closest('[data-edge]');
    const close = e.target.closest('[data-unpick]');
    if (e.target.closest('[data-hide-example]')) {
      showExample = false;
      pick = null;
      render();
      $('wb-canvas').querySelector('[data-example]')?.focus({ preventScroll: true });
      return;
    }
    if (close) pick = null;
    else if (n) pick = pick?.node === n.dataset.node ? null : { node: n.dataset.node };
    else if (ed) pick = pick?.edge === ed.dataset.edge ? null : { edge: ed.dataset.edge };
    else return;
    render();
  }

  // ---------- the map ----------
  function layout(plan, w, h) {
    const ids = [...plan.parts.keys()];
    const pos = new Map();
    const narrow = w < 640;
    if (narrow) {
      // Phones: you and Kai side by side on top, the agents in rows underneath.
      pos.set('you', { x: w * 0.22, y: 50 });
      pos.set('kai', { x: w * 0.7, y: 50 });
      const cols = Math.min(3, ids.length || 1);
      ids.forEach((id, i) => pos.set(id, { x: (w / cols) * ((i % cols) + 0.5), y: 230 + Math.floor(i / cols) * 130 }));
    } else {
      pos.set('you', { x: w * 0.12, y: h / 2 });
      pos.set('kai', { x: w * 0.42, y: h / 2 });
      const n = ids.length;
      const top = 70;
      const span = h - top - 110;
      ids.forEach((id, i) => {
        const t = n === 1 ? 0.5 : i / (n - 1);
        const bow = Math.sin(t * Math.PI) * w * 0.06; // a gentle arc, the middle one furthest out
        pos.set(id, { x: w * 0.78 + bow, y: top + span * t });
      });
    }
    return pos;
  }
  function edges(plan) {
    const map = new Map();
    plan.feed.forEach((m0, i) => {
      for (const m of expand(plan, m0)) {
        if (m.from === m.to) continue;
        const key = `${m.from}>${m.to}`;
        const e = map.get(key) || { key, from: m.from, to: m.to, said: [], kinds: {} };
        e.said.push({ ...m, i });
        e.kinds[kindOf(m)] = (e.kinds[kindOf(m)] || 0) + 1;
        map.set(key, e);
      }
    });
    return [...map.values()];
  }
  function curve(a, b) {
    // The bend is to the left of travel, so the two directions of a pair sit side by side.
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const bend = Math.min(46, len * 0.18);
    const cx = mx - (dy / len) * bend;
    const cy = my + (dx / len) * bend;
    // Stop short of the circles so arrowheads show.
    const r = 30;
    const s = step(a, { x: cx, y: cy }, r);
    const t = step(b, { x: cx, y: cy }, r + 6);
    return { d: `M${s.x.toFixed(1)},${s.y.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${t.x.toFixed(1)},${t.y.toFixed(1)}`, mid: { x: (s.x + 2 * cx + t.x) / 4, y: (s.y + 2 * cy + t.y) / 4 } };
  }
  function step(from, toward, d) {
    const dx = toward.x - from.x;
    const dy = toward.y - from.y;
    const l = Math.hypot(dx, dy) || 1;
    return { x: from.x + (dx / l) * d, y: from.y + (dy / l) * d };
  }
  function lastKind(e) { return kindOf(e.said[e.said.length - 1]); }
  function face(ch, plan, id, r) {
    if (ch === 'kai') return `<g clip-path="url(#wb-clip-${r})"><svg x="${-r}" y="${-r}" width="${2 * r}" height="${2 * r}" viewBox="22 22 340 340"><image href="/studio/kai-face.webp" width="1152" height="768"/></svg></g><circle class="rim" r="${r}"/>`;
    const portrait = window.kaizenFace?.portrait;
    if (!portrait) return `<text class="ini" dy="${r > 20 ? 6 : 5}">${esc(nameOf(plan, id).slice(0, 1))}</text>`;
    return `<g clip-path="url(#wb-clip-${r})"><image href="${portrait(ch)}" x="${-r}" y="${-r}" width="${2 * r}" height="${2 * r}"/></g><circle class="rim" r="${r}"/>`;
  }
  const clips = (...rs) => rs.map((r) => `<clipPath id="wb-clip-${r}"><circle r="${r - 1.5}"/></clipPath>`).join('');

  function drawMap(plan) {
    const box = $('wb-canvas');
    const w = Math.max(320, box.clientWidth);
    const h = w < 640 ? 180 + Math.ceil(plan.parts.size / 3) * 130 : Math.max(420, box.clientHeight);
    const pos = layout(plan, w, h);
    const es = edges(plan);
    const lit = (e) => !pick || (pick.node ? e.from === pick.node || e.to === pick.node : pick.edge === e.key);
    const connected = new Set(es.filter(lit).flatMap((e) => [e.from, e.to]));
    const markers = Object.keys(KINDS).map((k) => `<marker id="wb-arrow-${k}" class="k-${k}" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1,1 L9,5 L1,9 z"/></marker>`).join('');
    const lines = es.map((e) => {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      if (!a || !b) return '';
      const k = lastKind(e);
      const wgt = Math.min(7, 1.6 + e.said.length * 0.7).toFixed(1);
      const { d, mid } = curve(a, b);
      const label = `${nameOf(plan, e.from)} to ${nameOf(plan, e.to)}: ${e.said.length} message${e.said.length > 1 ? 's' : ''}`;
      return `<g class="wb-edge k-${k}${lit(e) ? '' : ' dim'}${pick?.edge === e.key ? ' on' : ''}" data-edge="${esc(e.key)}" tabindex="0" role="button" aria-pressed="${pick?.edge === e.key}" aria-label="${esc(label)}">
        <path class="hit" d="${d}"/><path class="ln" d="${d}" stroke-width="${wgt}" marker-end="url(#wb-arrow-${k})"/>
        ${e.said.length > 1 ? `<text class="count" x="${mid.x.toFixed(1)}" y="${(mid.y + 4).toFixed(1)}">${e.said.length}</text>` : ''}
        <title>${esc(label)}</title></g>`;
    }).join('');
    const nodes = [...pos.entries()].map(([id, p]) => {
      const part = plan.parts.get(id);
      const role = id === 'kai' ? 'manager' : id === 'you' ? 'sets the goal' : part?.forged ? `built for this: ${part.forged}` : part?.title || '';
      const st = part?.status || '';
      const ch = id === 'kai' || id === 'you' ? id : part?.forged ? 'forged' : part?.harness || 'other';
      const on = !pick || pick.node === id || connected.has(id);
      const busy = es.some((e) => e.from === id || e.to === id);
      return `<g class="wb-node c-${esc(ch)} s-${esc(st)}${on ? '' : ' dim'}${pick?.node === id ? ' on' : ''}${busy ? '' : ' quiet'}" data-node="${esc(id)}" transform="translate(${p.x.toFixed(1)},${p.y.toFixed(1)})" tabindex="0" role="button" aria-pressed="${pick?.node === id}" aria-label="${esc(nameOf(plan, id))}, ${esc(role)}">
        <circle r="28"/>${face(ch, plan, id, 28)}
        ${st === 'running' ? '<circle class="ring" r="34"/>' : ''}
        <text class="nm" dy="48">${esc(cut(nameOf(plan, id), w < 640 ? 16 : 22))}</text>
        <text class="rl" dy="65">${esc(cut(role, w < 640 ? 18 : 30))}</text></g>`;
    }).join('');
    box.innerHTML = `<svg class="wb-svg${w < 640 ? '' : ' map'}" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Who talks to whom"><defs>${markers}${clips(28)}</defs><g class="edges">${lines}</g><g class="nodes">${nodes}</g><g class="pulses" id="wb-pulses"></g></svg>`;
  }

  // ---------- the timeline ----------
  function drawTimeline(plan) {
    const box = $('wb-canvas');
    const lanes = ['you', 'kai', ...plan.parts.keys()];
    const w = Math.max(lanes.length * 120, box.clientWidth);
    const gap = w / lanes.length;
    const x = (id) => gap * (lanes.indexOf(id) + 0.5);
    const rows = plan.feed.flatMap((m, i) => expand(plan, m).map((e) => ({ ...e, i }))).filter((m) => lanes.includes(m.from) && lanes.includes(m.to) && m.from !== m.to);
    const shown = pick?.node ? rows.filter((m) => m.from === pick.node || m.to === pick.node) : pick?.edge ? rows.filter((m) => `${m.from}>${m.to}` === pick.edge) : rows;
    const top = 74;
    const rh = 46;
    const h = top + Math.max(1, shown.length) * rh + 24;
    const heads = lanes.map((id) => {
      const part = plan.parts.get(id);
      const ch = id === 'kai' || id === 'you' ? id : part?.forged ? 'forged' : part?.harness || 'other';
      return `<g class="wb-node c-${esc(ch)} lane-head${pick?.node === id ? ' on' : ''}" data-node="${esc(id)}" transform="translate(${x(id).toFixed(1)},30)" tabindex="0" role="button" aria-label="${esc(nameOf(plan, id))}">
        <circle r="18"/>${face(ch, plan, id, 18)}<text class="nm" dy="36">${esc(cut(nameOf(plan, id), Math.max(8, Math.floor(gap / 8))))}</text>
        <title>${esc(part?.title || nameOf(plan, id))}</title></g>
        <line class="lane" x1="${x(id).toFixed(1)}" y1="${top}" x2="${x(id).toFixed(1)}" y2="${h - 10}"/>`;
    }).join('');
    const arrows = shown.map((m, r) => {
      const y = top + r * rh + 30;
      const a = x(m.from);
      const b = x(m.to);
      const k = kindOf(m);
      const dir = b > a ? 1 : -1;
      const room = Math.max(14, Math.floor((Math.max(Math.abs(b - a), gap * 1.7) - 16) / 6.6));
      const lx = Math.min(a, b) + 8;
      return `<g class="wb-edge row k-${k}" data-edge="${esc(`${m.from}>${m.to}`)}" tabindex="0" role="button" aria-label="${esc(`${nameOf(plan, m.from)} to ${nameOf(plan, m.to)}: ${m.text}`)}">
        <line class="ln" x1="${(a + dir * 6).toFixed(1)}" y1="${y}" x2="${(b - dir * 8).toFixed(1)}" y2="${y}" marker-end="url(#wb-arrow-${k})"/>
        <text class="say" x="${lx.toFixed(1)}" y="${y - 8}">${esc(cut(m.text, room))}</text>
        <title>${esc(`${nameOf(plan, m.from)} to ${nameOf(plan, m.to)}: ${m.text}${m.note ? ` (${m.note})` : ''}`)}</title></g>`;
    }).join('');
    const markers = Object.keys(KINDS).map((k) => `<marker id="wb-arrow-${k}" class="k-${k}" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1,1 L9,5 L1,9 z"/></marker>`).join('');
    box.innerHTML = `<svg class="wb-svg timeline" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Every message in order"><defs>${markers}${clips(18)}</defs>${heads}${arrows || `<text class="say" x="${w / 2}" y="${top + 30}" text-anchor="middle">Nothing said yet.</text>`}</svg>`;
  }

  // ---------- what was said ----------
  function drawSaid(plan) {
    const said = plan.feed.map((m, i) => ({ ...m, i }));
    let list = said;
    let title = 'Recent activity';
    if (pick?.node) {
      list = said.filter((m) => m.from === pick.node || m.to === pick.node || m.to === 'team');
      title = `${nameOf(plan, pick.node)}${pick.node !== 'kai' && pick.node !== 'you' && plan.parts.get(pick.node) ? ` · ${plan.parts.get(pick.node).title}` : ''}`;
    } else if (pick?.edge) {
      const [f, t] = pick.edge.split('>');
      list = said.filter((m) => expand(plan, m).some((e) => e.from === f && e.to === t));
      title = `${nameOf(plan, f)} to ${nameOf(plan, t)}`;
    }
    const rows = list.slice(-8).reverse().map((m) => {
      const stamp = typeof m.t === 'number' && Number.isFinite(m.t)
        ? `<time datetime="${new Date(m.t).toISOString()}">${esc(timeFormat.format(m.t))}</time>` : '';
      return `<li class="k-${kindOf(m)}">
        <div class="wb-event-head"><span class="who">${esc(nameOf(plan, m.from))} <span class="arrow">→</span> ${esc(nameOf(plan, m.to))}</span>${stamp}</div>
        <span class="what">${esc(KINDS[kindOf(m)])}</span>
        <p>${esc(m.text)}${m.note ? ` <em>(${esc(m.note)})</em>` : ''}</p></li>`;
    }).join('');
    const output = $('wb-said');
    const resetFocused = output.contains(document.activeElement) && document.activeElement.hasAttribute('data-unpick');
    const content = `<header><b>${esc(title)}</b>${pick ? '<button class="btn ghost small" data-unpick="1">Show all</button>' : ''}</header><ol>${rows || '<li class="empty">No messages for this selection yet.</li>'}</ol>`;
    if (content !== lastActivityHtml) {
      lastActivityHtml = content;
      output.innerHTML = content;
      if (resetFocused) (output.querySelector('[data-unpick]') || $('wb-canvas').querySelector('[data-node]'))?.focus({ preventScroll: true });
    }
    const status = plan.example ? 'Example plan' : plan.done ? 'Plan recorded' : 'Live plan';
    const modeTitle = mode === 'timeline' ? 'Message timeline' : 'Agent connections';
    const note = `<div><h3>${modeTitle}</h3><p>${plan.feed.length} ${plan.feed.length === 1 ? 'message' : 'messages'}. Select an agent or connection to inspect it.</p></div>
      <span class="wb-mode${!plan.example && !plan.done ? ' is-live' : ''}">${status}</span>
      ${plan.example ? '<button class="btn ghost small" data-hide-example>Close example</button>' : ''}`;
    if (note !== lastNoteHtml) {
      lastNoteHtml = note;
      $('wb-note').innerHTML = note;
    }
  }

  function render() {
    if (!built || mode === 'office') return;
    const plan = current();
    $('wb-legend')?.toggleAttribute('hidden', !plan);
    if (!plan) {
      $('wb-note').innerHTML = `<h3>${mode === 'timeline' ? 'Message timeline' : 'Agent connections'}</h3>`;
      $('wb-canvas').innerHTML = '<div class="wb-empty"><p>Start a plan to see your agents’ activity.</p><button class="btn" type="button" data-example>Show example</button></div>';
      $('wb-said').innerHTML = '';
      lastActivityHtml = '';
      lastNoteHtml = '';
      lastLen = 0;
      pick = null;
      return;
    }
    if (pick?.node && !(pick.node === 'you' || pick.node === 'kai' || plan.parts.has(pick.node))) pick = null;
    const focus = document.activeElement;
    const canvas = $('wb-canvas');
    const selector = canvas.contains(focus) && (focus.dataset.node
      ? `[data-node="${CSS.escape(focus.dataset.node)}"]`
      : focus.dataset.edge ? `[data-edge="${CSS.escape(focus.dataset.edge)}"]` : '');
    if (mode === 'timeline') drawTimeline(plan);
    else drawMap(plan);
    if (selector) canvas.querySelector(selector)?.focus({ preventScroll: true });
    drawSaid(plan);
    lastLen = plan.feed.length;
  }

  // A dot runs along the line the moment someone speaks.
  function say(m) {
    if (!built || mode !== 'map') return;
    const plan = current();
    if (!plan || plan.example) return;
    if (plan.feed.length !== lastLen) render();
    if (reduce.matches) return;
    const layer = $('wb-pulses');
    if (!layer) return;
    for (const e of expand(plan, m)) {
      const path = document.querySelector(`.wb-edge[data-edge="${CSS.escape(`${e.from}>${e.to}`)}"] .ln`);
      if (!path) continue;
      const dot = document.createElementNS(NS, 'circle');
      dot.setAttribute('r', '6');
      dot.setAttribute('class', `pulse k-${kindOf(e)}`);
      layer.append(dot);
      const len = path.getTotalLength();
      const t0 = performance.now();
      const run = (t) => {
        const f = Math.min(1, (t - t0) / 900);
        const pt = path.getPointAtLength(len * (1 - Math.pow(1 - f, 3)));
        dot.setAttribute('cx', pt.x.toFixed(1));
        dot.setAttribute('cy', pt.y.toFixed(1));
        if (f < 1) requestAnimationFrame(run); else dot.remove();
      };
      requestAnimationFrame(run);
    }
  }

  window.kaizenMap = { render, say, show, mode: () => mode, edges: (p) => edges(p || current() || EXAMPLE), example: EXAMPLE };
  const start = () => { if (build()) show(mode); };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', start); else start();
})();
