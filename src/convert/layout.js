/**
 * Layout analysis for the "PDF to ..." converters: lines, paragraphs and
 * table columns from positioned text runs. No browser APIs, so it is unit-tested.
 */

/** Flatten a subpath (with bezier curves) into points. */
export function flatten(sub, steps = 10) {
  const out = [sub.pts[0]];
  const curveAt = new Map(sub.curves.map((c) => [c[0], c]));
  for (let i = 1; i < sub.pts.length; i++) {
    const c = curveAt.get(i - 1);
    if (!c) { out.push(sub.pts[i]); continue; }
    const p0 = sub.pts[i - 1], [, c1, c2] = c, p3 = sub.pts[i];
    for (let s = 1; s <= steps; s++) {
      const t = s / steps, u = 1 - t;
      out.push([
        u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p3[0],
        u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p3[1],
      ]);
    }
  }
  return out;
}


/**
 * Group text runs into lines (horizontal text only; rotated runs come back
 * as their own lines). Each line: { x, y (baseline), size, right, segments:[run], text }.
 */
export function toLines(runs) {
  const horiz = runs.filter((r) => r.horizontal).sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const r of horiz) {
    const line = lines.find((l) => Math.abs(l.y - r.y) < Math.max(l.size, r.size) * 0.45);
    if (line) { line.segments.push(r); line.size = Math.max(line.size, r.size); }
    else lines.push({ y: r.y, size: r.size, segments: [r] });
  }
  for (const l of lines) {
    l.segments.sort((a, b) => a.x - b.x);
    l.x = l.segments[0].x;
    l.right = Math.max(...l.segments.map((s) => s.x + s.width));
    // merge touching runs with the same style, inserting spaces / tabs for gaps
    const parts = [];
    let prevEnd = null;
    for (const s of l.segments) {
      let gap = '';
      if (prevEnd !== null) {
        const d = s.x - prevEnd;
        if (d > s.size * 1.6) gap = '\t';
        else if (d > s.size * 0.18 && !/\s$/.test(parts.at(-1)?.text || '') && !/^\s/.test(s.str)) gap = ' ';
      }
      const last = parts.at(-1);
      if (last && last.bold === s.bold && last.italic === s.italic && last.color === s.color && (last.family === s.family || /^[•\s]+$/.test(last.text)) && Math.abs(last.size - s.size) < 0.6 && gap !== '\t') { last.text += gap + s.str; last.right = s.x + s.width; if (/^[•\s]+$/.test(last.text.slice(0, -s.str.length - gap.length))) last.family = s.family; }
      else {
        if (last && gap) last.text += gap === '\t' ? '' : gap;
        parts.push({ text: (gap === '\t' ? '\t' : '') + s.str, bold: s.bold, italic: s.italic, size: s.size, family: s.family, x: s.x, right: s.x + s.width, color: s.color, bg: s.bg });
      }
      prevEnd = s.x + s.width;
    }
    l.parts = parts;
    l.text = parts.map((p) => p.text).join('');
  }
  for (const r of runs.filter((x) => !x.horizontal)) {
    lines.push({ y: r.y, x: r.x, size: r.size, right: r.x + r.width, segments: [r], parts: [{ text: r.str, bold: r.bold, italic: r.italic, size: r.size, family: r.family, x: r.x, color: r.color }], text: r.str, angle: r.angle });
  }
  return lines.filter((l) => l.text.trim()).sort((a, b) => a.y - b.y || a.x - b.x);
}

/** Most common text size on a set of lines (weighted by characters). */
export function bodySize(lines) {
  const hist = new Map();
  for (const l of lines) for (const p of l.parts) {
    const k = Math.round(p.size * 2) / 2;
    hist.set(k, (hist.get(k) || 0) + p.text.length);
  }
  let best = 11, n = -1;
  for (const [k, v] of hist) if (v > n) { best = k; n = v; }
  return best;
}

/**
 * Join lines into paragraphs for flowing documents.
 * Returns [{ lines, x, y, bottom, size, align, heading }].
 */
