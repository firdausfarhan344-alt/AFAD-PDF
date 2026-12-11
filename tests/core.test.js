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
