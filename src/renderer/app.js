import * as monaco from 'monaco-editor';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';

import { codicon, fileIcon, languageFromPath, escapeHtml } from './icons.js';
import { THEMES, registerMonacoThemes, getThemeById } from './themes.js';
import { renderMarkdown } from './markdown.js';
import { extractSymbols, symbolIcon } from './outline.js';
import { SETTINGS_SCHEMA } from './settings-schema.js';

// Offline-first Monaco worker routing (bundled via esbuild into dist/workers/)
window.MonacoEnvironment = {
  getWorkerUrl(_moduleId, label) {
    if (label === 'json') return './workers/json.worker.js';
    if (label === 'css' || label === 'scss' || label === 'less') return './workers/css.worker.js';
    if (label === 'html' || label === 'handlebars' || label === 'razor') return './workers/html.worker.js';
    if (label === 'typescript' || label === 'javascript') return './workers/ts.worker.js';
    return './workers/editor.worker.js';
  },
};

registerMonacoThemes(monaco);

const api = window.codestudio;

// ==================== WORKBENCH STATE ====================
const state = {
  workspace: null, // { path, name }
  settingsPath: null,
  notesPath: null,
  settings: {},
  recentFolders: [],
  recentCommands: [],
  zoomLevel: 0,

  activeActivity: 'explorer',
  sidebarVisible: true,
  panelVisible: true,
  panelMaximized: false,
  auxVisible: false,
  activePanelTab: 'terminal',
  activeAuxTab: 'notes',

  // Editor Groups (supports 1 or 2 split groups)
  groups: [
    { id: 0, tabs: [], activeTabId: null, editor: null, diffEditor: null, mountEl: null },
  ],
  activeGroupId: 0,
  models: new Map(), // filePath -> { model, diskContent, dirty, language, eol, encoding }
  untitledCounter: 1,
  navHistory: [],
  navIndex: -1,
  autoSaveTimers: new Map(),

  // Explorer
  expandedDirs: new Set(),
  dirCache: new Map(), // dirPath -> entries[]
  selectedTreePath: null,
  allFiles: [],
  explorerCollapsed: { openEditors: false, files: false, outline: false, timeline: true },
  timelineCommits: [],

  // Search
  searchState: {
    query: '',
    replace: '',
    caseSensitive: false,
    wholeWord: false,
    isRegex: false,
    includeGlob: '',
    excludeGlob: '',
    showReplace: false,
    showFilters: false,
    results: [],
    totalMatches: 0,
    totalFiles: 0,
    truncated: false,
    error: null,
  },

  // Git
  git: { isRepo: false, staged: [], unstaged: [], untracked: [], conflicts: [], totalChanges: 0, branch: '' },
  gitCommitMsg: '',

  // Run & Debug
  scripts: [],
  lastRunOutput: [],
  debugLogs: [{ level: 'info', text: 'Debug Console ready. Evaluate JavaScript expressions below.' }],
  outputChannels: {
    Main: [],
    Git: [],
    Tasks: [],
    Editor: [],
  },
  activeOutputChannel: 'Main',
  ports: [],
  localExtensions: null,

  // Terminals
  terminals: [], // { id, name, shell, term, fit, el, inputBuf, cursorPos, history, histIdx }
  activeTerminalId: null,

  // Diagnostics & notifications
  problems: [], // { path, name, line, column, severity, message, source }
  notifications: [],
  notesText: '',

  // Status info
  cursorLine: 1,
  cursorCol: 1,
  selectionCount: 0,
};

let tabSeq = 1;
let currentPalette = null; // { mode, items, selectedIdx, onPick, onHighlight, onClose }
let searchTimer = null;

// ==================== UTILITIES ====================
function basename(p) {
  if (!p) return '';
  const clean = String(p).replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('\\'), clean.lastIndexOf('/'));
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

function dirname(p) {
  if (!p) return '';
  const clean = String(p).replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('\\'), clean.lastIndexOf('/'));
  return idx >= 0 ? clean.slice(0, idx) : clean;
}

function relativeToWorkspace(p) {
  if (!state.workspace || !p) return p || '';
  const root = state.workspace.path.replace(/[\\/]+$/, '');
  if (p.toLowerCase().startsWith(root.toLowerCase())) {
    return p.slice(root.length).replace(/^[\\/]+/, '').replace(/\\/g, '/');
  }
  return p;
}

function getActiveGroup() {
  return state.groups.find((g) => g.id === state.activeGroupId) || state.groups[0];
}

function getActiveTab(group = getActiveGroup()) {
  if (!group) return null;
  return group.tabs.find((t) => t.id === group.activeTabId) || null;
}

function isFileDirty(filePath) {
  const entry = state.models.get(filePath);
  return Boolean(entry?.dirty);
}

function logOutput(channel, text, level = 'normal') {
  if (!state.outputChannels[channel]) state.outputChannels[channel] = [];
  const stamp = new Date().toLocaleTimeString();
  state.outputChannels[channel].push({ time: stamp, text, level });
  if (state.outputChannels[channel].length > 500) state.outputChannels[channel].shift();
  if (state.panelVisible && state.activePanelTab === 'output' && state.activeOutputChannel === channel) {
    renderPanelContent();
  }
}

function notify(message, type = 'info', actions = []) {
  const id = `n-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const item = { id, message, type, time: new Date().toLocaleTimeString(), actions };
  state.notifications.unshift(item);
  if (state.notifications.length > 50) state.notifications.pop();
  updateStatusBar();
  renderNotificationsDrawer();

  const toasts = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = 'toast';
  const iconName = type === 'error' ? 'error' : type === 'warning' ? 'warning' : 'info';
  const iconColor = type === 'error' ? 'var(--error-fg)' : type === 'warning' ? 'var(--warning-fg)' : 'var(--info-fg)';
  el.innerHTML = `
    <span class="codicon codicon-${iconName}" style="color:${iconColor};font-size:16px;margin-top:1px;"></span>
    <div class="toast-msg">${escapeHtml(message)}</div>
    <button class="icon-btn" title="Dismiss">${codicon('close')}</button>
  `;
  el.querySelector('button').addEventListener('click', () => el.remove());
  toasts.appendChild(el);
  setTimeout(() => el.remove(), type === 'error' ? 7000 : 4000);
}

function openInputModal({ title, description, placeholder = '', value = '', confirmLabel = 'OK' }) {
  return new Promise((resolve) => {
    const backdrop = document.getElementById('modal-backdrop');
    const dialog = document.getElementById('modal-dialog');
    dialog.innerHTML = `
      <h3>${escapeHtml(title)}</h3>
      ${description ? `<p>${escapeHtml(description)}</p>` : ''}
      <input id="modal-text-input" type="text" placeholder="${escapeHtml(placeholder)}" value="${escapeHtml(value)}" />
      <div class="modal-actions">
        <button id="modal-cancel" class="secondary-btn">Cancel</button>
        <button id="modal-ok" class="primary-btn">${escapeHtml(confirmLabel)}</button>
      </div>
    `;
    backdrop.classList.remove('hidden');
    const input = dialog.querySelector('#modal-text-input');
    input.focus();
    input.select();

    const finish = (val) => {
      backdrop.classList.add('hidden');
      resolve(val);
    };
    dialog.querySelector('#modal-ok').onclick = () => finish(input.value);
    dialog.querySelector('#modal-cancel').onclick = () => finish(null);
    input.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(input.value); }
      if (e.key === 'Escape') { e.preventDefault(); finish(null); }
    };
    backdrop.onclick = (e) => { if (e.target === backdrop) finish(null); };
  });
}

// ==================== THEME & SETTINGS ====================
function applyTheme(themeId, persist = false) {
  const theme = getThemeById(themeId);
  for (const t of THEMES) document.body.classList.remove(t.className);
  document.body.classList.add(theme.className);
  monaco.editor.setTheme(theme.monacoId);
  api.setTitleBarOverlay({
    color: theme.titleBarColor,
    symbolColor: theme.titleBarSymbol,
    height: 35,
    backgroundColor: theme.shellBg,
  });
  for (const t of state.terminals) {
    t.term.options.theme = theme.xterm;
  }
  state.settings['workbench.colorTheme'] = theme.id;
  if (persist) {
    api.saveSettings({ 'workbench.colorTheme': theme.id });
  }
}

function applyAllSettings() {
  applyTheme(state.settings['workbench.colorTheme'] || 'Dark Modern', false);
  document.body.classList.toggle('modern-floating-ui', Boolean(state.settings['workbench.modernFloatingUI']));

  const actBar = document.getElementById('activitybar');
  actBar.classList.toggle('hidden', state.settings['workbench.activityBar.visible'] === false);
  const statusBar = document.getElementById('statusbar');
  statusBar.classList.toggle('hidden', state.settings['workbench.statusBar.visible'] === false);

  const editorOpts = {
    fontSize: Number(state.settings['editor.fontSize'] || 14),
    fontFamily: state.settings['editor.fontFamily'] || "'Cascadia Code', Consolas, monospace",
    fontLigatures: Boolean(state.settings['editor.fontLigatures']),
    wordWrap: state.settings['editor.wordWrap'] || 'off',
    minimap: { enabled: state.settings['editor.minimap.enabled'] !== false },
    lineNumbers: state.settings['editor.lineNumbers'] || 'on',
    stickyScroll: { enabled: state.settings['editor.stickyScroll.enabled'] !== false },
    bracketPairColorization: { enabled: state.settings['editor.bracketPairColorization.enabled'] !== false },
    renderWhitespace: state.settings['editor.renderWhitespace'] || 'selection',
    cursorStyle: state.settings['editor.cursorStyle'] || 'line',
    cursorBlinking: state.settings['editor.cursorBlinking'] || 'blink',
    smoothScrolling: Boolean(state.settings['editor.smoothScrolling']),
  };

  for (const g of state.groups) {
    g.editor?.updateOptions(editorOpts);
    g.diffEditor?.updateOptions({ fontSize: editorOpts.fontSize, fontFamily: editorOpts.fontFamily, renderSideBySide: true });
  }
  for (const entry of state.models.values()) {
    entry.model.updateOptions({
      tabSize: Number(state.settings['editor.tabSize'] || 2),
      insertSpaces: state.settings['editor.insertSpaces'] !== false,
    });
  }
  for (const t of state.terminals) {
    t.term.options.fontSize = Number(state.settings['terminal.fontSize'] || 13);
    try { t.fit.fit(); } catch {}
  }
  layoutAll();
  updateStatusBar();
}

async function updateSetting(key, value) {
  state.settings[key] = value;
  await api.saveSettings({ [key]: value });
  applyAllSettings();
  renderSidebar();
  const activeTab = getActiveTab();
  if (activeTab?.kind === 'settings') renderActiveEditorView(getActiveGroup());
}

// ==================== LAYOUT ====================
function applyLayoutVisibility() {
  const sb = document.getElementById('sidebar');
  const sbSash = document.getElementById('sash-sidebar');
  sb.classList.toggle('hidden', !state.sidebarVisible);
  sbSash.classList.toggle('hidden', !state.sidebarVisible);
  sb.style.width = `${state.settings['workbench.sideBar.width'] || 260}px`;

  const panel = document.getElementById('panel');
  const panelSash = document.getElementById('sash-panel');
  panel.classList.toggle('hidden', !state.panelVisible);
  panelSash.classList.toggle('hidden', !state.panelVisible);
  panel.classList.toggle('maximized', state.panelMaximized);
  panel.style.height = `${state.settings['workbench.panel.height'] || 240}px`;

  const aux = document.getElementById('auxbar');
  const auxSash = document.getElementById('sash-aux');
  aux.classList.toggle('hidden', !state.auxVisible);
  auxSash.classList.toggle('hidden', !state.auxVisible);
  aux.style.width = `${state.settings['workbench.auxiliaryBar.width'] || 260}px`;

  document.getElementById('toggle-primary-sidebar').classList.toggle('active', state.sidebarVisible);
  document.getElementById('toggle-primary-sidebar').innerHTML = codicon(state.sidebarVisible ? 'layout-sidebar-left' : 'layout-sidebar-left-off');
  document.getElementById('toggle-panel').classList.toggle('active', state.panelVisible);
  document.getElementById('toggle-panel').innerHTML = codicon(state.panelVisible ? 'layout-panel' : 'layout-panel-off');
  document.getElementById('toggle-secondary-sidebar').classList.toggle('active', state.auxVisible);
  document.getElementById('toggle-secondary-sidebar').innerHTML = codicon(state.auxVisible ? 'layout-sidebar-right' : 'layout-sidebar-right-off');

  layoutAll();
}

function layoutAll() {
  requestAnimationFrame(() => {
    for (const g of state.groups) {
      try { g.editor?.layout(); } catch {}
      try { g.diffEditor?.layout(); } catch {}
    }
    const activeTerm = state.terminals.find((t) => t.id === state.activeTerminalId);
    if (activeTerm && state.panelVisible && state.activePanelTab === 'terminal') {
      try { activeTerm.fit.fit(); } catch {}
    }
  });
}

function setupSashes() {
  const bind = (sashEl, mode) => {
    sashEl.addEventListener('mousedown', (e) => {
      e.preventDefault();
      sashEl.classList.add('dragging');
      const startX = e.clientX;
      const startY = e.clientY;
      const sb = document.getElementById('sidebar');
      const aux = document.getElementById('auxbar');
      const panel = document.getElementById('panel');
      const startW = mode === 'sidebar' ? sb.offsetWidth : aux.offsetWidth;
      const startH = panel.offsetHeight;

      const onMove = (ev) => {
        if (mode === 'sidebar') {
          const w = Math.max(160, Math.min(600, startW + (ev.clientX - startX)));
          sb.style.width = `${w}px`;
          state.settings['workbench.sideBar.width'] = w;
        } else if (mode === 'aux') {
          const w = Math.max(180, Math.min(560, startW - (ev.clientX - startX)));
          aux.style.width = `${w}px`;
          state.settings['workbench.auxiliaryBar.width'] = w;
        } else if (mode === 'panel') {
          state.panelMaximized = false;
          panel.classList.remove('maximized');
          const h = Math.max(90, Math.min(window.innerHeight - 160, startH - (ev.clientY - startY)));
          panel.style.height = `${h}px`;
          state.settings['workbench.panel.height'] = h;
        }
        layoutAll();
      };
      const onUp = () => {
        sashEl.classList.remove('dragging');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        api.saveSettings({
          'workbench.sideBar.width': state.settings['workbench.sideBar.width'],
          'workbench.auxiliaryBar.width': state.settings['workbench.auxiliaryBar.width'],
          'workbench.panel.height': state.settings['workbench.panel.height'],
        });
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  };
  bind(document.getElementById('sash-sidebar'), 'sidebar');
  bind(document.getElementById('sash-panel'), 'panel');
  bind(document.getElementById('sash-aux'), 'aux');
  window.addEventListener('resize', layoutAll);
}

// ==================== MENUBAR & MENUS ====================
const MENUS = [
  {
    label: 'File',
    items: [
      { label: 'New Text File', accel: 'Ctrl+N', cmd: 'file.newUntitled' },
      { label: 'New Window', accel: 'Ctrl+Shift+N', cmd: 'window.new' },
      { sep: true },
      { label: 'Open File...', accel: 'Ctrl+O', cmd: 'file.openFile' },
      { label: 'Open Folder...', accel: 'Ctrl+K Ctrl+O', cmd: 'file.openFolder' },
      { sep: true },
      { label: 'Save', accel: 'Ctrl+S', cmd: 'file.save' },
      { label: 'Save As...', accel: 'Ctrl+Shift+S', cmd: 'file.saveAs' },
      { label: 'Save All', cmd: 'file.saveAll' },
      { sep: true },
      { label: 'Auto Save', cmd: 'file.toggleAutoSave' },
      { sep: true },
      { label: 'Close Editor', accel: 'Ctrl+W', cmd: 'file.closeTab' },
      { label: 'Close All Editors', cmd: 'file.closeAllTabs' },
      { sep: true },
      { label: 'Exit', cmd: 'window.close' },
    ],
  },
  {
    label: 'Edit',
    items: [
      { label: 'Undo', accel: 'Ctrl+Z', cmd: 'editor.undo' },
      { label: 'Redo', accel: 'Ctrl+Y', cmd: 'editor.redo' },
      { sep: true },
      { label: 'Find', accel: 'Ctrl+F', cmd: 'editor.find' },
      { label: 'Replace', accel: 'Ctrl+H', cmd: 'editor.replace' },
      { sep: true },
      { label: 'Find in Files', accel: 'Ctrl+Shift+F', cmd: 'view.search' },
      { label: 'Replace in Files', accel: 'Ctrl+Shift+H', cmd: 'view.replaceInFiles' },
      { sep: true },
      { label: 'Toggle Line Comment', accel: 'Ctrl+/', cmd: 'editor.comment' },
      { label: 'Format Document', accel: 'Shift+Alt+F', cmd: 'editor.format' },
    ],
  },
  {
    label: 'Selection',
    items: [
      { label: 'Select All', accel: 'Ctrl+A', cmd: 'editor.selectAll' },
      { label: 'Add Next Occurrence', accel: 'Ctrl+D', cmd: 'editor.addNextMatch' },
      { label: 'Select All Occurrences', accel: 'Ctrl+Shift+L', cmd: 'editor.selectHighlights' },
      { sep: true },
      { label: 'Copy Line Up', accel: 'Shift+Alt+Up', cmd: 'editor.copyLineUp' },
      { label: 'Copy Line Down', accel: 'Shift+Alt+Down', cmd: 'editor.copyLineDown' },
      { label: 'Move Line Up', accel: 'Alt+Up', cmd: 'editor.moveLineUp' },
      { label: 'Move Line Down', accel: 'Alt+Down', cmd: 'editor.moveLineDown' },
    ],
  },
  {
    label: 'View',
    items: [
      { label: 'Command Palette...', accel: 'Ctrl+Shift+P', cmd: 'palette.commands' },
      { label: 'Open View...', cmd: 'palette.commands' },
      { sep: true },
      { label: 'Toggle Primary Side Bar', accel: 'Ctrl+B', cmd: 'view.toggleSidebar' },
      { label: 'Toggle Panel', accel: 'Ctrl+J', cmd: 'view.togglePanel' },
      { label: 'Toggle Secondary Side Bar', accel: 'Ctrl+Alt+B', cmd: 'view.toggleAuxBar' },
      { sep: true },
      { label: 'Explorer', accel: 'Ctrl+Shift+E', cmd: 'view.explorer' },
      { label: 'Search', accel: 'Ctrl+Shift+F', cmd: 'view.search' },
      { label: 'Source Control', accel: 'Ctrl+Shift+G', cmd: 'view.scm' },
      { label: 'Run and Debug', accel: 'Ctrl+Shift+D', cmd: 'view.run' },
      { label: 'Extensions & Features', accel: 'Ctrl+Shift+X', cmd: 'view.extensions' },
      { sep: true },
      { label: 'Problems', accel: 'Ctrl+Shift+M', cmd: 'panel.problems' },
      { label: 'Output', cmd: 'panel.output' },
      { label: 'Debug Console', cmd: 'panel.debug' },
      { label: 'Terminal', accel: 'Ctrl+`', cmd: 'panel.terminal' },
      { sep: true },
      { label: 'Toggle Word Wrap', accel: 'Alt+Z', cmd: 'editor.toggleWordWrap' },
      { label: 'Toggle Minimap', cmd: 'editor.toggleMinimap' },
      { label: 'Split Editor Right', accel: 'Ctrl+\\', cmd: 'editor.splitRight' },
      { sep: true },
      { label: 'Toggle 2026 Floating UI', cmd: 'theme.toggleModernUI' },
      { label: 'Color Theme...', cmd: 'theme.pick' },
      { sep: true },
      { label: 'Zoom In', accel: 'Ctrl+=', cmd: 'view.zoomIn' },
      { label: 'Zoom Out', accel: 'Ctrl+-', cmd: 'view.zoomOut' },
      { label: 'Reset Zoom', accel: 'Ctrl+0', cmd: 'view.zoomReset' },
      { label: 'Toggle Full Screen', accel: 'F11', cmd: 'window.fullscreen' },
    ],
  },
  {
    label: 'Go',
    items: [
      { label: 'Back', accel: 'Alt+Left', cmd: 'nav.back' },
      { label: 'Forward', accel: 'Alt+Right', cmd: 'nav.forward' },
      { sep: true },
      { label: 'Go to File...', accel: 'Ctrl+P', cmd: 'palette.files' },
      { label: 'Go to Symbol in Editor...', accel: 'Ctrl+Shift+O', cmd: 'palette.symbols' },
      { label: 'Go to Line/Column...', accel: 'Ctrl+G', cmd: 'palette.line' },
      { sep: true },
      { label: 'Next Problem', accel: 'F8', cmd: 'editor.nextMarker' },
    ],
  },
  {
    label: 'Run',
    items: [
      { label: 'Run Active File', accel: 'Ctrl+F5', cmd: 'run.activeFile' },
      { label: 'Open Active HTML in Browser', cmd: 'run.openInBrowser' },
      { label: 'Show Run & Debug View', accel: 'Ctrl+Shift+D', cmd: 'view.run' },
    ],
  },
  {
    label: 'Terminal',
    items: [
      { label: 'New Terminal (PowerShell)', accel: 'Ctrl+Shift+`', cmd: 'terminal.new' },
      { label: 'New Command Prompt (CMD)', cmd: 'terminal.newCmd' },
      { sep: true },
      { label: 'Toggle Terminal Panel', accel: 'Ctrl+`', cmd: 'panel.terminal' },
      { label: 'Clear Active Terminal', cmd: 'terminal.clear' },
      { label: 'Kill Active Terminal', cmd: 'terminal.kill' },
    ],
  },
  {
    label: 'Help',
    items: [
      { label: 'Welcome', cmd: 'help.welcome' },
      { label: 'Show All Commands', accel: 'F1', cmd: 'palette.commands' },
      { label: 'Keyboard Shortcuts', accel: 'Ctrl+K Ctrl+S', cmd: 'help.shortcuts' },
      { sep: true },
      { label: 'Toggle Developer Tools', accel: 'Ctrl+Shift+I', cmd: 'window.devtools' },
      { label: 'Reload Window', cmd: 'window.reload' },
      { sep: true },
      { label: 'About CodeStudio', cmd: 'help.about' },
    ],
  },
];

