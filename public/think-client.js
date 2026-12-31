// Shared UI-agnostic Dereks Wand API, streaming, drafts, voice, Car Trip, and Markdown client.

export { createVoiceController } from './voice.js';

export const MODE_LABELS = {
  think: 'Chat',
  build: 'Code',
  raw: 'Raw',
};

export const SHORT_ENGINE_LABELS = {
  antigravity: 'Agy',
  claude: 'Claude',
  codex: 'Codex',
  raw: 'Raw',
};

const DRAFTS_STORAGE_KEY = 'think:drafts:v1';
const LAST_SESSION_STORAGE_KEY = 'think:lastSession:v1';
const LAST_PLANE_STORAGE_KEY = 'think:lastPlane:v1';

export function getModeLabel(mode, presets = {}) {
  return MODE_LABELS[mode] || presets?.[mode]?.label || mode || 'Chat';
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatRelativeTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  if (diffSec < 604800) return `${Math.floor(diffSec / 86400)}d`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatBytesShort(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
  return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
}

export function formatDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m left`;
  if (m > 0) return `${m}m left`;
  return `${s}s left`;
}

const EXCLUDED_DEFAULT_EFFORTS = new Set(['ultra', 'persistent']);
const DEFAULT_EFFORT_PRIORITY = ['max', 'xhigh', 'high', 'medium', 'low'];

export function pickDefaultEffort(efforts, modelId = '') {
  const list = Array.isArray(efforts)
    ? efforts.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean)
    : [];
  if (list.length === 0) return null;

  const lowerId = String(modelId || '').trim().toLowerCase();
  if (lowerId) {
    const suffixMatch = list.find(
      (ef) => !EXCLUDED_DEFAULT_EFFORTS.has(ef) && lowerId.endsWith(`-${ef}`),
    );
    if (suffixMatch) return suffixMatch;
  }

  for (const candidate of DEFAULT_EFFORT_PRIORITY) {
    if (list.includes(candidate)) return candidate;
  }

  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (!EXCLUDED_DEFAULT_EFFORTS.has(list[i])) return list[i];
  }

  return list[0];
}

export function shortModelLabel(model) {
  if (!model) return '';
  const raw = String(model.label || model.id || '').trim();
  if (/neon/i.test(raw)) return 'Neon';
  if (/carbon/i.test(raw)) return 'Carbon';
  if (/hydrogen/i.test(raw)) return 'Hydrogen';
  if (/helium/i.test(raw)) return 'Helium';
  if (/orchestrator/i.test(raw)) return 'Orch';
  if (/opus/i.test(raw)) return 'Opus';
  if (/sonnet/i.test(raw)) return 'Sonnet';
  if (/haiku/i.test(raw)) return 'Haiku';
  if (/gpt-?5\.?4/i.test(raw)) return '5.4';
  return raw.replace(/\s*\([^)]*\)\s*/g, '').slice(0, 14);
}

export function shortAuthBadge(eng) {
  if (!eng?.ok) return 'Unavailable';
  if (eng.authMode === 'google-oauth') return 'Google OAuth';
  if (eng.authMode === 'chatgpt') return 'ChatGPT';
  if (eng.authMode === 'api-fallback') return 'API key';
  if (eng.authMode === 'oauth' || eng.authMode === 'claude-oauth') return 'Claude OAuth';
  if (eng.authMode === 'lockbox-api') return 'Lockbox API';
  return eng.authMode || 'Ready';
}

// What to call the folder a room works in. The apps make one for a chat that has none, and its name is a machine's.
export function folderName(path) {
  if (/\/scratch-workspaces\/|\/Documents\/Codex\/\d{4}-\d\d-\d\d\//.test(path)) return 'No folder';
  return String(path).split('/').filter(Boolean).pop() || 'Developer';
}

export function folderColorIndex(rawName) {
  const clean = String(rawName || '').trim().toLowerCase();
  if (['', 'developer', 'all ~/developer', 'no folder'].includes(clean)) return -1;
  let h = 5381;
  for (let i = 0; i < clean.length; i += 1) {
    h = (((h << 5) + h) + clean.charCodeAt(i)) >>> 0;
  }
  return h % 12;
}

export function rewriteLocalUrl(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url) return url;

  const localServerMatch = url.match(
    /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):4777\/(dev|brain|brain-cli|codex)(\/[^\s?#]*)?(\?[^\s#]*)?(#[^\s]*)?$/i,
  );
  if (localServerMatch) {
    const mount = localServerMatch[1].toLowerCase();
    const rest = localServerMatch[2] || '/';
    const query = localServerMatch[3] || '';
    const hash = localServerMatch[4] || '';
    return `/api/local/${mount}${rest}${query}${hash}`;
  }

  const fileOrAbsMatch = url.match(/^(?:file:\/\/)?(\/Users\/[^/\s?#]+\/[^\s?#]+)(\?[^\s#]*)?(#[^\s]*)?$/i);
  if (fileOrAbsMatch) {
    const absPath = fileOrAbsMatch[1];
    const query = fileOrAbsMatch[2] || '';
    const hash = fileOrAbsMatch[3] || '';
    const mountRules = [
      { re: /^\/Users\/[^/]+\/Developer(\/.*)$/i, mount: 'dev' },
      { re: /^\/Users\/[^/]+\/\.gemini\/antigravity\/brain(\/.*)$/i, mount: 'brain' },
      { re: /^\/Users\/[^/]+\/\.gemini\/antigravity-cli\/brain(\/.*)$/i, mount: 'brain-cli' },
      { re: /^\/Users\/[^/]+\/\.codex\/visualizations(\/.*)$/i, mount: 'codex' },
    ];
    for (const { re, mount } of mountRules) {
      const m = absPath.match(re);
      if (m) {
        return `/api/local/${mount}${m[1]}${query}${hash}`;
      }
    }
    if (url.startsWith('file://')) return null;
  }

  return url;
}

/* ---------- Replies are Markdown (the contract is tests/fixtures/glass.json) ---------- */

// The Mac uses this too, to open Markdown files as pages. Keep the browser out of it.

const FENCE = /^\s*(`{3,}|~{3,})\s*([^`]*)$/;
const ITEM = /^(\s*)([-*+]|(\d{1,9})[.)])(?:\s+(.*))?$/;
const HEADING = /^\s*(#{1,6})(?:\s+(.*))?$/;
const RULE = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const QUOTE = /^\s*>/;
const TABLE_RULE = /^\s*\|?(?:\s*:?-+:?\s*\|)*(?:\s*:?-+:?\s*)?$/;
const FOLD = /^\s*<details(\s+open)?\s*>\s*$/i;
const FOLD_END = /^\s*<\/details>\s*$/i;
const FOLD_NAME = /^\s*<summary>(.*?)(?:<\/summary>)?\s*$/i;
const EMBED = /^\s*<agent-embed\s+src="([^"]+)"[^>]*>\s*(?:<\/agent-embed>)?\s*$/i;

// The only places a reply can send him. Everything else stays plain words.
const TARGET = /^(?:https?:\/\/[^\s/]|\/api\/(?:local|attachments)\/|\/room\/[\w-]+\/[\w.-]+$)/i;
const NEW_TAB = ' target="_blank" rel="noopener noreferrer"';

function safeTarget(raw) {
  const url = rewriteLocalUrl(raw);
  if (!url || !TARGET.test(url)) return null;
  return url.startsWith('/') && /(?:^|\/)(?:\.|%2e){2}(?:[/?#]|$)/i.test(url) ? null : url;
}

// Room for a long name to break at its own joints, in a table on a phone.
function words(raw, joints) {
  if (!joints) return escapeHtml(raw);
  return escapeHtml(raw.replace(/\S{14,}/g, (word) => word.replace(/([/\\_.:=,&?-])(?=[^/\\_.:=,&?-])/g, '$1\u0000')))
    .replace(/\u0000/g, '<wbr>');
}

function codeSpan(text, start) {
  let open = start;
  while (text[open] === '`') open += 1;
  for (let at = text.indexOf('`', open); at >= 0; ) {
    let end = at;
    while (text[end] === '`') end += 1;
    if (end - at === open - start) return { body: text.slice(open, at), end };
    at = text.indexOf('`', end);
  }
  return null;
}

function codeHtml(body, joints) {
  const line = body.replace(/\n/g, ' ');
  return `<code>${words(/^ .*\S.* $/.test(line) ? line.slice(1, -1) : line, joints)}</code>`;
}

function closingBracket(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === '\\') i += 1;
    else if (text[i] === '`') i = (codeSpan(text, i)?.end || i + 1) - 1;
    else if (text[i] === '[') depth += 1;
    else if (text[i] === ']' && (depth -= 1) === 0) return i;
  }
  return -1;
}

