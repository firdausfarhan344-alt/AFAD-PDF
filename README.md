# AFAD PDF

A PDF manager for the browser and for Windows. Convert Word, Excel, PowerPoint, HTML, CAD and images to PDF; merge, split, compress, organize, sign, watermark and protect PDFs; and shrink any file. Files never leave your device: there is no server, upload or account.

## Tools (37)

| Category | Tools |
|---|---|
| **View & review** | PDF Viewer (continuous pages, zoom, fit width/page, rotate view, search, thumbnails, bookmarks, selectable text, night reading, full screen, print; markup: highlight, draw, box, text, redact, eraser, undo) · Fill PDF form · Compare PDF (text differences + report) |
| **Organize** | Merge PDF · Split PDF · Remove pages · Extract pages · Organize PDF (drag to reorder, rotate, delete, insert blank pages) · Rotate PDF |
| **Compress** | Compress PDF (lossless / recommended / extreme / custom) · Compress images (JPG, PNG, WebP) · Compress files (ZIP) · Repair PDF · Grayscale PDF |
| **Convert to PDF** | Word to PDF (.docx) · Excel to PDF (.xlsx, .csv) · PowerPoint to PDF (.pptx) · HTML to PDF · CAD (DXF) to PDF · SVG to PDF · JPG & PNG to PDF · Text to PDF |
| **Convert from PDF** | PDF to Word (.docx: editable text or exact layout) · PDF to PowerPoint (.pptx: editable text or pages as pictures) · PDF to Excel (.xlsx: tables and numbers) · PDF to HTML · PDF to SVG (vector) · PDF to DXF (CAD, mm / inch / pt) · PDF to images (JPG/PNG) · PDF to text |
| **Edit** | Add watermark · Page numbers · Crop PDF · Sign PDF (draw / type / upload) · Edit metadata |
| **Security** | Protect PDF (password + permissions) · Unlock PDF |

Other features:

- Drag and drop files anywhere on a tool page, or paste them.
- Click page thumbnails to pick pages (Shift-click selects a range), or type ranges like `1-3, 5, 8-`.
- **Continue with:** send a result straight into the next tool without downloading it first.
- Multi-file results are bundled into a ZIP.
- Light and dark themes, plus a responsive layout for phones.

## Windows app

The same tools ship as a Windows desktop app (`AFAD PDF.exe`) built with Electron. It works offline and asks where to save each file. In the app, Word, Excel, PowerPoint, HTML, CAD and SVG conversions use Chromium's print engine, so the PDFs keep **real, selectable text** and vector drawings. The website version produces image-based pages for those converters.

- **Download:** see the repository's Releases page, or run the **Build Windows app** workflow (Actions tab) and download the `AFAD-PDF-Windows` artifact. It contains `AFAD PDF-Setup-<version>.exe` (installer) and `AFAD PDF-Portable-<version>.exe` (runs without installing).
- **Build it yourself on Windows:** `npm ci` then `npm run dist:win`. The files land in `release/`.
- **Open PDFs from Explorer:** the installer registers AFAD PDF for `.pdf` files ("Open with"). A PDF opened that way, or with File > Open PDF (Ctrl+O), goes straight to the viewer.
- **Try it from source:** `npm run desktop`.
- The app icon comes from `build/icon.ico` (made from `build/icon-source.jpg`).

The app is not code-signed, so Windows SmartScreen may warn the first time. Click **More info → Run anyway**.

## Run it

```bash
npm install
npm run dev       # development server at http://localhost:5173
npm run build     # static site in dist/ – host it anywhere
npm run preview   # serve the production build
npm test          # unit tests for the PDF engine
```

The build output in `dist/` is a plain static site with relative paths. You can deploy it to GitHub Pages, Netlify or any web server, or open it from a local folder through a static file server.

## How it is built

- **[pdf-lib](https://github.com/cantoo-scribe/pdf-lib)** (`@cantoo/pdf-lib`, a fork that adds encryption) handles structural edits, drawing, encryption and decryption.
- **[pdf.js](https://github.com/mozilla/pdf.js)** handles thumbnails, rendering, text extraction and the raster-based tools (compress, grayscale, PDF to images).
- **JSZip** creates the ZIP downloads. **Vite** handles bundling. The UI is plain JavaScript with no framework.

```
electron/      Windows desktop app (main process + preload)
build/         app icon
src/
  core/        pure PDF operations (no DOM) – unit tested in Node
    ops.js       merge, split, organize, rotate, watermark, numbers, crop, sign, protect…
    ranges.js    "1-3, 5" page-range parsing
    text.js      text → PDF layout
  lib/
    render.js    pdf.js helpers: thumbnails, rasterising, text extraction
    util.js      DOM helper, downloads, zip, toast
  ui/
    home.js      tool gallery with search and category filters
    toolpage.js  generic upload → options → process → download flow
    form.js      option fields (segmented, cards, ranges, colors, position grid…)
    pages.js     page grid (select) and organizer (drag-and-drop)
    sign.js      signature pad and placement
    viewer.js    PDF viewer with search, bookmarks and markup
    formfill.js  fill PDF form fields
  convert/
    html2pdf.js  HTML → PDF (desktop print engine, or html2canvas in the browser)
    office.js    Word, Excel, PowerPoint → HTML
    cad.js       DXF → SVG, SVG cleaning, drawing sheets
    shrink.js    image compression, ZIP
    pdfread.js   reads PDF pages: text runs, fonts, colours, vector paths, image boxes
    layout.js    lines, paragraphs, headings and table columns from text runs
    frompdf.js   PDF → Word, PowerPoint, Excel, HTML, SVG, DXF
  tools.js     tool registry: each tool declares its inputs, options and run()
```

To add a tool, append an entry to `TOOLS` in `src/tools.js`. The tool page builds the upload step, the options panel and the download step from that entry.

## Limitations

- **Office files:** only the modern formats (.docx, .xlsx, .pptx) are read. Save old .doc/.xls/.ppt files in the new format first. Layout is close but not identical to Office: Word keeps headings, lists, tables, bold/italic and images but not exact fonts and spacing. PowerPoint keeps text, shapes, pictures and backgrounds, but charts, SmartArt, EMF clip-art and animations are skipped.
- **CAD:** ASCII DXF only (lines, polylines, arcs, circles, ellipses, splines, text and blocks). DWG and binary DXF must be saved as ASCII DXF first. Hatches are skipped.
- **PDF to Word / PowerPoint / Excel / HTML** rebuild real text with its position, size, bold/italic and colour; pictures and shapes come from a render of the page without its text. Fonts are mapped to Arial, Times New Roman or Courier New. Scanned PDFs have no text to extract (there is no OCR), so their pages are kept as pictures.
- **PDF to Excel** finds columns from how text lines up; tables without clear columns may need tidying.
- **PDF to SVG / DXF** export vector lines and text. Clipping, gradients and patterns are not kept. DXF has no pictures or filled areas (fills become outlines).
- **Viewer markup** is drawn into the page content when you save (it is not a separate PDF comment layer). Pages with a redaction are saved as images, so the covered content is really removed; other pages keep their text.
- **Compare PDF** compares text only, page by page. Changes to pictures or layout are not detected.
- **Compress and Grayscale** turn pages into images. The output looks the same, but its text can no longer be selected. The *Lossless* compression level keeps text as text.
- OCR (reading text from scanned pages) is not included.
- Watermarks, page numbers and Text to PDF use the standard PDF fonts, which cover Latin characters only.
