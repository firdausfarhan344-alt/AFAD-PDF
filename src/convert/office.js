/**
 * Turn Word, Excel and PowerPoint files into print-ready HTML, which
 * html2pdf.js then turns into PDF.
 */
import JSZip from 'jszip';
import { wrapDocument, escapeHtml } from './html2pdf.js';

const DOC_CSS = `
h1 { font-size: 20pt; margin: 0 0 10pt; } h1.title { font-size: 26pt; } .subtitle { font-size: 14pt; color: #555; } blockquote { margin: 0 0 8pt 18pt; font-style: italic; color: #444; } h2 { font-size: 16pt; margin: 14pt 0 8pt; } h3 { font-size: 13pt; margin: 12pt 0 6pt; }
p { margin: 0 0 8pt; } ul, ol { margin: 0 0 8pt 18pt; padding: 0; }
table { border-collapse: collapse; margin: 0 0 10pt; max-width: 100%; }
td, th { border: 0.75pt solid #9aa0aa; padding: 3pt 6pt; vertical-align: top; }
img { height: auto; }
`;

// ------------------------------------------------------------------ Word

export async function docxToHtml(bytes, geo) {
  if (!isZip(bytes)) throw new Error('Only .docx files are supported. Open the file in Word and save it as .docx first.');
  const { default: mammoth } = await import('mammoth');
  const res = await mammoth.convertToHtml({ arrayBuffer: toArrayBuffer(bytes) }, {
    styleMap: ["p[style-name='Title'] => h1.title:fresh", "p[style-name='Subtitle'] => p.subtitle:fresh", "p[style-name='Quote'] => blockquote:fresh"],
  });
  if (!res.value.trim()) throw new Error('This Word document looks empty.');
  return wrapDocument(res.value, { ...geo, css: DOC_CSS });
}

// ------------------------------------------------------------------ Excel

const SHEET_CSS = `
.afad-sheet h2 { font-size: 12pt; margin: 0 0 6pt; color: #333; }
.afad-sheet + .afad-sheet { break-before: page; page-break-before: always; }
.xl { border-collapse: collapse; table-layout: fixed; font: 9pt/1.25 Calibri, Carlito, Arial, sans-serif; }
.xl td { border: 0.5pt solid #d0d4da; padding: 1.5pt 3pt; overflow: hidden; white-space: nowrap; text-overflow: clip; vertical-align: bottom; }
.xl td.wrap { white-space: normal; }
.xl td.num { text-align: right; }
`;

export async function excelToHtml(bytes, name, geo, { gridlines = true, sheetNames = true } = {}) {
  let sheets;
  if (/\.csv$/i.test(name) || /\.txt$/i.test(name)) {
    const text = new TextDecoder().decode(bytes);
    sheets = [{ name: name.replace(/\.[^.]+$/, ''), rows: parseCsv(text).map((r) => r.map((v) => ({ text: v, num: isNumeric(v) }))), widths: [], merges: [] }];
  } else {
    if (!isZip(bytes)) throw new Error('Only .xlsx and .csv files are supported. Open the file in Excel and save it as .xlsx first.');
    sheets = await readXlsx(bytes);
  }
  if (!sheets.some((s) => s.rows.length)) throw new Error('This spreadsheet has no data.');
  const html = sheets.filter((s) => s.rows.length).map((s) => sheetHtml(s, sheetNames && sheets.length > 1)).join('');
  return wrapDocument(html, { ...geo, css: SHEET_CSS + (gridlines ? '' : '.xl td{border-color:transparent}') });
}

