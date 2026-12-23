#!/usr/bin/env node
/**
 * `kaizen device`: a stdio MCP server a node gives its agent for a device job. Reads (screenshot,
 * list apps and windows, read a file the person named) run at once. Acts (open an app, type, click,
 * run a Shortcut or an allowlisted PowerShell command) are sorted exactly as the gate sorts tools,
 * and become drafts the person approves, unless this device's own device.json trusts that app.
 * Configured by KAIZEN_DEVICE (JSON, see DeviceServerConfig). No dependencies.
 */
import { appendFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { McpSpec } from '../adapters/types.js';
import { classifyTool } from '../core/connectors.js';
import { saveDraft, summarizeCall } from '../core/drafts.js';
import type { McpTool } from '../core/mcpclient.js';
import { scanApps, type DeviceConfig } from '../node/abilities.js';
import { ACT_NOTE } from './gate.js';

import { inspectAbleton } from './ableton.js';

type Rpc = { jsonrpc: '2.0'; id?: number | string; method?: string; params?: any };
type Args = Record<string, unknown>;

export interface DeviceServerConfig {
  /** This device's name, shown on drafts ("device@mac"). */
  node: string;
  platform: NodeJS.Platform;
  trustedApps?: string[];
  powershell?: string[];
  /** Files the person named for this part: the only ones read_file may read. */
  files?: string[];
  draftsDir: string;
  planId?: string;
  subtaskId?: string;
  title?: string;
  /** Tests and dry runs: write each action's commands to this file instead of running them. */
  record?: string;
  /** Overrides the app folders list_apps scans (tests). */
  appDirs?: string[];
  ableton?: boolean;
}

/** Cmdlets run_powershell may start with. Every run is still an act: drafted unless trusted. */
export const POWERSHELL_ALLOW = ['Get-Process', 'Get-ChildItem', 'Get-Item', 'Get-Content', 'Get-Date', 'Get-Service', 'Test-Path', 'Get-Clipboard', 'Set-Clipboard', 'Start-Process'];

const str = { type: 'string' } as const;
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required });

/** The tools this platform offers. Read tools carry readOnlyHint, so classifyTool sorts them like the gate would. */
export function deviceTools(platform: NodeJS.Platform, ableton = false): McpTool[] {
  const read = { readOnlyHint: true, destructiveHint: false };
  const act = { readOnlyHint: false };
  const tools: McpTool[] = [
    { name: 'screenshot', description: 'Take a screenshot of the whole screen (PNG).', inputSchema: obj({}), annotations: read },
    { name: 'list_apps', description: 'List installed apps by name.', inputSchema: obj({}), annotations: read },
    { name: 'list_windows', description: 'List open apps and windows.', inputSchema: obj({}), annotations: read },
    { name: 'read_file', description: 'Read a text file the person named for this job.', inputSchema: obj({ path: str }, ['path']), annotations: read },
    { name: 'open_app', description: 'Open an app, optionally with a file.', inputSchema: obj({ app: str, file: str }, ['app']), annotations: act },
    { name: 'type_text', description: 'Bring an app to the front and type text into it.', inputSchema: obj({ app: str, text: str }, ['app', 'text']), annotations: act },
    { name: 'click', description: 'Bring an app to the front and click at screen coordinates.', inputSchema: obj({ app: str, x: { type: 'number' }, y: { type: 'number' } }, ['app', 'x', 'y']), annotations: act },
  ];
  if (ableton) tools.push({
    name: 'ableton_session',
    description: 'Read tempo, time signature, and playback state from the local AbletonOSC control surface.',
    inputSchema: obj({}),
    annotations: read,
  });
  if (platform === 'darwin') tools.push({ name: 'run_shortcut', description: 'Run a macOS Shortcut by name, optionally with an input file.', inputSchema: obj({ name: str, input: str }, ['name']), annotations: act });
  if (platform === 'win32') tools.push({ name: 'run_powershell', description: `Run one allowlisted PowerShell command (${POWERSHELL_ALLOW.join(', ')}…). No pipes, no ; or &, no variables.`, inputSchema: obj({ command: str }, ['command']), annotations: act });
  return tools;
}

