import JSZip from 'jszip';

/** Tiny hyperscript helper: h('div.card#id', { onclick }, child, ...) */
export function h(tag, attrs, ...children) {
  const [, name = 'div', rest = ''] = tag.match(/^([a-z0-9-]*)(.*)$/i);
  const el = document.createElement(name || 'div');
  for (const m of rest.matchAll(/([.#])([\w-]+)/g)) {
    if (m[1] === '.') el.classList.add(m[2]);
    else el.id = m[2];
  }
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className += ' ' + v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function formatBytes(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
}

export const baseName = (name) => String(name).replace(/\.[^.]+$/, '');

// Inside a claude.ai artifact, plain downloads are blocked by the sandbox;
// the host's "downloads" capability saves files instead.
let hostDownloads = null;
// Only remember the answer once the host is actually there: it can appear
// after this script first runs.
const getHostDownloads = () => {
  if (!hostDownloads && typeof window !== 'undefined' && window.claude?.use) {
    hostDownloads = window.claude.use('downloads').catch(() => null);
  }
  return hostDownloads;
};
// Inside claude.ai the page runs in a sandboxed frame on its own host.
const inSandbox = () => {
  try { return window.self !== window.top || /claudeusercontent|claude\.ai/.test(location.host); } catch { return true; }
};
// ask early so the first click does not wait
if (typeof window !== 'undefined') setTimeout(getHostDownloads, 0);

export async function downloadBlob(blob, filename) {
  if (!getHostDownloads() && inSandbox()) {
    // give the host a moment to appear before falling back
    for (let i = 0; i < 20 && !getHostDownloads(); i++) await new Promise((r) => setTimeout(r, 100));
  }
  if (getHostDownloads()) {
    const dl = await getHostDownloads();
    if (!dl) { toast('Downloads are not available in this view. Open the app in its own tab on claude.ai.', 'error'); return; }
    try { await dl.save({ filename, data: blob }); } catch (err) {
      if (err?.code === 'declined') return;
      if (err?.code === 'rate_limited') toast('Please wait a moment and try again.', 'error');
      else toast(`Could not save the file (${err?.code || err?.message || 'unknown error'}).`, 'error');
    }
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename, style: { display: 'none' } });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function zipFiles(files) {
  const zip = new JSZip();
  const used = new Set();
  for (const f of files) {
    let name = f.name;
    for (let i = 2; used.has(name); i++) name = f.name.replace(/(\.[^.]+)?$/, `-${i}$1`);
    used.add(name);
    zip.file(name, f.bytes);
  }
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

export const uid = () => Math.random().toString(36).slice(2, 10);

export const isPdf = (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
export const isImage = (file) => file.type.startsWith('image/') || /\.(jpe?g|png|gif|webp|bmp|avif)$/i.test(file.name);

let toastTimer;
export function toast(message, kind = 'info') {
  let el = document.querySelector('.toast');
  if (!el) {
    el = h('div.toast', { role: 'status', 'aria-live': 'polite' });
    document.body.append(el);
  }
  el.textContent = message;
  el.dataset.kind = kind;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 4200);
}