async function readXlsx(bytes) {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(toArrayBuffer(bytes));
  const sheets = [];
  wb.eachSheet((ws) => {
    if (ws.state && ws.state !== 'visible') return;
    const maxRow = Math.min(ws.actualRowCount ? ws.rowCount : 0, 20000);
    const maxCol = Math.min(ws.columnCount, 200);
    // trim empty trailing rows/columns
    let lastRow = 0, lastCol = 0;
    for (let r = 1; r <= maxRow; r++) {
      const row = ws.getRow(r);
      for (let c = 1; c <= maxCol; c++) if (hasValue(row.getCell(c))) { lastRow = r; lastCol = Math.max(lastCol, c); }
    }
    const merges = (ws.model.merges || []).map(parseRange).filter(Boolean);
    const rows = [];
    for (let r = 1; r <= lastRow; r++) {
      const row = ws.getRow(r);
      const cells = [];
      for (let c = 1; c <= lastCol; c++) cells.push(cellInfo(row.getCell(c)));
      rows.push(cells);
    }
    const widths = [];
    for (let c = 1; c <= lastCol; c++) widths.push(ws.getColumn(c).width || 9);
    sheets.push({ name: ws.name, rows, widths, merges });
  });
  return sheets;
}

const hasValue = (cell) => cell.value !== null && cell.value !== undefined && cell.value !== '';

function cellInfo(cell) {
  let v = cell.value;
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('result' in v) v = v.result; // formula
    else if (v.richText) v = v.richText.map((t) => t.text).join('');
    else if ('text' in v) v = v.text; // hyperlink
    else if (v.error) v = v.error;
  }
  const s = cell.style || {};
  const fill = s.fill?.type === 'pattern' && s.fill.pattern === 'solid' ? argb(s.fill.fgColor?.argb) : null;
  return {
    text: formatValue(v, cell.numFmt),
    num: typeof v === 'number',
    bold: s.font?.bold, italic: s.font?.italic, underline: s.font?.underline,
    size: s.font?.size, color: argb(s.font?.color?.argb), fill,
    align: s.alignment?.horizontal, wrap: s.alignment?.wrapText,
  };
}

function formatValue(v, fmt = '') {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return /h|s/i.test(fmt) && !/^[dmy\W]+$/i.test(fmt) ? v.toLocaleString() : v.toLocaleDateString();
  if (typeof v !== 'number') return String(v);
  const f = String(fmt || '');
  const dec = (f.match(/0\.(0+)/) || [])[1]?.length ?? (Number.isInteger(v) ? 0 : Math.min(6, String(v).split('.')[1]?.length || 0));
  if (f.includes('%')) return (v * 100).toFixed((f.match(/0\.(0+)%/) || [])[1]?.length || 0) + '%';
  const grouped = /#,##0/.test(f);
  const out = v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: grouped });
  const cur = (f.match(/"([^"]+)"|\[\$([^-\]]+)/) || []).slice(1).find(Boolean) || (f.includes('$') ? '$' : '');
  return cur ? `${cur}${out}` : out;
}

function sheetHtml(sheet, title) {
  const covered = new Set();
  const spans = new Map();
  for (const m of sheet.merges) {
    spans.set(`${m.r0},${m.c0}`, m);
    for (let r = m.r0; r <= m.r1; r++) for (let c = m.c0; c <= m.c1; c++) if (r !== m.r0 || c !== m.c0) covered.add(`${r},${c}`);
  }
  const cols = sheet.rows.reduce((n, r) => Math.max(n, r.length), 0);
  const colgroup = Array.from({ length: cols }, (_, i) => `<col style="width:${Math.round((sheet.widths[i] || 9) * 5.6 + 4)}pt">`).join('');
  const body = sheet.rows.map((row, ri) => '<tr>' + row.map((c, ci) => {
    const key = `${ri + 1},${ci + 1}`;
    if (covered.has(key)) return '';
    const m = spans.get(key);
    const span = m ? ` colspan="${m.c1 - m.c0 + 1}" rowspan="${m.r1 - m.r0 + 1}"` : '';
    const st = [
      c.bold && 'font-weight:bold', c.italic && 'font-style:italic', c.underline && 'text-decoration:underline',
      c.size && `font-size:${c.size}pt`, c.color && `color:${c.color}`, c.fill && `background:${c.fill}`,
      c.align && ['left', 'center', 'right', 'justify'].includes(c.align) && `text-align:${c.align}`,
    ].filter(Boolean).join(';');
    const cls = [c.num && !c.align && 'num', c.wrap && 'wrap'].filter(Boolean).join(' ');
    return `<td${span}${cls ? ` class="${cls}"` : ''}${st ? ` style="${st}"` : ''}>${escapeHtml(c.text)}</td>`;
  }).join('') + '</tr>').join('');
  return `<section class="afad-sheet">${title ? `<h2>${escapeHtml(sheet.name)}</h2>` : ''}<table class="xl"><colgroup>${colgroup}</colgroup>${body}</table></section>`;
}