export interface Cmd {
  file: string;
  args: string[];
}

/** AppleScript string literal, with newlines as `return`. */
export function asString(s: string): string {
  return s.split(/\r?\n/).map((l) => `"${l.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(' & return & ');
}

/** PowerShell single-quoted literal: nothing inside is expanded. */
export function psString(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

/** SendKeys treats + ^ % ~ ( ) { } [ ] as commands: brace them. Newlines become Enter. */
export function sendKeysText(s: string): string {
  return s.replace(/[+^%~(){}[\]]/g, (c) => `{${c}}`).replace(/\r?\n/g, '{ENTER}');
}

/** powershell.exe with the script as -EncodedCommand (UTF-16LE base64): no quoting through cmd.exe. */
export function powershell(script: string): Cmd {
  return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')] };
}

/** The script inside an EncodedCommand, for tests and logs. */
export function decodePowershell(cmd: Cmd): string {
  return Buffer.from(cmd.args[cmd.args.length - 1]!, 'base64').toString('utf16le');
}

/** One cmdlet from the allowlist, with plain arguments: no pipes, chaining, redirection, variables or subexpressions. */
export function powershellAllowed(command: string, extra: string[] = []): boolean {
  const c = command.trim();
  if (!c || c.length > 1000 || /[;|&<>`$(){}\r\n]/.test(c)) return false;
  const cmdlet = c.match(/^([A-Za-z]+-[A-Za-z]+)(\s|$)/)?.[1]?.toLowerCase();
  return Boolean(cmdlet && [...POWERSHELL_ALLOW, ...extra].some((x) => x.toLowerCase() === cmdlet));
}

const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() && v.length <= max ? v : undefined);
const coord = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 20000 ? Math.round(v) : undefined);

/**
 * The exact commands one action runs on a platform. Pure, so every platform's commands are tested
 * on any machine. Returns an error string for bad arguments or an unsupported platform.
 */
