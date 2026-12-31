// A document or some code, tapped on a phone, opens as a page he can read.

import fs from 'node:fs';
import path from 'node:path';

import { escapeHtml, renderMarkdown } from '../public/think-client.js';
import { cleanReply } from './engines/glass.mjs';

const MARKDOWN = new Set(['.md', '.markdown', '.mdx']);
const SHOWN_BY_A_PHONE = new Set([
  '.html', '.htm', '.pdf', '.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.ico', '.mp4', '.mov', '.webm',
  '.mp3', '.m4a', '.wav', '.ogg', '.docx', '.xlsx', '.pptx', '.pages', '.numbers', '.key',
]);
// Text inside, but nothing to read.
const MODELS = new Set(['.gltf', '.stl', '.step', '.stp']);
const LONGEST = 3 * 1024 * 1024;
const HERE = '\u2063';

export function isReadable(file, stat) {
  const kind = path.extname(file).toLowerCase();
  if (SHOWN_BY_A_PHONE.has(kind) || MODELS.has(kind) || stat.size > LONGEST) return false;
  if (!stat.size) return true;
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(Math.min(stat.size, 8192));
    fs.readSync(fd, head, 0, head.length, 0);
    return !head.includes(0);
  } finally {
    fs.closeSync(fd);
  }
}

const STYLE = `
:root{color-scheme:light dark;--ink:#1c1b19;--dim:#6d6a63;--paper:#fbfaf7;--line:#e2dfd7;--code:#f1efe8;--link:#1b5fb8;--here:#fff0b8}
@media(prefers-color-scheme:dark){:root{--ink:#eceae4;--dim:#a29e94;--paper:#171614;--line:#35332e;--code:#232220;--link:#8fbcff;--here:#4a3f12}}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:17px/1.55 -apple-system,system-ui,sans-serif;-webkit-text-size-adjust:100%}
header{padding:calc(env(safe-area-inset-top) + 14px) 20px 10px;border-bottom:1px solid var(--line)}
header b{display:block;font-size:17px;overflow-wrap:anywhere}
header span{color:var(--dim);font-size:13px;overflow-wrap:anywhere}
main{max-width:44rem;margin:0 auto;padding:18px 20px calc(env(safe-area-inset-bottom) + 60px);overflow-wrap:break-word}
h1,h2,h3,h4,h5,h6{line-height:1.25;margin:1.5em 0 .5em}h1{font-size:1.55em}h2{font-size:1.3em}h3{font-size:1.12em}h4,h5,h6{font-size:1em}
a{color:var(--link)}img,video{max-width:100%;height:auto;border-radius:8px}
blockquote{margin:1em 0;padding:.1em 0 .1em 1em;border-left:3px solid var(--line);color:var(--dim)}
code{font:.9em ui-monospace,Menlo,monospace;background:var(--code);border-radius:5px;padding:.1em .3em;overflow-wrap:anywhere}
pre{background:var(--code);border-radius:10px;padding:14px;overflow-x:auto}pre code{background:none;padding:0;overflow-wrap:normal}
table{border-collapse:collapse;display:block;overflow-x:auto;max-width:100%}th,td{border:1px solid var(--line);padding:.4em .6em;text-align:left;vertical-align:top}
hr{border:0;border-top:1px solid var(--line);margin:2em 0}iframe{width:100%;min-height:60vh;border:1px solid var(--line);border-radius:8px}
.code{margin:0;padding:12px 0 60px;background:none;border-radius:0;counter-reset:n;font:13px/1.55 ui-monospace,Menlo,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
.code span{display:block;counter-increment:n;padding:0 16px 0 4.2em;position:relative;min-height:1.55em}
.code span::before{content:counter(n);position:absolute;left:0;width:3.4em;text-align:right;color:var(--dim);opacity:.7}
.code span:target{background:var(--here)}
.here,.code span{scroll-margin-top:30vh}
:is(p,li,td,th,h1,h2,h3,h4,h5,h6,pre):has(.here):not(:has(:is(p,li,td,th,pre) .here)){background:var(--here);border-radius:5px;box-shadow:0 0 0 4px var(--here)}
`;

/** Leave a mark no one can see on the line he was sent to. */
function markLine(text, line) {
  if (!line) return text;
  const lines = text.split('\n');
  for (let i = Math.min(line, lines.length) - 1; i < lines.length && i < line + 20; i += 1) {
    if (/^\s*(?:[-*_=|:\s]+|`{3,}.*|~{3,}.*)$/.test(lines[i])) continue;
    // After what makes it a list item, a heading or a quote, or it would stop being one.
    const lead = /^\s*(?:>\s?|#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)*/.exec(lines[i])[0].length;
    const at = lead + lines[i].slice(lead).search(/[\p{L}\p{N}]/u);
    if (at < lead) continue;
    // Beside the first word, and never inside a picture's name, a link's address or an HTML tag.
    const before = lines[i].slice(0, at);
    const word = before.endsWith('<') ? 0 : /\[?!\[$/.exec(before)?.index ?? at;
    lines[i] = `${lines[i].slice(0, word)}${HERE}L${line}${HERE}${lines[i].slice(word)}`;
    break;
  }
  return lines.join('\n');
}

const page = (name, folder, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">`
  + `<title>${escapeHtml(name)}</title><style>${STYLE}</style></head><body><header><b>${escapeHtml(name)}</b><span>${escapeHtml(folder)}</span></header>${body}</body></html>`;
const homely = (folder) => folder.replace(/^\/Users\/[^/]+/, '~');

/** A file that neither a phone nor a browser can open says so, instead of a blank page. */
export function closedPage(file, stat) {
  const size = stat.size < 1e6 ? `${Math.max(1, Math.round(stat.size / 1e3))} KB` : `${(stat.size / 1e6).toFixed(1)} MB`;
  return page(path.basename(file), homely(path.dirname(file)), `<main><p>This file is on the Mac, ${size}. It can’t be shown here.</p></main>`);
}

export const canShow = (file) => SHOWN_BY_A_PHONE.has(path.extname(file).toLowerCase());

export function readablePage(file, { line = 0, links = null } = {}) {
  const name = path.basename(file);
  const folder = homely(path.dirname(file));
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  let body;
  if (MARKDOWN.has(path.extname(file).toLowerCase())) {
    const front = /^---\n([\s\S]*?)\n---\n/.exec(text);
    const rest = front ? `${'\n'.repeat(front[0].split('\n').length - 1)}${text.slice(front[0].length)}` : text;
    const html = renderMarkdown(cleanReply(markLine(rest, line), links ? { links } : {}));
    body = `<main>${front ? `<pre><code>${escapeHtml(front[1])}</code></pre>` : ''}${html}</main>`
      .replace(new RegExp(`${HERE}L(\\d+)${HERE}`, 'g'), '<span class="here" id="L$1"></span>');
  } else {
    body = `<pre class="code">${text.replace(/\n$/, '').split('\n').map((l, i) => `<span id="L${i + 1}">${escapeHtml(l) || ' '}</span>`).join('')}</pre>`;
  }
  return page(name, folder, body);
}