// Reads `(target)` or `(target "title")` after a label. Without an `end` it
// isn't a link: his own `[[word]](said this way)`, or one still on its way.
function destination(text, start) {
  let i = start + 1;
  let target;
  if (text[i] === '<') {
    const close = text.indexOf('>', i);
    if (close < 0) return { target: '', arriving: true };
    target = text.slice(i + 1, close);
    i = close + 1;
  } else {
    let depth = 0;
    for (; i < text.length && !/\s/.test(text[i]); i += 1) {
      if (text[i] === '(') depth += 1;
      else if (text[i] === ')' && (depth -= 1) < 0) break;
    }
    target = text.slice(start + 1, i);
  }
  const title = /\s+(?:"[^"]*"|'[^']*')/y;
  title.lastIndex = i;
  if (title.test(text)) i = title.lastIndex;
  return text[i] === ')' ? { target, end: i + 1 } : { target, arriving: i >= text.length };
}

function linkHtml(target, label) {
  if (target.startsWith('/room/')) {
    return `<a class="md-room" href="${escapeHtml(target)}" data-room="${escapeHtml(target.slice(6))}">${label}</a>`;
  }
  return `<a href="${escapeHtml(target)}"${NEW_TAB}>${label}</a>`;
}

// A bare address is read once and tapped once. Three lines of it hide the words around it.
function addressLabel(url, target) {
  if (target !== url) return url.split(/[?#]/)[0].split('/').pop() || url;
  const plain = url.replace(/^https?:\/\/(?:www\.)?/i, '');
  return url.length <= 60 ? url : `${plain.slice(0, 34)}…${plain.slice(-14)}`;
}

function bareAddress(text, start) {
  const run = /[^\s<>"`|]+/y;
  run.lastIndex = start;
  let url = run.exec(text)[0];
  const count = (c) => url.split(c).length;
  while (/[.,;:!?'’”*_~…]$/.test(url) || (url.endsWith(')') && count(')') > count('(')) || (url.endsWith(']') && count(']') > count('['))) {
    url = url.slice(0, -1);
  }
  return url;
}

// Bold and italics, paired from the inside out. `**(spell)**and` and `**“word.”**—`
// are bold here, where strict Markdown shows the stars. snake_case, 5*3 and 2 * 3 stay whole.
function readMark(text, start) {
  const c = text[start];
  let end = start;
  while (text[end] === c) end += 1;
  const before = text.slice(Math.max(0, start - 2), start).match(/.$/su)?.[0] || ' ';
  const after = text.slice(end, end + 2).match(/^./su)?.[0] || ' ';
  const letter = /[\p{L}\p{N}]/u;
  const inside = letter.test(before) && letter.test(after);
  const n = end - start;
  const mark = { c, n, size: n, end, open: !/\s/.test(after), close: !/\s/.test(before) };
  if (n === 1 && inside) mark.open = false;
  if (c === '_' && letter.test(before)) mark.open = false;
  if (c === '_' && letter.test(after)) mark.close = false;
  if (c === '~' && n !== 2) mark.open = mark.close = false;
  return mark;
}

function pairMarks(parts, live) {
  const waiting = [];
  for (const mark of parts) {
    if (typeof mark === 'string') continue;
    Object.assign(mark, { shuts: '', opens: '' });
    while (mark.close && mark.n) {
      const k = waiting.findLastIndex((from) => from.c === mark.c && !(
        (from.close || mark.open) && (from.size + mark.size) % 3 === 0 && (from.size % 3 || mark.size % 3)));
      if (k < 0) break;
      const from = waiting[k];
      waiting.length = k + 1;
      const n = Math.min(from.n, mark.n, 2);
      // `~~…~~` is his: cross the words out and leave the marks.
      const [open, shut] = mark.c === '~' ? ['<del>~~', '~~</del>'] : n === 2 ? ['<strong>', '</strong>'] : ['<em>', '</em>'];
      from.opens = open + from.opens;
      mark.shuts += shut;
      from.n -= n;
      mark.n -= n;
      if (!from.n) waiting.pop();
    }
    if (mark.open && mark.n) waiting.push(mark);
  }
  let tail = '';
  if (live) {
    // Draw bold from its first star, before the pair that closes it is here.
    for (const mark of waiting.reverse()) {
      if (mark.c === '~' || mark.close) continue;
      mark.opens = (mark.n > 1 ? '<strong>' : '<em>') + mark.opens;
      tail += mark.n > 1 ? '</strong>' : '</em>';
      mark.n = 0;
    }
    const last = parts.at(-1);
    if (last && typeof last !== 'string' && last.c !== '~') last.n = 0;
  }
  return parts.map((m) => (typeof m === 'string' ? m : m.shuts + m.c.repeat(m.n) + m.opens)).join('') + tail;
}

function inline(text, { live = false, links = true, joints = false } = {}) {
  const parts = [];
  const special = /[\\`[<*_~\n]|!\[|(?:https?|file):\/\//gi;
  const within = { links: false, joints };
  let plain = '';
  let i = 0;
  const put = (part) => {
    if (plain) parts.push(words(plain, joints));
    plain = '';
    parts.push(part);
  };

  while (i < text.length) {
    special.lastIndex = i;
    const hit = special.exec(text);
    if (!hit) { plain += text.slice(i); break; }
    plain += text.slice(i, hit.index);
    i = hit.index;
    const c = text[i];

    if (c === '\n') {
      plain = plain.trimEnd();
      put('<br>');
      i += 1;
    } else if (c === '\\') {
      const next = text[i + 1] || '';
      if (/[!-/:-@[-`{-~]/.test(next)) { plain += next; i += 2; }
      else { plain += next === '\n' ? '' : c; i += 1; }
    } else if (c === '`') {
      const code = codeSpan(text, i);
      const run = text.slice(i).match(/^`+/)[0];
      if (code) { put(codeHtml(code.body, joints)); i = code.end; }
      else if (live && /\S/.test(text[i + run.length] || '')) { put(codeHtml(text.slice(i + run.length).replace(/`+$/, ''), joints)); break; }
      else { if (!live || i + run.length < text.length) plain += run; i += run.length; }
    } else if (c === '[' || c === '!') {
      const picture = c === '!';
      const start = picture ? i + 1 : i;
      const close = closingBracket(text, start);
      const label = close < 0 ? '' : text.slice(start + 1, close);
      const his = !picture && label.startsWith('[') && label.endsWith(']');
      const to = close >= 0 && text[close + 1] === '(' ? destination(text, close + 1) : null;
      const target = to?.end ? safeTarget(to.target) : null;
      if (target && picture) {
        const img = `<img class="md-thumb" src="${escapeHtml(target)}" alt="${escapeHtml(label)}" loading="lazy">`;
        put(links ? `<a class="md-thumb-link" href="${escapeHtml(target)}" data-picture="${escapeHtml(target)}"${NEW_TAB}>${img}</a>` : img);
        i = to.end;
      } else if (target && links) {
        put(linkHtml(target, inline(label, within)));
        i = to.end;
      } else if (to?.end && !his && (picture || !links || /[/.#:]/.test(to.target))) {
        put(inline(label, within));
        i = to.end;
      } else if (live && !his && (picture ? !to?.end : to?.arriving || (close < 0 ? text[i + 1] !== '[' : close === text.length - 1))) {
        // Half a link: its words now, its marks never.
        if (!picture) put(inline(close < 0 ? text.slice(i + 1) : label, { ...within, live: close < 0 }));
        break;
      } else { plain += c; i += 1; }
    } else if (c === '<') {
      const tag = /<br\s*\/?>/iy;
      const address = /<(https?:\/\/[^\s<>]+)>/iy;
      tag.lastIndex = address.lastIndex = i;
      const link = address.exec(text);
      if (tag.test(text)) { put('<br>'); i = tag.lastIndex; }
      else if (link && links) { put(linkHtml(link[1], words(addressLabel(link[1], link[1]), true))); i = address.lastIndex; }
      else if (live && /^<[a-z/]*\s*$/i.test(text.slice(i))) break;
      else { plain += c; i += 1; }
    } else if (hit[0].endsWith('://')) {
      const url = bareAddress(text, i);
      const target = links && !/[\p{L}\p{N}]$/u.test(text.slice(Math.max(0, i - 2), i)) ? safeTarget(url) : null;
      if (target) put(linkHtml(target, words(addressLabel(url, target), true)));
      else plain += url;
      i += url.length;
    } else {
      // __init__ is a name. __Words like these__ are bold.
      const name = /__[a-z][a-z0-9_]*__(?![\p{L}\p{N}_])/uy;
      name.lastIndex = i;
      const mark = readMark(text, i);
      if (c === '_' && name.test(text)) { plain += text.slice(i, name.lastIndex); i = name.lastIndex; continue; }
      if (mark.open || mark.close || (live && mark.end === text.length)) put(mark);
      else plain += text.slice(i, mark.end);
      i = mark.end;
    }
  }
  if (plain) parts.push(words(plain, joints));
  return pairMarks(parts, live);
}

