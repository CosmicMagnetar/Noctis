export function debounce(fn, ms, clock = globalThis) {
  let timer = null;
  let args = null;
  const run = () => {
    timer = null;
    const a = args;
    args = null;
    fn(...a);
  };
  const d = (...a) => {
    args = a;
    if (timer !== null) clock.clearTimeout(timer);
    timer = clock.setTimeout(run, ms);
  };
  d.cancel = () => {
    if (timer !== null) clock.clearTimeout(timer);
    timer = null;
    args = null;
  };
  d.flush = () => {
    if (timer === null) return;
    clock.clearTimeout(timer);
    run();
  };
  return d;
}