function parseRange(ref) {
  const m = String(ref).match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
  if (!m) return null;
  return { c0: colNum(m[1]), r0: +m[2], c1: colNum(m[3]), r1: +m[4] };
}
const colNum = (s) => [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const argb = (v) => (v && /^[0-9a-f]{8}$/i.test(v) ? `#${v.slice(2)}` : null);
const isNumeric = (v) => /^\s*-?[\d,]*\.?\d+\s*%?\s*$/.test(v);

export function parseCsv(text) {
  const delim = guessDelimiter(text);
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') q = false;
      else field += ch;
    } else if (ch === '"' && field === '') q = true;
    else if (ch === delim) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim()));
}
function guessDelimiter(text) {
  const line = text.split(/\r?\n/, 1)[0];
  return [',', ';', '\t', '|'].map((d) => [d, line.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
}

// ------------------------------------------------------------- PowerPoint

const EMU_PT = 12700;

export async function pptxToHtml(bytes) {
  if (!isZip(bytes)) throw new Error('Only .pptx files are supported. Open the file in PowerPoint and save it as .pptx first.');
  const zip = await JSZip.loadAsync(bytes);
  const xml = async (path) => {
    const f = zip.file(path);
    return f ? new DOMParser().parseFromString(await f.async('string'), 'application/xml') : null;
  };
  const pres = await xml('ppt/presentation.xml');
  if (!pres) throw new Error('This does not look like a PowerPoint file.');
  const sz = first(pres, 'sldSz');
  const W = Number(sz?.getAttribute('cx') || 12192000) / EMU_PT;
  const H = Number(sz?.getAttribute('cy') || 6858000) / EMU_PT;
  const presRels = await rels(zip, 'ppt/presentation.xml');
  const theme = await readTheme(zip, xml);
  const slidePaths = all(pres, 'sldId').map((s) => presRels[s.getAttribute('r:id')]).filter(Boolean);
  if (!slidePaths.length) throw new Error('This presentation has no slides.');

  const pages = [];
  for (const path of slidePaths) {
    const slide = await xml(path);
    if (!slide) continue;
    if (slide.documentElement.getAttribute('show') === '0') continue; // hidden slide
    const sRels = await rels(zip, path);
    const layoutPath = Object.values(sRels).find((p) => /slideLayouts\//.test(p));
    const layout = layoutPath ? await xml(layoutPath) : null;
    const lRels = layoutPath ? await rels(zip, layoutPath) : {};
    const masterPath = Object.values(lRels).find((p) => /slideMasters\//.test(p));
    const master = masterPath ? await xml(masterPath) : null;
    const mRels = masterPath ? await rels(zip, masterPath) : {};
    const ctx = { zip, theme, layout, master };

    const bg = (await background(slide, sRels, ctx)) || (await background(layout, lRels, ctx)) || (await background(master, mRels, ctx)) || 'background:#fff';
    let inner = '';
    // master and layout decoration (non-placeholder shapes) sit underneath
    if (master && slide.documentElement.getAttribute('showMasterSp') !== '0') inner += await shapes(master, mRels, ctx, true);
    if (layout && slide.documentElement.getAttribute('showMasterSp') !== '0') inner += await shapes(layout, lRels, ctx, true);
    inner += await shapes(slide, sRels, ctx, false);
    pages.push(`<div class="afad-page slide" style="width:${W}pt;height:${H}pt;${bg}">${inner}</div>`);
  }
  const css = `.slide{box-sizing:border-box}.slide .sp{position:absolute;box-sizing:border-box;overflow:visible}
.slide .tx{position:absolute;inset:0;display:flex;flex-direction:column;padding:3.6pt 7.2pt;font-family:Calibri,Carlito,'Segoe UI',Arial,sans-serif;line-height:1.12}
.slide .tx p{margin:0 0 .25em}.slide img{position:absolute;object-fit:fill}
.slide table{position:absolute;border-collapse:collapse;font-size:12pt}.slide td{border:.75pt solid #999;padding:3pt 5pt;vertical-align:top}`;
  return { html: wrapDocument(pages.join(''), { page: { width: W, height: H }, margin: 0, css }), width: W, height: H, slides: pages.length };
}

async function shapes(doc, rel, ctx, decorOnly, group = null) {
  if (!doc) return '';
  const tree = group || first(doc, 'spTree');
  if (!tree) return '';
  let out = '';
  for (const el of tree.children) {
    const tag = el.localName;
    if (tag === 'grpSp') {
      out += await shapes(doc, rel, ctx, decorOnly, el);
      continue;
    }
    if (!['sp', 'pic', 'graphicFrame', 'cxnSp'].includes(tag)) continue;
    const ph = first(el, 'ph');
    if (decorOnly && ph) continue; // placeholders on layouts/masters are only templates
    let box = xfrm(el, group);
    if (!box && ph) box = placeholderBox(ph, ctx);
    if (!box) continue;
    const pos = `left:${box.x}pt;top:${box.y}pt;width:${box.w}pt;height:${box.h}pt;${box.rot ? `transform:rotate(${box.rot}deg);` : ''}`;
    if (tag === 'pic') {
      const id = first(el, 'blip')?.getAttribute('r:embed');
      const url = id ? await mediaUrl(ctx.zip, rel[id]) : null;
      if (url) out += `<img src="${url}" style="${pos}" alt="">`;
    } else if (tag === 'graphicFrame') {
      const tbl = first(el, 'tbl');
      if (tbl) out += `<table style="${pos}">${all(tbl, 'tr').map((tr) => '<tr>' + all(tr, 'tc').map((tc) => `<td>${escapeHtml(all(tc, 't').map((t) => t.textContent).join(' '))}</td>`).join('') + '</tr>').join('')}</table>`;
    } else {
      const spPr = first(el, 'spPr');
      const fill = spPr ? solidFill(spPr, ctx.theme, true) : null;
      const ln = spPr ? first(spPr, 'ln') : null;
      const lnColor = ln && !first(ln, 'noFill') ? solidFill(ln, ctx.theme) : null;
      const lnW = ln?.getAttribute('w') ? Number(ln.getAttribute('w')) / EMU_PT : 1;
      const geom = first(el, 'prstGeom')?.getAttribute('prst');
      const radius = geom === 'ellipse' ? 'border-radius:50%;' : geom === 'roundRect' ? 'border-radius:8%;' : '';
      const style = `${pos}${fill ? `background:${fill};` : ''}${lnColor ? `border:${lnW}pt solid ${lnColor};` : ''}${radius}`;
      const isTitle = ['title', 'ctrTitle'].includes(ph?.getAttribute('type'));
      out += `<div class="sp" style="${style}">${textBody(el, ctx.theme, isTitle)}</div>`;
    }
  }
  return out;
}

function xfrm(el, group) {
  const x = first(el, 'xfrm');
  const off = x && first(x, 'off');
  const ext = x && first(x, 'ext');
  if (!off || !ext) return null;
  let b = {
    x: +off.getAttribute('x') / EMU_PT, y: +off.getAttribute('y') / EMU_PT,
    w: +ext.getAttribute('cx') / EMU_PT, h: +ext.getAttribute('cy') / EMU_PT,
    rot: (+x.getAttribute('rot') || 0) / 60000,
  };
  if (group) { // map child coordinates through the group's transform
    const g = first(first(group, 'grpSpPr'), 'xfrm');
    const go = first(g, 'off'), ge = first(g, 'ext'), co = first(g, 'chOff'), ce = first(g, 'chExt');
    if (go && ge && co && ce) {
      const sx = (+ge.getAttribute('cx') || 1) / (+ce.getAttribute('cx') || 1);
      const sy = (+ge.getAttribute('cy') || 1) / (+ce.getAttribute('cy') || 1);
      b = { ...b,
        x: (+go.getAttribute('x') + (b.x * EMU_PT - +co.getAttribute('x')) * sx) / EMU_PT,
        y: (+go.getAttribute('y') + (b.y * EMU_PT - +co.getAttribute('y')) * sy) / EMU_PT,
        w: b.w * sx, h: b.h * sy };
    }
  }
  return b;
}

function placeholderBox(ph, ctx) {
  const type = ph.getAttribute('type') || 'body';
  const idx = ph.getAttribute('idx');
  for (const doc of [ctx.layout, ctx.master]) {
    if (!doc) continue;
    for (const sp of all(doc, 'sp')) {
      const p = first(sp, 'ph');
      if (!p) continue;
      const t = p.getAttribute('type') || 'body';
      const sameType = t === type || (type === 'ctrTitle' && t === 'title') || (type === 'subTitle' && t === 'body');
      if ((idx && p.getAttribute('idx') === idx) || sameType) {
        const b = xfrm(sp);
        if (b) return b;
      }
    }
  }
  return null;
}

function textBody(el, theme, isTitle) {
  const body = first(el, 'txBody');
  if (!body) return '';
  const anchor = first(body, 'bodyPr')?.getAttribute('anchor');
  const justify = anchor === 'ctr' ? 'center' : anchor === 'b' ? 'flex-end' : 'flex-start';
  const paras = all(body, 'p').map((p) => {
    const pPr = first(p, 'pPr');
    const algn = { ctr: 'center', r: 'right', just: 'justify' }[pPr?.getAttribute('algn')] || 'left';
    const lvl = +(pPr?.getAttribute('lvl') || 0);
    const bullet = pPr && first(pPr, 'buChar') && !first(pPr, 'buNone') ? (first(pPr, 'buChar').getAttribute('char') || '•') + ' ' : '';
    const runs = [...p.children].filter((c) => c.localName === 'r' || c.localName === 'br' || c.localName === 'fld').map((r) => {
      if (r.localName === 'br') return '<br>';
      const rPr = first(r, 'rPr');
      const size = rPr?.getAttribute('sz') ? +rPr.getAttribute('sz') / 100 : (isTitle ? 36 : 18);
      const color = rPr ? solidFill(rPr, theme) : null;
      const st = [`font-size:${size}pt`, rPr?.getAttribute('b') === '1' && 'font-weight:bold', rPr?.getAttribute('i') === '1' && 'font-style:italic',
        rPr?.getAttribute('u') && rPr.getAttribute('u') !== 'none' && 'text-decoration:underline', color && `color:${color}`].filter(Boolean).join(';');
      return `<span style="${st}">${escapeHtml(first(r, 't')?.textContent || '')}</span>`;
    }).join('');
    const endSize = first(p, 'endParaRPr')?.getAttribute('sz');
    const empty = !runs ? `<span style="font-size:${endSize ? endSize / 100 : 18}pt">&nbsp;</span>` : '';
    return `<p style="text-align:${algn};${lvl ? `margin-left:${lvl * 24}pt;` : ''}">${bullet ? escapeHtml(bullet) : ''}${runs || empty}</p>`;
  }).join('');
  return `<div class="tx" style="justify-content:${justify}">${paras}</div>`;
}

async function background(doc, rel, ctx) {
  if (!doc) return null;
  const bg = first(doc, 'bg');
  if (!bg) return null;
  const bgPr = first(bg, 'bgPr');
  if (bgPr) {
    const blip = first(bgPr, 'blip');
    if (blip) {
      const url = await mediaUrl(ctx.zip, rel[blip.getAttribute('r:embed')]);
      if (url) return `background:url('${url}') center/cover no-repeat`;
    }
    const c = solidFill(bgPr, ctx.theme, true);
    if (c) return `background:${c}`;
    const g = first(bgPr, 'gradFill');
    if (g) {
      const stops = all(g, 'gs').map((s) => colorOf(s, ctx.theme)).filter(Boolean);
      if (stops.length) return `background:linear-gradient(${stops.join(',')})`;
    }
  }
  const ref = first(bg, 'bgRef');
  const c = ref && colorOf(ref, ctx.theme);
  return c ? `background:${c}` : null;
}

/** Colour of a direct a:solidFill child (or grand-child for rPr). */
function solidFill(node, theme, direct = false) {
  const fill = [...node.children].find((c) => c.localName === 'solidFill') || (!direct && first(node, 'solidFill'));
  return fill ? colorOf(fill, theme) : null;
}

function colorOf(node, theme) {
  const srgb = first(node, 'srgbClr');
  let hex = srgb?.getAttribute('val');
  let mod = srgb;
  if (!hex) {
    const sc = first(node, 'schemeClr');
    if (sc) { hex = theme[sc.getAttribute('val')]; mod = sc; }
  }
  if (!hex) {
    const sys = first(node, 'sysClr');
    hex = sys?.getAttribute('lastClr');
    mod = sys;
  }
  if (!hex || !/^[0-9a-f]{6}$/i.test(hex)) return null;
  let [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const lumMod = mod && first(mod, 'lumMod')?.getAttribute('val');
  const lumOff = mod && first(mod, 'lumOff')?.getAttribute('val');
  if (lumMod || lumOff) {
    const k = (lumMod ? +lumMod : 100000) / 100000;
    const o = (lumOff ? +lumOff : 0) / 100000 * 255;
    [r, g, b] = [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v * k + o))));
  }
  const alpha = mod && first(mod, 'alpha')?.getAttribute('val');
  return alpha ? `rgba(${r},${g},${b},${(+alpha / 100000).toFixed(2)})` : `rgb(${r},${g},${b})`;
}

async function readTheme(zip, xml) {
  const path = Object.keys(zip.files).find((p) => /^ppt\/theme\/theme\d+\.xml$/.test(p));
  const doc = path ? await xml(path) : null;
  const map = {};
  const scheme = doc && first(doc, 'clrScheme');
  if (scheme) for (const c of scheme.children) {
    const v = first(c, 'srgbClr')?.getAttribute('val') || first(c, 'sysClr')?.getAttribute('lastClr');
    if (v) map[c.localName] = v;
  }
  Object.assign(map, { tx1: map.dk1, bg1: map.lt1, tx2: map.dk2, bg2: map.lt2 });
  return map;
}

async function rels(zip, path) {
  const relPath = path.replace(/([^/]+)$/, '_rels/$1.rels');
  const f = zip.file(relPath);
  if (!f) return {};
  const doc = new DOMParser().parseFromString(await f.async('string'), 'application/xml');
  const dir = path.replace(/[^/]+$/, '');
  const out = {};
  for (const r of all(doc, 'Relationship')) {
    if (r.getAttribute('TargetMode') === 'External') continue;
    out[r.getAttribute('Id')] = resolvePath(dir, r.getAttribute('Target'));
  }
  return out;
}

function resolvePath(dir, target) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = (dir + target).split('/');
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', svg: 'image/svg+xml', webp: 'image/webp', tif: 'image/tiff', tiff: 'image/tiff' };
const mediaCache = new WeakMap();
async function mediaUrl(zip, path) {
  if (!path) return null;
  const ext = path.split('.').pop().toLowerCase();
  if (!MIME[ext]) return null; // emf/wmf vector clip-art cannot be shown in a browser
  let cache = mediaCache.get(zip);
  if (!cache) mediaCache.set(zip, (cache = new Map()));
  if (!cache.has(path)) {
    const f = zip.file(path);
    cache.set(path, f ? `data:${MIME[ext]};base64,${await f.async('base64')}` : null);
  }
  return cache.get(path);
}

// ------------------------------------------------------------------ helpers

const first = (node, name) => (node ? node.getElementsByTagNameNS('*', name)[0] || null : null);
const all = (node, name) => (node ? [...node.getElementsByTagNameNS('*', name)] : []);
const isZip = (b) => b[0] === 0x50 && b[1] === 0x4b;
const toArrayBuffer = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
