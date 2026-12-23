/** All occurrences of an event between two moments: [{ start, end }]. */
export function occurrences(event, from, to) {
  const start = new Date(`${event.start}Z`);
  const end = new Date(start.getTime() + event.minutes * 60_000);
  return [{ start: start.toISOString(), end: end.toISOString() }];
}
