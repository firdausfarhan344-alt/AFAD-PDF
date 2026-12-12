import { h, formatBytes, downloadBlob, zipFiles, uid, isPdf, isImage, toast, baseName } from '../lib/util.js';
import { openPdf, thumbnail, closePdf } from '../lib/render.js';
import { parsePageSet, formatRanges } from '../core/ranges.js';
import { TOOLS, CATEGORIES } from '../tools.js';
import { renderForm } from './form.js';
import { pageGrid, organizer } from './pages.js';
import { signWorkspace } from './sign.js';
import { viewer } from './viewer.js';
import { formFill } from './formfill.js';
import { icon } from './icons.js';

const ACCEPT = {
  pdf: { attr: 'application/pdf,.pdf', label: 'PDF', test: isPdf },
  image: { attr: 'image/*', label: 'image', test: isImage },
  text: { attr: '.txt,text/plain', label: 'text', test: (f) => f.type.startsWith('text/') || /\.(txt|md|csv|log)$/i.test(f.name) },
  word: { attr: '.docx,.doc,application/vnd.openxmlformats-officedocument.wordprocessingml.document', label: 'Word', test: (f) => /\.docx?$/i.test(f.name) },
  excel: { attr: '.xlsx,.xlsm,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv', label: 'Excel', test: (f) => /\.(xlsx|xlsm|xls|csv)$/i.test(f.name) },
  ppt: { attr: '.pptx,.ppt,application/vnd.openxmlformats-officedocument.presentationml.presentation', label: 'PowerPoint', test: (f) => /\.pptx?$/i.test(f.name) },
  html: { attr: '.html,.htm,text/html', label: 'HTML', test: (f) => /\.html?$/i.test(f.name) || f.type === 'text/html' },
  dxf: { attr: '.dxf', label: 'DXF', test: (f) => /\.dxf$/i.test(f.name) },
  svg: { attr: '.svg,image/svg+xml', label: 'SVG', test: (f) => /\.svg$/i.test(f.name) || f.type === 'image/svg+xml' },
  any: { attr: '', label: 'any', test: () => true },
};
const DOC_ICON = { word: 'word', excel: 'excel', ppt: 'ppt', html: 'html', dxf: 'cad', svg: 'svg', text: 'toText', any: 'file' };

/** Files handed over from a previous tool ("Continue with ..."). */
let handoff = null;
export function setHandoff(files) { handoff = files; }