export function deviceCommand(tool: string, args: Args, platform: NodeJS.Platform, opts: { shot?: string; powershell?: string[] } = {}): Cmd[] | string {
  const app = text(args.app, 200);
  const mac = platform === 'darwin';
  const win = platform === 'win32';
  if (!mac && !win) return `${tool} is not supported on ${platform} yet (macOS and Windows only).`;
  switch (tool) {
    case 'screenshot': {
      const shot = opts.shot ?? 'screen.png';
      if (mac) return [{ file: 'screencapture', args: ['-x', '-t', 'png', shot] }];
      return [powershell([
        'Add-Type -AssemblyName System.Windows.Forms,System.Drawing',
        '$b = [System.Windows.Forms.SystemInformation]::VirtualScreen',
        '$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height',
        '$g = [System.Drawing.Graphics]::FromImage($bmp)',
        '$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)',
        `$bmp.Save(${psString(shot)}, [System.Drawing.Imaging.ImageFormat]::Png)`,
      ].join('\n'))];
    }
    case 'list_windows':
      if (mac) return [{ file: 'osascript', args: ['-e', 'tell application "System Events" to get name of every process whose background only is false'] }];
      return [powershell("Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + ': ' + $_.MainWindowTitle }")];
    case 'open_app': {
      if (!app) return 'open_app needs "app".';
      const file = args.file === undefined || args.file === '' ? undefined : text(args.file, 2000);
      if (args.file !== undefined && args.file !== '' && !file) return 'open_app: "file" must be a path.';
      if (mac) return [{ file: 'open', args: ['-a', app, ...(file ? [file] : [])] }];
      return [powershell(`Start-Process -FilePath ${psString(app)}${file ? ` -ArgumentList ${psString(`"${file.replace(/"/g, '')}"`)}` : ''}`)];
    }
    case 'type_text': {
      const t = typeof args.text === 'string' && args.text.length <= 5000 ? args.text : undefined;
      if (!app || t === undefined) return 'type_text needs "app" and "text" (at most 5000 characters).';
      if (mac) return [{ file: 'osascript', args: ['-e', `tell application ${asString(app)} to activate`, '-e', 'delay 0.3', '-e', `tell application "System Events" to keystroke ${asString(t)}`] }];
      return [powershell([
        '$w = New-Object -ComObject WScript.Shell',
        `[void]$w.AppActivate(${psString(app)})`,
        'Start-Sleep -Milliseconds 300',
        `$w.SendKeys(${psString(sendKeysText(t))})`,
      ].join('\n'))];
    }
    case 'click': {
      const x = coord(args.x);
      const y = coord(args.y);
      if (!app || x === undefined || y === undefined) return 'click needs "app", "x" and "y" (screen points).';
      if (mac) return [{ file: 'osascript', args: ['-e', `tell application ${asString(app)} to activate`, '-e', 'delay 0.3', '-e', `tell application "System Events" to click at {${x}, ${y}}`] }];
      return [powershell([
        `Add-Type -Namespace Noctis -Name Mouse -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(int f, int x, int y, int d, int e);'`,
        `[void](New-Object -ComObject WScript.Shell).AppActivate(${psString(app)})`,
        'Start-Sleep -Milliseconds 300',
        `[Noctis.Mouse]::SetCursorPos(${x}, ${y}) | Out-Null`,
        '[Noctis.Mouse]::mouse_event(2, 0, 0, 0, 0)',
        '[Noctis.Mouse]::mouse_event(4, 0, 0, 0, 0)',
      ].join('\n'))];
    }
    case 'run_shortcut': {
      if (!mac) return 'run_shortcut is macOS only.';
      const name = text(args.name, 200);
      const input = args.input === undefined || args.input === '' ? undefined : text(args.input, 2000);
      if (!name) return 'run_shortcut needs "name".';
      return [{ file: 'shortcuts', args: ['run', name, ...(input ? ['--input-path', input] : [])] }];
    }
    case 'run_powershell': {
      if (!win) return 'run_powershell is Windows only.';
      const command = typeof args.command === 'string' ? args.command : '';
      if (!powershellAllowed(command, opts.powershell)) return `run_powershell runs one allowlisted cmdlet (${[...POWERSHELL_ALLOW, ...(opts.powershell ?? [])].join(', ')}) with plain arguments: no pipes, ; & > $ or ( ).`;
      return [powershell(command.trim())];
    }
    default:
      return `Unknown device tool ${tool}.`;
  }
}

/** What the trusted-apps list is checked against for one act call. */
export function trustKey(tool: string, args: Args): string | undefined {
  if (tool === 'run_shortcut') return typeof args.name === 'string' ? `shortcut:${args.name}` : undefined;
  if (tool === 'run_powershell') {
    const cmdlet = typeof args.command === 'string' ? args.command.trim().match(/^([A-Za-z]+-[A-Za-z]+)/)?.[1] : undefined;
    return cmdlet ? `powershell:${cmdlet}` : undefined;
  }
  return typeof args.app === 'string' ? args.app : undefined;
}

export function isTrusted(tool: string, args: Args, trusted: string[] = []): boolean {
  const key = trustKey(tool, args)?.trim().toLowerCase();
  return Boolean(key && trusted.some((t) => t.trim().toLowerCase() === key));
}

type Exec = (file: string, args: string[]) => Promise<{ code: number | null; stdout: string; stderr: string }>;
const defaultExec: Exec = async (file, args) => (await import('../core/exec.js')).capture(file, args, { timeoutMs: 60_000 });

export interface ToolResult {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
  isError?: boolean;
}

const say = (t: string, isError = false): ToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

