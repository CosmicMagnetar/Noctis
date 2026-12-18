export function wrap(text, width) {
  return text.split('\n').map((para) => {
    const lines = [];
    let cur = '';
    for (const w of para.split(' ').filter(Boolean)) {
      if (!cur) cur = w;
      else if (cur.length + 1 + w.length <= width) cur += ' ' + w;
      else { lines.push(cur); cur = w; }
    }
    lines.push(cur);
    return lines.join('\n');
  }).join('\n');
}
