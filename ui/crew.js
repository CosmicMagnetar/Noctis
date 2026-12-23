/* Agents and skills: every coding agent on this machine with its sign-in and fuel, a switch to take
   it off the team (and the model providers too), and every skill with which agents can see it.
   Claude Code reads ~/.claude/skills; Codex, OpenCode and the rest read ~/.agents/skills. "Share"
   links a skill into the folder that lacks it, after the same safety scan as an install. */
'use strict';
(() => {
  const K = () => window.kaizen;
  const $ = (id) => document.getElementById(id);
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const FACES = new Set(['claude', 'codex', 'opencode', 'hermes', 'gemini', 'aider', 'goose', 'qwen']);
  const CLOSED = ['claude', 'codex', 'anthropic', 'openai', 'google', 'gemini'];
  const PROVIDER_NAMES = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', openrouter: 'OpenRouter', qwen: 'Qwen', ornith: 'Ornith', omniroute: 'OmniRoute', custom: 'Custom server' };

  let clis = [];
  let settings = { exclude: [], excluded: [], switchable: { agents: [], providers: [] } };
  let skills = [];
  // What Claude Code and Codex already have: skills, commands, prompts, subagents and MCP servers.
  let found = { skills: [], mcp: [] };
  let filter = 'all';
  let query = '';
  let note = '';

  async function load() {
    const api = K().api;
    const [d, s, k, f] = await Promise.all([api('/api/doctor').catch(() => null), api('/api/settings').catch(() => null), api('/api/skills').catch(() => []), api('/api/skills/found').catch(() => null)]);
    if (f) found = f;
    if (d) clis = d.clis || [];
    if (s) settings = s;
    skills = k || [];
    render();
  }
  const off = (id) => (settings.excluded || []).includes(id);

  // ---------- agents ----------
  function agentCard(c) {
    const isOff = off(c.id);
    const auth = c.auth?.state === 'signed-in' ? ['good', c.auth.method || 'signed in'] : c.auth?.state === 'signed-out' ? ['bad', 'not signed in'] : ['', 'sign-in unknown'];
    const saved = (settings.exclude || []).includes(c.id) || ((settings.exclude || []).includes('closed') && CLOSED.includes(c.id));
    return `<li class="crew-card${isOff ? ' off' : ''}">
      <span class="face crew-face" data-agent-art="${esc(c.id)}" data-char="${FACES.has(c.id) ? c.id : 'other'}" aria-hidden="true"></span>
      <div class="crew-who"><b>${esc(c.name)}</b><small>${esc(c.version || '')}</small>
        <span class="crew-auth"><span class="status ${auth[0]}"></span>${esc(auth[1])}</span>
        ${window.kaizenTeam?.fuelBar?.(c.id) || ''}</div>
      <label class="switch" title="${isOff && !saved ? 'Switched off for this repo or by ELLERY_EXCLUDE' : isOff ? 'Switch back on' : 'Take it off the team'}">
        <input type="checkbox" role="switch" data-agent="${esc(c.id)}" ${isOff ? '' : 'checked'} ${isOff && !saved ? 'disabled' : ''} aria-label="${esc(c.name)} on the team"><span></span>
      </label>
    </li>`;
  }
  async function saveExclude(list) {
    try {
      settings = await K().api('/api/settings', { method: 'POST', body: JSON.stringify({ exclude: [...new Set(list)] }) });
      render();
    } catch (err) { flash(err.message); }
  }
  function toggle(id, on) {
    let list = [...(settings.exclude || [])];
    if (on) {
      list = list.filter((x) => x !== id);
      // Turning one closed agent back on while "closed" is set: expand the preset minus that one.
      if (list.includes('closed') && CLOSED.includes(id)) list = [...list.filter((x) => x !== 'closed'), ...CLOSED.filter((x) => x !== id)];
    } else list.push(id);
    saveExclude(list);
  }

  // ---------- skills ----------
  const shared = (s) => s.in.claude && s.in.agents;
  function visible() {
    const q = query.toLowerCase();
    return skills.filter((s) => (!q || s.name.includes(q) || s.description.toLowerCase().includes(q))
      && (filter === 'all' || (filter === 'claude' && s.in.claude && !s.in.agents) || (filter === 'others' && s.in.agents && !s.in.claude) || (filter === 'shared' && shared(s)) || (filter === 'problems' && s.problems.length)));
  }
  function skillRow(s) {
    const share = !shared(s) ? `<button class="btn sm" data-share="${esc(s.name)}" title="Link it into ${s.in.claude ? '~/.agents/skills' : '~/.claude/skills'}">Share with ${s.in.claude ? 'others' : 'Claude'}</button>` : '';
    return `<tr>
      <td><code>${esc(s.name)}</code>${s.problems.length ? `<small class="bad" title="${esc(s.problems.join('\n'))}">✗ ${s.problems.length} problem${s.problems.length > 1 ? 's' : ''}</small>` : ''}${s.note ? `<small class="muted">${esc(s.note)}</small>` : ''}</td>
      <td class="desc">${esc(s.description)}</td>
      <td><span class="see${s.in.claude ? ' on' : ''}" title="Claude Code">Claude</span><span class="see${s.in.agents ? ' on' : ''}" title="Codex, OpenCode and other agents">Others</span></td>
      <td>${share}</td>
    </tr>`;
  }
  async function share(body) {
    try {
      const r = await K().api('/api/skills/share', { method: 'POST', body: JSON.stringify(body) });
      const list = Array.isArray(r) ? r : [r];
      const risky = list.filter((x) => x.status === 'risky');
      const linked = list.filter((x) => x.status === 'linked').length;
      note = [linked && `Shared ${linked} skill${linked > 1 ? 's' : ''}.`, ...list.filter((x) => x.status === 'blocked').map((x) => `${x.name}: a different folder of that name is already there, so it was left alone.`)].filter(Boolean).join(' ');
      if (risky.length === 1 && !body.all) {
        const x = risky[0];
        if (confirm(`The safety scan flagged ${x.name}:\n\n${x.findings.join('\n')}\n\nShare it anyway? Read the skill first if you have not.`)) return share({ name: x.name, force: true });
      } else if (risky.length) note += ` ${risky.length} flagged by the safety scan and left alone: ${risky.map((x) => x.name).join(', ')}. Share each one by hand after reading it.`;
      skills = await K().api('/api/skills');
      render();
    } catch (err) { flash(err.message); }
  }

  // ---------- page ----------
  function render() {
    const page = $('crew');
    if (!page || page.hidden) return;
    const installed = clis.filter((c) => c.installed);
    const missing = clis.filter((c) => !c.installed);
    const onCount = installed.filter((c) => !off(c.id)).length;
    const nShared = skills.filter(shared).length;
    const lacking = skills.filter((s) => !shared(s)).length;
    const providers = settings.switchable?.providers || [];
    const openOnly = (settings.exclude || []).includes('closed');
    const counts = { all: skills.length, claude: skills.filter((s) => s.in.claude && !s.in.agents).length, others: skills.filter((s) => s.in.agents && !s.in.claude).length, shared: nShared, problems: skills.filter((s) => s.problems.length).length };
    const rows = visible();
    page.innerHTML = `<div class="crew-head">
        <div><h2>Agents and skills</h2><p class="muted mono">${onCount} of ${installed.length} agents on the team · ${skills.length} skills, ${nShared} shared by every agent</p></div>
        <div class="crew-tools"><button type="button" class="btn" id="crew-plugins">Plugins</button><label class="switch wide" title="No Claude, Codex or Gemini, and no Anthropic, OpenAI or Google models"><input type="checkbox" role="switch" id="crew-open" ${openOnly ? 'checked' : ''}><span></span>Open-source only</label></div>
      </div>
      <ul class="crew-grid">${installed.map(agentCard).join('') || '<li class="muted">No agents found. Install a compatible harness, then reopen Noctis.</li>'}</ul>
      <p class="muted"><a href="/launch#install-agents" target="_blank" rel="noopener">Install or connect a harness</a></p>
      ${missing.length ? `<p class="muted crew-missing">Not installed: ${missing.map((c) => esc(c.name)).join(' · ')}</p>` : ''}
      ${providers.length ? `<h3 class="crew-h3">Model providers Kai may use</h3><div class="chips">${providers.map((p) => `<button class="chip" data-provider="${esc(p)}" aria-pressed="${off(p)}" title="${off(p) ? 'Switched off: click to use it again' : 'Click to switch it off'}">${esc(PROVIDER_NAMES[p] || p)}</button>`).join('')}</div>` : ''}
      <div class="crew-skills-head">
        <h3 class="crew-h3">Skills</h3>
        <input id="crew-q" type="search" placeholder="Filter skills  ( / )" value="${esc(query)}" aria-label="Filter skills">
        ${lacking ? `<button class="btn primary sm" id="crew-share-all">Share all ${lacking} with every agent</button>` : '<span class="muted mono">every skill reaches every agent</span>'}
      </div>
      <div class="chips">${Object.entries({ all: 'All', claude: 'Claude only', others: 'Others only', shared: 'Shared', problems: 'Problems' }).map(([k, l]) => `<button class="chip${filter === k ? ' here' : ''}" data-filter="${k}">${l} <b>${counts[k]}</b></button>`).join('')}</div>
      ${note ? `<p class="crew-note" role="status">${esc(note)}</p>` : ''}
      ${skills.length > 20 ? '<p class="muted crew-warn">Past about 20 skills, agents pick the wrong one more often. Keep the ones you use.</p>' : ''}
      <table class="crew-skills"><thead><tr><th>Skill</th><th>Use it when</th><th>Seen by</th><th></th></tr></thead>
      <tbody>${rows.map(skillRow).join('') || '<tr><td colspan="4" class="muted">No skills match.</td></tr>'}</tbody></table>
      ${foundSection()}`;
    page.querySelectorAll('[data-run]').forEach((b) => b.addEventListener('click', () => K().compose?.('/' + b.dataset.run + ' ')));
    page.querySelectorAll('[data-agent]').forEach((c) => c.addEventListener('change', () => toggle(c.dataset.agent, c.checked)));
    page.querySelectorAll('[data-provider]').forEach((b) => b.addEventListener('click', () => toggle(b.dataset.provider, off(b.dataset.provider))));
    $('crew-plugins').addEventListener('click', () => { void K().openPlugins(); });
    $('crew-open').addEventListener('change', (e) => saveExclude(e.target.checked ? [...(settings.exclude || []), 'closed'] : (settings.exclude || []).filter((x) => x !== 'closed' && !CLOSED.includes(x))));
    page.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => { filter = b.dataset.filter; render(); }));
    page.querySelectorAll('[data-share]').forEach((b) => b.addEventListener('click', () => share({ name: b.dataset.share })));
    $('crew-share-all')?.addEventListener('click', () => { if (confirm(`Link ${lacking} skills so Claude and the other agents all see them? Skills the safety scan flags are left alone.`)) share({ all: true }); });
    const q = $('crew-q');
    q.addEventListener('input', () => { query = q.value; const pos = q.selectionStart; render(); const n = $('crew-q'); n.focus(); n.setSelectionRange(pos, pos); });
  }
  /** Claude Code and Codex skills, commands and prompts, each runnable from the chat as /name. */
  function foundSection() {
    const q = query.trim().toLowerCase();
    const list = found.skills.filter((s) => !q || `${s.name} ${s.description} ${s.source}`.toLowerCase().includes(q));
    if (!found.skills.length && !found.mcp.length) return '';
    const row = (s) => `<tr><td class="mono">/${esc(s.name)}</td><td>${esc(s.kind)}</td><td class="muted">${esc(s.source)}</td><td>${esc(s.description)}</td>
      <td>${s.kind === 'agent' ? '' : `<button class="btn sm" data-run="${esc(s.name)}" title="Type /${esc(s.name)} in the chat">Run</button>`}</td></tr>`;
    const server = (m) => `<span class="chip" title="${esc(m.unsafe ? `Not passed to other agents: ${m.unsafe}` : `Passed to agents that lack it when a part needs it${m.envNames.length ? `; needs ${m.envNames.join(', ')} in Noctis's environment` : ''}`)}">${esc(m.name)} <small class="muted">${esc(m.source)}${m.unsafe ? ' · kept' : ''}</small></span>`;
    return `<div class="crew-skills-head"><h3 class="crew-h3">From Claude Code and Codex</h3><span class="muted mono">${found.skills.length} skills and commands · ${found.mcp.length} MCP servers · type / in the chat to run one</span></div>
      <table class="crew-skills"><thead><tr><th>Command</th><th>Kind</th><th>From</th><th>Use it when</th><th></th></tr></thead>
      <tbody>${list.map(row).join('') || '<tr><td colspan="5" class="muted">None match.</td></tr>'}</tbody></table>
      ${found.mcp.length ? `<h3 class="crew-h3">MCP servers</h3><div class="chips">${found.mcp.map(server).join('')}</div>` : ''}`;
  }
  function flash(msg) { note = msg; render(); }

  document.addEventListener('kz:view', (e) => { if (e.detail === 'agents') { render(); load(); } });
  addEventListener('keydown', (e) => {
    if (e.key === '/' && !$('crew')?.hidden && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) { e.preventDefault(); e.stopImmediatePropagation(); $('crew-q')?.focus(); }
  }, true);
  window.kaizenCrew = { load };
})();
