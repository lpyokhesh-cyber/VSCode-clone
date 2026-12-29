# CodeStudio

A clean-room desktop code editor built with **Electron**, **Monaco Editor**, **`@xterm/xterm`**, and **`@vscode/codicons`**, informed by REA static architectural analysis of locally installed Visual Studio Code `1.151.1`.

All editor workers, icons, and styles are bundled locally into `dist/` so the app runs offline with no CDN dependencies.

## Prerequisites

- **Windows** (primary target — see [Platform Notes](#platform-notes) for macOS/Linux caveats)
- **Node.js** (with **npm**) — internet access is required once during `npm install` to download Electron and esbuild binaries
- **Git** on `PATH` *(optional — required for Source Control and Timeline history)*
- Language runtimes such as `node`, `python`, or `bash` on `PATH` *(optional — used by **Run Active File**)*

## Quick Start

```bash
git clone https://github.com/lpyokhesh-cyber/VSCode-clone.git
cd VSCode-clone
npm install
npm start
```

`npm start` builds the renderer and Monaco workers into `dist/` and then launches CodeStudio.

> **Tip:** If your environment blocks dependency install scripts, allow scripts for `electron` and `esbuild` so their binaries can be downloaded (already listed under `allowScripts` in `package.json`).

## Scripts

| Command | Description |
| --- | --- |
| `npm run build` | Clean-builds `dist/` (HTML, CSS, codicons, app icon, Monaco workers, and renderer bundle) |
| `npm start` | Runs `npm run build` and launches CodeStudio via `scripts/launch.mjs` |
| `npm run dev` | Launches CodeStudio without rebuilding (requires `dist/` from an earlier build) |

### Open a folder directly

After building once, pass any project path as an argument:

```powershell
npm run dev -- "C:\path\to\your\project"
```

Or with Electron directly:

```powershell
npx electron . "C:\path\to\your\project"
```

*(Using `scripts/launch.mjs` via `npm start` / `npm run dev` is recommended when launching from an integrated terminal because it strips `ELECTRON_RUN_AS_NODE` automatically.)*

## Features

- **VS Code-Style Workbench Layout:** Custom `35px` title bar with menus (`File`, `Edit`, `Selection`, `View`, `Go`, `Run`, `Terminal`, `Help`), Command Center, navigation arrows, layout toggles, native Windows caption buttons (`titleBarOverlay`), `48px` Activity Bar, resizable Primary & Secondary Side Bars, Split Editor Groups, Breadcrumbs, Bottom Panel, and `22px` Status Bar.
- **6 Themes + 2026 Floating Cards Mode:** `Dark Modern`, `Dark 2026`, `Dark+`, `Light Modern`, `Default High Contrast`, and `Default High Contrast Light`, plus toggleable **2026 Floating Cards UI** (`4px` margins, `8px` rounded corners, `1px` borders).
- **Monaco Editor:** Syntax highlighting for 25+ languages, offline IntelliSense & diagnostics for JS/TS/JSON/HTML/CSS, minimap, sticky scroll, bracket pair colorization, multi-cursor, folding, find/replace, diff editor, and formatting.
- **Workspace & File Operations:** Open Folder/File, lazy Explorer tree, New File/Folder, Rename, Delete, Reveal in Explorer, live `fs.watch` updates, dirty indicators, Auto Save, and Save All.
- **Search & Replace:** Project-wide text/regex/case/whole-word search with include/exclude globs and Replace All.
- **Git Integration:** Status badges, Stage/Unstage/Discard, Commit, Branch switcher/creator, Pull/Push, Initialize Repository, side-by-side Diff Editor, and file Timeline commit history.
- **Integrated Terminal:** Multi-tab `@xterm/xterm` terminal backed by persistent PowerShell and Command Prompt sessions with history, ANSI colors, clear, kill, and `Ctrl+C` interrupt.
- **Extra Workbench Tools:** Live Markdown Preview, Image Preview, Settings UI + JSON editor, Keyboard Shortcuts viewer, Command Palette & Quick Open (`>`, `:`, `@`, `?`), Problems aggregation, Output channels, Debug Console REPL, Listening Ports inspector, Run Active File & npm scripts, and a read-only local `~/.vscode/extensions` viewer.

## Common Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+P` | Quick Open / Go to File (`>`, `:`, `@`, `?` prefixes) |
| `Ctrl+Shift+P` / `F1` | Command Palette |
| `Ctrl+Shift+O` | Go to Symbol in Editor |
| `Ctrl+G` | Go to Line / Column |
| `Ctrl+S` / `Ctrl+Shift+S` | Save / Save As |
| `Ctrl+W` | Close Editor |
| `Ctrl+\` | Split Editor Right |
| `Ctrl+B` / `Ctrl+Alt+B` | Toggle Primary / Secondary Side Bar |
| `Ctrl+J` | Toggle Bottom Panel |
| `` Ctrl+` `` / `` Ctrl+Shift+` `` | Toggle Terminal / New Terminal |
| `Ctrl+Shift+E` | Explorer |
| `Ctrl+Shift+F` / `Ctrl+Shift+H` | Search / Replace in Files |
| `Ctrl+Shift+G` | Source Control |
| `Ctrl+Shift+D` | Run and Debug |
| `Ctrl+Shift+X` | Extensions & Features |
| `Ctrl+Shift+M` | Problems Panel |
| `Ctrl+F5` | Run Active File |
| `Ctrl+,` | Open Settings (UI) |
| `Alt+Z` | Toggle Word Wrap |

Menu items for **Open Folder** (`File` menu) and **Keyboard Shortcuts** (`Help` menu / gear icon) are also available from the Command Palette.

## Project Structure

```text
build.mjs                 esbuild bundler for renderer, Monaco workers, and static assets
scripts/launch.mjs        Electron launcher (clears ELECTRON_RUN_AS_NODE)
src/
  assets/                 App icons (icon.png, icon.ico)
  main/
    main.js               Window lifecycle, title bar overlay, and IPC handlers
    preload.js            Secure contextBridge API (window.codestudio)
    services/             fs, git, terminal, state, and run/environment services
  renderer/
    index.html            Workbench shell and CSP
    app.js                Workbench state, UI views, editors, terminal, and commands
    icons.js              File badges, codicon helpers, and extension-to-language map
    markdown.js           Markdown preview renderer
    outline.js            Symbol extractor for Outline and Go to Symbol
    settings-schema.js    Settings UI definitions
    themes.js             Monaco and xterm theme definitions
    styles/               CSS theme tokens and workbench layout styles
```

## Platform Notes

CodeStudio is currently built and tested primarily on **Windows**. On macOS or Linux, a few Windows-specific behaviors still exist:

- Creating/renaming entries in Explorer uses `\` path separators.
- Opening a folder via CLI sends a PowerShell `Set-Location` command to the initial terminal.
- The Default Shell setting only lists `powershell.exe`, `cmd.exe`, and `pwsh.exe`.
- Title bar right padding (`142px`) is sized for Windows caption buttons rather than macOS traffic lights.
- The Listening Ports panel uses `netstat` on Windows and returns an empty list elsewhere.
- The integrated terminal uses piped child processes instead of `node-pty`, so full-screen interactive CLI apps (like `vim` or `less`) are not supported.

## License

MIT
