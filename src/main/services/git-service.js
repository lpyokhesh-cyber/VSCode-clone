const { execFile } = require('node:child_process');
const fsp = require('node:fs/promises');
const path = require('node:path');

function runGit(args, cwd) {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, maxBuffer: 10 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          code: error ? error.code : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          error: error ? error.message : null,
        });
      }
    );
  });
}

class GitService {
  async status(rootPath) {
    if (!rootPath) return { isRepo: false };
    const top = await runGit(['rev-parse', '--show-toplevel'], rootPath);
    if (!top.ok) return { isRepo: false };
    const repoRoot = path.resolve(top.stdout.trim());

    const [branchRes, statusRes, branchesRes, remoteRes] = await Promise.all([
      runGit(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot),
      runGit(['status', '--porcelain=v1', '-uall'], repoRoot),
      runGit(['branch', '--list', '--format=%(refname:short)'], repoRoot),
      runGit(['remote'], repoRoot),
    ]);

    const branch = branchRes.ok ? branchRes.stdout.trim() : 'HEAD';
    const branches = branchesRes.ok
      ? branchesRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
      : [];
    const hasRemote = remoteRes.ok && remoteRes.stdout.trim().length > 0;

    const staged = [];
    const unstaged = [];
    const untracked = [];
    const conflicts = [];

    const lines = statusRes.stdout.split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      if (line.length < 4) continue;
      const x = line[0];
      const y = line[1];
      let rel = line.slice(3).trim();
      if (rel.includes(' -> ')) rel = rel.split(' -> ').pop();
      if (rel.startsWith('"') && rel.endsWith('"')) rel = rel.slice(1, -1);
      const fullPath = path.join(repoRoot, rel);

      if (x === '?' && y === '?') {
        untracked.push({ path: fullPath, relativePath: rel, status: 'U', staged: false });
        continue;
      }
      if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) {
        conflicts.push({ path: fullPath, relativePath: rel, status: 'C', staged: false });
        continue;
      }
      if (x !== ' ' && x !== '?') {
        staged.push({ path: fullPath, relativePath: rel, status: x, staged: true });
      }
      if (y !== ' ' && y !== '?') {
        unstaged.push({ path: fullPath, relativePath: rel, status: y, staged: false });
      }
    }

    return {
      isRepo: true,
      repoRoot,
      branch,
      branches,
      hasRemote,
      staged,
      unstaged,
      untracked,
      conflicts,
      totalChanges: staged.length + unstaged.length + untracked.length + conflicts.length,
    };
  }

  async init(rootPath) {
    return runGit(['init'], rootPath);
  }

  async stage(repoRoot, filePaths) {
    if (!filePaths || !filePaths.length) return runGit(['add', '-A'], repoRoot);
    return runGit(['add', '--', ...filePaths.map((p) => path.relative(repoRoot, p))], repoRoot);
  }

  async unstage(repoRoot, filePaths) {
    if (!filePaths || !filePaths.length) return runGit(['reset', 'HEAD'], repoRoot);
    return runGit(['restore', '--staged', '--', ...filePaths.map((p) => path.relative(repoRoot, p))], repoRoot);
  }

  async discard(repoRoot, filePath, isUntracked) {
    if (isUntracked) {
      await fsp.rm(filePath, { recursive: true, force: true });
      return { ok: true };
    }
    return runGit(['checkout', '--', path.relative(repoRoot, filePath)], repoRoot);
  }

  async commit(repoRoot, message) {
    if (!message || !message.trim()) return { ok: false, stderr: 'Commit message is required.' };
    return runGit(['commit', '-m', message.trim()], repoRoot);
  }

  async checkout(repoRoot, branch, create = false) {
    const args = create ? ['checkout', '-b', branch] : ['checkout', branch];
    return runGit(args, repoRoot);
  }

  async pull(repoRoot) {
    return runGit(['pull'], repoRoot);
  }

  async push(repoRoot) {
    return runGit(['push'], repoRoot);
  }

  async diffContents(repoRoot, filePath, staged = false) {
    const rel = path.relative(repoRoot, filePath).replace(/\\/g, '/');
    const origRes = await runGit(['show', staged ? `HEAD:${rel}` : `:${rel}`], repoRoot);
    let original = origRes.ok ? origRes.stdout : '';
    if (!origRes.ok && !staged) {
      const headRes = await runGit(['show', `HEAD:${rel}`], repoRoot);
      if (headRes.ok) original = headRes.stdout;
    }

    let modified = '';
    if (staged) {
      const idxRes = await runGit(['show', `:${rel}`], repoRoot);
      modified = idxRes.ok ? idxRes.stdout : '';
    } else {
      try {
        modified = await fsp.readFile(filePath, 'utf8');
      } catch {
        modified = '';
      }
    }
    return {
      ok: true,
      relativePath: rel,
      original,
      modified,
      staged,
    };
  }

  async fileLog(repoRoot, filePath, limit = 30) {
    const args = [
      'log',
      `-n`,
      String(limit),
      '--pretty=format:%H%x1f%h%x1f%an%x1f%ar%x1f%s',
    ];
    if (filePath) {
      args.push('--', path.relative(repoRoot, filePath));
    }
    const res = await runGit(args, repoRoot);
    if (!res.ok) return { ok: false, commits: [] };
    const commits = res.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [hash, shortHash, author, relativeDate, subject] = line.split('\x1f');
        return { hash, shortHash, author, relativeDate, subject };
      });
    return { ok: true, commits };
  }

  async showCommitFile(repoRoot, hash, filePath) {
    const rel = path.relative(repoRoot, filePath).replace(/\\/g, '/');
    const [prev, cur] = await Promise.all([
      runGit(['show', `${hash}^:${rel}`], repoRoot),
      runGit(['show', `${hash}:${rel}`], repoRoot),
    ]);
    return {
      ok: true,
      original: prev.ok ? prev.stdout : '',
      modified: cur.ok ? cur.stdout : '',
    };
  }
}

module.exports = { GitService };
