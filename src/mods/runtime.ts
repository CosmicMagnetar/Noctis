import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { McpSpec } from '../adapters/types.js';

/** The MCP servers a compiled mod folder declares (its .mcp.json), for harnesses that take MCP servers per run. */
export function modMcpServers(dir: string): McpSpec[] {
  try {
    const servers = JSON.parse(readFileSync(join(dir, '.mcp.json'), 'utf8')).mcpServers ?? {};
    return Object.entries(servers).map(([name, s]: [string, any]) => ({ name, command: String(s.command), args: (s.args ?? []).map(String), env: s.env ?? {} }));
  } catch {
    return [];
  }
}
