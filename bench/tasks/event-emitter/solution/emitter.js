export class Emitter {
  #map = new Map();
  on(event, fn) {
    if (!this.#map.has(event)) this.#map.set(event, []);
    this.#map.get(event).push(fn);
    return () => this.off(event, fn);
  }
  off(event, fn) {
    const list = this.#map.get(event);
    if (!list) return;
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  once(event, fn) {
    const wrap = (...a) => { this.off(event, wrap); fn(...a); };
    return this.on(event, wrap);
  }
  emit(event, ...args) {
    const list = [...(this.#map.get(event) ?? [])];
    for (const fn of list) fn(...args);
    return list.length;
  }
}
