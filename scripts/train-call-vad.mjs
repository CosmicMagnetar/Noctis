// Run with Node and ffmpeg. Positional arguments are speech recordings:
// two base speakers, two adaptation speakers, then held-out speakers.
import { execFileSync } from 'node:child_process';
import '../ui/speech.js';
const { acousticFrame, speechFeatures } = globalThis.kaizenSpeech;
const files = process.argv.slice(2);
if (files.length < 5) throw Error('Supply at least five distinct speakers');
let seed = 31415;
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const weights = Array(8).fill(0);
function data(file, adapt) {
  const bytes = execFileSync('ffmpeg', ['-v','error','-i',file,'-ar','8000','-ac','1','-f','f32le','pipe:1']);
  const pcm = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  const rows = [];
  const size = 7 * 256;
  for (let offset = 0; offset + size <= pcm.length; offset += 512) {
    const clean = pcm.subarray(offset, offset + size);
    const rms = Math.sqrt(dot(clean, clean) / size);
    if (rms < 0.012) continue;
    const level = 0.035 + random() * 0.1;
    const frequency = [50,60,120,250,440,870][Math.floor(random() * 6)] * (0.95 + random() * 0.1);
    const kind = rows.length / 2 % (adapt ? 6 : 3);
    let low = 0;
    const noise = Float32Array.from(clean, (_, i) => {
      const white = random() * 2 - 1;
      low = low * 0.94 + white * 0.06;
      const tone = Math.sin(2 * Math.PI * i * frequency / 8000);
      return [white, tone, low * 5, white * (i % 500 < 45 ? 3 : 0.1),
        tone + white * 0.2, low * 3 + white * 0.3][kind];
    });
    for (const label of [0, 1]) {
      const mixed = noise.map((v, i) => level * (label ? clean[i] / rms + v * (adapt ? 0.4 : 0.08) : v));
      const frames = Array.from({length:7}, (_, i) => acousticFrame(mixed.subarray(i * 256, i * 256 + 256), 8000));
      rows.push([speechFeatures(frames), label]);
    }
  }
  if (!rows.length) throw Error('No speech windows in ' + file);
  return rows;
}
const base = files.slice(0,2).flatMap(f => data(f, false));
const calls = files.slice(2,4).flatMap(f => data(f, true));
const test = files.slice(4).flatMap(f => data(f, true));
function train(rows, rounds, rate) {
  for (let n = 0; n < rounds; n++) {
    const [x, y] = rows[Math.floor(random() * rows.length)];
    const error = y - 1 / (1 + Math.exp(-dot(weights, x)));
    weights.forEach((w,i) => weights[i] += rate * (error * x[i] - 0.00005 * w));
  }
  const errors = [0,0];
  for (const [x,y] of test) if (Number(dot(weights,x) > 0) !== y) errors[y]++;
  console.log({trainingWindows: rows.length, heldOutPerClass: test.length/2, falseStarts: errors[0], missedSpeech: errors[1]});
  console.log(JSON.stringify(weights.map(x => +x.toFixed(6))));
}
train(base, 40000, 0.1);
train(calls, 60000, 0.05);
