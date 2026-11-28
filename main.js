// Unsheen - Electron main process (based on Kiln / Spiders)
const { app, BrowserWindow, Menu, dialog, ipcMain, shell, session, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');

let win = null;
let isDirty = false;
let forceClose = false;
let pendingOpenPath = null; // .unsheen passed on launch / via Finder

const AUDIO_EXT = ['wav', 'wave', 'mp3', 'aif', 'aiff', 'aifc', 'flac', 'ogg', 'm4a', 'aac'];

function createWindow() {
  win = new BrowserWindow({
    width: 1480,
    height: 960,
    minWidth: 1080,
    minHeight: 700,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#131417' : '#e7e5e0',
    title: 'Unsheen',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      autoplayPolicy: 'no-user-gesture-required'
    }
  });

  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.once('ready-to-show', () => win.show());

  win.webContents.on('did-finish-load', () => {
    if (pendingOpenPath) { openProjectPath(pendingOpenPath); pendingOpenPath = null; }
  });

  win.on('close', (e) => {
    if (!isDirty || forceClose) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['Save', "Don't Save", 'Cancel'],
      defaultId: 0, cancelId: 2,
      message: 'Save changes to your Unsheen project before closing?',
      detail: 'The project keeps your settings and links to your stem files.'
    });
    if (choice === 2) { e.preventDefault(); return; }
    if (choice === 0) { e.preventDefault(); win.webContents.send('menu', 'save-then-close'); }
  });

  win.on('closed', () => { win = null; });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  buildMenu();
}

function send(cmd) { if (win) win.webContents.send('menu', cmd); }

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Project', accelerator: 'CmdOrCtrl+N', click: () => send('new') },
        { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
        { type: 'separator' },
        { label: 'Import Stems…', accelerator: 'CmdOrCtrl+I', click: () => send('import') },
        { label: 'Load Demo Stems', click: () => send('demo') },
        { type: 'separator' },
        { label: 'Save Project', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: 'Save Project As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('save-as') },
        { type: 'separator' },
        { label: 'Export Mastered Mix…', accelerator: 'CmdOrCtrl+E', click: () => send('export-mix') },
        { label: 'Export Reworked Stems…', accelerator: 'CmdOrCtrl+Shift+E', click: () => send('export-stems') },
        { label: 'Export MIDI…', click: () => send('export-midi') },
        { label: 'Export Options…', click: () => send('export') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => send('undo') },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
        { type: 'separator' },
        { label: 'Copy Stem Settings', accelerator: 'CmdOrCtrl+Shift+C', click: () => send('copy-settings') },
        { label: 'Paste Stem Settings', accelerator: 'CmdOrCtrl+Shift+V', click: () => send('paste-settings') }
      ]
    },
    {
      label: 'Transport',
      submenu: [
        { label: 'Play / Pause', accelerator: 'Space', registerAccelerator: false, click: () => send('toggle-play') },
        { label: 'Back to Start', accelerator: 'Home', registerAccelerator: false, click: () => send('home') },
        { label: 'Toggle A/B', accelerator: 'B', registerAccelerator: false, click: () => send('ab') },
        { type: 'separator' },
        { label: 'Re-analyse Mix', accelerator: 'CmdOrCtrl+R', click: () => send('analyse') }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'toggleDevTools' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    { role: 'windowMenu' }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function openProjectPath(p) {
  try {
    const content = fs.readFileSync(p, 'utf8');
    if (win) win.webContents.send('open-project', { path: p, content });
  } catch (err) {
    dialog.showErrorBox('Could not open project', String(err));
  }
}

const readAudio = (p) => ({ name: path.basename(p), path: p, data: new Uint8Array(fs.readFileSync(p)) });

// ---------- IPC ----------
ipcMain.handle('save-file', async (_e, { defaultPath, filters, data, encoding, path: knownPath }) => {
  let target = knownPath;
  if (!target) {
    const res = await dialog.showSaveDialog(win, { defaultPath, filters });
    if (res.canceled || !res.filePath) return null;
    target = res.filePath;
  }
  fs.writeFileSync(target, encoding === 'binary' ? Buffer.from(data) : data);
  return target;
});

// projects link to stems on disk: store each path absolute and relative to the project file
ipcMain.handle('save-project', async (_e, { project, path: knownPath, defaultPath }) => {
  let target = knownPath;
  if (!target) {
    const res = await dialog.showSaveDialog(win, { defaultPath, filters: [{ name: 'Unsheen project', extensions: ['unsheen'] }] });
    if (res.canceled || !res.filePath) return null;
    target = res.filePath;
  }
  const dir = path.dirname(target), rel = (p) => (p ? path.relative(dir, p) : null);
  for (const s of project.stems || []) {
    s.rel = rel(s.path);
    for (const lane in s.custom || {}) if (s.custom[lane]) s.custom[lane].rel = rel(s.custom[lane].path);
  }
  fs.writeFileSync(target, JSON.stringify(project, null, 1));
  return target;
});

// find a linked file: next to the project first (folder moved together), then the original absolute path
ipcMain.handle('load-linked', async (_e, { projectPath, abs, rel }) => {
  const tries = [];
  if (rel && projectPath) tries.push(path.resolve(path.dirname(projectPath), rel));
  if (abs) tries.push(abs);
  for (const p of tries) { try { if (fs.existsSync(p)) return readAudio(p); } catch (e) { } }
  return null;
});

ipcMain.handle('choose-folder', async (_e, { title }) => {
  const res = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] });
  if (res.canceled || !res.filePaths.length) return null;
  return res.filePaths[0];
});

