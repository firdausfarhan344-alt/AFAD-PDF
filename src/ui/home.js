import { h } from '../lib/util.js';
import { TOOLS, CATEGORIES } from '../tools.js';
import { icon } from './icons.js';

export function homePage(root) {
  let filter = 'all';
  let query = '';

  const grid = h('div.toolgrid');
  const chips = h('div.chips.filters', { role: 'tablist' });
  const search = h('label.search', icon('search', 18), h('input', {
    type: 'search', placeholder: 'Search tools…', 'aria-label': 'Search tools',
    oninput: (e) => { query = e.target.value.toLowerCase().trim(); render(); },
  }));

  const cats = [{ id: 'all', name: 'All' }, ...CATEGORIES];
  for (const c of cats) {
    chips.append(h('button.chip', { type: 'button', role: 'tab', onclick: () => { filter = c.id; render(); } }, c.name));
    chips.lastChild.dataset.cat = c.id;
  }

  function render() {
    chips.querySelectorAll('button').forEach((b) => {
      const on = b.dataset.cat === filter;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on);
    });
    const order = (t) => CATEGORIES.findIndex((c) => c.id === t.cat);
    const list = TOOLS.filter((t) => (filter === 'all' || t.cat === filter)
      && (!query || `${t.name} ${t.desc} ${t.cat}`.toLowerCase().includes(query))).sort((a, b) => order(a) - order(b));
    grid.replaceChildren(...list.map((t) =>
      h('a.toolcard', { href: `#${t.id}`, style: { '--tool': t.color } },
        h('div.toolicon', icon(t.icon, 26)),
        h('h3', t.name),
        h('p', t.desc))));
    if (!list.length) grid.append(h('p.muted.empty', 'No tool matches your search.'));
  }
  render();

  root.replaceChildren(h('section.home',
    h('div.hero',
      h('h1', 'Every PDF tool you need, ', h('span.accent', window.afadDesktop ? 'right on your computer' : 'right in your browser')),
      h('p.lead', 'Convert PDFs to Word, PowerPoint, Excel, HTML, SVG and CAD (DXF) files, and convert those formats back to PDF. View, compress, merge, split, sign and protect PDFs. Free, fast and private: your files are processed on your own device and are never uploaded.'),
      h('div.home-cta',
        h('a.btn.primary.xl', { href: '#viewer', style: { '--tool': '#1e3a8a' } }, icon('eye', 22), 'Open a PDF'),
        h('a.btn.ghost.xl', { href: '#merge' }, icon('merge', 22), 'Merge PDFs'))),
    h('div.toolbar', chips, search),
    grid,
    h('div.features',
      feature('shield', 'Private by design', 'No uploads, no accounts, no tracking. Files stay on your computer.'),
      feature('compress', 'Fast', 'Work happens locally, so there is no waiting for uploads or downloads.'),
      feature('organize', 'Chain tools', 'Send the result of one tool straight into the next one.')),
  ));
}

const feature = (ic, title, text) => h('div.feature', h('div.toolicon', icon(ic, 22)), h('h3', title), h('p.muted', text));
