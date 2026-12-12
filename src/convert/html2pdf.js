/**
 * HTML → PDF with two engines:
 *  - Desktop app (Electron): Chromium's own print engine through the preload
 *    bridge `window.afadDesktop.htmlToPdf`. Real, selectable text and vectors.
 *  - Browser: render the page in a script-less iframe and capture it with
 *    html2canvas, one image per page. Looks the same, text is not selectable.
 *
 * Page geometry comes from options so both engines agree:
 *   { page: 'A4'|'Letter'|'Legal'|'A3'|{ width, height } (pt), landscape, margin (pt) }
 * A document whose content is already split into fixed pages marks each one
 * with class "afad-page" and passes margin 0 and an explicit page size.
 */
import { PDFDocument } from '@cantoo/pdf-lib';
import { PAGE_SIZES } from '../core/ops.js';
import { canvasToBytes } from '../lib/render.js';

export const desktop = () => (typeof window !== 'undefined' ? window.afadDesktop : null) || null;

export function pageGeometry(opts = {}) {
  let w, h;
  if (opts.page && typeof opts.page === 'object') ({ width: w, height: h } = opts.page);
  else [w, h] = PAGE_SIZES[opts.page] || PAGE_SIZES.A4;
  if (opts.landscape && w < h) [w, h] = [h, w];
  return { width: w, height: h, margin: Math.max(0, Number(opts.margin ?? 40)) };
}

/** Remove anything that could run code or reach out when the HTML is rendered. */
export function sanitizeHtml(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, iframe, frame, frameset, object, embed, applet, meta[http-equiv], base, link[rel=import]').forEach((n) => n.remove());
  for (const el of doc.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      const name = a.name.toLowerCase();
      if (name.startsWith('on')) el.removeAttribute(a.name);
      else if (['href', 'src', 'action', 'formaction', 'xlink:href'].includes(name) && /^\s*javascript:/i.test(a.value)) el.removeAttribute(a.name);
    }
  }
  return '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
}

