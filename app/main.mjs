// Noctis for Mac, Windows and Linux: the Noctis server running inside a native window, with a
// menu-bar / tray Kai and a global shortcut to talk to Kai from anywhere.
// Everything stays on this machine: the server listens on 127.0.0.1 with a random port and token.
import { app, BrowserWindow, dialog, globalShortcut, Menu, nativeImage, nativeTheme, session, shell, Tray } from 'electron';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const here = import.meta.dirname;
const kaizen = (p) => join(here, 'kaizen', 'dist', 'src', p);
const { startServer } = await import(kaizen('daemon/server.js'));
const { prepareFolder } = await import(kaizen('core/open-folder.js'));
const { DOWNLOADS_URL, isNewer, latestVersion, shouldTell, updateCheckDue } = await import(kaizen('core/updates.js'));

// Apps opened from Finder get a minimal PATH, so `claude`, `codex` and `git` from Homebrew,
// nvm or ~/.local would be invisible. Borrow the PATH your login shell would have.
function adoptShellPath() {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return;
  try {
    const shellBin = process.env.SHELL || '/bin/zsh';
    const out = execFileSync(shellBin, ['-ilc', 'printf "__KZ__%s__KZ__" "$PATH"'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = out.match(/__KZ__(.*)__KZ__/s);
    if (m && m[1]) process.env.PATH = m[1];
  } catch {
    process.env.PATH = ['/opt/homebrew/bin', '/usr/local/bin', `${process.env.HOME}/.local/bin`, process.env.PATH].filter(Boolean).join(':');
  }
}

// Test runs and second profiles keep their settings apart from your everyday app.
if (process.env.KAIZEN_USER_DATA) app.setPath('userData', process.env.KAIZEN_USER_DATA);
else {
  const previousProfile = join(app.getPath('appData'), 'Ellery');
  if (!existsSync(app.getPath('userData')) && existsSync(previousProfile)) app.setPath('userData', previousProfile);
}
const settingsFile = () => join(app.getPath('userData'), 'settings.json');
const loadSettings = () => {
  try {
    return JSON.parse(readFileSync(settingsFile(), 'utf8'));
  } catch {
    return { recent: [] };
  }
};
const saveSettings = (s) => writeFileSync(settingsFile(), JSON.stringify(s, null, 2));

let win;
let server;
let currentRepo;
let tray;
let quitting = false;
const voiceCalls = process.env.NOCTIS_EXPERIMENTAL_CALLS === '1';
const TALK_KEY = 'CommandOrControl+Shift+K';
const isMac = process.platform === 'darwin';

async function chooseProject() {
  const r = await dialog.showOpenDialog(win ?? undefined, {
    title: 'Open a project',
    message: 'Choose the folder of one project. It can be any folder, even an empty one.',
    buttonLabel: 'Open',
    properties: ['openDirectory'],
  });
  return r.canceled ? undefined : r.filePaths[0];
}

/** Check a folder and, if needed and agreed, save its first version. The project's root, or undefined. */
const prepare = (folder) => prepareFolder(folder, {
  ask: async ({ message, detail, buttons }) => {
    const options = { type: 'question', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true };
    return (win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)).response;
  },
  choose: chooseProject,
  getGit: async () => {
    if (isMac) execFile('/usr/bin/xcode-select', ['--install'], () => {}); // Fails when Apple's window is already open.
    else await shell.openExternal('https://git-scm.com/downloads');
  },
});

async function openProject(folder) {
  const repo = await prepare(folder);
  if (!repo) return false;
  if (server) await server.close();
  server = await startServer({ repo, port: 0, host: '127.0.0.1' });
  currentRepo = repo;
  const s = loadSettings();
  s.last = repo;
  s.recent = [repo, ...(s.recent ?? []).filter((r) => r !== repo)].slice(0, 8);
  saveSettings(s);
  buildMenu();
  win.setTitle(`Noctis — ${basename(repo)}`);
  await win.loadURL(`${server.url}/?app=${isMac ? 'mac' : '1'}#token=${encodeURIComponent(server.token)}`);
  return true;
}

/** Add another repository to the open window's project list (switch to it in the sidebar). */
async function addProject() {
  const chosen = await chooseProject();
  const folder = chosen && server && (await prepare(chosen));
  if (!folder || !server) return;
  const res = await fetch(`${server.url}/api/projects`, { method: 'POST', headers: { authorization: `Bearer ${server.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ path: folder }) });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    await dialog.showMessageBox(win, { type: 'warning', message: 'Could not add that folder.', detail: j.error ?? res.statusText });
    return;
  }
  await win.webContents.executeJavaScript('window.kaizenProjectsChanged && window.kaizenProjectsChanged()');
}

const rememberUpdate = (changes) => {
  const s = loadSettings();
  saveSettings({ ...s, updates: { ...s.updates, ...changes } });
};
const updateSource = () => (app.isPackaged ? undefined : process.env.NOCTIS_UPDATE_URL); // A stand-in for trying the notice from source.

/** Look for a newer version. By itself it speaks up once per version; when the person asked, it always answers. */
async function checkForUpdates(asked) {
  const current = app.getVersion();
  if (!asked && !updateCheckDue(loadSettings().updates ?? {})) return;
  const show = (options) => (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
  let latest;
  try {
    latest = await latestVersion(fetch, updateSource());
  } catch {
    if (asked) await show({ type: 'warning', message: 'Could not check for updates.', detail: 'Check your internet connection and try again.' });
    return;
  }
  rememberUpdate({ checkedAt: Date.now() });
  if (asked ? !isNewer(latest, current) : !shouldTell(latest, current, loadSettings().updates ?? {})) {
    if (asked) await show({ type: 'info', message: 'Noctis is up to date.', detail: `You have version ${current}.` });
    return;
  }
  rememberUpdate({ told: latest });
  const { response } = await show({
    type: 'info',
    message: `Noctis ${latest} is available.`,
    detail: `You have ${current}. "Get it" opens the download page. Install the new version over this one; your projects and settings stay.`,
    buttons: ['Get it', 'Later'], defaultId: 0, cancelId: 1, noLink: true,
  });
  if (response === 0) await shell.openExternal(DOWNLOADS_URL);
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** The global shortcut and the tray: bring Kai up and start listening. */
async function talkToKai() {
  showWindow();
  await win?.webContents.executeJavaScript('window.kaizenTalk && window.kaizenTalk()').catch(() => {});
}

function buildTray() {
  const icon = nativeImage.createFromPath(join(here, 'build', 'icon.png')).resize({ width: isMac ? 18 : 22, height: isMac ? 18 : 22 });
  tray = new Tray(icon);
  tray.setToolTip('Noctis');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show Noctis', click: showWindow },
    ...(voiceCalls ? [{ label: 'Talk to Kai', accelerator: TALK_KEY, click: talkToKai }] : []),
    { type: 'separator' },
    { label: 'Quit Noctis', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', () => (win?.isVisible() && win.isFocused() ? win.hide() : showWindow()));
}

function buildMenu() {
  const settings = loadSettings();
  const recent = (settings.recent ?? []).filter(existsSync);
  const updates = [
    { label: 'Check for Updates…', click: () => void checkForUpdates(true) },
    { label: 'Check Automatically', type: 'checkbox', checked: settings.updates?.auto !== false, click: (item) => rememberUpdate({ auto: item.checked }) },
  ];
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: async () => { const f = await chooseProject(); if (f) await openProject(f); } },
        { label: 'Add Project to Sidebar…', accelerator: 'CmdOrCtrl+Shift+O', enabled: Boolean(server), click: addProject },
        ...(voiceCalls ? [{ label: 'Talk to Kai', accelerator: TALK_KEY, click: talkToKai }] : []),
        { label: 'Open Recent', submenu: recent.length ? recent.map((r) => ({ label: r, click: () => openProject(r) })) : [{ label: 'No recent projects', enabled: false }] },
        { type: 'separator' },
        { label: isMac ? 'Reveal Project in Finder' : 'Show Project Folder', enabled: Boolean(currentRepo), click: () => currentRepo && shell.openPath(currentRepo) },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
    { role: 'help', submenu: updates },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createWindow() {
  win = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 420,
    minHeight: 560,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#121316' : '#f7f6f3',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    autoHideMenuBar: !isMac,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.once('ready-to-show', () => win.show());
  // Closing the window keeps Noctis in the menu bar / tray, so the shortcut and notifications still work.
  win.on('close', (e) => {
    if (!quitting && tray) {
      e.preventDefault();
      win.hide();
    }
  });
  // Voice: only the local Noctis page may use the microphone; every other permission is refused.
  const local = (u) => Boolean(server && typeof u === 'string' && u.startsWith(server.url));
  session.defaultSession.setPermissionRequestHandler((wc, permission, done, details) => {
    done(permission === 'media' && (details.mediaTypes ?? []).every((t) => t === 'audio') && local(wc.getURL()));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin) => permission === 'media' && local(origin));
  // The window only ever shows the local Noctis page; links open in your browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (server && !url.startsWith(server.url)) {
      e.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });

  const last = process.env.KAIZEN_REPO || loadSettings().last;
  if (last && existsSync(last) && (await openProject(last))) return;
  await win.loadURL(`data:text/html,${encodeURIComponent(welcome())}`);
  win.show();
  const f = await chooseProject();
  if (f) await openProject(f);
}

function welcome() {
  const dark = nativeTheme.shouldUseDarkColors;
  const [bg, fg, muted, accent] = dark ? ['#121316', '#e7e7e4', '#a0a1a7', '#7d9bff'] : ['#f7f6f3', '#1c1c1a', '#66645f', '#3563e9'];
  return `<!doctype html><meta charset="utf-8"><body style="margin:0;height:100vh;display:grid;place-items:center;background:${bg};color:${fg};font:16px -apple-system,'Segoe UI',system-ui;-webkit-app-region:drag">
  <div style="text-align:center"><h1 style="color:${accent};margin:0 0 8px;font-weight:650">Noctis</h1><p style="color:${muted}">Choose a folder to work in: File → Open Project… (${isMac ? '⌘O' : 'Ctrl+O'}). Any folder is fine, even an empty one.</p></div></body>`;
}

const single = app.requestSingleInstanceLock();
if (!single) app.quit();
else {
  app.on('second-instance', showWindow);
  app.whenReady().then(async () => {
    adoptShellPath();
    buildMenu();
    try {
      buildTray();
    } catch {
      tray = undefined; // some Linux desktops have no tray; the window works the same
    }
    if (voiceCalls && !globalShortcut.register(TALK_KEY, talkToKai)) console.warn(`Noctis: ${TALK_KEY} is taken by another app.`);
    await createWindow();
    void checkForUpdates(false);
    setInterval(() => void checkForUpdates(false), 60 * 60_000).unref?.(); // The app can stay open for weeks; at most one check a day is made.
    // Self-check used by the build script: capture the window and quit.
    if (process.env.KAIZEN_APP_SNAPSHOT) {
      setTimeout(async () => {
        const img = await win.webContents.capturePage();
        writeFileSync(process.env.KAIZEN_APP_SNAPSHOT, img.toPNG());
        app.quit();
      }, Number(process.env.KAIZEN_APP_SNAPSHOT_DELAY || 4000));
    }
  });
  app.on('window-all-closed', () => { if (!tray) app.quit(); });
  app.on('activate', () => (win ? showWindow() : createWindow()));
  app.on('before-quit', (e) => {
    quitting = true;
    if (!server) return;
    // Stop a live agent first, or it would go on changing files with nobody watching.
    e.preventDefault();
    const closing = server.close();
    server = undefined;
    void Promise.race([closing, new Promise((ok) => setTimeout(ok, 5000))]).catch(() => {}).then(() => app.quit());
  });
  app.on('will-quit', () => globalShortcut.unregisterAll());
}
