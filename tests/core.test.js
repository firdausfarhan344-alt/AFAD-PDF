import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import * as ops from '../src/core/ops.js';
import { parseRanges, parsePageSet, formatRanges } from '../src/core/ranges.js';

async function makePdf(pages = 3, size = [300, 400]) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const p = doc.addPage(size);
    p.drawText(`Page ${i + 1}`, { x: 20, y: 20, size: 12, font });
  }
  return doc.save();
}
const count = async (b) => (await PDFDocument.load(b)).getPageCount();

// 1x1 PNG
const PNG = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'));

test('parseRanges', () => {
  assert.deepEqual(parseRanges('1-3, 5', 10), [[0, 1, 2], [4]]);
  assert.deepEqual(parseRanges('8-', 10), [[7, 8, 9]]);
  assert.deepEqual(parseRanges('-2', 10), [[0, 1]]);
  assert.deepEqual(parseRanges('3-1', 5), [[2, 1, 0]]);
  assert.throws(() => parseRanges('11', 10), /outside/);
  assert.throws(() => parseRanges('a', 10), /not a valid/);
  assert.throws(() => parseRanges('', 10));
  assert.deepEqual(parsePageSet('3,1-2,2', 5), [0, 1, 2]);
  assert.equal(formatRanges([0, 1, 2, 4, 6, 7]), '1-3, 5, 7-8');
});

test('merge', async () => {
  const out = await ops.merge([await makePdf(2), await makePdf(3)]);
  assert.equal(await count(out), 5);
});

test('split by ranges and every N', async () => {
  const src = await makePdf(5);
  const r = await ops.split(src, { mode: 'ranges', ranges: '1-2, 3, 4-5' });
  assert.deepEqual(await Promise.all(r.map((x) => count(x.bytes))), [2, 1, 2]);
  const e = await ops.split(src, { mode: 'every', every: 2 });
  assert.deepEqual(await Promise.all(e.map((x) => count(x.bytes))), [2, 2, 1]);
});

test('extract / remove pages', async () => {
  const src = await makePdf(5);
  assert.equal(await count(await ops.extractPages(src, '2,4')), 2);
  assert.equal(await count(await ops.removePages(src, '1-3')), 2);
  await assert.rejects(ops.removePages(src, '1-5'), /every page/);
});

test('organize with rotation and blank page', async () => {
  const src = await makePdf(3);
  const out = await ops.organize(src, [{ src: 2, rotate: 90 }, { blank: true }, { src: 0 }]);
  const doc = await PDFDocument.load(out);
  assert.equal(doc.getPageCount(), 3);
  assert.equal(doc.getPage(0).getRotation().angle, 90);
});

test('rotate', async () => {
  const out = await ops.rotate(await makePdf(3), 270, '2');
  const doc = await PDFDocument.load(out);
  assert.deepEqual(doc.getPages().map((p) => p.getRotation().angle), [0, 270, 0]);
});

test('watermark, page numbers, crop, image placement', async () => {
  const src = await ops.rotate(await makePdf(2), 90);
  for (const position of ['center', 'tile', 'top']) {
    assert.equal(await count(await ops.watermark(src, { text: 'DRAFT', position })), 2);
  }
  assert.equal(await count(await ops.addPageNumbers(src, { format: 'Page {n} of {total}' })), 2);
  const cropped = await PDFDocument.load(await ops.crop(src, { top: 10, left: 20, right: 0, bottom: 0 }));
  const box = cropped.getPage(0).getCropBox();
  assert.equal(box.width, 290);
  assert.equal(box.height, 380);
  assert.equal(await count(await ops.placeImage(src, { bytes: PNG, type: 'png' }, [{ page: 1, x: 0.5, y: 0.5, width: 0.2 }])), 2);
});

test('visualFrame maps corners correctly for every rotation', async () => {
  const doc = await PDFDocument.create();
  const p = doc.addPage([200, 100]);
  for (const [rot, vw, vh] of [[0, 200, 100], [90, 100, 200], [180, 200, 100], [270, 100, 200]]) {
    p.setRotation({ type: 'degrees', angle: rot });
    const f = ops.visualFrame(p);
    assert.equal(f.width, vw);
    assert.equal(f.height, vh);
    // every visual corner lands on a corner of the 200x100 box
    for (const [vx, vy] of [[0, 0], [vw, 0], [0, vh], [vw, vh]]) {
      const { x, y } = f.map(vx, vy);
      assert.ok([0, 200].includes(x) && [0, 100].includes(y), `rot ${rot}: ${x},${y}`);
    }
  }
});

test('metadata round trip', async () => {
  const out = await ops.setMetadata(await makePdf(1), { title: 'Hello', author: 'Me', keywords: 'a, b' });
  const meta = await ops.getMetadata(out);
  assert.equal(meta.title, 'Hello');
  assert.equal(meta.author, 'Me');
  assert.match(meta.keywords, /a/);
});

test('protect then unlock', async () => {
  const locked = await ops.protect(await makePdf(2), { userPassword: 'secret' });
  assert.equal(await ops.isEncrypted(locked), true);
  await assert.rejects(ops.merge([locked]), /password protected/);
  await assert.rejects(ops.unlock(locked, 'wrong'), /password/);
  const open = await ops.unlock(locked, 'secret');
  assert.equal(await ops.isEncrypted(open), false);
  assert.equal(await count(open), 2);
});

test('repair', async () => {
  const r = await ops.repair(await makePdf(3));
  assert.equal(r.recovered, 3);
});

