const RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
function parse(v) {
  const m = RE.exec(String(v).trim());
  if (!m) throw new Error(`Not a version: ${v}`);
  return { nums: [m[1], m[2], m[3]].map(Number), pre: m[4] ? m[4].split('.') : [] };
}
const sign = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);
export function compareVersions(a, b) {
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return sign(x.nums[i] - y.nums[i]);
  if (!x.pre.length || !y.pre.length) return sign(y.pre.length - x.pre.length);
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return sign(Number(p) - Number(q));
    if (pn) return -1;
    if (qn) return 1;
    return p < q ? -1 : 1;
  }
  return sign(x.pre.length - y.pre.length);
}
