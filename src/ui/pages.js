import { h, uid } from '../lib/util.js';
import { thumbnail } from '../lib/render.js';
import { icon } from './icons.js';

/** Lazily rendered, cached page thumbnails for one pdf.js document. */
function thumbLoader(pdf) {
  const cache = new Map();
  const observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      observer.unobserve(e.target);
      load(e.target);
    }
  }, { rootMargin: '400px' });
  // render thumbnails one at a time so a 300-page file stays responsive
  let chain = Promise.resolve();
  function load(img) {
    const n = Number(img.dataset.page);
    if (!cache.has(n)) cache.set(n, (chain = chain.then(() => thumbnail(pdf, n, 150)).catch(() => '')));
    cache.get(n).then((url) => { if (url) { img.src = url; img.classList.add('ready'); } });
  }
  return {
    img(pageNumber) {
      const img = h('img', { alt: `Page ${pageNumber}`, draggable: false });
      img.dataset.page = pageNumber;
      observer.observe(img);
      return img;
    },
    destroy: () => observer.disconnect(),
  };
}

/**
 * A grid of page thumbnails with optional click selection.
 * onSelect(indices) fires when the user changes the selection.
 */
export function pageGrid({ pdf, selectable, onSelect }) {
  const thumbs = thumbLoader(pdf);
  const n = pdf.numPages;
  let selected = new Set();
  let last = null;
  let rotationFor = () => 0;
  const cards = [];

  const grid = h('div.pagegrid', { class: selectable ? 'selectable' : '' });
  for (let i = 0; i < n; i++) {
    const img = thumbs.img(i + 1);
    const card = h('button.pagecard', {
      type: 'button', 'aria-pressed': 'false', disabled: !selectable,
      onclick: (e) => {
        if (!selectable) return;
        if (e.shiftKey && last !== null) {
          const [a, b] = [Math.min(last, i), Math.max(last, i)];
          for (let k = a; k <= b; k++) selected.add(k);
        } else if (selected.has(i)) selected.delete(i);
        else selected.add(i);
        last = i;
        paint();
        onSelect?.([...selected].sort((x, y) => x - y));
      },
    }, h('div.thumb', img, h('span.check', icon('check', 14))), h('span.num', i + 1));
    cards.push({ card, img });
    grid.append(card);
  }

  function paint() {
    cards.forEach(({ card, img }, i) => {
      const on = selected.has(i);
      card.classList.toggle('selected', on);
      card.setAttribute('aria-pressed', String(on));
      const r = rotationFor(i);
      img.style.transform = r ? `rotate(${r}deg)` : '';
    });
  }

  const toolbar = selectable ? h('div.gridbar',
    h('span.muted', `${n} page${n === 1 ? '' : 's'}`),
    h('span.spacer'),
    h('button.link', { type: 'button', onclick: () => { selected = new Set(cards.map((_, i) => i)); paint(); onSelect?.([...selected]); } }, 'Select all'),
    h('button.link', { type: 'button', onclick: () => { selected = new Set(cards.map((_, i) => i).filter((i) => !selected.has(i))); paint(); onSelect?.([...selected].sort((a, b) => a - b)); } }, 'Invert'),
    h('button.link', { type: 'button', onclick: () => { selected.clear(); paint(); onSelect?.([]); } }, 'Clear'),
  ) : h('div.gridbar', h('span.muted', `${n} page${n === 1 ? '' : 's'}`));

  return {
    el: h('div', toolbar, grid),
    setSelection(indices) { selected = new Set(indices); paint(); },
    setRotation(fn) { rotationFor = fn; paint(); },
    destroy: thumbs.destroy,
  };
}

/**
 * Organize view: reorder by drag and drop (or arrow buttons), rotate,
 * delete and insert blank pages. getPlan() returns the page plan for
 * ops.organize().
 */
