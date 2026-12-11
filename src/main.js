import './styles.css';
import { h } from './lib/util.js';
import { TOOLS, CATEGORIES, toolById } from './tools.js';
import { homePage } from './ui/home.js';
import { toolPage } from './ui/toolpage.js';
import { icon } from './ui/icons.js';

const app = document.getElementById('app');

// ------------------------------------------------------------ theme
const THEME_KEY = 'afad-theme';
const applyTheme = (t) => { document.documentElement.dataset.theme = t; };
applyTheme(localStorage.getItem(THEME_KEY) || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));

// ------------------------------------------------------------ shell
const menu = h('nav.menu', { 'aria-label': 'Tools' });
for (const c of CATEGORIES) {
  const tools = TOOLS.filter((t) => t.cat === c.id);
  menu.append(h('div.menu-group',
    h('button.menu-btn', { type: 'button', 'aria-haspopup': 'true' }, c.name),
    h('div.menu-pop', tools.map((t) => h('a', { href: `#/${t.id}`, style: { '--tool': t.color } }, h('span.toolicon.sm', icon(t.icon, 16)), t.name)))));
}
const themeBtn = h('button.iconbtn', { type: 'button', 'aria-label': 'Toggle dark mode', onclick: () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  localStorage.setItem(THEME_KEY, next);
  paintTheme();
} });
const paintTheme = () => themeBtn.replaceChildren(icon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon', 18));
paintTheme();

const header = h('header.top',
  h('a.brand', { href: '#/' }, h('span.logo', 'A'), h('span', 'AFAD', h('b', 'PDF'))),
  menu,
  h('span.spacer'),
  h('a.allbtn', { href: '#/' }, 'All tools'),
  themeBtn);

const main = h('main#main');
const footer = h('footer.bottom',
  h('span', '© ', new Date().getFullYear(), ' AFAD PDF'),
  h('span.muted', 'All processing happens locally in your browser.'));
document.body.prepend(h('a.skip', { href: '#main' }, 'Skip to content'));
app.replaceChildren(header, main, footer);

// ------------------------------------------------------------ router
let teardown = null;
function route() {
  teardown?.();
  teardown = null;
  document.querySelector('.toast')?.classList.remove('show');
  const id = location.hash.replace(/^#\/?/, '');
  const tool = id ? toolById(id) : null;
  document.querySelectorAll('.menu a').forEach((a) => a.classList.toggle('on', a.getAttribute('href') === `#/${id}`));
  if (tool) {
    document.title = `${tool.name} · AFAD PDF`;
    teardown = toolPage(tool, main);
  } else {
    document.title = 'AFAD PDF · Every PDF tool in your browser';
    homePage(main);
  }
  window.scrollTo(0, 0);
  // close any open dropdown
  document.activeElement?.blur?.();
}
window.addEventListener('hashchange', route);
// clicking a link to the page you are already on starts that tool afresh
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="#/"]');
  if (a && a.getAttribute('href') === (location.hash || '#/')) { e.preventDefault(); route(); }
});
route();
