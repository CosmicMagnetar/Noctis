import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Test helpers for llama.cpp: the stand-in server and tiny GGUF files. */
export const FAKE_LLAMA = resolve(process.cwd(), 'test', 'fixtures', 'fake-llama-server.mjs');

/** A minimal but valid GGUF v3 file: header, metadata, no tensors. */
export function writeGguf(path: string, kv: Record<string, string | number | string[]>): void {
  const parts: Buffer[] = [];
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const str = (s: string) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
  parts.push(Buffer.from('GGUF'), u32(3), u64(0), u64(Object.keys(kv).length));
  for (const [k, v] of Object.entries(kv)) {
    parts.push(str(k));
    if (typeof v === 'string') parts.push(u32(8), str(v));
    else if (Array.isArray(v)) parts.push(u32(9), u32(8), u64(v.length), ...v.map(str));
    else parts.push(u32(4), u32(v));
  }
  writeFileSync(path, Buffer.concat(parts));
}
