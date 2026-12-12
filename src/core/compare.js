/**
 * Text comparison of two PDFs. Pure functions so they can be unit-tested:
 * `diffTokens` is a Myers O(ND) diff over word tokens, `comparePages`
 * pairs page texts and summarizes the changes.
 */

export const tokenize = (text) => String(text).match(/\s+|[^\s]+/g) || [];

/**
 * Myers diff. Returns [{ op: '=', '-', '+', text }] with neighbouring
 * pieces of the same kind merged. Gives up (returns null) after maxD edits.
 */
export function diffTokens(a, b, maxD = 4000) {
  const n = a.length, m = b.length;
  const max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  let found = false;
  const limit = Math.min(max, maxD);
  for (let d = 0; d <= limit; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[offset + k] = x;
      if (x >= n && y >= m) { found = true; break; }
    }
    if (found) break;
  }
  if (!found) return null;
  // walk back through the saved frontiers
  const out = [];
  let x = n, y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const t = trace[d];
    const at = (k) => t[k + d + 1];
    const k = x - y;
    let prevK;
    if (d === 0) prevK = 0;
    else prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) { out.push(['=', a[x - 1]]); x--; y--; }
    if (d > 0) {
      if (x === prevX) out.push(['+', b[prevY]]);
      else out.push(['-', a[prevX]]);
    }
    x = prevX; y = prevY;
  }
  out.reverse();
  const merged = [];
  for (const [op, text] of out) {
    const last = merged.at(-1);
    if (last && last.op === op) last.text += text;
    else merged.push({ op, text });
  }
  return merged;
}

const words = (s) => (String(s).match(/\S+/g) || []).length;

/**
 * Compare page texts. `pagesA` and `pagesB` are arrays of strings.
 * Returns { pages: [{ index, status, parts, added, removed }], added, removed, changedPages }.
 */
export function comparePages(pagesA, pagesB) {
  const count = Math.max(pagesA.length, pagesB.length);
  const pages = [];
  let added = 0, removed = 0, changedPages = 0;
  for (let i = 0; i < count; i++) {
    const a = pagesA[i], b = pagesB[i];
    if (a === undefined || b === undefined) {
      const text = a ?? b;
      const n = words(text);
      if (a === undefined) added += n; else removed += n;
      changedPages++;
      pages.push({ index: i, status: a === undefined ? 'added' : 'removed', parts: [{ op: a === undefined ? '+' : '-', text }], added: a === undefined ? n : 0, removed: a === undefined ? 0 : n });
      continue;
    }
    const norm = (s) => s.replace(/\s+/g, ' ').trim();
    if (norm(a) === norm(b)) {
      pages.push({ index: i, status: 'same', parts: [{ op: '=', text: a }], added: 0, removed: 0 });
      continue;
    }
    const parts = diffTokens(tokenize(norm(a)), tokenize(norm(b))) || [{ op: '-', text: a }, { op: '+', text: b }];
    let pa = 0, pr = 0;
    for (const p of parts) {
      if (p.op === '+') pa += words(p.text);
      if (p.op === '-') pr += words(p.text);
    }
    if (!pa && !pr) {
      pages.push({ index: i, status: 'same', parts: [{ op: '=', text: a }], added: 0, removed: 0 });
      continue;
    }
    added += pa; removed += pr; changedPages++;
    pages.push({ index: i, status: 'changed', parts, added: pa, removed: pr });
  }
  return { pages, added, removed, changedPages };
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** A standalone HTML report (all text escaped). */
export function reportHtml(result, nameA, nameB) {
  const body = result.pages.map((p) => {
    const label = { same: 'No changes', changed: `${p.added} word${p.added === 1 ? '' : 's'} added, ${p.removed} removed`, added: 'Page only in the second file', removed: 'Page only in the first file' }[p.status];
    const text = p.status === 'same'
      ? `<p class="same">${esc(p.parts[0].text.slice(0, 400))}${p.parts[0].text.length > 400 ? '…' : ''}</p>`
      : `<p>${p.parts.map((x) => (x.op === '=' ? esc(x.text) : x.op === '+' ? `<ins>${esc(x.text)}</ins>` : `<del>${esc(x.text)}</del>`)).join('')}</p>`;
    return `<section class="${p.status}"><h2>Page ${p.index + 1} <small>${label}</small></h2>${text}</section>`;
  }).join('\n');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Comparison report</title><style>
body{font:15px/1.6 system-ui,sans-serif;max-width:900px;margin:30px auto;padding:0 20px;color:#161a2b}
h1{font-size:22px}h2{font-size:16px;margin:0 0 8px}h2 small{font-weight:400;color:#646b82;margin-left:8px}
section{border:1px solid #dde1ec;border-radius:10px;padding:14px 18px;margin:14px 0}
section.same{opacity:.7}.same{color:#646b82}
ins{background:#c9f2d3;color:#0b5a26;text-decoration:none;border-radius:3px}
del{background:#ffd5d2;color:#8a1610;border-radius:3px}
.sum{display:flex;gap:20px;flex-wrap:wrap}.sum b{font-size:20px;display:block}
</style></head><body><h1>Comparison report</h1>
<p><del>${esc(nameA)}</del> → <ins>${esc(nameB)}</ins></p>
<div class="sum"><div><b>${result.changedPages}</b>pages with changes</div><div><b>${result.added}</b>words added</div><div><b>${result.removed}</b>words removed</div></div>
${body}</body></html>`;
}
