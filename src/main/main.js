const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const { StateService } = require('./services/state-service');
const { FsService } = require('./services/fs-service');
const { GitService } = require('./services/git-service');
const { TerminalService } = require('./services/terminal-service');
const { RunService } = require('./services/run-service');

let stateService;
let fsService;
let gitService;
let runService;
const windowTerminals = new Map();
const windows = new Set();

function createWindow(initialFolder = null) {
  const saved = stateService.getState();
  const bounds = saved.windowBounds || { width: 1400, height: 860 };
  const isLight = String(saved.settings?.['workbench.colorTheme'] || '').toLowerCase().includes('light');

  const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  const iconPath = path.join(__dirname, '..', 'assets', iconFile);

  const win = new BrowserWindow({
    width: Math.max(960, bounds.width || 1400),
    height: Math.max(640, bounds.height || 860),
    minWidth: 800,
    minHeight: 520,
    title: 'CodeStudio',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: isLight ? '#F8F8F8' : '#181818',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    titleBarOverlay: process.platform === 'win32'
      ? {
          color: isLight ? '#F8F8F8' : '#181818',
          symbolColor: isLight ? '#1E1E1E' : '#CCCCCC',
          height: 35,
        }
      : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  if (saved.isMaximized) win.maximize();

  // Disable default app menu bar since we render the authentic custom VS Code menu bar in the titlebar
  Menu.setApplicationMenu(null);

  const termService = new TerminalService((evt) => {
    if (!win.isDestroyed()) {
      win.webContents.send('codestudio:event:terminal', evt);
    }
  });
  windowTerminals.set(win.id, termService);

  win.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'));

  win.webContents.once('did-finish-load', () => {
    if (initialFolder && fs.existsSync(initialFolder)) {
      win.webContents.send('codestudio:event:openFolder', path.resolve(initialFolder));
    }
  });

  win.on('focus', () => {
    if (!win.isDestroyed()) win.webContents.send('codestudio:event:windowFocus', true);
  });
  win.on('blur', () => {
    if (!win.isDestroyed()) win.webContents.send('codestudio:event:windowFocus', false);
  });

  win.on('resize', () => {
    if (!win.isMaximized() && !win.isMinimized()) {
      const b = win.getBounds();
      stateService.updateState({ windowBounds: { width: b.width, height: b.height }, isMaximized: false });
    }
  });
  win.on('maximize', () => stateService.updateState({ isMaximized: true }));
  win.on('unmaximize', () => stateService.updateState({ isMaximized: false }));

  win.on('closed', () => {
    termService.killAll();
    windowTerminals.delete(win.id);
    windows.delete(win);
    if (windows.size === 0) fsService.unwatch();
  });

  // Prevent arbitrary navigation inside the workbench window
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  windows.add(win);
  return win;
}

function getWin(event) {
  return BrowserWindow.fromWebContents(event.sender);
}

function getTermService(event) {
  const win = getWin(event);
  return win ? windowTerminals.get(win.id) : null;
}

function registerIpc() {
  // Window & shell
  ipcMain.handle('codestudio:window:setTitleBarOverlay', (event, opts) => {
    const win = getWin(event);
    if (!win || process.platform !== 'win32') return false;
    try {
      win.setTitleBarOverlay({
        color: opts.color || '#181818',
        symbolColor: opts.symbolColor || '#CCCCCC',
        height: opts.height || 35,
      });
      if (opts.backgroundColor) win.setBackgroundColor(opts.backgroundColor);
      return true;
    } catch {
      return false;
    }
  });
  ipcMain.handle('codestudio:window:toggleFullScreen', (event) => {
    const win = getWin(event);
    if (win) win.setFullScreen(!win.isFullScreen());
    return win ? win.isFullScreen() : false;
  });
  ipcMain.handle('codestudio:window:toggleDevTools', (event) => {
    const win = getWin(event);
    if (win) win.webContents.toggleDevTools();
  });
  ipcMain.handle('codestudio:window:reload', (event) => {
    const win = getWin(event);
    if (win) win.webContents.reload();
  });
  ipcMain.handle('codestudio:window:new', () => {
    createWindow();
    return true;
  });
  ipcMain.handle('codestudio:window:close', (event) => {
    const win = getWin(event);
    if (win) win.close();
  });
  ipcMain.handle('codestudio:window:minimize', (event) => {
    const win = getWin(event);
    if (win) win.minimize();
  });
  ipcMain.handle('codestudio:window:maximize', (event) => {
    const win = getWin(event);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on('codestudio:window:setZoom', (event, level) => {
    const win = getWin(event);
    if (win && typeof level === 'number') {
      win.webContents.setZoomLevel(Math.max(-3, Math.min(4, level)));
    }
  });
  ipcMain.on('codestudio:clipboard:write', (_event, text) => {
    clipboard.writeText(String(text ?? ''));
  });

  ipcMain.handle('codestudio:shell:revealInExplorer', (_event, targetPath) => {
    if (targetPath && fs.existsSync(targetPath)) {
      shell.showItemInFolder(targetPath);
      return true;
    }
    return false;
  });
  ipcMain.handle('codestudio:shell:openExternal', (_event, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      shell.openExternal(url);
      return true;
    }
    return false;
  });
  ipcMain.handle('codestudio:shell:openFileInBrowser', (_event, filePath) => {
    if (filePath && fs.existsSync(filePath)) {
      shell.openExternal(pathToFileURL(filePath).href);
      return true;
    }
    return false;
  });

  // Dialogs
  ipcMain.handle('codestudio:dialog:openFolder', async (event) => {
    const win = getWin(event);
    const res = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    if (res.canceled || !res.filePaths.length) return null;
    return path.resolve(res.filePaths[0]);
  });
  ipcMain.handle('codestudio:dialog:openFile', async (event) => {
    const win = getWin(event);
    const res = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
    if (res.canceled) return [];
    return res.filePaths.map((p) => path.resolve(p));
  });
  ipcMain.handle('codestudio:dialog:saveFile', async (event, defaultPath) => {
    const win = getWin(event);
    const res = await dialog.showSaveDialog(win, { defaultPath: defaultPath || undefined });
    if (res.canceled || !res.filePath) return null;
    return path.resolve(res.filePath);
  });
  ipcMain.handle('codestudio:dialog:confirm', async (event, opts = {}) => {
    const win = getWin(event);
    const res = await dialog.showMessageBox(win, {
      type: opts.type || 'question',
      buttons: opts.buttons || ['OK', 'Cancel'],
      defaultId: opts.defaultId ?? 0,
      cancelId: opts.cancelId ?? 1,
      title: opts.title || 'CodeStudio',
      message: opts.message || '',
      detail: opts.detail || '',
      noLink: true,
    });
    return res.response;
  });

  // State & settings
  ipcMain.handle('codestudio:state:get', () => stateService.getState());
  ipcMain.handle('codestudio:state:update', (_e, partial) => stateService.updateState(partial));
  ipcMain.handle('codestudio:settings:get', () => stateService.getSettings());
  ipcMain.handle('codestudio:settings:save', (_e, partial) => stateService.saveSettings(partial));
  ipcMain.handle('codestudio:settings:reload', () => stateService.reloadSettingsFromDisk());
  ipcMain.handle('codestudio:notes:get', () => stateService.getNotes());
  ipcMain.handle('codestudio:notes:save', (_e, text) => stateService.saveNotes(text));

  // Filesystem
  ipcMain.handle('codestudio:fs:openWorkspace', (event, folderPath) => {
    const resolved = path.resolve(folderPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Folder does not exist: ${resolved}`);
    }
    stateService.updateState({ lastFolder: resolved });
    const win = getWin(event);
    fsService.watch(resolved, (payload) => {
      if (win && !win.isDestroyed()) {
        win.webContents.send('codestudio:event:fsChange', payload);
      }
    });
    return { path: resolved, name: path.basename(resolved) || resolved };
  });
  ipcMain.handle('codestudio:fs:listDir', (_e, dirPath, excludes) => fsService.listDirectory(dirPath, { excludes }));
  ipcMain.handle('codestudio:fs:readFile', (_e, filePath) => fsService.readFile(filePath));
  ipcMain.handle('codestudio:fs:writeFile', (_e, filePath, content) => fsService.writeFile(filePath, content));
  ipcMain.handle('codestudio:fs:createFile', (_e, filePath, content) => fsService.createFile(filePath, content));
  ipcMain.handle('codestudio:fs:createFolder', (_e, folderPath) => fsService.createFolder(folderPath));
  ipcMain.handle('codestudio:fs:rename', (_e, oldPath, newPath) => fsService.rename(oldPath, newPath));
  ipcMain.handle('codestudio:fs:delete', (_e, targetPath) => fsService.delete(targetPath));
  ipcMain.handle('codestudio:fs:listAllFiles', (_e, rootPath) => fsService.listAllFiles(rootPath));
  ipcMain.handle('codestudio:fs:search', (_e, rootPath, params) => fsService.searchInWorkspace(rootPath, params));
  ipcMain.handle('codestudio:fs:replace', (_e, rootPath, params) => fsService.replaceInWorkspace(rootPath, params));

  // Git
  ipcMain.handle('codestudio:git:status', (_e, rootPath) => gitService.status(rootPath));
  ipcMain.handle('codestudio:git:init', (_e, rootPath) => gitService.init(rootPath));
  ipcMain.handle('codestudio:git:stage', (_e, repoRoot, files) => gitService.stage(repoRoot, files));
  ipcMain.handle('codestudio:git:unstage', (_e, repoRoot, files) => gitService.unstage(repoRoot, files));
  ipcMain.handle('codestudio:git:discard', (_e, repoRoot, filePath, isUntracked) => gitService.discard(repoRoot, filePath, isUntracked));
  ipcMain.handle('codestudio:git:commit', (_e, repoRoot, message) => gitService.commit(repoRoot, message));
  ipcMain.handle('codestudio:git:checkout', (_e, repoRoot, branch, create) => gitService.checkout(repoRoot, branch, create));
  ipcMain.handle('codestudio:git:pull', (_e, repoRoot) => gitService.pull(repoRoot));
  ipcMain.handle('codestudio:git:push', (_e, repoRoot) => gitService.push(repoRoot));
  ipcMain.handle('codestudio:git:diffContents', (_e, repoRoot, filePath, staged) => gitService.diffContents(repoRoot, filePath, staged));
  ipcMain.handle('codestudio:git:fileLog', (_e, repoRoot, filePath) => gitService.fileLog(repoRoot, filePath));
  ipcMain.handle('codestudio:git:showCommitFile', (_e, repoRoot, hash, filePath) => gitService.showCommitFile(repoRoot, hash, filePath));

  // Terminal
  ipcMain.handle('codestudio:terminal:create', (event, options) => getTermService(event)?.create(options));
  ipcMain.handle('codestudio:terminal:writeCommand', (event, id, line) => getTermService(event)?.writeCommand(id, line));
  ipcMain.handle('codestudio:terminal:writeRaw', (event, id, data) => getTermService(event)?.writeRaw(id, data));
  ipcMain.handle('codestudio:terminal:interrupt', (event, id) => getTermService(event)?.interrupt(id));
  ipcMain.handle('codestudio:terminal:prompt', (event, id) => getTermService(event)?.getPrompt(id));
  ipcMain.handle('codestudio:terminal:kill', (event, id) => getTermService(event)?.kill(id));

  // Run & environment
  ipcMain.handle('codestudio:run:listScripts', (_e, rootPath) => runService.listWorkspaceScripts(rootPath));
  ipcMain.handle('codestudio:run:getRunCommand', (_e, filePath) => runService.getRunCommandForFile(filePath));
  ipcMain.handle('codestudio:run:listPorts', () => runService.listListeningPorts());
  ipcMain.handle('codestudio:run:listLocalExtensions', () => runService.listLocalExtensions());
}

app.whenReady().then(() => {
  stateService = new StateService();
  fsService = new FsService();
  gitService = new GitService();
  runService = new RunService();
  registerIpc();

  // Check if a folder was passed via CLI argument
  const appPath = path.resolve(app.getAppPath());
  const cliArg = process.argv.slice(1).find((arg) => {
    if (!arg || arg.startsWith('-')) return false;
    try {
      const resolved = path.resolve(arg);
      return resolved !== appPath && fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
    } catch {
      return false;
    }
  });
  const initialFolder = cliArg ? path.resolve(cliArg) : null;
  createWindow(initialFolder);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  for (const ts of windowTerminals.values()) ts.killAll();
  if (fsService) fsService.unwatch();
  if (process.platform !== 'darwin') app.quit();
});
