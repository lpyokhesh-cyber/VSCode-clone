const { contextBridge, ipcRenderer } = require('electron');

const VALID_PREFIX = 'codestudio:';

function assertChannel(channel) {
  if (typeof channel !== 'string' || !channel.startsWith(VALID_PREFIX)) {
    throw new Error(`Blocked unauthorized IPC channel: ${String(channel)}`);
  }
}

function invoke(channel, ...args) {
  assertChannel(channel);
  return ipcRenderer.invoke(channel, ...args);
}

function send(channel, ...args) {
  assertChannel(channel);
  ipcRenderer.send(channel, ...args);
}

function on(channel, handler) {
  assertChannel(channel);
  const listener = (_event, payload) => handler(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('codestudio', {
  platform: process.platform,
  arch: process.arch,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },

  // Window & shell
  setTitleBarOverlay: (opts) => invoke('codestudio:window:setTitleBarOverlay', opts),
  toggleFullScreen: () => invoke('codestudio:window:toggleFullScreen'),
  toggleDevTools: () => invoke('codestudio:window:toggleDevTools'),
  reloadWindow: () => invoke('codestudio:window:reload'),
  newWindow: () => invoke('codestudio:window:new'),
  closeWindow: () => invoke('codestudio:window:close'),
  minimizeWindow: () => invoke('codestudio:window:minimize'),
  maximizeWindow: () => invoke('codestudio:window:maximize'),
  revealInExplorer: (targetPath) => invoke('codestudio:shell:revealInExplorer', targetPath),
  openExternal: (url) => invoke('codestudio:shell:openExternal', url),
  openFileInBrowser: (filePath) => invoke('codestudio:shell:openFileInBrowser', filePath),

  // Dialogs
  openFolderDialog: () => invoke('codestudio:dialog:openFolder'),
  openFileDialog: () => invoke('codestudio:dialog:openFile'),
  saveFileDialog: (defaultPath) => invoke('codestudio:dialog:saveFile', defaultPath),
  confirmDialog: (opts) => invoke('codestudio:dialog:confirm', opts),

  // State & settings
  getState: () => invoke('codestudio:state:get'),
  updateState: (partial) => invoke('codestudio:state:update', partial),
  getSettings: () => invoke('codestudio:settings:get'),
  saveSettings: (partial) => invoke('codestudio:settings:save', partial),
  reloadSettings: () => invoke('codestudio:settings:reload'),
  getNotes: () => invoke('codestudio:notes:get'),
  saveNotes: (text) => invoke('codestudio:notes:save', text),

  // Filesystem
  openWorkspace: (folderPath) => invoke('codestudio:fs:openWorkspace', folderPath),
  listDir: (dirPath, excludes) => invoke('codestudio:fs:listDir', dirPath, excludes),
  readFile: (filePath) => invoke('codestudio:fs:readFile', filePath),
  writeFile: (filePath, content) => invoke('codestudio:fs:writeFile', filePath, content),
  createFile: (filePath, content) => invoke('codestudio:fs:createFile', filePath, content),
  createFolder: (folderPath) => invoke('codestudio:fs:createFolder', folderPath),
  renamePath: (oldPath, newPath) => invoke('codestudio:fs:rename', oldPath, newPath),
  deletePath: (targetPath) => invoke('codestudio:fs:delete', targetPath),
  listAllFiles: (rootPath) => invoke('codestudio:fs:listAllFiles', rootPath),
  searchWorkspace: (rootPath, params) => invoke('codestudio:fs:search', rootPath, params),
  replaceWorkspace: (rootPath, params) => invoke('codestudio:fs:replace', rootPath, params),

  // Git
  gitStatus: (rootPath) => invoke('codestudio:git:status', rootPath),
  gitInit: (rootPath) => invoke('codestudio:git:init', rootPath),
  gitStage: (repoRoot, files) => invoke('codestudio:git:stage', repoRoot, files),
  gitUnstage: (repoRoot, files) => invoke('codestudio:git:unstage', repoRoot, files),
  gitDiscard: (repoRoot, filePath, isUntracked) => invoke('codestudio:git:discard', repoRoot, filePath, isUntracked),
  gitCommit: (repoRoot, message) => invoke('codestudio:git:commit', repoRoot, message),
  gitCheckout: (repoRoot, branch, create) => invoke('codestudio:git:checkout', repoRoot, branch, create),
  gitPull: (repoRoot) => invoke('codestudio:git:pull', repoRoot),
  gitPush: (repoRoot) => invoke('codestudio:git:push', repoRoot),
  gitDiffContents: (repoRoot, filePath, staged) => invoke('codestudio:git:diffContents', repoRoot, filePath, staged),
  gitFileLog: (repoRoot, filePath) => invoke('codestudio:git:fileLog', repoRoot, filePath),
  gitShowCommitFile: (repoRoot, hash, filePath) => invoke('codestudio:git:showCommitFile', repoRoot, hash, filePath),

  // Terminal
  terminalCreate: (options) => invoke('codestudio:terminal:create', options),
  terminalWriteCommand: (id, line) => invoke('codestudio:terminal:writeCommand', id, line),
  terminalWriteRaw: (id, data) => invoke('codestudio:terminal:writeRaw', id, data),
  terminalInterrupt: (id) => invoke('codestudio:terminal:interrupt', id),
  terminalPrompt: (id) => invoke('codestudio:terminal:prompt', id),
  terminalKill: (id) => invoke('codestudio:terminal:kill', id),

  // Run & environment
  listScripts: (rootPath) => invoke('codestudio:run:listScripts', rootPath),
  getRunCommand: (filePath) => invoke('codestudio:run:getRunCommand', filePath),
  listPorts: () => invoke('codestudio:run:listPorts'),
  listLocalExtensions: () => invoke('codestudio:run:listLocalExtensions'),

  // Clipboard & zoom
  clipboardWrite: (text) => send('codestudio:clipboard:write', text),
  setZoomLevel: (level) => send('codestudio:window:setZoom', level),

  // Events
  onFsChange: (cb) => on('codestudio:event:fsChange', cb),
  onTerminalEvent: (cb) => on('codestudio:event:terminal', cb),
  onWindowFocus: (cb) => on('codestudio:event:windowFocus', cb),
  onOpenFolderRequest: (cb) => on('codestudio:event:openFolder', cb),
});
