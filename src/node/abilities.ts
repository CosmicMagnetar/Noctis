import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { kaizenHome } from '../core/ledger.js';
import { localResources, resourceLine, type Resources } from './pool.js';

/**
 * What a node ("hand") can do with its own desktop, apps and files. Scanned on that machine and
 * served in NodeInfo, so the hub's manager can pick the right device. Only names are read (app
 * bundles, Start-menu shortcuts), never file contents.
 */
export interface ComputerUseTool {
  /** "agent:<harness>" for an installed agent with computer use, or the OS scripting command. */
  tool: string;
  kind: 'agent' | 'scripting';
}

export interface NodeAbilities {
  os: NodeJS.Platform;
  /** The person says this machine stays on (device.json "alwaysOn"); automations can rely on it. */
  alwaysOn: boolean;
  /** Installed app names, sorted, at most APP_LIMIT. */
  apps: string[];
  computerUse: ComputerUseTool[];
  /** Local models this machine tested (noctis local), by name. */
  localModels: string[];
  /** Connector names set up on this machine. */
  connectors: string[];
  /** What this machine has free, measured when asked (absent on older nodes). */
  resources?: Resources;
}

/**
 * ~/.kaizen/device.json on the node: the person's own rules for this device. Never sent anywhere
 * except as the abilities above.
 */
export interface DeviceConfig {
  alwaysOn?: boolean;
  /**
   * Actions that may run without asking. App names ("TextEdit", "Notepad") cover open, type and
   * click in that app; "shortcut:<name>" covers one macOS Shortcut; "powershell:<Cmdlet>" one cmdlet.
   */
  trustedApps?: string[];
  /** Extra PowerShell cmdlets run_powershell may use (on top of POWERSHELL_ALLOW). */
  powershell?: string[];
  /** An installed agent that has computer use; device parts go to it first. */
  computerUseAgent?: string;
}

export const APP_LIMIT = 150;

export function deviceFile(): string {
  return join(kaizenHome(), 'device.json');
}

export async function loadDevice(): Promise<DeviceConfig> {
  if (!existsSync(deviceFile())) return {};
  try {
    const raw = JSON.parse(await readFile(deviceFile(), 'utf8')) as DeviceConfig;
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

/** Where installed apps show up by name on each OS. Overridable for tests. */
export function appDirs(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  if (platform === 'darwin') return ['/Applications', '/System/Applications', join(home, 'Applications')];
  if (platform === 'win32') {
    const programData = env.ProgramData ?? env.PROGRAMDATA ?? 'C:\\ProgramData';
    const appData = env.APPDATA ?? join(home, 'AppData', 'Roaming');
    // Built with backslashes so the paths are right on Windows whatever platform builds them.
    return [`${programData}\\Microsoft\\Windows\\Start Menu\\Programs`, `${appData}\\Microsoft\\Windows\\Start Menu\\Programs`];
  }
  return ['/usr/share/applications', join(home, '.local', 'share', 'applications')];
}

/** The app name an entry stands for, or undefined. "Safari.app" -> "Safari", "Notepad.lnk" -> "Notepad". */
export function appName(entry: string, platform: NodeJS.Platform): string | undefined {
  const ext = platform === 'darwin' ? /\.app$/i : platform === 'win32' ? /\.(lnk|url)$/i : /\.desktop$/i;
  if (!ext.test(entry)) return undefined;
  const name = entry.replace(ext, '').trim();
  if (!name || /^(uninstall|remove)\b/i.test(name) || /\buninstall(er)?\b/i.test(name)) return undefined;
  return name;
}

/**
 * Installed app names: one folder level deep (Utilities, Start-menu folders), names only.
 * Missing folders are skipped. Sorted, unique, capped.
 */
export async function scanApps(platform: NodeJS.Platform = process.platform, dirs = appDirs(platform)): Promise<string[]> {
  const found = new Set<string>();
  const walk = async (dir: string, depth: number) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const name = appName(e.name, platform);
      if (name) found.add(name);
      else if (e.isDirectory() && depth > 0) await walk(join(dir, e.name), depth - 1);
    }
  };
  for (const d of dirs) await walk(d, 1);
  return [...found].sort((a, b) => a.localeCompare(b)).slice(0, APP_LIMIT);
}

/** The OS scripting tools this platform offers, in the order the device server uses them. */
export const SCRIPTING: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ['osascript', 'shortcuts', 'screencapture'],
  win32: ['powershell.exe', 'pwsh'],
  linux: ['xdotool'],
};

export async function scanAbilities(opts: {
  platform?: NodeJS.Platform;
  harnesses?: string[];
  device?: DeviceConfig;
  dirs?: string[];
  connectors?: string[];
  localModels?: string[];
  which?: (bin: string) => Promise<string | undefined>;
  resources?: boolean;
} = {}): Promise<NodeAbilities> {
  const platform = opts.platform ?? process.platform;
  const device = opts.device ?? (await loadDevice());
  const which = opts.which ?? (await import('../core/exec.js')).which;
  const computerUse: ComputerUseTool[] = [];
  if (device.computerUseAgent && (opts.harnesses ?? []).includes(device.computerUseAgent)) computerUse.push({ tool: `agent:${device.computerUseAgent}`, kind: 'agent' });
  for (const bin of SCRIPTING[platform] ?? []) if (await which(bin)) computerUse.push({ tool: bin, kind: 'scripting' });
  let connectors = opts.connectors;
  if (!connectors) {
    const { loadConnectors } = await import('../core/connectors.js');
    connectors = Object.keys(await loadConnectors().catch(() => ({})));
  }
  let localModels = opts.localModels;
  if (!localModels) {
    const { loadLocal } = await import('../core/local.js');
    const local = await loadLocal();
    localModels = [...new Set((local?.results ?? []).filter((r) => !r.error).map((r) => r.model))].slice(0, 8);
  }
  return { os: platform, alwaysOn: device.alwaysOn === true, apps: await scanApps(platform, opts.dirs), computerUse, localModels, connectors, ...(opts.resources ? { resources: await localResources() } : {}) };
}

/** One line per ability for the manager's node summary. */
export function summarizeAbilities(a: NodeAbilities): string {
  const apps = a.apps.length ? `${a.apps.slice(0, 30).join(', ')}${a.apps.length > 30 ? `, +${a.apps.length - 30} more` : ''}` : 'none found';
  return [
    `device: ${a.os}${a.alwaysOn ? ', always on' : ', may sleep'}`,
    ...(a.resources ? [`free now: ${resourceLine(a.resources)}`] : []),
    `computer use: ${a.computerUse.map((c) => c.tool).join(', ') || 'none (no device jobs)'}`,
    `apps: ${apps}`,
    ...(a.localModels.length ? [`local models: ${a.localModels.join(', ')}`] : []),
    ...(a.connectors.length ? [`connectors: ${a.connectors.join(', ')}`] : []),
  ].join('\n');
}
