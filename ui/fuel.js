/* Fuel: how much of each agent's usage limit is left, when it comes back, and what Noctis saved.
   A block at the top of the plan column, read from /api/fuel every 30 seconds. "Off Claude" is the
   share of the last 7 days' tokens that other agents spent, so it never came out of Claude's limits. */
'use strict';
(() => {
  const K = () => window.kaizen;
  const $ = (id) => document.getElementById(id);
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const tok = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n || 0));
  const CELLS = 10;
  const NAMES = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', hermes: 'Hermes', gemini: 'Gemini', aider: 'Aider', goose: 'Goose', qwen: 'Qwen' };
  const known = (h) => (['claude', 'codex', 'opencode', 'hermes', 'gemini', 'aider', 'goose'].includes(h) ? h : 'other');

  let gauges = [];
  let timer = 0;

  const at = (ms) => (ms ? new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
  function row(g) {
    const pct = g.state === 'out' ? 100 : Math.round(g.usedPct ?? 0);
    const on = g.state === 'unknown' ? 0 : Math.max(g.usedPct || g.state === 'out' ? 1 : 0, Math.round((pct / 100) * CELLS));
    const right = g.state === 'out' ? `back ${at(g.resetsAt)}` : g.state === 'unknown' ? '–' : `${pct}%${g.resetsAt && g.state === 'low' ? ` · ${at(g.resetsAt)}` : ''}`;
    const title = [g.reason, g.resetsAt ? `resets ${at(g.resetsAt)}` : '', `5h: ${tok(g.spent5h?.tokens)} tok`, `7d: ${tok(g.spent7d?.tokens)} tok`].filter(Boolean).join(' · ');
    return `<li class="fu-row" data-state="${esc(g.state)}" title="${esc(title)}">
      <span class="ag" data-agent="${known(g.harness)}">${esc(NAMES[g.harness] || g.harness)}</span>
      <span class="fu-cells" role="meter" aria-label="${esc(g.harness)} usage" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">${Array.from({ length: CELLS }, (_, i) => `<i${i < on ? ' class="on"' : ''}></i>`).join('')}</span>
      <span class="fu-right">${esc(right)}</span>
    </li>`;
  }
  /** The last 7 days across every agent: tokens, dollars, and the share not spent on Claude. */
  function summary() {
    const total = gauges.reduce((n, g) => n + (g.spent7d?.tokens || 0), 0);
    const claude = gauges.find((g) => g.harness === 'claude')?.spent7d?.tokens || 0;
    const usd = gauges.reduce((n, g) => n + (g.spent7d?.costUsd || 0), 0);
    return { total, off: total ? Math.round(((total - claude) / total) * 100) : null, usd };
  }
  function render() {
    const el = $('fuel-list');
    if (!el) return;
    const order = { out: 0, low: 1, ok: 2, unknown: 3 };
    const list = [...gauges].sort((a, b) => (order[a.state] ?? 4) - (order[b.state] ?? 4) || (b.usedPct ?? 0) - (a.usedPct ?? 0));
    el.innerHTML = list.map(row).join('') || '<li class="muted">No agents found.</li>';
    const s = summary();
    $('fuel-sum').innerHTML = s.total
      ? `<b>${tok(s.total)}</b> tok · 7d${s.off !== null ? ` · <b class="off">${s.off}%</b> off Claude` : ''}${s.usd ? ` · $${s.usd.toFixed(2)}` : ''}`
      : 'nothing spent in 7 days';
    document.dispatchEvent(new CustomEvent('kz:fuel', { detail: s }));
  }
  async function load() {
    try {
      gauges = await K().api('/api/fuel');
      render();
    } catch (err) { if (err.message !== 'auth') console.warn('fuel', err); }
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(async () => { if (!document.hidden) await load(); schedule(); }, 30_000);
  }
  addEventListener('load', () => { load(); schedule(); });
  window.kaizenFuel = { load, summary };
})();
document.getElementById('fuel-refresh')?.addEventListener('click', () => window.kaizenFuel.load());
