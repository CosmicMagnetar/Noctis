export function splitBill(totalCents, people) {
  if (!Number.isInteger(people) || people < 1) throw new Error('people must be at least 1');
  const base = Math.floor(totalCents / people);
  const extra = totalCents - base * people;
  return Array.from({ length: people }, (_, i) => base + (i < extra ? 1 : 0));
}
