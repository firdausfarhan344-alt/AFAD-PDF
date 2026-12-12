import './styles.css';
import { h, toast } from './lib/util.js';
import { TOOLS, CATEGORIES, toolById } from './tools.js';
import { homePage } from './ui/home.js';
import { toolPage, setHandoff } from './ui/toolpage.js';
import { icon } from './ui/icons.js';
import logoUrl from '/logo.png?url';

const app = document.getElementById('app');
const isDesktop = !!window.afadDesktop;
const RELEASES = 'https://github.com/firdausfarhan344-alt/AFAD-PDF/releases/latest';
if (isDesktop) document.documentElement.classList.add('desktop');

// ------------------------------------------------------------ theme
const THEME_KEY = 'afad-theme';
// storage can be missing or throw (sandboxed frames, private mode)
function store(op, value) {
  try { return op === 'get' ? localStorage.getItem(THEME_KEY) : localStorage.setItem(THEME_KEY, value); } catch { return null; }
}
const applyTheme = (t) => { document.documentElement.dataset.theme = t; };
applyTheme(store('get') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));

// ------------------------------------------------------------ shell
const menu = h('nav.menu', { 'aria-label': 'Tools' });
for (const c of CATEGORIES) {
  const tools = TOOLS.filter((t) => t.cat === c.id);
  menu.append(h('div.menu-group',
    h('button.menu-btn', { type: 'button', 'aria-haspopup': 'true' }, c.name),
    h('div.menu-pop', tools.map((t) => h('a', { href: `#${t.id}`, style: { '--tool': t.color } }, h('span.toolicon.sm', icon(t.icon, 16)), t.name)))));
}
const themeBtn = h('button.iconbtn', { type: 'button', 'aria-label': 'Toggle dark mode', onclick: () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  store('set', next);
  paintTheme();
} });
const paintTheme = () => themeBtn.replaceChildren(icon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon', 18));
paintTheme();

const header = h('header.top',
  h('a.brand', { href: '#home' }, h('img.logo', { src: logoUrl, alt: '', width: 36, height: 36 }), h('span', 'AFAD', h('b', 'PDF'))),
  menu,
  h('span.spacer'),
  isDesktop ? null : h('a.allbtn.getapp', { href: RELEASES, target: '_blank', rel: 'noopener' }, icon('download', 16), 'Windows app'),
  h('a.allbtn', { href: '#home' }, 'All tools'),
  themeBtn);

const main = h('main#main');
const footer = h('footer.bottom',
  h('span', '© ', new Date().getFullYear(), ' AFAD PDF'),
  h('span.muted', isDesktop ? 'All processing happens on this computer. Nothing is uploaded.' : 'All processing happens locally in your browser.'));
document.body.prepend(h('a.skip', { href: '#main', onclick: (e) => { e.preventDefault(); main.tabIndex = -1; main.focus(); } }, 'Skip to content'));
app.replaceChildren(header, main, footer);

// ------------------------------------------------------------ router
let teardown = null;
function route() {
  teardown?.();
  teardown = null;
  document.querySelector('.toast')?.classList.remove('show');
  const id = location.hash.replace(/^#\/?/, '');
  const tool = id && id !== 'home' ? toolById(id) : null;
  document.querySelectorAll('.menu a').forEach((a) => a.classList.toggle('on', a.getAttribute('href') === `#${id}`));
  if (tool) {
    document.title = `${tool.name} · AFAD PDF`;
    teardown = toolPage(tool, main);
  } else {
    document.title = isDesktop ? 'AFAD PDF' : 'AFAD PDF · Every PDF tool in your browser';
    homePage(main);
  }
  window.scrollTo(0, 0);
  // close any open dropdown
  document.activeElement?.blur?.();
}
window.addEventListener('hashchange', route);

// desktop: PDFs opened from Explorer or File > Open go straight to the viewer
if (isDesktop && window.afadDesktop.takeOpenFile) {
  const openPending = async () => {
    let f;
    try { f = await window.afadDesktop.takeOpenFile(); } catch (err) { toast(err.message || String(err), 'error'); return; }
    if (!f) return;
    setHandoff([{ name: f.name, bytes: f.bytes, mime: 'application/pdf' }]);
    if (location.hash === '#viewer') route(); else location.hash = '#viewer';
  };
  window.afadDesktop.onOpenFile(openPending);
  openPending();
}
// clicking a link to the page you are already on starts that tool afresh
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="#"]:not(.skip)');
  if (a && a.getAttribute('href') === (location.hash || '#home')) { e.preventDefault(); route(); }
});
route();
