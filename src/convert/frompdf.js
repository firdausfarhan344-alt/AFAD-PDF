/**
 * PDF → Word (.docx), PowerPoint (.pptx), Excel (.xlsx), HTML, SVG and DXF.
 *
 * Text is rebuilt as real, editable text with its position, size, weight and
 * colour. Pictures and shapes come from a render of the page without its
 * text (Word / PowerPoint / HTML) or as true vectors (SVG / DXF).
 */
import JSZip from 'jszip';
import { openPdf, closePdf } from '../lib/render.js';
import { readPage, renderLayer, isBlank, crop, canvasBytes, toLines, toParagraphs, toTable, parseNumber, flatten, bodySize } from './pdfread.js';

const FONT = { sans: 'Arial', serif: 'Times New Roman', mono: 'Courier New' };
const CSS_FONT = { sans: 'Arial, Helvetica, sans-serif', serif: "'Times New Roman', Times, serif", mono: "'Courier New', monospace" };
const EMU = 12700; // per point
const TWIP = 20; // per point

// strip characters XML 1.0 does not allow
const clean = (s) => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
const xml = (s) => clean(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Open the PDF and walk its pages, calling fn(info, index). */
async function eachPage(bytes, fn, onProgress, opts) {
  const pdf = await openPdf(bytes);
  const out = [];
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      const info = await readPage(pdf, i, opts);
      out.push(await fn(info, i - 1, pdf.numPages));
      info.page.cleanup();
      onProgress?.(i / pdf.numPages);
    }
  } finally {
    closePdf(pdf);
  }
  return out;
}

/**
 * Render the page twice (with and without text), give every text run the
 * colour of its glyphs, and return the text-free layer.
 */
async function layers(info, scale) {
  const bg = await renderLayer(info.page, scale, { withoutText: true });
  if (info.text.length) {
    const full = await renderLayer(info.page, scale);
    sampleColors(info.text, full, bg, scale);
    full.width = full.height = 0;
  }
  return bg;
}

function sampleColors(runs, full, bg, scale) {
  const W = full.width, H = full.height;
  const a = full.getContext('2d').getImageData(0, 0, W, H).data;
  const b = bg.getContext('2d').getImageData(0, 0, W, H).data;
  for (const r of runs) {
    const x0 = Math.max(0, Math.floor(r.x * scale)), x1 = Math.min(W, Math.ceil((r.x + Math.max(r.width, r.size * 0.5)) * scale));
    const y0 = Math.max(0, Math.floor((r.y - r.size * 0.8) * scale)), y1 = Math.min(H, Math.ceil((r.y + r.size * 0.1) * scale));
    // pass 1: strongest difference; pass 2: average only the core glyph pixels
    let best = 0, sum = [0, 0, 0], n = 0;
    const step = Math.max(1, Math.floor((x1 - x0) * (y1 - y0) / 4000));
    const diff = (i) => Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    for (let pass = 0; pass < 2; pass++) {
      let k = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        if (k++ % step) continue;
        const i = (y * W + x) * 4;
        const d = diff(i);
        if (pass === 0) { if (d > best) best = d; }
        else if (d >= best * 0.8 && d > 90) { sum[0] += a[i]; sum[1] += a[i + 1]; sum[2] += a[i + 2]; n++; }
      }
    }
    r.color = n ? '#' + sum.map((v) => Math.round(v / n).toString(16).padStart(2, '0')).join('') : '#000000';
    // colour behind the text, from the text-free layer
    let bs = [0, 0, 0], bn = 0;
    for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { const i = (y * W + x) * 4; bs[0] += b[i]; bs[1] += b[i + 1]; bs[2] += b[i + 2]; bn++; }
    r.bg = bn ? '#' + bs.map((v) => Math.round(v / bn).toString(16).padStart(2, '0')).join('') : '#ffffff';
    // snap near-black to black so plain documents stay plain
    if (n && sum.every((v) => v / n < 50)) r.color = '#000000';
  }
}

const hex = (c) => (c || '#000000').replace('#', '').toUpperCase();
const ptHalf = (pt) => Math.max(2, Math.round(pt * 2));

// =================================================================== Word