export function organizer({ pdf, onChange }) {
  const thumbs = thumbLoader(pdf);
  const initial = () => Array.from({ length: pdf.numPages }, (_, i) => ({ key: uid(), src: i, rotate: 0 }));
  let items = initial();
  const imgs = new Map(); // keep rendered <img> per item key so re-renders are instant
  let dragKey = null;

  const grid = h('div.pagegrid.organize');
  const count = h('span.muted');
  const toolbar = h('div.gridbar', count, h('span.spacer'),
    h('button.link', { type: 'button', onclick: () => { items.reverse(); render(); } }, icon('sort', 16), 'Reverse'),
    h('button.link', { type: 'button', onclick: () => { items.forEach((it) => { it.rotate = (it.rotate + 90) % 360; }); render(); } }, icon('rotR', 16), 'Rotate all'),
    h('button.link', { type: 'button', onclick: () => { items.push({ key: uid(), blank: true }); render(); } }, icon('plus', 16), 'Blank page'),
    h('button.link', { type: 'button', onclick: () => { items = initial(); render(); } }, 'Reset'),
  );

  const move = (from, to) => {
    if (to < 0 || to >= items.length || from === to) return;
    const [it] = items.splice(from, 1);
    items.splice(to, 0, it);
    render();
  };

  function render() {
    grid.replaceChildren();
    items.forEach((it, idx) => {
      let visual;
      if (it.blank) visual = h('div.blank', 'Blank');
      else {
        if (!imgs.has(it.key)) imgs.set(it.key, thumbs.img(it.src + 1));
        visual = imgs.get(it.key);
        visual.style.transform = it.rotate ? `rotate(${it.rotate}deg)` : '';
      }
      const card = h('div.pagecard', { draggable: true, tabindex: 0, 'aria-label': it.blank ? `Blank page, position ${idx + 1}` : `Page ${it.src + 1}, position ${idx + 1}`,
        ondragstart: (e) => { dragKey = it.key; card.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', it.key); },
        ondragend: () => { dragKey = null; card.classList.remove('dragging'); grid.querySelectorAll('.drop-before,.drop-after').forEach((c) => c.classList.remove('drop-before', 'drop-after')); },
        ondragover: (e) => {
          if (!dragKey) return;
          e.preventDefault();
          const r = card.getBoundingClientRect();
          const after = e.clientX > r.left + r.width / 2;
          card.classList.toggle('drop-after', after);
          card.classList.toggle('drop-before', !after);
        },
        ondragleave: () => card.classList.remove('drop-before', 'drop-after'),
        ondrop: (e) => {
          e.preventDefault();
          const from = items.findIndex((x) => x.key === dragKey);
          const r = card.getBoundingClientRect();
          let to = idx + (e.clientX > r.left + r.width / 2 ? 1 : 0);
          if (from < to) to--;
          move(from, to);
        },
        onkeydown: (e) => {
          if (e.key === 'ArrowLeft') { move(idx, idx - 1); focusAt(idx - 1); }
          if (e.key === 'ArrowRight') { move(idx, idx + 1); focusAt(idx + 1); }
          if (e.key === 'Delete' || e.key === 'Backspace') { remove(idx); }
        },
      },
      h('div.thumb', visual),
      h('div.actions',
        h('button', { type: 'button', title: 'Rotate left', 'aria-label': 'Rotate left', onclick: () => { it.rotate = (it.rotate + 270) % 360; render(); }, disabled: !!it.blank }, icon('rotL', 15)),
        h('button', { type: 'button', title: 'Rotate right', 'aria-label': 'Rotate right', onclick: () => { it.rotate = (it.rotate + 90) % 360; render(); }, disabled: !!it.blank }, icon('rotR', 15)),
        h('button', { type: 'button', title: 'Insert blank page after', 'aria-label': 'Insert blank page after', onclick: () => { items.splice(idx + 1, 0, { key: uid(), blank: true }); render(); } }, icon('plus', 15)),
        h('button.danger', { type: 'button', title: 'Delete page', 'aria-label': 'Delete page', onclick: () => remove(idx) }, icon('trash', 15)),
      ),
      h('span.num', it.blank ? '—' : it.src + 1));
      grid.append(card);
    });
    const pages = items.length;
    count.textContent = `${pages} page${pages === 1 ? '' : 's'} · drag to reorder`;
    onChange?.(items);
  }
  function remove(idx) { items.splice(idx, 1); render(); }
  function focusAt(i) { grid.children[Math.max(0, Math.min(i, items.length - 1))]?.focus(); }

  render();
  return {
    el: h('div', toolbar, grid),
    getPlan: () => items.map((it) => (it.blank ? { blank: true } : { src: it.src, rotate: it.rotate })),
    destroy: thumbs.destroy,
  };
}
