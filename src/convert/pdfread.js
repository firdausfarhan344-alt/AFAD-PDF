/**
 * Reads the structure of PDF pages for the "PDF to ..." converters:
 * positioned text runs with font style, vector paths, image boxes, and a
 * render of the page *without* its text (used as the picture layer behind
 * editable text in Word, PowerPoint and HTML output).
 *
 * Coordinates are PDF points measured from the top-left of the page as it is
 * displayed (the page's own rotation applied).
 */
import { OPS, Util } from 'pdfjs-dist';
export { flatten, toLines, bodySize, toParagraphs, toTable, isNumberText, parseNumber } from './layout.js';

const DRAW = { moveTo: 0, lineTo: 1, curveTo: 2, quadraticCurveTo: 3, closePath: 4 };
const PAINT = new Map([
  [OPS.stroke, { stroke: true }],
  [OPS.closeStroke, { stroke: true, close: true }],
  [OPS.fill, { fill: true }],
  [OPS.eoFill, { fill: true, evenOdd: true }],
  [OPS.fillStroke, { fill: true, stroke: true }],
  [OPS.eoFillStroke, { fill: true, stroke: true, evenOdd: true }],
  [OPS.closeFillStroke, { fill: true, stroke: true, close: true }],
  [OPS.closeEOFillStroke, { fill: true, stroke: true, close: true, evenOdd: true }],
]);

/** Everything a converter needs about one page. */
export async function readPage(pdf, pageNumber, { vectors = false } = {}) {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const ops = await page.getOperatorList();
  const content = await page.getTextContent({ includeMarkedContent: false });
  const text = textRuns(page, viewport, content);
  const g = walkOperators(ops, viewport, vectors);
  return { page, width: viewport.width, height: viewport.height, text, paths: g.paths, images: g.images };
}

// ------------------------------------------------------------------ text

function fontInfo(page, name, styles) {
  let f = null;
  try { if (page.commonObjs.has(name)) f = page.commonObjs.get(name); } catch { /* not loaded */ }
  const fam = String(f?.fallbackName || styles[name]?.fontFamily || 'sans-serif');
  const loaded = String(f?.loadedName || '');
  const hint = `${fam} ${loaded}`;
  return {
    family: /mono|courier/i.test(hint) ? 'mono' : /serif/i.test(fam) && !/sans/i.test(fam) ? 'serif' : 'sans',
    bold: !!(f?.bold || f?.black),
    italic: !!f?.italic,
  };
}

function textRuns(page, viewport, content) {
  const runs = [];
  for (const it of content.items) {
    // whitespace runs are dropped: spacing is rebuilt from the gaps between words
    if (!it.str || !it.str.trim()) continue;
    const m = Util.transform(viewport.transform, it.transform);
    const size = Math.hypot(m[2], m[3]);
    if (size < 0.5) continue;
    const angle = Math.atan2(m[1], m[0]);
    const f = fontInfo(page, it.fontName, content.styles);
    const horizontal = Math.abs(angle) < 0.02;
    runs.push({
      // symbol-font bullets (private-use code points) become a normal bullet
      str: it.str.replace(/^[\uf0b7\uf0a7\uf06c\uf0d8\uf0fc\uf076\uf09f\uf0a8\uf0e0]/, '•'),
      x: m[4],
      y: m[5], // baseline
      size,
      width: it.width * (horizontal ? 1 : 1),
      angle, // radians, 0 = normal left-to-right
      horizontal,
      ...f,
      eol: it.hasEOL,
    });
  }
  return runs;
}

// ------------------------------------------------------------------ graphics

