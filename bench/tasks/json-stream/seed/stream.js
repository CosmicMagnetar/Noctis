export class JsonError extends Error {
  constructor(message, offset) {
    super(`${message} at byte ${offset}`);
    this.offset = offset;
  }
}

export class JsonStream {
  #onValue;
  #text = '';

  constructor(onValue) {
    this.#onValue = onValue;
  }
  write(bytes) {
    this.#text += new TextDecoder().decode(bytes);
  }
  end() {
    this.#onValue(JSON.parse(this.#text));
  }
}
