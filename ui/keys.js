/* How much the chat shows, and every key in one sheet.
   Summary hides how Kai decided, the run details and the meta line; Verbose opens every fold.
   Press v (outside a text box) to cycle, or ⌘/ (Ctrl+/) for the sheet of every key. */
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const MODES = ['summary', 'normal', 'verbose'];
  const store = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* blocked */ } } };
  let detail = MODES.includes(store.get('kz:detail', 'normal')) ? store.get('kz:detail', 'normal') : 'normal';

  function openAll(root) {
    if (detail === 'verbose') root.querySelectorAll?.('details:not([open])').forEach((d) => { d.open = true; });
  }
  function setDetail(m) {
    detail = m;
    document.body.dataset.detail = m;
    store.set('kz:detail', m);
    document.querySelectorAll('#detail-pick button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.detail === m));
    openAll($('msgs') || document);
  }
  function pick() {
    const hint = $('hint');
    if (!hint || $('detail-pick')) return;
    hint.insertAdjacentHTML('afterend', `<div class="detail-pick" id="detail-pick" role="group" aria-label="How much the chat shows">${MODES.map((m) => `<button type="button" data-detail="${m}" aria-pressed="${m === detail}" title="${m === 'summary' ? 'Just the answers' : m === 'verbose' ? 'Every step, unfolded' : 'Answers and steps'} (v cycles)">${m[0].toUpperCase() + m.slice(1)}</button>`).join('')}<button type="button" class="keys-btn" id="keys-open" title="Every key (⌘/)">⌘/</button></div>`);
    $('detail-pick').addEventListener('click', (e) => {
      const b = e.target.closest('[data-detail]');
      if (b) setDetail(b.dataset.detail);
      if (e.target.closest('#keys-open')) sheet();
    });
  }

  const KEYS = [
    ['Anywhere', [['⌘K or /', 'Jump to the message box'], ['⌘/', 'This sheet'], ['W', 'Work board'], ['v', 'Chat: summary, normal, verbose'], ['Esc', 'Close a panel or drawer']]],
    ['Message box', [['Enter', 'Send'], ['Shift+Enter', 'New line'], ['↑', 'Last message again'], ['Tab', 'Move to the next control']]],
    ['Work board', [['h  l', 'Lane left, right'], ['j  k', 'Card down, up'], ['Enter', 'Review the card'], ['?', 'Key hints']]],
    ['Review pane', [['j  k', 'Next, previous file'], ['[  ]', 'Previous, next part'], ['Space', 'Tick a part to keep'], ['K', 'Keep'], ['D', 'Drop'], ['R', 'Resume a stopped plan'], ['Click a line', 'Ask its agent for a fix']]],
    ['Agents and skills', [['/', 'Filter skills']]],
  ];
  function sheet() {
    let d = $('keys-sheet');
    if (!d) {
      d = document.createElement('dialog');
      d.id = 'keys-sheet';
      d.className = 'keys-sheet';
      d.innerHTML = `<header><h2>Keys</h2><button class="icon-btn" data-close aria-label="Close">✕</button></header><div class="ks-grid">${KEYS.map(([group, rows]) => `<section><h3>${group}</h3><dl>${rows.map(([k, what]) => `<div><dt>${k.split('  ').map((x) => `<kbd>${x}</kbd>`).join(' ')}</dt><dd>${what}</dd></div>`).join('')}</dl></section>`).join('')}</div>`;
      d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
      document.body.append(d);
    }
    if (d.open) d.close(); else d.showModal();
  }

  const typing = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') || document.activeElement?.isContentEditable;
  addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && (e.key === '/' || e.code === 'Slash')) { e.preventDefault(); sheet(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey || typing() || document.querySelector('dialog[open]')) return;
    if (e.key === 'v' && !$('chat')?.hidden) { e.preventDefault(); setDetail(MODES[(MODES.indexOf(detail) + 1) % MODES.length]); }
  });
  addEventListener('load', () => {
    pick();
    setDetail(detail);
    const msgs = $('msgs');
    if (msgs) new MutationObserver((list) => { if (detail === 'verbose') for (const m of list) m.addedNodes.forEach((n) => n.nodeType === 1 && openAll(n)); }).observe(msgs, { childList: true, subtree: true });
  });
  window.kaizenKeys = { sheet, setDetail };
})();
