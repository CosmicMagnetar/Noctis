export function daysBetween(a, b) {
  const ms = new Date(b) - new Date(a);
  return Math.floor(ms / 86400000);
}
