export function parseCsv(input) {
  const text = input.replace(/^\uFEFF/, '');
  const out = [];
  let i = 0;
  let line = 1;
  while (i < text.length) {
    const start = line;
    const fields = [];
    let quotedAny = false;
    for (;;) {
      let field = '';
      while (text[i] === ' ' || text[i] === '\t') i++;
      if (text[i] === '"') {
        quotedAny = true;
        i++;
        for (;;) {
          if (i >= text.length) throw Object.assign(new Error(`line ${start}: a quote is never closed`), { line: start });
          if (text[i] === '"') {
            if (text[i + 1] !== '"') break;
            i++;
          }
          if (text[i] === '\n') line++;
          field += text[i++];
        }
        i++;
        while (i < text.length && text[i] !== ',' && text[i] !== '\n') i++;
      } else {
        while (i < text.length && text[i] !== ',' && text[i] !== '\n') field += text[i++];
        field = field.trim();
      }
      fields.push(field);
      if (text[i] !== ',') break;
      i++;
    }
    i++;
    line++;
    if (fields.length > 1 || fields[0] !== '' || quotedAny) out.push({ line: start, fields });
  }
  return out;
}