/**
 * Do one device action now. Called for reads, trusted acts, and approved drafts (drafts.ts). With
 * `record` set, the commands are written to that file instead of run: nothing on screen changes.
 */
export async function performDeviceAction(tool: string, args: Args, ctx: { platform?: NodeJS.Platform; record?: string; powershell?: string[]; exec?: Exec; appDirs?: string[]; files?: string[] } = {}): Promise<ToolResult> {
  const record = ctx.record ?? process.env.KAIZEN_DEVICE_RECORD;
  const platform = ctx.platform || ((record ? process.env.KAIZEN_DEVICE_PLATFORM : undefined) as NodeJS.Platform | undefined) || process.platform;
  if (tool === 'list_apps') {
    const apps = await scanApps(platform, ctx.appDirs);
    return say(apps.length ? apps.join('\n') : 'No apps found.');
  }
  if (tool === 'read_file') {
    const want = typeof args.path === 'string' ? resolvePath(homedir(), args.path) : '';
    const allowed = (ctx.files ?? []).map((f) => resolvePath(homedir(), f));
    if (!want || !allowed.includes(want)) return say(`Only files the person named for this job can be read${allowed.length ? `: ${allowed.join(', ')}` : ' (none were named)'}.`, true);
    const s = await stat(want).catch(() => undefined);
    if (!s?.isFile()) return say(`No file at ${want}.`, true);
    if (s.size > 200_000) return say(`${want} is larger than 200 KB; ask the person for the part you need.`, true);
    return say(await readFile(want, 'utf8'));
  }
  const dir = tool === 'screenshot' && !record ? await mkdtemp(join(tmpdir(), 'kaizen-shot-')) : undefined;
  const shot = dir ? join(dir, 'screen.png') : undefined;
  try {
    const cmds = deviceCommand(tool, args, platform, { shot, powershell: ctx.powershell });
    if (typeof cmds === 'string') return say(cmds, true);
    if (record) {
      await appendFile(record, JSON.stringify({ tool, args, commands: cmds }) + '\n');
      return say(`${tool}: recorded, not run (dry run).`);
    }
    const exec = ctx.exec ?? defaultExec;
    let out = '';
    for (const c of cmds) {
      const r = await exec(c.file, c.args);
      if (r.code !== 0) return say(`${tool} failed (exit ${r.code}): ${(r.stderr || r.stdout).trim().slice(0, 500)}`, true);
      out += r.stdout;
    }
    if (shot) {
      const data = await readFile(shot).catch(() => undefined);
      if (!data) return say('The screenshot did not save. On macOS, allow Screen Recording for the terminal running Noctis.', true);
      return { content: [{ type: 'image', data: data.toString('base64'), mimeType: 'image/png' }] };
    }
    return say(out.trim().slice(0, 8000) || `${tool}: done.`);
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

export class DeviceServer {
  private tools: McpTool[];
  private kinds = new Map<string, 'read' | 'act'>();
  constructor(
    private cfg: DeviceServerConfig,
    private write: (msg: object) => void,
    private exec?: Exec,
  ) {
    this.tools = deviceTools(cfg.platform, cfg.ableton);
    for (const t of this.tools) this.kinds.set(t.name, classifyTool(t));
  }

  /** "read" or "act", exactly as the gate would sort it. */
  kind(name: string): 'read' | 'act' | undefined {
    return this.kinds.get(name);
  }

  async handle(msg: Rpc): Promise<void> {
    if (msg.id === undefined) return;
    try {
      this.write({ jsonrpc: '2.0', id: msg.id, result: await this.answer(msg) });
    } catch (err) {
      this.write({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: (err as Error).message } });
    }
  }

  private async answer(msg: Rpc): Promise<unknown> {
    switch (msg.method) {
      case 'initialize':
        return { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: `kaizen-device:${this.cfg.node}`, version: '1' } };
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: this.tools.map((t) => (this.kinds.get(t.name) === 'act' ? { ...t, description: `${ACT_NOTE} Apps this device trusts run at once.\n${t.description ?? ''}`.trim() } : t)) };
      case 'tools/call':
        return this.call(String(msg.params?.name ?? ''), (msg.params?.arguments ?? {}) as Args);
      default:
        throw new Error(`Method not found: ${msg.method}`);
    }
  }

  async call(name: string, args: Args): Promise<ToolResult> {
    const kind = this.kinds.get(name);
    if (!kind) return say(`Unknown tool ${name} on this device.`, true);
    if (name === 'ableton_session') {
      if (this.cfg.record) return say('ableton_session: dry run.');
      try { return say(JSON.stringify(await inspectAbleton())); }
      catch (error) { return say((error as Error).message, true); }
    }
    const ctx = { platform: this.cfg.platform, record: this.cfg.record, powershell: this.cfg.powershell, exec: this.exec, appDirs: this.cfg.appDirs, files: this.cfg.files };
    if (kind === 'read') return performDeviceAction(name, args, ctx);
    // Check the arguments now, so a draft the person approves can actually run.
    const cmds = deviceCommand(name, args, this.cfg.platform, { powershell: this.cfg.powershell });
    if (typeof cmds === 'string') return say(cmds, true);
    if (isTrusted(name, args, this.cfg.trustedApps)) return performDeviceAction(name, args, ctx);
    const d = await saveDraft(
      { connector: 'device', tool: name, args, summary: summarizeCall(`device@${this.cfg.node}`, name, args), planId: this.cfg.planId, subtaskId: this.cfg.subtaskId, title: this.cfg.title },
      this.cfg.draftsDir,
    );
    return say(`Queued as draft ${d.id} for the person's approval; it has not happened on screen. Carry on with what does not depend on it, and list the draft ids in your handoff.`);
  }
}

