const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const DEFAULT_SETTINGS = {
  'workbench.colorTheme': 'Dark Modern',
  'workbench.modernFloatingUI': false,
  'workbench.activityBar.visible': true,
  'workbench.sideBar.location': 'left',
  'workbench.sideBar.width': 260,
  'workbench.sideBar.visible': true,
  'workbench.auxiliaryBar.width': 260,
  'workbench.auxiliaryBar.visible': false,
  'workbench.panel.height': 240,
  'workbench.panel.visible': true,
  'workbench.statusBar.visible': true,
  'editor.fontSize': 14,
  'editor.fontFamily': "'Cascadia Code', 'Cascadia Mono', Consolas, 'Courier New', monospace",
  'editor.fontLigatures': true,
  'editor.tabSize': 2,
  'editor.insertSpaces': true,
  'editor.wordWrap': 'off',
  'editor.minimap.enabled': true,
  'editor.lineNumbers': 'on',
  'editor.stickyScroll.enabled': true,
  'editor.bracketPairColorization.enabled': true,
  'editor.renderWhitespace': 'selection',
  'editor.smoothScrolling': true,
  'editor.cursorBlinking': 'blink',
  'editor.cursorStyle': 'line',
  'editor.formatOnSave': false,
  'files.autoSave': 'off',
  'files.eol': '\n',
  'files.exclude': ['node_modules', '.git', '.DS_Store', 'Thumbs.db', 'dist/.cache'],
  'terminal.defaultShell': process.platform === 'win32' ? 'powershell.exe' : 'bash',
  'terminal.fontSize': 13,
};

class StateService {
  constructor() {
    this.dir = app.getPath('userData');
    this.stateFile = path.join(this.dir, 'codestudio-state.json');
    this.settingsFile = path.join(this.dir, 'settings.json');
    this.notesFile = path.join(this.dir, 'scratchpad.md');
    this.state = {
      recentFolders: [],
      lastFolder: null,
      windowBounds: { width: 1400, height: 860 },
      isMaximized: false,
      activeActivity: 'explorer',
      activePanelTab: 'terminal',
      openFiles: [],
      activeFile: null,
      recentCommands: [],
    };
    this.settings = { ...DEFAULT_SETTINGS };
    this._load();
  }

  _load() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
    } catch {}
    try {
      if (fs.existsSync(this.stateFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
        this.state = { ...this.state, ...parsed };
      }
    } catch {}
    try {
      if (fs.existsSync(this.settingsFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8'));
        this.settings = { ...DEFAULT_SETTINGS, ...parsed };
      } else {
        fs.writeFileSync(this.settingsFile, JSON.stringify(this.settings, null, 2), 'utf8');
      }
    } catch {}
  }

  getState() {
    return { ...this.state, settings: { ...this.settings }, settingsPath: this.settingsFile, notesPath: this.notesFile };
  }

  getSettings() {
    return { ...this.settings };
  }

  getSettingsPath() {
    return this.settingsFile;
  }

  getDefaultSettings() {
    return { ...DEFAULT_SETTINGS };
  }

  saveSettings(partial) {
    this.settings = { ...this.settings, ...partial };
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.settingsFile, JSON.stringify(this.settings, null, 2), 'utf8');
    } catch {}
    return { ...this.settings };
  }

  reloadSettingsFromDisk() {
    try {
      if (fs.existsSync(this.settingsFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8'));
        this.settings = { ...DEFAULT_SETTINGS, ...parsed };
      }
    } catch {}
    return { ...this.settings };
  }

  updateState(partial) {
    this.state = { ...this.state, ...partial };
    if (partial.lastFolder) {
      const normalized = path.resolve(partial.lastFolder);
      this.state.lastFolder = normalized;
      this.state.recentFolders = [
        normalized,
        ...(this.state.recentFolders || []).filter((f) => path.resolve(f).toLowerCase() !== normalized.toLowerCase()),
      ].slice(0, 12);
    }
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.stateFile, JSON.stringify(this.state, null, 2), 'utf8');
    } catch {}
    return this.getState();
  }

  getNotes() {
    try {
      if (fs.existsSync(this.notesFile)) {
        return fs.readFileSync(this.notesFile, 'utf8');
      }
    } catch {}
    return '# Scratchpad\n\nUse this note area for quick snippets, TODOs, or ideas.\n';
  }

  saveNotes(text) {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.notesFile, String(text ?? ''), 'utf8');
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
}

module.exports = { StateService, DEFAULT_SETTINGS };
