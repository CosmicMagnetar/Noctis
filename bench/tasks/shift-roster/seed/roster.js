/** people: [{ name, min, max, cost: { [shiftId]: number } }], shifts: [{ id, day, need }] */
export function makeRoster(people, shifts) {
  const roster = {};
  for (const shift of shifts) roster[shift.id] = [];
  return roster;
}
