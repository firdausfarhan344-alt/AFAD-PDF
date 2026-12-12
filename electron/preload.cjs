// Exposes the desktop-only features to the web app, and nothing else.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('afadDesktop', {
  platform: process.platform,
  /** Render a full HTML document to PDF with Chromium's print engine. Sizes in pt. */
  htmlToPdf: (html, opts) => ipcRenderer.invoke('afad:html-to-pdf', html, opts),
  /** The PDF the app was asked to open (double-click in Explorer, File > Open), if any. */
  takeOpenFile: () => ipcRenderer.invoke('afad:take-open-file'),
  /** Called when another PDF is waiting to be opened. */
  onOpenFile: (fn) => { ipcRenderer.on('afad:open-file', () => fn()); },
});
