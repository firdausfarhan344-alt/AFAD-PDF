/**
 * Tool registry. Each tool declares what it accepts, which workspace view
 * it uses, its option fields, and a `run` function that returns output
 * files. The generic tool page (ui/toolpage.js) does the rest.
 */
import * as ops from './core/ops.js';
import { rasterizePdf, pdfToImages, extractText, normalizeImage } from './lib/render.js';
import { baseName } from './lib/util.js';
import { textToPdf } from './core/text.js';
import { parsePageSet } from './core/ranges.js';
import { htmlToPdf, desktop } from './convert/html2pdf.js';
import { docxToHtml, excelToHtml, pptxToHtml } from './convert/office.js';
import { dxfToSvg, readSvg, drawingPage } from './convert/cad.js';
import { compressImage, zipAll } from './convert/shrink.js';
import { comparePages, reportHtml } from './core/compare.js';
import { pdfToWord, pdfToPowerPoint, pdfToExcel, pdfToHtml, pdfToSvg, pdfToDxf } from './convert/frompdf.js';

export const CATEGORIES = [
  { id: 'view', name: 'View & review' },
  { id: 'organize', name: 'Organize' },
  { id: 'optimize', name: 'Compress' },
  { id: 'convert', name: 'Convert from PDF' },
  { id: 'to-pdf', name: 'Convert to PDF' },
  { id: 'edit', name: 'Edit' },
  { id: 'security', name: 'Security' },
];

const PDF = 'application/pdf';
const pdfOut = (name, bytes) => ({ name, bytes, mime: PDF });
const one = (files) => files[0];

const pagesField = (label = 'Pages') => ({
  key: 'pages', type: 'text', label, placeholder: 'all, or e.g. 1-3, 5',
  help: 'Leave empty for every page.', default: '',
});

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Shared runner for the "PDF to ..." converters (one or more PDFs in, one file or one file per page out). */
function fromPdf(ext, mime, convert) {
  return async ({ files, state, progress }) => {
    const out = [];
    let noText = 0, images = 0, noVectors = 0;
    for (const [i, f] of files.entries()) {
      const res = await convert(f, state, (x) => progress((i + x) / files.length));
      if (res.anyText === false) noText++;
      if (res.anyVectors === false) noVectors++;
      images += res.images || 0;
      if (res.files) {
        const many = res.files.length > 1;
        for (const r of res.files) out.push({ name: `${baseName(f.name)}${many ? `-page-${r.page}` : ''}.${ext}`, bytes: r.bytes, mime });
      } else out.push({ name: `${baseName(f.name)}.${ext}`, bytes: res.bytes, mime });
    }
    const notes = [];
    if (noText && ext === 'xlsx') notes.push('No text was found: the PDF looks scanned, so there was nothing to put in the cells.');
    else if (noText && ext !== 'dxf') notes.push(`${noText === files.length ? 'No selectable text was found: the PDF looks scanned' : 'Some files have no selectable text (they look scanned)'}, so those pages were kept as pictures. Text in pictures cannot be edited.`);
    if (ext === 'dxf' && noVectors) notes.push('No vector lines were found. This PDF may be a scanned drawing, which cannot be turned into CAD lines.');
    if (ext === 'dxf' && images) notes.push(`${images} picture${images === 1 ? ' was' : 's were'} left out: DXF holds lines and text only.`);
    return { files: out, note: notes.join(' ') || null };
  };
}

