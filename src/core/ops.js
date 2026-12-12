/**
 * Pure PDF operations built on pdf-lib (the @cantoo fork, which adds
 * encryption/decryption). Nothing here touches the DOM, so every function
 * runs in the browser and in Node (see tests/).
 *
 * Inputs are Uint8Array/ArrayBuffer PDF bytes; outputs are Uint8Array bytes.
 */
import { PDFDocument, StandardFonts, rgb, degrees, PDFTextField, PDFCheckBox, PDFDropdown, PDFOptionList, PDFRadioGroup } from '@cantoo/pdf-lib';

// field kinds by class (constructor names do not survive minification)
const fieldType = (f) => (f instanceof PDFTextField ? 'TextField' : f instanceof PDFCheckBox ? 'CheckBox' : f instanceof PDFDropdown ? 'Dropdown'
  : f instanceof PDFOptionList ? 'OptionList' : f instanceof PDFRadioGroup ? 'RadioGroup' : 'Other');
import { parseRanges, parsePageSet } from './ranges.js';

const LOAD_OPTS = { ignoreEncryption: false, updateMetadata: false };

export async function load(bytes, password) {
  try {
    return await PDFDocument.load(bytes, password ? { ...LOAD_OPTS, password } : LOAD_OPTS);
  } catch (err) {
    if (err && err.constructor && err.constructor.name === 'EncryptedPDFError') {
      const e = new Error('This PDF is password protected. Use the "Unlock PDF" tool first.');
      e.code = 'ENCRYPTED';
      throw e;
    }
    throw err;
  }
}

export async function pageCount(bytes) {
  return (await load(bytes)).getPageCount();
}

async function save(doc) {
  return doc.save({ useObjectStreams: true });
}

/** Build a new document from (doc, pageIndex) pairs. */
async function assemble(parts, { rotateBy } = {}) {
  const out = await PDFDocument.create();
  for (const { doc, indices } of parts) {
    const copied = await out.copyPages(doc, indices);
    copied.forEach((p, i) => {
      if (rotateBy) {
        const extra = rotateBy(indices[i]);
        if (extra) p.setRotation(degrees(norm(p.getRotation().angle + extra)));
      }
      out.addPage(p);
    });
  }
  return out;
}

const norm = (a) => ((Math.round(a / 90) * 90) % 360 + 360) % 360;

// ---------------------------------------------------------------- organize

/** Merge several PDFs (in order) into one. */
export async function merge(list) {
  if (!list.length) throw new Error('Add at least one PDF.');
  const parts = [];
  for (const bytes of list) {
    const doc = await load(bytes);
    parts.push({ doc, indices: doc.getPageIndices() });
  }
  return save(await assemble(parts));
}

/**
 * Split a PDF.
 *  mode "ranges": opts.ranges = "1-3, 4-6" -> one file per range
 *  mode "every":  opts.every  = N          -> chunks of N pages
 *  mode "merge-ranges": all ranges into one file (= extract)
 * Returns [{ name, bytes }]
 */
export async function split(bytes, opts = {}) {
  const doc = await load(bytes);
  const n = doc.getPageCount();
  let groups;
  if (opts.mode === 'every') {
    const size = Math.max(1, parseInt(opts.every, 10) || 1);
    groups = [];
    for (let i = 0; i < n; i += size) groups.push(range(i, Math.min(n, i + size)));
  } else {
    groups = parseRanges(opts.ranges, n);
  }
  if (opts.mode === 'merge-ranges') groups = [groups.flat()];
  const results = [];
  for (const g of groups) {
    const out = await assemble([{ doc, indices: g }]);
    const label = g.length === 1 ? `page-${g[0] + 1}` : `pages-${g[0] + 1}-${g[g.length - 1] + 1}`;
    results.push({ label, bytes: await save(out) });
  }
  return results;
}

/** Keep only the given pages ("1-3, 7"), in document order. */
export async function extractPages(bytes, ranges) {
  const doc = await load(bytes);
  const keep = parsePageSet(ranges, doc.getPageCount());
  return save(await assemble([{ doc, indices: keep }]));
}