let openMenuBtn = null;

function renderMenuBar() {
  const bar = document.getElementById('menubar');
  bar.innerHTML = '';
  for (const menu of MENUS) {
    const btn = document.createElement('button');
    btn.className = 'menu-item-btn';
    btn.textContent = menu.label;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (openMenuBtn === btn) closeMenus();
      else openDropdownMenu(btn, menu.items);
    });
    btn.addEventListener('mouseenter', () => {
      if (openMenuBtn && openMenuBtn !== btn) openDropdownMenu(btn, menu.items);
    });
    bar.appendChild(btn);
  }
}

function openDropdownMenu(btn, items) {
  closeMenus();
  openMenuBtn = btn;
  btn.classList.add('open');
  const rect = btn.getBoundingClientRect();
  showPopupMenu(document.getElementById('menu-dropdown'), items, rect.left, rect.bottom + 2);
}

function showContextMenu(items, x, y) {
  closeMenus();
  const el = document.getElementById('context-menu');
  showPopupMenu(el, items, x, y);
}

function showPopupMenu(el, items, x, y) {
  el.innerHTML = '';
  for (const item of items) {
    if (item.sep) {
      const sep = document.createElement('div');
      sep.className = 'menu-sep';
      el.appendChild(sep);
      continue;
    }
    const row = document.createElement('div');
    row.className = 'menu-row' + (item.disabled ? ' disabled' : '');
    row.innerHTML = `<span>${escapeHtml(item.label)}</span>${item.accel ? `<span class="menu-accel">${escapeHtml(item.accel)}</span>` : ''}`;
    if (!item.disabled) {
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        closeMenus();
        if (typeof item.action === 'function') item.action();
        else if (item.cmd) runCommand(item.cmd);
      });
    }
    el.appendChild(row);
  }
  el.classList.remove('hidden');
  const bw = el.offsetWidth;
  const bh = el.offsetHeight;
  const left = Math.min(x, window.innerWidth - bw - 8);
  const top = Math.min(y, window.innerHeight - bh - 8);
  el.style.left = `${Math.max(4, left)}px`;
  el.style.top = `${Math.max(4, top)}px`;
}

function closeMenus() {
  document.getElementById('menu-dropdown').classList.add('hidden');
  document.getElementById('context-menu').classList.add('hidden');
  if (openMenuBtn) {
    openMenuBtn.classList.remove('open');
    openMenuBtn = null;
  }
}

// ==================== ACTIVITY BAR ====================
const ACTIVITIES = [
  { id: 'explorer', icon: 'files', title: 'Explorer (Ctrl+Shift+E)' },
  { id: 'search', icon: 'search', title: 'Search (Ctrl+Shift+F)' },
  { id: 'scm', icon: 'source-control', title: 'Source Control (Ctrl+Shift+G)' },
  { id: 'run', icon: 'debug-alt', title: 'Run and Debug (Ctrl+Shift+D)' },
  { id: 'extensions', icon: 'extensions', title: 'Extensions & Features (Ctrl+Shift+X)' },
];

function renderActivityBar() {
  const top = document.getElementById('activitybar-top');
  top.innerHTML = '';
  for (const act of ACTIVITIES) {
    const btn = document.createElement('button');
    const isActive = state.sidebarVisible && state.activeActivity === act.id;
    btn.className = 'activity-item' + (isActive ? ' active' : '');
    btn.title = act.title;
    let badge = '';
    if (act.id === 'scm' && state.git.totalChanges > 0) {
      badge = `<span class="activity-badge">${state.git.totalChanges}</span>`;
    }
    btn.innerHTML = `${codicon(act.icon)}${badge}`;
    btn.addEventListener('click', () => {
      if (state.activeActivity === act.id && state.sidebarVisible) {
        state.sidebarVisible = false;
      } else {
        state.activeActivity = act.id;
        state.sidebarVisible = true;
      }
      applyLayoutVisibility();
      renderActivityBar();
      renderSidebar();
      if (act.id === 'scm') refreshGit();
      if (act.id === 'run') refreshRunScripts();
      if (act.id === 'extensions') loadLocalExtensions();
    });
    top.appendChild(btn);
  }

  const bottom = document.getElementById('activitybar-bottom');
  bottom.innerHTML = '';

  const acct = document.createElement('button');
  acct.className = 'activity-item';
  acct.title = 'Local Profile (No telemetry / No sign-in required)';
  acct.innerHTML = codicon('account');
  acct.addEventListener('click', (e) => {
    e.stopPropagation();
    const rect = acct.getBoundingClientRect();
    showContextMenu([
      { label: 'Local Offline Mode (No Telemetry)', disabled: true },
      { sep: true },
      { label: 'Open Settings', accel: 'Ctrl+,', cmd: 'settings.open' },
      { label: 'Color Theme...', cmd: 'theme.pick' },
    ], rect.right + 4, rect.top - 90);
  });
  bottom.appendChild(acct);

  const gear = document.createElement('button');
  gear.className = 'activity-item';
  gear.title = 'Manage';
  gear.innerHTML = codicon('settings-gear');
  gear.addEventListener('click', (e) => {
    e.stopPropagation();
    const rect = gear.getBoundingClientRect();
    showContextMenu([
      { label: 'Command Palette...', accel: 'Ctrl+Shift+P', cmd: 'palette.commands' },
      { sep: true },
      { label: 'Settings', accel: 'Ctrl+,', cmd: 'settings.open' },
      { label: 'Open Settings (JSON)', cmd: 'settings.openJson' },
      { label: 'Keyboard Shortcuts', accel: 'Ctrl+K Ctrl+S', cmd: 'help.shortcuts' },
      { sep: true },
      { label: 'Themes: Color Theme...', cmd: 'theme.pick' },
      { label: state.settings['workbench.modernFloatingUI'] ? 'Switch to Classic Flat UI' : 'Switch to 2026 Floating Cards UI', cmd: 'theme.toggleModernUI' },
      { sep: true },
      { label: 'About CodeStudio', cmd: 'help.about' },
    ], rect.right + 4, rect.bottom - 240);
  });
  bottom.appendChild(gear);
}

// ==================== WORKSPACE & FILESYSTEM ====================
async function openWorkspace(folderPath) {
  try {
    const ws = await api.openWorkspace(folderPath);
    state.workspace = ws;
    state.expandedDirs = new Set([ws.path]);
    state.dirCache = new Map();
    state.selectedTreePath = null;
    state.recentFolders = [
      ws.path,
      ...state.recentFolders.filter((f) => f.toLowerCase() !== ws.path.toLowerCase()),
    ].slice(0, 12);
    logOutput('Main', `Opened workspace: ${ws.path}`, 'info');
    updateCommandCenter();
    updateStatusBar();
    await refreshDir(ws.path);
    await refreshAllFiles();
    await refreshGit();
    await refreshRunScripts();
    renderSidebar();
    // Refresh Welcome tab if active
    const tab = getActiveTab();
    if (tab?.kind === 'welcome') renderActiveEditorView(getActiveGroup());
  } catch (err) {
    notify(`Failed to open folder: ${err.message}`, 'error');
  }
}

async function refreshDir(dirPath) {
  try {
    const entries = await api.listDir(dirPath, ['.git', '.DS_Store', 'Thumbs.db']);
    state.dirCache.set(dirPath, entries);
  } catch {
    state.dirCache.set(dirPath, []);
  }
}

async function refreshAllFiles() {
  if (!state.workspace) {
    state.allFiles = [];
    return;
  }
  const res = await api.listAllFiles(state.workspace.path);
  state.allFiles = res.files || [];
}

function getGitStatusMap() {
  const map = new Map();
  for (const f of state.git.staged || []) map.set(f.path.toLowerCase(), f.status);
  for (const f of state.git.unstaged || []) map.set(f.path.toLowerCase(), f.status);
  for (const f of state.git.untracked || []) map.set(f.path.toLowerCase(), 'U');
  for (const f of state.git.conflicts || []) map.set(f.path.toLowerCase(), 'C');
  return map;
}

// ==================== SIDEBAR VIEWS ====================
function renderSidebar() {
  const titleEl = document.getElementById('sidebar-title');
  const actionsEl = document.getElementById('sidebar-actions');
  const contentEl = document.getElementById('sidebar-content');
  actionsEl.innerHTML = '';

  if (state.activeActivity === 'explorer') {
    titleEl.textContent = 'EXPLORER';
    renderExplorer(contentEl, actionsEl);
  } else if (state.activeActivity === 'search') {
    titleEl.textContent = 'SEARCH';
    renderSearch(contentEl, actionsEl);
  } else if (state.activeActivity === 'scm') {
    titleEl.textContent = 'SOURCE CONTROL';
    renderScm(contentEl, actionsEl);
  } else if (state.activeActivity === 'run') {
    titleEl.textContent = 'RUN AND DEBUG';
    renderRunView(contentEl, actionsEl);
  } else if (state.activeActivity === 'extensions') {
    titleEl.textContent = 'EXTENSIONS & FEATURES';
    renderExtensionsView(contentEl, actionsEl);
  }
}

function renderExplorer(container, headerActions) {
  const collapseAllBtn = document.createElement('button');
  collapseAllBtn.className = 'icon-btn';
  collapseAllBtn.title = 'Collapse Folders in Explorer';
  collapseAllBtn.innerHTML = codicon('collapse-all');
  collapseAllBtn.onclick = () => {
    if (state.workspace) {
      state.expandedDirs = new Set([state.workspace.path]);
      renderSidebar();
    }
  };
  headerActions.appendChild(collapseAllBtn);

  container.innerHTML = '';

  // 1. OPEN EDITORS
  const allOpenTabs = state.groups.flatMap((g) => g.tabs.map((t) => ({ group: g, tab: t })));
  const openSec = document.createElement('div');
  openSec.className = 'pane-section' + (state.explorerCollapsed.openEditors ? ' collapsed' : '');
  openSec.innerHTML = `
    <div class="pane-header">
      <div class="pane-header-left">
        ${codicon(state.explorerCollapsed.openEditors ? 'chevron-right' : 'chevron-down')}
        <span>OPEN EDITORS (${allOpenTabs.length})</span>
      </div>
    </div>
    <div class="pane-body"></div>
  `;
  openSec.querySelector('.pane-header').onclick = () => {
    state.explorerCollapsed.openEditors = !state.explorerCollapsed.openEditors;
    renderSidebar();
  };
  const openBody = openSec.querySelector('.pane-body');
  openBody.style.maxHeight = '140px';
  for (const { group, tab } of allOpenTabs) {
    const dirty = tab.kind === 'file' && isFileDirty(tab.path);
    const row = document.createElement('div');
    row.className = 'tree-row' + (group.id === state.activeGroupId && tab.id === group.activeTabId ? ' selected' : '');
    row.style.paddingLeft = '16px';
    row.innerHTML = `
      ${tab.kind === 'file' ? fileIcon(tab.title) : codicon(tab.icon || 'file')}
      <span class="label">${escapeHtml(tab.title)}</span>
      <span class="row-actions">
        <button class="icon-btn" title="Close">${codicon('close')}</button>
      </span>
      ${dirty ? '<span class="dirty-dot"></span>' : ''}
    `;
    row.onclick = () => activateTab(group.id, tab.id);
    row.querySelector('.row-actions button').onclick = (e) => {
      e.stopPropagation();
      closeTab(group.id, tab.id);
    };
    openBody.appendChild(row);
  }
  container.appendChild(openSec);

  // 2. WORKSPACE FOLDER TREE
  const wsSec = document.createElement('div');
  wsSec.className = 'pane-section flex-grow' + (state.explorerCollapsed.files ? ' collapsed' : '');
  const wsLabel = state.workspace ? state.workspace.name.toUpperCase() : 'NO FOLDER OPENED';
  wsSec.innerHTML = `
    <div class="pane-header">
      <div class="pane-header-left">
        ${codicon(state.explorerCollapsed.files ? 'chevron-right' : 'chevron-down')}
        <span>${escapeHtml(wsLabel)}</span>
      </div>
      <div class="pane-header-actions">
        ${state.workspace ? `
          <button class="icon-btn" data-act="new-file" title="New File...">${codicon('new-file')}</button>
          <button class="icon-btn" data-act="new-folder" title="New Folder...">${codicon('new-folder')}</button>
          <button class="icon-btn" data-act="refresh" title="Refresh Explorer">${codicon('refresh')}</button>
        ` : ''}
      </div>
    </div>
    <div class="pane-body" id="explorer-tree-body"></div>
  `;
  wsSec.querySelector('.pane-header').onclick = (e) => {
    if (e.target.closest('button')) return;
    state.explorerCollapsed.files = !state.explorerCollapsed.files;
    renderSidebar();
  };
  wsSec.querySelector('[data-act="new-file"]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    promptCreateEntry(getTargetDirForCreate(), false);
  });
  wsSec.querySelector('[data-act="new-folder"]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    promptCreateEntry(getTargetDirForCreate(), true);
  });
  wsSec.querySelector('[data-act="refresh"]')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!state.workspace) return;
    for (const dir of state.expandedDirs) await refreshDir(dir);
    await refreshAllFiles();
    await refreshGit();
    renderSidebar();
  });

  const treeBody = wsSec.querySelector('#explorer-tree-body');
  if (!state.workspace) {
    treeBody.innerHTML = `
      <div class="empty-state">
        <div>You have not yet opened a folder.</div>
        <button class="primary-btn" id="exp-open-folder">Open Folder</button>
        <div style="margin-top:12px;">Or open a recent workspace from the Welcome tab.</div>
      </div>
    `;
    treeBody.querySelector('#exp-open-folder').onclick = () => runCommand('file.openFolder');
  } else {
    const gitMap = getGitStatusMap();
    const renderLevel = (dirPath, depth) => {
      const entries = state.dirCache.get(dirPath) || [];
      for (const item of entries) {
        const isExpanded = state.expandedDirs.has(item.path);
        const status = gitMap.get(item.path.toLowerCase()) || '';
        const row = document.createElement('div');
        row.className = 'tree-row' + (state.selectedTreePath === item.path ? ' selected' : '');
        row.style.paddingLeft = `${8 + depth * 12}px`;
        row.dataset.path = item.path;
        row.innerHTML = `
          ${item.isDirectory
            ? codicon(isExpanded ? 'chevron-down' : 'chevron-right', 'chevron')
            : '<span style="width:16px;flex-shrink:0;"></span>'}
          ${fileIcon(item.name, item.isDirectory, isExpanded)}
          <span class="label ${status ? 'git-' + status : ''}">${escapeHtml(item.name)}</span>
          ${status ? `<span class="git-letter git-${status}">${status}</span>` : ''}
        `;
        row.onclick = async () => {
          state.selectedTreePath = item.path;
          if (item.isDirectory) {
            if (state.expandedDirs.has(item.path)) {
              state.expandedDirs.delete(item.path);
            } else {
              state.expandedDirs.add(item.path);
              await refreshDir(item.path);
            }
            renderSidebar();
          } else {
            openFileInEditor(item.path);
          }
        };
        row.oncontextmenu = (e) => {
          e.preventDefault();
          e.stopPropagation();
          state.selectedTreePath = item.path;
          showContextMenu([
            ...(item.isDirectory ? [
              { label: 'New File...', action: () => promptCreateEntry(item.path, false) },
              { label: 'New Folder...', action: () => promptCreateEntry(item.path, true) },
              { sep: true },
            ] : [
              { label: 'Open', action: () => openFileInEditor(item.path) },
              { label: 'Open to the Side', action: () => openFileInEditor(item.path, { splitRight: true }) },
              { sep: true },
            ]),
            { label: 'Reveal in File Explorer', action: () => api.revealInExplorer(item.path) },
            { sep: true },
            { label: 'Copy Path', action: () => { api.clipboardWrite(item.path); notify('Copied path to clipboard'); } },
            { label: 'Copy Relative Path', action: () => { api.clipboardWrite(relativeToWorkspace(item.path)); notify('Copied relative path'); } },
            { sep: true },
            { label: 'Rename...', accel: 'F2', action: () => promptRenameEntry(item.path) },
            { label: 'Delete', accel: 'Del', action: () => promptDeleteEntry(item.path) },
          ], e.clientX, e.clientY);
        };
        treeBody.appendChild(row);
        if (item.isDirectory && isExpanded) renderLevel(item.path, depth + 1);
      }
    };
    renderLevel(state.workspace.path, 0);
  }
  container.appendChild(wsSec);

  // 3. OUTLINE
  const outSec = document.createElement('div');
  outSec.className = 'pane-section' + (state.explorerCollapsed.outline ? ' collapsed' : '');
  outSec.innerHTML = `
    <div class="pane-header">
      <div class="pane-header-left">
        ${codicon(state.explorerCollapsed.outline ? 'chevron-right' : 'chevron-down')}
        <span>OUTLINE</span>
      </div>
    </div>
    <div class="pane-body" style="max-height:170px;"></div>
  `;
  outSec.querySelector('.pane-header').onclick = () => {
    state.explorerCollapsed.outline = !state.explorerCollapsed.outline;
    renderSidebar();
  };
  const outBody = outSec.querySelector('.pane-body');
  const activeTab = getActiveTab();
  if (activeTab?.kind === 'file' && state.models.has(activeTab.path)) {
    const entry = state.models.get(activeTab.path);
    const syms = extractSymbols(entry.model.getValue(), entry.language);
    if (!syms.length) {
      outBody.innerHTML = '<div class="empty-state" style="padding:8px 16px;">No symbols found in active editor.</div>';
    } else {
      for (const sym of syms) {
        const row = document.createElement('div');
        row.className = 'tree-row';
        row.style.paddingLeft = `${14 + sym.level * 12}px`;
        row.innerHTML = `${codicon(symbolIcon(sym.kind))}<span class="label">${escapeHtml(sym.name)}</span><span class="dir-hint">:${sym.line}</span>`;
        row.onclick = () => jumpToLocation(activeTab.path, sym.line, sym.column);
        outBody.appendChild(row);
      }
    }
  } else {
    outBody.innerHTML = '<div class="empty-state" style="padding:8px 16px;">Open a text file to view its outline.</div>';
  }
  container.appendChild(outSec);

  // 4. TIMELINE (Real Git file log!)
  const tlSec = document.createElement('div');
  tlSec.className = 'pane-section' + (state.explorerCollapsed.timeline ? ' collapsed' : '');
  tlSec.innerHTML = `
    <div class="pane-header">
      <div class="pane-header-left">
        ${codicon(state.explorerCollapsed.timeline ? 'chevron-right' : 'chevron-down')}
        <span>TIMELINE</span>
      </div>
    </div>
    <div class="pane-body" style="max-height:150px;"></div>
  `;
  tlSec.querySelector('.pane-header').onclick = () => {
    state.explorerCollapsed.timeline = !state.explorerCollapsed.timeline;
    if (!state.explorerCollapsed.timeline) refreshTimeline();
    renderSidebar();
  };
  const tlBody = tlSec.querySelector('.pane-body');
  if (!state.git.isRepo) {
    tlBody.innerHTML = '<div class="empty-state" style="padding:8px 16px;">Git history unavailable (not a repository).</div>';
  } else if (!state.timelineCommits.length) {
    tlBody.innerHTML = '<div class="empty-state" style="padding:8px 16px;">No commits yet for active file.</div>';
  } else {
    for (const c of state.timelineCommits) {
      const row = document.createElement('div');
      row.className = 'tree-row';
      row.style.paddingLeft = '14px';
      row.title = `${c.shortHash} • ${c.author} • ${c.relativeDate}\n${c.subject}`;
      row.innerHTML = `${codicon('git-commit')}<span class="label">${escapeHtml(c.subject)}</span><span class="dir-hint">${escapeHtml(c.relativeDate)}</span>`;
      row.onclick = async () => {
        const t = getActiveTab();
        if (t?.kind !== 'file') return;
        const diff = await api.gitShowCommitFile(state.git.repoRoot, c.hash, t.path);
        openDiffTab(`${basename(t.path)} (${c.shortHash})`, diff.original, diff.modified, languageFromPath(t.path));
      };
      tlBody.appendChild(row);
    }
  }
  container.appendChild(tlSec);
}