ipcMain.handle('write-in-folder', async (_e, { folder, name, data }) => {
  const safe = String(name).replace(/[\\/:*?"<>|]+/g, '-');
  let target = path.join(folder, safe);
  const ext = path.extname(safe), base = safe.slice(0, safe.length - ext.length);
  let n = 2;
  while (fs.existsSync(target)) target = path.join(folder, `${base} ${n++}${ext}`);
  fs.writeFileSync(target, Buffer.from(data));
  return target;
});

ipcMain.handle('open-audio', async (_e, opts) => {
  const res = await dialog.showOpenDialog(win, {
    title: (opts && opts.title) || 'Import Suno stems or a mix',
    properties: (opts && opts.single) ? ['openFile'] : ['openFile', 'multiSelections'],
    filters: [{ name: 'Audio', extensions: AUDIO_EXT }, { name: 'All files', extensions: ['*'] }]
  });
  if (res.canceled) return [];
  return res.filePaths.map(readAudio);
});

ipcMain.handle('open-project-file', async () => {
  const res = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Unsheen project', extensions: ['unsheen', 'json'] }] });
  if (res.canceled || !res.filePaths.length) return null;
  const p = res.filePaths[0];
  return { path: p, content: fs.readFileSync(p, 'utf8') };
});

ipcMain.handle('confirm', async (_e, { message, detail, buttons }) => {
  const b = buttons || ['OK', 'Cancel'];
  const r = await dialog.showMessageBox(win, { type: 'question', message, detail, buttons: b, defaultId: 0, cancelId: b.length - 1 });
  return r.response;
});

ipcMain.on('set-dirty', (_e, dirty) => { isDirty = !!dirty; if (win && process.platform === 'darwin') win.setDocumentEdited(isDirty); });
ipcMain.on('set-title', (_e, title) => { if (win) win.setTitle(title); });
ipcMain.on('set-represented', (_e, p) => { if (win && process.platform === 'darwin') win.setRepresentedFilename(p || ''); if (p) app.addRecentDocument(p); });
ipcMain.on('close-now', () => { forceClose = true; if (win) win.close(); });
ipcMain.on('reveal', (_e, p) => { shell.showItemInFolder(p); });

// ---------- App lifecycle ----------
app.on('open-file', (e, p) => { // macOS: double-click a .unsheen file, or Open Recent
  e.preventDefault();
  if (win && !win.webContents.isLoading()) openProjectPath(p); else pendingOpenPath = p;
});

const argFile = process.argv.find((a) => a.endsWith('.unsheen'));
if (argFile) pendingOpenPath = argFile;

app.whenReady().then(() => {
  // Unsheen needs no special permissions (no microphone, no MIDI)
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { app.quit(); });