/** Remove the given pages. */
export async function removePages(bytes, ranges) {
  const doc = await load(bytes);
  const n = doc.getPageCount();
  const drop = new Set(parsePageSet(ranges, n));
  const keep = range(0, n).filter((i) => !drop.has(i));
  if (!keep.length) throw new Error('You cannot remove every page of the document.');
  return save(await assemble([{ doc, indices: keep }]));
}

/**
 * Rebuild a document from a page plan:
 *   [{ src: 3, rotate: 90 }, { blank: true }, { src: 0 }]
 */
export async function organize(bytes, plan) {
  const doc = await load(bytes);
  if (!plan.length) throw new Error('The document must keep at least one page.');
  const out = await PDFDocument.create();
  let lastSize = doc.getPage(0).getSize();
  for (const item of plan) {
    if (item.blank) {
      out.addPage([lastSize.width, lastSize.height]);
      continue;
    }
    const [p] = await out.copyPages(doc, [item.src]);
    if (item.rotate) p.setRotation(degrees(norm(p.getRotation().angle + item.rotate)));
    lastSize = p.getSize();
    out.addPage(p);
  }
  return save(out);
}

/** Rotate pages by angle (90/180/270). pages = "all" or a range string. */
export async function rotate(bytes, angle, pages = 'all') {
  const doc = await load(bytes);
  const n = doc.getPageCount();
  const targets = pages === 'all' || !String(pages).trim() ? range(0, n) : parsePageSet(pages, n);
  for (const i of targets) {
    const p = doc.getPage(i);
    p.setRotation(degrees(norm(p.getRotation().angle + Number(angle))));
  }
  return save(doc);
}

// ------------------------------------------------------------------ edit

const FONTS = {
  helvetica: StandardFonts.Helvetica,
  'helvetica-bold': StandardFonts.HelveticaBold,
  times: StandardFonts.TimesRoman,
  'times-bold': StandardFonts.TimesRomanBold,
  courier: StandardFonts.Courier,
};

