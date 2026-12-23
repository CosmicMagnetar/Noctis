import type { Draft } from '../core/drafts.js';
import type { HarnessId, KaizenEvent, RunRecord, TaskKind } from '../core/types.js';
import type { NodeAbilities } from './abilities.js';
import type { Tunnel } from './tunnel.js';

/**
 * Noctis nodes: any machine running `noctis serve` (a VPS on Hostinger, a Windows PC, a second Mac)
 * can take plan parts from another Noctis. The machine that holds the conversation stays the
 * manager; nodes only run parts with their own agents and logins, and code moves as git bundles,
 * so no shared GitHub remote is needed. Every route sits behind the node's bearer token.
 */

export interface NodeInfo {
  name: string;
  platform: NodeJS.Platform;
  kaizen: string;
  harnesses: HarnessId[];
  /** summarizeCapabilities() on that machine: strengths, skills, plugins, MCP servers by name. */
  capabilities: string;
  /** What this device can do with its own desktop and apps (absent on older nodes). */
  abilities?: NodeAbilities;
}

export interface NodeRunRequest {
  task: string;
  kind: TaskKind;
  /** The commit to start from; the node must have it (send a bundle first). */
  base: string;
  harness?: HarnessId;
  readOnly?: boolean;
  /** The requesting Noctis's verify command; its own verify of the result is the one that counts. */
  verify?: string;
  skills?: string[];
  title?: string;
  /**
   * "device": work in this node's own apps and desktop. No base commit or bundle; the agent gets the
   * device server, and every change it makes waits as a draft on this node unless the app is trusted.
   */
  job?: 'code' | 'device';
  planId?: string;
  subtaskId?: string;
  /** Files the person named: the only ones the device server's read_file may read. */
  files?: string[];
}

/** A draft held on a node, as the hub lists it. */
export type NodeDraft = Draft & { node: string };

export type NodeStreamLine =
  | { type: 'started'; id: string }
  | { type: 'event'; event: KaizenEvent }
  | { type: 'ask'; id: string; question: string }
  | { type: 'done'; run: RunRecord; bundle: boolean }
  | { type: 'error'; text: string };

/** A linked node as stored in ~/.kaizen/nodes.json (0600, never in the repo). */
export interface LinkedNode {
  name: string;
  url: string;
  token: string;
  /** Paired over the local network without a cable or VPN (node/tunnel.ts); url and token are then made per process. */
  tunnel?: Tunnel;
}

export const NODE_NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;