export function toolPage(tool, root) {
  const accept = ACCEPT[tool.accept];
  const multiple = !!tool.multiple;
  const state = {};
  let files = [];
  let view = null; // active main view (grid / organizer / sign) for cleanup
  let form;
  let busy = false;
  const cleanup = [];

  const page = h('section.toolpage', { style: { '--tool': tool.color } });
  root.replaceChildren(page);

  const picker = h('input', { type: 'file', accept: accept.attr, multiple, hidden: true,
    onchange: (e) => { addFiles([...e.target.files]); e.target.value = ''; } });
  page.append(picker);

  // ---------------------------------------------------------- drag & drop
  const onDragOver = (e) => {
    if (busy || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    page.classList.add('dragover');
  };
  const onDragLeave = (e) => { if (!e.relatedTarget || !page.contains(e.relatedTarget)) page.classList.remove('dragover'); };
  const onDrop = (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    page.classList.remove('dragover');
    if (!busy) addFiles([...e.dataTransfer.files]);
  };
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('dragleave', onDragLeave);
  window.addEventListener('drop', onDrop);
  const onPaste = (e) => {
    const pasted = [...(e.clipboardData?.files || [])];
    if (pasted.length && !busy) addFiles(pasted);
  };
  window.addEventListener('paste', onPaste);

  // ---------------------------------------------------------- stages
  function showUpload() {
    page.replaceChildren(picker,
      h('div.hero.tool-hero',
        h('div.toolicon.big', icon(tool.icon, 34)),
        h('h1', tool.name),
        h('p.lead', tool.desc)),
      h('div.dropzone', { onclick: () => picker.click() },
        h('button.btn.primary.xl', { type: 'button', onclick: (e) => { e.stopPropagation(); picker.click(); } },
          icon('upload', 22), `Select ${accept.label === 'any' ? '' : accept.label + ' '}file${multiple ? 's' : ''}`),
        h('p.muted', `or drop ${multiple ? 'them' : 'it'} here`),
      ),
      h('p.privacy', icon('shield', 16), `Your files never leave your device. Everything runs ${window.afadDesktop ? 'on your computer' : 'in your browser'}.`),
    );
  }

  async function addFiles(list) {
    const wanted = list.filter(accept.test);
    if (wanted.length < list.length) toast(`Only ${accept.label} files can be used with ${tool.name}.`, 'error');
    if (!wanted.length) return;
    let incoming = wanted;
    if (view?.hasChanges?.() && !confirm('Your markup is not saved yet. Open the new file anyway?')) return;
    if (tool.maxFiles && files.length + incoming.length > tool.maxFiles) {
      toast(`${tool.name} uses ${tool.maxFiles} files. Remove one first.`, 'error');
      incoming = incoming.slice(0, Math.max(0, tool.maxFiles - files.length));
      if (!incoming.length) return;
    }
    if (!multiple) {
      if (wanted.length > 1) toast(`${tool.name} works on one file at a time. Using "${wanted[0].name}".`);
      incoming = wanted.slice(0, 1);
      disposeFiles();
      files = [];
    }
    const loading = h('div.loading', h('div.spinner'), h('p', 'Reading files…'));
    if (!files.length) page.replaceChildren(picker, loading);
    for (const file of incoming) {
      try {
        files.push(await readEntry(file));
      } catch (err) {
        console.error(err);
        if (err.code === 'ENCRYPTED') {
          toast(`"${file.name}" is password protected. Unlock it first.`, 'error');
          if (!multiple) return showLocked(file);
        } else toast(`"${file.name}" could not be read: ${err.message || err}`, 'error');
      }
    }
    if (!files.length) return showUpload();
    await tool.onFiles?.({ files, setState: (s) => { Object.assign(state, s); form?.refresh(); } }).catch(() => {});
    showWork();
  }

  async function readEntry(file) {
    const entry = { id: uid(), file, name: file.name, size: file.size, bytes: new Uint8Array(await file.arrayBuffer()) };
    if (tool.accept !== 'pdf') {
      if (tool.accept === 'image') entry.thumb = URL.createObjectURL(file);
      return entry;
    }
    try {
      entry.pdf = await openPdf(entry.bytes);
      entry.pageCount = entry.pdf.numPages;
      entry.thumb = await thumbnail(entry.pdf, 1, 180).catch(() => null);
    } catch (err) {
      if (err.code === 'ENCRYPTED' && tool.allowEncrypted) entry.encrypted = true;
      else if (tool.allowBroken) entry.broken = true;
      else throw err;
    }
    return entry;
  }

  function showLocked(file) {
    page.replaceChildren(picker, h('div.notice',
      h('div.toolicon.big', { style: { '--tool': '#2a74d4' } }, icon('lock', 30)),
      h('h2', 'This PDF is password protected'),
      h('p.muted', `"${file.name}" needs to be unlocked before you can use ${tool.name}.`),
      h('div.row.center',
        h('button.btn.primary', { type: 'button', onclick: async () => {
          setHandoff([{ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), mime: 'application/pdf' }]);
          location.hash = '#unlock';
        } }, icon('unlock', 18), 'Unlock it now'),
        h('button.btn.ghost', { type: 'button', onclick: showUpload }, 'Choose another file'))));
  }

  // ---------------------------------------------------------- workspace
  function showWork() {
    disposeView();
    page.classList.toggle('full', tool.view === 'viewer');
    if (tool.view === 'viewer') {
      view = viewer({ file: files[0], onClose: restart, onOpenOther: () => picker.click() });
      page.replaceChildren(picker, view.el);
      return;
    }
    const main = h('div.ws-main');
    const side = h('aside.ws-side');
    const action = h('button.btn.primary.xl.block', { type: 'button', onclick: run }, tool.action, icon('arrow', 20));
    const err = h('p.error', { role: 'alert' });

    form = renderForm(tool.fields, state, (key) => {
      err.textContent = '';
      if (view?.setSelection && key === tool.select) {
        try { view.setSelection(state[key].trim() ? parsePageSet(state[key], files[0].pageCount) : []); } catch { /* typing */ }
      }
      if (tool.previewRotate) updateRotationPreview();
      validate();
    });

    side.append(h('div.side-head', h('div.toolicon', icon(tool.icon, 22)), h('h2', tool.name)));

    if (tool.view === 'organize') {
      view = organizer({ pdf: files[0].pdf, onChange: (items) => { action.disabled = !items.length; } });
      main.append(fileHeader(files[0]), view.el);
      side.append(h('p.muted', 'Drag pages to reorder. Use the buttons on each page to rotate, delete or add a blank page. Arrow keys move a focused page.'));
    } else if (tool.view === 'sign') {
      view = signWorkspace({ pdf: files[0].pdf, onChange: validate });
      main.append(fileHeader(files[0]), view.el);
      side.append(view.sidebar);
    } else if (tool.view === 'form') {
      view = formFill({ file: files[0], onChange: () => validate() });
      main.append(fileHeader(files[0]), view.el);
    } else if (tool.view === 'pages' && files[0]?.pdf) {
      view = pageGrid({
        pdf: files[0].pdf,
        selectable: !!tool.select,
        onSelect: (idx) => { state[tool.select] = formatRanges(idx); form.refresh(); if (tool.previewRotate) updateRotationPreview(); validate(); },
      });
      main.append(fileHeader(files[0]), view.el);
      if (state[tool.select]) try { view.setSelection(parsePageSet(state[tool.select], files[0].pageCount)); } catch { /* ignore */ }
    } else {
      main.append(fileList());
    }
    side.append(form.el, err, h('div.side-foot', action));
    page.replaceChildren(picker, h('div.workspace', main, side));
    if (tool.previewRotate) updateRotationPreview();
    validate();

    function validate() {
      const min = tool.minFiles ?? 1;
      let ok = files.length >= min;
      if (tool.minFiles === 0 && !files.length) ok = !!state.text?.trim();
      if (tool.view === 'form') ok = ok && view?.fieldCount?.() > 0;
      if (tool.select && tool.id !== 'rotate' && tool.id !== 'pdf-to-jpg') ok = ok && !!String(state[tool.select] || '').trim();
      action.disabled = !ok;
      if (files.length < min) err.textContent = `Add at least ${min} files.`;
    }
  }

  function updateRotationPreview() {
    if (!view?.setRotation) return;
    let set = null;
    try { set = state.pages?.trim() ? new Set(parsePageSet(state.pages, files[0].pageCount)) : null; } catch { /* typing */ }
    const angle = Number(state[tool.previewRotate]) || 0;
    view.setRotation((i) => (!set || set.has(i) ? angle : 0));
  }

  function fileHeader(f) {
    return h('div.filehead',
      icon('file', 18), h('strong', f.name),
      h('span.muted', `${formatBytes(f.size)}${f.pageCount ? ` · ${f.pageCount} page${f.pageCount === 1 ? '' : 's'}` : ''}`),
      h('span.spacer'),
      h('button.link', { type: 'button', onclick: () => picker.click() }, 'Change file'));
  }

  function fileList() {
    const wrap = h('div');
    const list = h('div.filegrid');
    let dragId = null;
    const render = () => {
      list.replaceChildren();
      files.forEach((f, idx) => {
        const card = h('div.filecard', {
          draggable: multiple && files.length > 1,
          ondragstart: (e) => { dragId = f.id; e.dataTransfer.setData('text/plain', f.id); card.classList.add('dragging'); },
          ondragend: () => { dragId = null; card.classList.remove('dragging'); },
          ondragover: (e) => { if (dragId) e.preventDefault(); },
          ondrop: (e) => {
            if (!dragId) return;
            e.preventDefault();
            e.stopPropagation();
            const from = files.findIndex((x) => x.id === dragId);
            const [m] = files.splice(from, 1);
            files.splice(idx, 0, m);
            render();
          },
        },
        h('div.thumb', f.thumb ? h('img', { src: f.thumb, alt: '' })
          : h('div.ph', icon(f.encrypted ? 'lock' : DOC_ICON[tool.accept] || 'file', 34))),
        h('div.meta', h('span.name', { title: f.name }, f.name),
          h('span.muted', [formatBytes(f.size), f.pageCount ? `${f.pageCount} pages` : f.encrypted ? 'locked' : f.broken ? 'damaged' : ''].filter(Boolean).join(' · '))),
        h('button.remove', { type: 'button', 'aria-label': `Remove ${f.name}`, title: 'Remove', onclick: () => {
          files.splice(idx, 1);
          closePdf(f.pdf);
          if (!files.length && tool.minFiles !== 0) showUpload(); else showWork();
        } }, icon('close', 14)),
        multiple && files.length > 1 ? h('span.order', idx + 1) : null);
        list.append(card);
      });
      if (multiple || !files.length) {
        list.append(h('button.filecard.add', { type: 'button', onclick: () => picker.click() },
          h('div.ph', icon('plus', 30)), h('span', files.length ? 'Add more' : `Add ${accept.label === 'any' ? '' : accept.label + ' '}files`)));
      }
    };
    render();
    const bar = h('div.gridbar',
      h('span.muted', files.length ? `${files.length} file${files.length === 1 ? '' : 's'}${multiple && files.length > 1 ? ' · drag to reorder' : ''}` : ''),
      h('span.spacer'),
      multiple && files.length > 1 ? h('button.link', { type: 'button', onclick: () => {
        files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        render();
      } }, icon('sort', 16), 'Sort A–Z') : null);
    wrap.append(bar, list);
    return wrap;
  }

  // ---------------------------------------------------------- run
  async function run() {
    if (busy) return;
    busy = true;
    const bar = h('div.progress', h('i'));
    const label = h('p', `${tool.action.replace(/ PDF$/, '')}…`);
    const overlay = h('div.processing', h('div.spinner'), h('h2', 'Working on it'), label, bar);
    page.append(overlay);
    const progress = (f) => { bar.firstChild.style.width = `${Math.round(Math.min(1, f) * 100)}%`; };
    try {
      const ctx = { files, state, progress, plan: view?.getPlan?.(), signature: view?.getSignature?.(), values: view?.getValues?.() };
      let result = await tool.run(ctx);
      if (Array.isArray(result)) result = { files: result };
      if (!result.files?.length) throw new Error('Nothing was produced.');
      showDone(result);
    } catch (err) {
      console.error(err);
      overlay.remove();
      const e = page.querySelector('.ws-side .error');
      if (e) e.textContent = err.message || String(err);
      toast(err.message || String(err), 'error');
    } finally {
      busy = false;
    }
  }

  function showDone(result) {
    disposeView();
    page.classList.remove('full');
    const out = result.files;
    const single = out.length === 1;
    const totalAfter = out.reduce((s, f) => s + f.bytes.length, 0);
    const totalBefore = out.reduce((s, f) => s + (f.before || 0), 0);

    const download = async () => {
      if (single) await downloadBlob(new Blob([out[0].bytes], { type: out[0].mime }), out[0].name);
      else await downloadBlob(await zipFiles(out), `${baseName(files[0]?.name || tool.id)}-${tool.id}.zip`);
    };

    let stats = null;
    if (totalBefore) {
      const saved = 1 - totalAfter / totalBefore;
      stats = h('div.stats',
        h('div.ring', { style: { '--p': Math.max(0, saved) } }, h('span', saved > 0.005 ? `${Math.round(saved * 100)}%` : '0%')),
        h('div', h('strong', saved > 0.005 ? `${single ? 'Your file is' : 'Your files are'} now ${Math.round(saved * 100)}% smaller` : `${out.every((f) => f.mime === 'application/pdf') ? 'This PDF is' : 'These files are'} already well optimized`),
          h('p.muted', `${formatBytes(totalBefore)} → ${formatBytes(totalAfter)}`)));
    }

    const pdfOut = single && out[0].mime === 'application/pdf' && tool.id !== 'protect';
    const next = pdfOut ? TOOLS.filter((t) => t.accept === 'pdf' && t.id !== tool.id && !(t.id === 'unlock')).slice(0, 40) : [];

    page.replaceChildren(picker, h('div.done',
      h('div.check-big', { 'aria-hidden': 'true' }, '✓'),
      h('h1', result.title || (single ? 'Your file is ready' : `Your ${out.length} files are ready`)),
      result.note ? h('p.lead', result.note) : null,
      stats,
      h('div.row.center',
        h('button.btn.primary.xl', { type: 'button', onclick: download }, icon('download', 22),
          result.downloadLabel || (single ? `Download ${extLabel(out[0])}` : 'Download all (ZIP)')),
        h('button.btn.ghost', { type: 'button', onclick: restart }, 'Start over')),
      !single ? h('ul.outlist', out.map((f) => h('li', icon(f.mime === 'application/pdf' ? 'file' : 'image', 16), h('span', f.name), h('span.muted', formatBytes(f.bytes.length)),
        h('button.link', { type: 'button', onclick: () => downloadBlob(new Blob([f.bytes], { type: f.mime }), f.name) }, 'Download')))) : null,
      single ? h('p.muted', `${out[0].name} · ${formatBytes(out[0].bytes.length)}`) : null,
      result.report ? diffView(result.report, files) : null,
      result.preview ? h('details.preview', h('summary', 'Preview text'), h('pre', result.preview.slice(0, 20000))) : null,
      next.length ? h('div.continue', h('h3', 'Continue with'), h('div.chips', next.map((t) =>
        h('button.chip', { type: 'button', style: { '--tool': t.color }, onclick: () => { setHandoff(out); location.hash = `#${t.id}`; } },
          icon(t.icon, 16), t.name)))) : null,
    ));
  }

  function restart() {
    disposeFiles();
    files = [];
    for (const k of Object.keys(state)) delete state[k];
    if (tool.minFiles === 0) showWork(); else showUpload();
  }

  function disposeView() {
    view?.destroy?.();
    view = null;
  }
  function disposeFiles() {
    for (const f of files) {
      closePdf(f.pdf);
      if (f.thumb?.startsWith('blob:')) URL.revokeObjectURL(f.thumb);
    }
  }

  // ---------------------------------------------------------- start
  if (handoff) {
    const given = handoff;
    handoff = null;
    addFiles(given.map((f) => new File([f.bytes], f.name, { type: f.mime })));
  } else if (tool.minFiles === 0) {
    showWork();
  } else {
    showUpload();
  }

  cleanup.push(() => {
    window.removeEventListener('dragover', onDragOver);
    window.removeEventListener('dragleave', onDragLeave);
    window.removeEventListener('drop', onDrop);
    window.removeEventListener('paste', onPaste);
    disposeView();
    disposeFiles();
  });
  return () => cleanup.forEach((fn) => fn());
}