export function hexToRgb(hex) {
  const m = String(hex || '#000000').replace('#', '').match(/^([0-9a-f]{6})$/i);
  const v = m ? parseInt(m[1], 16) : 0;
  return rgb(((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255);
}

/**
 * Describe the page as it is *displayed* (after /Rotate), and give a
 * function that maps visual coordinates (origin bottom-left of what the
 * reader sees) to PDF user-space, plus the angle offset for drawing.
 */
export function visualFrame(page) {
  const box = page.getCropBox();
  const rot = norm(page.getRotation().angle);
  const { x: x0, y: y0, width: W, height: H } = box;
  const swap = rot === 90 || rot === 270;
  const vw = swap ? H : W;
  const vh = swap ? W : H;
  const map = (vx, vy) => {
    switch (rot) {
      case 90: return { x: x0 + W - vy, y: y0 + vx };
      case 180: return { x: x0 + W - vx, y: y0 + H - vy };
      case 270: return { x: x0 + vy, y: y0 + H - vx };
      default: return { x: x0 + vx, y: y0 + vy };
    }
  };
  return { width: vw, height: vh, rotation: rot, map };
}

/** Draw text whose bottom-left is at visual (vx, vy), at visual angle a. */
function drawTextVisual(page, text, { vx, vy, angle = 0, ...rest }) {
  const f = visualFrame(page);
  const { x, y } = f.map(vx, vy);
  page.drawText(text, { x, y, rotate: degrees(angle + f.rotation), ...rest });
}

const rotVec = (x, y, deg) => {
  const r = (deg * Math.PI) / 180;
  return { x: x * Math.cos(r) - y * Math.sin(r), y: x * Math.sin(r) + y * Math.cos(r) };
};

/**
 * Text watermark.
 * opts: { text, fontSize, color, opacity, angle, position: 'center'|'tile'|'top'|'bottom', font, pages }
 */
export async function watermark(bytes, opts) {
  const text = String(opts.text || '').trim();
  if (!text) throw new Error('Enter the watermark text.');
  const doc = await load(bytes);
  const font = await doc.embedFont(FONTS[opts.font] || StandardFonts.HelveticaBold);
  const size = Number(opts.fontSize) || 48;
  const angle = Number(opts.angle ?? 45);
  const color = hexToRgb(opts.color || '#d33a2c');
  const opacity = Math.min(1, Math.max(0, Number(opts.opacity ?? 0.3)));
  const n = doc.getPageCount();
  const targets = !opts.pages || opts.pages === 'all' ? range(0, n) : parsePageSet(opts.pages, n);
  const tw = font.widthOfTextAtSize(text, size);
  const th = font.heightAtSize(size, { descender: false });

  for (const i of targets) {
    const page = doc.getPage(i);
    const f = visualFrame(page);
    const centers = [];
    if (opts.position === 'tile') {
      const stepX = tw * Math.abs(Math.cos((angle * Math.PI) / 180)) + size * 3;
      const stepY = size * 5;
      for (let cy = stepY / 2; cy < f.height + stepY; cy += stepY)
        for (let cx = (Math.round(cy / stepY) % 2) * (stepX / 2); cx < f.width + stepX; cx += stepX)
          centers.push([cx, cy]);
    } else if (opts.position === 'top') centers.push([f.width / 2, f.height - size * 1.5]);
    else if (opts.position === 'bottom') centers.push([f.width / 2, size * 1.5]);
    else centers.push([f.width / 2, f.height / 2]);

    for (const [cx, cy] of centers) {
      const off = rotVec(tw / 2, th / 2, angle);
      drawTextVisual(page, text, {
        vx: cx - off.x, vy: cy - off.y, angle, size, font, color, opacity,
      });
    }
  }
  return save(doc);
}

/**
 * Page numbers.
 * opts: { position: 'bottom-center' etc., format: 'Page {n} of {total}', start, fontSize, margin, color, from, to }
 */
export async function addPageNumbers(bytes, opts = {}) {
  const doc = await load(bytes);
  const font = await doc.embedFont(FONTS[opts.font] || StandardFonts.Helvetica);
  const size = Number(opts.fontSize) || 11;
  const margin = Number(opts.margin ?? 28);
  const color = hexToRgb(opts.color || '#333333');
  const start = Number.isFinite(Number(opts.start)) ? Number(opts.start) : 1;
  const fmt = opts.format || '{n}';
  const n = doc.getPageCount();
  const targets = !opts.pages || opts.pages === 'all' ? range(0, n) : parsePageSet(opts.pages, n);
  const total = targets.length + start - 1;
  const [vert, horiz] = String(opts.position || 'bottom-center').split('-');

  targets.forEach((pageIndex, k) => {
    const page = doc.getPage(pageIndex);
    const f = visualFrame(page);
    const label = fmt.replaceAll('{n}', String(start + k)).replaceAll('{total}', String(total));
    const w = font.widthOfTextAtSize(label, size);
    const vx = horiz === 'left' ? margin : horiz === 'right' ? f.width - margin - w : (f.width - w) / 2;
    const vy = vert === 'top' ? f.height - margin - size : margin;
    drawTextVisual(page, label, { vx, vy, size, font, color });
  });
  return save(doc);
}

/**
 * Place an image (PNG/JPEG bytes) on a page.
 * placement: { page, x, y, width } in *fractions* of the visual page
 * (x,y = top-left corner, measured from top-left), so the UI can work in
 * screen space without knowing PDF units.
 */
export async function placeImage(bytes, image, placements) {
  const doc = await load(bytes);
  const img = image.type === 'png' ? await doc.embedPng(image.bytes) : await doc.embedJpg(image.bytes);
  const ratio = img.height / img.width;
  for (const pl of placements) {
    const page = doc.getPage(pl.page);
    const f = visualFrame(page);
    const w = pl.width * f.width;
    const h = w * ratio;
    const vx = pl.x * f.width;
    const vy = f.height - pl.y * f.height - h; // bottom-left in visual space
    const { x, y } = f.map(vx, vy);
    page.drawImage(img, { x, y, width: w, height: h, rotate: degrees(f.rotation) });
  }
  return save(doc);
}

/**
 * Crop by margins (in PDF points) on the visual sides of the page.
 * margins: { top, right, bottom, left }, pages: 'all' | range string
 */
export async function crop(bytes, margins, pages = 'all') {
  const doc = await load(bytes);
  const n = doc.getPageCount();
  const targets = pages === 'all' || !String(pages).trim() ? range(0, n) : parsePageSet(pages, n);
  const m = Object.fromEntries(['top', 'right', 'bottom', 'left'].map((k) => [k, Math.max(0, Number(margins[k]) || 0)]));
  for (const i of targets) {
    const page = doc.getPage(i);
    const rot = norm(page.getRotation().angle);
    // translate visual sides to user-space sides
    const side = {
      0: { left: m.left, right: m.right, bottom: m.bottom, top: m.top },
      90: { left: m.top, right: m.bottom, bottom: m.left, top: m.right },
      180: { left: m.right, right: m.left, bottom: m.top, top: m.bottom },
      270: { left: m.bottom, right: m.top, bottom: m.right, top: m.left },
    }[rot];
    const b = page.getCropBox();
    const w = b.width - side.left - side.right;
    const h = b.height - side.top - side.bottom;
    if (w < 10 || h < 10) throw new Error(`The margins are larger than page ${i + 1}.`);
    page.setCropBox(b.x + side.left, b.y + side.bottom, w, h);
  }
  return save(doc);
}

// ------------------------------------------------------------- metadata

export async function getMetadata(bytes) {
  const doc = await load(bytes);
  return {
    title: doc.getTitle() || '',
    author: doc.getAuthor() || '',
    subject: doc.getSubject() || '',
    keywords: doc.getKeywords() || '',
    creator: doc.getCreator() || '',
    producer: doc.getProducer() || '',
    pages: doc.getPageCount(),
  };
}

export async function setMetadata(bytes, meta) {
  const doc = await load(bytes);
  doc.setTitle(meta.title ?? '');
  doc.setAuthor(meta.author ?? '');
  doc.setSubject(meta.subject ?? '');
  doc.setKeywords(String(meta.keywords ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  if (meta.creator !== undefined) doc.setCreator(meta.creator);
  doc.setProducer('AFAD PDF');
  doc.setModificationDate(new Date());
  return save(doc);
}

// ------------------------------------------------------------- security

export async function isEncrypted(bytes) {
  try {
    await PDFDocument.load(bytes, LOAD_OPTS);
    return false;
  } catch (err) {
    return err?.constructor?.name === 'EncryptedPDFError';
  }
}

/**
 * Password-protect a PDF.
 * opts: { userPassword, ownerPassword?, allowPrinting, allowCopying, allowModifying }
 */
export async function protect(bytes, opts) {
  if (!opts.userPassword) throw new Error('Enter a password.');
  const doc = await load(bytes);
  doc.encrypt({
    userPassword: opts.userPassword,
    ownerPassword: opts.ownerPassword || opts.userPassword,
    permissions: {
      printing: opts.allowPrinting === false ? false : 'highResolution',
      copying: opts.allowCopying !== false,
      modifying: opts.allowModifying !== false,
      annotating: opts.allowModifying !== false,
      fillingForms: true,
      contentAccessibility: true,
      documentAssembly: opts.allowModifying !== false,
    },
  });
  return doc.save({ useObjectStreams: false });
}

/** Remove the password from a PDF (requires the password). */
export async function unlock(bytes, password) {
  let src;
  try {
    src = await PDFDocument.load(bytes, { ...LOAD_OPTS, password: password || '' });
  } catch (err) {
    throw new Error('Could not open the PDF. Check the password and try again.');
  }
  const out = await assemble([{ doc: src, indices: src.getPageIndices() }]);
  copyInfo(src, out);
  return save(out);
}

/** Rebuild a damaged PDF by re-reading every page it can into a fresh file. */
export async function repair(bytes) {
  let src;
  try {
    src = await PDFDocument.load(bytes, { ignoreEncryption: true, throwOnInvalidObject: false, updateMetadata: false });
  } catch (err) {
    throw new Error('This file is too damaged to read: ' + (err.message || err));
  }
  const out = await PDFDocument.create();
  let recovered = 0;
  for (const i of src.getPageIndices()) {
    try {
      const [p] = await out.copyPages(src, [i]);
      out.addPage(p);
      recovered++;
    } catch { /* skip broken page */ }
  }
  if (!recovered) throw new Error('No readable pages were found in this file.');
  copyInfo(src, out);
  return { bytes: await save(out), recovered, total: src.getPageCount() };
}

function copyInfo(src, out) {
  try {
    if (src.getTitle()) out.setTitle(src.getTitle());
    if (src.getAuthor()) out.setAuthor(src.getAuthor());
    if (src.getSubject()) out.setSubject(src.getSubject());
  } catch { /* ignore */ }
}

// ------------------------------------------------------------- convert

export const PAGE_SIZES = {
  A4: [595.28, 841.89],
  A3: [841.89, 1190.55],
  A5: [419.53, 595.28],
  Letter: [612, 792],
  Legal: [612, 1008],
};

/**
 * Images (already JPEG or PNG bytes) to PDF.
 * images: [{ bytes, type: 'jpg'|'png' }]
 * opts: { pageSize: 'fit'|'A4'|..., orientation: 'auto'|'portrait'|'landscape', margin (pt) }
 */
export async function imagesToPdf(images, opts = {}) {
  if (!images.length) throw new Error('Add at least one image.');
  const doc = await PDFDocument.create();
  const margin = Math.max(0, Number(opts.margin) || 0);
  for (const im of images) {
    const img = im.type === 'png' ? await doc.embedPng(im.bytes) : await doc.embedJpg(im.bytes);
    let pw, ph;
    if (!opts.pageSize || opts.pageSize === 'fit') {
      pw = img.width + margin * 2;
      ph = img.height + margin * 2;
    } else {
      [pw, ph] = PAGE_SIZES[opts.pageSize] || PAGE_SIZES.A4;
      const landscape = opts.orientation === 'landscape' || (opts.orientation !== 'portrait' && img.width > img.height);
      if (landscape) [pw, ph] = [ph, pw];
    }
    const page = doc.addPage([pw, ph]);
    const scale = Math.min((pw - margin * 2) / img.width, (ph - margin * 2) / img.height);
    const w = img.width * scale;
    const h = img.height * scale;
    page.drawImage(img, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
  }
  doc.setProducer('AFAD PDF');
  return save(doc);
}

/**
 * Build a PDF from pre-rendered page images, keeping each page's visual size.
 * pages: [{ bytes, type, width, height }] (width/height in PDF points)
 */
export async function pdfFromPageImages(pages, info) {
  const doc = await PDFDocument.create();
  for (const pg of pages) {
    const img = pg.type === 'png' ? await doc.embedPng(pg.bytes) : await doc.embedJpg(pg.bytes);
    const page = doc.addPage([pg.width, pg.height]);
    page.drawImage(img, { x: 0, y: 0, width: pg.width, height: pg.height });
  }
  if (info?.title) doc.setTitle(info.title);
  doc.setProducer('AFAD PDF');
  return save(doc);
}

/** Lossless re-save with object streams (light compression). */
export async function optimize(bytes) {
  const doc = await load(bytes);
  return save(doc);
}

function range(a, b) {
  const out = [];
  for (let i = a; i < b; i++) out.push(i);
  return out;
}

// ------------------------------------------------------------- annotate

/**
 * Burn annotations into the page content. Coordinates are in PDF points on
 * the page *as displayed* (after /Rotate), origin at the top-left corner.
 *   { type: 'highlight'|'rect'|'redact', page, x, y, w, h, color, width }
 *   { type: 'ink', page, points: [[x, y], ...], color, width }
 *   { type: 'text', page, x, y, text, size, color }   (x, y = top-left of the text)
 */
export async function annotate(bytes, annots) {
  const doc = await load(bytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const n = doc.getPageCount();
  for (const a of annots) {
    if (!(a.page >= 0 && a.page < n)) continue;
    const page = doc.getPage(a.page);
    const f = visualFrame(page);
    const toUser = (x, y) => f.map(x, f.height - y); // top-left visual → user space
    const color = hexToRgb(a.color || '#000000');
    if (a.type === 'highlight' || a.type === 'rect' || a.type === 'redact') {
      const p1 = toUser(a.x, a.y), p2 = toUser(a.x + a.w, a.y + a.h);
      const box = { x: Math.min(p1.x, p2.x), y: Math.min(p1.y, p2.y), width: Math.abs(p2.x - p1.x), height: Math.abs(p2.y - p1.y) };
      if (a.type === 'highlight') page.drawRectangle({ ...box, color: hexToRgb(a.color || '#ffe14d'), opacity: 0.38, blendMode: 'Multiply' });
      else if (a.type === 'redact') page.drawRectangle({ ...box, color: rgb(0, 0, 0) });
      else page.drawRectangle({ ...box, borderColor: color, borderWidth: a.width || 2 });
    } else if (a.type === 'ink') {
      const pts = (a.points || []).map(([x, y]) => toUser(x, y));
      for (let i = 1; i < pts.length; i++) {
        page.drawLine({ start: pts[i - 1], end: pts[i], thickness: a.width || 2, color, lineCap: 1 });
      }
    } else if (a.type === 'text' && a.text) {
      const size = a.size || 14;
      String(a.text).split('\n').forEach((line, i) => {
        const safe = [...line].map((ch) => { try { font.encodeText(ch); return ch; } catch { return '?'; } }).join('');
        const { x, y } = toUser(a.x, a.y + size * (i + 0.85) * 1.2);
        page.drawText(safe, { x, y, size, font, color, rotate: degrees(f.rotation) });
      });
    }
  }
  return save(doc);
}

// ------------------------------------------------------------- forms

export async function getFormFields(bytes) {
  const doc = await load(bytes);
  let form;
  try { form = doc.getForm(); } catch { return []; }
  return form.getFields().map((field) => {
    const type = fieldType(field);
    const out = { name: field.getName(), type, readOnly: field.isReadOnly?.() || false };
    try {
      if (type === 'TextField') { out.value = field.getText() || ''; out.multiline = field.isMultiline(); out.maxLength = field.getMaxLength(); }
      else if (type === 'CheckBox') out.value = field.isChecked();
      else if (type === 'Dropdown' || type === 'OptionList') { out.options = field.getOptions(); out.value = field.getSelected()[0] || ''; }
      else if (type === 'RadioGroup') { out.options = field.getOptions(); out.value = field.getSelected() || ''; }
    } catch { /* unreadable value */ }
    return out;
  }).filter((f) => ['TextField', 'CheckBox', 'Dropdown', 'OptionList', 'RadioGroup'].includes(f.type));
}

/** Fill fields by name. values: { name: string|boolean }. flatten: make the result non-editable. */
export async function fillForm(bytes, values, { flatten = false } = {}) {
  const doc = await load(bytes);
  const form = doc.getForm();
  for (const [name, value] of Object.entries(values)) {
    let field;
    try { field = form.getField(name); } catch { continue; }
    const type = fieldType(field);
    if (type === 'TextField') {
      const max = field.getMaxLength();
      field.setText(max ? String(value ?? '').slice(0, max) : String(value ?? ''));
    } else if (type === 'CheckBox') value ? field.check() : field.uncheck();
    else if ((type === 'Dropdown' || type === 'OptionList' || type === 'RadioGroup') && value) field.select(String(value));
  }
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  try { form.updateFieldAppearances(helv); } catch { /* keep existing appearances */ }
  if (flatten) form.flatten();
  return save(doc);
}
