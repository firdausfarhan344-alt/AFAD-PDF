import { h } from '../lib/util.js';

/**
 * Render option fields into a form. `state` is mutated in place; onChange
 * is called after every edit. Returns { el, refresh } where refresh()
 * re-syncs inputs from state (e.g. after setState from outside).
 */
export function renderForm(fields, state, onChange) {
  const el = h('div.form');
  const rows = [];

  const set = (key, value) => {
    state[key] = value;
    updateVisibility();
    onChange?.(key, value);
  };

  for (const f of fields) {
    if (!(f.key in state)) state[f.key] = f.default;
    const row = h('div.field', { 'data-key': f.key });
    const id = `f-${f.key}`;
    let sync = () => {};
    const label = f.type !== 'checkbox' ? h('label.label', { for: id }, f.label) : null;

    switch (f.type) {
      case 'segmented':
      case 'cards': {
        const group = h(`div.${f.type === 'cards' ? 'cards' : 'segmented'}`, { role: 'radiogroup', 'aria-label': f.label });
        const buttons = f.choices.map(([value, text, sub]) => {
          const b = h('button', { type: 'button', role: 'radio', onclick: () => { set(f.key, value); sync(); } },
            h('span.t', text), sub ? h('span.s', sub) : null);
          b.dataset.value = value;
          return b;
        });
        group.append(...buttons);
        sync = () => buttons.forEach((b) => {
          const on = String(state[f.key]) === b.dataset.value;
          b.classList.toggle('on', on);
          b.setAttribute('aria-checked', on);
        });
        row.append(label, group);
        break;
      }
      case 'position': {
        const grid = h('div.posgrid', { role: 'radiogroup', 'aria-label': f.label });
        const cells = [];
        for (const v of ['top', 'bottom']) for (const hz of ['left', 'center', 'right']) {
          const value = `${v}-${hz}`;
          const b = h('button', { type: 'button', title: value.replace('-', ' '), 'aria-label': value.replace('-', ' '),
            onclick: () => { set(f.key, value); sync(); } }, h('i'));
          b.dataset.value = value;
          cells.push(b);
        }
        // visual order: top row, a "page" gap, bottom row
        grid.append(...cells.slice(0, 3), h('div.page-mid'), ...cells.slice(3));
        sync = () => cells.forEach((b) => b.classList.toggle('on', b.dataset.value === state[f.key]));
        row.append(label, grid);
        break;
      }
      case 'select': {
        const sel = h('select#' + id, { onchange: (e) => set(f.key, e.target.value) },
          f.choices.map(([v, t]) => h('option', { value: v }, t)));
        sync = () => { sel.value = state[f.key]; };
        row.append(label, sel);
        break;
      }
      case 'checkbox': {
        const cb = h('input#' + id, { type: 'checkbox', onchange: (e) => set(f.key, e.target.checked) });
        sync = () => { cb.checked = !!state[f.key]; };
        row.append(h('label.check', { for: id }, cb, h('span', f.label)));
        break;
      }
      case 'range': {
        const out = h('output');
        const input = h('input#' + id, { type: 'range', min: f.min, max: f.max, step: f.step || 1,
          oninput: (e) => { set(f.key, Number(e.target.value)); out.textContent = e.target.value + (f.unit || ''); } });
        sync = () => { input.value = state[f.key]; out.textContent = state[f.key] + (f.unit || ''); };
        row.append(h('div.label-row', label, out), input);
        break;
      }
      case 'textarea': {
        const ta = h('textarea#' + id, { rows: 8, placeholder: f.placeholder || '', oninput: (e) => set(f.key, e.target.value) });
        sync = () => { ta.value = state[f.key] ?? ''; };
        row.append(label, ta);
        break;
      }
      case 'color': {
        const input = h('input#' + id, { type: 'color', oninput: (e) => set(f.key, e.target.value) });
        const swatches = ['#d33a2c', '#1f2937', '#2a74d4', '#2e9d5b', '#7a4fd6', '#9ca3af'].map((c) =>
          h('button.swatch', { type: 'button', style: { background: c }, 'aria-label': c, onclick: () => { set(f.key, c); sync(); } }));
        sync = () => { input.value = state[f.key]; };
        row.append(label, h('div.colors', input, swatches));
        break;
      }
      default: { // text, number, password
        const input = h('input#' + id, {
          type: f.type === 'number' ? 'number' : f.type === 'password' ? 'password' : 'text',
          placeholder: f.placeholder || '', min: f.min, max: f.max, step: f.step,
          autocomplete: f.type === 'password' ? 'new-password' : 'off',
          oninput: (e) => set(f.key, f.type === 'number' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value),
        });
        sync = () => { if (document.activeElement !== input) input.value = state[f.key] ?? ''; };
        row.append(label, input);
      }
    }
    if (f.help) row.append(h('p.help', f.help));
    el.append(row);
    rows.push({ f, row, sync });
  }

  function updateVisibility() {
    for (const { f, row } of rows) row.hidden = f.show ? !f.show(state) : false;
  }
  const refresh = () => { rows.forEach((r) => r.sync()); updateVisibility(); };
  refresh();
  return { el, refresh };
}
