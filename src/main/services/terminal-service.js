const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

class TerminalService {
  constructor(sendEvent) {
    this.sendEvent = sendEvent;
    this.sessions = new Map();
    this.nextId = 1;
  }

  _resolveShell(requested) {
    if (process.platform === 'win32') {
      const req = (requested || 'powershell.exe').toLowerCase();
      if (req.includes('cmd')) return { exe: 'cmd.exe', args: ['/Q', '/K'], name: 'cmd' };
      if (req.includes('pwsh')) return { exe: 'pwsh.exe', args: ['-NoLogo', '-NoProfile', '-NoExit', '-Command', '-'], name: 'pwsh' };
      return {
        exe: 'powershell.exe',
        args: ['-NoLogo', '-NoExit', '-Command', '-'],
        name: 'powershell',
      };
    }
    return { exe: requested || process.env.SHELL || '/bin/bash', args: ['-i'], name: 'shell' };
  }

  create(options = {}) {
    const id = `term-${this.nextId++}`;
    const cwd = options.cwd && fs.existsSync(options.cwd) ? options.cwd : process.env.USERPROFILE || process.cwd();
    const shellInfo = this._resolveShell(options.shell);

    const env = {
      ...process.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      FORCE_COLOR: '1',
    };

    const proc = spawn(shellInfo.exe, shellInfo.args, {
      cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const session = {
      id,
      name: options.name || shellInfo.name,
      shell: shellInfo.exe,
      cwd,
      proc,
      closed: false,
      markerSeq: 0,
    };
    this.sessions.set(id, session);

    if (shellInfo.name === 'powershell' || shellInfo.name === 'pwsh') {
      // Configure UTF-8 output and ANSI rendering cleanly without noisy prompts
      const initCmd = [
        'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}',
        'try { $PSStyle.OutputRendering = "Ansi" } catch {}',
        'function global:prompt { Write-Host ("`n" + (Get-Location).Path + "> ") -NoNewline -ForegroundColor Cyan }',
        `Write-Output "__CS_READY__"`,
      ].join('; ');
      proc.stdin.write(initCmd + '\r\n');
    } else if (shellInfo.name === 'cmd') {
      setTimeout(() => {
        if (!session.closed) {
          this.sendEvent({ type: 'data', id, data: `Microsoft Windows Command Prompt\r\n${cwd}> ` });
        }
      }, 60);
    }

    let initialized = shellInfo.name !== 'powershell' && shellInfo.name !== 'pwsh';
    let buffer = '';

    proc.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (!initialized) {
        buffer += text;
        const idx = buffer.indexOf('__CS_READY__');
        if (idx >= 0) {
          initialized = true;
          const rest = buffer.slice(idx + '__CS_READY__'.length).replace(/^\r?\n/, '');
          buffer = '';
          this.sendEvent({
            type: 'data',
            id,
            data: `\x1b[90mCodeStudio Integrated Terminal (${shellInfo.name})\x1b[0m\r\n\x1b[36m${cwd}>\x1b[0m `,
          });
          if (rest) this.sendEvent({ type: 'data', id, data: rest.replace(/\r?\n/g, '\r\n') });
        }
        return;
      }
      this.sendEvent({ type: 'data', id, data: text.replace(/(?<!\r)\n/g, '\r\n') });
    });

    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      this.sendEvent({ type: 'data', id, data: `\x1b[31m${text.replace(/(?<!\r)\n/g, '\r\n')}\x1b[0m` });
    });

    proc.on('error', (err) => {
      this.sendEvent({ type: 'data', id, data: `\r\n\x1b[31mTerminal error: ${err.message}\x1b[0m\r\n` });
    });

    proc.on('exit', (code) => {
      session.closed = true;
      this.sessions.delete(id);
      this.sendEvent({ type: 'exit', id, code: code ?? 0 });
    });

    return { id, name: session.name, shell: session.shell, cwd, pid: proc.pid };
  }

  writeCommand(id, line) {
    const session = this.sessions.get(id);
    if (!session || session.closed) return { ok: false };
    try {
      const text = String(line ?? '');
      const isPs = session.shell.toLowerCase().includes('powershell') || session.shell.toLowerCase().includes('pwsh');
      if (isPs) {
        if (!text.trim()) {
          session.proc.stdin.write('prompt\r\n');
        } else {
          session.proc.stdin.write(`${text}\r\nprompt\r\n`);
        }
      } else {
        session.proc.stdin.write(text + '\r\n');
      }
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  writeRaw(id, data) {
    const session = this.sessions.get(id);
    if (!session || session.closed) return { ok: false };
    try {
      session.proc.stdin.write(String(data ?? ''));
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  interrupt(id) {
    const session = this.sessions.get(id);
    if (!session || session.closed) return { ok: false };
    if (process.platform === 'win32' && session.proc.pid) {
      // Kill active child subprocesses spawned under the shell while keeping the shell alive
      const killer = spawn('powershell.exe', [
        '-NoProfile',
        '-Command',
        `Get-CimInstance Win32_Process -Filter "ParentProcessId=${session.proc.pid}" | ForEach-Object { taskkill /PID $_.ProcessId /T /F 2>$null | Out-Null }`,
      ], { windowsHide: true });
      killer.on('exit', () => {
        if (!session.closed) {
          this.sendEvent({ type: 'data', id, data: '^C\r\n' });
          try { session.proc.stdin.write('prompt\r\n'); } catch {}
        }
      });
      return { ok: true };
    }
    try {
      session.proc.kill('SIGINT');
    } catch {}
    return { ok: true };
  }

  getPrompt(id) {
    const session = this.sessions.get(id);
    if (!session || session.closed) return { ok: false };
    if (session.shell.toLowerCase().includes('powershell') || session.shell.toLowerCase().includes('pwsh')) {
      this.writeCommand(id, 'prompt');
    } else if (session.shell.toLowerCase().includes('cmd')) {
      this.writeCommand(id, 'cd');
    }
    return { ok: true };
  }

  kill(id) {
    const session = this.sessions.get(id);
    if (!session) return { ok: false };
    session.closed = true;
    this.sessions.delete(id);
    try {
      if (process.platform === 'win32' && session.proc.pid) {
        spawn('taskkill', ['/PID', String(session.proc.pid), '/T', '/F'], { windowsHide: true });
      } else {
        session.proc.kill('SIGTERM');
      }
    } catch {}
    return { ok: true };
  }

  killAll() {
    for (const id of [...this.sessions.keys()]) {
      this.kill(id);
    }
  }
}

module.exports = { TerminalService };