export async function pdfToWord(bytes, { mode = 'flow' } = {}, onProgress) {
  const media = [];
  const addImage = async (canvas, type = 'jpeg') => {
    const name = `image${media.length + 1}.${type === 'png' ? 'png' : 'jpeg'}`;
    media.push({ name, bytes: await canvasBytes(canvas, type === 'png' ? 'image/png' : 'image/jpeg', 0.88) });
    return { rid: `rIdImg${media.length}`, name, n: media.length };
  };
  const scale = 2;
  let anyText = false;
  const pages = await eachPage(bytes, async (info, idx, total) => {
    const bg = await layers(info, scale);
    const lines = toLines(info.text);
    if (lines.length) anyText = true;
    const blank = isBlank(bg);
    let body = '';
    if (mode === 'exact') {
      if (!blank) {
        const img = await addImage(bg);
        body += `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr><w:r>${anchorImage(img, info.width, info.height)}</w:r></w:p>`;
      }
      for (const l of lines) body += framedLine(l);
      body += `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>${idx < total - 1 ? sectPr(info.width, info.height, 0, true) : ''}</w:pPr></w:p>`;
      bg.width = bg.height = 0;
      return { body, w: info.width, h: info.height };
    }
    // flowing text with pictures in reading order
    const paras = toParagraphs(lines, info.width);
    const marginL = clamp(Math.min(...paras.map((p) => p.x), info.width * 0.12), 36, 110);
    const textW = info.width - marginL * 2;
    const items = paras.map((p) => ({ y: p.y - p.size, p }));
    if (!blank) {
      const full = info.images.filter((b) => b.w * b.h > info.width * info.height * 0.85);
      if (!lines.length || (!info.images.length)) {
        // scanned page, or drawings only: keep the whole page as a picture
        if (!lines.length) items.push({ y: 0, img: { box: { x: 0, y: 0, w: info.width, h: info.height } } });
      } else {
        for (const box of info.images) {
          if (full.includes(box) || box.w < 12 || box.h < 12) continue;
          items.push({ y: box.y, img: { box } });
        }
      }
    }
    items.sort((a, b) => a.y - b.y);
    // consecutive one-line rows split by wide gaps become a real Word table
    const cellsOf = (p) => (p.lines.length === 1 && p.lines[0].text.includes('\t') ? splitCells(p.lines[0]) : null);
    const grouped = [];
    for (const it of items) {
      const cells = it.p && cellsOf(it.p);
      const prev = grouped.at(-1);
      if (cells && prev?.table && prev.table[0].length === cells.length) { prev.table.push(cells); prev.paras.push(it.p); continue; }
      if (cells && prev?.p && cellsOf(prev.p)?.length === cells.length) {
        grouped[grouped.length - 1] = { y: prev.y, table: [cellsOf(prev.p), cells], paras: [prev.p, it.p] };
        continue;
      }
      grouped.push(it);
    }
    let lastBottom = 0;
    for (const it of grouped) {
      if (it.table) {
        body += tableXml(it.table, marginL, info.width - marginL * 2, it.paras[0].y - it.paras[0].size - lastBottom);
        lastBottom = it.paras.at(-1).bottom;
        continue;
      }
      if (it.img) {
        const pic = await addImage(crop(bg, it.img.box, scale));
        const w = Math.min(textW, it.img.box.w), h = it.img.box.h * (w / it.img.box.w);
        const align = it.img.box.x + it.img.box.w / 2 > info.width * 0.4 && it.img.box.x + it.img.box.w / 2 < info.width * 0.6 ? 'center' : 'left';
        body += `<w:p><w:pPr><w:jc w:val="${align}"/></w:pPr><w:r>${inlineImage(pic, w, h)}</w:r></w:p>`;
        lastBottom = it.img.box.y + it.img.box.h;
      } else {
        body += paragraphXml(it.p, marginL, it.p.y - it.p.size - lastBottom);
        lastBottom = it.p.bottom;
      }
    }
    if (idx < total - 1) body += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    bg.width = bg.height = 0;
    return { body, w: info.width, h: info.height, marginL };
  }, (f) => onProgress?.(f * 0.95));

  const first = pages[0] || { w: 595, h: 842, marginL: 72 };
  const last = pages.at(-1) || first;
  const finalSect = mode === 'exact' ? sectPr(last.w, last.h, 0, false) : sectPr(first.w, first.h, first.marginL ?? 72, false);
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${pages.map((p) => p.body).join('')}${finalSect}</w:body></w:document>`;

  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`);
  zip.file('docProps/core.xml', coreProps());
  zip.file('docProps/app.xml', appProps());
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${media.map((m, i) => `<Relationship Id="rIdImg${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.name}"/>`).join('')}</Relationships>`);
  zip.file('word/styles.xml', wordStyles());
  zip.file('word/document.xml', doc);
  for (const m of media) zip.file(`word/media/${m.name}`, m.bytes);
  const out = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  onProgress?.(1);
  return { bytes: out, anyText };
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const nearWhite = (c) => { const m = /^#?(..)(..)(..)$/.exec(c || ''); return !m || [1, 2, 3].every((k) => parseInt(m[k], 16) > 235); };
const isNum = (t) => /^\t?\s*[-+(]?[$€£¥₹]?\s*\d[\d,.\s]*%?\)?\s*$/.test(t);

function runXml(p, { color = true } = {}) {
  const pieces = clean(p.text).split('\t');
  const rpr = `<w:rPr><w:rFonts w:ascii="${FONT[p.family]}" w:hAnsi="${FONT[p.family]}" w:cs="${FONT[p.family]}"/>${p.bold ? '<w:b/>' : ''}${p.italic ? '<w:i/>' : ''}${color && p.color && p.color !== '#000000' ? `<w:color w:val="${hex(p.color)}"/>` : ''}<w:sz w:val="${ptHalf(p.size)}"/><w:szCs w:val="${ptHalf(p.size)}"/></w:rPr>`;
  return pieces.map((t, i) => `<w:r>${rpr}${i ? '<w:tab/>' : ''}${t ? `<w:t xml:space="preserve">${xml(t)}</w:t>` : ''}</w:r>`).join('');
}

function paragraphXml(p, marginL, gapAbove) {
  const style = p.heading ? `<w:pStyle w:val="Heading${p.heading}"/>` : '';
  const ind = p.align === 'left' && p.x - marginL > 8 ? `<w:ind w:left="${Math.round((p.x - marginL) * TWIP)}"/>` : '';
  const before = Math.round(clamp(gapAbove, 0, 48) * TWIP);
  const bg = p.lines[0].parts[0]?.bg;
  const shd = bg && !nearWhite(bg) ? `<w:shd w:val="clear" w:color="auto" w:fill="${hex(bg)}"/>` : '';
  const tabs = p.lines.length === 1 && p.lines[0].parts.length > 1
    ? `<w:tabs>${p.lines[0].parts.filter((part) => part.text.startsWith('\t')).map((part) => (isNum(part.text) ? `<w:tab w:val="right" w:pos="${Math.round((part.right - marginL) * TWIP)}"/>` : `<w:tab w:val="left" w:pos="${Math.round((part.x - marginL) * TWIP)}"/>`)).join('')}</w:tabs>` : '';
  const pPr = `<w:pPr>${style}${shd}${tabs}<w:spacing w:before="${before}" w:after="0" w:line="${Math.round(p.lines.length > 1 ? clamp((p.lines[1].y - p.lines[0].y) / p.size, 1, 2) * 240 : 276)}" w:lineRule="auto"/>${ind}<w:jc w:val="${p.align === 'center' ? 'center' : p.align === 'right' ? 'right' : 'left'}"/></w:pPr>`;
  const runs = [];
  p.lines.forEach((l, i) => {
    l.parts.forEach((part, k) => {
      let text = part.text;
      if (i < p.lines.length - 1 && k === l.parts.length - 1) {
        // join wrapped lines; keep hyphenated words together
        text = /[A-Za-z]-$/.test(text) ? text.slice(0, -1) : /\s$/.test(text) ? text : text + ' ';
      }
      runs.push(runXml({ ...part, text, color: part.color }));
    });
  });
  return `<w:p>${pPr}${runs.join('')}</w:p>`;
}

/** Split a line's parts into cells at tab gaps. */
function splitCells(line) {
  const cells = [];
  for (const part of line.parts) {
    if (!cells.length || part.text.startsWith('\t')) cells.push({ x: part.x, right: part.right ?? part.x, parts: [] });
    const c = cells.at(-1);
    c.parts.push({ ...part, text: part.text.replace(/^\t/, '') });
    c.right = Math.max(c.right, part.right ?? part.x);
  }
  return cells;
}

function tableXml(rows, marginL, maxW, gapAbove) {
  const n = rows[0].length;
  const starts = Array.from({ length: n }, (_, k) => Math.min(...rows.map((r) => r[k].x)));
  const ends = Array.from({ length: n }, (_, k) => Math.max(...rows.map((r) => r[k].right)));
  const edges = starts.map((x, k) => (k ? (ends[k - 1] + x) / 2 : Math.max(marginL, x - 4)));
  edges.push(Math.min(marginL + maxW, ends[n - 1] + 6));
  const widths = edges.slice(1).map((e, k) => Math.max(18, e - edges[k]));
  const border = '<w:top w:val="single" w:sz="4" w:color="BFBFBF"/><w:left w:val="single" w:sz="4" w:color="BFBFBF"/><w:bottom w:val="single" w:sz="4" w:color="BFBFBF"/><w:right w:val="single" w:sz="4" w:color="BFBFBF"/><w:insideH w:val="single" w:sz="4" w:color="BFBFBF"/><w:insideV w:val="single" w:sz="4" w:color="BFBFBF"/>';
  const spacer = gapAbove > 4 ? `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${Math.round(clamp(gapAbove, 2, 40) * TWIP)}" w:lineRule="exact"/></w:pPr></w:p>` : '';
  return `${spacer}<w:tbl><w:tblPr><w:tblW w:w="${Math.round(widths.reduce((a, b) => a + b, 0) * TWIP)}" w:type="dxa"/><w:tblInd w:w="${Math.round((edges[0] - marginL) * TWIP)}" w:type="dxa"/><w:tblBorders>${border}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="60" w:type="dxa"/><w:right w:w="60" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${Math.round(w * TWIP)}"/>`).join('')}</w:tblGrid>${rows.map((r) => `<w:tr>${r.map((c, k) => {
    const text = c.parts.map((x) => x.text).join('');
    const bg = c.parts[0]?.bg;
    return `<w:tc><w:tcPr><w:tcW w:w="${Math.round(widths[k] * TWIP)}" w:type="dxa"/>${bg && !nearWhite(bg) ? `<w:shd w:val="clear" w:color="auto" w:fill="${hex(bg)}"/>` : ''}</w:tcPr><w:p><w:pPr><w:spacing w:before="20" w:after="20"/><w:jc w:val="${isNum(text) ? 'right' : 'left'}"/></w:pPr>${c.parts.map((x) => runXml(x)).join('')}</w:p></w:tc>`;
  }).join('')}</w:tr>`).join('')}</w:tbl>`;
}

function framedLine(l) {
  const w = Math.max(20, (l.right - l.x) * 1.12 + l.size * 0.8);
  const top = l.y - l.size * 0.92;
  const parts = l.parts.map((part) => runXml(part));
  return `<w:p><w:pPr><w:framePr w:w="${Math.round(w * TWIP)}" w:hRule="auto" w:wrap="around" w:hAnchor="page" w:vAnchor="page" w:x="${Math.round(l.x * TWIP)}" w:y="${Math.round(top * TWIP)}"/><w:spacing w:before="0" w:after="0" w:line="${Math.round(l.size * 1.15 * TWIP)}" w:lineRule="exact"/></w:pPr>${parts.join('')}</w:p>`;
}

function sectPr(w, h, margin, inParagraph) {
  const m = Math.round(margin * TWIP);
  const mt = Math.round((margin ? 54 : 0) * TWIP);
  // schema order: type, pgSz, pgMar
  return `<w:sectPr>${inParagraph ? '<w:type w:val="nextPage"/>' : ''}<w:pgSz w:w="${Math.round(w * TWIP)}" w:h="${Math.round(h * TWIP)}"${w > h ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="${mt}" w:right="${m}" w:bottom="${mt}" w:left="${m}" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>`;
}

function inlineImage(img, w, h) {
  const cx = Math.round(w * EMU), cy = Math.round(h * EMU);
  return `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${img.n}" name="Picture ${img.n}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>${graphic(img, cx, cy)}</wp:inline></w:drawing>`;
}

function anchorImage(img, w, h) {
  const cx = Math.round(w * EMU), cy = Math.round(h * EMU);
  return `<w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="0" behindDoc="1" locked="1" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="${img.n}" name="Page picture ${img.n}"/><wp:cNvGraphicFramePr/>${graphic(img, cx, cy)}</wp:anchor></w:drawing>`;
}

function graphic(img, cx, cy) {
  return `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${img.n}" name="${img.name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${img.rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>`;
}

function wordStyles() {
  const h = (n, size, color) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="60"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:color w:val="${color}"/><w:sz w:val="${size}"/></w:rPr></w:style>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial" w:eastAsia="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${h(1, 32, '000000')}${h(2, 26, '000000')}${h(3, 22, '000000')}</w:styles>`;
}

function coreProps() {
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>AFAD PDF</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`;
}
function appProps() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>AFAD PDF</Application></Properties>`;
}

// =================================================================== PowerPoint

export async function pdfToPowerPoint(bytes, { mode = 'editable' } = {}, onProgress) {
  const scale = 2;
  let anyText = false;
  const slides = await eachPage(bytes, async (info) => {
    const editable = mode === 'editable';
    const bg = editable ? await layers(info, scale) : await renderLayer(info.page, scale);
    const lines = editable ? toLines(info.text) : [];
    if (info.text.length) anyText = true;
    const img = editable && isBlank(bg) ? null : await canvasBytes(bg, 'image/jpeg', 0.88);
    bg.width = bg.height = 0;
    return { w: info.width, h: info.height, img, lines };
  }, (f) => onProgress?.(f * 0.95));
  if (!slides.length) throw new Error('This PDF has no pages.');

  // one slide size for the whole deck (the first page); other pages are scaled to fit
  const W = slides[0].w, H = slides[0].h;
  const cx = Math.round(clamp(W, 72, 4032) * EMU), cy = Math.round(clamp(H, 72, 4032) * EMU);
  const zip = new JSZip();
  const n = slides.length;
  const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/><Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/><Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>${slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('')}</Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`);
  zip.file('docProps/core.xml', coreProps());
  zip.file('docProps/app.xml', appProps());
  zip.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation ${ns} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${10 + i}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${cx}" cy="${cy}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr></p:defaultTextStyle></p:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps" Target="presProps.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/viewProps" Target="viewProps.xml"/><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles" Target="tableStyles.xml"/>${slides.map((_, i) => `<Relationship Id="rId${10 + i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`).join('')}</Relationships>`);
  zip.file('ppt/presProps.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:presentationPr ${ns}/>`);
  zip.file('ppt/viewProps.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:viewPr ${ns}><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>`);
  zip.file('ppt/tableStyles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`);
  zip.file('ppt/theme/theme1.xml', theme());
  const emptyTree = '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>';
  zip.file('ppt/slideMasters/slideMaster1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster ${ns}>${emptyTree}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3200"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`);
  zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/></Relationships>`);
  zip.file('ppt/slideLayouts/slideLayout1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout ${ns} type="blank" preserve="1">${emptyTree.replace('<p:cSld>', '<p:cSld name="Blank">')}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
  zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`);

  slides.forEach((s, i) => {
    const k = Math.min(cx / (s.w * EMU), cy / (s.h * EMU)); // fit other page sizes
    const ox = (cx - s.w * EMU * k) / 2, oy = (cy - s.h * EMU * k) / 2;
    const E = (pt) => Math.round(pt * EMU * k);
    let id = 2;
    const shapes = [];
    if (s.img) {
      shapes.push(`<p:pic><p:nvPicPr><p:cNvPr id="${id++}" name="Page picture"/><p:cNvPicPr><a:picLocks noGrp="1" noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${Math.round(ox)}" y="${Math.round(oy)}"/><a:ext cx="${E(s.w)}" cy="${E(s.h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
    }
    for (const l of s.lines) {
      const w = Math.max(10, (l.right - l.x) * 1.1 + l.size * 0.6), h = l.size * 1.3;
      const rot = l.angle ? ` rot="${Math.round(((l.angle * 180) / Math.PI) * 60000)}"` : '';
      const runs = l.parts.map((p) => {
        const color = p.color || '#000000';
        return `<a:r><a:rPr lang="en-US" sz="${Math.max(100, Math.round(p.size * k * 100))}"${p.bold ? ' b="1"' : ''}${p.italic ? ' i="1"' : ''} dirty="0"><a:solidFill><a:srgbClr val="${hex(color)}"/></a:solidFill><a:latin typeface="${FONT[p.family]}"/><a:cs typeface="${FONT[p.family]}"/></a:rPr><a:t>${xml(p.text.replace(/\t/g, '    '))}</a:t></a:r>`;
      }).join('');
      shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id++}" name="Text ${id - 2}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm${rot}><a:off x="${Math.round(ox + E(l.x))}" y="${Math.round(oy + E(l.y - l.size * 1.02))}"/><a:ext cx="${E(w)}" cy="${E(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="t"><a:noAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr><a:lnSpc><a:spcPct val="100000"/></a:lnSpc></a:pPr>${runs}</a:p></p:txBody></p:sp>`);
    }
    zip.file(`ppt/slides/slide${i + 1}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`);
    zip.file(`ppt/slides/_rels/slide${i + 1}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>${s.img ? `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/slide${i + 1}.jpeg"/>` : ''}</Relationships>`);
    if (s.img) zip.file(`ppt/media/slide${i + 1}.jpeg`, s.img);
  });
  const out = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
  onProgress?.(1);
  return { bytes: out, anyText, slides: n };
}

function theme() {
  const c = (name, v) => `<a:${name}><a:srgbClr val="${v}"/></a:${name}>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="AFAD"><a:themeElements><a:clrScheme name="AFAD"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>${c('dk2', '1F2937')}${c('lt2', 'EEF0F7')}${c('accent1', '3B5BDB')}${c('accent2', 'E0533D')}${c('accent3', '2E9D5B')}${c('accent4', 'F59F00')}${c('accent5', '7048E8')}${c('accent6', '1098AD')}${c('hlink', '1E3A8A')}${c('folHlink', '7048E8')}</a:clrScheme><a:fontScheme name="AFAD"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="AFAD"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="38100"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}

// =================================================================== Excel

export async function pdfToExcel(bytes, { layout = 'sheets' } = {}, onProgress) {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AFAD PDF';
  let anyText = false;
  let single = null, rowAt = 1;
  await eachPage(bytes, async (info, idx) => {
    const lines = toLines(info.text);
    if (lines.length) anyText = true;
    const { rows } = toTable(lines);
    let ws;
    if (layout === 'one') {
      ws = single || (single = wb.addWorksheet('PDF'));
      if (idx > 0 && rows.length) rowAt += 1;
    } else {
      ws = wb.addWorksheet(`Page ${idx + 1}`);
      rowAt = 1;
    }
    const body = bodySize(lines);
    let prevY = null;
    for (const r of rows) {
      if (prevY !== null && r.y - prevY > r.size * 2.6) rowAt++; // keep visible gaps between blocks
      prevY = r.y;
      const row = ws.getRow(rowAt++);
      for (const c of r.cells) {
        const cell = row.getCell(c.col + 1);
        const num = parseNumber(c.text);
        cell.value = num !== null && !/^0\d/.test(c.text.trim()) ? num : c.text;
        if (num !== null && /%/.test(c.text)) cell.numFmt = '0.00%';
        else if (num !== null && /[.,]\d{2}\)?$/.test(c.text.trim())) cell.numFmt = '#,##0.00';
        else if (num !== null && /,/.test(c.text)) cell.numFmt = '#,##0';
        if (c.bold || c.size > body * 1.2) cell.font = { bold: c.bold || c.size > body * 1.2, size: Math.round(clamp(c.size, 8, 28)) };
      }
    }
    if (!rows.length && layout !== 'one') ws.getCell('A1').value = 'No text on this page (it may be a scanned image).';
  }, (f) => onProgress?.(f * 0.9));
  for (const ws of wb.worksheets) {
    ws.columns.forEach((col) => {
      let max = 8;
      col.eachCell?.({ includeEmpty: false }, (c) => { max = Math.max(max, String(c.value ?? '').length + 2); });
      col.width = Math.min(60, max);
    });
  }
  const out = new Uint8Array(await wb.xlsx.writeBuffer());
  onProgress?.(1);
  return { bytes: out, anyText };
}

// =================================================================== HTML

export async function pdfToHtml(bytes, { title = 'Document' } = {}, onProgress) {
  const scale = 1.5;
  let anyText = false;
  const pages = await eachPage(bytes, async (info, idx) => {
    const bg = await layers(info, scale);
    const lines = toLines(info.text);
    if (lines.length) anyText = true;
    const img = isBlank(bg) ? '' : `<img class="bg" alt="" src="data:image/jpeg;base64,${b64(await canvasBytes(bg, 'image/jpeg', 0.85))}">`;
    bg.width = bg.height = 0;
    // every text piece is placed at its own x so columns and mixed styles line up exactly
    const spans = lines.flatMap((l) => l.parts.map((p) => {
      const color = p.color || '#000000';
      const rot = l.angle ? `;transform:rotate(${((l.angle * 180) / Math.PI).toFixed(2)}deg);transform-origin:0 100%` : '';
      const st = [`left:${p.x.toFixed(2)}pt`, `top:${(l.y - p.size * 0.9).toFixed(2)}pt`, `font-family:${CSS_FONT[p.family]}`, `font-size:${p.size.toFixed(2)}pt`, `line-height:${(p.size * 1.1).toFixed(2)}pt`, p.bold ? 'font-weight:700' : '', p.italic ? 'font-style:italic' : '', color !== '#000000' ? `color:${color}` : ''].filter(Boolean).join(';');
      return `<div class="t" style="${st}${rot}">${xml(p.text.replace(/^\t/, '').replace(/\t/g, ' '))}</div>`;
    })).join('\n');
    return `<section class="page" id="page-${idx + 1}" style="width:${info.width.toFixed(2)}pt;height:${info.height.toFixed(2)}pt">${img}\n${spans}\n</section>`;
  }, (f) => onProgress?.(f * 0.95));
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${xml(title)}</title>
<meta name="generator" content="AFAD PDF">
<style>
body{margin:0;background:#e9ebf0;padding:24px 0}
.page{position:relative;margin:0 auto 24px;background:#fff;box-shadow:0 2px 10px rgba(0,0,0,.15);overflow:hidden}
.page .bg{position:absolute;inset:0;width:100%;height:100%;user-select:none;pointer-events:none}
.page .t{position:absolute;white-space:pre;color:#000}
@media print{body{background:none;padding:0}.page{box-shadow:none;margin:0;break-after:page}}
</style></head><body>
${pages.join('\n')}
</body></html>`;
  onProgress?.(1);
  return { bytes: new TextEncoder().encode(html), anyText };
}

function b64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

// =================================================================== SVG

export async function pdfToSvg(bytes, opts = {}, onProgress) {
  const scale = 2;
  let anyText = false;
  const files = await eachPage(bytes, async (info, idx) => {
    const needRender = info.text.length || info.images.length;
    const bg = needRender ? await layers(info, scale) : null;
    if (info.text.length) anyText = true;
    const parts = [];
    for (const box of info.images) {
      const pic = await canvasBytes(crop(bg, box, scale), 'image/jpeg', 0.9);
      parts.push(`<image x="${f2(box.x)}" y="${f2(box.y)}" width="${f2(box.w)}" height="${f2(box.h)}" preserveAspectRatio="none" href="data:image/jpeg;base64,${b64(pic)}"/>`);
    }
    for (const p of info.paths) parts.push(svgPath(p));
    for (const r of info.text) {
      if (!r.str.trim()) continue;
      const rot = r.angle ? ` transform="rotate(${f2((r.angle * 180) / Math.PI)} ${f2(r.x)} ${f2(r.y)})"` : '';
      const len = r.width > 1 && r.str.length > 1 ? ` textLength="${f2(r.width)}" lengthAdjust="spacingAndGlyphs"` : '';
      parts.push(`<text x="${f2(r.x)}" y="${f2(r.y)}" font-family="${CSS_FONT[r.family].replace(/'/g, '')}" font-size="${f2(r.size)}"${r.bold ? ' font-weight="bold"' : ''}${r.italic ? ' font-style="italic"' : ''}${r.color && r.color !== '#000000' ? ` fill="${r.color}"` : ''}${len}${rot} xml:space="preserve">${xml(r.str)}</text>`);
    }
    if (bg) bg.width = bg.height = 0;
    const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${f2(info.width)}pt" height="${f2(info.height)}pt" viewBox="0 0 ${f2(info.width)} ${f2(info.height)}">
<rect width="100%" height="100%" fill="#ffffff"/>
${parts.join('\n')}
</svg>`;
    return { page: idx + 1, bytes: new TextEncoder().encode(svg) };
  }, onProgress, { vectors: true });
  return { files, anyText };
}

const f2 = (n) => (Math.round(n * 100) / 100).toString();

function svgPath(p) {
  const d = p.subpaths.map((s) => {
    const curveAt = new Map(s.curves.map((c) => [c[0], c]));
    let out = `M${f2(s.pts[0][0])} ${f2(s.pts[0][1])}`;
    for (let i = 1; i < s.pts.length; i++) {
      const c = curveAt.get(i - 1);
      out += c ? `C${f2(c[1][0])} ${f2(c[1][1])} ${f2(c[2][0])} ${f2(c[2][1])} ${f2(s.pts[i][0])} ${f2(s.pts[i][1])}` : `L${f2(s.pts[i][0])} ${f2(s.pts[i][1])}`;
    }
    return out + (s.closed ? 'Z' : '');
  }).join('');
  const fill = p.fill ? `fill="${p.fill}"${p.fillAlpha < 1 ? ` fill-opacity="${f2(p.fillAlpha)}"` : ''}${p.evenOdd ? ' fill-rule="evenodd"' : ''}` : 'fill="none"';
  const stroke = p.stroke ? ` stroke="${p.stroke}" stroke-width="${f2(p.lineWidth)}"${p.strokeAlpha < 1 ? ` stroke-opacity="${f2(p.strokeAlpha)}"` : ''} stroke-linecap="round" stroke-linejoin="round"` : '';
  return `<path d="${d}" ${fill}${stroke}/>`;
}

// =================================================================== DXF

const UNITS = { mm: 25.4 / 72, cm: 2.54 / 72, in: 1 / 72, pt: 1 };
const ACI = [[1, 255, 0, 0], [2, 255, 255, 0], [3, 0, 255, 0], [4, 0, 255, 255], [5, 0, 0, 255], [6, 255, 0, 255], [8, 128, 128, 128], [9, 192, 192, 192], [7, 0, 0, 0], [7, 255, 255, 255]];
function aci(c) {
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(c || '');
  if (!m) return 7;
  const [r, g, b] = [1, 2, 3].map((k) => parseInt(m[k], 16));
  let best = 7, d = Infinity;
  for (const [n, R, G, B] of ACI) {
    const dd = (r - R) ** 2 + (g - G) ** 2 + (b - B) ** 2;
    if (dd < d) { d = dd; best = n; }
  }
  return best;
}
/** DXF text: non-ASCII characters as \U+XXXX escapes. */
const dxfText = (s) => clean(s).replace(/[\r\n]/g, ' ').replace(/[^\x20-\x7e]/g, (ch) => `\\U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`);

export async function pdfToDxf(bytes, { units = 'mm', layout = 'separate' } = {}, onProgress) {
  const k = UNITS[units] || UNITS.mm;
  let anyVectors = false;
  let offsetX = 0;
  const pages = await eachPage(bytes, async (info) => {
    const ents = [];
    const X = (x) => (x + offsetX) * k;
    const Y = (y) => (info.height - y) * k;
    for (const p of info.paths) {
      const layer = p.fill && !p.stroke ? 'FILLS' : 'LINES';
      const color = aci(p.stroke || p.fill);
      for (const s of p.subpaths) {
        const pts = flatten(s);
        if (pts.length < 2) continue;
        anyVectors = true;
        if (pts.length === 2 && !s.closed) {
          ents.push(`0\nLINE\n8\n${layer}\n62\n${color}\n10\n${n4(X(pts[0][0]))}\n20\n${n4(Y(pts[0][1]))}\n30\n0\n11\n${n4(X(pts[1][0]))}\n21\n${n4(Y(pts[1][1]))}\n31\n0`);
          continue;
        }
        ents.push(`0\nPOLYLINE\n8\n${layer}\n62\n${color}\n66\n1\n10\n0\n20\n0\n30\n0\n70\n${s.closed ? 1 : 0}\n${pts.map((q) => `0\nVERTEX\n8\n${layer}\n10\n${n4(X(q[0]))}\n20\n${n4(Y(q[1]))}\n30\n0`).join('\n')}\n0\nSEQEND\n8\n${layer}`);
      }
    }
    for (const r of info.text) {
      if (!r.str.trim()) continue;
      const deg = (-r.angle * 180) / Math.PI;
      ents.push(`0\nTEXT\n8\nTEXT\n10\n${n4(X(r.x))}\n20\n${n4(Y(r.y))}\n30\n0\n40\n${n4(r.size * 0.72 * k)}\n1\n${dxfText(r.str)}${deg ? `\n50\n${n4(deg)}` : ''}${r.width > 1 ? `\n41\n1` : ''}`);
    }
    // page border so each sheet is visible in CAD
    ents.push(`0\nPOLYLINE\n8\nPAGE\n62\n8\n66\n1\n10\n0\n20\n0\n30\n0\n70\n1\n${[[0, 0], [info.width, 0], [info.width, info.height], [0, info.height]].map(([x, y]) => `0\nVERTEX\n8\nPAGE\n10\n${n4(X(x))}\n20\n${n4(Y(y))}\n30\n0`).join('\n')}\n0\nSEQEND\n8\nPAGE`);
    const res = { ents, w: info.width, h: info.height, images: info.images.length };
    if (layout === 'one') offsetX += info.width + 36;
    return res;
  }, onProgress, { vectors: true });

  const build = (ents, w, h) => {
    const layers = [['PAGE', 8], ['LINES', 7], ['FILLS', 7], ['TEXT', 7]];
    return [
      '0\nSECTION\n2\nHEADER',
      '9\n$ACADVER\n1\nAC1009',
      `9\n$EXTMIN\n10\n0\n20\n0\n30\n0`,
      `9\n$EXTMAX\n10\n${n4(w * k)}\n20\n${n4(h * k)}\n30\n0`,
      `9\n$MEASUREMENT\n70\n${units === 'in' ? 0 : 1}`,
      '0\nENDSEC',
      '0\nSECTION\n2\nTABLES',
      `0\nTABLE\n2\nLTYPE\n70\n1\n0\nLTYPE\n2\nCONTINUOUS\n70\n0\n3\nSolid line\n72\n65\n73\n0\n40\n0.0\n0\nENDTAB`,
      `0\nTABLE\n2\nLAYER\n70\n${layers.length}\n${layers.map(([name, c]) => `0\nLAYER\n2\n${name}\n70\n0\n62\n${c}\n6\nCONTINUOUS`).join('\n')}\n0\nENDTAB`,
      `0\nTABLE\n2\nSTYLE\n70\n1\n0\nSTYLE\n2\nSTANDARD\n70\n0\n40\n0.0\n41\n1.0\n50\n0.0\n71\n0\n42\n2.5\n3\narial.ttf\n4\n\n0\nENDTAB`,
      '0\nENDSEC',
      '0\nSECTION\n2\nBLOCKS\n0\nENDSEC',
      '0\nSECTION\n2\nENTITIES',
      ...ents,
      '0\nENDSEC',
      '0\nEOF',
      '',
    ].join('\n');
  };
  const images = pages.reduce((s, p) => s + p.images, 0);
  if (layout === 'one') {
    const ents = pages.flatMap((p) => p.ents);
    const w = pages.reduce((s, p) => s + p.w + 36, -36), h = Math.max(...pages.map((p) => p.h));
    return { files: [{ page: 0, bytes: new TextEncoder().encode(build(ents, w, h)) }], anyVectors, images };
  }
  return { files: pages.map((p, i) => ({ page: i + 1, bytes: new TextEncoder().encode(build(p.ents, p.w, p.h)) })), anyVectors, images };
}

const n4 = (v) => (Math.round(v * 10000) / 10000).toString();