/** Path to the device server entry, next to the gate in dist/. */
export function deviceEntry(): string {
  return process.env.KAIZEN_DEVICE_ENTRY ?? fileURLToPath(new URL('./device.js', import.meta.url));
}

/** The MCP server spec a device part's agent gets. */
export function deviceSpec(node: string, device: DeviceConfig, ctx: { draftsDir: string; planId?: string; subtaskId?: string; title?: string; files?: string[]; platform?: NodeJS.Platform }): McpSpec {
  // Dry runs (KAIZEN_DEVICE_RECORD) may pretend to be another OS, so every platform's path is testable anywhere.
  const record = process.env.KAIZEN_DEVICE_RECORD;
  const pretend = record ? (process.env.KAIZEN_DEVICE_PLATFORM as NodeJS.Platform | undefined) : undefined;
  const cfg: DeviceServerConfig = {
    node,
    platform: ctx.platform ?? pretend ?? process.platform,
    trustedApps: device.trustedApps ?? [],
    powershell: device.powershell ?? [],
    files: ctx.files ?? [],
    draftsDir: ctx.draftsDir,
    planId: ctx.planId,
    subtaskId: ctx.subtaskId,
    title: ctx.title,
    ableton: process.env.ELLERY_ABLETON === '1',
    ...(record ? { record } : {}),
  };
  return { name: 'device', command: process.execPath, args: [deviceEntry()], env: { KAIZEN_DEVICE: JSON.stringify(cfg) } };
}

export function serveDevice(env = process.env): void {
  let cfg: DeviceServerConfig;
  try {
    cfg = JSON.parse(env.KAIZEN_DEVICE ?? '') as DeviceServerConfig;
  } catch {
    process.stderr.write('kaizen device: KAIZEN_DEVICE is missing or not JSON\n');
    process.exit(2);
  }
  const server = new DeviceServer(cfg, (m) => process.stdout.write(JSON.stringify(m) + '\n'));
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    let msg: Rpc;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    void server.handle(msg);
  });
  rl.on('close', () => process.exit(0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) serveDevice();
