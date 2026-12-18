// Phone app icons from the Mac app icon: the same Kai, but full-bleed (iOS and Android cut their
// own shape and fill transparency with black). node assets/gen/phone_icons.mjs, then the sizes
// come from `sips` (macOS). Writes ui/icons/*.png.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

const SRC = new URL('../../app/build/icon.png', import.meta.url).pathname;
const OUT = new URL('../../ui/icons/', import.meta.url).pathname;
const S = 1024, PAD = 100; // as in make_icon.py

function decode(buf) {
  let p = 8, w = 0, h = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); if (data[8] !== 8 || data[9] !== 6 || data[12]) throw new Error('want 8-bit RGBA, not interlaced'); }
    if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat)), bpp = 4, stride = w * bpp, px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0, b = y ? px[(y - 1) * stride + x] : 0, c = x >= bpp && y ? px[(y - 1) * stride + x - bpp] : 0;
      const pr = () => { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
      px[y * stride + x] = (line[x] + [0, a, b, (a + b) >> 1, pr()][f]) & 255;
    }
  }
  return { w, h, px };
}

function encode(w, h, px) {
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) px.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const { w, h, px } = decode(readFileSync(SRC));
if (w !== S || h !== S) throw new Error('expected a 1024 icon');
const out = Buffer.alloc(S * S * 4);
for (let y = 0; y < S; y++) {
  // The navy gradient from make_icon.py, carried to the edges.
  const t = Math.min(1, Math.max(0, (y - PAD) / (S - 2 * PAD - 1)));
  const bg = [16 + 14 * t, 24 + 20 * t, 52 + 46 * t];
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4, a = px[i + 3] / 255;
    for (let k = 0; k < 3; k++) out[i + k] = Math.round(px[i + k] * a + bg[k] * (1 - a));
    out[i + 3] = 255;
  }
}
mkdirSync(OUT, { recursive: true });
const full = OUT + 'full-1024.png';
writeFileSync(full, encode(S, S, out));
for (const [name, size] of [['icon-180', 180], ['icon-192', 192], ['icon-512', 512], ['maskable-512', 512]]) {
  execFileSync('sips', ['-z', String(size), String(size), full, '--out', `${OUT}${name}.png`], { stdio: 'ignore' });
}
execFileSync('rm', [full]);
