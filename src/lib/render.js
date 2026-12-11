/**
 * Browser-only helpers built on pdf.js: thumbnails, rasterising pages,
 * text extraction, and the raster-based tools (compress, grayscale, to JPG).
 */
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { pdfFromPageImages } from '../core/ops.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

/** Open a PDF with pdf.js. A copy of the bytes is passed (pdf.js detaches buffers). */
export async function openPdf(bytes, password) {
  const task = pdfjsLib.getDocument({ data: bytes.slice(0), password, isEvalSupported: false });
  try {
    return await task.promise;
  } catch (err) {
    if (err?.name === 'PasswordException') {
      const e = new Error(password ? 'Incorrect password.' : 'This PDF is password protected.');
      e.code = 'ENCRYPTED';
      throw e;
    }
    throw err;
  }
}

/** Render one page (1-based) to a new canvas at `scale` (1 = 72 dpi). */
export async function renderPage(pdf, pageNumber, scale = 1, { grayscale = false, background = '#ffffff' } = {}) {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d', { willReadFrequently: grayscale });
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: ctx, viewport }).promise;
  if (grayscale) toGray(ctx, canvas.width, canvas.height);
  const base = page.getViewport({ scale: 1 });
  page.cleanup();
  return { canvas, width: base.width, height: base.height };
}

function toGray(ctx, w, h) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    d[i] = d[i + 1] = d[i + 2] = y;
  }
  ctx.putImageData(img, 0, 0);
}

/** Thumbnail as a data URL, scaled to fit `maxWidth` CSS pixels. */
export async function thumbnail(pdf, pageNumber, maxWidth = 160) {
  const page = await pdf.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const { canvas } = await renderPage(pdf, pageNumber, (maxWidth / base.width) * dpr);
  return canvas.toDataURL('image/jpeg', 0.8);
}

export function canvasToBytes(canvas, type = 'image/jpeg', quality = 0.85) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) return reject(new Error('Could not encode image.'));
      resolve(new Uint8Array(await blob.arrayBuffer()));
    }, type, quality);
  });
}

/**
 * Rasterise every page and rebuild the PDF. Used by compress and grayscale.
 * opts: { dpi, quality, grayscale, onProgress(done,total) }
 */
export async function rasterizePdf(bytes, opts = {}) {
  const pdf = await openPdf(bytes);
  const scale = (opts.dpi || 150) / 72;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const { canvas, width, height } = await renderPage(pdf, i, scale, { grayscale: opts.grayscale });
    const img = await canvasToBytes(canvas, 'image/jpeg', opts.quality ?? 0.75);
    canvas.width = canvas.height = 0;
    pages.push({ bytes: img, type: 'jpg', width, height });
    opts.onProgress?.(i, pdf.numPages);
  }
  const meta = await pdf.getMetadata().catch(() => null);
  closePdf(pdf);
  return pdfFromPageImages(pages, { title: meta?.info?.Title });
}

/** Render pages to images. Returns [{ name, bytes, mime }]. */
export async function pdfToImages(bytes, { format = 'jpeg', dpi = 150, quality = 0.9, pages, onProgress } = {}) {
  const pdf = await openPdf(bytes);
  const list = pages?.length ? pages.map((i) => i + 1) : Array.from({ length: pdf.numPages }, (_, i) => i + 1);
  const mime = format === 'png' ? 'image/png' : 'image/jpeg';
  const out = [];
  for (let k = 0; k < list.length; k++) {
    const { canvas } = await renderPage(pdf, list[k], dpi / 72);
    out.push({ page: list[k], bytes: await canvasToBytes(canvas, mime, quality), mime });
    canvas.width = canvas.height = 0;
    onProgress?.(k + 1, list.length);
  }
  closePdf(pdf);
  return out;
}

/** Extract plain text, page by page. */
export async function extractText(bytes, onProgress) {
  const pdf = await openPdf(bytes);
  const parts = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    let line = '';
    let lastY = null;
    const lines = [];
    for (const item of content.items) {
      if (!('str' in item)) continue;
      const y = item.transform[5];
      if (lastY !== null && Math.abs(y - lastY) > 2) {
        lines.push(line);
        line = '';
      }
      line += item.str;
      if (item.hasEOL) {
        lines.push(line);
        line = '';
        lastY = null;
        continue;
      }
      lastY = y;
    }
    if (line) lines.push(line);
    parts.push(`--- Page ${i} ---\n${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}`);
    onProgress?.(i, pdf.numPages);
  }
  closePdf(pdf);
  return parts.join('\n\n') + '\n';
}

/**
 * Turn any browser-decodable image file into JPEG/PNG bytes pdf-lib can embed.
 * JPEG and PNG pass through untouched.
 */
export async function normalizeImage(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name)) return { bytes, type: 'jpg' };
  if (file.type === 'image/png' || /\.png$/i.test(file.name)) return { bytes, type: 'png' };
  const bmp = await createImageBitmap(new Blob([bytes], { type: file.type }));
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  canvas.getContext('2d').drawImage(bmp, 0, 0);
  return { bytes: await canvasToBytes(canvas, 'image/png'), type: 'png' };
}

/** Release a document opened with openPdf (pdf.js v5+ closes via the loading task). */
export function closePdf(pdf) {
  if (!pdf) return;
  try {
    (pdf.loadingTask?.destroy ?? pdf.destroy)?.call(pdf.loadingTask ?? pdf);
  } catch { /* already closed */ }
}
