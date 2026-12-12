// Exposes the desktop-only features to the web app, and nothing else.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('afadDesktop', {
  platform: process.platform,
  /** Render a full HTML document to PDF with Chromium's print engine. Sizes in pt. */
  htmlToPdf: (html, opts) => ipcRenderer.invoke('afad:html-to-pdf', html, opts),
});