function getTargetDirForCreate() {
  if (!state.workspace) return null;
  if (state.selectedTreePath) {
    const entries = [...state.dirCache.values()].flat();
    const match = entries.find((e) => e.path === state.selectedTreePath);
    if (match?.isDirectory) return match.path;
    return dirname(state.selectedTreePath);
  }
  return state.workspace.path;
}

async function promptCreateEntry(baseDir, isFolder) {
  if (!baseDir) return;
  const name = await openInputModal({
    title: isFolder ? 'New Folder' : 'New File',
    description: `Create inside: ${relativeToWorkspace(baseDir) || basename(baseDir)}`,
    placeholder: isFolder ? 'folder-name' : 'filename.js',
    confirmLabel: 'Create',
  });
  if (!name || !name.trim()) return;
  const cleanName = name.trim().replace(/[\\/]+$/, '');
  const full = `${baseDir.replace(/[\\/]+$/, '')}\\${cleanName}`;
  try {
    if (isFolder) {
      await api.createFolder(full);
      state.expandedDirs.add(baseDir);
      state.expandedDirs.add(full);
    } else {
      await api.createFile(full, '');
      state.expandedDirs.add(baseDir);
    }
    await refreshDir(baseDir);
    if (isFolder) await refreshDir(full);
    await refreshAllFiles();
    await refreshGit();
    renderSidebar();
    if (!isFolder) openFileInEditor(full);
  } catch (err) {
    notify(err.message, 'error');
  }
}

async function promptRenameEntry(oldPath) {
  const curName = basename(oldPath);
  const next = await openInputModal({
    title: 'Rename',
    description: `Rename "${curName}"`,
    value: curName,
    confirmLabel: 'Rename',
  });
  if (!next || !next.trim() || next.trim() === curName) return;
  const newPath = `${dirname(oldPath)}\\${next.trim()}`;
  try {
    await api.renamePath(oldPath, newPath);
    // Update open tabs/models if renamed file was open
    if (state.models.has(oldPath)) {
      const m = state.models.get(oldPath);
      state.models.delete(oldPath);
      state.models.set(newPath, m);
    }
    for (const g of state.groups) {
      for (const t of g.tabs) {
        if (t.path === oldPath) {
          t.path = newPath;
          t.title = basename(newPath);
        }
      }
    }
    await refreshDir(dirname(oldPath));
    await refreshAllFiles();
    await refreshGit();
    renderAllEditorGroups();
    renderSidebar();
  } catch (err) {
    notify(err.message, 'error');
  }
}

async function promptDeleteEntry(targetPath) {
  const resp = await api.confirmDialog({
    type: 'warning',
    title: 'Confirm Delete',
    message: `Delete "${basename(targetPath)}"?`,
    detail: 'This removes the file or folder permanently from disk.',
    buttons: ['Delete', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
  });
  if (resp !== 0) return;
  try {
    await api.deletePath(targetPath);
    await refreshDir(dirname(targetPath));
    await refreshAllFiles();
    await refreshGit();
    renderSidebar();
    notify(`Deleted ${basename(targetPath)}`);
  } catch (err) {
    notify(err.message, 'error');
  }
}

// ---------- Search View ----------
function renderSearch(container, headerActions) {
  const clearBtn = document.createElement('button');
  clearBtn.className = 'icon-btn';
  clearBtn.title = 'Clear Search Results';
  clearBtn.innerHTML = codicon('clear-all');
  clearBtn.onclick = () => {
    state.searchState.query = '';
    state.searchState.results = [];
    state.searchState.totalMatches = 0;
    state.searchState.totalFiles = 0;
    renderSidebar();
  };
  headerActions.appendChild(clearBtn);

  const s = state.searchState;
  container.innerHTML = `
    <div class="search-box">
      <div class="search-input-row">
        <button class="icon-btn" id="sr-toggle-replace" title="Toggle Replace" style="width:20px;">${codicon(s.showReplace ? 'chevron-down' : 'chevron-right')}</button>
        <input id="sr-query" type="text" placeholder="Search" value="${escapeHtml(s.query)}" />
        <button class="toggle-chip ${s.caseSensitive ? 'active' : ''}" id="sr-case" title="Match Case">Aa</button>
        <button class="toggle-chip ${s.wholeWord ? 'active' : ''}" id="sr-word" title="Match Whole Word">ab</button>
        <button class="toggle-chip ${s.isRegex ? 'active' : ''}" id="sr-regex" title="Use Regular Expression">.*</button>
      </div>
      ${s.showReplace ? `
        <div class="search-input-row" style="padding-left:20px;">
          <input id="sr-replace" type="text" placeholder="Replace" value="${escapeHtml(s.replace)}" />
          <button class="icon-btn" id="sr-replace-all" title="Replace All">${codicon('replace-all')}</button>
        </div>
      ` : ''}
      <div style="display:flex;justify-content:flex-end;">
        <button class="icon-btn" id="sr-toggle-filters" title="Toggle Search Details" style="width:auto;padding:0 4px;font-size:11px;">${codicon('ellipsis')}</button>
      </div>
      ${s.showFilters ? `
        <div class="search-input-row"><input id="sr-include" type="text" placeholder="files to include (e.g. *.js, src/**)" value="${escapeHtml(s.includeGlob)}" /></div>
        <div class="search-input-row"><input id="sr-exclude" type="text" placeholder="files to exclude (e.g. *.min.js)" value="${escapeHtml(s.excludeGlob)}" /></div>
      ` : ''}
    </div>
    <div class="search-summary" id="sr-summary"></div>
    <div class="pane-body" id="sr-results"></div>
  `;

  const triggerSearch = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => executeSearch(), 220);
  };

  container.querySelector('#sr-query').addEventListener('input', (e) => {
    s.query = e.target.value;
    triggerSearch();
  });
  container.querySelector('#sr-query').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') executeSearch();
  });
  container.querySelector('#sr-toggle-replace').onclick = () => { s.showReplace = !s.showReplace; renderSidebar(); };
  container.querySelector('#sr-toggle-filters').onclick = () => { s.showFilters = !s.showFilters; renderSidebar(); };
  container.querySelector('#sr-case').onclick = () => { s.caseSensitive = !s.caseSensitive; renderSidebar(); executeSearch(); };
  container.querySelector('#sr-word').onclick = () => { s.wholeWord = !s.wholeWord; renderSidebar(); executeSearch(); };
  container.querySelector('#sr-regex').onclick = () => { s.isRegex = !s.isRegex; renderSidebar(); executeSearch(); };
  container.querySelector('#sr-replace')?.addEventListener('input', (e) => { s.replace = e.target.value; });
  container.querySelector('#sr-include')?.addEventListener('input', (e) => { s.includeGlob = e.target.value; triggerSearch(); });
  container.querySelector('#sr-exclude')?.addEventListener('input', (e) => { s.excludeGlob = e.target.value; triggerSearch(); });
  container.querySelector('#sr-replace-all')?.addEventListener('click', async () => {
    if (!state.workspace || !s.query) return;
    const resp = await api.confirmDialog({
      type: 'question',
      title: 'Replace All',
      message: `Replace ${s.totalMatches} occurrences across ${s.totalFiles} files?`,
      buttons: ['Replace All', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
    });
    if (resp !== 0) return;
    const res = await api.replaceWorkspace(state.workspace.path, {
      query: s.query, replacement: s.replace, caseSensitive: s.caseSensitive,
      wholeWord: s.wholeWord, isRegex: s.isRegex, includeGlob: s.includeGlob, excludeGlob: s.excludeGlob,
    });
    notify(`Replaced ${res.replacedCount} occurrences in ${res.filesChanged.length} file(s).`);
    // Reload modified open models
    for (const changedPath of res.filesChanged) {
      if (state.models.has(changedPath)) {
        const fresh = await api.readFile(changedPath);
        if (fresh.kind === 'text') {
          const entry = state.models.get(changedPath);
          entry.model.setValue(fresh.content);
          entry.diskContent = fresh.content;
          entry.dirty = false;
        }
      }
    }
    executeSearch();
    renderAllEditorGroups();
  });

  renderSearchResults();
}

async function executeSearch() {
  const s = state.searchState;
  if (!state.workspace || !s.query) {
    s.results = [];
    s.totalMatches = 0;
    s.totalFiles = 0;
    s.error = null;
    renderSearchResults();
    return;
  }
  const res = await api.searchWorkspace(state.workspace.path, {
    query: s.query,
    caseSensitive: s.caseSensitive,
    wholeWord: s.wholeWord,
    isRegex: s.isRegex,
    includeGlob: s.includeGlob,
    excludeGlob: s.excludeGlob,
  });
  s.results = res.results || [];
  s.totalMatches = res.totalMatches || 0;
  s.totalFiles = res.totalFiles || 0;
  s.truncated = Boolean(res.truncated);
  s.error = res.error || null;
  renderSearchResults();
}

function renderSearchResults() {
  const summary = document.getElementById('sr-summary');
  const resultsEl = document.getElementById('sr-results');
  if (!summary || !resultsEl) return;
  const s = state.searchState;
  if (!state.workspace) {
    summary.textContent = 'Open a folder to search across files.';
    resultsEl.innerHTML = '';
    return;
  }
  if (s.error) {
    summary.innerHTML = `<span style="color:var(--error-fg)">${escapeHtml(s.error)}</span>`;
    resultsEl.innerHTML = '';
    return;
  }
  if (!s.query) {
    summary.textContent = '';
    resultsEl.innerHTML = '';
    return;
  }
  summary.textContent = `${s.totalMatches}${s.truncated ? '+' : ''} results in ${s.totalFiles} files`;
  resultsEl.innerHTML = '';

  for (const file of s.results) {
    const header = document.createElement('div');
    header.className = 'tree-row';
    header.style.paddingLeft = '10px';
    header.innerHTML = `
      ${fileIcon(file.name)}
      <span class="label">${escapeHtml(file.name)}</span>
      <span class="dir-hint">${escapeHtml(dirname(file.relativePath))}</span>
      <span class="scm-count">${file.matches.length}</span>
    `;
    header.onclick = () => openFileInEditor(file.path);
    resultsEl.appendChild(header);

    for (const m of file.matches.slice(0, 60)) {
      const row = document.createElement('div');
      row.className = 'search-match-row';
      const relCol = m.column - 1 - (m.previewOffset || 0);
      const before = m.preview.slice(0, Math.max(0, relCol));
      const hit = m.preview.slice(Math.max(0, relCol), Math.max(0, relCol) + m.length);
      const after = m.preview.slice(Math.max(0, relCol) + m.length);
      row.innerHTML = `<span style="opacity:0.5;margin-right:6px;">${m.line}</span>${escapeHtml(before)}<span class="search-match-hl">${escapeHtml(hit)}</span>${escapeHtml(after)}`;
      row.onclick = () => jumpToLocation(file.path, m.line, m.column);
      resultsEl.appendChild(row);
    }
  }
}

// ---------- Source Control View ----------
async function refreshGit() {
  if (!state.workspace) {
    state.git = { isRepo: false, staged: [], unstaged: [], untracked: [], conflicts: [], totalChanges: 0, branch: '' };
  } else {
    state.git = await api.gitStatus(state.workspace.path);
  }
  renderActivityBar();
  updateStatusBar();
  if (state.activeActivity === 'scm') renderSidebar();
  if (!state.explorerCollapsed.timeline) await refreshTimeline();
}

async function refreshTimeline() {
  const activeTab = getActiveTab();
  if (!state.git.isRepo || activeTab?.kind !== 'file') {
    state.timelineCommits = [];
    return;
  }
  const res = await api.gitFileLog(state.git.repoRoot, activeTab.path);
  state.timelineCommits = res.commits || [];
}