const ESCAPED = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' };

// One line of a reply, already escaped. A spell is drawn from these.
export function renderInlineMarkdown(escaped) {
  return inline(String(escaped ?? '').replace(/&(?:lt|gt|quot|#39|amp);/g, (entity) => ESCAPED[entity]));
}

function indentOf(line) {
  let columns = 0;
  for (const c of line) {
    if (c === ' ') columns += 1;
    else if (c === '\t') columns += 4 - (columns % 4);
    else break;
  }
  return columns;
}

function dedent(line, columns) {
  let left = columns;
  let i = 0;
  for (; left > 0 && (line[i] === ' ' || line[i] === '\t'); i += 1) left -= line[i] === ' ' ? 1 : 4;
  return ' '.repeat(Math.max(0, -left)) + line.slice(i);
}

function fenceEnd(lines, start) {
  const marks = lines[start].match(FENCE)[1];
  const shut = new RegExp(`^\\s*${marks[0]}{${marks.length},}\\s*$`);
  for (let i = start + 1; i < lines.length; i += 1) if (shut.test(lines[i])) return i;
  return -1;
}

// The line after this one that isn't inside a block of code.
function pastCode(lines, i) {
  return FENCE.test(lines[i]) ? Math.max(i, fenceEnd(lines, i)) + 1 : i + 1;
}

function pictureLine(line) {
  const start = line.indexOf('![');
  if (start < 0 || line.slice(0, start).trim()) return null;
  // A caption can hold brackets of any kind, so fall back to the last `](`.
  let close = closingBracket(line, start + 1);
  if (close < 0 || line[close + 1] !== '(') close = line.lastIndexOf('](');
  const to = close > start ? destination(line, close + 1) : null;
  return to?.end && !line.slice(to.end).trim() ? { caption: line.slice(start + 2, close).trim(), target: to.target } : null;
}

function pictureHtml({ caption, target: raw }) {
  const target = safeTarget(raw);
  const words = inline(caption, { links: false });
  if (!target || target.startsWith('/room/')) return caption ? `<p>${words}</p>` : '';
  const to = escapeHtml(target);
  if (/^\/api\/local\/[^?#]*\.html?(?:[?#]|$)/i.test(target)) {
    return `<figure class="md-visual" data-visual="${to}"><div class="md-visual-page"></div>` +
      `<div class="md-visual-foot"><figcaption>${words}</figcaption><a class="md-visual-open" href="${to}"${NEW_TAB}>Open full</a></div></figure>`;
  }
  return `<figure class="md-figure" data-picture="${to}"><a class="md-picture" href="${to}"${NEW_TAB}>` +
    `<img src="${to}" alt="${escapeHtml(caption)}" loading="lazy"></a>${caption ? `<figcaption>${words}</figcaption>` : ''}</figure>`;
}

function codeBlock(info, body) {
  const label = info.match(/^[\w.+#-]+/)?.[0] || 'code';
  // Drawings and columns keep their shape and shrink to fit. Everything else wraps.
  const lines = body.split('\n');
  const drawn = /[\u2500-\u259f]/.test(body) || lines.filter((line) => /\S {3,}\S/.test(line)).length > 1;
  const columns = drawn ? ` class="drawn" style="--columns:${Math.max(...lines.map((line) => [...line].length))}"` : '';
  return `<div class="code-block"><div class="code-block-head"><span>${escapeHtml(label)}</span>` +
    `<button class="code-copy-btn" type="button" data-copy-code="1">Copy</button></div>` +
    `<pre${columns}><code>${escapeHtml(body)}</code></pre></div>`;
}

// A bar divides two cells unless it's escaped or inside `code`.
function cellsOf(row, respectCode = true) {
  const line = row.trim().replace(/^\|/, '');
  const cells = [''];
  for (let i = 0; i < line.length; i += 1) {
    const code = respectCode && line[i] === '`' ? codeSpan(line, i) : null;
    if (code) {
      cells[cells.length - 1] += line.slice(i, code.end).replace(/\\\|/g, '|');
      i = code.end - 1;
    } else if (line[i] === '\\') {
      cells[cells.length - 1] += line[i + 1] === '|' ? '|' : line.slice(i, i + 2);
      i += 1;
    } else if (line[i] === '|') cells.push('');
    else cells[cells.length - 1] += line[i];
  }
  if (cells.length > 1 && !cells.at(-1).trim()) cells.pop();
  return cells.map((cell) => cell.trim());
}

function isTable(lines, i, live) {
  if (!lines[i].includes('|')) return false;
  if (live && i === lines.length - 1) return /^\s*\|\s*\S/.test(lines[i]);
  return Boolean(lines[i + 1]?.includes('|') && lines[i + 1].includes('-') && TABLE_RULE.test(lines[i + 1]));
}

function tableHtml(rows, live) {
  const [head, rule = '', ...body] = rows;
  const titles = cellsOf(head);
  const sides = cellsOf(rule).map((cell) => (/^:-+:$/.test(cell) ? ' class="center"' : /-:$/.test(cell) ? ' class="right"' : ''));
  const draw = (tag, cells, last) => `<tr>${titles.map((_, k) =>
    `<${tag}${sides[k] || ''}>${inline(cells[k] || '', { joints: true, live: last && k >= cells.length - 1 })}</${tag}>`).join('')}</tr>`;
  const filled = body.map((row, k) => {
    let cells = cellsOf(row);
    if (cells.length < titles.length && cellsOf(row, false).length === titles.length) cells = cellsOf(row, false);
    if (cells.length > titles.length) cells = [...cells.slice(0, titles.length - 1), cells.slice(titles.length - 1).join(' | ')];
    return draw('td', cells, live && k === body.length - 1);
  });
  const named = titles.some(Boolean) ? `<thead>${draw('th', titles, live && !body.length)}</thead>` : '';
  return `<div class="md-table-wrap${titles.length > 3 ? '' : ' fits'}"><table>${named}${filled.length ? `<tbody>${filled.join('')}</tbody>` : ''}</table></div>`;
}

function readList(lines, start, live) {
  const first = lines[start].match(ITEM);
  const base = indentOf(lines[start]);
  const numbered = Boolean(first[3]);
  const items = [];
  let roomy = false;
  let i = start;
  for (;;) {
    const [, , , number, text = ''] = lines[i].match(ITEM);
    const from = i + 1;
    let end = from;
    // Whatever is indented under a point belongs to it, across blank lines too.
    for (let next = from; next < lines.length; ) {
      if (!lines[next].trim()) { next += 1; continue; }
      if (indentOf(lines[next]) < base + 2) break;
      next = pastCode(lines, next);
      end = next;
    }
    const own = lines.slice(from, end);
    const depth = Math.min(...own.filter((line) => line.trim()).map(indentOf));
    const box = text.match(/^\[([ xX])\](?:\s+(.*))?$/);
    items.push({ number: Number(number), box, lines: [box ? box[2] || '' : text, ...own.map((line) => dedent(line, depth))], live: live && end >= lines.length });
    let next = end;
    while (next < lines.length && !lines[next].trim()) next += 1;
    const more = next < lines.length && !RULE.test(lines[next]) && lines[next].match(ITEM);
    if (!more || Boolean(more[3]) !== numbered || Math.abs(indentOf(lines[next]) - base) > 1) { i = end; break; }
    if (next > end) roomy = true;
    i = next;
  }

  let count = NaN;
  const html = items.map((item) => {
    // Every step keeps the number it was given.
    const value = numbered && item.number !== count && item !== items[0] ? ` value="${item.number}"` : '';
    count = item.number + 1;
    const body = blocks(item.lines, item.live).replace(/^<p>([\s\S]*?)<\/p>/, '$1');
    if (!item.box) return `<li${value}>${body}</li>`;
    const done = item.box[1] !== ' ';
    return `<li${value} class="md-box"><input type="checkbox" disabled${done ? ' checked' : ''} aria-label="${done ? 'Done' : 'To do'}">${body}</li>`;
  }).join('');
  const kind = roomy ? ' class="roomy"' : '';
  if (!numbered) return { end: i, html: `<ul${kind}>${html}</ul>` };
  const digits = String(Math.max(...items.map((item) => item.number))).length;
  return { end: i, html: `<ol${kind}${items[0].number === 1 ? '' : ` start="${items[0].number}"`}${digits > 1 ? ` style="--digits:${digits}"` : ''}>${html}</ol>` };
}

function foldHtml(open, lines, live) {
  const at = lines.findIndex((line) => line.trim());
  const name = at < 0 ? null : lines[at].match(FOLD_NAME);
  if (at < 0 && live) return '';
  return `<details class="md-fold"${open ? ' open' : ''}><summary>${name ? inline(name[1], { links: false, live: live && at === lines.length - 1 }) : 'More'}</summary>` +
    `<div class="md-fold-body">${blocks(name ? lines.slice(at + 1) : lines, live)}</div></details>`;
}

function embedHtml(src) {
  const name = String(src).split('/').pop() || 'visual';
  const label = escapeHtml(name.replace(/\.html$/i, '').replace(/[-_]+/g, ' '));
  const target = safeTarget(src);
  return target?.startsWith('/api/local/')
    ? `<a class="embed-pill embed-pill-link" href="${escapeHtml(target)}"${NEW_TAB}><span class="embed-pill-dot"></span><span>${label}</span><span class="embed-pill-open">Open ↗</span></a>`
    : `<div class="embed-pill"><span class="embed-pill-dot"></span><span>Visual widget · ${label}</span></div>`;
}

const startsBlock = (lines, i, live) => [FENCE, FOLD, FOLD_END, FOLD_NAME, HEADING, RULE, QUOTE, ITEM, EMBED].some((kind) => kind.test(lines[i])) ||
  Boolean(pictureLine(lines[i])) || isTable(lines, i, live);

// `live` means the reply is still arriving and these lines are its end so far.
function blocks(lines, live = false) {
  let html = '';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let match;
    let end = i + 1;
    const arriving = () => live && end >= lines.length;
    if (!line.trim() || FOLD_END.test(line)) {
      // Nothing to draw.
    } else if ((match = line.match(FENCE))) {
      const shut = fenceEnd(lines, i);
      const last = shut < 0 ? lines.length : shut;
      const body = lines.slice(i + 1, last).map((l) => dedent(l, indentOf(line))).join('\n');
      if (body.trim() || !live || shut >= 0) html += codeBlock(match[2], body);
      end = last + 1;
    } else if ((match = line.match(FOLD))) {
      for (let depth = 1; end < lines.length; end = pastCode(lines, end)) {
        if (FOLD.test(lines[end])) depth += 1;
        else if (FOLD_END.test(lines[end]) && (depth -= 1) === 0) break;
      }
      html += foldHtml(Boolean(match[1]), lines.slice(i + 1, end), arriving());
      end += 1;
    } else if ((match = line.match(HEADING))) {
      const title = (match[2] || '').replace(/(?:^|\s+)#+\s*$/, '');
      const level = match[1].length;
      if (title) html += `<h${level}>${inline(title, { live: arriving() })}</h${level}>`;
    } else if (RULE.test(line)) {
      html += '<hr>';
    } else if (QUOTE.test(line)) {
      while (end < lines.length && QUOTE.test(lines[end])) end += 1;
      const inside = blocks(lines.slice(i, end).map((l) => l.replace(/^\s*> ?/, '')), arriving());
      if (inside) html += `<blockquote>${inside}</blockquote>`;
    } else if (ITEM.test(line)) {
      const list = readList(lines, i, live);
      html += list.html;
      end = list.end;
    } else if (isTable(lines, i, live)) {
      while (end < lines.length && lines[end].includes('|')) end += 1;
      html += tableHtml(lines.slice(i, end), arriving());
    } else if ((match = pictureLine(line))) {
      html += pictureHtml(match);
    } else if ((match = line.match(EMBED))) {
      html += embedHtml(match[1]);
    } else if ((match = line.match(FOLD_NAME))) {
      html += `<p><strong>${inline(match[1])}</strong></p>`;
    } else {
      while (end < lines.length && lines[end].trim() && !startsBlock(lines, end, live)) end += 1;
      html += `<p>${inline(lines.slice(i, end).map((l) => l.trim()).join('\n'), { live: arriving() })}</p>`;
    }
    i = end;
  }
  return html;
}

// The end of a reply on its way can be half a mark. Hold it until the rest is here.
function settled(lines) {
  const last = lines.at(-1);
  const half = /^[-*+>#|:`~_\s]+$/.test(last) || /^\s*\d{1,9}[.)]?\s*$/.test(last) || /^\s*[-*+]\s+\[[ xX]?$/.test(last) ||
    FENCE.test(last) || /^\s*<[a-z/][^<>]*$/i.test(last) || (/^\s*!\[/.test(last) && !pictureLine(last));
  if (half) return lines.slice(0, -1);
  return [...lines.slice(0, -1), /^\s*<summary>/i.test(last) ? last.replace(/<[a-z/]*$/i, '') : last];
}

// The lines of a reply as they read on the page, for choosing one to quote.
// `at` is the line in the reply itself. Lines that only draw things are left out.
export function readableLines(text) {
  const lines = String(text ?? '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; ) {
    const end = pastCode(lines, i);
    if (end > i + 1) {
      for (let at = i + 1; at < end - 1; at += 1) out.push({ at, html: escapeHtml(lines[at]) });
    } else {
      const line = lines[i].replace(/^\s*(?:>\s?)+/, '');
      const drawing = [FENCE, RULE, FOLD, FOLD_END].some((kind) => kind.test(line)) || (line.includes('-') && TABLE_RULE.test(line));
      const words = pictureLine(line)?.caption ?? line.match(FOLD_NAME)?.[1] ??
        (/^\s*\|/.test(line) ? cellsOf(line).join(' · ') : line.replace(/^(\s*)(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?)/, '$1'));
      out.push({ at: i, html: drawing ? '' : inline(words.trim(), { links: false }) });
    }
    i = end;
  }
  return out;
}

export function renderMarkdown(rawText, { live = false } = {}) {
  const text = String(rawText ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  if (!text.trim()) return '';
  const lines = text.split('\n');
  return blocks(live ? settled(lines) : lines, live);
}

/* ---------- Pages made for another app's chat ---------- */

// Antigravity and Codex lend the pages their agents make a set of colours, type
// and controls. Without them a chart has no bars and words touch the edge.
// These are the same names in the Wand's colours, light then dark.
const LENT = `
  background content popover #ffffff #15232c
  card sidebar #f6f6f2 #101b22
  secondary muted #eef2ef #1d3039
  accent #e5f3ef #203d40
  foreground card-foreground popover-foreground secondary-foreground code-foreground #142d39 #f3f4eb
  muted-foreground #50646b #b4c6cb
  placeholder #697b80 #94a7af
  border border-strong input #cdd6d3 #3e5159
  card-border #e3e6e1 #263741
  primary accent-foreground link ring #156e69 #8fdcd1
  primary-foreground #ffffff #15232c
  success green #1a7f5a #4adea0
  warning #8a5a18 #ffd793
  error destructive red #c4342d #f0645c
  purple #6a4ce2 #9887ef
  chart-1 viz-series-1 blue #257de0 #338ced
  chart-2 viz-series-2 orange #f47230 #e76624
  chart-3 viz-series-3 #00b894 #00a888
  chart-4 viz-series-4 yellow #f2a600 #d28e05
  chart-5 viz-series-5 #ee7fac #e24d8b
  chart-6 viz-series-6 #008a17 #0aac23`.trim().split('\n').flatMap((line) => {
  const names = line.trim().split(' ');
  const [light, dark] = names.splice(-2);
  return names.map((name) => [name, `light-dark(${light},${dark})`]);
});

// Codex hands over a piece of a page and lends it these too.
const PIECE = `*{box-sizing:border-box}h1,h2,h3,h4,p{margin-block:0}h1,h2,h3,h4,th{font-weight:600}
h1{font-size:1.5em}h2{font-size:1.25em}h3{font-size:1.125em}h4{font-size:1em}h1,h2,h3{line-height:1.4}
a{color:var(--link)}hr{height:1px;border:0;background:var(--border)}
small,.text-small{font-size:12px;line-height:16px}.text-muted{color:var(--muted-foreground)}
.tabular-nums{font-variant-numeric:tabular-nums}.cursor-interaction{cursor:pointer}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.btn,.nav-link{display:inline-flex;align-items:center;justify-content:center;gap:4px;max-width:100%;min-height:36px;margin:0;padding:0 12px;border:1px solid var(--border);border-radius:99px;color:var(--foreground);background:var(--background);font:inherit;line-height:18px;text-decoration:none;white-space:nowrap;cursor:pointer}
.viz-tile{white-space:normal;overflow-wrap:anywhere}
.btn-sm{min-height:24px;padding-inline:8px;font-size:12px}.btn-block{width:100%}
.btn-primary{color:var(--background);background:var(--foreground)}
.btn-ghost,.nav-link{border-color:transparent;color:var(--muted-foreground);background:none}
.nav-link.active,:is(.btn,.nav-link):is([aria-pressed=true],[aria-selected=true],.is-selected){color:var(--accent-foreground);background:var(--accent)}
.nav,.viz-row,.viz-controls{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.viz-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(max(180px,24%),1fr));gap:10px}
.card{min-width:0;padding:12px;border-radius:14px;background:var(--card)}
.table{width:100%;border-spacing:0;font:inherit}.table :is(th,td){padding:9px 16px 9px 0;border-bottom:1px solid var(--card-border);text-align:start;vertical-align:top;overflow-wrap:anywhere}
.table tbody tr:last-child td{border-bottom:0}.table .text-end{text-align:end}
.progress{display:flex;height:8px;overflow:hidden;border-radius:99px;background:var(--muted)}.progress-bar{background:var(--viz-series-1)}`;

// The Mac lends them as it hands a page over, to the phone and a tab of its own as well.
export function dressPage(html, title = '') {
  const whole = /<(?:!doctype|html|head|body)[\s>]/i.test(html);
  // A whole page that links a stylesheet has its colours there.
  if (whole && /<link\b[^>]*\brel\s*=\s*["']?stylesheet/i.test(html)) return html;
  const own = new Set([...html.matchAll(/--([\w-]+)\s*:|setProperty\(\s*["'`]--([\w-]+)/g)].map(([, name, set]) => name || set));
  const asks = [...html.matchAll(/var\(\s*--([\w-]+)/g)].some(([, name]) => !own.has(name) && LENT.some(([lent]) => lent === name));
  if (!asks) return html;
  const style = `<style>:root{color-scheme:light dark;padding:12px;background:var(--background);${LENT.map(([name, colour]) => `--${name}:${colour}`).join(';')}}
body{margin:0;color:var(--foreground);font:14px/1.6 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;-webkit-font-smoothing:antialiased}${whole ? '' : PIECE}</style>`;
  if (!whole) return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${title && `<title>${escapeHtml(title)}</title>`}${style}</head><body>${html}</body></html>`;
  // Before the page's own styles, so its own always win.
  const place = [/<head(?:\s[^>]*)?>/i, /<html(?:\s[^>]*)?>/i, /<!doctype[^>]*>/i].find((at) => at.test(html));
  return place ? html.replace(place, (tag) => tag + style) : style + html;
}

export function createThinkApi({ onAuthRequired, onOnlineChange } = {}) {
  // A browser's own words for this, such as “Load failed”, say nothing.
  const reach = (url, options, words = 'Couldn’t reach your Mac.') => fetch(url, options).catch(() => { throw new Error(words); });

  async function apiFetch(url, options = {}) {
    const res = await reach(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });

    if (res.status === 401) {
      onAuthRequired?.();
      const err = new Error('Authentication required');
      err.status = 401;
      throw err;
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || 'Couldn’t reach your Mac.');
      err.status = res.status;
      err.data = data;
      throw err;
    }

    onOnlineChange?.(true);
    return data;
  }

  async function uploadAttachment(file) {
    const unsent = 'Couldn’t send this file to your Mac.';
    const res = await reach('/api/attachments', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-Attachment-Name': encodeURIComponent(file.name || 'attachment'),
      },
      body: file,
    }, unsent);
    if (res.status === 401) {
      onAuthRequired?.();
      const err = new Error('Authentication required');
      err.status = 401;
      throw err;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok || !data?.attachment) {
      throw new Error(data?.error || unsent);
    }
    return data.attachment;
  }

  function openRunStream(runId, { afterEventId = 0, onEvent, onOpen, onError } = {}) {
    const qs = afterEventId > 0 ? `?lastEventId=${afterEventId}` : '';
    const source = new EventSource(`/api/runs/${encodeURIComponent(runId)}/stream${qs}`);
    const eventTypes = [
      'init', 'session', 'status', 'delta', 'thinking', 'tool',
      'steered', 'feedback', 'queue_updated', 'queued_started', 'done', 'error', 'message',
    ];
    for (const type of eventTypes) {
      source.addEventListener(type, (ev) => {
        // EventSource uses "error" for a lost connection too. Only a named
        // message has data and can end the turn. A lost connection can resume.
        if (type === 'error' && typeof ev.data !== 'string') {
          onError?.();
          return;
        }
        onOnlineChange?.(true);
        let data = {};
        try {
          data = JSON.parse(ev.data || '{}');
        } catch {
          data = { text: ev.data };
        }
        onEvent?.(type, data, Number(ev.lastEventId) || 0);
      });
    }
    source.onopen = () => {
      onOnlineChange?.(true);
      onOpen?.();
    };
    return source;
  }

  return {
    apiFetch,
    bootstrap: () => apiFetch('/api/bootstrap'),
    health: () => fetch('/api/health', { cache: 'no-store', credentials: 'same-origin' }).then((r) => r.json()),
    listSessions: ({ cwd, engine = '', limit = 50, includeActive = true } = {}) => {
      const qs = new URLSearchParams({ limit: String(limit) });
      if (cwd) qs.set('cwd', cwd);
      if (engine) qs.set('engine', engine);
      if (includeActive) qs.set('includeActive', '1');
      return apiFetch(`/api/sessions?${qs.toString()}`);
    },
    getSession: ({ engine, id, cwd } = {}) => {
      const qs = cwd ? `?cwd=${encodeURIComponent(cwd)}` : '';
      return apiFetch(`/api/sessions/${encodeURIComponent(engine)}/${encodeURIComponent(id)}${qs}`);
    },
    savePrefs: (prefs) =>
      apiFetch('/api/prefs', {
        method: 'PUT',
        body: JSON.stringify(prefs),
      }),
    saveFolderPrefs: (folderName, prefs) =>
      apiFetch(`/api/folders/${encodeURIComponent(folderName)}/prefs`, {
        method: 'PUT',
        body: JSON.stringify(prefs),
      }),
    sendChat: (payload) => apiFetch('/api/chat/send', { method: 'POST', body: JSON.stringify(payload) }),
    getRun: (runId) => apiFetch(`/api/runs/${encodeURIComponent(runId)}`),
    steerRun: (runId, payload) =>
      apiFetch(`/api/runs/${encodeURIComponent(runId)}/steer`, { method: 'POST', body: JSON.stringify(payload) }),
    queueRun: (runId, payload) =>
      apiFetch(`/api/runs/${encodeURIComponent(runId)}/queue`, { method: 'POST', body: JSON.stringify(payload) }),
    promoteQueued: (runId, itemId) =>
      apiFetch(`/api/runs/${encodeURIComponent(runId)}/queue/${encodeURIComponent(itemId)}/steer`, { method: 'POST' }),
    removeQueued: (runId, itemId) =>
      apiFetch(`/api/runs/${encodeURIComponent(runId)}/queue/${encodeURIComponent(itemId)}`, { method: 'DELETE' }),
    stopRun: (runId) => apiFetch(`/api/runs/${encodeURIComponent(runId)}/stop`, { method: 'POST' }),
    uploadAttachment,
    openRunStream,
    getCarTrip: () => apiFetch('/api/cartrip'),
    enableCarTrip: (opts) => apiFetch('/api/cartrip/enable', { method: 'POST', body: JSON.stringify(opts) }),
    disableCarTrip: () => apiFetch('/api/cartrip/disable', { method: 'POST' }),
    sleepDisplay: () => apiFetch('/api/cartrip/sleep-display', { method: 'POST' }),
    getDrafts: () => apiFetch('/api/drafts'),
    getArchives: () => apiFetch('/api/archives'),
    archiveSession: (engine, id, { title = '', cwd = '' } = {}) =>
      apiFetch(`/api/sessions/${encodeURIComponent(engine)}/${encodeURIComponent(id)}/archive`, {
        method: 'POST',
        body: JSON.stringify({ title, cwd }),
      }),
    unarchiveSession: (engine, id) =>
      apiFetch(`/api/sessions/${encodeURIComponent(engine)}/${encodeURIComponent(id)}/unarchive`, {
        method: 'POST',
        body: JSON.stringify({}),
      }),
    renameSession: (engine, id, title) =>
      apiFetch(`/api/sessions/${encodeURIComponent(engine)}/${encodeURIComponent(id)}/title`, {
        method: 'POST',
        body: JSON.stringify({ title }),
      }),
    getDevices: () => apiFetch('/api/devices'),
    revokeDevice: (id) => apiFetch(`/api/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    createPairQr: () => apiFetch('/api/pair/create', { method: 'POST' }),
  };
}

// A folder can hold many unsent rooms. Older clients used just new:<path>.
// The original key (including UUID case) stays intact across devices.
export function newDraftFolderPath(key) {
  const path = /^new:(?:[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}:)?(\/.*|default)$/.exec(key)?.[1];
  return path === 'default' ? '' : path ?? null;
}

export function createDraftManager() {
  const pendingKey = DRAFTS_STORAGE_KEY + ':pending';
  const drafts = readLocal(DRAFTS_STORAGE_KEY);
  // Positive milliseconds mean a write. Negative milliseconds clear through
  // the given revision, never through the time the device comes online again.
  const pending = readLocal(pendingKey);
  // A GET can arrive after a later GET or an acknowledged DELETE. Keep
  // the cleared revision even when there is no longer a pending request.
  const removed = new Map(Object.entries(pending).filter(([, n]) => n < 0).map(([key, n]) => [key, -n]));
  const timers = new Map();
  const sending = new Map();

  function readLocal(storageKey) {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeLocal() {
    try {
      localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(drafts));
      localStorage.setItem(pendingKey, JSON.stringify(pending));
    } catch {
      // Ignore quota errors
    }
  }

  function sanitizeAtts(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((a) => a && !a.uploading && a.id)
      .slice(0, 10)
      .map((a) => ({
        id: a.id,
        name: a.name || 'attachment',
        mimeType: a.mimeType || 'application/octet-stream',
        size: Number(a.size) || 0,
        isImage: Boolean(a.isImage),
        url: a.url || `/api/attachments/${encodeURIComponent(a.id)}`,
      }));
  }

  function acknowledge(key, revision) {
    if (pending[key] !== revision) return;
    delete pending[key];
    writeLocal();
  }

  async function pushServer(key, { useBeacon = false, keepalive = false } = {}) {
    const revision = pending[key];
    if (!revision || (sending.get(key) === revision && !useBeacon)) return;
    const record = drafts[key];
    if (revision > 0 && record?.updatedAt !== revision) return;
    const remove = revision < 0;
    const payload = remove ? null : JSON.stringify({ ...record, key });
    if (!remove && useBeacon && typeof navigator?.sendBeacon === 'function') {
      try {
        if (navigator.sendBeacon('/api/drafts', new Blob([payload], { type: 'text/plain;charset=UTF-8' }))) return;
      } catch { /* Try an ordinary write below. */ }
    }
    sending.set(key, revision);
    try {
      const url = remove ? `/api/drafts/${encodeURIComponent(key)}?through=${-revision}` : '/api/drafts';
      const response = await fetch(url, {
        method: remove ? 'DELETE' : 'PUT',
        credentials: 'same-origin',
        keepalive: Boolean(keepalive || useBeacon) && (remove || new Blob([payload]).size < 64_000),
        ...(remove ? {} : { headers: { 'Content-Type': 'application/json' }, body: payload }),
      });
      if (response.ok && (await response.json()).ok) acknowledge(key, revision);
    } catch {
      // The original revision stays in local storage for the next connection.
    } finally {
      if (sending.get(key) === revision) sending.delete(key);
    }
  }

  function scheduleSync(key, { immediate = false, useBeacon = false } = {}) {
    if (!key || !pending[key]) return;
    clearTimeout(timers.get(key));
    timers.delete(key);
    if (immediate || useBeacon) {
      pushServer(key, { useBeacon, keepalive: immediate });
      return;
    }
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      pushServer(key);
    }, 350));
  }

  function clear(key, through = drafts[key]?.updatedAt) {
    if (!key || !through || drafts[key]?.updatedAt > through ||
        Math.abs(pending[key] || 0) > through || removed.get(key) > through) return false;
    delete drafts[key];
    removed.set(key, through);
    pending[key] = -through;
    writeLocal();
    scheduleSync(key, { immediate: true });
    return true;
  }

  return {
    getAll: () => drafts,
    get: (key) => drafts[key] || null,
    has: (key) => {
      const d = drafts[key];
      return Boolean(d && (d.text?.trim() || d.attachments?.length || d.quotes?.length));
    },
    save: (key, { text = '', attachments = [], quotes = [], spans = [] }, opts = {}) => {
      if (!key) return;
      const cleanAtts = sanitizeAtts(attachments);
      if (!String(text).trim() && !cleanAtts.length && !quotes.length) {
        if (key in drafts) clear(key, Math.max(Date.now(), drafts[key].updatedAt));
        else if (pending[key]) scheduleSync(key, opts);
        return;
      }
      const previous = drafts[key];
      const content = { text: String(text), attachments: cleanAtts, quotes, spans };
      if (previous && previous.text === content.text &&
          JSON.stringify(previous.attachments || []) === JSON.stringify(cleanAtts) &&
          JSON.stringify(previous.quotes || []) === JSON.stringify(quotes) &&
          JSON.stringify(previous.spans || []) === JSON.stringify(spans)) {
        // A blur or room switch isn't a new edit and must not mask a newer
        // draft from a different device. Flush a pending write if necessary.
        if (pending[key] && (opts.immediate || opts.useBeacon)) scheduleSync(key, opts);
        return;
      }
      const updatedAt = Math.max(Date.now(), (previous?.updatedAt || 0) + 1,
        Math.abs(pending[key] || 0) + 1, (removed.get(key) || 0) + 1);
      pending[key] = updatedAt;
      drafts[key] = { ...structuredClone(content), updatedAt };
      writeLocal();
      scheduleSync(key, opts);
    },
    clear,
    mergeServer: (serverDrafts, deletedDrafts = {}) => {
      const changed = new Set();
      if (!serverDrafts || typeof serverDrafts !== 'object') return changed;
      for (const [key, when] of Object.entries(deletedDrafts)) {
        if (when > (removed.get(key) || 0)) removed.set(key, when);
        if (when >= Math.abs(pending[key])) acknowledge(key, pending[key]);
        if (drafts[key] && when >= drafts[key].updatedAt) {
          delete drafts[key];
          changed.add(key);
        }
      }
      for (const [key, remote] of Object.entries(serverDrafts)) {
        const local = drafts[key];
        const lTs = Number(local?.updatedAt) || 0;
        const rTs = Number(remote?.updatedAt) || 0;
        if (removed.has(key) && rTs <= removed.get(key)) continue;
        if (rTs >= Math.abs(pending[key])) acknowledge(key, pending[key]);
        if (remote && (!local || rTs > lTs)) {
          drafts[key] = {
            text: String(remote.text || ''),
            attachments: sanitizeAtts(remote.attachments),
            quotes: Array.isArray(remote.quotes) ? remote.quotes : [],
            spans: Array.isArray(remote.spans) ? remote.spans : [],
            updatedAt: rTs || Date.now(),
          };
          changed.add(key);
        }
      }
      for (const key of changed) {
        clearTimeout(timers.get(key));
        timers.delete(key);
      }
      if (changed.size) writeLocal();
      for (const key of Object.keys(pending)) scheduleSync(key, { immediate: true });
      return changed;
    },
    sessionKey: (engine, id) => `session:${engine}:${id}`,
    forkKey: (engine, id) => `fork:${engine}:${id}`,
    newKey: folderPath => `new:${crypto.randomUUID()}:${folderPath || 'default'}`,
  };
}

export function readLastOpenedSession() {
  try {
    const raw = localStorage.getItem(LAST_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw);
    return (p?.id && p?.engine) || newDraftFolderPath(p?.draftKey) !== null ? p : null;
  } catch {
    return null;
  }
}

export function saveLastOpenedSession(sess) {
  const item = newDraftFolderPath(sess?.draftKey) !== null ? { draftKey: sess.draftKey }
    : sess?.id && sess?.engine ? { id: sess.id, engine: sess.engine, cwd: sess.cwd || '' } : null;
  if (!item) return;
  try {
    localStorage.setItem(LAST_SESSION_STORAGE_KEY, JSON.stringify(item));
  } catch {
    // Ignore
  }
}

export function clearLastOpenedSession() {
  try {
    localStorage.removeItem(LAST_SESSION_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function readLastPlane() {
  try {
    const v = localStorage.getItem(LAST_PLANE_STORAGE_KEY);
    return v === 'room' || v === 'desk' ? v : null;
  } catch {
    return null;
  }
}

export function saveLastPlane(plane) {
  try {
    localStorage.setItem(LAST_PLANE_STORAGE_KEY, plane === 'room' ? 'room' : 'desk');
  } catch {
    // Ignore
  }
}

export function installVisualViewportVars() {
  const root = document.documentElement;
  const sync = () => {
    const vv = window.visualViewport;
    if (!vv) {
      root.style.setProperty('--vv-height', `${window.innerHeight}px`);
      root.style.setProperty('--vv-top', '0px');
      return;
    }
    const h = Math.max(240, Math.round(vv.height));
    const top = Math.max(0, Math.round(vv.offsetTop));
    const kbOpen = window.innerHeight - vv.height > 120;
    root.style.setProperty('--vv-height', `${h}px`);
    root.style.setProperty('--vv-top', `${top}px`);
    document.body.classList.toggle('kb-open', kbOpen);
    if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
  };
  sync();
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', sync);
    window.visualViewport.addEventListener('scroll', sync);
  }
  window.addEventListener('resize', sync);
  window.addEventListener('orientationchange', () => setTimeout(sync, 120));
  return sync;
}

export function combineVoiceText(prefix, spoken) {
  const cleanSpoken = String(spoken || '').trimStart();
  if (!prefix) return cleanSpoken;
  if (!cleanSpoken) return prefix;
  return /\s$/.test(prefix) ? `${prefix}${cleanSpoken}` : `${prefix} ${cleanSpoken}`;
}
