export function splitBill(totalCents, people) {
  const share = Math.round(totalCents / people);
  return Array(people).fill(share);
}