function renderScm(container, headerActions) {
  const refreshBtn = document.createElement('button');
  refreshBtn.className = 'icon-btn';
  refreshBtn.title = 'Refresh Git Status';
  refreshBtn.innerHTML = codicon('refresh');
  refreshBtn.onclick = () => refreshGit();
  headerActions.appendChild(refreshBtn);

  container.innerHTML = '';
  if (!state.workspace) {
    container.innerHTML = '<div class="empty-state">Open a folder to use Source Control.</div>';
    return;
  }
  if (!state.git.isRepo) {
    container.innerHTML = `
      <div class="empty-state">
        <div>The folder currently open doesn't have a Git repository.</div>
        <button class="primary-btn" id="scm-init-btn">Initialize Repository</button>
      </div>
    `;
    container.querySelector('#scm-init-btn').onclick = async () => {
      const res = await api.gitInit(state.workspace.path);
      if (res.ok) {
        notify('Initialized Git repository');
        logOutput('Git', `git init in ${state.workspace.path}`, 'info');
        await refreshGit();
      } else {
        notify(res.stderr || 'git init failed', 'error');
      }
    };
    return;
  }

  const box = document.createElement('div');
  box.className = 'scm-commit-box';
  box.innerHTML = `
    <textarea id="scm-msg" class="scm-commit-input" placeholder="Message (Ctrl+Enter to commit on '${escapeHtml(state.git.branch)}')">${escapeHtml(state.gitCommitMsg)}</textarea>
    <div class="scm-btn-row">
      <button class="primary-btn" id="scm-commit-btn">${codicon('check')} Commit</button>
      ${state.git.hasRemote ? `
        <button class="secondary-btn" id="scm-pull" title="Pull">${codicon('arrow-down')}</button>
        <button class="secondary-btn" id="scm-push" title="Push">${codicon('arrow-up')}</button>
      ` : ''}
    </div>
  `;
  const msgEl = box.querySelector('#scm-msg');
  msgEl.addEventListener('input', (e) => { state.gitCommitMsg = e.target.value; });
  const doCommit = async () => {
    const msg = state.gitCommitMsg.trim();
    if (!msg) return notify('Enter a commit message first.', 'warning');
    if (state.git.staged.length === 0 && (state.git.unstaged.length > 0 || state.git.untracked.length > 0)) {
      await api.gitStage(state.git.repoRoot, null);
    }
    const res = await api.gitCommit(state.git.repoRoot, msg);
    logOutput('Git', res.stdout || res.stderr || 'commit', res.ok ? 'info' : 'error');
    if (res.ok) {
      state.gitCommitMsg = '';
      notify('Committed changes successfully.');
      await refreshGit();
    } else {
      notify(res.stderr || res.stdout || 'Commit failed', 'error');
    }
  };
  box.querySelector('#scm-commit-btn').onclick = doCommit;
  msgEl.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key === 'Enter') doCommit();
  });
  box.querySelector('#scm-pull')?.addEventListener('click', async () => {
    const res = await api.gitPull(state.git.repoRoot);
    logOutput('Git', res.stdout || res.stderr, res.ok ? 'info' : 'error');
    notify(res.ok ? 'Git pull complete' : (res.stderr || 'Pull failed'), res.ok ? 'info' : 'error');
    await refreshGit();
  });
  box.querySelector('#scm-push')?.addEventListener('click', async () => {
    const res = await api.gitPush(state.git.repoRoot);
    logOutput('Git', res.stdout || res.stderr, res.ok ? 'info' : 'error');
    notify(res.ok ? 'Git push complete' : (res.stderr || 'Push failed'), res.ok ? 'info' : 'error');
    await refreshGit();
  });
  container.appendChild(box);

  const list = document.createElement('div');
  list.className = 'pane-body';

  const renderGroup = (title, files, mode) => {
    if (!files.length) return;
    const hdr = document.createElement('div');
    hdr.className = 'scm-group-header';
    hdr.innerHTML = `
      <span>${title}<span class="scm-count">${files.length}</span></span>
      <span style="display:flex;gap:2px;">
        ${mode === 'staged'
          ? `<button class="icon-btn" data-all="unstage" title="Unstage All Changes">${codicon('remove')}</button>`
          : `<button class="icon-btn" data-all="stage" title="Stage All Changes">${codicon('add')}</button>`}
      </span>
    `;
    hdr.querySelector('[data-all="stage"]')?.addEventListener('click', async () => {
      await api.gitStage(state.git.repoRoot, files.map((f) => f.path));
      await refreshGit();
    });
    hdr.querySelector('[data-all="unstage"]')?.addEventListener('click', async () => {
      await api.gitUnstage(state.git.repoRoot, files.map((f) => f.path));
      await refreshGit();
    });
    list.appendChild(hdr);

    for (const f of files) {
      const row = document.createElement('div');
      row.className = 'tree-row';
      row.style.paddingLeft = '12px';
      row.innerHTML = `
        ${fileIcon(basename(f.path))}
        <span class="label git-${f.status}">${escapeHtml(basename(f.path))}</span>
        <span class="dir-hint">${escapeHtml(dirname(f.relativePath))}</span>
        <span class="row-actions">
          ${mode !== 'staged' ? `<button class="icon-btn" data-a="discard" title="Discard Changes">${codicon('discard')}</button>` : ''}
          ${mode === 'staged'
            ? `<button class="icon-btn" data-a="unstage" title="Unstage">${codicon('remove')}</button>`
            : `<button class="icon-btn" data-a="stage" title="Stage">${codicon('add')}</button>`}
        </span>
        <span class="git-letter git-${f.status}">${f.status}</span>
      `;
      row.onclick = async () => {
        const diff = await api.gitDiffContents(state.git.repoRoot, f.path, mode === 'staged');
        openDiffTab(`${basename(f.path)} (${mode === 'staged' ? 'Index' : 'Working Tree'})`, diff.original, diff.modified, languageFromPath(f.path));
      };
      row.querySelector('[data-a="stage"]')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        await api.gitStage(state.git.repoRoot, [f.path]);
        await refreshGit();
      });
      row.querySelector('[data-a="unstage"]')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        await api.gitUnstage(state.git.repoRoot, [f.path]);
        await refreshGit();
      });
      row.querySelector('[data-a="discard"]')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        const resp = await api.confirmDialog({
          type: 'warning', title: 'Discard Changes',
          message: `Discard changes to "${basename(f.path)}"?`,
          buttons: ['Discard', 'Cancel'], defaultId: 1, cancelId: 1,
        });
        if (resp !== 0) return;
        await api.gitDiscard(state.git.repoRoot, f.path, f.status === 'U');
        await refreshGit();
      });
      list.appendChild(row);
    }
  };

  renderGroup('Staged Changes', state.git.staged || [], 'staged');
  renderGroup('Changes', [...(state.git.unstaged || []), ...(state.git.untracked || [])], 'unstaged');
  if (!state.git.totalChanges) {
    list.innerHTML = '<div class="empty-state">Working tree clean. No pending changes.</div>';
  }
  container.appendChild(list);
}

// ---------- Run & Debug View ----------
async function refreshRunScripts() {
  if (!state.workspace) {
    state.scripts = [];
    return;
  }
  const res = await api.listScripts(state.workspace.path);
  state.scripts = res.scripts || [];
  if (state.activeActivity === 'run') renderSidebar();
}

function renderRunView(container) {
  const activeTab = getActiveTab();
  const activeFile = activeTab?.kind === 'file' ? activeTab.path : null;
  container.innerHTML = `
    <div style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;">
      <button class="primary-btn" id="run-active-file" style="margin-top:0;">${codicon('play')} Run Active File</button>
      <div style="font-size:11.5px;color:var(--fg-muted);">
        ${activeFile ? `Active: <strong>${escapeHtml(basename(activeFile))}</strong>` : 'Open a .js, .ts, .py, .ps1, .bat, or .html file to run it.'}
      </div>
    </div>
    <div class="pane-section flex-grow">
      <div class="pane-header"><div class="pane-header-left">${codicon('chevron-down')}<span>NPM SCRIPTS</span></div></div>
      <div class="pane-body" id="run-scripts-list"></div>
    </div>
  `;
  container.querySelector('#run-active-file').onclick = () => runCommand('run.activeFile');
  const list = container.querySelector('#run-scripts-list');
  if (!state.scripts.length) {
    list.innerHTML = '<div class="empty-state" style="padding:10px 14px;">No package.json scripts found in this workspace.</div>';
  } else {
    for (const sc of state.scripts) {
      const row = document.createElement('div');
      row.className = 'tree-row';
      row.style.paddingLeft = '12px';
      row.title = sc.command;
      row.innerHTML = `${codicon('play')}<span class="label">${escapeHtml(sc.name)}</span><span class="dir-hint">${escapeHtml(sc.command)}</span>`;
      row.onclick = () => sendCommandToTerminal(sc.runCommand);
      list.appendChild(row);
    }
  }
}

// ---------- Extensions & Features View ----------
async function loadLocalExtensions() {
  state.localExtensions = await api.listLocalExtensions();
  if (state.activeActivity === 'extensions') renderSidebar();
}

function renderExtensionsView(container) {
  const body = document.createElement('div');
  body.className = 'pane-body';
  body.innerHTML = `
    <div class="scm-group-header" style="padding-top:8px;">BUILT-IN THEMES & LAYOUT</div>
    <div class="ext-card">
      <div class="ext-card-title"><span>Color Themes (6)</span><button class="secondary-btn" id="ext-pick-theme">Switch</button></div>
      <div class="ext-card-desc">Dark Modern, Dark 2026, Dark+, Light Modern, High Contrast Dark & Light — extracted from VS Code 1.151.1.</div>
    </div>
    <div class="ext-card">
      <div class="ext-card-title"><span>2026 Floating Cards Mode</span><button class="secondary-btn" id="ext-toggle-float">${state.settings['workbench.modernFloatingUI'] ? 'Disable' : 'Enable'}</button></div>
      <div class="ext-card-desc">Rounded floating workbench panels with 4px gutter spacing inspired by VS Code 1.151.1 modernUI.</div>
    </div>
    <div class="scm-group-header" style="padding-top:10px;">
      <span>LOCAL ~/.vscode/extensions (READ-ONLY)</span>
    </div>
    <div id="local-ext-list"></div>
  `;
  container.innerHTML = '';
  container.appendChild(body);
  body.querySelector('#ext-pick-theme').onclick = () => runCommand('theme.pick');
  body.querySelector('#ext-toggle-float').onclick = () => runCommand('theme.toggleModernUI');

  const extList = body.querySelector('#local-ext-list');
  if (!state.localExtensions) {
    extList.innerHTML = '<div class="empty-state" style="padding:10px 14px;">Scanning local extensions...</div>';
    loadLocalExtensions();
  } else if (!state.localExtensions.extensions.length) {
    extList.innerHTML = '<div class="empty-state" style="padding:10px 14px;">No local VS Code extensions detected.</div>';
  } else {
    for (const ext of state.localExtensions.extensions.slice(0, 60)) {
      const card = document.createElement('div');
      card.className = 'ext-card';
      card.innerHTML = `
        <div class="ext-card-title"><span>${escapeHtml(ext.name)}</span><span style="font-size:10.5px;color:var(--fg-muted);">v${escapeHtml(ext.version)}</span></div>
        <div class="ext-card-desc">${escapeHtml(ext.description)}</div>
        <div class="ext-card-meta"><span>${escapeHtml(ext.publisher)}</span><span>Installed locally</span></div>
      `;
      extList.appendChild(card);
    }
  }
}

// ==================== EDITOR GROUPS, TABS & MONACO ====================
function ensureGroupDom(group) {
  if (group.el) return group.el;
  const el = document.createElement('div');
  el.className = 'editor-group';
  el.dataset.groupId = String(group.id);
  el.innerHTML = `
    <div class="tabs-bar">
      <div class="tabs-scroll"></div>
      <div class="tabs-actions"></div>
    </div>
    <div class="breadcrumbs"></div>
    <div class="editor-host">
      <div class="monaco-mount hidden"></div>
      <div class="diff-mount monaco-mount hidden"></div>
      <div class="special-slot hidden" style="position:absolute;inset:0;"></div>
    </div>
  `;
  el.addEventListener('mousedown', () => {
    if (state.activeGroupId !== group.id) {
      state.activeGroupId = group.id;
      updateStatusBar();
      updateCommandCenter();
    }
  });
  group.el = el;
  group.tabsScrollEl = el.querySelector('.tabs-scroll');
  group.tabsActionsEl = el.querySelector('.tabs-actions');
  group.breadcrumbsEl = el.querySelector('.breadcrumbs');
  group.monacoMountEl = el.querySelector('.monaco-mount');
  group.diffMountEl = el.querySelector('.diff-mount');
  group.specialSlotEl = el.querySelector('.special-slot');

  // Create Monaco editor instance for this group
  const theme = getThemeById(state.settings['workbench.colorTheme']);
  group.editor = monaco.editor.create(group.monacoMountEl, {
    theme: theme.monacoId,
    automaticLayout: true,
    fontSize: Number(state.settings['editor.fontSize'] || 14),
    fontFamily: state.settings['editor.fontFamily'] || "'Cascadia Code', Consolas, monospace",
    fontLigatures: Boolean(state.settings['editor.fontLigatures']),
    wordWrap: state.settings['editor.wordWrap'] || 'off',
    minimap: { enabled: state.settings['editor.minimap.enabled'] !== false },
    lineNumbers: state.settings['editor.lineNumbers'] || 'on',
    stickyScroll: { enabled: state.settings['editor.stickyScroll.enabled'] !== false },
    bracketPairColorization: { enabled: state.settings['editor.bracketPairColorization.enabled'] !== false },
    renderWhitespace: state.settings['editor.renderWhitespace'] || 'selection',
    smoothScrolling: Boolean(state.settings['editor.smoothScrolling']),
    scrollBeyondLastLine: false,
    padding: { top: 6 },
    glyphMargin: true,
  });

  group.editor.onDidChangeCursorPosition((e) => {
    if (state.activeGroupId === group.id) {
      state.cursorLine = e.position.lineNumber;
      state.cursorCol = e.position.column;
      updateStatusBar();
    }
  });
  group.editor.onDidChangeCursorSelection(() => {
    if (state.activeGroupId === group.id) {
      const sel = group.editor.getSelection();
      const model = group.editor.getModel();
      if (sel && model && !sel.isEmpty()) {
        state.selectionCount = model.getValueInRange(sel).length;
      } else {
        state.selectionCount = 0;
      }
      updateStatusBar();
    }
  });
  group.editor.onDidFocusEditorText(() => {
    state.activeGroupId = group.id;
    updateStatusBar();
  });

  return el;
}

function renderAllEditorGroups() {
  const region = document.getElementById('editor-region');
  for (const g of state.groups) {
    const el = ensureGroupDom(g);
    if (!el.parentElement) region.appendChild(el);
    renderGroupTabs(g);
    renderActiveEditorView(g);
  }
  // Remove stale DOM nodes if split was closed
  for (const child of [...region.children]) {
    const gid = Number(child.dataset.groupId);
    if (!state.groups.some((g) => g.id === gid)) child.remove();
  }
  layoutAll();
  updateCommandCenter();
  updateStatusBar();
}

function renderGroupTabs(group) {
  const scroll = group.tabsScrollEl;
  scroll.innerHTML = '';

  for (const tab of group.tabs) {
    const isActive = tab.id === group.activeTabId;
    const dirty = tab.kind === 'file' && isFileDirty(tab.path);
    const el = document.createElement('div');
    el.className = 'editor-tab' + (isActive ? ' active' : '') + (dirty ? ' dirty' : '') + (tab.pinned ? ' pinned' : '');
    el.draggable = true;
    el.title = tab.path || tab.title;
    el.innerHTML = `
      ${tab.kind === 'file' ? fileIcon(tab.title) : codicon(tab.icon || 'file')}
      <span class="tab-label">${escapeHtml(tab.title)}</span>
      <span class="tab-close" title="Close (Ctrl+W)">
        ${dirty ? '<span class="dirty-dot"></span>' : ''}
        ${codicon('close')}
      </span>
    `;
    el.onclick = (e) => {
      if (e.target.closest('.tab-close')) {
        closeTab(group.id, tab.id);
      } else {
        activateTab(group.id, tab.id);
      }
    };
    el.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        closeTab(group.id, tab.id);
      }
    });
    el.oncontextmenu = (e) => {
      e.preventDefault();
      showContextMenu([
        { label: 'Close', accel: 'Ctrl+W', action: () => closeTab(group.id, tab.id) },
        { label: 'Close Others', action: () => closeOtherTabs(group.id, tab.id) },
        { label: 'Close All', action: () => closeAllTabs(group.id) },
        { sep: true },
        { label: tab.pinned ? 'Unpin Tab' : 'Pin Tab', action: () => { tab.pinned = !tab.pinned; renderGroupTabs(group); } },
        { label: 'Split Editor Right', action: () => splitEditorRight(tab) },
        ...(tab.kind === 'file' && tab.path && !tab.untitled ? [
          { sep: true },
          { label: 'Copy Path', action: () => { api.clipboardWrite(tab.path); notify('Copied path'); } },
          { label: 'Reveal in File Explorer', action: () => api.revealInExplorer(tab.path) },
        ] : []),
      ], e.clientX, e.clientY);
    };
    // Drag-to-reorder tabs
    el.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', JSON.stringify({ groupId: group.id, tabId: tab.id }));
    });
    el.addEventListener('dragover', (e) => e.preventDefault());
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      try {
        const data = JSON.parse(e.dataTransfer.getData('text/plain'));
        if (data.groupId === group.id) {
          const from = group.tabs.findIndex((t) => t.id === data.tabId);
          const to = group.tabs.findIndex((t) => t.id === tab.id);
          if (from >= 0 && to >= 0 && from !== to) {
            const [moved] = group.tabs.splice(from, 1);
            group.tabs.splice(to, 0, moved);
            renderGroupTabs(group);
          }
        }
      } catch {}
    });
    scroll.appendChild(el);
  }

  // Right tab action buttons
  const actions = group.tabsActionsEl;
  actions.innerHTML = '';
  const activeTab = getActiveTab(group);
  if (activeTab?.kind === 'file') {
    const ext = activeTab.title.toLowerCase();
    if (ext.endsWith('.md')) {
      const mdBtn = document.createElement('button');
      mdBtn.className = 'icon-btn';
      mdBtn.title = 'Open Markdown Preview to the Side';
      mdBtn.innerHTML = codicon('open-preview');
      mdBtn.onclick = () => openMarkdownPreview(activeTab.path);
      actions.appendChild(mdBtn);
    }
    if (/\.(js|mjs|cjs|ts|py|ps1|bat|cmd|sh|html)$/i.test(ext)) {
      const runBtn = document.createElement('button');
      runBtn.className = 'icon-btn';
      runBtn.title = 'Run Active File (Ctrl+F5)';
      runBtn.innerHTML = codicon('play');
      runBtn.onclick = () => runCommand('run.activeFile');
      actions.appendChild(runBtn);
    }
  }
  const splitBtn = document.createElement('button');
  splitBtn.className = 'icon-btn';
  splitBtn.title = 'Split Editor Right (Ctrl+\\)';
  splitBtn.innerHTML = codicon('split-horizontal');
  splitBtn.onclick = () => splitEditorRight(activeTab);
  actions.appendChild(splitBtn);

  if (state.groups.length > 1) {
    const closeGrpBtn = document.createElement('button');
    closeGrpBtn.className = 'icon-btn';
    closeGrpBtn.title = 'Close Editor Group';
    closeGrpBtn.innerHTML = codicon('close');
    closeGrpBtn.onclick = () => closeEditorGroup(group.id);
    actions.appendChild(closeGrpBtn);
  }
}

function renderBreadcrumbs(group, tab) {
  const bc = group.breadcrumbsEl;
  if (!tab || tab.kind !== 'file' || !tab.path || tab.untitled) {
    bc.innerHTML = tab ? `<span class="breadcrumb-seg">${escapeHtml(tab.title)}</span>` : '';
    return;
  }
  const rel = relativeToWorkspace(tab.path);
  const parts = rel.split(/[\\/]/).filter(Boolean);
  bc.innerHTML = parts
    .map((p, idx) => `${idx > 0 ? `<span class="breadcrumb-sep">${codicon('chevron-right')}</span>` : ''}<span class="breadcrumb-seg">${idx === parts.length - 1 ? fileIcon(p) : ''}${escapeHtml(p)}</span>`)
    .join('');
}

