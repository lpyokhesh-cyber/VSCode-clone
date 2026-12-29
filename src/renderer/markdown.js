// Clean-room safe Markdown renderer (escapes HTML, zero script execution)
import { escapeHtml } from './icons.js';

function renderInline(raw) {
  let s = escapeHtml(raw);
  // inline code
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  // bold + italic
  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  // links (http/https/mailto/hash only)
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, text, url) => {
    const clean = url.trim();
    if (/^(https?:|mailto:|#)/i.test(clean)) {
      return `<a href="${clean}" data-external-url="${clean}">${text}</a>`;
    }
    return text;
  });
  return s;
}

export function renderMarkdown(md) {
  const lines = String(md || '').split(/\r?\n/);
  const out = [];
  let inCode = false;
  let codeLang = '';
  let codeLines = [];
  let inList = null; // 'ul' | 'ol'

  const closeList = () => {
    if (inList) {
      out.push(`</${inList}>`);
      inList = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const fence = line.match(/^```(\w*)/);
    if (fence) {
      if (inCode) {
        out.push(`<pre class="md-pre"><code class="lang-${escapeHtml(codeLang)}">${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        inCode = false;
        codeLines = [];
      } else {
        closeList();
        inCode = true;
        codeLang = fence[1] || '';
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }

    if (!line.trim()) {
      closeList();
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.+)/);
    if (heading) {
      closeList();
      const lvl = heading[1].length;
      out.push(`<h${lvl}>${renderInline(heading[2])}</h${lvl}>`);
      continue;
    }

    if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(line)) {
      closeList();
      out.push('<hr />');
      continue;
    }

    const quote = line.match(/^>\s?(.*)/);
    if (quote) {
      closeList();
      out.push(`<blockquote>${renderInline(quote[1])}</blockquote>`);
      continue;
    }

    // Table support
    if (line.includes('|') && i + 1 < lines.length && /^\|?[\s:|-]+\|[\s:|-]+\|?$/.test(lines[i + 1])) {
      closeList();
      const parseRow = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const headers = parseRow(line);
      out.push('<table><thead><tr>' + headers.map((h) => `<th>${renderInline(h)}</th>`).join('') + '</tr></thead><tbody>');
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        const cols = parseRow(lines[i]);
        out.push('<tr>' + cols.map((c) => `<td>${renderInline(c)}</td>`).join('') + '</tr>');
        i++;
      }
      i--;
      out.push('</tbody></table>');
      continue;
    }

    const ul = line.match(/^\s*[-*+]\s+(.*)/);
    if (ul) {
      if (inList !== 'ul') {
        closeList();
        inList = 'ul';
        out.push('<ul>');
      }
      let item = ul[1];
      if (/^\[x\]\s+/i.test(item)) item = '☑ ' + item.replace(/^\[x\]\s+/i, '');
      else if (/^\[\s\]\s+/.test(item)) item = '☐ ' + item.replace(/^\[\s\]\s+/, '');
      out.push(`<li>${renderInline(item)}</li>`);
      continue;
    }

    const ol = line.match(/^\s*\d+\.\s+(.*)/);
    if (ol) {
      if (inList !== 'ol') {
        closeList();
        inList = 'ol';
        out.push('<ol>');
      }
      out.push(`<li>${renderInline(ol[1])}</li>`);
      continue;
    }

    closeList();
    out.push(`<p>${renderInline(line)}</p>`);
  }

  closeList();
  if (inCode) {
    out.push(`<pre class="md-pre"><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
  }
  return out.join('\n');
}