export function toParagraphs(lines, pageWidth) {
  const body = bodySize(lines);
  const paras = [];
  let cur = null;
  for (const l of lines.filter((x) => !x.angle)) {
    const prev = cur?.lines.at(-1);
    const gap = prev ? l.y - prev.y : Infinity;
    const sameSize = prev && Math.abs(prev.size - l.size) < 1;
    const aligned = prev && (Math.abs(l.x - cur.x) < l.size * 1.2 || Math.abs(l.x - prev.x) < 2);
    const bullet = /^\s*([•·▪◦‣\-–*]|\d{1,3}[.)]|[a-z][.)])\s/i.test(l.text);
    const prevEndsSentence = prev && /[.:!?]$/.test(prev.text.trim()) && prev.right < pageWidth * 0.7;
    if (cur && sameSize && gap < l.size * 1.75 && aligned && !bullet && !prevEndsSentence && !l.text.includes('\t') && !prev.text.includes('\t')) {
      cur.lines.push(l);
      cur.bottom = l.y;
      cur.right = Math.max(cur.right, l.right);
    } else {
      cur = { lines: [l], x: l.x, y: l.y, bottom: l.y, size: l.size, right: l.right, gapBefore: prev ? gap - l.size * 1.2 : 0 };
      paras.push(cur);
    }
  }
  for (const p of paras) {
    const mid = (p.x + p.right) / 2;
    const leftMargin = p.x, rightMargin = pageWidth - p.right;
    p.align = Math.abs(mid - pageWidth / 2) < pageWidth * 0.03 && leftMargin > pageWidth * 0.15 && Math.abs(leftMargin - rightMargin) < pageWidth * 0.06 ? 'center'
      : rightMargin < pageWidth * 0.1 && leftMargin > pageWidth * 0.45 ? 'right' : 'left';
    const words = p.lines.reduce((s, l) => s + l.text.split(/\s+/).length, 0);
    p.heading = p.size >= body * 1.6 && words < 20 ? 1 : p.size >= body * 1.25 && words < 25 ? 2 : p.lines.every((l) => l.parts.every((x) => x.bold)) && words < 14 && p.lines.length === 1 && p.size >= body ? 3 : 0;
  }
  return paras;
}

/**
 * Split each line into cells and give every cell a column index (for Excel).
 * Returns rows: [{ y, cells: [{ col, text, bold }] }] and the column x positions.
 */
export function toTable(lines) {
  const rows = lines.filter((l) => !l.angle).map((l) => {
    const cells = [];
    let cur = null, prevEnd = null;
    for (const s of l.segments) {
      const gap = prevEnd === null ? Infinity : s.x - prevEnd;
      if (cur && gap < s.size * 0.9) {
        cur.text += (gap > s.size * 0.18 && !/\s$/.test(cur.text) && !/^\s/.test(s.str) ? ' ' : '') + s.str;
        cur.right = s.x + s.width;
      } else {
        cur = { x: s.x, right: s.x + s.width, text: s.str, bold: s.bold, size: s.size };
        cells.push(cur);
      }
      prevEnd = s.x + s.width;
    }
    cells.forEach((c) => { c.text = c.text.trim(); });
    return { y: l.y, size: l.size, cells: cells.filter((c) => c.text) };
  });
  // Columns: merge the x-extents of cells in multi-cell rows. Left-aligned
  // headers and right-aligned numbers overlap, so they land in one column.
  const tableCells = rows.filter((r) => r.cells.length > 1).flatMap((r) => r.cells);
  const widths = tableCells.map((c) => c.right - c.x).sort((a, b) => a - b);
  const typical = widths[Math.floor(widths.length / 2)] || 50;
  const spans = tableCells.filter((c) => c.right - c.x <= typical * 3).map((c) => [c.x, c.right]).sort((a, b) => a[0] - b[0]);
  const cols = [];
  for (const [a, b] of spans) {
    const last = cols.at(-1);
    if (last && a <= last[1] + 2) last[1] = Math.max(last[1], b);
    else cols.push([a, b]);
  }
  // two neighbouring spans that never both hold a cell in the same row are one
  // column (e.g. a left-aligned header above right-aligned numbers)
  const which = (c) => cols.findIndex(([a, b]) => Math.min(b, c.right) - Math.max(a, c.x) > 0);
  for (let i = 0; i < cols.length - 1;) {
    const clash = rows.some((r) => r.cells.length > 1 && r.cells.some((c) => which(c) === i) && r.cells.some((c) => which(c) === i + 1));
    if (!clash) { cols[i][1] = Math.max(cols[i][1], cols[i + 1][1]); cols.splice(i + 1, 1); }
    else i++;
  }
  const colOf = (c) => {
    let best = -1, overlap = 0;
    cols.forEach(([a, b], i) => {
      const o = Math.min(b, c.right) - Math.max(a, c.x);
      if (o > overlap) { overlap = o; best = i; }
    });
    if (best >= 0) return best;
    // no overlap: the last column starting left of the cell
    let i = 0;
    cols.forEach(([a], k) => { if (a <= c.x) i = k; });
    return i;
  };
  for (const r of rows) {
    if (r.cells.length === 1) { r.cells[0].col = 0; continue; }
    let next = 0;
    for (const c of r.cells) {
      const col = Math.max(colOf(c), next);
      c.col = col;
      next = col + 1;
    }
  }
  return { rows, columns: cols.map((c) => c[0]) };
}

export function isNumberText(t) {
  return /^[-+(]?\s*[$€£¥₹]?\s*(RM\s*)?\d{1,3}([,\s]\d{3})*(\.\d+)?\s*%?\)?$|^[-+]?\d+(\.\d+)?%?$/i.test(String(t).trim());
}

/** "1,234.50" → 1234.5, "(12)" → -12, "15%" → 0.15. Returns null for non-numbers. */
export function parseNumber(t) {
  const s = String(t).trim();
  if (!isNumberText(s)) return null;
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s);
  const pct = /%\)?$/.test(s);
  const n = Number(s.replace(/[^\d.]/g, ''));
  if (!Number.isFinite(n)) return null;
  return (neg ? -n : n) / (pct ? 100 : 1);
}
