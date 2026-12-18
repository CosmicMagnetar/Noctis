export function search(sorted, target) {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (sorted[mid] < target) lo = mid;
    else if (sorted[mid] > target) hi = mid - 1;
    else return mid;
  }
  return sorted[lo] === target ? lo : -1;
}