export const TOOLS = [
  // ---------------------------------------------------------------- view & review
  {
    id: 'viewer', name: 'PDF Viewer', cat: 'view', icon: 'eye', color: '#1e3a8a',
    desc: 'Read, search, highlight, draw, add notes, redact and print PDFs.',
    accept: 'pdf', view: 'viewer', action: 'Save', fields: [],
  },
  {
    id: 'fill-form', name: 'Fill PDF form', cat: 'view', icon: 'form', color: '#1e3a8a',
    desc: 'Type into the fields of a fillable PDF form and save the completed copy.',
    accept: 'pdf', view: 'form', action: 'Save filled form',
    fields: [{ key: 'flatten', type: 'checkbox', label: 'Lock the answers (flatten the form)', default: false,
      help: 'The fields become part of the page and can no longer be changed.' }],
    run: async ({ files, state, values }) => {
      const f = one(files);
      const bytes = await ops.fillForm(f.bytes, values || {}, { flatten: !!state.flatten });
      return [pdfOut(`${baseName(f.name)}-filled.pdf`, bytes)];
    },
  },
  {
    id: 'compare', name: 'Compare PDF', cat: 'view', icon: 'compare', color: '#1e3a8a',
    desc: 'Find the differences in text between two versions of a document.',
    accept: 'pdf', multiple: true, minFiles: 2, maxFiles: 2, view: 'files', action: 'Compare',
    fields: [],
    run: async ({ files, progress }) => {
      const [a, b] = files;
      const texts = [];
      for (const [k, f] of [a, b].entries()) {
        const pages = [];
        for (let i = 1; i <= f.pdf.numPages; i++) {
          const c = await (await f.pdf.getPage(i)).getTextContent();
          pages.push(c.items.map((it) => (it.str || '') + (it.hasEOL ? '\n' : '')).join(' '));
          progress((k + i / f.pdf.numPages) / 2);
        }
        texts.push(pages);
      }
      const result = comparePages(texts[0], texts[1]);
      const html = reportHtml(result, a.name, b.name);
      const same = !result.added && !result.removed;
      return {
        files: [{ name: `compare-${baseName(a.name)}-vs-${baseName(b.name)}.html`, bytes: new TextEncoder().encode(html), mime: 'text/html' }],
        title: same ? 'No text differences found' : 'Comparison ready',
        note: same
          ? `The text of "${a.name}" and "${b.name}" is the same${a.pageCount !== b.pageCount ? ', but the page count differs' : ''}. Pictures and layout are not compared.`
          : `${result.changedPages} page${result.changedPages === 1 ? '' : 's'} changed: ${result.added} word${result.added === 1 ? '' : 's'} added and ${result.removed} removed. Download the report to keep it.`,
        report: result,
        downloadLabel: 'Download report',
      };
    },
  },
  // ---------------------------------------------------------------- organize
  {
    id: 'merge', name: 'Merge PDF', cat: 'organize', icon: 'merge', color: '#e0533d',
    desc: 'Combine several PDFs into one file, in the order you choose.',
    accept: 'pdf', multiple: true, minFiles: 2, view: 'files', action: 'Merge PDF',
    fields: [],
    run: async ({ files }) => [pdfOut('merged.pdf', await ops.merge(files.map((f) => f.bytes)))],
  },
  {
    id: 'split', name: 'Split PDF', cat: 'organize', icon: 'split', color: '#e0533d',
    desc: 'Separate pages into independent PDFs by range or in fixed-size chunks.',
    accept: 'pdf', view: 'pages', action: 'Split PDF',
    fields: [
      { key: 'mode', type: 'segmented', label: 'Split mode', default: 'ranges',
        choices: [['ranges', 'By ranges'], ['every', 'Fixed size'], ['each', 'Every page']] },
      { key: 'ranges', type: 'text', label: 'Ranges', placeholder: 'e.g. 1-3, 4-6, 7-',
        help: 'Each comma-separated range becomes one PDF.', default: '', show: (s) => s.mode === 'ranges' },
      { key: 'every', type: 'number', label: 'Pages per file', default: 2, min: 1, show: (s) => s.mode === 'every' },
    ],
    run: async ({ files, state }) => {
      const f = one(files);
      const mode = state.mode === 'each' ? 'every' : state.mode;
      const parts = await ops.split(f.bytes, { mode, ranges: state.ranges, every: state.mode === 'each' ? 1 : state.every });
      return parts.map((p) => pdfOut(`${baseName(f.name)}-${p.label}.pdf`, p.bytes));
    },
  },
  {
    id: 'remove-pages', name: 'Remove pages', cat: 'organize', icon: 'remove', color: '#e0533d',
    desc: 'Delete the pages you don\'t need. Click pages to select them.',
    accept: 'pdf', view: 'pages', select: 'pages', action: 'Remove pages',
    fields: [{ key: 'pages', type: 'text', label: 'Pages to remove', placeholder: 'e.g. 2, 5-7', default: '',
      help: 'Click thumbnails or type page numbers.' }],
    run: async ({ files, state }) => {
      const f = one(files);
      return [pdfOut(`${baseName(f.name)}-edited.pdf`, await ops.removePages(f.bytes, state.pages))];
    },
  },
  {
    id: 'extract-pages', name: 'Extract pages', cat: 'organize', icon: 'extract', color: '#e0533d',
    desc: 'Pull selected pages out into a new PDF.',
    accept: 'pdf', view: 'pages', select: 'pages', action: 'Extract pages',
    fields: [
      { key: 'pages', type: 'text', label: 'Pages to extract', placeholder: 'e.g. 1, 4-6', default: '',
        help: 'Click thumbnails or type page numbers.' },
      { key: 'separate', type: 'checkbox', label: 'Save each page as a separate PDF', default: false },
    ],
    run: async ({ files, state }) => {
      const f = one(files);
      if (state.separate) {
        const parts = await ops.split(f.bytes, { mode: 'ranges', ranges: state.pages });
        return parts.map((p) => pdfOut(`${baseName(f.name)}-${p.label}.pdf`, p.bytes));
      }
      return [pdfOut(`${baseName(f.name)}-extract.pdf`, await ops.extractPages(f.bytes, state.pages))];
    },
  },
  {
    id: 'organize', name: 'Organize PDF', cat: 'organize', icon: 'organize', color: '#e0533d',
    desc: 'Drag to reorder, rotate, delete or insert blank pages.',
    accept: 'pdf', view: 'organize', action: 'Save changes',
    fields: [],
    run: async ({ files, plan }) => {
      const f = one(files);
      return [pdfOut(`${baseName(f.name)}-organized.pdf`, await ops.organize(f.bytes, plan))];
    },
  },
  {
    id: 'rotate', name: 'Rotate PDF', cat: 'organize', icon: 'rotate', color: '#e0533d',
    desc: 'Turn all pages or just the ones you pick.',
    accept: 'pdf', view: 'pages', select: 'pages', previewRotate: 'angle', action: 'Rotate PDF',
    fields: [
      { key: 'angle', type: 'segmented', label: 'Rotation', default: '90',
        choices: [['90', '90° right'], ['180', '180°'], ['270', '90° left']] },
      pagesField('Pages to rotate'),
    ],
    run: async ({ files, state }) => {
      const f = one(files);
      return [pdfOut(`${baseName(f.name)}-rotated.pdf`, await ops.rotate(f.bytes, Number(state.angle), state.pages || 'all'))];
    },
  },

  // ---------------------------------------------------------------- optimize
  {
    id: 'compress', name: 'Compress PDF', cat: 'optimize', icon: 'compress', color: '#2e9d5b',
    desc: 'Shrink file size while keeping the best quality you need.',
    accept: 'pdf', view: 'files', action: 'Compress PDF', multiple: true,
    fields: [
      { key: 'level', type: 'cards', label: 'Compression level', default: 'recommended', choices: [
        ['light', 'Lossless', 'Restructure the file only. Text stays selectable.'],
        ['recommended', 'Recommended', 'Good quality, much smaller (150 dpi).'],
        ['extreme', 'Extreme', 'Smallest size, lower quality (96 dpi).'],
        ['custom', 'Custom', 'Choose resolution and image quality yourself.'],
      ] },
      { key: 'dpi', type: 'range', label: 'Resolution', default: 120, min: 50, max: 300, step: 10, unit: ' dpi', show: (s) => s.level === 'custom' },
      { key: 'quality', type: 'range', label: 'Image quality', default: 60, min: 10, max: 95, step: 5, unit: '%', show: (s) => s.level === 'custom' },
      { key: 'gray', type: 'checkbox', label: 'Also convert to grayscale', default: false, show: (s) => s.level !== 'light' },
    ],
    run: async ({ files, state, progress }) => {
      const out = [];
      for (const [i, f] of files.entries()) {
        let bytes;
        if (state.level === 'light') bytes = await ops.optimize(f.bytes);
        else {
          const cfg = state.level === 'extreme' ? { dpi: 96, quality: 0.5 }
            : state.level === 'custom' ? { dpi: Number(state.dpi), quality: Number(state.quality) / 100 } : { dpi: 150, quality: 0.7 };
          bytes = await rasterizePdf(f.bytes, { ...cfg, grayscale: !!state.gray, onProgress: (d, t) => progress((i + d / t) / files.length) });
        }
        // never hand back something bigger than the original
        if (bytes.length >= f.bytes.length) bytes = f.bytes;
        out.push({ ...pdfOut(`${baseName(f.name)}-compressed.pdf`, bytes), before: f.bytes.length });
      }
      return out;
    },
  },
  {
    id: 'repair', name: 'Repair PDF', cat: 'optimize', icon: 'repair', color: '#2e9d5b',
    desc: 'Rebuild a damaged PDF and recover as many pages as possible.',
    accept: 'pdf', view: 'files', action: 'Repair PDF', allowBroken: true,
    fields: [],
    run: async ({ files }) => {
      const f = one(files);
      const r = await ops.repair(f.bytes);
      return { files: [pdfOut(`${baseName(f.name)}-repaired.pdf`, r.bytes)], note: `Recovered ${r.recovered} of ${r.total} pages.` };
    },
  },
  {
    id: 'grayscale', name: 'Grayscale PDF', cat: 'optimize', icon: 'gray', color: '#2e9d5b',
    desc: 'Convert every page to black & white for cheaper printing.',
    accept: 'pdf', view: 'files', action: 'Convert to grayscale',
    fields: [
      { key: 'dpi', type: 'segmented', label: 'Quality', default: '150', choices: [['96', 'Draft'], ['150', 'Normal'], ['220', 'High']] },
    ],
    run: async ({ files, state, progress }) => {
      const f = one(files);
      const bytes = await rasterizePdf(f.bytes, { dpi: Number(state.dpi), quality: 0.8, grayscale: true, onProgress: (d, t) => progress(d / t) });
      return [pdfOut(`${baseName(f.name)}-grayscale.pdf`, bytes)];
    },
  },

  // ---------------------------------------------------------------- convert
  // ---------------------------------------------------------------- shrink any file
  {
    id: 'compress-images', name: 'Compress images', cat: 'optimize', icon: 'imgSmall', color: '#2e9d5b',
    desc: 'Make JPG, PNG and WebP photos much smaller by resizing and re-encoding them.',
    accept: 'image', multiple: true, view: 'files', action: 'Compress images',
    fields: [
      { key: 'format', type: 'segmented', label: 'Save as', default: 'jpeg', choices: [['jpeg', 'JPG'], ['webp', 'WebP'], ['keep', 'Same type']] },
      { key: 'quality', type: 'range', label: 'Quality', default: 70, min: 10, max: 95, step: 5, unit: '%' },
      { key: 'maxSide', type: 'select', label: 'Largest side', default: '2560',
        choices: [['0', 'Keep original size'], ['3840', '3840 px (4K)'], ['2560', '2560 px'], ['1920', '1920 px (Full HD)'], ['1280', '1280 px'], ['800', '800 px']] },
    ],
    run: async ({ files, state, progress }) => {
      const out = [];
      for (const [i, f] of files.entries()) {
        out.push(await compressImage(f.file, { format: state.format, quality: state.quality / 100, maxSide: Number(state.maxSide) }));
        progress((i + 1) / files.length);
      }
      return out;
    },
  },
  {
    id: 'zip', name: 'Compress files (ZIP)', cat: 'optimize', icon: 'zip', color: '#2e9d5b',
    desc: 'Pack any files into one smaller ZIP archive, ready to email or upload.',
    accept: 'any', multiple: true, view: 'files', action: 'Create ZIP',
    fields: [
      { key: 'name', type: 'text', label: 'Archive name', default: 'archive', placeholder: 'archive' },
      { key: 'level', type: 'segmented', label: 'Compression', default: '9', choices: [['1', 'Fast'], ['6', 'Normal'], ['9', 'Maximum']] },
    ],
    run: async ({ files, state, progress }) => {
      const bytes = await zipAll(files.map((f) => ({ name: f.name, bytes: f.bytes })), Number(state.level), progress);
      const name = (String(state.name || 'archive').trim().replace(/[\\/:*?"<>|]+/g, '-') || 'archive').replace(/\.zip$/i, '');
      return [{ name: `${name}.zip`, bytes, mime: 'application/zip', before: files.reduce((n, f) => n + f.size, 0) }];
    },
  },

  // ---------------------------------------------------------------- convert to PDF
  {
    id: 'word-to-pdf', name: 'Word to PDF', cat: 'to-pdf', icon: 'word', color: '#2b5797',
    desc: 'Convert Microsoft Word documents (.docx) into PDF.',
    accept: 'word', multiple: true, view: 'files', action: 'Convert to PDF',
    fields: [...paperFields()],
    run: async ({ files, state, progress }) => convertEach(files, progress, async (f, p) =>
      htmlToPdf(await docxToHtml(f.bytes, paper(state)), paper(state), p)),
  },
  {
    id: 'excel-to-pdf', name: 'Excel to PDF', cat: 'to-pdf', icon: 'excel', color: '#1f7244',
    desc: 'Turn spreadsheets (.xlsx, .csv) into PDF, one sheet after another.',
    accept: 'excel', multiple: true, view: 'files', action: 'Convert to PDF',
    fields: [
      ...paperFields('landscape'),
      { key: 'gridlines', type: 'checkbox', label: 'Print gridlines', default: true },
    ],
    run: async ({ files, state, progress }) => convertEach(files, progress, async (f, p) =>
      htmlToPdf(await excelToHtml(f.bytes, f.name, paper(state), { gridlines: state.gridlines }), paper(state), p)),
  },
  {
    id: 'ppt-to-pdf', name: 'PowerPoint to PDF', cat: 'to-pdf', icon: 'ppt', color: '#c4462a',
    desc: 'Convert presentations (.pptx) into PDF, one slide per page.',
    accept: 'ppt', multiple: true, view: 'files', action: 'Convert to PDF',
    fields: [],
    run: async ({ files, progress }) => convertEach(files, progress, async (f, p) => {
      const deck = await pptxToHtml(f.bytes);
      return htmlToPdf(deck.html, { page: { width: deck.width, height: deck.height }, margin: 0 }, p);
    }),
  },
  {
    id: 'html-to-pdf', name: 'HTML to PDF', cat: 'to-pdf', icon: 'html', color: '#d9a21b',
    desc: 'Convert saved web pages (.html) into PDF.',
    accept: 'html', multiple: true, view: 'files', action: 'Convert to PDF',
    fields: [...paperFields()],
    run: async ({ files, state, progress }) => convertEach(files, progress, async (f, p) =>
      htmlToPdf(new TextDecoder().decode(f.bytes), paper(state), p)),
  },
  {
    id: 'cad-to-pdf', name: 'CAD (DXF) to PDF', cat: 'to-pdf', icon: 'cad', color: '#0f766e',
    desc: 'Plot AutoCAD and other CAD drawings saved as DXF onto a PDF sheet.',
    accept: 'dxf', multiple: true, view: 'files', action: 'Convert to PDF',
    fields: [
      { key: 'page', type: 'select', label: 'Sheet size', default: 'A3',
        choices: [['A4', 'A4'], ['A3', 'A3'], ['Letter', 'US Letter'], ['Legal', 'US Legal']] },
      { key: 'orientation', type: 'segmented', label: 'Orientation', default: 'auto', choices: [['auto', 'Auto'], ['portrait', 'Portrait'], ['landscape', 'Landscape']] },
      { key: 'mono', type: 'checkbox', label: 'Black lines (monochrome plot)', default: false },
    ],
    run: async ({ files, state, progress }) => convertEach(files, progress, async (f, p) => {
      const d = await dxfToSvg(new TextDecoder().decode(f.bytes), { monochrome: state.mono });
      const html = drawingPage(d.svg, { width: d.width, height: d.height, page: state.page, orientation: state.orientation, title: f.name });
      return htmlToPdf(html, drawingGeo(d, state), p);
    }),
  },
  {
    id: 'svg-to-pdf', name: 'SVG to PDF', cat: 'to-pdf', icon: 'svg', color: '#0f766e',
    desc: 'Convert SVG vector graphics into PDF.',
    accept: 'svg', multiple: true, view: 'files', action: 'Convert to PDF',
    fields: [
      { key: 'page', type: 'select', label: 'Page size', default: 'fit',
        choices: [['fit', 'Same as drawing'], ['A4', 'A4'], ['A3', 'A3'], ['Letter', 'US Letter']] },
      { key: 'orientation', type: 'segmented', label: 'Orientation', default: 'auto', choices: [['auto', 'Auto'], ['portrait', 'Portrait'], ['landscape', 'Landscape']], show: (s) => s.page !== 'fit' },
    ],
    run: async ({ files, state, progress }) => convertEach(files, progress, async (f, p) => {
      const d = readSvg(new TextDecoder().decode(f.bytes));
      const pt = { ...d, width: d.width * 0.75, height: d.height * 0.75 };
      const margin = state.page === 'fit' ? 0 : 28;
      const html = drawingPage(d.svg, { width: pt.width, height: pt.height, page: state.page, orientation: state.orientation, margin, title: f.name });
      return htmlToPdf(html, drawingGeo(pt, state, margin), p);
    }),
  },
  {
    id: 'jpg-to-pdf', name: 'JPG & PNG to PDF', cat: 'to-pdf', icon: 'image', color: '#d9a21b',
    desc: 'Turn JPG, PNG, WebP or GIF images into a PDF.',
    accept: 'image', multiple: true, view: 'files', action: 'Convert to PDF',
    fields: [
      { key: 'pageSize', type: 'select', label: 'Page size', default: 'A4',
        choices: [['fit', 'Same as image'], ['A4', 'A4'], ['Letter', 'US Letter'], ['Legal', 'US Legal'], ['A3', 'A3'], ['A5', 'A5']] },
      { key: 'orientation', type: 'segmented', label: 'Orientation', default: 'auto',
        choices: [['auto', 'Auto'], ['portrait', 'Portrait'], ['landscape', 'Landscape']], show: (s) => s.pageSize !== 'fit' },
      { key: 'margin', type: 'segmented', label: 'Margin', default: '0', choices: [['0', 'None'], ['20', 'Small'], ['48', 'Big']] },
      { key: 'separate', type: 'checkbox', label: 'One PDF per image', default: false },
    ],
    run: async ({ files, state }) => {
      const imgs = [];
      for (const f of files) imgs.push(await normalizeImage(f.file));
      const opts = { pageSize: state.pageSize, orientation: state.orientation, margin: Number(state.margin) };
      if (state.separate) {
        const out = [];
        for (const [i, im] of imgs.entries()) out.push(pdfOut(`${baseName(files[i].name)}.pdf`, await ops.imagesToPdf([im], opts)));
        return out;
      }
      return [pdfOut(files.length === 1 ? `${baseName(files[0].name)}.pdf` : 'images.pdf', await ops.imagesToPdf(imgs, opts))];
    },
  },
  {
    id: 'pdf-to-word', name: 'PDF to Word', cat: 'convert', icon: 'word', color: '#2b579a',
    desc: 'Turn a PDF into an editable Word document (.docx).',
    accept: 'pdf', multiple: true, view: 'files', action: 'Convert to Word',
    fields: [
      { key: 'mode', type: 'segmented', label: 'Layout', default: 'flow', choices: [['flow', 'Editable text'], ['exact', 'Exact layout']],
        help: 'Editable text flows like a normal document. Exact layout places every line where it is on the PDF page.' },
    ],
    run: fromPdf('docx', DOCX, (f, s, p) => pdfToWord(f.bytes, { mode: s.mode }, p)),
  },
  {
    id: 'pdf-to-ppt', name: 'PDF to PowerPoint', cat: 'convert', icon: 'ppt', color: '#d24726',
    desc: 'Turn each page into a PowerPoint slide (.pptx) with editable text.',
    accept: 'pdf', multiple: true, view: 'files', action: 'Convert to PowerPoint',
    fields: [
      { key: 'mode', type: 'segmented', label: 'Slides', default: 'editable', choices: [['editable', 'Editable text'], ['images', 'Pages as pictures']],
        help: 'Pages as pictures look exactly like the PDF but the text cannot be edited.' },
    ],
    run: fromPdf('pptx', PPTX, (f, s, p) => pdfToPowerPoint(f.bytes, { mode: s.mode }, p)),
  },
  {
    id: 'pdf-to-excel', name: 'PDF to Excel', cat: 'convert', icon: 'excel', color: '#217346',
    desc: 'Pull tables and numbers out of a PDF into an Excel workbook (.xlsx).',
    accept: 'pdf', multiple: true, view: 'files', action: 'Convert to Excel',
    fields: [
      { key: 'layout', type: 'segmented', label: 'Sheets', default: 'sheets', choices: [['sheets', 'One sheet per page'], ['one', 'All in one sheet']] },
    ],
    run: fromPdf('xlsx', XLSX, (f, s, p) => pdfToExcel(f.bytes, { layout: s.layout }, p)),
  },
  {
    id: 'pdf-to-html', name: 'PDF to HTML', cat: 'convert', icon: 'html', color: '#e44d26',
    desc: 'Make a single web page from a PDF, with selectable text and the original look.',
    accept: 'pdf', multiple: true, view: 'files', action: 'Convert to HTML',
    fields: [],
    run: fromPdf('html', 'text/html', (f, s, p) => pdfToHtml(f.bytes, { title: baseName(f.name) }, p)),
  },
  {
    id: 'pdf-to-svg', name: 'PDF to SVG', cat: 'convert', icon: 'svg', color: '#c77c00',
    desc: 'Convert pages to scalable vector graphics: lines and shapes stay sharp at any size.',
    accept: 'pdf', multiple: true, view: 'files', action: 'Convert to SVG',
    fields: [],
    run: fromPdf('svg', 'image/svg+xml', (f, s, p) => pdfToSvg(f.bytes, {}, p)),
  },
  {
    id: 'pdf-to-dxf', name: 'PDF to DXF (CAD)', cat: 'convert', icon: 'cad', color: '#b3261e',
    desc: 'Convert vector drawings in a PDF to DXF for AutoCAD and other CAD programs.',
    accept: 'pdf', multiple: true, view: 'files', action: 'Convert to DXF',
    fields: [
      { key: 'units', type: 'segmented', label: 'Units', default: 'mm', choices: [['mm', 'Millimetres'], ['in', 'Inches'], ['pt', 'Points']],
        help: 'A drawing printed at 1:1 keeps its real size.' },
      { key: 'layout', type: 'segmented', label: 'Pages', default: 'separate', choices: [['separate', 'One file per page'], ['one', 'All pages in one file']] },
    ],
    run: fromPdf('dxf', 'application/dxf', (f, s, p) => pdfToDxf(f.bytes, { units: s.units, layout: s.layout }, p)),
  },
  {
    id: 'pdf-to-jpg', name: 'PDF to images', cat: 'convert', icon: 'toImage', color: '#d9a21b',
    desc: 'Save each page as a high-quality JPG or PNG image.',
    accept: 'pdf', view: 'pages', select: 'pages', action: 'Convert to images',
    fields: [
      { key: 'format', type: 'segmented', label: 'Format', default: 'jpeg', choices: [['jpeg', 'JPG'], ['png', 'PNG']] },
      { key: 'dpi', type: 'segmented', label: 'Resolution', default: '150', choices: [['72', '72 dpi'], ['150', '150 dpi'], ['300', '300 dpi']] },
      pagesField(),
    ],
    run: async ({ files, state, progress }) => {
      const f = one(files);
      const pages = state.pages?.trim() ? parsePageSet(state.pages, f.pageCount) : null;
      const imgs = await pdfToImages(f.bytes, { format: state.format, dpi: Number(state.dpi), pages, onProgress: (d, t) => progress(d / t) });
      const ext = state.format === 'png' ? 'png' : 'jpg';
      return imgs.map((im) => ({ name: `${baseName(f.name)}-page-${im.page}.${ext}`, bytes: im.bytes, mime: im.mime }));
    },
  },
  {
    id: 'pdf-to-text', name: 'PDF to text', cat: 'convert', icon: 'toText', color: '#d9a21b',
    desc: 'Extract the text from a PDF into a plain .txt file.',
    accept: 'pdf', view: 'files', action: 'Extract text',
    fields: [],
    run: async ({ files, progress }) => {
      const f = one(files);
      const txt = await extractText(f.bytes, (d, t) => progress(d / t));
      const note = txt.replace(/--- Page \d+ ---/g, '').trim() ? null
        : 'No text was found. The PDF may contain scanned images only.';
      return { files: [{ name: `${baseName(f.name)}.txt`, bytes: new TextEncoder().encode(txt), mime: 'text/plain' }], note, preview: txt };
    },
  },
  {
    id: 'text-to-pdf', name: 'Text to PDF', cat: 'to-pdf', icon: 'text', color: '#d9a21b',
    desc: 'Type or paste text, or upload .txt files, and get a clean PDF.',
    accept: 'text', multiple: true, minFiles: 0, view: 'files', action: 'Create PDF',
    fields: [
      { key: 'text', type: 'textarea', label: 'Text', placeholder: 'Type or paste text here, or add .txt files.', default: '' },
      { key: 'pageSize', type: 'select', label: 'Page size', default: 'A4', choices: [['A4', 'A4'], ['Letter', 'US Letter'], ['Legal', 'US Legal'], ['A5', 'A5']] },
      { key: 'font', type: 'select', label: 'Font', default: 'helvetica', choices: [['helvetica', 'Sans serif'], ['times', 'Serif'], ['courier', 'Monospace']] },
      { key: 'fontSize', type: 'number', label: 'Font size', default: 11, min: 6, max: 48 },
    ],
    run: async ({ files, state }) => {
      let text = state.text || '';
      for (const f of files) text += (text ? '\n\n' : '') + new TextDecoder().decode(f.bytes);
      if (!text.trim()) throw new Error('Add some text or a .txt file first.');
      const bytes = await textToPdf(text, { pageSize: state.pageSize, font: state.font, fontSize: Number(state.fontSize) });
      return [pdfOut(files.length === 1 && !state.text ? `${baseName(files[0].name)}.pdf` : 'document.pdf', bytes)];
    },
  },

  // ---------------------------------------------------------------- edit
  {
    id: 'watermark', name: 'Add watermark', cat: 'edit', icon: 'watermark', color: '#7a4fd6',
    desc: 'Stamp text over your pages. Choose position, color and opacity.',
    accept: 'pdf', view: 'files', action: 'Add watermark',
    fields: [
      { key: 'text', type: 'text', label: 'Text', default: 'CONFIDENTIAL' },
      { key: 'position', type: 'segmented', label: 'Position', default: 'center',
        choices: [['center', 'Center'], ['tile', 'Tiled'], ['top', 'Top'], ['bottom', 'Bottom']] },
      { key: 'font', type: 'select', label: 'Font', default: 'helvetica-bold',
        choices: [['helvetica-bold', 'Sans bold'], ['helvetica', 'Sans'], ['times-bold', 'Serif bold'], ['times', 'Serif'], ['courier', 'Monospace']] },
      { key: 'fontSize', type: 'range', label: 'Size', default: 56, min: 12, max: 140, unit: 'pt' },
      { key: 'angle', type: 'range', label: 'Angle', default: 45, min: -90, max: 90, unit: '°' },
      { key: 'opacity', type: 'range', label: 'Opacity', default: 25, min: 5, max: 100, unit: '%' },
      { key: 'color', type: 'color', label: 'Color', default: '#d33a2c' },
      pagesField(),
    ],
    run: async ({ files, state }) => {
      const f = one(files);
      const bytes = await ops.watermark(f.bytes, { ...state, opacity: state.opacity / 100, pages: state.pages || 'all' });
      return [pdfOut(`${baseName(f.name)}-watermarked.pdf`, bytes)];
    },
  },
  {
    id: 'page-numbers', name: 'Page numbers', cat: 'edit', icon: 'numbers', color: '#7a4fd6',
    desc: 'Number your pages with the position and format you like.',
    accept: 'pdf', view: 'files', action: 'Add page numbers',
    fields: [
      { key: 'position', type: 'position', label: 'Position', default: 'bottom-center' },
      { key: 'format', type: 'select', label: 'Format', default: '{n}',
        choices: [['{n}', '1'], ['Page {n}', 'Page 1'], ['Page {n} of {total}', 'Page 1 of 9'], ['{n} / {total}', '1 / 9'], ['- {n} -', '- 1 -']] },
      { key: 'start', type: 'number', label: 'First number', default: 1 },
      { key: 'fontSize', type: 'number', label: 'Font size', default: 11, min: 6, max: 48 },
      { key: 'margin', type: 'segmented', label: 'Margin', default: '28', choices: [['16', 'Small'], ['28', 'Normal'], ['48', 'Big']] },
      { key: 'color', type: 'color', label: 'Color', default: '#333333' },
      pagesField('Pages to number'),
    ],
    run: async ({ files, state }) => {
      const f = one(files);
      const bytes = await ops.addPageNumbers(f.bytes, { ...state, margin: Number(state.margin), pages: state.pages || 'all' });
      return [pdfOut(`${baseName(f.name)}-numbered.pdf`, bytes)];
    },
  },
  {
    id: 'crop', name: 'Crop PDF', cat: 'edit', icon: 'crop', color: '#7a4fd6',
    desc: 'Trim the margins of your pages.',
    accept: 'pdf', view: 'files', action: 'Crop PDF',
    fields: [
      { key: 'unit', type: 'segmented', label: 'Unit', default: 'mm', choices: [['mm', 'mm'], ['in', 'inch'], ['pt', 'points']] },
      { key: 'top', type: 'number', label: 'Top', default: 10, min: 0, step: 'any' },
      { key: 'bottom', type: 'number', label: 'Bottom', default: 10, min: 0, step: 'any' },
      { key: 'left', type: 'number', label: 'Left', default: 10, min: 0, step: 'any' },
      { key: 'right', type: 'number', label: 'Right', default: 10, min: 0, step: 'any' },
      pagesField('Pages to crop'),
    ],
    run: async ({ files, state }) => {
      const f = one(files);
      const k = state.unit === 'mm' ? 72 / 25.4 : state.unit === 'in' ? 72 : 1;
      const m = { top: state.top * k, bottom: state.bottom * k, left: state.left * k, right: state.right * k };
      return [pdfOut(`${baseName(f.name)}-cropped.pdf`, await ops.crop(f.bytes, m, state.pages || 'all'))];
    },
  },
  {
    id: 'sign', name: 'Sign PDF', cat: 'edit', icon: 'sign', color: '#7a4fd6',
    desc: 'Draw, type or upload your signature and place it on any page.',
    accept: 'pdf', view: 'sign', action: 'Sign PDF',
    fields: [],
    run: async ({ files, signature }) => {
      const f = one(files);
      if (!signature?.image) throw new Error('Create your signature first.');
      if (!signature.placements.length) throw new Error('Click on a page to place your signature.');
      return [pdfOut(`${baseName(f.name)}-signed.pdf`, await ops.placeImage(f.bytes, signature.image, signature.placements))];
    },
  },
  {
    id: 'metadata', name: 'Edit metadata', cat: 'edit', icon: 'info', color: '#7a4fd6',
    desc: 'Change the title, author, subject and keywords of a PDF.',
    accept: 'pdf', view: 'files', action: 'Save metadata',
    fields: [
      { key: 'title', type: 'text', label: 'Title', default: '' },
      { key: 'author', type: 'text', label: 'Author', default: '' },
      { key: 'subject', type: 'text', label: 'Subject', default: '' },
      { key: 'keywords', type: 'text', label: 'Keywords', default: '', help: 'Separate with commas.' },
      { key: 'creator', type: 'text', label: 'Creator app', default: '' },
    ],
    onFiles: async ({ files, setState }) => {
      if (!files[0]) return;
      const m = await ops.getMetadata(files[0].bytes);
      setState({ title: m.title, author: m.author, subject: m.subject, keywords: m.keywords, creator: m.creator });
    },
    run: async ({ files, state }) => {
      const f = one(files);
      return [pdfOut(f.name, await ops.setMetadata(f.bytes, state))];
    },
  },

  // ---------------------------------------------------------------- security
  {
    id: 'protect', name: 'Protect PDF', cat: 'security', icon: 'lock', color: '#2a74d4',
    desc: 'Encrypt a PDF with a password so only you can open it.',
    accept: 'pdf', view: 'files', action: 'Protect PDF',
    fields: [
      { key: 'password', type: 'password', label: 'Password', default: '' },
      { key: 'confirm', type: 'password', label: 'Repeat password', default: '' },
      { key: 'allowPrinting', type: 'checkbox', label: 'Allow printing', default: true },
      { key: 'allowCopying', type: 'checkbox', label: 'Allow copying text', default: true },
      { key: 'allowModifying', type: 'checkbox', label: 'Allow editing', default: true },
    ],
    run: async ({ files, state }) => {
      if (!state.password) throw new Error('Enter a password.');
      if (state.password !== state.confirm) throw new Error('The passwords do not match.');
      const f = one(files);
      const bytes = await ops.protect(f.bytes, { userPassword: state.password, ...state });
      return [pdfOut(`${baseName(f.name)}-protected.pdf`, bytes)];
    },
  },
  {
    id: 'unlock', name: 'Unlock PDF', cat: 'security', icon: 'unlock', color: '#2a74d4',
    desc: 'Remove the password from a PDF you are allowed to open.',
    accept: 'pdf', view: 'files', action: 'Unlock PDF', allowEncrypted: true,
    fields: [{ key: 'password', type: 'password', label: 'Current password', default: '',
      help: 'Leave empty if the file opens without a password but is restricted.' }],
    run: async ({ files, state }) => {
      const f = one(files);
      return [pdfOut(`${baseName(f.name)}-unlocked.pdf`, await ops.unlock(f.bytes, state.password))];
    },
  },
];

// ---------------------------------------------------------------- converter helpers

function paperFields(orientation = 'portrait') {
  return [
    { key: 'page', type: 'select', label: 'Paper size', default: 'A4',
      choices: [['A4', 'A4'], ['Letter', 'US Letter'], ['Legal', 'US Legal'], ['A3', 'A3'], ['A5', 'A5']] },
    { key: 'orientation', type: 'segmented', label: 'Orientation', default: orientation, choices: [['portrait', 'Portrait'], ['landscape', 'Landscape']] },
    { key: 'margin', type: 'segmented', label: 'Margins', default: '40', choices: [['0', 'None'], ['20', 'Narrow'], ['40', 'Normal'], ['72', 'Wide']] },
  ];
}
const paper = (s) => ({ page: s.page, landscape: s.orientation === 'landscape', margin: Number(s.margin) });

/** Page geometry for a drawing placed by drawingPage(). */
function drawingGeo(d, state, margin = 28) {
  if (state.page === 'fit') return { page: { width: d.width + 2 * margin, height: d.height + 2 * margin }, margin: 0 };
  const landscape = state.orientation === 'landscape' || (state.orientation === 'auto' && d.width > d.height);
  return { page: state.page, landscape, margin: 0 };
}

/** Convert every file, reporting combined progress, one PDF per input. */
async function convertEach(files, progress, convert) {
  const out = [];
  for (const [i, f] of files.entries()) {
    try {
      const bytes = await convert(f, (x) => progress((i + x) / files.length));
      out.push(pdfOut(`${baseName(f.name)}.pdf`, bytes));
    } catch (err) {
      throw new Error(files.length > 1 ? `${f.name}: ${err.message || err}` : err.message || String(err));
    }
    progress((i + 1) / files.length);
  }
  return { files: out, note: desktop() ? null : 'Converted in the browser: pages are high-resolution images. Use the AFAD PDF desktop app for selectable text.' };
}

export const toolById = (id) => TOOLS.find((t) => t.id === id);