function renderActiveEditorView(group) {
  const tab = getActiveTab(group);
  renderBreadcrumbs(group, tab);
  group.monacoMountEl.classList.add('hidden');
  group.diffMountEl.classList.add('hidden');
  group.specialSlotEl.classList.add('hidden');
  group.specialSlotEl.innerHTML = '';

  if (!tab) {
    openWelcomeTab(group.id);
    return;
  }

  if (tab.kind === 'file') {
    const entry = state.models.get(tab.path);
    if (!entry) return;
    group.monacoMountEl.classList.remove('hidden');
    if (group.editor.getModel() !== entry.model) {
      group.editor.setModel(entry.model);
    }
    group.editor.layout();
    return;
  }

  if (tab.kind === 'diff') {
    group.diffMountEl.classList.remove('hidden');
    if (!group.diffEditor) {
      group.diffEditor = monaco.editor.createDiffEditor(group.diffMountEl, {
        automaticLayout: true,
        readOnly: true,
        renderSideBySide: true,
        fontSize: Number(state.settings['editor.fontSize'] || 14),
        fontFamily: state.settings['editor.fontFamily'] || "'Cascadia Code', Consolas, monospace",
      });
    }
    const origModel = monaco.editor.createModel(tab.original || '', tab.language || 'plaintext');
    const modModel = monaco.editor.createModel(tab.modified || '', tab.language || 'plaintext');
    group.diffEditor.setModel({ original: origModel, modified: modModel });
    group.diffEditor.layout();
    return;
  }

  group.specialSlotEl.classList.remove('hidden');

  if (tab.kind === 'welcome') {
    group.specialSlotEl.innerHTML = `
      <div class="welcome-page">
        <div class="welcome-inner">
          <h1 class="welcome-title">CodeStudio</h1>
          <div class="welcome-subtitle">Editing evolved — clean-room desktop workbench built from REA analysis of VS Code 1.151.1</div>
          <div class="welcome-grid">
            <div class="welcome-col">
              <h3>Start</h3>
              <button class="welcome-link" data-cmd="file.newUntitled">${codicon('new-file')} New File...</button>
              <button class="welcome-link" data-cmd="file.openFile">${codicon('file')} Open File...</button>
              <button class="welcome-link" data-cmd="file.openFolder">${codicon('folder-opened')} Open Folder...</button>
              <button class="welcome-link" data-cmd="palette.commands">${codicon('terminal-cmd')} Command Palette... (Ctrl+Shift+P)</button>
              <h3 style="margin-top:26px;">Recent</h3>
              <div id="welcome-recents"></div>
            </div>
            <div class="welcome-col">
              <h3>Customize & Explore</h3>
              <button class="walkthrough-tile" data-cmd="theme.pick">
                ${codicon('color-mode')}
                <div>
                  <div class="walkthrough-tile-title">Choose your Color Theme</div>
                  <div class="walkthrough-tile-desc">Dark Modern, Dark 2026, Dark+, Light Modern & High Contrast</div>
                </div>
              </button>
              <button class="walkthrough-tile" data-cmd="theme.toggleModernUI">
                ${codicon('layout')}
                <div>
                  <div class="walkthrough-tile-title">${state.settings['workbench.modernFloatingUI'] ? 'Switch to Classic Flat Layout' : 'Try 2026 Floating Cards Layout'}</div>
                  <div class="walkthrough-tile-desc">Inspired by VS Code 1.151.1 modernUI floating workbench panels</div>
                </div>
              </button>
              <button class="walkthrough-tile" data-cmd="panel.terminal">
                ${codicon('terminal')}
                <div>
                  <div class="walkthrough-tile-title">Open Integrated Terminal</div>
                  <div class="walkthrough-tile-desc">PowerShell and Command Prompt tabs built into the bottom panel</div>
                </div>
              </button>
              <button class="walkthrough-tile" data-cmd="help.shortcuts">
                ${codicon('keyboard')}
                <div>
                  <div class="walkthrough-tile-title">Keyboard Shortcuts</div>
                  <div class="walkthrough-tile-desc">Browse all VS Code-style shortcuts and commands</div>
                </div>
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
    group.specialSlotEl.querySelectorAll('[data-cmd]').forEach((btn) => {
      btn.onclick = () => runCommand(btn.dataset.cmd);
    });
    const recentsEl = group.specialSlotEl.querySelector('#welcome-recents');
    if (!state.recentFolders.length) {
      recentsEl.innerHTML = '<div style="font-size:12px;color:var(--fg-muted);padding:4px;">No recent folders yet.</div>';
    } else {
      for (const folder of state.recentFolders.slice(0, 6)) {
        const item = document.createElement('div');
        item.className = 'welcome-recent-item';
        item.innerHTML = `<span class="welcome-recent-name">${escapeHtml(basename(folder))}</span><span class="welcome-recent-path">${escapeHtml(dirname(folder))}</span>`;
        item.onclick = () => openWorkspace(folder);
        recentsEl.appendChild(item);
      }
    }
    return;
  }

  if (tab.kind === 'markdown') {
    const entry = state.models.get(tab.sourcePath);
    const mdText = entry ? entry.model.getValue() : '';
    group.specialSlotEl.innerHTML = `<div class="special-editor"><div class="markdown-preview">${renderMarkdown(mdText)}</div></div>`;
    group.specialSlotEl.querySelectorAll('a[data-external-url]').forEach((a) => {
      a.onclick = (e) => {
        e.preventDefault();
        api.openExternal(a.dataset.externalUrl);
      };
    });
    return;
  }

  if (tab.kind === 'image') {
    group.specialSlotEl.innerHTML = `
      <div class="image-preview">
        <img src="${tab.dataUrl}" alt="${escapeHtml(tab.title)}" />
        <div class="image-meta">${escapeHtml(tab.title)} • ${(tab.size / 1024).toFixed(1)} KB</div>
      </div>
    `;
    return;
  }

  if (tab.kind === 'binary') {
    group.specialSlotEl.innerHTML = `<div class="special-editor"><div class="empty-state">${codicon('warning')} ${escapeHtml(tab.reason || 'Cannot display binary file.')}</div></div>`;
    return;
  }

  if (tab.kind === 'settings') {
    renderSettingsEditor(group.specialSlotEl);
    return;
  }

  if (tab.kind === 'shortcuts') {
    renderShortcutsEditor(group.specialSlotEl);
  }
}

function renderSettingsEditor(slot) {
  slot.innerHTML = `
    <div class="special-editor">
      <div class="settings-container">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
          <h2 style="margin:0;color:var(--fg-strong);font-weight:500;">Settings</h2>
          <button class="secondary-btn" id="open-settings-json">${codicon('json')} Open Settings (JSON)</button>
        </div>
        <input id="settings-filter" class="settings-search" type="text" placeholder="Search settings" />
        <div id="settings-list"></div>
      </div>
    </div>
  `;
  slot.querySelector('#open-settings-json').onclick = () => runCommand('settings.openJson');
  const listEl = slot.querySelector('#settings-list');
  const draw = (q = '') => {
    const query = q.toLowerCase().trim();
    listEl.innerHTML = '';
    const filtered = SETTINGS_SCHEMA.filter(
      (s) => !query || s.key.toLowerCase().includes(query) || s.title.toLowerCase().includes(query) || s.desc.toLowerCase().includes(query)
    );
    let lastCat = '';
    for (const s of filtered) {
      if (s.category !== lastCat) {
        lastCat = s.category;
        const h = document.createElement('h3');
        h.textContent = s.category;
        h.style.cssText = 'color:var(--fg-strong);margin:20px 0 8px;border-bottom:1px solid var(--border-subtle);padding-bottom:4px;';
        listEl.appendChild(h);
      }
      const val = state.settings[s.key] ?? s.default;
      const modified = val !== s.default;
      const item = document.createElement('div');
      item.className = 'setting-item' + (modified ? ' modified' : '');
      let controlHtml = '';
      if (s.type === 'boolean') {
        controlHtml = `<label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;"><input type="checkbox" ${val ? 'checked' : ''} /> <span>${val ? 'Enabled' : 'Disabled'}</span></label>`;
      } else if (s.type === 'select') {
        controlHtml = `<select>${s.options.map((o) => `<option value="${escapeHtml(o)}" ${o === val ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('')}</select>`;
      } else if (s.type === 'number') {
        controlHtml = `<input type="number" min="${s.min}" max="${s.max}" value="${escapeHtml(val)}" />`;
      } else {
        controlHtml = `<input type="text" value="${escapeHtml(val)}" />`;
      }
      item.innerHTML = `
        <div class="setting-key">${escapeHtml(s.key)}</div>
        <div class="setting-title">${escapeHtml(s.title)}</div>
        <div class="setting-desc">${escapeHtml(s.desc)}</div>
        <div class="setting-control">${controlHtml}</div>
      `;
      const ctrl = item.querySelector('input, select');
      ctrl.onchange = () => {
        const next = s.type === 'boolean' ? ctrl.checked : s.type === 'number' ? Number(ctrl.value) : ctrl.value;
        updateSetting(s.key, next);
      };
      listEl.appendChild(item);
    }
  };
  draw('');
  slot.querySelector('#settings-filter').addEventListener('input', (e) => draw(e.target.value));
}

function renderShortcutsEditor(slot) {
  const rows = COMMANDS.filter((c) => c.accel).map(
    (c) => `<tr><td>${escapeHtml(c.label)}</td><td><span class="kbd">${escapeHtml(c.accel)}</span></td><td style="color:var(--fg-muted);font-family:monospace;font-size:11.5px;">${escapeHtml(c.id)}</td></tr>`
  ).join('');
  slot.innerHTML = `
    <div class="special-editor">
      <div class="settings-container">
        <h2 style="margin:0 0 14px;color:var(--fg-strong);font-weight:500;">Keyboard Shortcuts</h2>
        <table class="shortcuts-table">
          <thead><tr><th>Command</th><th>Keybinding</th><th>Command ID</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
  `;
}

// ==================== OPENING / SAVING / CLOSING FILES ====================
function ensureModel(filePath, content, language, eol = '\n', encoding = 'UTF-8') {
  if (state.models.has(filePath)) return state.models.get(filePath);
  const uri = monaco.Uri.parse(`file:///${filePath.replace(/\\/g, '/').replace(/^\/+/, '')}`);
  let existing = monaco.editor.getModel(uri);
  const model = existing || monaco.editor.createModel(content, language, uri);
  if (existing) existing.setValue(content);
  model.updateOptions({
    tabSize: Number(state.settings['editor.tabSize'] || 2),
    insertSpaces: state.settings['editor.insertSpaces'] !== false,
  });
  const entry = { model, diskContent: content, dirty: false, language, eol, encoding };
  model.onDidChangeContent(() => {
    const isDirty = model.getValue() !== entry.diskContent;
    if (isDirty !== entry.dirty) {
      entry.dirty = isDirty;
      renderAllEditorGroupsTabsOnly();
      if (state.activeActivity === 'explorer') renderSidebar();
    }
    // Live-update markdown preview tabs linked to this file
    for (const g of state.groups) {
      const t = getActiveTab(g);
      if (t?.kind === 'markdown' && t.sourcePath === filePath) renderActiveEditorView(g);
    }
    if (state.settings['files.autoSave'] === 'afterDelay' && !filePath.startsWith('untitled:')) {
      clearTimeout(state.autoSaveTimers.get(filePath));
      state.autoSaveTimers.set(filePath, setTimeout(() => saveFile(filePath), 900));
    }
  });
  state.models.set(filePath, entry);
  return entry;
}

function renderAllEditorGroupsTabsOnly() {
  for (const g of state.groups) {
    renderGroupTabs(g);
  }
}

async function openFileInEditor(filePath, options = {}) {
  let targetGroup = getActiveGroup();
  if (options.splitRight) {
    targetGroup = ensureSecondGroup();
  }
  state.activeGroupId = targetGroup.id;

  // Reuse existing tab in target group
  const existing = targetGroup.tabs.find((t) => t.kind === 'file' && t.path === filePath);
  if (existing) {
    activateTab(targetGroup.id, existing.id);
    return;
  }

  let res;
  try {
    res = await api.readFile(filePath);
  } catch (err) {
    notify(`Cannot open file: ${err.message}`, 'error');
    return;
  }

  let tab;
  if (res.kind === 'image') {
    tab = { id: `tab-${tabSeq++}`, kind: 'image', path: res.path, title: res.name, dataUrl: res.dataUrl, size: res.size };
  } else if (res.kind === 'binary') {
    tab = { id: `tab-${tabSeq++}`, kind: 'binary', path: res.path, title: res.name, reason: res.reason };
  } else {
    const lang = languageFromPath(res.path);
    ensureModel(res.path, res.content, lang, res.eol, res.encoding || 'UTF-8');
    tab = { id: `tab-${tabSeq++}`, kind: 'file', path: res.path, title: res.name };
  }

  // Replace pure welcome tab when opening first file
  if (targetGroup.tabs.length === 1 && targetGroup.tabs[0].kind === 'welcome') {
    targetGroup.tabs = [tab];
  } else {
    targetGroup.tabs.push(tab);
  }
  targetGroup.activeTabId = tab.id;
  pushNavHistory(filePath);
  logOutput('Editor', `Opened ${res.path}`);
  renderAllEditorGroups();
  if (state.activeActivity === 'explorer') {
    if (!state.explorerCollapsed.timeline) await refreshTimeline();
    renderSidebar();
  }
  refreshDiagnostics();
}

function openWelcomeTab(groupId = state.activeGroupId) {
  const g = state.groups.find((x) => x.id === groupId) || state.groups[0];
  const existing = g.tabs.find((t) => t.kind === 'welcome');
  if (existing) {
    g.activeTabId = existing.id;
  } else {
    const tab = { id: `tab-${tabSeq++}`, kind: 'welcome', title: 'Welcome', icon: 'home' };
    g.tabs.push(tab);
    g.activeTabId = tab.id;
  }
  renderAllEditorGroups();
}

function openSpecialTab(kind, title, icon) {
  const g = getActiveGroup();
  const existing = g.tabs.find((t) => t.kind === kind);
  if (existing) {
    activateTab(g.id, existing.id);
    return;
  }
  const tab = { id: `tab-${tabSeq++}`, kind, title, icon };
  g.tabs.push(tab);
  g.activeTabId = tab.id;
  renderAllEditorGroups();
}

function openDiffTab(title, original, modified, language) {
  const g = getActiveGroup();
  const tab = { id: `tab-${tabSeq++}`, kind: 'diff', title, icon: 'diff', original, modified, language };
  g.tabs.push(tab);
  g.activeTabId = tab.id;
  renderAllEditorGroups();
}

function openMarkdownPreview(sourcePath) {
  const g = ensureSecondGroup();
  const existing = g.tabs.find((t) => t.kind === 'markdown' && t.sourcePath === sourcePath);
  if (existing) {
    activateTab(g.id, existing.id);
    return;
  }
  const tab = { id: `tab-${tabSeq++}`, kind: 'markdown', sourcePath, title: `Preview ${basename(sourcePath)}`, icon: 'open-preview' };
  g.tabs.push(tab);
  g.activeTabId = tab.id;
  state.activeGroupId = g.id;
  renderAllEditorGroups();
}

function ensureSecondGroup() {
  if (state.groups.length >= 2) return state.groups[1];
  const g = { id: 1, tabs: [], activeTabId: null, editor: null, diffEditor: null, el: null };
  state.groups.push(g);
  return g;
}

function splitEditorRight(tab) {
  const second = ensureSecondGroup();
  if (tab && tab.kind === 'file') {
    const exists = second.tabs.find((t) => t.kind === 'file' && t.path === tab.path);
    if (exists) second.activeTabId = exists.id;
    else {
      const clone = { id: `tab-${tabSeq++}`, kind: 'file', path: tab.path, title: tab.title };
      second.tabs.push(clone);
      second.activeTabId = clone.id;
    }
  } else {
    second.tabs.push({ id: `tab-${tabSeq++}`, kind: 'welcome', title: 'Welcome', icon: 'home' });
    second.activeTabId = second.tabs[second.tabs.length - 1].id;
  }
  state.activeGroupId = second.id;
  renderAllEditorGroups();
}

function closeEditorGroup(groupId) {
  if (state.groups.length <= 1) return;
  const idx = state.groups.findIndex((g) => g.id === groupId);
  if (idx < 0) return;
  const [removed] = state.groups.splice(idx, 1);
  removed.editor?.dispose();
  removed.diffEditor?.dispose();
  state.activeGroupId = state.groups[0].id;
  renderAllEditorGroups();
}

function activateTab(groupId, tabId) {
  const g = state.groups.find((x) => x.id === groupId);
  if (!g) return;
  g.activeTabId = tabId;
  state.activeGroupId = groupId;
  const tab = getActiveTab(g);
  if (tab?.kind === 'file' && !tab.untitled) pushNavHistory(tab.path);
  renderAllEditorGroups();
  if (state.activeActivity === 'explorer') {
    if (!state.explorerCollapsed.timeline) refreshTimeline().then(renderSidebar);
    else renderSidebar();
  }
}

async function closeTab(groupId, tabId) {
  const g = state.groups.find((x) => x.id === groupId);
  if (!g) return;
  const idx = g.tabs.findIndex((t) => t.id === tabId);
  if (idx < 0) return;
  const tab = g.tabs[idx];

  // Confirm save if dirty and no other group holds this file
  if (tab.kind === 'file' && isFileDirty(tab.path)) {
    const otherHolds = state.groups.some((og) => og.tabs.some((ot) => ot.id !== tab.id && ot.path === tab.path));
    if (!otherHolds) {
      const resp = await api.confirmDialog({
        type: 'warning',
        title: 'Unsaved Changes',
        message: `Do you want to save the changes you made to ${tab.title}?`,
        buttons: ['Save', "Don't Save", 'Cancel'],
        defaultId: 0,
        cancelId: 2,
      });
      if (resp === 2) return;
      if (resp === 0) await saveFile(tab.path);
    }
  }

  g.tabs.splice(idx, 1);
  if (g.activeTabId === tabId) {
    const next = g.tabs[idx] || g.tabs[idx - 1] || null;
    g.activeTabId = next ? next.id : null;
  }
  if (!g.tabs.length && state.groups.length > 1) {
    closeEditorGroup(g.id);
    return;
  }
  renderAllEditorGroups();
  if (state.activeActivity === 'explorer') renderSidebar();
}

function closeOtherTabs(groupId, keepTabId) {
  const g = state.groups.find((x) => x.id === groupId);
  if (!g) return;
  g.tabs = g.tabs.filter((t) => t.id === keepTabId || t.pinned);
  g.activeTabId = keepTabId;
  renderAllEditorGroups();
}

function closeAllTabs(groupId) {
  const g = state.groups.find((x) => x.id === groupId);
  if (!g) return;
  g.tabs = [];
  g.activeTabId = null;
  renderAllEditorGroups();
}

async function saveFile(filePath, forceSaveAs = false) {
  const entry = state.models.get(filePath);
  if (!entry) return;
  let targetPath = filePath;
  if (forceSaveAs || filePath.startsWith('untitled:')) {
    const chosen = await api.saveFileDialog(filePath.startsWith('untitled:') ? undefined : filePath);
    if (!chosen) return;
    targetPath = chosen;
  }
  if (state.settings['editor.formatOnSave']) {
    const g = getActiveGroup();
    await g.editor?.getAction('editor.action.formatDocument')?.run();
  }
  const content = entry.model.getValue();
  const res = await api.writeFile(targetPath, content);
  if (res.ok) {
    entry.diskContent = content;
    entry.dirty = false;
    if (targetPath !== filePath) {
      state.models.delete(filePath);
      state.models.set(targetPath, entry);
      for (const g of state.groups) {
        for (const t of g.tabs) {
          if (t.path === filePath) {
            t.path = targetPath;
            t.title = basename(targetPath);
            t.untitled = false;
          }
        }
      }
      monaco.editor.setModelLanguage(entry.model, languageFromPath(targetPath));
      entry.language = languageFromPath(targetPath);
      if (state.workspace) await refreshDir(dirname(targetPath));
      await refreshAllFiles();
    }
    logOutput('Editor', `Saved ${targetPath}`);
    renderAllEditorGroups();
    if (state.settingsPath && targetPath.toLowerCase() === state.settingsPath.toLowerCase()) {
      state.settings = await api.reloadSettings();
      applyAllSettings();
    }
    await refreshGit();
    if (state.activeActivity === 'explorer') renderSidebar();
  }
}

function newUntitledFile() {
  const idx = state.untitledCounter++;
  const fakePath = `untitled:Untitled-${idx}`;
  ensureModel(fakePath, '', 'plaintext');
  const g = getActiveGroup();
  const tab = { id: `tab-${tabSeq++}`, kind: 'file', path: fakePath, title: `Untitled-${idx}`, untitled: true };
  if (g.tabs.length === 1 && g.tabs[0].kind === 'welcome') g.tabs = [tab];
  else g.tabs.push(tab);
  g.activeTabId = tab.id;
  renderAllEditorGroups();
}

async function jumpToLocation(filePath, line, column = 1) {
  await openFileInEditor(filePath);
  const g = getActiveGroup();
  if (g.editor) {
    g.editor.revealPositionInCenter({ lineNumber: line, column });
    g.editor.setPosition({ lineNumber: line, column });
    g.editor.focus();
  }
}

function pushNavHistory(filePath) {
  if (!filePath || filePath.startsWith('untitled:')) return;
  if (state.navHistory[state.navIndex] === filePath) return;
  state.navHistory = state.navHistory.slice(0, state.navIndex + 1);
  state.navHistory.push(filePath);
  state.navIndex = state.navHistory.length - 1;
  updateNavArrows();
}

function updateNavArrows() {
  document.getElementById('nav-back').disabled = state.navIndex <= 0;
  document.getElementById('nav-forward').disabled = state.navIndex >= state.navHistory.length - 1;
}

// ==================== DIAGNOSTICS (PROBLEMS) ====================
function refreshDiagnostics() {
  const markers = monaco.editor.getModelMarkers({});
  state.problems = markers.map((m) => {
    const uriPath = m.resource.fsPath || m.resource.path.replace(/^\/([a-zA-Z]:)/, '$1');
    return {
      path: uriPath,
      name: basename(uriPath),
      line: m.startLineNumber,
      column: m.startColumn,
      severity: m.severity === monaco.MarkerSeverity.Error ? 'error' : m.severity === monaco.MarkerSeverity.Warning ? 'warning' : 'info',
      message: m.message,
      source: m.source || 'monaco',
    };
  });
  updateStatusBar();
  renderPanelTabs();
  if (state.panelVisible && state.activePanelTab === 'problems') renderPanelContent();
}

monaco.editor.onDidChangeMarkers(() => {
  refreshDiagnostics();
});

// ==================== BOTTOM PANEL ====================
function renderPanelTabs() {
  const tabsEl = document.getElementById('panel-tabs');
  const errCount = state.problems.filter((p) => p.severity === 'error').length;
  const warnCount = state.problems.filter((p) => p.severity === 'warning').length;
  const totalProb = errCount + warnCount;
  const tabs = [
    { id: 'problems', label: 'PROBLEMS', badge: totalProb > 0 ? totalProb : null },
    { id: 'output', label: 'OUTPUT' },
    { id: 'debug', label: 'DEBUG CONSOLE' },
    { id: 'terminal', label: 'TERMINAL' },
    { id: 'ports', label: 'PORTS' },
  ];
  tabsEl.innerHTML = '';
  for (const t of tabs) {
    const btn = document.createElement('button');
    btn.className = 'panel-tab' + (state.activePanelTab === t.id ? ' active' : '');
    btn.innerHTML = `${t.label}${t.badge ? `<span class="scm-count">${t.badge}</span>` : ''}`;
    btn.onclick = () => {
      state.activePanelTab = t.id;
      state.panelVisible = true;
      applyLayoutVisibility();
      renderPanelTabs();
      renderPanelContent();
      if (t.id === 'ports') refreshPorts();
    };
    tabsEl.appendChild(btn);
  }

  const actions = document.getElementById('panel-actions');
  actions.innerHTML = '';
  if (state.activePanelTab === 'terminal') {
    const addBtn = document.createElement('button');
    addBtn.className = 'icon-btn';
    addBtn.title = 'New Terminal (PowerShell)';
    addBtn.innerHTML = codicon('add');
    addBtn.onclick = () => createTerminal(state.settings['terminal.defaultShell']);
    actions.appendChild(addBtn);

    const dropBtn = document.createElement('button');
    dropBtn.className = 'icon-btn';
    dropBtn.title = 'Launch Profile...';
    dropBtn.innerHTML = codicon('chevron-down');
    dropBtn.onclick = (e) => {
      e.stopPropagation();
      const r = dropBtn.getBoundingClientRect();
      showContextMenu([
        { label: 'PowerShell', action: () => createTerminal('powershell.exe') },
        { label: 'Command Prompt (cmd.exe)', action: () => createTerminal('cmd.exe') },
      ], r.left - 120, r.bottom + 2);
    };
    actions.appendChild(dropBtn);

    const clearBtn = document.createElement('button');
    clearBtn.className = 'icon-btn';
    clearBtn.title = 'Clear Terminal';
    clearBtn.innerHTML = codicon('clear-all');
    clearBtn.onclick = () => runCommand('terminal.clear');
    actions.appendChild(clearBtn);

    const killBtn = document.createElement('button');
    killBtn.className = 'icon-btn';
    killBtn.title = 'Kill Terminal';
    killBtn.innerHTML = codicon('trash');
    killBtn.onclick = () => runCommand('terminal.kill');
    actions.appendChild(killBtn);
  } else if (state.activePanelTab === 'output') {
    const sel = document.createElement('select');
    sel.style.cssText = 'background:var(--input-bg);color:var(--input-fg);border:1px solid var(--input-border);height:22px;font-size:11.5px;border-radius:2px;';
    for (const ch of Object.keys(state.outputChannels)) {
      const opt = document.createElement('option');
      opt.value = ch; opt.textContent = ch;
      if (ch === state.activeOutputChannel) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.onchange = () => { state.activeOutputChannel = sel.value; renderPanelContent(); };
    actions.appendChild(sel);
  } else if (state.activePanelTab === 'ports') {
    const rf = document.createElement('button');
    rf.className = 'icon-btn';
    rf.title = 'Refresh Listening Ports';
    rf.innerHTML = codicon('refresh');
    rf.onclick = () => refreshPorts();
    actions.appendChild(rf);
  }

  const maxBtn = document.createElement('button');
  maxBtn.className = 'icon-btn';
  maxBtn.title = state.panelMaximized ? 'Restore Panel Size' : 'Maximize Panel Size';
  maxBtn.innerHTML = codicon(state.panelMaximized ? 'chevron-down' : 'chevron-up');
  maxBtn.onclick = () => {
    state.panelMaximized = !state.panelMaximized;
    applyLayoutVisibility();
    renderPanelTabs();
  };
  actions.appendChild(maxBtn);

  const closeBtn = document.createElement('button');
  closeBtn.className = 'icon-btn';
  closeBtn.title = 'Close Panel (Ctrl+J)';
  closeBtn.innerHTML = codicon('close');
  closeBtn.onclick = () => {
    state.panelVisible = false;
    applyLayoutVisibility();
  };
  actions.appendChild(closeBtn);
}

function renderPanelContent() {
  const host = document.getElementById('panel-content');
  if (state.activePanelTab === 'terminal') {
    renderTerminalPanel(host);
    return;
  }
  host.innerHTML = '';

  if (state.activePanelTab === 'problems') {
    const scroll = document.createElement('div');
    scroll.className = 'panel-scroll';
    scroll.style.fontFamily = 'inherit';
    if (!state.problems.length) {
      scroll.innerHTML = '<div style="color:var(--fg-muted);padding:10px;">No problems have been detected in the open editors.</div>';
    } else {
      for (const p of state.problems) {
        const row = document.createElement('div');
        row.className = 'tree-row';
        row.style.height = '24px';
        row.innerHTML = `
          ${codicon(p.severity === 'error' ? 'error' : 'warning')}
          <span style="color:${p.severity === 'error' ? 'var(--error-fg)' : 'var(--warning-fg)'};">${escapeHtml(p.message)}</span>
          <span class="dir-hint">${escapeHtml(p.name)} [${p.line}, ${p.column}]</span>
        `;
        row.onclick = () => jumpToLocation(p.path, p.line, p.column);
        scroll.appendChild(row);
      }
    }
    host.appendChild(scroll);
    return;
  }

  if (state.activePanelTab === 'output') {
    const scroll = document.createElement('div');
    scroll.className = 'panel-scroll';
    const lines = state.outputChannels[state.activeOutputChannel] || [];
    if (!lines.length) {
      scroll.innerHTML = '<div class="output-line dim">No output yet.</div>';
    } else {
      for (const l of lines) {
        const div = document.createElement('div');
        div.className = `output-line ${l.level}`;
        div.textContent = `[${l.time}] ${l.text}`;
        scroll.appendChild(div);
      }
    }
    host.appendChild(scroll);
    scroll.scrollTop = scroll.scrollHeight;
    return;
  }

  if (state.activePanelTab === 'debug') {
    const wrap = document.createElement('div');
    wrap.className = 'debug-console-wrap';
    wrap.innerHTML = `
      <div class="panel-scroll" id="debug-logs"></div>
      <div class="debug-repl-bar">
        <span style="color:var(--accent);font-family:monospace;">&gt;</span>
        <input id="debug-repl-input" type="text" placeholder="Evaluate JavaScript expression..." />
      </div>
    `;
    const logsEl = wrap.querySelector('#debug-logs');
    for (const l of state.debugLogs) {
      const div = document.createElement('div');
      div.className = `output-line ${l.level}`;
      div.textContent = l.text;
      logsEl.appendChild(div);
    }
    const input = wrap.querySelector('#debug-repl-input');
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      const expr = input.value;
      input.value = '';
      state.debugLogs.push({ level: 'dim', text: `> ${expr}` });
      try {
        // Safe local sandbox evaluation for workbench debug console
        const result = Function(`"use strict"; return (${expr});`)();
        state.debugLogs.push({ level: 'info', text: typeof result === 'object' ? JSON.stringify(result, null, 2) : String(result) });
      } catch (err) {
        state.debugLogs.push({ level: 'error', text: err.message });
      }
      renderPanelContent();
    });
    host.appendChild(wrap);
    logsEl.scrollTop = logsEl.scrollHeight;
    return;
  }

  if (state.activePanelTab === 'ports') {
    const scroll = document.createElement('div');
    scroll.className = 'panel-scroll';
    scroll.style.fontFamily = 'inherit';
    if (!state.ports.length) {
      scroll.innerHTML = '<div style="color:var(--fg-muted);padding:10px;">Click refresh to inspect locally listening TCP ports.</div>';
    } else {
      for (const p of state.ports) {
        const row = document.createElement('div');
        row.className = 'tree-row';
        row.innerHTML = `
          ${codicon('globe')}
          <span class="label">Port ${p.port}</span>
          <span class="dir-hint">${escapeHtml(p.localAddress)} • PID ${escapeHtml(p.pid)}</span>
          <button class="secondary-btn" style="padding:1px 6px;font-size:11px;">Open</button>
        `;
        row.querySelector('button').onclick = () => api.openExternal(p.url);
        scroll.appendChild(row);
      }
    }
    host.appendChild(scroll);
  }
}

