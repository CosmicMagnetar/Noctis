/* Devices: what every machine has free, finding others on this network, and sharing this one. */
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const api = (...a) => window.kaizen.api(...a);
  const esc = (t) => window.kaizen.esc(t);
  const OS = { darwin: 'Mac', win32: 'Windows', linux: 'Linux' };
  let data = null;
  let found = null;
  let finding = false;
  let timer = 0;

  function meter(label, pct, text) {
    return `<div class="d-meter"><span>${esc(label)}</span><progress max="100" value="${Math.max(0, Math.min(100, Math.round(pct)))}" aria-label="${esc(label)} in use"></progress><small>${esc(text)}</small></div>`;
  }
  function machine(name, os, up, r, extra, remove) {
    return `<li class="d-card"><div class="d-head"><span class="status ${up ? 'good' : 'bad'}"></span><b>${esc(name)}</b><small>${esc(OS[os] || os || '')}</small>${remove ? `<button type="button" class="text-btn" data-unlink="${esc(remove)}">Unlink</button>` : ''}</div>
      ${r ? meter('CPU', r.cpuPct, `${r.cpuPct}% of ${r.cores} cores`) + meter('Memory', 100 * (1 - r.freeGb / r.memGb), `${r.freeGb} of ${r.memGb} GB free`) + (r.gpu ? `<p class="note">${esc(r.gpu)}</p>` : '') : `<p class="note">${up ? 'Its Ellery is older and does not report what it has free.' : 'Not answering. It may be asleep or on another network.'}</p>`}
      ${extra ? `<p class="note">${esc(extra)}</p>` : ''}</li>`;
  }
  function render() {
    const b = $('devices-body');
    if (!data) { b.innerHTML = '<p class="note">Looking at your machines…</p>'; return; }
    const s = data.share;
    const left = s.expires ? Math.max(0, Math.round((s.expires - Date.now()) / 1000)) : 0;
    b.innerHTML = `
      <section><h3>Your pool</h3><ul class="d-grid">${machine('This computer', data.self.platform, true, data.self.resources)}${data.nodes.map((n) => machine(n.name, n.platform, n.up, n.resources, [n.harnesses.length ? 'Agents: ' + n.harnesses.join(', ') : '', n.models.length ? 'Models: ' + n.models.join(', ') : '', n.paired ? 'Paired on this network' : ''].filter(Boolean).join(' · '), n.name)).join('')}</ul>
      <p class="note">When this computer is busy, Kai sends parts to the machine with the most room. Results are checked here before you keep them.</p></section>
      <section><h3>Add a machine, no cable</h3>
        <p class="note">On the other computer (Mac, Windows or Linux, same Wi-Fi or network), open Ellery and press Share, or run <code>kaizen share</code>. Then find it here and type its code.</p>
        <button type="button" class="btn" data-find ${finding ? 'disabled' : ''}>${finding ? 'Looking…' : 'Find machines'}</button>
        ${found ? (found.length ? `<ul class="d-found">${found.map((f, i) => `<li><form data-pair="${i}"><b>${esc(f.name)}</b><small>${esc(OS[f.platform] || f.platform)} · ${esc(f.host)}</small>${f.linked ? '<span class="pill passed">linked</span>' : f.pairing ? `<input name="code" required maxlength="13" autocomplete="off" spellcheck="false" placeholder="Code" aria-label="Code shown on ${esc(f.name)}"><button class="btn primary">Pair</button>` : '<span class="note">press Share on it to show a code</span>'}</form></li>`).join('')}</ul>` : '<p class="note">None found. Check both are on the same network and that the other one is sharing.</p>') : ''}
        <p class="form-error" id="devices-error" role="alert"></p></section>
      <section><h3>Share this computer</h3>
        ${s.on ? `<p class="d-code" aria-label="Pairing code">${s.code ? esc(s.code) : 'No code showing'}</p><p class="note">${s.code ? `One use, ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left. ` : ''}Encrypted on your network, port ${s.port}.</p><div class="d-row"><button type="button" class="btn" data-share="on">New code</button><button type="button" class="btn" data-share="off">Stop sharing</button></div>`
          : '<p class="note">Let your other Ellery run parts here. A machine you pair can run agents on this computer with the logins they already have.</p><button type="button" class="btn primary" data-share="on">Share this computer</button>'}
        ${s.hubs.length ? `<ul class="d-hubs">${s.hubs.map((h) => `<li><b>${esc(h.name)}</b><small>since ${esc(new Date(h.at).toLocaleDateString())}</small><button type="button" class="text-btn" data-revoke="${esc(h.id)}">Remove</button></li>`).join('')}</ul>` : ''}</section>`;
  }
  async function load() {
    try {
      const d = await api('/api/pool');
      const typing = $('devices-body').contains(document.activeElement) && document.activeElement.matches('input');
      data = d;
      if (!typing) render();
    } catch (err) { if (err.message !== 'auth') $('devices-body').innerHTML = `<p class="note">${esc(err.message)}</p>`; }
  }
  function fail(err) { const e = $('devices-error'); if (e && err.message !== 'auth') e.textContent = err.message; }
  const slug = (n) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'machine';

  $('link-node').addEventListener('click', () => {
    render();
    $('devices-sheet').showModal();
    load();
    clearInterval(timer);
    timer = setInterval(() => { if (!document.hidden) load(); }, 4000);
  });
  $('devices-sheet').addEventListener('close', () => { clearInterval(timer); found = null; });
  $('devices-url').addEventListener('click', () => { $('devices-sheet').close(); $('node-error').textContent = ''; $('node-sheet').showModal(); });
  $('devices-body').addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    try {
      if ('find' in t.dataset) {
        finding = true;
        render();
        try { found = await api('/api/pool/find', { method: 'POST', body: '{}' }); } finally { finding = false; }
        render();
      } else if (t.dataset.share) { await api('/api/pool/share', { method: 'POST', body: JSON.stringify({ on: t.dataset.share === 'on' }) }); await load(); }
      else if (t.dataset.revoke || t.dataset.unlink) {
        // Two presses: the first asks.
        if (!t.dataset.sure) { t.dataset.sure = '1'; t.textContent = 'Press again'; return; }
        await api(t.dataset.revoke ? `/api/pool/hubs/${t.dataset.revoke}` : `/api/nodes/${t.dataset.unlink}`, { method: 'DELETE' });
        await load();
        window.kaizen.loadNodes();
      }
    } catch (err) { fail(err); }
  });
  $('devices-body').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = found?.[Number(e.target.dataset.pair)];
    if (!f) return;
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try {
      const taken = new Set(data.nodes.map((n) => n.name));
      let name = slug(f.name);
      for (let i = 2; taken.has(name); i++) name = `${slug(f.name).slice(0, 27)}-${i}`;
      await api('/api/pool/pair', { method: 'POST', body: JSON.stringify({ id: f.id, host: f.host, port: f.port, code: new FormData(e.target).get('code'), name }) });
      found = null;
      document.activeElement?.blur();
      await load();
      window.kaizen.loadNodes();
    } catch (err) { btn.disabled = false; fail(err); }
  });
})();
