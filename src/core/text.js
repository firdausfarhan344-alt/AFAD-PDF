import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import { PAGE_SIZES } from './ops.js';

const FONTS = { helvetica: StandardFonts.Helvetica, times: StandardFonts.TimesRoman, courier: StandardFonts.Courier };

/**
 * Lay out plain text onto pages with word wrapping. Standard PDF fonts only
 * cover Latin-1 (WinAnsi), so characters they cannot draw become "?".
 */
export async function textToPdf(text, opts = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(FONTS[opts.font] || StandardFonts.Helvetica);
  const size = Number(opts.fontSize) || 11;
  const [pw, ph] = PAGE_SIZES[opts.pageSize] || PAGE_SIZES.A4;
  const margin = 56;
  const lineH = size * 1.4;
  const maxW = pw - margin * 2;

  const ok = new Map();
  const safe = (s) => [...s].map((ch) => {
    if (!ok.has(ch)) {
      try { font.encodeText(ch); ok.set(ch, true); } catch { ok.set(ch, false); }
    }
    return ok.get(ch) ? ch : '?';
  }).join('');
  const width = (s) => font.widthOfTextAtSize(s, size);

  const lines = [];
  for (const para of String(text).replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n')) {
    const words = safe(para).split(/(\s+)/);
    let line = '';
    for (const w of words) {
      if (width(line + w) <= maxW) { line += w; continue; }
      if (line.trim()) lines.push(line.trimEnd());
      line = w.trimStart();
      while (width(line) > maxW) { // break very long words
        let cut = line.length;
        while (cut > 1 && width(line.slice(0, cut)) > maxW) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line.trimEnd());
  }

  const perPage = Math.max(1, Math.floor((ph - margin * 2) / lineH));
  for (let i = 0; i < lines.length; i += perPage) {
    const page = doc.addPage([pw, ph]);
    lines.slice(i, i + perPage).forEach((ln, k) => {
      if (ln) page.drawText(ln, { x: margin, y: ph - margin - size - k * lineH, size, font });
    });
  }
  doc.setProducer('AFAD PDF');
  return doc.save({ useObjectStreams: true });
}
