import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, 'dist');
const workersDir = path.join(distDir, 'workers');

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(workersDir, { recursive: true });

// 1. Copy HTML shell
fs.copyFileSync(
  path.join(__dirname, 'src', 'renderer', 'index.html'),
  path.join(distDir, 'index.html')
);

// 2. Copy static styles
const cssOut = path.join(distDir, 'styles');
fs.mkdirSync(cssOut, { recursive: true });
for (const file of ['themes.css', 'workbench.css']) {
  fs.copyFileSync(
    path.join(__dirname, 'src', 'renderer', 'styles', file),
    path.join(cssOut, file)
  );
}

// 3. Copy codicons font & css
const codiconsDist = path.join(__dirname, 'node_modules', '@vscode', 'codicons', 'dist');
if (fs.existsSync(codiconsDist)) {
  const target = path.join(distDir, 'codicons');
  fs.mkdirSync(target, { recursive: true });
  for (const f of ['codicon.css', 'codicon.ttf']) {
    const src = path.join(codiconsDist, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(target, f));
  }
}

// 4. Copy xterm css
const xtermCss = path.join(__dirname, 'node_modules', '@xterm', 'xterm', 'css', 'xterm.css');
if (fs.existsSync(xtermCss)) {
  fs.copyFileSync(xtermCss, path.join(cssOut, 'xterm.css'));
}

// 4b. Copy app icon assets
const assetsSrc = path.join(__dirname, 'src', 'assets');
const assetsOut = path.join(distDir, 'assets');
if (fs.existsSync(assetsSrc)) {
  fs.mkdirSync(assetsOut, { recursive: true });
  for (const f of ['icon.png', 'icon.ico']) {
    const src = path.join(assetsSrc, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(assetsOut, f));
  }
}

// 5. Bundle Monaco Editor workers (offline-first, no CDN!)
const workerEntries = [
  ['editor.worker.js', 'node_modules/monaco-editor/esm/vs/editor/editor.worker.js'],
  ['json.worker.js', 'node_modules/monaco-editor/esm/vs/language/json/json.worker.js'],
  ['css.worker.js', 'node_modules/monaco-editor/esm/vs/language/css/css.worker.js'],
  ['html.worker.js', 'node_modules/monaco-editor/esm/vs/language/html/html.worker.js'],
  ['ts.worker.js', 'node_modules/monaco-editor/esm/vs/language/typescript/ts.worker.js'],
];

await Promise.all(
  workerEntries.map(([outName, entry]) =>
    esbuild.build({
      entryPoints: [path.join(__dirname, entry)],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: ['chrome130'],
      outfile: path.join(workersDir, outName),
      minify: true,
      logLevel: 'warning',
    })
  )
);

// 6. Bundle Renderer app (Monaco + xterm + workbench)
await esbuild.build({
  entryPoints: [path.join(__dirname, 'src', 'renderer', 'app.js')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome130'],
  outfile: path.join(distDir, 'app.js'),
  loader: {
    '.ttf': 'file',
    '.woff': 'file',
    '.woff2': 'file',
    '.svg': 'dataurl',
    '.png': 'dataurl',
  },
  assetNames: 'assets/[name]-[hash]',
  minify: false,
  sourcemap: true,
  logLevel: 'warning',
});

console.log('CodeStudio build complete -> dist/');
