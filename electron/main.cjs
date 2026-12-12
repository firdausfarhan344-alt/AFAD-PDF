// AFAD PDF desktop app (Windows .exe). Loads the same web app from the
// packaged dist/ folder through a private app:// protocol, and adds a
// high-quality HTML → PDF engine (Chromium's print engine) for the
// Word / Excel / PowerPoint / HTML / CAD / SVG converters.
const { app, BrowserWindow, Menu, dialog, ipcMain, net, protocol, session, shell } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const DIST = path.join(__dirname, '..', 'dist');
const ICON = path.join(__dirname, 'icon.png');
const ORIGIN = 'app://afad';

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

// no background update checks to Google: the app works fully offline
app.commandLine.appendSwitch('disable-component-update');

if (!app.requestSingleInstanceLock()) app.quit();

let win = null;

// ------------------------------------------------------------ open a PDF from Explorer
// "Open with AFAD PDF" / double-click passes the file path on the command line.
// Only paths that came from the command line or the Open dialog are ever read.
const pendingFiles = [];
function pdfFromArgs(argv) {
  return argv.slice(1).find((a) => /\.pdf$/i.test(a) && !a.startsWith('-') && fs.existsSync(a)) || null;
}
function queueFile(file) {
  if (!file) return;
  pendingFiles.push(path.resolve(file));
  if (win && !win.webContents.isLoading()) win.webContents.send('afad:open-file');
}
queueFile(pdfFromArgs(process.argv));

ipcMain.handle('afad:take-open-file', async (event) => {
  if (!event.senderFrame || !event.senderFrame.url.startsWith(ORIGIN)) throw new Error('Not allowed');
  const file = pendingFiles.shift();
  if (!file) return null;
  const stat = await fs.promises.stat(file);
  if (!stat.isFile() || stat.size > 1024 * 1024 * 1024) throw new Error('This file cannot be opened.');
  return { name: path.basename(file), bytes: new Uint8Array(await fs.promises.readFile(file)) };
});

async function openDialog() {
  const res = await dialog.showOpenDialog(win, {
    title: 'Open PDF', properties: ['openFile'], filters: [{ name: 'PDF documents', extensions: ['pdf'] }],
  });
  if (!res.canceled && res.filePaths[0]) queueFile(res.filePaths[0]);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 880,
    minHeight: 600,
    title: 'AFAD PDF',
    icon: ICON,
    backgroundColor: '#f5f6fb',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadURL(`${ORIGIN}/index.html`);

  // keep the window on the app; open web links in the default browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(ORIGIN)) {
      e.preventDefault();
      if (/^https:\/\//i.test(url)) shell.openExternal(url);
    }
  });
}

function serveApp() {
  protocol.handle('app', (req) => {
    const { pathname } = new URL(req.url);
    const rel = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.normalize(path.join(DIST, rel));
    if (!file.startsWith(DIST + path.sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

function setupDownloads() {
  // Ask where to save every file the app produces.
  session.defaultSession.on('will-download', (_e, item) => {
    item.setSaveDialogOptions({
      title: 'Save file',
      defaultPath: path.join(app.getPath('downloads'), item.getFilename()),
    });
  });
}

// ------------------------------------------------------------ HTML → PDF

ipcMain.handle('afad:html-to-pdf', async (event, html, opts) => {
  if (!event.senderFrame || !event.senderFrame.url.startsWith(ORIGIN)) throw new Error('Not allowed');
  if (typeof html !== 'string' || html.length > 400 * 1024 * 1024) throw new Error('Invalid document');
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  const width = num(opts && opts.width, 595.28) / 72;
  const height = num(opts && opts.height, 841.89) / 72;
  const m = num(opts && opts.margin, 40) / 72;

  const tmp = path.join(os.tmpdir(), `afad-${crypto.randomBytes(8).toString('hex')}.html`);
  fs.writeFileSync(tmp, html, 'utf8');
  const printer = new BrowserWindow({
    show: false,
    width: 1200,
    height: 1600,
    webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: false },
  });
  printer.webContents.on('will-navigate', (e) => e.preventDefault());
  printer.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  try {
    await printer.loadFile(tmp);
    const pdf = await printer.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: false,
      pageSize: { width, height },
      margins: { top: m, bottom: m, left: m, right: m },
    });
    return new Uint8Array(pdf);
  } finally {
    printer.destroy();
    fs.rm(tmp, { force: true }, () => {});
  }
});

// ------------------------------------------------------------ menu

function buildMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'Open PDF…', accelerator: 'CmdOrCtrl+O', click: openDialog },
        { label: 'All tools', accelerator: 'CmdOrCtrl+H', click: () => win && win.loadURL(`${ORIGIN}/index.html#home`) },
        { type: 'separator' },
        { role: 'quit', label: 'Exit' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload', label: 'Reload' },
        { type: 'separator' },
        { role: 'resetZoom', label: 'Actual size' },
        { role: 'zoomIn', label: 'Zoom in' },
        { role: 'zoomOut', label: 'Zoom out' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Full screen' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'About AFAD PDF',
          click: () => dialog.showMessageBox(win, {
            type: 'info',
            title: 'About AFAD PDF',
            message: `AFAD PDF ${app.getVersion()}`,
            detail: 'All-in-one PDF tools. Your files are processed on this computer and are never uploaded.',
            icon: ICON,
          }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on('second-instance', (_e, argv) => {
  queueFile(pdfFromArgs(argv));
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

app.whenReady().then(() => {
  app.setAppUserModelId('com.afad.pdf');
  serveApp();
  setupDownloads();
  buildMenu();
  createWindow();
});

app.on('window-all-closed', () => app.quit());
