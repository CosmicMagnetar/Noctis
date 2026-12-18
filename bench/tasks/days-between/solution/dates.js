const day = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86400000;
};
export function daysBetween(a, b) {
  const n = day(b) - day(a) + 1;
  return n > 0 ? n : 0;
}
