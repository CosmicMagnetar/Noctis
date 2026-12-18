// Shrink a .glb for the 3D office: keep only the named animations (or none) and drop every
// buffer view nothing refers to any more. No dependencies.
//   node assets/gen/prune-glb.mjs in.glb out.glb [Anim1,Anim2,...|-]
import { readFileSync, writeFileSync } from 'node:fs';

const [, , input, output, keepArg = '-'] = process.argv;
const keep = new Set(keepArg === '-' ? [] : keepArg.split(','));

const glb = readFileSync(input);
if (glb.toString('utf8', 0, 4) !== 'glTF') throw new Error(`${input} is not a .glb`);
let off = 12, json, bin;
while (off < glb.length) {
  const len = glb.readUInt32LE(off), type = glb.toString('utf8', off + 4, off + 8);
  const data = glb.subarray(off + 8, off + 8 + len);
  if (type === 'JSON') json = JSON.parse(data.toString('utf8'));
  else if (type === 'BIN\0') bin = data;
  off += 8 + len;
}

json.animations = (json.animations ?? []).filter((a) => keep.has(a.name));
const missing = [...keep].filter((k) => !json.animations.some((a) => a.name === k));
if (missing.length) throw new Error(`no animation named ${missing.join(', ')}`);
if (!json.animations.length) delete json.animations;

// Accessors still in use.
const usedAcc = new Set();
for (const m of json.meshes ?? []) for (const p of m.primitives) {
  Object.values(p.attributes).forEach((i) => usedAcc.add(i));
  if (p.indices !== undefined) usedAcc.add(p.indices);
  for (const t of p.targets ?? []) Object.values(t).forEach((i) => usedAcc.add(i));
}
for (const s of json.skins ?? []) if (s.inverseBindMatrices !== undefined) usedAcc.add(s.inverseBindMatrices);
for (const a of json.animations ?? []) for (const s of a.samplers) { usedAcc.add(s.input); usedAcc.add(s.output); }

const accMap = new Map();
const accessors = [];
(json.accessors ?? []).forEach((a, i) => { if (usedAcc.has(i)) { accMap.set(i, accessors.length); accessors.push(a); } });
const remapAcc = (i) => accMap.get(i);
for (const m of json.meshes ?? []) for (const p of m.primitives) {
  for (const k of Object.keys(p.attributes)) p.attributes[k] = remapAcc(p.attributes[k]);
  if (p.indices !== undefined) p.indices = remapAcc(p.indices);
  for (const t of p.targets ?? []) for (const k of Object.keys(t)) t[k] = remapAcc(t[k]);
}
for (const s of json.skins ?? []) if (s.inverseBindMatrices !== undefined) s.inverseBindMatrices = remapAcc(s.inverseBindMatrices);
for (const a of json.animations ?? []) for (const s of a.samplers) { s.input = remapAcc(s.input); s.output = remapAcc(s.output); }
json.accessors = accessors;

// Buffer views still in use, packed into a new binary chunk.
const usedView = new Set([...accessors.map((a) => a.bufferView), ...(json.images ?? []).map((im) => im.bufferView)].filter((v) => v !== undefined));
const viewMap = new Map();
const views = [];
const parts = [];
let at = 0;
(json.bufferViews ?? []).forEach((v, i) => {
  if (!usedView.has(i)) return;
  const pad = (4 - (at % 4)) % 4;
  if (pad) { parts.push(Buffer.alloc(pad)); at += pad; }
  parts.push(bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength));
  viewMap.set(i, views.length);
  views.push({ ...v, buffer: 0, byteOffset: at });
  at += v.byteLength;
});
for (const a of accessors) if (a.bufferView !== undefined) a.bufferView = viewMap.get(a.bufferView);
for (const im of json.images ?? []) if (im.bufferView !== undefined) im.bufferView = viewMap.get(im.bufferView);
json.bufferViews = views;
const newBin = Buffer.concat([...parts, Buffer.alloc((4 - (at % 4)) % 4)]);
json.buffers = [{ byteLength: newBin.length }];

let text = Buffer.from(JSON.stringify(json));
text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
const head = Buffer.alloc(12);
head.write('glTF', 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + text.length + 8 + newBin.length, 8);
const chunk = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32LE(data.length, 0); h.write(type, 4); return Buffer.concat([h, data]); };
writeFileSync(output, Buffer.concat([head, chunk('JSON', text), chunk('BIN\0', newBin)]));
console.log(`${output}: ${(glb.length / 1e6).toFixed(2)} MB -> ${((12 + 16 + text.length + newBin.length) / 1e6).toFixed(2)} MB, ${json.animations?.length ?? 0} animations`);