async function refreshPorts() {
  const res = await api.listPorts();
  state.ports = res.ports || [];
  if (state.panelVisible && state.activePanelTab === 'ports') renderPanelContent();
}

// ==================== INTEGRATED TERMINAL (XTERM.JS) ====================
let terminalWrapEl = null;

function renderTerminalPanel(host) {
  if (!terminalWrapEl) {
    terminalWrapEl = document.createElement('div');
    terminalWrapEl.className = 'terminal-shell-wrap';
    terminalWrapEl.innerHTML = `
      <div class="terminal-viewport" id="term-viewport"></div>
      <div class="terminal-tabs-side" id="term-list"></div>
    `;
  }
  if (terminalWrapEl.parentElement !== host) {
    host.innerHTML = '';
    host.appendChild(terminalWrapEl);
  }
  if (!state.terminals.length) {
    createTerminal(state.settings['terminal.defaultShell']);
    return;
  }
  updateTerminalDom();
}

function updateTerminalDom() {
  if (!terminalWrapEl) return;
  const listEl = terminalWrapEl.querySelector('#term-list');
  listEl.innerHTML = '';
  for (const t of state.terminals) {
    const active = t.id === state.activeTerminalId;
    t.el.classList.toggle('hidden', !active);
    const item = document.createElement('div');
    item.className = 'term-list-item' + (active ? ' active' : '');
    item.innerHTML = `${codicon('terminal')}<span class="term-name">${escapeHtml(t.name)}</span>`;
    item.onclick = () => {
      state.activeTerminalId = t.id;
      updateTerminalDom();
      t.term.focus();
    };
    listEl.appendChild(item);
    if (active) {
      requestAnimationFrame(() => {
        try { t.fit.fit(); } catch {}
      });
    }
  }
}

async function createTerminal(shellExe) {
  if (!terminalWrapEl) renderTerminalPanel(document.getElementById('panel-content'));
  const viewport = terminalWrapEl.querySelector('#term-viewport');
  const info = await api.terminalCreate({
    cwd: state.workspace?.path || undefined,
    shell: shellExe || state.settings['terminal.defaultShell'],
  });
  if (!info) return null;

  const theme = getThemeById(state.settings['workbench.colorTheme']);
  const term = new Terminal({
    fontSize: Number(state.settings['terminal.fontSize'] || 13),
    fontFamily: "'Cascadia Code', 'Cascadia Mono', Consolas, monospace",
    cursorBlink: true,
    convertEol: true,
    theme: theme.xterm,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_evt, uri) => api.openExternal(uri)));

  const el = document.createElement('div');
  el.className = 'terminal-instance';
  viewport.appendChild(el);
  term.open(el);
  setTimeout(() => { try { fit.fit(); } catch {} }, 60);

  const session = {
    id: info.id,
    name: `${info.name}`,
    shell: info.shell,
    term,
    fit,
    el,
    inputBuf: '',
    history: [],
    histIdx: 0,
  };

  // Interactive line editor inside xterm.js backed by persistent PowerShell/cmd child process
  term.onData((data) => {
    for (let i = 0; i < data.length; i++) {
      const ch = data[i];
      if (data === '\x1b[A') { // Up arrow
        if (session.history.length && session.histIdx > 0) {
          session.histIdx--;
          while (session.inputBuf.length > 0) { term.write('\b \b'); session.inputBuf = session.inputBuf.slice(0, -1); }
          session.inputBuf = session.history[session.histIdx];
          term.write(session.inputBuf);
        }
        return;
      }
      if (data === '\x1b[B') { // Down arrow
        while (session.inputBuf.length > 0) { term.write('\b \b'); session.inputBuf = session.inputBuf.slice(0, -1); }
        if (session.histIdx < session.history.length - 1) {
          session.histIdx++;
          session.inputBuf = session.history[session.histIdx];
          term.write(session.inputBuf);
        } else {
          session.histIdx = session.history.length;
        }
        return;
      }
      if (ch === '\r') { // Enter
        const line = session.inputBuf;
        session.inputBuf = '';
        term.write('\r\n');
        if (line.trim()) {
          session.history.push(line);
          session.histIdx = session.history.length;
        }
        if (line.trim().toLowerCase() === 'cls' || line.trim().toLowerCase() === 'clear') {
          term.clear();
          api.terminalPrompt(session.id);
        } else {
          api.terminalWriteCommand(session.id, line);
        }
        continue;
      }
      if (ch === '\x7f' || ch === '\b') { // Backspace
        if (session.inputBuf.length > 0) {
          session.inputBuf = session.inputBuf.slice(0, -1);
          term.write('\b \b');
        }
        continue;
      }
      if (ch === '\x03') { // Ctrl+C
        session.inputBuf = '';
        api.terminalInterrupt(session.id);
        continue;
      }
      if (ch === '\x0c') { // Ctrl+L
        term.clear();
        continue;
      }
      if (ch >= ' ' && ch !== '\x7f') {
        session.inputBuf += ch;
        term.write(ch);
      }
    }
  });

  state.terminals.push(session);
  state.activeTerminalId = session.id;
  updateTerminalDom();
  term.focus();
  return session;
}

async function sendCommandToTerminal(cmd) {
  state.panelVisible = true;
  state.activePanelTab = 'terminal';
  applyLayoutVisibility();
  renderPanelTabs();
  renderPanelContent();
  let t = state.terminals.find((x) => x.id === state.activeTerminalId);
  if (!t) t = await createTerminal();
  if (t) {
    t.term.write(`\x1b[90m$ ${cmd}\x1b[0m\r\n`);
    api.terminalWriteCommand(t.id, cmd);
    logOutput('Tasks', `Executed: ${cmd}`, 'info');
  }
}

// ==================== SECONDARY SIDE BAR ====================
async function renderAuxBar() {
  const el = document.getElementById('auxbar-content');
  el.innerHTML = `
    <div style="display:flex;flex-direction:column;height:100%;">
      <div class="pane-header"><div class="pane-header-left">${codicon('note')}<span>SCRATCHPAD NOTES</span></div></div>
      <textarea id="aux-notes" class="aux-notes-area" placeholder="Write quick notes, TODOs, or snippets...">${escapeHtml(state.notesText)}</textarea>
      <div class="pane-section" style="max-height:170px;">
        <div class="pane-header"><div class="pane-header-left">${codicon('keyboard')}<span>QUICK SHORTCUTS</span></div></div>
        <div class="pane-body" style="padding:6px 12px;font-size:12px;line-height:1.8;color:var(--fg-muted);">
          <div><span class="kbd">Ctrl+P</span> Quick Open File</div>
          <div><span class="kbd">Ctrl+Shift+P</span> Command Palette</div>
          <div><span class="kbd">Ctrl+Shift+F</span> Search in Files</div>
          <div><span class="kbd">Ctrl+\\</span> Split Editor</div>
          <div><span class="kbd">Ctrl+B</span> Toggle Sidebar</div>
          <div><span class="kbd">Ctrl+J</span> Toggle Panel</div>
          <div><span class="kbd">Ctrl+\`</span> Terminal</div>
        </div>
      </div>
    </div>
  `;
  let saveTimer = null;
  el.querySelector('#aux-notes').addEventListener('input', (e) => {
    state.notesText = e.target.value;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => api.saveNotes(state.notesText), 500);
  });
}

