const agents = [
  ['codex', 'Codex'],
  ['opencode', 'OpenCode'],
  ['hermes', 'Hermes'],
].map(([id, name]) => ({ id, name, installed: true }));

// The public demo renders a sample room without connecting to a workspace or agent.
window.kaizenTeam = {
  api: async () => ({}),
  agents: async () => agents,
  plan: () => null,
};
await import('./office3d.js');
const status = document.querySelector('#o-renderer-status');
new MutationObserver(() => {
  if (status.textContent === 'Classic office · 3D unavailable') {
    status.textContent = '3D Office requires WebGL.';
  }
}).observe(status, { childList: true });
