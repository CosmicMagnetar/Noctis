export class Builder {
  #rules = new Map();
  #inputs = new Map();

  rule(name, fn) {
    this.#rules.set(name, fn);
  }
  setInput(name, value) {
    this.#inputs.set(name, value);
  }
  async build(name) {
    return this.#rules.get(name)({ need: (other) => this.build(other), input: (key) => this.#inputs.get(key) });
  }
}
