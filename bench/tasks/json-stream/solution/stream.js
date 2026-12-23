export class JsonError extends Error {
  constructor(message, offset) {
    super(`${message} at byte ${offset}`);
    this.offset = offset;
  }
}

const SPACE = new Set([0x20, 0x09, 0x0a, 0x0d]);
const ESCAPES = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const LITERALS = { t: ['true', true], f: ['false', false], n: ['null', null] };
const digit = (c) => c >= '0' && c <= '9';
/** Number grammar: state -> next state for a character, or undefined. */
const NUMBER = {
  minus: (c) => (c === '0' ? 'zero' : digit(c) ? 'whole' : undefined),
  zero: (c) => (c === '.' ? 'dot' : c === 'e' || c === 'E' ? 'e' : undefined),
  whole: (c) => (digit(c) ? 'whole' : NUMBER.zero(c)),
  dot: (c) => (digit(c) ? 'fraction' : undefined),
  fraction: (c) => (digit(c) ? 'fraction' : c === 'e' || c === 'E' ? 'e' : undefined),
  e: (c) => (c === '+' || c === '-' ? 'sign' : digit(c) ? 'power' : undefined),
  sign: (c) => (digit(c) ? 'power' : undefined),
  power: (c) => (digit(c) ? 'power' : undefined),
};
const COMPLETE = new Set(['zero', 'whole', 'fraction', 'power']);

export class JsonStream {
  #onValue;
  #offset = 0;
  #error;
  #open = []; // arrays and objects being read: { value, key }
  // What may come next: 'top', 'gap' (a space must follow), 'value', 'first' (a value or ]), 'key', 'firstKey', 'colon', 'more' (a comma or the end).
  #next = 'top';
  #token; // a half-read string, number or literal: { kind, ... }

  constructor(onValue) {
    this.#onValue = onValue;
  }
  #fail(message) {
    this.#error = new JsonError(message, this.#offset);
    throw this.#error;
  }
  write(bytes) {
    if (this.#error) throw this.#error;
    for (const byte of bytes) {
      if (!this.#token || !this.#inToken(byte)) this.#between(byte);
      this.#offset++;
    }
  }
  end() {
    if (this.#error) throw this.#error;
    if (this.#token?.kind === 'number' && COMPLETE.has(this.#token.state)) this.#finishNumber();
    if (this.#token || (this.#next !== 'top' && this.#next !== 'gap')) this.#fail('Unexpected end');
  }

  /** A byte outside strings, numbers and literals. */
  #between(byte) {
    const next = this.#next;
    if (SPACE.has(byte)) {
      if (next === 'gap') this.#next = 'top';
      return;
    }
    const c = String.fromCharCode(byte);
    const top = this.#open.at(-1);
    if (next === 'top' || next === 'value' || next === 'first') {
      if (c === ']' && next === 'first') this.#close();
      else if (c === '[') this.#start([], 'first');
      else if (c === '{') this.#start({}, 'firstKey');
      else if (c === '"') this.#token = newString();
      else if (c === '-' || digit(c)) this.#token = { kind: 'number', text: c, state: c === '-' ? 'minus' : c === '0' ? 'zero' : 'whole' };
      else if (Object.hasOwn(LITERALS, c)) this.#token = { kind: 'literal', word: LITERALS[c][0], value: LITERALS[c][1], at: 1 };
      else this.#fail('Unexpected character');
    } else if (c === '"' && (next === 'key' || next === 'firstKey')) this.#token = newString();
    else if (c === '}' && (next === 'firstKey' || (next === 'more' && !Array.isArray(top.value)))) this.#close();
    else if (c === ']' && next === 'more' && Array.isArray(top.value)) this.#close();
    else if (c === ',' && next === 'more') this.#next = Array.isArray(top.value) ? 'value' : 'key';
    else if (c === ':' && next === 'colon') this.#next = 'value';
    else this.#fail('Unexpected character');
  }
  #start(value, next) {
    this.#open.push({ value });
    this.#next = next;
  }
  #close() {
    this.#done(this.#open.pop().value);
  }
  #done(value) {
    const into = this.#open.at(-1);
    this.#next = into ? 'more' : 'gap';
    if (!into) this.#onValue(value);
    else if (Array.isArray(into.value)) into.value.push(value);
    else if (into.key === '__proto__') Object.defineProperty(into.value, into.key, { value, writable: true, enumerable: true, configurable: true });
    else into.value[into.key] = value;
  }
  #finishNumber() {
    const { text } = this.#token;
    this.#token = undefined;
    this.#done(Number(text));
  }

  /** Returns false when the byte ends a number and is not part of it. */
  #inToken(byte) {
    const t = this.#token;
    if (t.kind === 'string') {
      this.#inString(t, byte);
      return true;
    }
    const c = String.fromCharCode(byte);
    if (t.kind === 'literal') {
      if (c !== t.word[t.at]) this.#fail('Unexpected character');
      if (++t.at === t.word.length) {
        this.#token = undefined;
        this.#done(t.value);
      }
      return true;
    }
    const state = NUMBER[t.state](c);
    if (state) {
      t.state = state;
      t.text += c;
      return true;
    }
    if (!COMPLETE.has(t.state)) this.#fail('Unexpected character');
    // At the top only a space may follow, and the number counts only then.
    if (!this.#open.length && !SPACE.has(byte)) this.#fail('Unexpected character');
    this.#finishNumber();
    return false;
  }
  #inString(t, byte) {
    if (t.more) { // inside a UTF-8 character
      if (byte < t.low || byte > t.high) this.#fail('Invalid UTF-8');
      t.code = (t.code << 6) | (byte & 0x3f);
      [t.low, t.high] = [0x80, 0xbf];
      if (!--t.more) t.text += String.fromCodePoint(t.code);
      return;
    }
    const c = String.fromCharCode(byte);
    if (t.hex !== undefined) {
      if (!/[0-9a-fA-F]/.test(c)) this.#fail('Invalid escape');
      t.hex += c;
      if (t.hex.length === 4) {
        t.text += String.fromCharCode(parseInt(t.hex, 16));
        t.hex = undefined;
      }
    } else if (t.escape) {
      t.escape = false;
      if (c === 'u') t.hex = '';
      else if (Object.hasOwn(ESCAPES, c)) t.text += ESCAPES[c];
      else this.#fail('Invalid escape');
    } else if (c === '\\') t.escape = true;
    else if (c === '"') {
      this.#token = undefined;
      if (this.#next === 'key' || this.#next === 'firstKey') {
        this.#open.at(-1).key = t.text;
        this.#next = 'colon';
      } else this.#done(t.text);
    } else if (byte < 0x20) this.#fail('Control character in a string');
    else if (byte < 0x80) t.text += c;
    else {
      // Which bytes may follow the first one: this leaves out overlong forms, surrogates and what is too large.
      if (byte >= 0xc2 && byte <= 0xdf) [t.more, t.code] = [1, byte & 0x1f];
      else if (byte >= 0xe0 && byte <= 0xef) [t.more, t.code] = [2, byte & 0x0f];
      else if (byte >= 0xf0 && byte <= 0xf4) [t.more, t.code] = [3, byte & 0x07];
      else this.#fail('Invalid UTF-8');
      t.low = byte === 0xe0 ? 0xa0 : byte === 0xf0 ? 0x90 : 0x80;
      t.high = byte === 0xed ? 0x9f : byte === 0xf4 ? 0x8f : 0xbf;
    }
  }
}
const newString = () => ({ kind: 'string', text: '', escape: false, hex: undefined, more: 0, code: 0, low: 0x80, high: 0xbf });
