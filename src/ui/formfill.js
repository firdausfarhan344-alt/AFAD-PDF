/** Lists the fillable fields of a PDF form and collects their values. */
import { h } from '../lib/util.js';
import { getFormFields } from '../core/ops.js';
import { thumbnail } from '../lib/render.js';
import { icon } from './icons.js';

export function formFill({ file, onChange }) {
  const values = {};
  const el = h('div.formfill', h('div.loading', h('div.spinner'), h('p', 'Looking for form fields…')));
  let count = 0;

  getFormFields(file.bytes).then((fields) => {
    const usable = fields;
    count = usable.filter((f) => !f.readOnly).length;
    if (!usable.length) {
      const preview = h('img.ffpreview', { alt: '' });
      thumbnail(file.pdf, 1, 260).then((u) => { preview.src = u; }).catch(() => {});
      el.replaceChildren(h('div.notice.left',
        preview,
        h('div', h('h2', 'No fillable fields found'),
          h('p.muted', 'This PDF has no interactive form fields. You can still type on it: open it in the PDF Viewer and use the Add text tool, or use Sign PDF.'),
          h('div.row', h('a.btn.ghost', { href: '#viewer' }, icon('eye', 18), 'Open the PDF Viewer'), h('a.btn.ghost', { href: '#sign' }, icon('sign', 18), 'Sign PDF')))));
      onChange?.(0);
      return;
    }
    const list = h('div.fflist');
    for (const f of usable) {
      const id = `ff-${Math.random().toString(36).slice(2, 8)}`;
      const label = h('label', { for: id }, prettify(f.name), f.readOnly ? h('span.muted', ' (read-only)') : null);
      let input;
      const set = (v) => { values[f.name] = v; onChange?.(count); };
      if (f.type === 'CheckBox') {
        input = h('input', { id, type: 'checkbox', checked: !!f.value, disabled: f.readOnly, onchange: (e) => set(e.target.checked) });
        list.append(h('div.ffrow.check', input, label));
        continue;
      }
      if (f.type === 'TextField') {
        const attrs = { id, value: f.value || '', disabled: f.readOnly, maxlength: f.maxLength || undefined, oninput: (e) => set(e.target.value) };
        input = f.multiline ? h('textarea', { ...attrs, rows: 3 }, f.value || '') : h('input', { ...attrs, type: 'text' });
      } else {
        input = h('select', { id, disabled: f.readOnly, onchange: (e) => set(e.target.value) },
          f.type !== 'RadioGroup' ? h('option', { value: '' }, '—') : null,
          (f.options || []).map((o) => h('option', { value: o, selected: o === f.value || (Array.isArray(f.value) && f.value.includes(o)) }, o)));
      }
      list.append(h('div.ffrow', label, input));
    }
    el.replaceChildren(
      h('div.gridbar', h('span.muted', `${usable.length} field${usable.length === 1 ? '' : 's'} · ${file.name}`)),
      list);
    onChange?.(count);
  }).catch((err) => {
    el.replaceChildren(h('p.error', `Could not read the form: ${err.message || err}`));
  });

  return { el, getValues: () => ({ ...values }), fieldCount: () => count };
}

/** "employee.first_name" → "Employee first name" */
function prettify(name) {
  const last = String(name).split('.').filter(Boolean).join(' ');
  const s = last.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\s+/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : name;
}
