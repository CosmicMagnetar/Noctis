export class Server {
  constructor(text) {
    this.text = text;
  }
  receive(message) {
    const { at, remove, insert } = message;
    this.text = this.text.slice(0, at) + insert + this.text.slice(at + remove);
    return message;
  }
}

export class Client {
  constructor(id, text, send) {
    this.id = id;
    this.text = text;
    this.send = send;
  }
  edit(at, remove, insert) {
    this.text = this.text.slice(0, at) + insert + this.text.slice(at + remove);
    this.send({ from: this.id, at, remove, insert });
  }
  receive({ from, at, remove, insert }) {
    if (from !== this.id) this.text = this.text.slice(0, at) + insert + this.text.slice(at + remove);
  }
  undo() {}
}
