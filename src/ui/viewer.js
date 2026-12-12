/**
 * Full PDF viewer: continuous pages, zoom, rotate, search, selectable text,
 * thumbnails and bookmarks, and markup tools (highlight, pen, box, text,
 * redact) that are burned into the PDF when saved.
 */
import { TextLayer } from 'pdfjs-dist';
import { h, toast, downloadBlob, baseName } from '../lib/util.js';
import { thumbnail, canvasToBytes, openPdf, renderPage as renderToCanvas, closePdf } from '../lib/render.js';
import { annotate, load } from '../core/ops.js';
import { icon } from './icons.js';

const ZOOMS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const COLORS = ['#ffe14d', '#7ee081', '#7cc4ff', '#ff8fb1', '#e53935', '#1e3a8a', '#111111'];
const TOOLS = [
  ['select', 'Select text', 'cursor'],
  ['hand', 'Hand (pan)', 'hand'],
  ['highlight', 'Highlight', 'marker'],
  ['ink', 'Draw', 'pen'],
  ['rect', 'Box', 'square'],
  ['text', 'Add text', 'text'],
  ['redact', 'Redact (black out)', 'redact'],
  ['erase', 'Eraser', 'eraser'],
];

const HINTS = {
  select: 'Select text to copy it. Select text, then press Highlight to mark it.',
  hand: 'Drag to move around the page.',
  highlight: 'Drag over an area to highlight it.',
  ink: 'Draw freehand on the page.',
  rect: 'Drag to draw a box.',
  text: 'Click where the text should go, type, then press Enter.',
  redact: 'Drag over content to black it out. Saving removes it for good.',
  erase: 'Click a mark to remove it.',
};

