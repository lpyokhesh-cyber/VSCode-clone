// Crisp file-type icon badges + codicon helpers

export function codicon(name, extraClass = '') {
  return `<span class="codicon codicon-${name}${extraClass ? ' ' + extraClass : ''}"></span>`;
}

const FILE_BADGES = {
  '.js': { label: 'JS', color: '#f1e05a' },
  '.mjs': { label: 'JS', color: '#f1e05a' },
  '.cjs': { label: 'JS', color: '#f1e05a' },
  '.jsx': { label: 'JSX', color: '#61dafb' },
  '.ts': { label: 'TS', color: '#3178c6' },
  '.mts': { label: 'TS', color: '#3178c6' },
  '.tsx': { label: 'TSX', color: '#61dafb' },
  '.json': { label: '{}', color: '#cbcb41' },
  '.html': { label: '<>', color: '#e34c26' },
  '.htm': { label: '<>', color: '#e34c26' },
  '.css': { label: '#', color: '#519aba' },
  '.scss': { label: 'S', color: '#cc6699' },
  '.less': { label: 'L', color: '#563d7c' },
  '.py': { label: 'PY', color: '#3572a5' },
  '.java': { label: 'J', color: '#cc3e44' },
  '.c': { label: 'C', color: '#519aba' },
  '.h': { label: 'H', color: '#a074c4' },
  '.cpp': { label: 'C+', color: '#519aba' },
  '.cs': { label: 'C#', color: '#519aba' },
  '.go': { label: 'GO', color: '#00add8' },
  '.rs': { label: 'RS', color: '#dea584' },
  '.rb': { label: 'RB', color: '#cc3e44' },
  '.php': { label: 'PHP', color: '#a074c4' },
  '.sh': { label: '$_', color: '#89e051' },
  '.ps1': { label: 'PS', color: '#4295db' },
  '.bat': { label: 'BAT', color: '#c1f12e' },
  '.cmd': { label: 'CMD', color: '#c1f12e' },
  '.md': { label: 'M↓', color: '#519aba' },
  '.txt': { label: 'TXT', color: '#8c96a4' },
  '.xml': { label: '</>', color: '#e37933' },
  '.yaml': { label: 'Y', color: '#cb171e' },
  '.yml': { label: 'Y', color: '#cb171e' },
  '.toml': { label: 'T', color: '#9c4221' },
  '.sql': { label: 'SQL', color: '#dad8d8' },
  '.svg': { label: 'SVG', color: '#ffb13b' },
  '.png': { label: 'IMG', color: '#a074c4' },
  '.jpg': { label: 'IMG', color: '#a074c4' },
  '.jpeg': { label: 'IMG', color: '#a074c4' },
  '.gif': { label: 'GIF', color: '#a074c4' },
  '.webp': { label: 'IMG', color: '#a074c4' },
  '.ico': { label: 'ICO', color: '#a074c4' },
  '.env': { label: 'ENV', color: '#ecd53f' },
  '.ino': { label: 'INO', color: '#00979d' },
};

const SPECIAL_NAMES = {
  'package.json': { label: 'npm', color: '#cb3837' },
  'package-lock.json': { label: 'lk', color: '#8c96a4' },
  'tsconfig.json': { label: 'TS', color: '#3178c6' },
  '.gitignore': { label: 'git', color: '#f14e32' },
  '.env': { label: 'ENV', color: '#ecd53f' },
  'dockerfile': { label: 'DK', color: '#2496ed' },
  'readme.md': { label: 'i', color: '#519aba' },
  'license': { label: 'LC', color: '#cbcb41' },
};

export function fileIcon(fileName, isDirectory = false, expanded = false) {
  if (isDirectory) {
    return `<span class="codicon ${expanded ? 'codicon-folder-opened' : 'codicon-folder'} file-folder-icon"></span>`;
  }
  const lower = String(fileName || '').toLowerCase();
  const special = SPECIAL_NAMES[lower];
  if (special) {
    return `<span class="file-badge" style="color:${special.color}">${special.label}</span>`;
  }
  const dot = lower.lastIndexOf('.');
  const ext = dot >= 0 ? lower.slice(dot) : '';
  const info = FILE_BADGES[ext];
  if (info) {
    return `<span class="file-badge" style="color:${info.color}">${info.label}</span>`;
  }
  return `<span class="codicon codicon-file file-generic-icon"></span>`;
}

export function languageFromPath(filePath) {
  const lower = String(filePath || '').toLowerCase();
  const dot = lower.lastIndexOf('.');
  const ext = dot >= 0 ? lower.slice(dot) : '';
  const map = {
    '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript',
    '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript', '.tsx': 'typescript',
    '.json': 'json', '.jsonc': 'json',
    '.html': 'html', '.htm': 'html', '.svg': 'xml', '.xml': 'xml',
    '.css': 'css', '.scss': 'scss', '.less': 'less',
    '.md': 'markdown', '.markdown': 'markdown',
    '.py': 'python', '.java': 'java', '.c': 'c', '.h': 'c', '.cpp': 'cpp', '.hpp': 'cpp', '.ino': 'cpp',
    '.cs': 'csharp', '.go': 'go', '.rs': 'rust', '.rb': 'ruby', '.php': 'php',
    '.sh': 'shell', '.bash': 'shell', '.zsh': 'shell',
    '.ps1': 'powershell', '.psm1': 'powershell',
    '.bat': 'bat', '.cmd': 'bat',
    '.yaml': 'yaml', '.yml': 'yaml', '.ini': 'ini', '.toml': 'ini', '.env': 'ini',
    '.sql': 'sql', '.graphql': 'graphql', '.dockerfile': 'dockerfile',
    '.lua': 'lua', '.r': 'r', '.dart': 'dart', '.swift': 'swift', '.kt': 'kotlin',
  };
  if (lower.endsWith('dockerfile')) return 'dockerfile';
  if (lower.endsWith('.gitignore') || lower.endsWith('.editorconfig')) return 'ini';
  return map[ext] || 'plaintext';
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
