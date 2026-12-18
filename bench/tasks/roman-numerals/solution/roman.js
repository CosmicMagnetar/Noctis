const TABLE = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
export function toRoman(n) {
  if (!Number.isInteger(n) || n < 1 || n > 3999) throw new Error(`Out of range: ${n}`);
  let out = '';
  for (const [v, s] of TABLE) while (n >= v) { out += s; n -= v; }
  return out;
}
export function fromRoman(s) {
  if (typeof s !== 'string' || !/^[MDCLXVI]+$/.test(s)) throw new Error(`Not a numeral: ${s}`);
  const val = { M: 1000, D: 500, C: 100, L: 50, X: 10, V: 5, I: 1 };
  let n = 0;
  for (let i = 0; i < s.length; i++) n += val[s[i]] < (val[s[i + 1]] ?? 0) ? -val[s[i]] : val[s[i]];
  if (n < 1 || n > 3999 || toRoman(n) !== s) throw new Error(`Not canonical: ${s}`);
  return n;
}