test('images to pdf', async () => {
  const fit = await PDFDocument.load(await ops.imagesToPdf([{ bytes: PNG, type: 'png' }]));
  assert.equal(fit.getPage(0).getWidth(), 1);
  const a4 = await PDFDocument.load(await ops.imagesToPdf([{ bytes: PNG, type: 'png' }, { bytes: PNG, type: 'png' }], { pageSize: 'A4', margin: 20 }));
  assert.equal(a4.getPageCount(), 2);
  assert.equal(Math.round(a4.getPage(0).getWidth()), 595);
});

test('text to pdf wraps and paginates', async () => {
  const { textToPdf } = await import('../src/core/text.js');
  const long = Array.from({ length: 300 }, (_, i) => `Line ${i} with some words — and ünïcödé ✓ 漢字`).join('\n');
  const doc = await PDFDocument.load(await textToPdf(long, { fontSize: 12 }));
  assert.ok(doc.getPageCount() > 5);
  const w = await PDFDocument.load(await textToPdf('x'.repeat(2000)));
  assert.equal(w.getPageCount(), 1);
});

test('annotate draws on every rotation', async () => {
  for (const rot of [0, 90, 180, 270]) {
    const src = rot ? await ops.rotate(await makePdf(2), rot) : await makePdf(2);
    const out = await ops.annotate(src, [
      { type: 'highlight', page: 0, x: 10, y: 10, w: 100, h: 20 },
      { type: 'rect', page: 0, x: 20, y: 50, w: 60, h: 40, color: '#ff0000' },
      { type: 'redact', page: 1, x: 0, y: 0, w: 50, h: 50 },
      { type: 'ink', page: 1, points: [[10, 10], [40, 60], [80, 20]], color: '#0000ff' },
      { type: 'text', page: 0, x: 30, y: 120, text: 'Hello\nwörld ✓', size: 12 },
      { type: 'text', page: 9, x: 0, y: 0, text: 'ignored' },
    ]);
    assert.equal(await count(out), 2);
  }
});

test('fill a form and flatten it', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const form = doc.getForm();
  form.createTextField('name').addToPage(page, { x: 20, y: 300, width: 200, height: 24 });
  form.createCheckBox('agree').addToPage(page, { x: 20, y: 260, width: 18, height: 18 });
  const dd = form.createDropdown('country'); dd.addOptions(['Malaysia', 'Singapore']); dd.addToPage(page, { x: 20, y: 220, width: 150, height: 24 });
  const src = await doc.save();
  const fields = await ops.getFormFields(src);
  assert.deepEqual(fields.map((f) => f.type).sort(), ['CheckBox', 'Dropdown', 'TextField']);
  const filled = await ops.fillForm(src, { name: 'Ali', agree: true, country: 'Malaysia' });
  const again = Object.fromEntries((await ops.getFormFields(filled)).map((f) => [f.name, f.value]));
  assert.deepEqual(again, { name: 'Ali', agree: true, country: 'Malaysia' });
  const flat = await ops.fillForm(src, { name: 'Ali' }, { flatten: true });
  assert.equal((await ops.getFormFields(flat)).length, 0);
});

test('compare finds word changes and extra pages', async () => {
  const { comparePages, reportHtml } = await import('../src/core/compare.js');
  const r = comparePages(['The fee is 100 dollars.', 'Same page'], ['The fee is 250 dollars.', 'Same page', 'New <b>page</b>']);
  assert.equal(r.changedPages, 2);
  assert.equal(r.pages[0].status, 'changed');
  assert.equal(r.pages[1].status, 'same');
  assert.equal(r.pages[2].status, 'added');
  assert.ok(r.pages[0].parts.some((p) => p.op === '-' && p.text.includes('100')));
  assert.ok(r.pages[0].parts.some((p) => p.op === '+' && p.text.includes('250')));
  const html = reportHtml(r, 'a.pdf', 'b.pdf');
  assert.ok(html.includes('&lt;b&gt;page'), 'text is escaped');
  assert.ok(!html.includes('<b>page'));
});

test('pdf layout: lines, tables and numbers', async () => {
  const { toLines, toTable, toParagraphs, parseNumber } = await import('../src/convert/layout.js');
  const run = (str, x, y, width, extra = {}) => ({ str, x, y, width, size: 11, angle: 0, horizontal: true, bold: false, italic: false, family: 'sans', color: '#000000', ...extra });
  const runs = [
    run('Annual report', 50, 60, 80, { size: 20, bold: true }),
    run('Region', 60, 120, 36, { bold: true }), run('Q1', 285, 120, 14, { bold: true }), run('Total', 470, 120, 28, { bold: true }),
    run('North', 60, 142, 30), run('1,200.50', 255, 142, 44), run('2,540.50', 450, 142, 48),
    run('East', 60, 164, 24), run('15%', 280, 164, 19), run('(120)', 470, 164, 28),
  ];
  const lines = toLines(runs);
  assert.equal(lines.length, 4);
  assert.equal(lines[1].text, 'Region\tQ1\tTotal');
  const { rows } = toTable(lines);
  assert.deepEqual(rows[2].cells.map((c) => [c.col, c.text]), [[0, 'North'], [1, '1,200.50'], [2, '2,540.50']]);
  assert.deepEqual(rows[1].cells.map((c) => c.col), [0, 1, 2]);
  const paras = toParagraphs(lines, 595);
  assert.equal(paras[0].heading, 1);
  assert.equal(parseNumber('1,200.50'), 1200.5);
  assert.equal(parseNumber('(120)'), -120);
  assert.equal(parseNumber('15%'), 0.15);
  assert.equal(parseNumber('Room 12'), null);
});