function walkOperators(ops, viewport, keepPaths) {
  const paths = [];
  const images = [];
  let ctm = viewport.transform.slice();
  const stack = [];
  let state = { stroke: '#000000', fill: '#000000', lineWidth: 1, fillAlpha: 1, strokeAlpha: 1 };
  const apply = (x, y) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
  const scale = () => Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2])) || 1;
  const { fnArray: fns, argsArray: args } = ops;

  for (let i = 0; i < fns.length; i++) {
    const fn = fns[i], a = args[i];
    switch (fn) {
      case OPS.save: stack.push([ctm.slice(), { ...state }]); break;
      case OPS.restore: if (stack.length) [ctm, state] = stack.pop(); break;
      case OPS.transform: ctm = Util.transform(ctm, a); break;
      case OPS.paintFormXObjectBegin:
        stack.push([ctm.slice(), { ...state }]);
        if (a?.[0]) ctm = Util.transform(ctm, a[0]);
        break;
      case OPS.paintFormXObjectEnd: if (stack.length) [ctm, state] = stack.pop(); break;
      case OPS.setLineWidth: state.lineWidth = a[0]; break;
      case OPS.setStrokeRGBColor: state.stroke = color(a[0]); break;
      case OPS.setFillRGBColor: state.fill = color(a[0]); break;
      case OPS.setFillColorN: state.fill = null; break; // pattern or shading: not exported
      case OPS.setStrokeColorN: state.stroke = null; break;
      case OPS.setGState:
        for (const [k, v] of a[0] || []) {
          if (k === 'LW') state.lineWidth = v;
          if (k === 'CA') state.strokeAlpha = v;
          if (k === 'ca') state.fillAlpha = v;
        }
        break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject: {
        const pts = [apply(0, 0), apply(1, 0), apply(0, 1), apply(1, 1)];
        const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
        const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
        if (box.w > 2 && box.h > 2) images.push(clipBox(box, viewport));
        break;
      }
      case OPS.constructPath: {
        if (!keepPaths) break;
        const [paintOp, data] = a;
        const paint = PAINT.get(paintOp);
        const raw = data?.[0];
        if (!paint || !raw) break;
        const subpaths = [];
        let cur = null;
        for (let k = 0; k < raw.length;) {
          const op = raw[k++];
          if (op === DRAW.moveTo) { cur = { pts: [apply(raw[k++], raw[k++])], closed: false, curves: [] }; subpaths.push(cur); }
          else if (op === DRAW.lineTo) { if (!cur) { cur = { pts: [[0, 0]], closed: false, curves: [] }; subpaths.push(cur); } cur.pts.push(apply(raw[k++], raw[k++])); }
          else if (op === DRAW.curveTo) {
            const c1 = apply(raw[k++], raw[k++]), c2 = apply(raw[k++], raw[k++]), p = apply(raw[k++], raw[k++]);
            if (cur) { cur.curves.push([cur.pts.length - 1, c1, c2]); cur.pts.push(p); }
          } else if (op === DRAW.quadraticCurveTo) {
            const c = apply(raw[k++], raw[k++]), p = apply(raw[k++], raw[k++]);
            if (cur) { const p0 = cur.pts.at(-1); cur.curves.push([cur.pts.length - 1, lerp2(p0, c), lerp2(p, c)]); cur.pts.push(p); }
          } else if (op === DRAW.closePath) { if (cur) cur.closed = true; }
          else break;
        }
        if (paint.close) subpaths.forEach((s) => { s.closed = true; });
        const lw = Math.max(0.25, state.lineWidth * scale());
        paths.push({
          subpaths: subpaths.filter((s) => s.pts.length > 1),
          stroke: paint.stroke ? state.stroke : null,
          fill: paint.fill ? state.fill : null,
          evenOdd: !!paint.evenOdd,
          lineWidth: lw,
          fillAlpha: state.fillAlpha,
          strokeAlpha: state.strokeAlpha,
        });
        break;
      }
      default: break;
    }
  }
  return { paths: paths.filter((p) => p.subpaths.length), images };
}

const lerp2 = (a, c) => [a[0] + (2 / 3) * (c[0] - a[0]), a[1] + (2 / 3) * (c[1] - a[1])];
function color(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c) || ArrayBuffer.isView(c)) return '#' + [...c].slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  return '#000000';
}
function clipBox(b, vp) {
  const x = Math.max(0, b.x), y = Math.max(0, b.y);
  return { x, y, w: Math.min(vp.width, b.x + b.w) - x, h: Math.min(vp.height, b.y + b.h) - y };
}

// ------------------------------------------------------------------ rendering

/**
 * Render a page to a canvas. With `withoutText`, glyphs are skipped so only
 * pictures, shapes and backgrounds remain.
 */
export async function renderLayer(page, scale, { withoutText = false } = {}) {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (withoutText) {
    ctx.fillText = () => {};
    ctx.strokeText = () => {};
  }
  await page.render({ canvas, canvasContext: ctx, viewport, annotationMode: 0 }).promise;
  return canvas;
}

/** Is a canvas (nearly) blank white? Used to skip empty picture layers. */
export function isBlank(canvas) {
  const w = Math.min(200, canvas.width), hgt = Math.min(200, Math.round(canvas.height * (w / canvas.width)));
  const c = document.createElement('canvas');
  c.width = w; c.height = hgt;
  const g = c.getContext('2d');
  g.drawImage(canvas, 0, 0, w, hgt);
  const d = g.getImageData(0, 0, w, hgt).data;
  for (let i = 0; i < d.length; i += 4) if (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245) return false;
  return true;
}

/** Crop part of a rendered canvas (box in pt, canvas rendered at `scale`). */
export function crop(canvas, box, scale) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(box.w * scale));
  c.height = Math.max(1, Math.round(box.h * scale));
  c.getContext('2d').drawImage(canvas, box.x * scale, box.y * scale, box.w * scale, box.h * scale, 0, 0, c.width, c.height);
  return c;
}

export function canvasBytes(canvas, type = 'image/jpeg', quality = 0.88) {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? b.arrayBuffer().then((x) => resolve(new Uint8Array(x))) : reject(new Error('Could not encode image'))), type, quality));
}

