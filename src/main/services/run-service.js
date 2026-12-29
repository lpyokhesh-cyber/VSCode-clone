const { execFile } = require('node:child_process');
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

class RunService {
  async listWorkspaceScripts(rootPath) {
    if (!rootPath) return { scripts: [], configs: [] };
    const scripts = [];
    const pkgPath = path.join(rootPath, 'package.json');
    try {
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(await fsp.readFile(pkgPath, 'utf8'));
        if (pkg.scripts && typeof pkg.scripts === 'object') {
          for (const [name, cmd] of Object.entries(pkg.scripts)) {
            scripts.push({ name, command: String(cmd), runCommand: `npm run ${name}`, source: 'package.json' });
          }
        }
      }
    } catch {}
    return { scripts };
  }

  getRunCommandForFile(filePath) {
    if (!filePath) return null;
    const ext = path.extname(filePath).toLowerCase();
    const quoted = `"${filePath}"`;
    switch (ext) {
      case '.js':
      case '.mjs':
      case '.cjs':
        return { command: `node ${quoted}`, runtime: 'Node.js' };
      case '.ts':
        return { command: `node --experimental-strip-types ${quoted}`, runtime: 'Node.js (TS)' };
      case '.py':
        return { command: `python ${quoted}`, runtime: 'Python' };
      case '.ps1':
        return { command: `powershell -ExecutionPolicy Bypass -File ${quoted}`, runtime: 'PowerShell' };
      case '.bat':
      case '.cmd':
        return { command: `cmd /c ${quoted}`, runtime: 'Batch' };
      case '.sh':
        return { command: `bash ${quoted}`, runtime: 'Bash' };
      default:
        return null;
    }
  }

  listListeningPorts() {
    return new Promise((resolve) => {
      if (process.platform === 'win32') {
        execFile('netstat', ['-ano', '-p', 'TCP'], { windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
          if (err) return resolve({ ports: [] });
          const seen = new Set();
          const ports = [];
          for (const line of String(stdout).split(/\r?\n/)) {
            if (!line.includes('LISTENING')) continue;
            const cols = line.trim().split(/\s+/);
            if (cols.length < 5) continue;
            const local = cols[1];
            const pid = cols[4];
            const portStr = local.slice(local.lastIndexOf(':') + 1);
            const port = Number(portStr);
            if (!Number.isInteger(port) || port <= 0 || seen.has(port)) continue;
            if (port < 1024 && port !== 80 && port !== 443) continue;
            seen.add(port);
            ports.push({ port, localAddress: local, pid, url: `http://localhost:${port}` });
          }
          ports.sort((a, b) => a.port - b.port);
          resolve({ ports: ports.slice(0, 40) });
        });
      } else {
        resolve({ ports: [] });
      }
    });
  }

  async listLocalExtensions() {
    const extDir = path.join(os.homedir(), '.vscode', 'extensions');
    const items = [];
    try {
      if (!fs.existsSync(extDir)) return { exists: false, path: extDir, extensions: [] };
      const entries = await fsp.readdir(extDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const pkgPath = path.join(extDir, entry.name, 'package.json');
        if (!fs.existsSync(pkgPath)) continue;
        try {
          const pkg = JSON.parse(await fsp.readFile(pkgPath, 'utf8'));
          items.push({
            id: `${pkg.publisher || 'local'}.${pkg.name}`,
            name: pkg.displayName && !pkg.displayName.startsWith('%') ? pkg.displayName : pkg.name,
            publisher: pkg.publisher || 'local',
            version: pkg.version || '0.0.0',
            description: pkg.description && !pkg.description.startsWith('%') ? pkg.description : 'Installed local extension metadata',
            path: path.join(extDir, entry.name),
          });
        } catch {}
      }
    } catch {}
    return { exists: true, path: extDir, extensions: items };
  }
}

module.exports = { RunService };
