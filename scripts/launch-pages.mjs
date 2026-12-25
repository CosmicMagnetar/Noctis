const repo = 'https://github.com/CosmicMagnetar/Noctis';
const installer = `curl -fsSL ${repo}/releases/latest/download/install.sh | bash`;
const links = [['app', 'App'], ['workflow', 'How it works'], ['install', 'Install'], ['contribute', 'Contribute']];

const pages = {
  app: {
    title: 'A workspace for Chat and Work',
    intro: 'Open a Git project, talk to Kai, and review what your agents changed. The desktop app and browser workspace share the same Noctis host.',
    body: `<figure class="workspace app-walkthrough">
        <figcaption><span>3D Office</span><span>Interactive demo</span></figcaption>
        <iframe class="office-demo" src="office-demo.html" title="Interactive Noctis 3D Office" loading="lazy"></iframe>
      </figure>
      <section class="section"><h2>Choose how you work</h2><div class="steps">
      <article><h3>Chat</h3><p>Ask questions and think through an approach with Kai.</p></article>
      <article><h3>Work</h3><p>Assign repository work, follow the plan, and inspect the diff and checks before keeping it.</p></article>
      <article><h3>Office and phone</h3><p>Watch agent activity in Office, Map, or Timeline. Pair a phone through a reachable Noctis host to use Inbox away from your desk.</p></article>
      </div></section><a class="button primary" href="install.html">See installation options</a>`,
  },
  workflow: {
    title: 'From a request to a reviewed change',
    intro: 'Start with an outcome and tell Noctis how to check it. You decide which changes to keep.',
    body: `<section class="section"><ol class="guide-steps">
      <li><h2>Open a project</h2><p>Start Noctis in a Git checkout. In the terminal, use <code>/chat</code> for questions or <code>/work</code> for a coding task.</p></li>
      <li><h2>Connect an agent</h2><p>Use <code>noctis setup</code> for connection checks. Choose one existing harness or model to start.</p></li>
      <li><h2>Follow the work</h2><p>Watch the plan and checks in Work. If a provider is unavailable, review the handoff or use your saved switching preference.</p></li>
      <li><h2>Review and keep</h2><p>Read the diff and verification results. Keep merges the changes you approve.</p></li>
      </ol></section>`,
  },
  install: {
    title: 'Install Noctis',
    intro: 'The public standalone CLI preview is available for Apple silicon Macs. It includes the runtime.',
    body: `<section class="section"><h2>Terminal on Apple silicon</h2><div class="quickstart"><pre id="install-command"><code>${installer}</code></pre>
      <button type="button" class="button copy-command" hidden>Copy command</button><span id="copy-status" role="status"></span></div>
      <p>After installing, open Noctis with <code>noctis</code>. If your shell cannot find it, open <code>~/.local/bin/noctis</code>.</p>
      <a class="button" href="${repo}/releases/latest">Downloads and checksums</a></section>
      <section class="section"><h2>Desktop and browser</h2><p><a href="https://noctis-launch.vercel.app/install.html#downloads">Download the desktop app</a> for Mac, Windows or Linux. To open the browser workspace from a working CLI installation, run <code>noctis serve</code> and open the local address it prints.</p></section>
      <section class="section"><h2>Pair a phone</h2><p>Open <strong>Phone</strong> on the computer and scan its QR code. Your phone needs a route to the Noctis workspace. Home-screen installation and notifications require HTTPS.</p></section>`,
  },
  contribute: {
    title: 'Contribute to Noctis',
    intro: 'The Noctis GitHub repository is where the source, issues, pull requests, and releases live.',
    body: `<section class="section"><h2>Build from source</h2><p>Use Git and Node.js 22.5 or later.</p><div class="quickstart"><pre><code>git clone ${repo}.git
cd Noctis
npm ci
npm test
node dist/src/cli/main.js</code></pre></div></section>
      <section class="section"><h2>Make a change</h2><p>Fork the repository, open a focused branch, and describe what changed and how you tested it in a pull request. The test fixtures work without signing in to a provider.</p>
      <div class="actions"><a class="button primary" href="${repo}">Open source repository</a><a class="button" href="${repo}/blob/main/CONTRIBUTING.md">Contribution guide</a><a class="button" href="${repo}/issues">Issues</a></div></section>`,
  },
};

export function launchPages() {
  return Object.fromEntries(Object.entries(pages).map(([slug, page]) => [`${slug}.html`, `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${page.title} · Noctis</title><link rel="icon" href="icons/noctis.svg"><link rel="stylesheet" href="launch.css"><script src="launch.js" defer></script></head>
<body><a class="skip" href="#content">Skip to content</a><header class="bar"><a class="brand" href="index.html"><img src="icons/noctis.svg" width="36" height="36" alt="">Noctis</a>
<nav aria-label="Main">${links.map(([id, label]) => `<a href="${id}.html"${id === slug ? ' aria-current="page"' : ''}>${label}</a>`).join('')}<a href="${repo}">GitHub</a></nav></header>
<main id="content" class="guide"><header class="guide-heading"><h1>${page.title}</h1><p>${page.intro}</p></header>${page.body}</main>
<footer><span>Noctis by CosmicMagnetar</span><a href="${repo}">GitHub</a></footer></body></html>`]));
}