// ==================== STATUS BAR & COMMAND CENTER ====================
function updateCommandCenter() {
  const el = document.getElementById('command-center-label');
  const active = getActiveTab();
  if (state.workspace) {
    el.textContent = active?.kind === 'file' ? `${active.title} — ${state.workspace.name}` : state.workspace.name;
    document.title = active?.kind === 'file' ? `${active.title} — ${state.workspace.name} — CodeStudio` : `${state.workspace.name} — CodeStudio`;
  } else {
    el.textContent = active?.kind === 'file' ? `${active.title} — CodeStudio` : 'CodeStudio';
    document.title = active?.kind === 'file' ? `${active.title} — CodeStudio` : 'CodeStudio';
  }
}

function updateStatusBar() {
  const bar = document.getElementById('statusbar');
  bar.classList.toggle('no-folder', !state.workspace);
  const left = document.getElementById('statusbar-left');
  const right = document.getElementById('statusbar-right');

  const errs = state.problems.filter((p) => p.severity === 'error').length;
  const warns = state.problems.filter((p) => p.severity === 'warning').length;

  left.innerHTML = `
    <button class="status-item remote" id="sb-remote" title="CodeStudio Workbench">${codicon('remote')}</button>
    ${state.git.isRepo ? `
      <button class="status-item" id="sb-branch" title="Git Branch — click to switch">${codicon('source-control')} ${escapeHtml(state.git.branch)}${state.git.totalChanges ? '*' : ''}</button>
      <button class="status-item" id="sb-sync" title="Refresh Git">${codicon('sync')}</button>
    ` : ''}
    <button class="status-item" id="sb-problems" title="Show Problems (Ctrl+Shift+M)">
      ${codicon('error')} ${errs} &nbsp;${codicon('warning')} ${warns}
    </button>
  `;
  left.querySelector('#sb-remote').onclick = () => runCommand('palette.commands');
  left.querySelector('#sb-branch')?.addEventListener('click', () => openBranchPicker());
  left.querySelector('#sb-sync')?.addEventListener('click', () => refreshGit());
  left.querySelector('#sb-problems').onclick = () => runCommand('panel.problems');

  const active = getActiveTab();
  const entry = active?.kind === 'file' ? state.models.get(active.path) : null;
  const langLabel = entry ? entry.language : 'Plain Text';
  const eolLabel = entry?.eol === '\r\n' ? 'CRLF' : 'LF';
  const tabLabel = state.settings['editor.insertSpaces'] !== false ? `Spaces: ${state.settings['editor.tabSize'] || 2}` : `Tab Size: ${state.settings['editor.tabSize'] || 2}`;

  right.innerHTML = `
    ${entry ? `
      <button class="status-item" id="sb-pos" title="Go to Line/Column (Ctrl+G)">Ln ${state.cursorLine}, Col ${state.cursorCol}${state.selectionCount ? ` (${state.selectionCount} selected)` : ''}</button>
      <button class="status-item" id="sb-indent" title="Toggle Tab Size">${tabLabel}</button>
      <button class="status-item" id="sb-enc" title="Encoding">UTF-8</button>
      <button class="status-item" id="sb-eol" title="Toggle End of Line Sequence">${eolLabel}</button>
      <button class="status-item" id="sb-lang" title="Select Language Mode">${escapeHtml(langLabel)}</button>
    ` : ''}
    <button class="status-item" id="sb-theme" title="Color Theme">${codicon('color-mode')} ${escapeHtml(state.settings['workbench.colorTheme'] || 'Dark Modern')}</button>
    <button class="status-item" id="sb-bell" title="Notifications">${codicon(state.notifications.length ? 'bell-dot' : 'bell')}</button>
  `;

  right.querySelector('#sb-pos')?.addEventListener('click', () => runCommand('palette.line'));
  right.querySelector('#sb-indent')?.addEventListener('click', () => {
    const cur = Number(state.settings['editor.tabSize'] || 2);
    updateSetting('editor.tabSize', cur === 2 ? 4 : 2);
  });
  right.querySelector('#sb-eol')?.addEventListener('click', () => {
    if (!entry) return;
    entry.eol = entry.eol === '\r\n' ? '\n' : '\r\n';
    entry.model.setEOL(entry.eol === '\r\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
    updateStatusBar();
  });
  right.querySelector('#sb-lang')?.addEventListener('click', () => openLanguagePicker());
  right.querySelector('#sb-theme').onclick = () => runCommand('theme.pick');
  right.querySelector('#sb-bell').onclick = () => toggleNotificationsDrawer();
}

// ==================== NOTIFICATIONS DRAWER ====================
function toggleNotificationsDrawer() {
  const dr = document.getElementById('notifications-drawer');
  dr.classList.toggle('hidden');
  renderNotificationsDrawer();
}

function renderNotificationsDrawer() {
  const list = document.getElementById('notifications-list');
  if (!state.notifications.length) {
    list.innerHTML = '<div style="padding:16px;color:var(--fg-muted);font-size:12.5px;">No new notifications</div>';
    return;
  }
  list.innerHTML = state.notifications.map((n) => `
    <div class="notif-item">
      <span class="codicon codicon-${n.type === 'error' ? 'error' : n.type === 'warning' ? 'warning' : 'info'}" style="color:var(--${n.type === 'error' ? 'error' : n.type === 'warning' ? 'warning' : 'info'}-fg);"></span>
      <div class="notif-msg"><div>${escapeHtml(n.message)}</div><div class="notif-time">${escapeHtml(n.time)}</div></div>
    </div>
  `).join('');
}

// ==================== COMMAND REGISTRY & PALETTE ====================
const COMMANDS = [
  { id: 'file.newUntitled', label: 'File: New Untitled Text File', accel: 'Ctrl+N', run: () => newUntitledFile() },
  { id: 'file.openFile', label: 'File: Open File...', accel: 'Ctrl+O', run: async () => { const files = await api.openFileDialog(); for (const f of files) await openFileInEditor(f); } },
  { id: 'file.openFolder', label: 'File: Open Folder...', accel: 'Ctrl+K Ctrl+O', run: async () => { const folder = await api.openFolderDialog(); if (folder) await openWorkspace(folder); } },
  { id: 'file.save', label: 'File: Save', accel: 'Ctrl+S', run: async () => { const t = getActiveTab(); if (t?.kind === 'file') await saveFile(t.path); } },
  { id: 'file.saveAs', label: 'File: Save As...', accel: 'Ctrl+Shift+S', run: async () => { const t = getActiveTab(); if (t?.kind === 'file') await saveFile(t.path, true); } },
  { id: 'file.saveAll', label: 'File: Save All', run: async () => { for (const [p, m] of state.models) { if (m.dirty && !p.startsWith('untitled:')) await saveFile(p); } notify('Saved all open files'); } },
  { id: 'file.toggleAutoSave', label: 'File: Toggle Auto Save', run: () => updateSetting('files.autoSave', state.settings['files.autoSave'] === 'afterDelay' ? 'off' : 'afterDelay') },
  { id: 'file.closeTab', label: 'View: Close Editor', accel: 'Ctrl+W', run: () => { const t = getActiveTab(); if (t) closeTab(state.activeGroupId, t.id); } },
  { id: 'file.closeAllTabs', label: 'View: Close All Editors', run: () => closeAllTabs(state.activeGroupId) },

  { id: 'editor.undo', label: 'Undo', accel: 'Ctrl+Z', run: () => getActiveGroup().editor?.trigger('menu', 'undo', null) },
  { id: 'editor.redo', label: 'Redo', accel: 'Ctrl+Y', run: () => getActiveGroup().editor?.trigger('menu', 'redo', null) },
  { id: 'editor.find', label: 'Find', accel: 'Ctrl+F', run: () => getActiveGroup().editor?.getAction('actions.find')?.run() },
  { id: 'editor.replace', label: 'Replace', accel: 'Ctrl+H', run: () => getActiveGroup().editor?.getAction('editor.action.startFindReplaceAction')?.run() },
  { id: 'editor.comment', label: 'Toggle Line Comment', accel: 'Ctrl+/', run: () => getActiveGroup().editor?.getAction('editor.action.commentLine')?.run() },
  { id: 'editor.format', label: 'Format Document', accel: 'Shift+Alt+F', run: () => getActiveGroup().editor?.getAction('editor.action.formatDocument')?.run() },
  { id: 'editor.selectAll', label: 'Select All', accel: 'Ctrl+A', run: () => getActiveGroup().editor?.trigger('menu', 'editor.action.selectAll', null) },
  { id: 'editor.addNextMatch', label: 'Add Selection To Next Find Match', accel: 'Ctrl+D', run: () => getActiveGroup().editor?.getAction('editor.action.addSelectionToNextFindMatch')?.run() },
  { id: 'editor.selectHighlights', label: 'Select All Occurrences', accel: 'Ctrl+Shift+L', run: () => getActiveGroup().editor?.getAction('editor.action.selectHighlights')?.run() },
  { id: 'editor.copyLineUp', label: 'Copy Line Up', accel: 'Shift+Alt+Up', run: () => getActiveGroup().editor?.getAction('editor.action.copyLinesUpAction')?.run() },
  { id: 'editor.copyLineDown', label: 'Copy Line Down', accel: 'Shift+Alt+Down', run: () => getActiveGroup().editor?.getAction('editor.action.copyLinesDownAction')?.run() },
  { id: 'editor.moveLineUp', label: 'Move Line Up', accel: 'Alt+Up', run: () => getActiveGroup().editor?.getAction('editor.action.moveLinesUpAction')?.run() },
  { id: 'editor.moveLineDown', label: 'Move Line Down', accel: 'Alt+Down', run: () => getActiveGroup().editor?.getAction('editor.action.moveLinesDownAction')?.run() },
  { id: 'editor.toggleWordWrap', label: 'View: Toggle Word Wrap', accel: 'Alt+Z', run: () => updateSetting('editor.wordWrap', state.settings['editor.wordWrap'] === 'on' ? 'off' : 'on') },
  { id: 'editor.toggleMinimap', label: 'View: Toggle Minimap', run: () => updateSetting('editor.minimap.enabled', state.settings['editor.minimap.enabled'] === false) },
  { id: 'editor.splitRight', label: 'View: Split Editor Right', accel: 'Ctrl+\\', run: () => splitEditorRight(getActiveTab()) },
  { id: 'editor.nextMarker', label: 'Go to Next Problem', accel: 'F8', run: () => getActiveGroup().editor?.getAction('editor.action.marker.next')?.run() },

  { id: 'view.toggleSidebar', label: 'View: Toggle Primary Side Bar Visibility', accel: 'Ctrl+B', run: () => { state.sidebarVisible = !state.sidebarVisible; applyLayoutVisibility(); renderActivityBar(); } },
  { id: 'view.togglePanel', label: 'View: Toggle Panel Visibility', accel: 'Ctrl+J', run: () => { state.panelVisible = !state.panelVisible; applyLayoutVisibility(); if (state.panelVisible) { renderPanelTabs(); renderPanelContent(); } } },
  { id: 'view.toggleAuxBar', label: 'View: Toggle Secondary Side Bar Visibility', accel: 'Ctrl+Alt+B', run: () => { state.auxVisible = !state.auxVisible; applyLayoutVisibility(); if (state.auxVisible) renderAuxBar(); } },
  { id: 'view.explorer', label: 'View: Show Explorer', accel: 'Ctrl+Shift+E', run: () => { state.activeActivity = 'explorer'; state.sidebarVisible = true; applyLayoutVisibility(); renderActivityBar(); renderSidebar(); } },
  { id: 'view.search', label: 'View: Show Search', accel: 'Ctrl+Shift+F', run: () => { state.activeActivity = 'search'; state.sidebarVisible = true; applyLayoutVisibility(); renderActivityBar(); renderSidebar(); setTimeout(() => document.getElementById('sr-query')?.focus(), 40); } },
  { id: 'view.replaceInFiles', label: 'Search: Replace in Files', accel: 'Ctrl+Shift+H', run: () => { state.activeActivity = 'search'; state.searchState.showReplace = true; state.sidebarVisible = true; applyLayoutVisibility(); renderActivityBar(); renderSidebar(); } },
  { id: 'view.scm', label: 'View: Show Source Control', accel: 'Ctrl+Shift+G', run: () => { state.activeActivity = 'scm'; state.sidebarVisible = true; applyLayoutVisibility(); renderActivityBar(); refreshGit(); renderSidebar(); } },
  { id: 'view.run', label: 'View: Show Run and Debug', accel: 'Ctrl+Shift+D', run: () => { state.activeActivity = 'run'; state.sidebarVisible = true; applyLayoutVisibility(); renderActivityBar(); refreshRunScripts(); renderSidebar(); } },
  { id: 'view.extensions', label: 'View: Show Extensions & Features', accel: 'Ctrl+Shift+X', run: () => { state.activeActivity = 'extensions'; state.sidebarVisible = true; applyLayoutVisibility(); renderActivityBar(); renderSidebar(); } },
  { id: 'view.zoomIn', label: 'View: Zoom In', accel: 'Ctrl+=', run: () => { state.zoomLevel = Math.min(4, state.zoomLevel + 0.5); api.setZoomLevel(state.zoomLevel); } },
  { id: 'view.zoomOut', label: 'View: Zoom Out', accel: 'Ctrl+-', run: () => { state.zoomLevel = Math.max(-3, state.zoomLevel - 0.5); api.setZoomLevel(state.zoomLevel); } },
  { id: 'view.zoomReset', label: 'View: Reset Zoom', accel: 'Ctrl+0', run: () => { state.zoomLevel = 0; api.setZoomLevel(0); } },

  { id: 'panel.problems', label: 'View: Show Problems', accel: 'Ctrl+Shift+M', run: () => { state.panelVisible = true; state.activePanelTab = 'problems'; applyLayoutVisibility(); renderPanelTabs(); renderPanelContent(); } },
  { id: 'panel.output', label: 'View: Show Output', run: () => { state.panelVisible = true; state.activePanelTab = 'output'; applyLayoutVisibility(); renderPanelTabs(); renderPanelContent(); } },
  { id: 'panel.debug', label: 'View: Show Debug Console', run: () => { state.panelVisible = true; state.activePanelTab = 'debug'; applyLayoutVisibility(); renderPanelTabs(); renderPanelContent(); } },
  { id: 'panel.terminal', label: 'View: Toggle Terminal', accel: 'Ctrl+`', run: () => { if (state.panelVisible && state.activePanelTab === 'terminal') { state.panelVisible = false; } else { state.panelVisible = true; state.activePanelTab = 'terminal'; } applyLayoutVisibility(); if (state.panelVisible) { renderPanelTabs(); renderPanelContent(); } } },
  { id: 'panel.ports', label: 'View: Show Ports', run: () => { state.panelVisible = true; state.activePanelTab = 'ports'; applyLayoutVisibility(); renderPanelTabs(); renderPanelContent(); refreshPorts(); } },

  { id: 'terminal.new', label: 'Terminal: Create New Terminal (PowerShell)', accel: 'Ctrl+Shift+`', run: () => { state.panelVisible = true; state.activePanelTab = 'terminal'; applyLayoutVisibility(); renderPanelTabs(); createTerminal('powershell.exe'); } },
  { id: 'terminal.newCmd', label: 'Terminal: Create New Command Prompt (CMD)', run: () => { state.panelVisible = true; state.activePanelTab = 'terminal'; applyLayoutVisibility(); renderPanelTabs(); createTerminal('cmd.exe'); } },
  { id: 'terminal.clear', label: 'Terminal: Clear', run: () => { const t = state.terminals.find((x) => x.id === state.activeTerminalId); if (t) { t.term.clear(); api.terminalPrompt(t.id); } } },
  { id: 'terminal.kill', label: 'Terminal: Kill Active Terminal', run: () => { const idx = state.terminals.findIndex((x) => x.id === state.activeTerminalId); if (idx < 0) return; const [t] = state.terminals.splice(idx, 1); api.terminalKill(t.id); t.term.dispose(); t.el.remove(); state.activeTerminalId = state.terminals[0]?.id || null; updateTerminalDom(); } },

  { id: 'run.activeFile', label: 'Run: Run Active File', accel: 'Ctrl+F5', run: async () => { const t = getActiveTab(); if (!t || t.kind !== 'file' || t.untitled) return notify('Save and open a file to run it.', 'warning'); if (t.path.toLowerCase().endsWith('.html')) return api.openFileInBrowser(t.path); const info = await api.getRunCommand(t.path); if (!info) return notify(`No runner configured for ${basename(t.path)}.`, 'warning'); sendCommandToTerminal(info.command); } },
  { id: 'run.openInBrowser', label: 'Run: Open Active File in Browser', run: () => { const t = getActiveTab(); if (t?.kind === 'file' && !t.untitled) api.openFileInBrowser(t.path); } },

  { id: 'nav.back', label: 'Go: Back', accel: 'Alt+Left', run: () => { if (state.navIndex > 0) { state.navIndex--; updateNavArrows(); openFileInEditor(state.navHistory[state.navIndex]); } } },
  { id: 'nav.forward', label: 'Go: Forward', accel: 'Alt+Right', run: () => { if (state.navIndex < state.navHistory.length - 1) { state.navIndex++; updateNavArrows(); openFileInEditor(state.navHistory[state.navIndex]); } } },

  { id: 'palette.commands', label: 'Show All Commands', accel: 'Ctrl+Shift+P', run: () => openPalette('>') },
  { id: 'palette.files', label: 'Go to File...', accel: 'Ctrl+P', run: () => openPalette('') },
  { id: 'palette.symbols', label: 'Go to Symbol in Editor...', accel: 'Ctrl+Shift+O', run: () => openPalette('@') },
  { id: 'palette.line', label: 'Go to Line/Column...', accel: 'Ctrl+G', run: () => openPalette(':') },

  { id: 'settings.open', label: 'Preferences: Open Settings (UI)', accel: 'Ctrl+,', run: () => openSpecialTab('settings', 'Settings', 'settings-gear') },
  { id: 'settings.openJson', label: 'Preferences: Open User Settings (JSON)', run: () => { if (state.settingsPath) openFileInEditor(state.settingsPath); } },
  { id: 'theme.pick', label: 'Preferences: Color Theme', run: () => openThemePicker() },
  { id: 'theme.toggleModernUI', label: 'Preferences: Toggle 2026 Floating Cards UI', run: () => updateSetting('workbench.modernFloatingUI', !state.settings['workbench.modernFloatingUI']) },
  { id: 'git.init', label: 'Git: Initialize Repository', run: async () => { if (!state.workspace) return; await api.gitInit(state.workspace.path); refreshGit(); } },
  { id: 'git.branch', label: 'Git: Checkout Branch...', run: () => openBranchPicker() },
  { id: 'markdown.preview', label: 'Markdown: Open Preview to the Side', run: () => { const t = getActiveTab(); if (t?.kind === 'file') openMarkdownPreview(t.path); } },

  { id: 'help.welcome', label: 'Help: Welcome', run: () => openWelcomeTab() },
  { id: 'help.shortcuts', label: 'Preferences: Open Keyboard Shortcuts', accel: 'Ctrl+K Ctrl+S', run: () => openSpecialTab('shortcuts', 'Keyboard Shortcuts', 'keyboard') },
  { id: 'help.about', label: 'Help: About CodeStudio', run: () => notify(`CodeStudio 1.0.0 — Clean-room desktop editor built on Electron ${api.versions.electron}, Monaco Editor, xterm.js & Codicons (informed by REA analysis of VS Code 1.151.1).`) },

  { id: 'window.new', label: 'Window: New Window', accel: 'Ctrl+Shift+N', run: () => api.newWindow() },
  { id: 'window.close', label: 'Window: Close Window', run: () => api.closeWindow() },
  { id: 'window.fullscreen', label: 'View: Toggle Full Screen', accel: 'F11', run: () => api.toggleFullScreen() },
  { id: 'window.reload', label: 'Developer: Reload Window', run: () => api.reloadWindow() },
  { id: 'window.devtools', label: 'Developer: Toggle Developer Tools', accel: 'Ctrl+Shift+I', run: () => api.toggleDevTools() },
];

function runCommand(id) {
  const cmd = COMMANDS.find((c) => c.id === id);
  if (!cmd) return;
  state.recentCommands = [id, ...state.recentCommands.filter((x) => x !== id)].slice(0, 12);
  api.updateState({ recentCommands: state.recentCommands });
  cmd.run();
}

function fuzzyScore(query, text) {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 1;
  const idx = t.indexOf(q);
  if (idx >= 0) return 100 - idx + q.length * 2;
  let qi = 0;
  let score = 0;
  for (let i = 0; i < t.length && qi < q.length; i++) {
    if (t[i] === q[qi]) { score += 5; qi++; }
  }
  return qi === q.length ? score : 0;
}

function openPalette(prefix = '') {
  const backdrop = document.getElementById('palette-backdrop');
  const input = document.getElementById('palette-input');
  input.value = prefix;
  backdrop.classList.remove('hidden');
  input.focus();
  currentPalette = { custom: null, items: [], selectedIdx: 0 };
  updatePaletteItems();
}

function openCustomPalette({ placeholder, items, onHighlight, onPick, onClose }) {
  const backdrop = document.getElementById('palette-backdrop');
  const input = document.getElementById('palette-input');
  input.placeholder = placeholder;
  input.value = '';
  backdrop.classList.remove('hidden');
  input.focus();
  currentPalette = { custom: { items, onHighlight, onPick, onClose }, items: [...items], selectedIdx: 0 };
  renderPaletteList();
}

function closePalette(restore = true) {
  document.getElementById('palette-backdrop').classList.add('hidden');
  if (restore && currentPalette?.custom?.onClose) currentPalette.custom.onClose();
  currentPalette = null;
}

function updatePaletteItems() {
  if (!currentPalette) return;
  const raw = document.getElementById('palette-input').value;

  if (currentPalette.custom) {
    const q = raw.trim();
    currentPalette.items = currentPalette.custom.items
      .map((item) => ({ item, score: fuzzyScore(q, item.label + ' ' + (item.detail || '')) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.item);
    currentPalette.selectedIdx = 0;
    renderPaletteList();
    return;
  }

  if (raw.startsWith('>')) {
    const q = raw.slice(1).trim();
    currentPalette.items = COMMANDS
      .map((c) => {
        const recentBoost = state.recentCommands.indexOf(c.id);
        const s = fuzzyScore(q, c.label);
        return { c, score: s > 0 ? s + (recentBoost >= 0 && !q ? 30 - recentBoost : 0) : 0 };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .map(({ c }) => ({ label: c.label, accel: c.accel || '', icon: 'chevron-right', run: () => runCommand(c.id) }));
  } else if (raw.startsWith(':')) {
    const lineNum = parseInt(raw.slice(1).trim(), 10);
    currentPalette.items = [{
      label: Number.isFinite(lineNum) ? `Go to line ${lineNum}` : 'Type a line number to jump to',
      icon: 'go-to-file',
      run: () => {
        const g = getActiveGroup();
        if (Number.isFinite(lineNum) && g.editor) {
          g.editor.revealLineInCenter(lineNum);
          g.editor.setPosition({ lineNumber: lineNum, column: 1 });
          g.editor.focus();
        }
      },
    }];
  } else if (raw.startsWith('@')) {
    const q = raw.slice(1).trim();
    const active = getActiveTab();
    const entry = active?.kind === 'file' ? state.models.get(active.path) : null;
    const syms = entry ? extractSymbols(entry.model.getValue(), entry.language) : [];
    currentPalette.items = syms
      .map((s) => ({ s, score: fuzzyScore(q, s.name) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .map(({ s }) => ({
        label: s.name,
        detail: `Line ${s.line}`,
        icon: symbolIcon(s.kind).replace('codicon-', ''),
        run: () => jumpToLocation(active.path, s.line, s.column),
      }));
  } else if (raw.startsWith('?')) {
    currentPalette.items = [
      { label: '>  Show and run commands', run: () => { document.getElementById('palette-input').value = '>'; updatePaletteItems(); } },
      { label: ':  Go to line in active editor', run: () => { document.getElementById('palette-input').value = ':'; updatePaletteItems(); } },
      { label: '@  Go to symbol in active editor', run: () => { document.getElementById('palette-input').value = '@'; updatePaletteItems(); } },
    ];
  } else {
    const q = raw.trim();
    currentPalette.items = state.allFiles
      .map((f) => ({ f, score: fuzzyScore(q, f.relativePath) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 60)
      .map(({ f }) => ({
        label: f.name,
        detail: dirname(f.relativePath),
        fileName: f.name,
        run: () => openFileInEditor(f.path),
      }));
    if (!currentPalette.items.length && !q) {
      currentPalette.items = [
        { label: 'Type > to run a command', icon: 'terminal-cmd', run: () => { document.getElementById('palette-input').value = '>'; updatePaletteItems(); } },
        ...(state.workspace ? [] : [{ label: 'Open Folder...', icon: 'folder-opened', run: () => runCommand('file.openFolder') }]),
      ];
    }
  }
  currentPalette.selectedIdx = 0;
  renderPaletteList();
}

function renderPaletteList() {
  const listEl = document.getElementById('palette-list');
  listEl.innerHTML = '';
  if (!currentPalette || !currentPalette.items.length) {
    listEl.innerHTML = '<div style="padding:10px 14px;color:var(--fg-muted);font-size:12.5px;">No matching results</div>';
    return;
  }
  currentPalette.items.forEach((item, idx) => {
    const el = document.createElement('div');
    el.className = 'palette-item' + (idx === currentPalette.selectedIdx ? ' selected' : '');
    const iconHtml = item.fileName ? fileIcon(item.fileName) : item.icon ? codicon(item.icon) : '';
    el.innerHTML = `
      <div class="palette-item-main">
        ${iconHtml}
        <span class="palette-item-label">${escapeHtml(item.label)}</span>
        ${item.detail ? `<span class="palette-item-detail">${escapeHtml(item.detail)}</span>` : ''}
      </div>
      ${item.accel ? `<span class="palette-item-accel">${escapeHtml(item.accel)}</span>` : ''}
    `;
    el.onclick = () => pickPaletteItem(idx);
    listEl.appendChild(el);
  });
  const sel = listEl.querySelector('.selected');
  sel?.scrollIntoView({ block: 'nearest' });
}

function pickPaletteItem(idx) {
  if (!currentPalette) return;
  const item = currentPalette.items[idx];
  if (!item) return;
  const customPick = currentPalette.custom?.onPick;
  const keepOpen = item.label.startsWith('>  ') || item.label.startsWith(':  ') || item.label.startsWith('@  ');
  if (!keepOpen) closePalette(false);
  if (customPick) customPick(item);
  else if (item.run) item.run();
}

function openThemePicker() {
  const prevTheme = state.settings['workbench.colorTheme'] || 'Dark Modern';
  openCustomPalette({
    placeholder: 'Select Color Theme (arrows preview live, Enter confirms, Esc cancels)',
    items: THEMES.map((t) => ({ id: t.id, label: t.id, detail: t.isLight ? 'Light' : 'Dark', icon: 'color-mode' })),
    onHighlight: (item) => applyTheme(item.id, false),
    onPick: (item) => updateSetting('workbench.colorTheme', item.id),
    onClose: () => applyTheme(prevTheme, false),
  });
}

function openLanguagePicker() {
  const active = getActiveTab();
  if (active?.kind !== 'file') return;
  const entry = state.models.get(active.path);
  const langs = ['plaintext', 'javascript', 'typescript', 'json', 'html', 'css', 'scss', 'markdown', 'python', 'java', 'c', 'cpp', 'csharp', 'go', 'rust', 'php', 'sql', 'xml', 'yaml', 'ini', 'shell', 'powershell', 'bat'];
  openCustomPalette({
    placeholder: 'Select Language Mode',
    items: langs.map((l) => ({ id: l, label: l, icon: 'code' })),
    onPick: (item) => {
      monaco.editor.setModelLanguage(entry.model, item.id);
      entry.language = item.id;
      updateStatusBar();
    },
  });
}

function openBranchPicker() {
  if (!state.git.isRepo) return;
  const items = [
    ...(state.git.branches || []).map((b) => ({ id: b, label: b, detail: b === state.git.branch ? 'current' : 'local branch', icon: 'git-branch' })),
    { id: '__NEW__', label: 'Create new branch...', icon: 'add' },
  ];
  openCustomPalette({
    placeholder: 'Select a branch to checkout',
    items,
    onPick: async (item) => {
      if (item.id === '__NEW__') {
        const name = await openInputModal({ title: 'Create Branch', placeholder: 'feature/my-branch', confirmLabel: 'Create' });
        if (!name) return;
        const res = await api.gitCheckout(state.git.repoRoot, name.trim(), true);
        notify(res.ok ? `Created & switched to ${name.trim()}` : (res.stderr || 'Failed'), res.ok ? 'info' : 'error');
      } else {
        const res = await api.gitCheckout(state.git.repoRoot, item.id, false);
        notify(res.ok ? `Switched to ${item.id}` : (res.stderr || 'Failed'), res.ok ? 'info' : 'error');
      }
      await refreshGit();
    },
  });
}

// ==================== KEYBOARD SHORTCUTS ====================
function bindGlobalKeys() {
  window.addEventListener('keydown', (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const shift = e.shiftKey;
    const alt = e.altKey;
    const key = e.key.toLowerCase();

    if (currentPalette) {
      if (key === 'escape') { e.preventDefault(); closePalette(true); return; }
      if (key === 'arrowdown') {
        e.preventDefault();
        if (currentPalette.items.length) {
          currentPalette.selectedIdx = (currentPalette.selectedIdx + 1) % currentPalette.items.length;
          renderPaletteList();
          currentPalette.custom?.onHighlight?.(currentPalette.items[currentPalette.selectedIdx]);
        }
        return;
      }
      if (key === 'arrowup') {
        e.preventDefault();
        if (currentPalette.items.length) {
          currentPalette.selectedIdx = (currentPalette.selectedIdx - 1 + currentPalette.items.length) % currentPalette.items.length;
          renderPaletteList();
          currentPalette.custom?.onHighlight?.(currentPalette.items[currentPalette.selectedIdx]);
        }
        return;
      }
      if (key === 'enter') {
        e.preventDefault();
        pickPaletteItem(currentPalette.selectedIdx);
        return;
      }
      return;
    }

    if (e.key === 'F1') { e.preventDefault(); runCommand('palette.commands'); return; }
    if (e.key === 'F11') { e.preventDefault(); runCommand('window.fullscreen'); return; }
    if (ctrl && e.key === 'F5') { e.preventDefault(); runCommand('run.activeFile'); return; }

    if (ctrl && shift && key === 'p') { e.preventDefault(); runCommand('palette.commands'); return; }
    if (ctrl && !shift && !alt && key === 'p') { e.preventDefault(); runCommand('palette.files'); return; }
    if (ctrl && shift && key === 'o') { e.preventDefault(); runCommand('palette.symbols'); return; }
    if (ctrl && !shift && key === 'g') { e.preventDefault(); runCommand('palette.line'); return; }
    if (ctrl && !shift && key === 's') { e.preventDefault(); runCommand('file.save'); return; }
    if (ctrl && shift && key === 's') { e.preventDefault(); runCommand('file.saveAs'); return; }
    if (ctrl && !shift && key === 'n') { e.preventDefault(); runCommand('file.newUntitled'); return; }
    if (ctrl && shift && key === 'n') { e.preventDefault(); runCommand('window.new'); return; }
    if (ctrl && !shift && key === 'o') { e.preventDefault(); runCommand('file.openFile'); return; }
    if (ctrl && !shift && key === 'w') { e.preventDefault(); runCommand('file.closeTab'); return; }
    if (ctrl && !shift && !alt && key === 'b') { e.preventDefault(); runCommand('view.toggleSidebar'); return; }
    if (ctrl && !shift && alt && key === 'b') { e.preventDefault(); runCommand('view.toggleAuxBar'); return; }
    if (ctrl && !shift && key === 'j') { e.preventDefault(); runCommand('view.togglePanel'); return; }
    if (ctrl && !shift && e.key === '`') { e.preventDefault(); runCommand('panel.terminal'); return; }
    if (ctrl && shift && (e.key === '`' || e.key === '~')) { e.preventDefault(); runCommand('terminal.new'); return; }
    if (ctrl && shift && key === 'e') { e.preventDefault(); runCommand('view.explorer'); return; }
    if (ctrl && shift && key === 'f') { e.preventDefault(); runCommand('view.search'); return; }
    if (ctrl && shift && key === 'h') { e.preventDefault(); runCommand('view.replaceInFiles'); return; }
    if (ctrl && shift && key === 'g') { e.preventDefault(); runCommand('view.scm'); return; }
    if (ctrl && shift && key === 'd') { e.preventDefault(); runCommand('view.run'); return; }
    if (ctrl && shift && key === 'x') { e.preventDefault(); runCommand('view.extensions'); return; }
    if (ctrl && shift && key === 'm') { e.preventDefault(); runCommand('panel.problems'); return; }
    if (ctrl && shift && key === 'i') { e.preventDefault(); runCommand('window.devtools'); return; }
    if (ctrl && key === '\\') { e.preventDefault(); runCommand('editor.splitRight'); return; }
    if (ctrl && key === ',') { e.preventDefault(); runCommand('settings.open'); return; }
    if (alt && key === 'z') { e.preventDefault(); runCommand('editor.toggleWordWrap'); return; }
    if (alt && e.key === 'ArrowLeft') { e.preventDefault(); runCommand('nav.back'); return; }
    if (alt && e.key === 'ArrowRight') { e.preventDefault(); runCommand('nav.forward'); return; }
    if (ctrl && (e.key === '=' || e.key === '+')) { e.preventDefault(); runCommand('view.zoomIn'); return; }
    if (ctrl && e.key === '-') { e.preventDefault(); runCommand('view.zoomOut'); return; }
    if (ctrl && e.key === '0') { e.preventDefault(); runCommand('view.zoomReset'); return; }
  });
}

// ==================== BOOTSTRAP ====================
async function init() {
  const initial = await api.getState();
  state.settings = initial.settings || {};
  state.settingsPath = initial.settingsPath;
  state.notesPath = initial.notesPath;
  state.recentFolders = initial.recentFolders || [];
  state.recentCommands = initial.recentCommands || [];
  state.notesText = await api.getNotes();

  renderMenuBar();
  renderActivityBar();
  setupSashes();
  bindGlobalKeys();

  // Titlebar buttons
  document.getElementById('command-center').onclick = () => runCommand('palette.files');
  document.getElementById('nav-back').onclick = () => runCommand('nav.back');
  document.getElementById('nav-forward').onclick = () => runCommand('nav.forward');
  document.getElementById('toggle-primary-sidebar').onclick = () => runCommand('view.toggleSidebar');
  document.getElementById('toggle-panel').onclick = () => runCommand('view.togglePanel');
  document.getElementById('toggle-secondary-sidebar').onclick = () => runCommand('view.toggleAuxBar');
  document.getElementById('aux-close-btn').onclick = () => runCommand('view.toggleAuxBar');
  document.getElementById('layout-menu-btn').onclick = (e) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    showContextMenu([
      { label: 'Toggle Primary Side Bar', accel: 'Ctrl+B', cmd: 'view.toggleSidebar' },
      { label: 'Toggle Panel', accel: 'Ctrl+J', cmd: 'view.togglePanel' },
      { label: 'Toggle Secondary Side Bar', accel: 'Ctrl+Alt+B', cmd: 'view.toggleAuxBar' },
      { sep: true },
      { label: state.settings['workbench.modernFloatingUI'] ? 'Classic Flat Layout' : '2026 Floating Cards Layout', cmd: 'theme.toggleModernUI' },
    ], r.left - 180, r.bottom + 4);
  };

  // Palette input & backdrop
  document.getElementById('palette-input').addEventListener('input', () => updatePaletteItems());
  document.getElementById('palette-backdrop').addEventListener('mousedown', (e) => {
    if (e.target.id === 'palette-backdrop') closePalette(true);
  });

  // Notifications drawer
  document.getElementById('notif-clear-all').onclick = () => { state.notifications = []; renderNotificationsDrawer(); updateStatusBar(); };
  document.getElementById('notif-close').onclick = () => document.getElementById('notifications-drawer').classList.add('hidden');

  // Dismiss menus on outside click
  window.addEventListener('click', () => closeMenus());

  // Main process events
  api.onWindowFocus((focused) => document.body.classList.toggle('window-inactive', !focused));
  api.onOpenFolderRequest(async (folder) => {
    await openWorkspace(folder);
    // Sync initial terminal cwd if it hasn't been used yet
    const t = state.terminals[0];
    if (t && state.workspace) {
      api.terminalWriteCommand(t.id, `Set-Location -LiteralPath "${state.workspace.path.replace(/"/g, '`"')}"`);
    }
  });
  api.onFsChange(async () => {
    if (!state.workspace) return;
    for (const dir of state.expandedDirs) await refreshDir(dir);
    await refreshAllFiles();
    await refreshGit();
    if (state.activeActivity === 'explorer') renderSidebar();
  });
  api.onTerminalEvent((evt) => {
    const t = state.terminals.find((x) => x.id === evt.id);
    if (!t) return;
    if (evt.type === 'data') {
      t.term.write(evt.data);
    } else if (evt.type === 'exit') {
      t.term.write(`\r\n\x1b[90m[Process exited with code ${evt.code}]\x1b[0m\r\n`);
    }
  });

  applyAllSettings();
  applyLayoutVisibility();
  renderAllEditorGroups();
  renderSidebar();
  renderPanelTabs();
  updateStatusBar();
  updateCommandCenter();

  if (initial.lastFolder) {
    await openWorkspace(initial.lastFolder);
  }
  renderPanelContent();
  logOutput('Main', `CodeStudio ready (Electron ${api.versions.electron}, Chrome ${api.versions.chrome}, Node ${api.versions.node})`, 'info');
}

init();