/** Inline view of a compare result (text nodes only, so nothing in the PDFs can run). */
function diffView(report, files) {
  const changed = report.pages.filter((p) => p.status !== 'same');
  if (!changed.length) return null;
  return h('div.diffview',
    h('div.difflegend', h('del', files[0]?.name || 'First file'), h('span', '→'), h('ins', files[1]?.name || 'Second file')),
    changed.slice(0, 80).map((p) => h('section',
      h('h3', `Page ${p.index + 1}`, h('span.muted', p.status === 'added' ? ' · only in the second file' : p.status === 'removed' ? ' · only in the first file' : ` · +${p.added} / −${p.removed} words`)),
      h('p', p.parts.map((x) => (x.op === '=' ? shorten(x.text) : h(x.op === '+' ? 'ins' : 'del', x.text)))))),
    changed.length > 80 ? h('p.muted', `…and ${changed.length - 80} more pages in the report.`) : null);
}
/** Keep a little context around changes instead of whole unchanged paragraphs. */
const shorten = (t) => (t.length <= 260 ? t : `${t.slice(0, 120)} … ${t.slice(-120)}`);

const extLabel = (f) => (f.mime === 'application/pdf' ? 'PDF' : f.mime === 'text/plain' ? 'TXT' : f.name.split('.').pop().toUpperCase());

export { CATEGORIES };
