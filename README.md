# AFAD PDF

A PDF manager that runs entirely in your browser. You can merge, split, compress, convert, organize, sign, watermark and protect PDFs. Files never leave your device: there is no server, upload or account.

## Tools (20)

| Category | Tools |
|---|---|
| **Organize** | Merge PDF · Split PDF · Remove pages · Extract pages · Organize PDF (drag to reorder, rotate, delete, insert blank pages) · Rotate PDF |
| **Optimize** | Compress PDF (lossless / recommended / extreme) · Repair PDF · Grayscale PDF |
| **Convert** | Images to PDF (JPG, PNG, WebP, GIF…) · PDF to images (JPG/PNG, 72–300 dpi) · PDF to text · Text to PDF |
| **Edit** | Add watermark · Page numbers · Crop PDF · Sign PDF (draw / type / upload) · Edit metadata |
| **Security** | Protect PDF (password + permissions) · Unlock PDF |

Other features:

- Drag and drop files anywhere on a tool page, or paste them.
- Click page thumbnails to pick pages (Shift-click selects a range), or type ranges like `1-3, 5, 8-`.
- **Continue with:** send a result straight into the next tool without downloading it first.
- Multi-file results are bundled into a ZIP.
- Light and dark themes, plus a responsive layout for phones.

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
  tools.js     tool registry: each tool declares its inputs, options and run()
```

To add a tool, append an entry to `TOOLS` in `src/tools.js`. The tool page builds the upload step, the options panel and the download step from that entry.

## Limitations

- **Compress and Grayscale** turn pages into images. The output looks the same, but its text can no longer be selected. The *Lossless* compression level keeps text as text.
- Office formats (Word, Excel, PowerPoint) and OCR need server-side engines, so they are not included.
- Watermarks, page numbers and Text to PDF use the standard PDF fonts, which cover Latin characters only.
