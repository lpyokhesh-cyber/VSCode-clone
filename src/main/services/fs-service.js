const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.ico', '.pdf', '.zip', '.gz',
  '.tar', '.7z', '.rar', '.exe', '.dll', '.so', '.dylib', '.bin', '.wasm', '.ttf',
  '.otf', '.woff', '.woff2', '.mp3', '.mp4', '.wav', '.mov', '.avi', '.asar', '.db',
  '.sqlite', '.pyc', '.class', '.o', '.obj', '.lib',
]);

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.ico', '.svg']);

const IGNORED_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', '__pycache__', '.venv', 'venv',
  '.next', '.nuxt', '.cache', 'dist', 'build', 'coverage', '.idea',
]);

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

function isExcludedName(name, excludes) {
  if (!name) return false;
  if (Array.isArray(excludes) && excludes.includes(name)) return true;
  return false;
}

class FsService {
  constructor() {
    this.watcher = null;
    this.watchedRoot = null;
    this.debounceTimer = null;
    this.pendingChanges = new Set();
  }

  async listDirectory(dirPath, options = {}) {
    const excludes = options.excludes || ['.git', '.DS_Store', 'Thumbs.db'];
    const entries = await fsp.readdir(dirPath, { withFileTypes: true });
    const items = [];
    for (const entry of entries) {
      if (isExcludedName(entry.name, excludes)) continue;
      const fullPath = path.join(dirPath, entry.name);
      const isDir = entry.isDirectory();
      let size = 0;
      let mtimeMs = 0;
      try {
        const st = await fsp.stat(fullPath);
        size = st.size;
        mtimeMs = st.mtimeMs;
      } catch {}
      items.push({
        name: entry.name,
        path: fullPath,
        isDirectory: isDir,
        size,
        mtimeMs,
        ext: isDir ? '' : path.extname(entry.name).toLowerCase(),
      });
    }
    items.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
    });
    return items;
  }

  async readFile(filePath) {
    const resolved = path.resolve(filePath);
    const ext = path.extname(resolved).toLowerCase();
    const stat = await fsp.stat(resolved);
    if (IMAGE_EXTS.has(ext) && ext !== '.svg') {
      const buf = await fsp.readFile(resolved);
      const mime = MIME_BY_EXT[ext] || 'application/octet-stream';
      return {
        path: resolved,
        name: path.basename(resolved),
        kind: 'image',
        mime,
        dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        eol: '\n',
      };
    }
    if (stat.size > 8 * 1024 * 1024) {
      return {
        path: resolved,
        name: path.basename(resolved),
        kind: 'binary',
        reason: `File is too large to open in the editor (${(stat.size / (1024 * 1024)).toFixed(1)} MB).`,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      };
    }
    const buf = await fsp.readFile(resolved);
    // Simple binary detection: NUL byte in first 4KB
    const sampleLen = Math.min(buf.length, 4096);
    if (!IMAGE_EXTS.has(ext) && BINARY_EXTS.has(ext)) {
      return {
        path: resolved,
        name: path.basename(resolved),
        kind: 'binary',
        reason: 'Binary file cannot be displayed as text.',
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      };
    }
    for (let i = 0; i < sampleLen; i++) {
      if (buf[i] === 0) {
        return {
          path: resolved,
          name: path.basename(resolved),
          kind: 'binary',
          reason: 'File contains binary bytes and cannot be displayed in the text editor.',
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        };
      }
    }
    const content = buf.toString('utf8');
    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    return {
      path: resolved,
      name: path.basename(resolved),
      kind: ext === '.svg' ? 'svg' : 'text',
      content,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      eol,
      encoding: 'UTF-8',
    };
  }

  async writeFile(filePath, content) {
    const resolved = path.resolve(filePath);
    await fsp.mkdir(path.dirname(resolved), { recursive: true });
    await fsp.writeFile(resolved, String(content ?? ''), 'utf8');
    const st = await fsp.stat(resolved);
    return { ok: true, path: resolved, size: st.size, mtimeMs: st.mtimeMs };
  }

  async createFile(filePath, content = '') {
    const resolved = path.resolve(filePath);
    if (fs.existsSync(resolved)) {
      throw new Error(`A file or folder already exists at ${resolved}`);
    }
    await fsp.mkdir(path.dirname(resolved), { recursive: true });
    await fsp.writeFile(resolved, content, 'utf8');
    return { ok: true, path: resolved };
  }

  async createFolder(folderPath) {
    const resolved = path.resolve(folderPath);
    await fsp.mkdir(resolved, { recursive: true });
    return { ok: true, path: resolved };
  }

  async rename(oldPath, newPath) {
    const src = path.resolve(oldPath);
    const dst = path.resolve(newPath);
    if (fs.existsSync(dst) && src.toLowerCase() !== dst.toLowerCase()) {
      throw new Error(`Destination already exists: ${path.basename(dst)}`);
    }
    await fsp.rename(src, dst);
    return { ok: true, oldPath: src, newPath: dst };
  }

  async delete(targetPath) {
    const resolved = path.resolve(targetPath);
    await fsp.rm(resolved, { recursive: true, force: true });
    return { ok: true, path: resolved };
  }

  async listAllFiles(rootPath, options = {}) {
    const maxFiles = options.maxFiles || 5000;
    const results = [];
    const root = path.resolve(rootPath);
    const includeIgnored = Boolean(options.includeIgnored);

    async function walk(dir) {
      if (results.length >= maxFiles) return;
      let entries;
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (results.length >= maxFiles) return;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!includeIgnored && IGNORED_DIRS.has(entry.name)) continue;
          await walk(full);
        } else {
          results.push({
            path: full,
            relativePath: path.relative(root, full).replace(/\\/g, '/'),
            name: entry.name,
            ext: path.extname(entry.name).toLowerCase(),
          });
        }
      }
    }

    await walk(root);
    return { files: results, truncated: results.length >= maxFiles };
  }

  _globToRegex(glob) {
    const parts = glob
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!parts.length) return null;
    const regexes = parts.map((p) => {
      const normalized = p.replace(/\\/g, '/');
      const escaped = normalized
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*/g, '___GLOBSTAR___')
        .replace(/\*/g, '[^/]*')
        .replace(/\?/g, '.')
        .replace(/___GLOBSTAR___/g, '.*');
      return new RegExp(normalized.includes('/') ? `(^|/)${escaped}$` : `(^|/)${escaped}$`, 'i');
    });
    return regexes;
  }

  async searchInWorkspace(rootPath, params) {
    const {
      query = '',
      caseSensitive = false,
      wholeWord = false,
      isRegex = false,
      includeGlob = '',
      excludeGlob = '',
      maxResults = 1500,
    } = params || {};

    if (!query) return { results: [], totalMatches: 0, totalFiles: 0, truncated: false };

    let re;
    try {
      let source = isRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (wholeWord) source = `\\b(?:${source})\\b`;
      re = new RegExp(source, caseSensitive ? 'g' : 'gi');
    } catch (err) {
      return { error: `Invalid regular expression: ${err.message}`, results: [], totalMatches: 0, totalFiles: 0 };
    }

    const incMatchers = this._globToRegex(includeGlob);
    const excMatchers = this._globToRegex(excludeGlob);
    const { files } = await this.listAllFiles(rootPath, { maxFiles: 4000 });

    const results = [];
    let totalMatches = 0;
    let truncated = false;

    for (const file of files) {
      if (totalMatches >= maxResults) {
        truncated = true;
        break;
      }
      if (BINARY_EXTS.has(file.ext)) continue;
      if (incMatchers && !incMatchers.some((m) => m.test(file.relativePath))) continue;
      if (excMatchers && excMatchers.some((m) => m.test(file.relativePath))) continue;

      let stat;
      try {
        stat = await fsp.stat(file.path);
        if (stat.size > 2 * 1024 * 1024) continue;
      } catch {
        continue;
      }

      let content;
      try {
        content = await fsp.readFile(file.path, 'utf8');
      } catch {
        continue;
      }
      if (content.includes('\0')) continue;

      const lines = content.split(/\r?\n/);
      const matches = [];
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(line)) !== null) {
          if (m[0].length === 0) {
            re.lastIndex++;
            continue;
          }
          matches.push({
            line: i + 1,
            column: m.index + 1,
            length: m[0].length,
            preview: line.length > 260 ? line.slice(Math.max(0, m.index - 40), m.index + m[0].length + 120) : line,
            previewOffset: line.length > 260 ? Math.max(0, m.index - 40) : 0,
            matchText: m[0],
          });
          totalMatches++;
          if (totalMatches >= maxResults) {
            truncated = true;
            break;
          }
        }
        if (truncated) break;
      }

      if (matches.length) {
        results.push({
          path: file.path,
          relativePath: file.relativePath,
          name: file.name,
          matches,
        });
      }
    }

    return { results, totalMatches, totalFiles: results.length, truncated };
  }

  async replaceInWorkspace(rootPath, params) {
    const {
      query = '',
      replacement = '',
      caseSensitive = false,
      wholeWord = false,
      isRegex = false,
      includeGlob = '',
      excludeGlob = '',
      filePaths = null,
    } = params || {};

    if (!query) return { ok: true, replacedCount: 0, filesChanged: [] };

    let source = isRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (wholeWord) source = `\\b(?:${source})\\b`;
    const re = new RegExp(source, caseSensitive ? 'g' : 'gi');

    let targetFiles;
    if (Array.isArray(filePaths) && filePaths.length) {
      targetFiles = filePaths.map((p) => ({ path: path.resolve(p), relativePath: path.relative(rootPath, p), ext: path.extname(p).toLowerCase() }));
    } else {
      const incMatchers = this._globToRegex(includeGlob);
      const excMatchers = this._globToRegex(excludeGlob);
      const listed = await this.listAllFiles(rootPath, { maxFiles: 4000 });
      targetFiles = listed.files.filter((file) => {
        if (BINARY_EXTS.has(file.ext)) return false;
        if (incMatchers && !incMatchers.some((m) => m.test(file.relativePath))) return false;
        if (excMatchers && excMatchers.some((m) => m.test(file.relativePath))) return false;
        return true;
      });
    }

    let replacedCount = 0;
    const filesChanged = [];
    for (const file of targetFiles) {
      let content;
      try {
        content = await fsp.readFile(file.path, 'utf8');
      } catch {
        continue;
      }
      if (content.includes('\0')) continue;
      let fileCount = 0;
      const next = content.replace(re, () => {
        fileCount++;
        return replacement;
      });
      if (fileCount > 0 && next !== content) {
        await fsp.writeFile(file.path, next, 'utf8');
        replacedCount += fileCount;
        filesChanged.push(file.path);
      }
    }
    return { ok: true, replacedCount, filesChanged };
  }

  watch(rootPath, onChange) {
    this.unwatch();
    if (!rootPath || !fs.existsSync(rootPath)) return;
    this.watchedRoot = path.resolve(rootPath);
    try {
      this.watcher = fs.watch(this.watchedRoot, { recursive: true }, (_event, filename) => {
        if (!filename) return;
        const normalized = filename.replace(/\\/g, '/');
        if (normalized.startsWith('.git/') || normalized === '.git' || normalized.includes('node_modules/')) return;
        this.pendingChanges.add(path.join(this.watchedRoot, filename));
        clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
          const changed = [...this.pendingChanges];
          this.pendingChanges.clear();
          onChange({ root: this.watchedRoot, changed });
        }, 250);
      });
      this.watcher.on('error', () => {});
    } catch {}
  }

  unwatch() {
    clearTimeout(this.debounceTimer);
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {}
      this.watcher = null;
    }
    this.watchedRoot = null;
  }
}

module.exports = { FsService, BINARY_EXTS, IMAGE_EXTS };
