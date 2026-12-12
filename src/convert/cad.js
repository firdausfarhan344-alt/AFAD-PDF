/**
 * CAD drawings (DXF) and SVG → print-ready HTML pages.
 */
import { wrapDocument, pageGeometry } from './html2pdf.js';

// ------------------------------------------------------------------ DXF

/** Parse DXF text and draw it as an SVG string. Returns { svg, width, height } (drawing units). */
export async function dxfToSvg(text, { monochrome = false, lineWidth = 0.35 } = {}) {
  if (!/^\s*0\s*[\r\n]+\s*SECTION/i.test(text.slice(0, 400)) && !/SECTION/.test(text.slice(0, 2000))) {
    throw new Error('This is not an ASCII DXF file. Binary DXF and DWG files are not supported; save the drawing as ASCII DXF first.');
  }
  const { default: DxfParser } = await import('dxf-parser');
  let dxf;
  try { dxf = new DxfParser().parseSync(text); } catch (e) { throw new Error('Could not read this DXF file: ' + (e.message || e)); }
  const blocks = dxf.blocks || {};
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const grow = (x, y) => { if (Number.isFinite(x) && Number.isFinite(y)) { box.x0 = Math.min(box.x0, x); box.y0 = Math.min(box.y0, y); box.x1 = Math.max(box.x1, x); box.y1 = Math.max(box.y1, y); } };
  const layerColor = (name) => dxf.tables?.layer?.layers?.[name]?.color;
  const hidden = (name) => { const l = dxf.tables?.layer?.layers?.[name]; return l && (l.visible === false || l.frozen); };

  const parts = [];
  const draw = (entities, M, depth = 0) => {
    if (depth > 8) return;
    for (const e of entities || []) {
      if (e.layer && hidden(e.layer)) continue;
      let color = e.color ?? layerColor(e.layer);
      if (color === undefined || color === 0xffffff || monochrome) color = 0;
      const stroke = '#' + color.toString(16).padStart(6, '0');
      const pt = (p) => { const q = apply(M, p.x || 0, p.y || 0); grow(q.x, q.y); return q; };
      const path = (d) => parts.push(`<path d="${d}" stroke="${stroke}" fill="none"/>`);
      switch (e.type) {
        case 'LINE': {
          const [a, b] = e.vertices.map(pt);
          path(`M${f(a.x)} ${f(a.y)}L${f(b.x)} ${f(b.y)}`);
          break;
        }
        case 'LWPOLYLINE':
        case 'POLYLINE': {
          const vs = (e.vertices || []).filter((v) => !v.faces);
          if (vs.length < 2) break;
          const closed = e.shape || e.closed;
          let d = '';
          const n = closed ? vs.length : vs.length - 1;
          const p0 = pt(vs[0]);
          d += `M${f(p0.x)} ${f(p0.y)}`;
          for (let i = 0; i < n; i++) {
            const a = vs[i], b = vs[(i + 1) % vs.length];
            if (a.bulge) for (const q of bulgePoints(a, b, a.bulge)) { const r = pt(q); d += `L${f(r.x)} ${f(r.y)}`; }
            else { const r = pt(b); d += `L${f(r.x)} ${f(r.y)}`; }
          }
          path(d + (closed ? 'Z' : ''));
          break;
        }
        case 'CIRCLE':
          path(arcPath(e.center, e.radius, 0, Math.PI * 2, M, grow));
          break;
        case 'ARC': {
          let s = e.startAngle, t = e.endAngle;
          if (t <= s) t += Math.PI * 2;
          path(arcPath(e.center, e.radius, s, t, M, grow));
          break;
        }
        case 'ELLIPSE': {
          const ma = e.majorAxisEndPoint, rx = Math.hypot(ma.x, ma.y), ry = rx * e.axisRatio, rot = Math.atan2(ma.y, ma.x);
          let s = e.startAngle ?? 0, t = e.endAngle ?? Math.PI * 2;
          if (t <= s) t += Math.PI * 2;
          const pts = [];
          for (let k = 0; k <= 72; k++) {
            const a = s + ((t - s) * k) / 72;
            const x = rx * Math.cos(a), y = ry * Math.sin(a);
            pts.push(pt({ x: e.center.x + x * Math.cos(rot) - y * Math.sin(rot), y: e.center.y + x * Math.sin(rot) + y * Math.cos(rot) }));
          }
          path('M' + pts.map((p) => `${f(p.x)} ${f(p.y)}`).join('L'));
          break;
        }
        case 'SPLINE': {
          const pts = splinePoints(e).map(pt);
          if (pts.length > 1) path('M' + pts.map((p) => `${f(p.x)} ${f(p.y)}`).join('L') + (e.closed ? 'Z' : ''));
          break;
        }
        case 'SOLID':
        case '3DFACE': {
          const ps = (e.points || e.vertices || []).map(pt);
          if (ps.length >= 3) {
            const order = e.type === 'SOLID' && ps.length === 4 ? [ps[0], ps[1], ps[3], ps[2]] : ps;
            parts.push(`<path d="M${order.map((p) => `${f(p.x)} ${f(p.y)}`).join('L')}Z" fill="${e.type === 'SOLID' ? stroke : 'none'}" stroke="${stroke}"/>`);
          }
          break;
        }
        case 'POINT': {
          const p = pt(e.position);
          parts.push(`<circle cx="${f(p.x)}" cy="${f(p.y)}" r="${f(lineWidth)}" fill="${stroke}"/>`);
          break;
        }
        case 'TEXT':
        case 'MTEXT':
        case 'ATTRIB': {
          const at = e.startPoint || e.position;
          if (!at || !e.text) break;
          const p = pt(at);
          const h = (e.textHeight || e.height || 2.5) * scaleOf(M);
          const rot = (e.rotation || 0) + angleOf(M);
          const txt = cleanMText(e.text);
          const anchor = { 1: 'start', 2: 'middle', 3: 'end' }[((e.attachmentPoint || 1) - 1) % 3 + 1] || 'start';
          // text is drawn in an un-mirrored group because the whole drawing is flipped on y
          const lines = txt.split('\n');
          lines.forEach((line, i) => {
            grow(p.x + line.length * h * 0.6, p.y + h);
            parts.push(`<text x="${f(p.x)}" y="${f(-p.y + i * h * 1.4)}" font-size="${f(h)}" fill="${stroke}" text-anchor="${anchor}" transform="scale(1,-1)${rot ? ` rotate(${f(-rot)} ${f(p.x)} ${f(-p.y)})` : ''}" font-family="Arial, sans-serif" stroke="none">${escapeXml(line)}</text>`);
          });
          break;
        }
        case 'INSERT':
        case 'DIMENSION': {
          const blk = blocks[e.name || e.block];
          if (!blk) break;
          const base = blk.position || { x: 0, y: 0 };
          const pos = e.type === 'DIMENSION' ? { x: 0, y: 0 } : e.position || { x: 0, y: 0 };
          const sx = e.xScale ?? 1, sy = e.yScale ?? 1, r = ((e.rotation || 0) * Math.PI) / 180;
          const cols = Math.max(1, e.columnCount || 1), rows = Math.max(1, e.rowCount || 1);
          for (let ci = 0; ci < cols; ci++) for (let ri = 0; ri < rows; ri++) {
            const local = mul(mul(mul(translate(pos.x + ci * (e.columnSpacing || 0), pos.y + ri * (e.rowSpacing || 0)), rotate(r)), scale(sx, sy)), translate(-base.x, -base.y));
            draw(blk.entities, mul(M, local), depth + 1);
          }
          break;
        }
        default:
          break; // HATCH, IMAGE, 3D solids… are skipped
      }
    }
  };
  draw(dxf.entities, [1, 0, 0, 1, 0, 0]);
  if (!parts.length || !Number.isFinite(box.x0)) throw new Error('No drawable entities were found in this DXF file.');

  const w = Math.max(box.x1 - box.x0, 1e-6), h = Math.max(box.y1 - box.y0, 1e-6);
  const pad = Math.max(w, h) * 0.01;
  const vb = [box.x0 - pad, -(box.y1 + pad), w + 2 * pad, h + 2 * pad];
  const sw = Math.max(w, h) / 1500; // hairline relative to drawing size
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.map(f).join(' ')}" preserveAspectRatio="xMidYMid meet">
<g transform="scale(1,-1)" stroke-width="${f(sw)}" stroke-linecap="round" stroke-linejoin="round">${parts.join('\n')}</g></svg>`;
  return { svg, width: vb[2], height: vb[3] };
}

const f = (n) => (Math.round(n * 1000) / 1000).toString();
const escapeXml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function cleanMText(t) {
  return String(t)
    .replace(/\\P/g, '\n')
    .replace(/\\[ACcFfHhQqTtWw][^;]*;/g, '')
    .replace(/\\[LlOoKk]/g, '')
    .replace(/\\S([^;]*)\^([^;]*);/g, '$1/$2')
    .replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±')
    .replace(/[{}]/g, '')
    .replace(/\\\\/g, '\\');
}

// 2D affine matrices [a b c d e f] (x' = a x + c y + e, y' = b x + d y + f)
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const translate = (x, y) => [1, 0, 0, 1, x, y];
const scale = (x, y) => [x, 0, 0, y, 0, 0];
const rotate = (r) => [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];
const apply = (m, x, y) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
const scaleOf = (m) => Math.hypot(m[0], m[1]);
const angleOf = (m) => (Math.atan2(m[1], m[0]) * 180) / Math.PI;

function arcPath(c, r, s, t, M, grow) {
  const n = Math.max(8, Math.ceil(((t - s) / (Math.PI * 2)) * 96));
  let d = '';
  for (let k = 0; k <= n; k++) {
    const a = s + ((t - s) * k) / n;
    const p = apply(M, c.x + r * Math.cos(a), c.y + r * Math.sin(a));
    grow(p.x, p.y);
    d += `${k ? 'L' : 'M'}${f(p.x)} ${f(p.y)}`;
  }
  return d;
}

function bulgePoints(a, b, bulge) {
  const theta = 4 * Math.atan(bulge);
  const dx = b.x - a.x, dy = b.y - a.y, chord = Math.hypot(dx, dy);
  if (!chord) return [b];
  const r = chord / (2 * Math.sin(theta / 2));
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const h = r * Math.cos(theta / 2);
  const cx = mx - (h * dy) / chord, cy = my + (h * dx) / chord;
  const s = Math.atan2(a.y - cy, a.x - cx);
  const n = Math.max(4, Math.ceil(Math.abs(theta) / (Math.PI / 24)));
  const out = [];
  for (let k = 1; k <= n; k++) {
    const ang = s + (theta * k) / n;
    out.push({ x: cx + Math.abs(r) * Math.cos(ang), y: cy + Math.abs(r) * Math.sin(ang) });
  }
  out[out.length - 1] = b;
  return out;
}

/** Evaluate a B-spline (de Boor); falls back to fit or control points. */
function splinePoints(e) {
  const cps = e.controlPoints || [];
  const k = e.knotValues || [];
  const p = e.degreeOfSplineCurve || 3;
  if (cps.length > p && k.length === cps.length + p + 1) {
    const out = [];
    const t0 = k[p], t1 = k[k.length - p - 1];
    const steps = Math.min(400, cps.length * 12);
    for (let s = 0; s <= steps; s++) {
      const t = Math.min(t0 + ((t1 - t0) * s) / steps, t1 - 1e-9);
      let i = p;
      while (i < k.length - p - 2 && t >= k[i + 1]) i++;
      const d = [];
      for (let j = 0; j <= p; j++) d.push({ ...cps[i - p + j] });
      for (let r = 1; r <= p; r++) for (let j = p; j >= r; j--) {
        const den = k[i + 1 + j - r] - k[i - p + j];
        const a = den ? (t - k[i - p + j]) / den : 0;
        d[j] = { x: (1 - a) * d[j - 1].x + a * d[j].x, y: (1 - a) * d[j - 1].y + a * d[j].y };
      }
      out.push(d[p]);
    }
    return out;
  }
  return e.fitPoints?.length ? e.fitPoints : cps;
}

// ------------------------------------------------------------------ SVG

/** Check and clean an SVG file. Returns { svg, width, height } in CSS px. */
export function readSvg(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.localName !== 'svg' || doc.getElementsByTagName('parsererror').length) throw new Error('This is not a valid SVG file.');
  doc.querySelectorAll('script, foreignObject').forEach((n) => n.remove());
  for (const el of doc.querySelectorAll('*')) for (const a of [...el.attributes]) {
    if (/^on/i.test(a.name) || (/href$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) el.removeAttribute(a.name);
  }
  const vb = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  const len = (v) => {
    const m = String(v || '').match(/^([\d.]+)\s*(px|pt|mm|cm|in)?$/);
    if (!m) return null;
    return +m[1] * ({ pt: 4 / 3, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 }[m[2]] || 1);
  };
  let w = len(svg.getAttribute('width')), h = len(svg.getAttribute('height'));
  if ((!w || !h) && vb.length === 4 && vb[2] > 0) { w = w || (h ? (h * vb[2]) / vb[3] : vb[2]); h = h || (w * vb[3]) / vb[2]; }
  w = w || 800; h = h || 600;
  if (vb.length !== 4) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  return { svg: new XMLSerializer().serializeToString(svg), width: w, height: h };
}

/**
 * Place a drawing on one page. page: 'fit' (page = drawing size, w/h in pt)
 * or a paper name; orientation follows the drawing unless forced.
 */
export function drawingPage(svg, { width, height, page = 'A4', orientation = 'auto', margin = 28, title }) {
  let geo;
  if (page === 'fit') geo = { page: { width: width + 2 * margin, height: height + 2 * margin }, margin: 0 };
  else {
    const landscape = orientation === 'landscape' || (orientation === 'auto' && width > height);
    const g = pageGeometry({ page, landscape });
    geo = { page: { width: g.width, height: g.height }, margin: 0 };
  }
  const g = pageGeometry(geo);
  const inner = `<div class="afad-page" style="width:${g.width}pt;height:${g.height}pt;padding:${margin}pt;box-sizing:border-box">${svg}</div>`;
  return wrapDocument(inner, { ...geo, title, css: '.afad-page>svg{display:block;width:100%;height:100%}' });
}