/** Wrap a body fragment in a complete document with page CSS. */
export function wrapDocument(body, { css = '', title = 'Document', ...geo } = {}) {
  const g = pageGeometry(geo);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
@page { size: ${g.width}pt ${g.height}pt; margin: ${g.margin}pt; }
html, body { margin: 0; padding: 0; background: #fff; }
body { color: #111; font: 11pt/1.45 Calibri, Carlito, 'Segoe UI', Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
img, svg { max-width: 100%; }
.afad-page { break-after: page; page-break-after: always; position: relative; overflow: hidden; }
.afad-page:last-child { break-after: auto; page-break-after: auto; }
${css}
</style></head><body>${body}</body></html>`;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export async function htmlToPdf(html, opts = {}, onProgress) {
  const safe = sanitizeHtml(html);
  const g = pageGeometry(opts);
  const app = desktop();
  if (app?.htmlToPdf) {
    onProgress?.(0.3);
    const bytes = await app.htmlToPdf(safe, { width: g.width, height: g.height, margin: g.margin });
    onProgress?.(1);
    return new Uint8Array(bytes);
  }
  return rasterHtmlToPdf(safe, g, onProgress);
}

// ------------------------------------------------------------ browser engine

const PX = 96 / 72; // CSS px per pt

async function rasterHtmlToPdf(html, g, onProgress) {
  const { default: html2canvas } = await import('html2canvas');
  const contentW = Math.round((g.width - 2 * g.margin) * PX);
  const contentH = Math.round((g.height - 2 * g.margin) * PX);

  // Script-less, same-origin frame so we can read its DOM but nothing in it runs.
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin');
  Object.assign(frame.style, { position: 'fixed', left: '-20000px', top: '0', width: `${contentW}px`, height: `${contentH}px`, border: '0', visibility: 'hidden' });
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    doc.open();
    doc.write(html.replace('</head>', '<style>@page{margin:0}body{width:' + contentW + 'px}</style></head>'));
    doc.close();
    await waitForLoad(frame, doc);

    const out = await PDFDocument.create();
    const scale = 2;
    const fixed = [...doc.querySelectorAll('.afad-page')];
    const opts = { scale, backgroundColor: '#ffffff', useCORS: true, logging: false, windowWidth: contentW };

    if (fixed.length) {
      for (const [i, el] of fixed.entries()) {
        const canvas = await html2canvas(el, { ...opts, width: el.offsetWidth, height: el.offsetHeight });
        await addImagePage(out, canvas, g, 0, canvas.height);
        onProgress?.((i + 1) / fixed.length);
      }
    } else {
      frame.style.height = `${Math.max(contentH, doc.documentElement.scrollHeight)}px`;
      const canvas = await html2canvas(doc.body, { ...opts, height: doc.body.scrollHeight, windowHeight: doc.body.scrollHeight });
      const sliceH = contentH * scale;
      const breaks = pageBreaks(doc, contentH).map((y) => y * scale);
      const safe = safeCuts(doc).map((y) => y * scale);
      let y = 0;
      let n = 0;
      const total = Math.max(1, Math.ceil(canvas.height / sliceH));
      while (y < canvas.height - 2) {
        // prefer a forced break, else cut at the page height
        let end = Math.min(canvas.height, y + sliceH);
        const forced = breaks.find((b) => b > y + 4 && b < end);
        if (forced) end = forced;
        else if (end < canvas.height) {
          // cut between rows/paragraphs rather than through a line of text
          let best = 0;
          for (const c of safe) { if (c > y + sliceH * 0.6 && c <= end) best = c; else if (c > end) break; }
          if (best) end = best;
        }
        await addImagePage(out, canvas, g, y, end);
        y = end;
        onProgress?.(Math.min(1, ++n / total));
      }
    }
    out.setProducer('AFAD PDF');
    return out.save({ useObjectStreams: true });
  } finally {
    frame.remove();
  }
}

/** Bottoms of rows and blocks: places where a page can end without slicing text. */
function safeCuts(doc) {
  const sy = doc.defaultView.scrollY;
  const ys = new Set();
  for (const el of doc.body.querySelectorAll('tr, p, li, h1, h2, h3, h4, h5, h6, img, pre, blockquote, figure, table, hr, dt, dd')) {
    const r = el.getBoundingClientRect();
    if (r.height > 0) ys.add(Math.round(r.bottom + sy));
  }
  return [...ys].sort((a, b) => a - b);
}

function pageBreaks(doc, pageH) {
  const ys = [];
  for (const el of doc.querySelectorAll('.afad-break, .afad-sheet + .afad-sheet, h1.afad-newpage')) {
    const y = el.getBoundingClientRect().top + doc.defaultView.scrollY;
    if (y > 0) ys.push(y);
  }
  return ys.sort((a, b) => a - b).filter((y, i, a) => i === 0 || y - a[i - 1] > pageH * 0.05);
}

async function addImagePage(pdf, canvas, g, y0, y1) {
  const slice = document.createElement('canvas');
  slice.width = canvas.width;
  slice.height = Math.max(1, Math.round(y1 - y0));
  const ctx = slice.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, slice.width, slice.height);
  ctx.drawImage(canvas, 0, y0, canvas.width, slice.height, 0, 0, slice.width, slice.height);
  const img = await pdf.embedJpg(await canvasToBytes(slice, 'image/jpeg', 0.9));
  const page = pdf.addPage([g.width, g.height]);
  const w = g.width - 2 * g.margin;
  const h = (slice.height / slice.width) * w;
  page.drawImage(img, { x: g.margin, y: g.height - g.margin - h, width: w, height: h });
  slice.width = slice.height = 0;
}

function waitForLoad(frame, doc) {
  return new Promise((resolve) => {
    const imgs = [...doc.images].filter((i) => !i.complete);
    let left = imgs.length;
    const done = () => (doc.fonts?.ready || Promise.resolve()).then(() => setTimeout(resolve, 60));
    if (!left) return done();
    const tick = () => { if (--left <= 0) done(); };
    imgs.forEach((i) => { i.addEventListener('load', tick, { once: true }); i.addEventListener('error', tick, { once: true }); });
    setTimeout(done, 8000); // never hang on a missing image
  });
}