export function viewer({ file, onClose, onOpenOther }) {
  const pdf = file.pdf;
  const n = pdf.numPages;
  const dpr = () => Math.min(2.5, window.devicePixelRatio || 1);
  let zoom = 1;
  let fit = 'width'; // 'width' | 'page' | null
  let rotation = 0; // view rotation, added to each page's own
  let tool = 'select';
  let color = COLORS[0];
  let dark = false;
  const annots = [];
  const undo = [];
  const pages = []; // { n, el, canvasWrap, textEl, svg, base: {w,h}, rendered: scale|0, task }

  // ------------------------------------------------------------ layout
  const pageInput = h('input.pagein', { type: 'text', inputmode: 'numeric', value: '1', 'aria-label': 'Page number',
    onchange: (e) => goTo(parseInt(e.target.value, 10) || 1), onfocus: (e) => e.target.select() });
  const zoomSel = h('select.zoomsel', { 'aria-label': 'Zoom', onchange: (e) => setZoom(e.target.value) },
    h('option', { value: 'width' }, 'Fit width'), h('option', { value: 'page' }, 'Fit page'),
    ZOOMS.map((z) => h('option', { value: z }, `${Math.round(z * 100)}%`)), h('option.custom', { value: 'custom', hidden: true }, ''));
  const searchIn = h('input.searchin', { type: 'search', placeholder: 'Search in document', 'aria-label': 'Search in document',
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); find(e.shiftKey ? -1 : 1); } },
    oninput: () => { hits = null; countEl.textContent = ''; clearHits(); } });
  const countEl = h('span.hitcount');
  const toolBtns = {};
  const colorBtns = h('div.vcolors', COLORS.map((c) => {
    const b = h('button.swatch', { type: 'button', style: { background: c }, title: 'Colour', 'aria-label': `Colour ${c}`, onclick: () => { color = c; paintTools(); } });
    b.dataset.c = c;
    return b;
  }));
  const saveBtn = h('button.btn.primary.sm', { type: 'button', onclick: save, title: 'Save a copy with your markup (Ctrl+S)' }, icon('download', 16), 'Save');
  const undoBtn = h('button.vbtn', { type: 'button', title: 'Undo (Ctrl+Z)', 'aria-label': 'Undo', onclick: doUndo, disabled: true }, icon('undo', 18));

  const bar = h('div.vbar',
    h('div.vgroup',
      vbtn('sidebar', 'Thumbnails and bookmarks', () => root.classList.toggle('noside')),
      vbtn('back', 'Previous page', () => goTo(current - 1)),
      pageInput, h('span.muted.pagecount', `/ ${n}`),
      vbtn('arrow', 'Next page', () => goTo(current + 1))),
    h('div.vgroup',
      vbtn('minus', 'Zoom out (Ctrl -)', () => step(-1)), zoomSel, vbtn('plus', 'Zoom in (Ctrl +)', () => step(1)),
      vbtn('rotR', 'Rotate view', () => { rotation = (rotation + 90) % 360; relayout(true); })),
    h('div.vgroup.vsearch', icon('search', 16), searchIn, countEl,
      vbtn('up', 'Previous match (Shift+Enter)', () => find(-1)), vbtn('down', 'Next match (Enter)', () => find(1))),
    h('span.spacer'),
    h('div.vgroup',
      vbtn('moon', 'Night reading', () => { dark = !dark; root.classList.toggle('night', dark); }),
      vbtn('expand', 'Full screen', fullscreen),
      vbtn('print', 'Print', print),
      onOpenOther ? vbtn('upload', 'Open another PDF', onOpenOther) : null,
      saveBtn,
      onClose ? vbtn('close', 'Close viewer', onClose) : null),
  );

  const toolbar = h('div.vbar.vtoolrow', { role: 'toolbar', 'aria-label': 'Markup tools' },
    h('div.vgroup.vtools',
      TOOLS.map(([id, label, ic]) => (toolBtns[id] = h('button.vbtn.labeled', { type: 'button', title: label, 'aria-label': label, onclick: () => setTool(id) }, icon(ic, 18), h('span', label.replace(/ \(.*\)$/, '').replace('Select text', 'Select'))))),
      h('span.vsep'), colorBtns, undoBtn),
    h('span.spacer'),
    h('span.muted.vhint'));
  const thumbs = h('div.vthumbs');
  const outline = h('div.voutline', h('p.muted', 'Loading bookmarks…'));
  const sideTabs = h('div.segmented.sidetabs',
    h('button.on', { type: 'button', onclick: (e) => sideTab(e, thumbs) }, 'Pages'),
    h('button', { type: 'button', onclick: (e) => sideTab(e, outline) }, 'Bookmarks'));
  const side = h('aside.vside', sideTabs, thumbs, outline);
  outline.hidden = true;
  const scroller = h('div.vscroll', { tabindex: 0 });
  const stack = h('div.vpages');
  scroller.append(stack);
  const status = h('div.vstatus', h('span', file.name), h('span.muted', `${n} page${n === 1 ? '' : 's'}`), h('span.spacer'), h('span.annotcount.muted'));
  const root = h('div.viewer', bar, toolbar, h('div.vbody', side, scroller), status);

  function vbtn(ic, label, onclick) {
    return h('button.vbtn', { type: 'button', title: label, 'aria-label': label, onclick }, icon(ic, 18));
  }
  function sideTab(e, show) {
    sideTabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget));
    thumbs.hidden = show !== thumbs;
    outline.hidden = show !== outline;
  }

  // ------------------------------------------------------------ pages
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const p = pages[Number(e.target.dataset.i)];
      p.visible = e.isIntersecting;
      if (e.isIntersecting) renderPage(p);
    }
    trimMemory();
  }, { root: scroller, rootMargin: '600px 0px' });

  async function setup() {
    for (let i = 0; i < n; i++) {
      const pg = await pdf.getPage(i + 1);
      const vp = pg.getViewport({ scale: 1, rotation: 0 }); // unrotated size; rotation is applied in geom()
      const p = { i, page: pg, own: pg.rotate || 0, base: { w: vp.width, h: vp.height }, rendered: 0 };
      p.canvasWrap = h('div.vcanvas');
      p.textEl = h('div.textLayer');
      p.svg = svgEl('svg', { class: 'vannots' });
      p.el = h('div.vpage', { 'data-i': i, 'aria-label': `Page ${i + 1}` }, p.canvasWrap, p.textEl, p.svg);
      p.el.dataset.i = i;
      attachDrawing(p);
      pages.push(p);
      stack.append(p.el);
      const tb = h('button.vthumb', { type: 'button', onclick: () => goTo(i + 1) }, h('img', { alt: `Page ${i + 1}` }), h('span', i + 1));
      tb.dataset.i = i;
      thumbs.append(tb);
      thumbIO.observe(tb);
      if (i === 0) { relayout(); }
    }
    relayout();
    pages.forEach((p) => io.observe(p.el));
    loadOutline();
  }

  const thumbIO = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      thumbIO.unobserve(e.target);
      const img = e.target.querySelector('img');
      thumbChain = thumbChain.then(() => thumbnail(pdf, Number(e.target.dataset.i) + 1, 110)).then((url) => { img.src = url; }).catch(() => {});
    }
  }, { root: thumbs, rootMargin: '300px' });
  let thumbChain = Promise.resolve();

  /** Displayed size of page p at the current zoom (CSS px), and its rotation. */
  function geom(p) {
    const rot = (p.own + rotation) % 360;
    const swap = rot === 90 || rot === 270;
    const w = (swap ? p.base.h : p.base.w) * zoom * (96 / 72);
    const hgt = (swap ? p.base.w : p.base.h) * zoom * (96 / 72);
    return { w, h: hgt, rot, swap };
  }

  function computeFit() {
    if (!fit || !pages.length) return;
    const p = pages[Math.min(current - 1, pages.length - 1)] || pages[0];
    const rot = (p.own + rotation) % 360;
    const swap = rot === 90 || rot === 270;
    const pw = (swap ? p.base.h : p.base.w) * (96 / 72);
    const ph = (swap ? p.base.w : p.base.h) * (96 / 72);
    const availW = Math.max(200, scroller.clientWidth - 48);
    const availH = Math.max(200, scroller.clientHeight - 32);
    // fit width uses the widest page so landscape pages never overflow
    const widest = Math.max(...pages.map((q) => {
      const r = (q.own + rotation) % 360;
      return (r === 90 || r === 270 ? q.base.h : q.base.w) * (96 / 72);
    }));
    zoom = fit === 'width' ? Math.min(4, availW / widest) : Math.min(availW / pw, availH / ph);
  }

  function relayout(force) {
    const keep = current;
    computeFit();
    for (const p of pages) {
      const g = geom(p);
      p.el.style.width = `${g.w}px`;
      p.el.style.height = `${g.h}px`;
      p.el.style.setProperty('--total-scale-factor', zoom * (96 / 72));
      p.el.style.setProperty('--scale-factor', zoom * (96 / 72));
      if (force || p.rendered !== zoom || p.rot !== g.rot) { p.stale = true; }
      drawAnnots(p);
    }
    paintZoom();
    pages.filter((p) => p.visible && p.stale).forEach(renderPage);
    if (keep) requestAnimationFrame(() => goTo(keep, true));
  }

  async function renderPage(p) {
    if (!p.stale && p.rendered) return;
    const g = geom(p);
    const scale = zoom * (96 / 72);
    p.task?.cancel?.();
    const vp = p.page.getViewport({ scale: scale * dpr(), rotation: g.rot });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    const ctx = canvas.getContext('2d');
    p.stale = false;
    p.rendered = zoom;
    p.rot = g.rot;
    try {
      p.task = p.page.render({ canvas, canvasContext: ctx, viewport: vp });
      await p.task.promise;
    } catch (err) {
      if (err?.name !== 'RenderingCancelledException') console.warn(err);
      return;
    }
    if (p.rendered !== zoom || p.rot !== g.rot) return; // zoom changed while drawing
    p.canvasWrap.replaceChildren(canvas);
    // selectable text
    try {
      const tvp = p.page.getViewport({ scale, rotation: g.rot });
      p.textEl.replaceChildren();
      const content = p.textContent || (p.textContent = await p.page.getTextContent());
      const tl = new TextLayer({ textContentSource: content, container: p.textEl, viewport: tvp });
      await tl.render();
      if (hits) markHits(p);
    } catch { /* text layer is optional */ }
  }

  function trimMemory() {
    // keep canvases only around what is on screen
    for (const p of pages) {
      if (!p.visible && p.rendered && Math.abs(p.i - (current - 1)) > 6) {
        p.canvasWrap.replaceChildren();
        p.textEl.replaceChildren();
        p.rendered = 0;
        p.stale = true;
      }
    }
  }

  // ------------------------------------------------------------ navigation
  let current = 1;
  scroller.addEventListener('scroll', () => {
    const mid = scroller.scrollTop + scroller.clientHeight * 0.35;
    let best = 1;
    for (const p of pages) if (p.el.offsetTop <= mid) best = p.i + 1;
    if (best !== current) {
      current = best;
      pageInput.value = current;
      thumbs.querySelectorAll('.vthumb').forEach((t) => t.classList.toggle('on', Number(t.dataset.i) === current - 1));
    }
  }, { passive: true });

  function goTo(num, instant) {
    const i = Math.max(1, Math.min(n, num)) - 1;
    const p = pages[i];
    if (!p) return;
    // smooth for the next/previous page, instant for longer jumps
    scroller.scrollTo({ top: p.el.offsetTop - 12, behavior: instant || Math.abs(i + 1 - current) > 1 ? 'auto' : 'smooth' });
    current = i + 1;
    pageInput.value = current;
    const t = thumbs.children[i];
    thumbs.querySelectorAll('.vthumb.on').forEach((x) => x.classList.remove('on'));
    t?.classList.add('on');
    t?.scrollIntoView({ block: 'nearest' });
  }

  function setZoom(v) {
    if (v === 'width' || v === 'page') fit = v;
    else { fit = null; zoom = Math.max(0.25, Math.min(5, Number(v))); }
    relayout();
  }
  function step(dir) {
    const i = ZOOMS.findIndex((z) => z >= zoom - 0.001);
    const next = dir > 0 ? ZOOMS.find((z) => z > zoom + 0.01) : [...ZOOMS].reverse().find((z) => z < zoom - 0.01);
    setZoom(next ?? (i < 0 ? ZOOMS.at(-1) : zoom));
  }
  function paintZoom() {
    const custom = zoomSel.querySelector('.custom');
    if (fit) zoomSel.value = fit;
    else if (ZOOMS.includes(zoom)) zoomSel.value = String(zoom);
    else { custom.hidden = false; custom.textContent = `${Math.round(zoom * 100)}%`; zoomSel.value = 'custom'; }
  }

  async function loadOutline() {
    const items = await pdf.getOutline().catch(() => null);
    outline.replaceChildren();
    if (!items?.length) { outline.append(h('p.muted', 'This document has no bookmarks.')); return; }
    const list = (nodes, depth) => h('ul', nodes.map((o) => h('li',
      h('button.link', { type: 'button', style: { paddingLeft: `${depth * 10}px` }, onclick: () => jump(o.dest) }, o.title || 'Untitled'),
      o.items?.length ? list(o.items, depth + 1) : null)));
    outline.append(list(items, 0));
  }
  async function jump(dest) {
    try {
      const d = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
      if (!d) return;
      const idx = typeof d[0] === 'object' ? await pdf.getPageIndex(d[0]) : d[0];
      goTo(idx + 1);
    } catch { /* broken bookmark */ }
  }

  // ------------------------------------------------------------ search
  let hits = null; // [{ page, text }]
  let hitIndex = -1;
  const pageText = [];
  async function textOf(i) {
    if (pageText[i] === undefined) {
      const p = pages[i];
      const c = p.textContent || (p.textContent = await p.page.getTextContent());
      pageText[i] = c.items.map((it) => it.str || '').join(' ').toLowerCase();
    }
    return pageText[i];
  }
  async function find(dir) {
    const q = searchIn.value.trim().toLowerCase();
    if (!q) return;
    if (!hits) {
      countEl.textContent = 'Searching…';
      hits = [];
      for (let i = 0; i < n; i++) {
        const t = await textOf(i);
        let k = t.indexOf(q);
        while (k >= 0) { hits.push({ page: i }); k = t.indexOf(q, k + q.length); }
      }
      hitIndex = -1;
      pages.forEach(markHits);
      if (!hits.length) { countEl.textContent = 'No matches'; return; }
    }
    if (!hits.length) return;
    // first jump goes to the first match at or after the current page
    if (hitIndex < 0) {
      hitIndex = Math.max(0, hits.findIndex((x) => x.page >= current - 1));
      if (dir < 0) hitIndex = (hitIndex - 1 + hits.length) % hits.length;
    } else hitIndex = (hitIndex + dir + hits.length) % hits.length;
    countEl.textContent = `${hitIndex + 1} of ${hits.length}`;
    goTo(hits[hitIndex].page + 1);
  }
  function markHits(p) {
    const q = searchIn.value.trim().toLowerCase();
    p.textEl.querySelectorAll('span').forEach((s) => {
      s.classList.toggle('hit', !!q && !!hits?.length && s.textContent.toLowerCase().includes(q));
    });
  }
  function clearHits() { stack.querySelectorAll('.textLayer .hit').forEach((s) => s.classList.remove('hit')); }

  // ------------------------------------------------------------ markup
  function setTool(id) {
    // highlighting with text already selected turns the selection into highlights
    if (id === 'highlight') {
      const made = highlightSelection();
      if (made) return;
    }
    tool = id;
    paintTools();
  }
  function paintTools() {
    for (const [id, b] of Object.entries(toolBtns)) b.classList.toggle('on', id === tool);
    colorBtns.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.c === color));
    root.dataset.tool = tool;
    toolbar.querySelector('.vhint').textContent = HINTS[tool] || '';
    undoBtn.disabled = !undo.length;
    const k = annots.length;
    status.querySelector('.annotcount').textContent = k ? `${k} markup item${k === 1 ? '' : 's'} · not saved yet` : '';
  }

  function highlightSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return false;
    const range = sel.getRangeAt(0);
    const added = [];
    for (const r of range.getClientRects()) {
      if (r.width < 1 || r.height < 1) continue;
      const p = pages.find((pg) => pg.el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) || overlaps(pg.el.getBoundingClientRect(), r));
      if (!p) continue;
      const a = toPagePt(p, r.left, r.top);
      const b = toPagePt(p, r.right, r.bottom);
      added.push({ type: 'highlight', page: p.i, x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y), color });
    }
    if (!added.length) return false;
    push(added);
    sel.removeAllRanges();
    return true;
  }
  const overlaps = (a, b) => b.left < a.right && b.right > a.left && b.top < a.bottom && b.bottom > a.top;

  /** Client px → points on the page as the *document* shows it (ignoring the view rotation). */
  function toPagePt(p, cx, cy) {
    const r = p.el.getBoundingClientRect();
    let x = (cx - r.left) / r.width, y = (cy - r.top) / r.height; // 0..1 on screen
    // undo the extra view rotation so markup sticks to the page
    for (let k = 0; k < rotation / 90; k++) [x, y] = [y, 1 - x];
    const s = docSize(p);
    return { x: x * s.w, y: y * s.h };
  }
  /** Size of the page as displayed by the document itself (its own /Rotate applied). */
  function docSize(p) {
    const swap = p.own === 90 || p.own === 270;
    return { w: swap ? p.base.h : p.base.w, h: swap ? p.base.w : p.base.h };
  }

  function push(items) {
    annots.push(...items);
    undo.push(items.length);
    paintTools();
    new Set(items.map((a) => a.page)).forEach((i) => drawAnnots(pages[i]));
  }
  function doUndo() {
    const k = undo.pop();
    if (!k) return;
    const removed = annots.splice(annots.length - k, k);
    paintTools();
    new Set(removed.map((a) => a.page)).forEach((i) => drawAnnots(pages[i]));
  }

  function attachDrawing(p) {
    let draft = null;
    p.svg.addEventListener('pointerdown', (e) => {
      if (['select', 'hand'].includes(tool) || e.button !== 0) return;
      e.preventDefault();
      const pt = toPagePt(p, e.clientX, e.clientY);
      if (tool === 'erase') {
        const target = e.target.closest('[data-a]');
        if (target) {
          const a = annots[Number(target.dataset.a)];
          annots.splice(annots.indexOf(a), 1);
          undo.length = 0; // erasing breaks the simple undo history
          paintTools();
          drawAnnots(p);
        }
        return;
      }
      if (tool === 'text') { addText(p, pt); return; }
      p.svg.setPointerCapture(e.pointerId);
      draft = tool === 'ink'
        ? { type: 'ink', page: p.i, points: [[pt.x, pt.y]], color: color === '#ffe14d' ? '#e53935' : color, width: 2 }
        : { type: tool, page: p.i, x0: pt.x, y0: pt.y, x: pt.x, y: pt.y, w: 0, h: 0, color: tool === 'rect' && color === '#ffe14d' ? '#e53935' : color, width: 2 };
      drawAnnots(p, draft);
    });
    p.svg.addEventListener('pointermove', (e) => {
      if (!draft) return;
      const pt = toPagePt(p, e.clientX, e.clientY);
      if (draft.type === 'ink') draft.points.push([pt.x, pt.y]);
      else Object.assign(draft, { x: Math.min(draft.x0, pt.x), y: Math.min(draft.y0, pt.y), w: Math.abs(pt.x - draft.x0), h: Math.abs(pt.y - draft.y0) });
      drawAnnots(p, draft);
    });
    const end = () => {
      if (!draft) return;
      const d = draft;
      draft = null;
      delete d.x0; delete d.y0;
      if (d.type === 'ink' ? d.points.length > 1 : d.w > 2 && d.h > 2) push([d]);
      else drawAnnots(p);
    };
    p.svg.addEventListener('pointerup', end);
    p.svg.addEventListener('pointercancel', end);
  }

  function addText(p, pt) {
    const r = p.el.getBoundingClientRect();
    const s = docSize(p);
    const box = h('textarea.vtextin', { rows: 1, placeholder: 'Type, then press Enter',
      style: { left: `${((pt.x / s.w) * r.width)}px`, top: `${((pt.y / s.h) * r.height)}px`, color: color === '#ffe14d' ? '#111' : color, fontSize: `${14 * zoom * (96 / 72)}px` } });
    let closed = false;
    const done = (keep) => {
      if (closed) return;
      closed = true;
      const text = box.value.trim();
      box.remove();
      if (keep && text) push([{ type: 'text', page: p.i, x: pt.x, y: pt.y, text, size: 14, color: color === '#ffe14d' ? '#111111' : color }]);
    };
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); done(true); }
      if (e.key === 'Escape') done(false);
    });
    box.addEventListener('blur', () => done(true));
    p.el.append(box);
    box.focus();
    requestAnimationFrame(() => box.focus());
  }

  function drawAnnots(p, draft) {
    if (!p) return;
    const s = docSize(p);
    p.svg.setAttribute('viewBox', `0 0 ${s.w} ${s.h}`);
    p.svg.setAttribute('preserveAspectRatio', 'none');
    // the overlay is drawn in document orientation, then turned with the view
    p.svg.style.transform = rotation ? `rotate(${rotation}deg)` : '';
    const swapView = rotation === 90 || rotation === 270;
    p.svg.style.width = swapView ? `${p.el.clientHeight}px` : '100%';
    p.svg.style.height = swapView ? `${p.el.clientWidth}px` : '100%';
    p.svg.style.left = swapView ? `${(p.el.clientWidth - p.el.clientHeight) / 2}px` : '0';
    p.svg.style.top = swapView ? `${(p.el.clientHeight - p.el.clientWidth) / 2}px` : '0';
    p.svg.replaceChildren();
    const list = annots.map((a, idx) => [a, idx]).filter(([a]) => a.page === p.i);
    if (draft) list.push([draft, -1]);
    for (const [a, idx] of list) {
      let el;
      if (a.type === 'highlight') el = svgEl('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: a.color, 'fill-opacity': 0.4, class: 'hl' });
      else if (a.type === 'redact') el = svgEl('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: '#000' });
      else if (a.type === 'rect') el = svgEl('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: 'none', stroke: a.color, 'stroke-width': a.width });
      else if (a.type === 'ink') el = svgEl('polyline', { points: a.points.map((q) => q.join(',')).join(' '), fill: 'none', stroke: a.color, 'stroke-width': a.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      else if (a.type === 'text') {
        el = svgEl('text', { x: a.x, y: a.y + a.size, 'font-size': a.size, fill: a.color, 'font-family': 'Helvetica, Arial, sans-serif' });
        a.text.split('\n').forEach((line, k) => el.append(svgEl('tspan', { x: a.x, dy: k ? a.size * 1.2 : 0 }, line)));
      }
      if (!el) continue;
      if (idx >= 0) el.dataset.a = idx;
      p.svg.append(el);
    }
  }

  // ------------------------------------------------------------ save / print / screen
  async function save() {
    if (!annots.length) {
      toast('Nothing to save yet. Add highlights, drawings, text or redactions first.');
      return;
    }
    saveBtn.disabled = true;
    try {
      let bytes = await annotate(file.bytes, annots);
      const redacted = [...new Set(annots.filter((a) => a.type === 'redact').map((a) => a.page))];
      if (redacted.length) bytes = await flattenPages(bytes, redacted);
      await downloadBlob(new Blob([bytes], { type: 'application/pdf' }), `${baseName(file.name)}-marked.pdf`);
      toast(redacted.length ? `Saved. ${redacted.length} redacted page${redacted.length === 1 ? ' was' : 's were'} turned into an image so the hidden content is really gone.` : 'Saved a copy with your markup.');
    } catch (err) {
      toast(err.message || String(err), 'error');
    } finally {
      saveBtn.disabled = false;
    }
  }

  async function print() {
    toast('Preparing pages for printing…');
    const holder = h('div#print-root');
    for (let i = 1; i <= n; i++) {
      const pg = await pdf.getPage(i);
      const vp = pg.getViewport({ scale: 150 / 72 });
      const c = document.createElement('canvas');
      c.width = vp.width; c.height = vp.height;
      await pg.render({ canvas: c, canvasContext: c.getContext('2d'), viewport: vp }).promise;
      const url = URL.createObjectURL(new Blob([await canvasToBytes(c, 'image/jpeg', 0.92)], { type: 'image/jpeg' }));
      holder.append(h('img', { src: url, alt: '' }));
      c.width = c.height = 0;
    }
    document.body.append(holder);
    document.body.classList.add('printing');
    const cleanup = () => {
      document.body.classList.remove('printing');
      holder.querySelectorAll('img').forEach((im) => URL.revokeObjectURL(im.src));
      holder.remove();
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    await Promise.all([...holder.querySelectorAll('img')].map((im) => im.decode().catch(() => {})));
    try { window.print(); } catch { toast('Printing is not available here.', 'error'); }
    setTimeout(() => { if (document.body.classList.contains('printing')) cleanup(); }, 60_000);
  }

  function fullscreen() {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else root.requestFullscreen?.().catch(() => toast('Full screen is not available here.'));
  }

  // ------------------------------------------------------------ keys
  const onKey = (e) => {
    if (!root.isConnected) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); searchIn.focus(); searchIn.select(); return; }
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
    if (mod && (e.key === '+' || e.key === '=')) { e.preventDefault(); step(1); return; }
    if (mod && e.key === '-') { e.preventDefault(); step(-1); return; }
    if (mod && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); doUndo(); return; }
    if (typing) return;
    if (e.key === 'PageDown' || (e.key === 'ArrowRight' && !mod)) { e.preventDefault(); goTo(current + 1); }
    if (e.key === 'PageUp' || (e.key === 'ArrowLeft' && !mod)) { e.preventDefault(); goTo(current - 1); }
    if (e.key === 'Home') { e.preventDefault(); goTo(1); }
    if (e.key === 'End') { e.preventDefault(); goTo(n); }
    if (e.key === 'Escape') setTool('select');
  };
  window.addEventListener('keydown', onKey);

  // hand tool: drag to pan
  let pan = null;
  scroller.addEventListener('pointerdown', (e) => {
    if (tool !== 'hand') return;
    pan = { x: e.clientX, y: e.clientY, l: scroller.scrollLeft, t: scroller.scrollTop };
    scroller.setPointerCapture(e.pointerId);
  });
  scroller.addEventListener('pointermove', (e) => {
    if (!pan) return;
    scroller.scrollLeft = pan.l - (e.clientX - pan.x);
    scroller.scrollTop = pan.t - (e.clientY - pan.y);
  });
  scroller.addEventListener('pointerup', () => { pan = null; });
  // ctrl + wheel zoom
  scroller.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    step(e.deltaY < 0 ? 1 : -1);
  }, { passive: false });

  const ro = new ResizeObserver(() => { if (fit) relayout(); });
  ro.observe(scroller);

  paintTools();
  setup();

  return {
    el: root,
    hasChanges: () => annots.length > 0,
    destroy() {
      io.disconnect();
      thumbIO.disconnect();
      ro.disconnect();
      window.removeEventListener('keydown', onKey);
      pages.forEach((p) => p.task?.cancel?.());
    },
  };
}

function svgEl(tag, attrs = {}, text) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
}

/** Replace pages with flat images (used after redaction so covered text is truly removed). */
async function flattenPages(bytes, indices, dpi = 200) {
  const doc = await load(bytes);
  const pdf = await openPdf(bytes);
  try {
    for (const i of indices) {
      const { canvas, width, height } = await renderToCanvas(pdf, i + 1, dpi / 72);
      const img = await doc.embedJpg(await canvasToBytes(canvas, 'image/jpeg', 0.9));
      canvas.width = canvas.height = 0;
      doc.removePage(i);
      const page = doc.insertPage(i, [width, height]);
      page.drawImage(img, { x: 0, y: 0, width, height });
    }
  } finally {
    closePdf(pdf);
  }
  return doc.save({ useObjectStreams: true });
}
