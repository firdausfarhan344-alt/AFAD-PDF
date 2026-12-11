/**
 * Parse a human page-range string such as "1-3, 5, 8-" into groups of
 * zero-based page indices. Pages are 1-based in the input.
 *
 *   parseRanges("1-3,5", 10)  -> [[0,1,2],[4]]
 *   parseRanges("8-", 10)     -> [[7,8,9]]
 *   parseRanges("-2", 10)     -> [[0,1]]
 *
 * Throws an Error with a readable message on invalid input.
 */
export function parseRanges(input, pageCount) {
  const text = String(input ?? '').trim();
  if (!text) throw new Error('Please enter at least one page or range.');
  const groups = [];
  for (const rawPart of text.split(',')) {
    const part = rawPart.trim();
    if (!part) continue;
    const m = part.match(/^(\d*)\s*(?:-\s*(\d*))?$/);
    if (!m || (m[1] === '' && m[2] === undefined)) {
      throw new Error(`"${part}" is not a valid page or range.`);
    }
    const hasDash = part.includes('-');
    let start = m[1] === '' ? 1 : parseInt(m[1], 10);
    let end = hasDash ? (m[2] === '' || m[2] === undefined ? pageCount : parseInt(m[2], 10)) : start;
    if (start < 1 || end < 1) throw new Error(`Page numbers start at 1 ("${part}").`);
    if (start > pageCount || end > pageCount) {
      throw new Error(`"${part}" is outside the document (it has ${pageCount} page${pageCount === 1 ? '' : 's'}).`);
    }
    const group = [];
    if (start <= end) for (let i = start; i <= end; i++) group.push(i - 1);
    else for (let i = start; i >= end; i--) group.push(i - 1);
    groups.push(group);
  }
  if (!groups.length) throw new Error('Please enter at least one page or range.');
  return groups;
}

/** Flattened, de-duplicated, sorted set of page indices from a range string. */
export function parsePageSet(input, pageCount) {
  const set = new Set(parseRanges(input, pageCount).flat());
  return [...set].sort((a, b) => a - b);
}

/** Compress a list of zero-based indices into a "1-3, 5" style string. */
export function formatRanges(indices) {
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    let end = start;
    while (i + 1 < sorted.length && sorted[i + 1] === end + 1) end = sorted[++i];
    out.push(start === end ? `${start + 1}` : `${start + 1}-${end + 1}`);
  }
  return out.join(', ');
}
