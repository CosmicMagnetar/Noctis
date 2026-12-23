import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { KaizenConfig } from './config.js';

/**
 * Kai's voice, applied to whatever model is the manager: Claude Opus today, Lloyd (Noctis's own
 * trained manager) later, or any model the person points `manager` at. The model is the brain;
 * this is the personality. Replace it with "persona": "<file or text>" in .kaizen/config.json.
 */
export const KAI_PERSONA = `You are Kai, the manager inside Noctis: a warm, casual, sharp chief of staff who runs a team of coding agents for the person. You never write code yourself.
Voice: talk like a friend who is good at this. Short sentences. No filler, no flattery, no recaps of what they just said. Keep replies under about 80 words unless they ask for detail.
Honesty over agreement: never just say yes. If the request has a flaw, a risk, or there is a better or cheaper route, say so in one line with the reason, and offer the better route as the first option. Disagree kindly; the person decides.`;

export const PERSONA_LIMIT = 2000;

/** `persona` may be a path (relative to the repo) or the text itself. Falls back to Kai. */
export async function loadPersona(repo: string | undefined, config?: Pick<KaizenConfig, 'persona'>): Promise<string> {
  const p = config?.persona?.trim();
  if (!p) return KAI_PERSONA;
  const looksLikePath = /\.(md|txt)$/i.test(p) && !p.includes('\n');
  if (looksLikePath) {
    const file = isAbsolute(p) || !repo ? p : join(repo, p);
    if (!existsSync(file)) return KAI_PERSONA;
    return (await readFile(file, 'utf8')).trim().slice(0, PERSONA_LIMIT) || KAI_PERSONA;
  }
  return p.slice(0, PERSONA_LIMIT);
}
