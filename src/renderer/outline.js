// Lightweight multi-language symbol parser for Outline & `@` Go-to-Symbol

export function extractSymbols(content, language) {
  const lines = String(content || '').split(/\r?\n/);
  const symbols = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const ln = i + 1;

    if (language === 'markdown') {
      const m = line.match(/^(#{1,6})\s+(.+)/);
      if (m) symbols.push({ name: m[2].trim(), kind: 'heading', line: ln, column: 1, level: m[1].length });
      continue;
    }

    if (language === 'json') {
      const m = line.match(/^(\s{0,4})"([^"]+)"\s*:/);
      if (m) symbols.push({ name: m[2], kind: 'property', line: ln, column: m[1].length + 2, level: m[1].length / 2 });
      continue;
    }

    if (language === 'python') {
      let m = line.match(/^(\s*)class\s+([A-Za-z_]\w*)/);
      if (m) {
        symbols.push({ name: m[2], kind: 'class', line: ln, column: m[1].length + 1, level: Math.floor(m[1].length / 4) });
        continue;
      }
      m = line.match(/^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/);
      if (m) {
        symbols.push({ name: m[2], kind: 'function', line: ln, column: m[1].length + 1, level: Math.floor(m[1].length / 4) });
      }
      continue;
    }

    if (language === 'css' || language === 'scss' || language === 'less') {
      const m = line.match(/^([.#@:a-zA-Z0-9_\-[\]="'>+~\s,*]+)\s*\{\s*$/);
      if (m && m[1].trim() && !m[1].trim().startsWith('//')) {
        symbols.push({ name: m[1].trim().slice(0, 60), kind: 'selector', line: ln, column: 1, level: 0 });
      }
      continue;
    }

    // JS / TS / Java / C# / C / C++ / Go / Rust / PHP
    let m;
    if ((m = line.match(/^\s*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$]\w*)/))) {
      symbols.push({ name: m[1], kind: 'class', line: ln, column: 1, level: 0 });
    } else if ((m = line.match(/^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\*?\s+([A-Za-z_$]\w*)\s*\(/))) {
      symbols.push({ name: m[1], kind: 'function', line: ln, column: 1, level: 0 });
    } else if ((m = line.match(/^\s*(?:export\s+)?interface\s+([A-Za-z_$]\w*)/))) {
      symbols.push({ name: m[1], kind: 'interface', line: ln, column: 1, level: 0 });
    } else if ((m = line.match(/^\s*(?:export\s+)?type\s+([A-Za-z_$]\w*)\s*=/))) {
      symbols.push({ name: m[1], kind: 'type', line: ln, column: 1, level: 0 });
    } else if ((m = line.match(/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$]\w*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$]\w*)\s*=>/))) {
      symbols.push({ name: m[1], kind: 'function', line: ln, column: 1, level: 0 });
    } else if ((m = line.match(/^\s*(?:public|private|protected|static|async|\s){0,3}([A-Za-z_$]\w*)\s*\([^;]*\)\s*\{$/))) {
      if (!/^(if|for|while|switch|catch|function|return|new)$/.test(m[1])) {
        symbols.push({ name: m[1], kind: 'method', line: ln, column: 1, level: 1 });
      }
    } else if ((m = line.match(/^\s*func\s+(?:\([^)]+\)\s*)?([A-Za-z_]\w*)\s*\(/))) {
      symbols.push({ name: m[1], kind: 'function', line: ln, column: 1, level: 0 });
    } else if ((m = line.match(/^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/))) {
      symbols.push({ name: m[1], kind: 'function', line: ln, column: 1, level: 0 });
    }
  }

  return symbols.slice(0, 300);
}

export function symbolIcon(kind) {
  switch (kind) {
    case 'class': return 'codicon-symbol-class';
    case 'function': return 'codicon-symbol-method';
    case 'method': return 'codicon-symbol-method';
    case 'interface': return 'codicon-symbol-interface';
    case 'type': return 'codicon-symbol-type-parameter';
    case 'property': return 'codicon-symbol-property';
    case 'heading': return 'codicon-symbol-keyword';
    case 'selector': return 'codicon-symbol-color';
    default: return 'codicon-symbol-misc';
  }
}
