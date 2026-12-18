export function stats(files) {
  let lines = 0;
  let largest = null;
  let most = -1;
  for (const [name, text] of Object.entries(files)) {
    const n = text === '' ? 0 : text.split('\n').length;
    lines += n;
    if (n > most) { most = n; largest = name; }
  }
  return { files: Object.keys(files).length, lines, largest };
}
