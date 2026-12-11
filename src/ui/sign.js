import { h } from '../lib/util.js';
import { renderPage, canvasToBytes } from '../lib/render.js';
import { icon } from './icons.js';

/**
 * Signature workspace.
 *  - sidebar(): draw / type / upload a signature
 *  - main: one page at a time; click to place, drag to move, × to remove
 * getSignature() -> { image: {bytes,type}, placements: [{page,x,y,width}] }
 */
export function signWorkspace({ pdf, onChange }) {
  let sigUrl = null;      // data URL for preview
  let sigImage = null;    // { bytes, type }
  let sigRatio = 0.4;     // height / width
  let width = 0.28;       // fraction of page width
  let current = 1;
  const placements = [];  // { id, page, x, y } (x,y = top-left fraction)
  let nextId = 1;

  // ------------------------------------------------------------ main area
  const stage = h('div.signstage');
  const pageWrap = h('div.signpage');
  const pageLabel = h('span.muted');
  const prev = h('button.btn.ghost.sm', { type: 'button', onclick: () => go(current - 1), 'aria-label': 'Previous page' }, icon('back', 16));
  const next = h('button.btn.ghost.sm', { type: 'button', onclick: () => go(current + 1), 'aria-label': 'Next page' }, icon('arrow', 16));
  const hint = h('p.hint', 'Create your signature on the right, then click the page to place it.');
  stage.append(h('div.gridbar', prev, pageLabel, next, h('span.spacer'), hint), pageWrap);

  let renderToken = 0;
  async function go(n) {
    if (n < 1 || n > pdf.numPages) return;
    current = n;
    pageLabel.textContent = `Page ${n} of ${pdf.numPages}`;
    prev.disabled = n === 1;
    next.disabled = n === pdf.numPages;
    const token = ++renderToken;
    const page = await pdf.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const cssW = Math.min(760, stage.clientWidth || 760);
    const { canvas } = await renderPage(pdf, n, (cssW / base.width) * Math.min(2, devicePixelRatio || 1));
    if (token !== renderToken) return;
    canvas.className = 'pagecanvas';
    pageWrap.replaceChildren(canvas);
    pageWrap.style.aspectRatio = `${base.width} / ${base.height}`;
    drawOverlays();
  }

  pageWrap.addEventListener('click', (e) => {
    if (e.target.closest('.sigbox')) return;
    if (!sigImage) { flash(); return; }
    const r = pageWrap.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width;
    const fy = (e.clientY - r.top) / r.height;
    const hFrac = (width * sigRatio * r.width) / r.height;
    placements.push({ id: nextId++, page: current - 1, x: clamp(fx - width / 2, 0, 1 - width), y: clamp(fy - hFrac / 2, 0, 1 - hFrac) });
    drawOverlays();
    changed();
  });

  function flash() {
    hint.textContent = 'First create a signature in the panel on the right →';
    hint.classList.add('warn');
    setTimeout(() => hint.classList.remove('warn'), 1500);
  }

  function drawOverlays() {
    pageWrap.querySelectorAll('.sigbox').forEach((b) => b.remove());
    const r = pageWrap.getBoundingClientRect();
    for (const p of placements.filter((p) => p.page === current - 1)) {
      const box = h('div.sigbox', { style: { left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${width * 100}%` } },
        h('img', { src: sigUrl, alt: 'Signature', draggable: false }),
        h('button.x', { type: 'button', 'aria-label': 'Remove signature', onclick: (e) => {
          e.stopPropagation();
          placements.splice(placements.indexOf(p), 1);
          drawOverlays();
          changed();
        } }, icon('close', 12)));
      // drag to move
      box.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.x')) return;
        e.preventDefault();
        box.setPointerCapture(e.pointerId);
        const start = { x: e.clientX, y: e.clientY, px: p.x, py: p.y };
        const hFrac = box.offsetHeight / r.height;
        const moveH = (ev) => {
          const rr = pageWrap.getBoundingClientRect();
          p.x = clamp(start.px + (ev.clientX - start.x) / rr.width, 0, 1 - width);
          p.y = clamp(start.py + (ev.clientY - start.y) / rr.height, 0, 1 - hFrac);
          box.style.left = `${p.x * 100}%`;
          box.style.top = `${p.y * 100}%`;
        };
        const up = () => { box.removeEventListener('pointermove', moveH); box.removeEventListener('pointerup', up); changed(); };
        box.addEventListener('pointermove', moveH);
        box.addEventListener('pointerup', up);
      });
      pageWrap.append(box);
    }
  }

  // ------------------------------------------------------------ sidebar
  const tabs = ['Draw', 'Type', 'Upload'];
  let tab = 'Draw';
  const tabBar = h('div.segmented');
  const panel = h('div.sigpanel');
  const preview = h('div.sigpreview', h('span.muted', 'No signature yet'));
  const color = { value: '#1b2a6b' };

  function setTab(t) {
    tab = t;
    tabBar.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.textContent === t));
    panel.replaceChildren(t === 'Draw' ? drawPanel() : t === 'Type' ? typePanel() : uploadPanel());
  }
  tabs.forEach((t) => tabBar.append(h('button', { type: 'button', onclick: () => setTab(t) }, t)));

  async function useCanvas(canvas) {
    const trimmed = trim(canvas);
    if (!trimmed) return;
    sigImage = { bytes: await canvasToBytes(trimmed, 'image/png'), type: 'png' };
    sigUrl = trimmed.toDataURL('image/png');
    sigRatio = trimmed.height / trimmed.width;
    preview.replaceChildren(h('img', { src: sigUrl, alt: 'Your signature' }));
    hint.textContent = 'Click on the page to place your signature. Drag to move it.';
    drawOverlays();
    changed();
  }

  function drawPanel() {
    const c = h('canvas.sigpad', { width: 640, height: 240 });
    const ctx = c.getContext('2d');
    ctx.lineCap = ctx.lineJoin = 'round';
    let drawing = false;
    let lastPt = null;
    const pt = (e) => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * (c.width / r.width), (e.clientY - r.top) * (c.height / r.height)]; };
    c.addEventListener('pointerdown', (e) => { drawing = true; c.setPointerCapture(e.pointerId); lastPt = pt(e); });
    c.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      const p = pt(e);
      ctx.strokeStyle = color.value;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(...lastPt);
      ctx.lineTo(...p);
      ctx.stroke();
      lastPt = p;
    });
    const end = () => { if (drawing) { drawing = false; useCanvas(c); } };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    return h('div',
      c,
      h('div.row', colorPicker(), h('span.spacer'),
        h('button.link', { type: 'button', onclick: () => ctx.clearRect(0, 0, c.width, c.height) }, 'Clear')));
  }

  function typePanel() {
    const fonts = [
      ['cursive', '"Segoe Script", "Brush Script MT", "Snell Roundhand", cursive'],
      ['serif', 'Georgia, "Times New Roman", serif'],
      ['italic', 'italic 1em Georgia, serif'],
    ];
    let family = fonts[0][1];
    const input = h('input', { type: 'text', placeholder: 'Your name', maxlength: 60, oninput: build });
    const choose = h('div.segmented', fonts.map(([n, f], i) => h('button', { type: 'button', class: i === 0 ? 'on' : '', style: { fontFamily: f.replace('italic 1em ', ''), fontStyle: f.startsWith('italic') ? 'italic' : '' },
      onclick: (e) => { family = f; choose.querySelectorAll('button').forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on'); build(); } }, 'Signature')));
    function build() {
      const text = input.value.trim();
      if (!text) return;
      const c = document.createElement('canvas');
      c.width = 1200; c.height = 300;
      const ctx = c.getContext('2d');
      const italic = family.startsWith('italic');
      ctx.font = `${italic ? 'italic ' : ''}120px ${family.replace('italic 1em ', '')}`;
      ctx.fillStyle = color.value;
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 30, 150, 1140);
      useCanvas(c);
    }
    return h('div', input, choose, h('div.row', colorPicker(build)));
  }

  function uploadPanel() {
    const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', onchange: async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const bmp = await createImageBitmap(file);
      const c = document.createElement('canvas');
      const scale = Math.min(1, 1200 / bmp.width);
      c.width = bmp.width * scale; c.height = bmp.height * scale;
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      if (removeBg.checked) whiteToTransparent(c);
      useCanvas(c);
    } });
    const removeBg = h('input', { type: 'checkbox', checked: true });
    return h('div', h('label.filepick', icon('upload', 18), 'Choose an image', input),
      h('label.check', removeBg, h('span', 'Make white background transparent')));
  }

  function colorPicker(after) {
    return h('div.colors', ['#1b2a6b', '#111111', '#1d4ed8', '#b91c1c'].map((c) =>
      h('button.swatch', { type: 'button', style: { background: c }, 'aria-label': `Ink ${c}`, onclick: () => { color.value = c; after?.(); } })));
  }

  const sizeOut = h('output', `${Math.round(width * 100)}%`);
  const sizeInput = h('input', { type: 'range', min: 8, max: 60, value: width * 100, oninput: (e) => {
    width = Number(e.target.value) / 100;
    sizeOut.textContent = `${e.target.value}%`;
    placements.forEach((p) => { p.x = Math.min(p.x, 1 - width); });
    drawOverlays();
  } });
  const countEl = h('p.help');
  const allPages = h('button.btn.ghost.sm', { type: 'button', onclick: () => {
    const ref = placements.find((p) => p.page === current - 1);
    if (!ref) { flash(); return; }
    for (let i = 0; i < pdf.numPages; i++) if (!placements.some((p) => p.page === i)) placements.push({ id: nextId++, page: i, x: ref.x, y: ref.y });
    drawOverlays();
    changed();
  } }, 'Copy to every page');

  const sidebar = h('div.form',
    h('div.field', h('span.label', 'Your signature'), tabBar, panel, preview),
    h('div.field', h('div.label-row', h('span.label', 'Signature size'), sizeOut), sizeInput),
    h('div.field', countEl, allPages),
  );
  setTab(tab);

  function changed() {
    const n = placements.length;
    countEl.textContent = n ? `${n} signature${n === 1 ? '' : 's'} placed.` : 'No signatures placed yet.';
    onChange?.();
  }
  changed();

  const ro = new ResizeObserver(() => drawOverlays());
  ro.observe(pageWrap);
  go(1);

  return {
    el: stage,
    sidebar,
    getSignature: () => ({ image: sigImage, placements: placements.map((p) => ({ page: p.page, x: p.x, y: p.y, width })) }),
    destroy: () => ro.disconnect(),
  };
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Crop transparent/near-white borders off a canvas. */
function trim(canvas) {
  const ctx = canvas.getContext('2d');
  const { width: w, height: hgt } = canvas;
  const d = ctx.getImageData(0, 0, w, hgt).data;
  let x0 = w, y0 = hgt, x1 = -1, y1 = -1;
  for (let y = 0; y < hgt; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (d[i + 3] > 16 && !(d[i] > 245 && d[i + 1] > 245 && d[i + 2] > 245)) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  const pad = 6;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(hgt - 1, y1 + pad);
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
  out.getContext('2d').drawImage(canvas, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

function whiteToTransparent(canvas) {
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const m = Math.min(d[i], d[i + 1], d[i + 2]);
    if (m > 235) d[i + 3] = 0;
    else if (m > 200) d[i + 3] = Math.round(d[i + 3] * (235 - m) / 35);
  }
  ctx.putImageData(img, 0, 0);
}
