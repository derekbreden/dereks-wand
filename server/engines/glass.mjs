// What a reply looks like by the time it reaches the glass, live or from disk.
//
// Other desktop apps leave marks in a reply that only they know how to draw:
// `:codex-annotation{…}`, `<agent-embed>`, `file://` links, private-use
// characters. Read each one once, here, and hand both screens plain Markdown.
// The contract is tests/fixtures/glass.json. Add a sample to tests/glass.test.mjs when a
// new mark turns up.
//
// One reader does both jobs. A live reply is read as far as it can be known,
// and an unfinished mark waits for the rest of itself. So what is streamed is
// always, letter for letter, what is shown when the room is opened again.

import { macZone, sameClock } from '../clock.mjs';

const MORE = Symbol('more');
const MARKERS = '(?:[-*+]|\\d{1,9}[.)])[ \\t]+(?:\\[[ xX]\\][ \\t]+)?';
const ONLY_MARKERS = new RegExp(`^(?:[ \\t]*>)*[ \\t]*(?:${MARKERS})*$`);
const LEAD = new RegExp(`^((?:(?:[ \\t]*>)+[ \\t]?)?)([ \\t]*(?:${MARKERS})*)`);
const SCHEMES = ['http', 'https', 'file', 'conversation', 'codex', 'think', 'vscode', 'cursor'];

const PLAIN = /[^`~:<[!$&\\【\x1b\ue000-\uf8fe\r\n]+/y;
const ADDRESS = /[^\s<>"“”`|\\]+/y;
const WHITE = /[ \t\r\n]+/y;

const LIMIT = 4000;
const CODE_LIMIT = 1200;

// The pieces other apps put in a reply for their own use, with what is inside.
const PLUMBING = new Set([
  'system_message', 'system-reminder', 'system-update', 'ephemeral_message',
  'additional_metadata', 'user_settings_change', 'context_summary', 'oai-mem-citation',
]);
// Tags that only wrap words. Keep the words.
const WRAPPERS = new Set([
  'div', 'span', 'center', 'font', 'section', 'article', 'u', 'small', 'sub', 'sup', 'kbd', 'mark', 'ins',
  'big', 'figure', 'figcaption', 'picture', 'source', 'plugin-card', 'proposed_plan', 'user_request',
]);
const PAIRS = { __proto__: null, b: '**', strong: '**', i: '*', em: '*', code: '`', s: '~~', del: '~~', strike: '~~' };
const ENTITIES = { __proto__: null,
  amp: '&', lt: '<', gt: '>', quot: '"', apos: '’', nbsp: '\u00a0', mdash: '—', ndash: '–', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', larr: '←', rarr: '→', uarr: '↑',
  darr: '↓', harr: '↔', times: '×', deg: '°', copy: '©', reg: '®', trade: '™', check: '✓', ensp: ' ',
  emsp: ' ', thinsp: ' ', zwnj: '', shy: '', le: '≤', ge: '≥', ne: '≠', plusmn: '±', frac12: '½',
};
const ALERTS = { __proto__: null, note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' };

const isBlankAt = (raw, i) => /\n[ \t]*\n/y.test(raw.slice(i, i + 200));

/** Read a directive's or a tag's `key="value"` pairs. */
export function attributes(source) {
  const out = {};
  const re = /(?<![\w-])([\w-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s"'<>}]+))/g;
  for (const [, key, double, single, bare] of source.matchAll(re)) {
    const value = double ?? single ?? bare ?? '';
    out[key] = value.replace(/\\(["'\\n])/g, (_, c) => (c === 'n' ? '\n' : c));
  }
  return out;
}

/** "tesla-lid-shut.html" reads as "Tesla lid shut". */
export function nameOf(target) {
  let name = String(target || '').split(/[?#]/)[0].replace(/\/(?:index\.html?)?$/, '').split('/').pop() || '';
  try { name = decodeURIComponent(name); } catch { /* keep it as written */ }
  const words = name.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[-_]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : name;
}

/** A web address short enough to read on a phone. */
export function shortAddress(url) {
  let shown = String(url).replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/$/, '');
  try { shown = decodeURI(shown); } catch { /* keep it as written */ }
  if (shown.length <= 48) return shown;
  const [route] = shown.split(/[?#]/);
  const parts = route.split('/').filter(Boolean);
  if (parts.length < 2) return `${shown.slice(0, 46)}…`;
  const last = parts.at(-1);
  const end = last.length > 34 ? `${last.slice(0, 32)}…` : last;
  return parts.length === 2 ? `${parts[0]}/${end}` : `${parts[0]}/…/${end}`;
}

const GREEK = 'alpha α beta β gamma γ delta δ epsilon ε zeta ζ eta η theta θ iota ι kappa κ lambda λ mu μ nu ν xi ξ pi π rho ρ sigma σ tau τ phi φ chi χ psi ψ omega ω Gamma Γ Delta Δ Theta Θ Lambda Λ Xi Ξ Pi Π Sigma Σ Phi Φ Psi Ψ Omega Ω';
const SIGNS = 'to → rightarrow → longrightarrow → Rightarrow ⇒ implies ⇒ leftarrow ← gets ← Leftarrow ⇐ leftrightarrow ↔ iff ⇔ uparrow ↑ downarrow ↓ times × cdot · div ÷ pm ± mp ∓ le ≤ leq ≤ ge ≥ geq ≥ ne ≠ neq ≠ approx ≈ sim ∼ equiv ≡ propto ∝ infty ∞ in ∈ notin ∉ subset ⊂ cup ∪ cap ∩ forall ∀ exists ∃ neg ¬ land ∧ lor ∨ sum ∑ prod ∏ int ∫ partial ∂ nabla ∇ degree ° circ ∘ dots … ldots … cdots ⋯ checkmark ✓ star ⋆ bullet • prime ′ langle ⟨ rangle ⟩';
const MATH = Object.create(null);
for (const list of [GREEK, SIGNS]) {
  const words = list.split(' ');
  for (let i = 0; i < words.length; i += 2) MATH[words[i]] = words[i + 1];
}
const SUPER = { __proto__: null, 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', n: 'ⁿ' };

/** A formula in the letters a phone can draw. */
function plainMath(source) {
  let s = source.trim();
  for (let i = 0; i < 4; i += 1) {
    s = s.replace(/\\(?:text|mathrm|mathbf|mathbb|mathcal|mathit|operatorname|textbf|boxed)\s*\{([^{}]*)\}/g, '\u0001$1')
      .replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '$1/$2')
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)');
  }
  return s.replace(/\\(?:quad|qquad)(?![a-zA-Z])/g, '  ').replace(/\\[,;:! ]/g, ' ').replace(/\\(?:left|right)(?![a-zA-Z])/g, '')
    .replace(/\\([a-zA-Z]+)/g, (_, name) => MATH[name] ?? name)
    .replace(/\\([{}%$#&_|])/g, '$1')
    .replace(/\^\{?([0-9+\-n])\}?/g, (_, c) => SUPER[c] ?? `^${c}`)
    .replace(/[{}\u0001]/g, '').replace(/[ \t]+/g, ' ').trim();
}

const SILENT = /^(?:codex-annotation(?:-\w+)*|codex-resource|codex-realtime-inline|git-[a-z-]+|archive|archive-[a-z-]+|automation[a-z-]*|heartbeat[a-z-]*)$/;
const VISUAL = /^codex-(?:inline|live)-vis$/;
const KNOWN = /^(?:codex-[a-z-]+|browser-complete|inbox-item|code-comment|created-thread|git-[a-z-]+|archive|archive-[a-z-]+|automation[a-z-]*|heartbeat[a-z-]*)$/;

const asPlain = { resolve: (target) => ({ url: target }), file: () => null, room: () => null };

/**
 * Read a reply as it arrives. `push` and `end` return the new words to show.
 *
 * ctx.links     where a link goes from a phone, see links.mjs
 * ctx.activity  called with { name, detail } for a mark that says what was done
 */
export function createReplyStream(ctx = {}) {
  const links = ctx.links || asPlain;
  const inLabel = Boolean(ctx.inLabel);
  let raw = '';        // arrived, not yet read
  let line = '';       // the line being written, as shown
  let gap = '';        // white space waiting for something to follow it
  let codeGap = false; // that white space belongs to code
  let began = false;
  let fence = null;
  let removed = false; // a mark was taken out where the gap is
  let next = '';       // what must come before the next words, if no new line does
  let out = '';
  let half = '';       // the first half of an emoji or a colour code, waiting for the second
  let pairs = null;    // which `]` closes each `[` in what has arrived
  const opened = new Map(); // tags that wrap words and are still open

  const at = (re, i) => { re.lastIndex = i; return re.exec(raw); };
  const lineNow = () => (gap.includes('\n') ? gap.slice(gap.lastIndexOf('\n') + 1) : line + gap);
  const lineStart = () => ONLY_MARKERS.test(lineNow());
  const inRow = () => /^[ \t]*(?:>[ \t]*)*\|/.test(lineNow());
  const before = () => gap.at(-1) ?? line.at(-1) ?? '\n';

  function under() {
    const [, quote, lead] = LEAD.exec(line);
    return quote + ' '.repeat(lead.length);
  }

  function put(text, code = false) {
    let end = text.length;
    while (end && ' \t\n'.includes(text[end - 1])) end -= 1;
    const body = end < text.length ? text.slice(0, end) : text;
    if (body) {
      if (!began) gap = gap.slice(gap.lastIndexOf('\n') + 1);
      if (gap.length > 2 && !codeGap && gap.includes('\n')) gap = gap.replace(/(?<![ \t])[ \t]*\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n');
      if (removed && line && !gap.includes('\n')) {
        gap = /^[.,;:!?)\]}…]/.test(body) ? '' : gap && ' ';
      }
      if (next && !gap.includes('\n')) gap = next;
      const shown = gap + body;
      out += shown;
      line = shown.includes('\n') ? shown.slice(shown.lastIndexOf('\n') + 1) : line + shown;
      gap = '';
      next = '';
      codeGap = false;
      removed = false;
      began = true;
    }
    if (body.length < text.length) {
      gap += text.slice(body.length);
      if (code) codeGap = true;
    }
  }

  // Something that must be alone on its line, such as a picture.
  function alone(text, blank) {
    const lead = under();
    if (began && !gap.includes('\n') && !lineStart()) gap = (blank ? '\n\n' : '\n') + lead;
    put(text);
    next = (blank ? '\n\n' : '\n') + lead;
  }

  function drop() { removed = true; }

  // Words inside a label, a summary or a mark, read the same way.
  function inside(text, more = {}) {
    return cleanReply(text, { ...ctx, inLabel: true, ...more }).replace(/\s*\n\s*/g, ' ');
  }

  function readFence(i, final) {
    let eol = raw.indexOf('\n', i);
    const start = gap.includes('\n') || fence.fresh;
    fence.fresh = false;
    if (eol < 0 && !final) {
      if (start && /^[ \t>]*[`~]*[ \t]*$/.test(raw.slice(i))) { fence.fresh = true; return MORE; }
      eol = raw.length;
    }
    if (eol < 0) eol = raw.length;
    if (eol === i) { gap += '\n'; codeGap = true; return 1; }
    const text = raw.slice(i, eol);
    const close = start && /^[ \t>]*(`{3,}|~{3,})[ \t]*$/.exec(text);
    if (close && close[1][0] === fence.mark && close[1].length >= fence.size) {
      put(text.trimEnd());
      fence = null;
      return text.length;
    }
    put(text, true);
    return text.length;
  }

  // The whole run of code from one set of backticks to the next.
  function codeEnd(i, final) {
    const size = at(/`+/y, i)[0].length;
    if (i + size >= raw.length && !final) return MORE;
    if (size >= CODE_LIMIT) return null;
    const from = i + size;
    const near = raw.slice(from, i + CODE_LIMIT + size + 1);
    const wall = Math.min(from + (/\n[ \t]*\n/.exec(near)?.index ?? Infinity), i + CODE_LIMIT);
    const end = from + (new RegExp(`(?<!\`)\`{${size}}(?!\`)`).exec(near)?.index ?? Infinity);
    if (end < wall) {
      if (end + size >= raw.length && !final) return MORE; // it may be a longer run
      return end + size;
    }
    return wall < raw.length || final ? null : MORE;
  }

  function readCode(i, final) {
    const size = at(/`+/y, i)[0].length;
    if (size >= 3 && lineStart()) {
      const eol = raw.indexOf('\n', i);
      const info = raw.slice(i + size, eol < 0 ? raw.length : eol);
      if (!info.includes('`')) {
        if (eol < 0 && !final) return MORE;
        put((raw.slice(i, i + size) + info).trimEnd());
        fence = { mark: '`', size, fresh: false };
        return size + info.length;
      }
    }
    const end = codeEnd(i, final);
    if (end === MORE) return MORE;
    if (!end) { put(raw.slice(i, i + size)); return size; }
    const span = raw.slice(i, end);
    const inner = span.slice(size, -size).trim();
    if (!inLabel && /^(?:\/|~\/|file:\/\/)\S/.test(inner)) {
      const found = links.file(inner);
      if (found) { put(`[\`${found.shown}\`](${found.url})`); return span.length; }
    }
    put(span);
    return span.length;
  }

  function readTildes(i, final) {
    const size = at(/~+/y, i)[0].length;
    if (i + size >= raw.length && !final) return MORE;
    if (size >= 3 && lineStart()) {
      const eol = raw.indexOf('\n', i);
      if (eol < 0 && !final) return MORE;
      const text = raw.slice(i, eol < 0 ? raw.length : eol);
      put(text.trimEnd());
      fence = { mark: '~', size, fresh: false };
      return text.length;
    }
    put(raw.slice(i, i + size));
    return size;
  }

  function show(target, caption, { visual = false } = {}) {
    const found = links.resolve(target, { picture: true });
    const label = caption || nameOf(target);
    if (!found) {
      alone(`*${label ? `${label}: this` : 'This'} ${visual || /\.html?(?:$|[?#])/i.test(target) ? 'page' : 'picture'} is no longer on the Mac.*`, true);
      return;
    }
    const drawn = found.kind === 'picture' || found.kind === 'page' || (!found.kind && !visual);
    if (drawn && !inRow() && !inLabel) alone(`![${label}](${found.url})`, true);
    else put(inLabel ? label : `[${label || 'Open'}](${found.url})`);
  }

  function link(label, target) {
    const found = links.resolve(target, {});
    const words = label.trim() || (found ? shortAddress(target) : '');
    if (!found || inLabel) put(words);
    else put(`[${words}](${found.url})`);
  }

  function readDirective(i, final) {
    const cite = at(/:contentReference\[oaicite:[^\]\n]*\](?:\{[^}\n]*\})?/y, i);
    if (cite) {
      if (i + cite[0].length >= raw.length && !final) return MORE;
      drop();
      return cite[0].length;
    }
    if (!final && at(/:contentReference[^\]\n]{0,60}$/y, i)) return MORE;
    if (/[\w:]/.test(before())) { put(':'); return 1; }
    if (!final && at(/:{1,3}[a-z][a-z0-9-]*$/y, i)) return MORE;
    const head = at(/:{1,3}([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(\{)?/y, i);
    if (!head) {
      if (!final && at(/:{1,3}$/y, i)) return MORE;
      put(raw[i]);
      return 1;
    }
    const open = i + head[0].length;
    if (!head[2]) {
      put(':');
      return 1;
    }
    const name = head[1];
    const body = at(/(?:[^"'{}]|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')*\}/y, open);
    if (!body) {
      if (!final && raw.length - i < 20_000 && (KNOWN.test(name) || name.includes('-'))) return MORE;
      put(':');
      return 1;
    }
    const got = attributes(body[0]);
    if (!KNOWN.test(name) && !(name.includes('-') && Object.keys(got).length)) { put(':'); return 1; }
    const used = head[0].length + body[0].length;
    const said = (got.title || got.name || '').trim();
    if (VISUAL.test(name)) {
      const target = got.path || got.src || got.file || got.url || '';
      if (target) show(target, said, { visual: true });
    } else if (name === 'inbox-item') {
      const summary = (got.summary || got.body || '').trim();
      if (said) alone(`**${said}**`, true);
      if (summary) alone(summary, true);
    } else if (name === 'code-comment') {
      const where = got.file || got.path || '';
      const spot = where ? links.resolve(got.start ? `${where}:${got.start}` : where, {}) : null;
      const file = where.split('/').pop();
      const place = file && `${file}${got.start ? `:${got.start}` : ''}`;
      const point = [said && `**${said.replace(/^\[P\d\]\s*/, '')}**`, inside(got.body || ''),
        place && (spot ? `[${place}](${spot.url})` : place)].filter(Boolean).join(' ');
      if (point) alone(`- ${point}`, false);
    } else if (name === 'created-thread') {
      const room = links.room('codex', got.threadId || got.thread_id || got.id || got.conversationId || '');
      if (room) put(`[${said || 'Open the new room'}](${room})`);
      else if (said) put(said);
      else drop();
    } else {
      if (!SILENT.test(name) && said) ctx.activity?.({ name: name === 'browser-complete' ? 'Screen' : 'Tool', detail: said });
      drop();
    }
    return used;
  }

  // ChatGPT keeps its own tokens between two private characters.
  function readToken(i, final) {
    const end = raw.indexOf('\ue201', i);
    if (end < 0 || end - i > LIMIT) {
      if (!final && raw.length - i <= LIMIT) return MORE;
      drop();
      return 1;
    }
    const [name, ...parts] = raw.slice(i + 1, end).split('\ue202');
    const used = end + 1 - i;
    let data = null;
    try { data = JSON.parse(parts[0]); } catch { /* not every token carries data */ }
    if (name === 'visualize' && data?.path) show(data.path, data.title || data.caption || '', { visual: true });
    else if (name === 'image' && (data?.path || data?.url)) show(data.path || data.url, data.title || '');
    else if ((name === 'url' || name === 'link') && parts[1]) link(parts[0], parts[1]);
    else if (name === 'entity' && Array.isArray(data) && typeof data[1] === 'string') put(data[1]);
    else drop();
    return used;
  }

  // `Wrap it in a <section>, not a <div>.` is about tags. Anywhere else a bare tag only wraps words.
  function isNamed(i, whole, closing, rest, name, final) {
    if (rest.trim() || gap.includes('\n') || !/[\p{L}\p{N}]/u.test(line) || !/[ \t(“"‘']/.test(before())) return false;
    if (closing) return !opened.get(name);
    const from = i + whole.length;
    const eol = raw.indexOf('\n', from);
    if (eol < 0 && !final && raw.length - from < LIMIT) return MORE;
    const after = raw.slice(from, eol < 0 ? from + LIMIT : Math.min(eol, from + LIMIT));
    return /^(?:$|[ \t,.;:!?)”"’'])/.test(after) && !new RegExp(`</${name}\\s*>`, 'i').test(after);
  }

  function readTag(i, final) {
    const comment = raw.startsWith('<!--', i);
    if (comment) {
      const end = raw.indexOf('-->', i + 4);
      if (end < 0) {
        if (!final) return MORE;
        put('<');
        return 1;
      }
      drop();
      return end + 3 - i;
    }
    if (!final && '<!--'.startsWith(raw.slice(i, i + 4))) return MORE;
    const address = at(/<((?:https?|file|conversation|codex|think):\/\/[^<>\s]+)>/y, i);
    if (address) { bare(address[1]); return address[0].length; }
    const mail = at(/<(?:mailto:)?([^<>\s@]+@[^<>\s@]+\.[a-z]+)>/iy, i);
    if (mail) { put(mail[1]); return mail[0].length; }
    // A picture can be written out inside its own tag, and nothing else is that long.
    const near = raw.slice(i, i + LIMIT);
    const long = /^<\w+\s[^>]{0,300}["']data:/.test(near);
    const tag = /^<(\/?)([A-Za-z][\w-]*)((?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?)\/?>/.exec(long ? raw.slice(i) : near);
    if (!tag) {
      if (!final && (long || (near.length < LIMIT && /^<(?:\/?[A-Za-z][^<>\n]{0,1500}(?:"[^"]*)?|\/)?$/.test(near)))) return MORE;
      put('<');
      return 1;
    }
    const [whole, closing, rawName, rest] = tag;
    const name = rawName.toLowerCase();
    const wraps = WRAPPERS.has(name) || PAIRS[name] || /^(?:h[1-6r]|p|ul|ol|li|img|video|audio|iframe|embed)$/.test(name);
    if (wraps) {
      const named = isNamed(i, whole, closing, rest, name, final);
      if (named === MORE) return MORE;
      if (named) { put('<'); return 1; }
      opened.set(name, Math.max(0, (opened.get(name) || 0) + (closing ? -1 : 1)));
    }
    const got = rest ? attributes(rest) : {};
    if (PLUMBING.has(name)) {
      if (!closing) {
        const close = new RegExp(`</${rawName}\\s*>`, 'ig');
        close.lastIndex = i + whole.length;
        const end = close.exec(raw);
        if (end) { drop(); return end.index + end[0].length - i; }
        if (!final) return MORE;
      }
      drop();
      return whole.length;
    }
    if (name === 'agent-embed' || name === 'iframe' || name === 'embed') {
      if (!closing && (got.src || got.path)) show(got.src || got.path, got.title || got.alt || '', { visual: true });
      else drop();
      return whole.length;
    }
    if (name === 'plugin-card' && !closing) {
      const plugin = nameOf(got['catalog-id'] || got.id || got.name || '');
      if (plugin) put(`${plugin} plugin`);
      return whole.length;
    }
    if (name === 'br') {
      if (inRow()) put('<br>');
      else if (inLabel) gap += ' ';
      else gap += `\n${under()}`;
      return whole.length;
    }
    if (name === 'img') {
      if (got.src) show(got.src, got.alt || got.title || '');
      return whole.length;
    }
    if (name === 'video' || name === 'audio') {
      if (!closing && got.src) link(got.title || nameOf(got.src), got.src);
      return whole.length;
    }
    if (name === 'details') {
      alone(closing ? '</details>' : /(?:^|\s)open(?:\s|=|$)/i.test(rest) ? '<details open>' : '<details>', false);
      return whole.length;
    }
    if (name === 'summary') {
      if (closing) return whole.length;
      const end = raw.indexOf('</summary>', i);
      if (end < 0) {
        if (!final) return MORE;
        return whole.length;
      }
      const words = inside(raw.slice(i + whole.length, end)).replace(/^#+\s+/, '');
      alone(`<summary>${words || 'More'}</summary>`, false);
      return end + '</summary>'.length - i;
    }
    if (name === 'a') {
      const end = raw.indexOf('</a>', i);
      if (closing || !got.href) return whole.length;
      if (end < 0 && !final) return MORE;
      if (end < 0) return whole.length;
      link(inside(raw.slice(i + whole.length, end)), got.href);
      return end + 4 - i;
    }
    if (PAIRS[name]) {
      const pair = PAIRS[name];
      if (closing && /[ \t]$/.test(gap) && !gap.includes('\n')) { const held = gap; gap = ''; put(pair); gap = held; } else if (closing) put(pair);
      else {
        const from = i + whole.length;
        const lead = at(/[ \t]*/y, from)[0].length;
        if (from + lead >= raw.length && !final) return MORE;
        put(pair);
        return whole.length + lead;
      }
      return whole.length;
    }
    const heading = /^h([1-6])$/.exec(name);
    if (heading) {
      if (closing) next = '\n\n';
      else { if (began && !gap.includes('\n\n')) gap = '\n\n'; put(`${'#'.repeat(Number(heading[1]))} `); }
      return whole.length;
    }
    if (name === 'hr') { alone('---', true); return whole.length; }
    if (name === 'li') {
      if (!closing) { if (began && !gap.includes('\n')) gap = '\n'; put('- '); }
      return whole.length;
    }
    if (name === 'p' || name === 'ul' || name === 'ol') {
      if (began && !gap.includes('\n\n')) gap = '\n\n';
      return whole.length;
    }
    if (WRAPPERS.has(name)) return whole.length;
    put('<');
    return 1;
  }

  // Matched once for a whole passage, so a page of open brackets is read once and not once for each.
  function pairUp(from, final) {
    const shut = new Map();
    const open = [];
    const stop = Math.min(raw.length, from + 5 * LIMIT);
    let j = from;
    while (j < stop) {
      const c = raw[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '`') {
        const end = codeEnd(j, final);
        if (end === MORE) break;
        j = end || j + at(/`+/y, j)[0].length;
        continue;
      }
      if (c === '[') open.push(j);
      else if (c === ']') { if (open.length) shut.set(open.pop(), j); }
      else if (c === '\n' && isBlankAt(raw, j)) return { from, to: j, wall: true, shut };
      j += 1;
    }
    return { from, to: j, wall: false, shut };
  }

  function closeBracket(i, final) {
    const known = pairs && i >= pairs.from && i < pairs.to
      && (pairs.wall || pairs.shut.has(i) || pairs.to - i > LIMIT);
    if (!known) pairs = pairUp(i, final);
    const close = pairs.shut.get(i);
    if (close !== undefined) return close - i > LIMIT ? null : close;
    if (pairs.wall || pairs.to - i > LIMIT) return null;
    // The next line may turn out to be blank. Only the rest of it can say.
    return final ? null : MORE;
  }

  function readTarget(i, final) { // raw[i] is the opening parenthesis
    let depth = 0;
    for (let j = i; j < raw.length; j += 1) {
      const c = raw[j];
      if (c === '\\') { j += 1; continue; }
      if (c === '\n') return null;
      if (c === '<' && !raw.slice(i + 1, j).trim()) {
        const end = raw.indexOf('>', j);
        if (end < 0) return final ? null : MORE;
        j = end;
        continue;
      }
      if (c === '(') depth += 1;
      else if (c === ')') {
        depth -= 1;
        if (!depth) return { inner: raw.slice(i + 1, j), end: j + 1 };
      }
      if (j - i > LIMIT) return null;
    }
    return final ? null : MORE;
  }

  function readBracket(i, final) {
    const picture = raw[i] === '!';
    const open = picture ? i + 1 : i;
    if (picture && open >= raw.length && !final) return MORE;
    if (raw[open] !== '[') { put('!'); return 1; }
    const literal = () => { put(raw.slice(i, open + 1)); return open + 1 - i; };

    if (!picture && lineStart() && lineNow().includes('>')) {
      const alert = at(/\[!([A-Za-z]+)\]/y, i);
      const word = alert && ALERTS[alert[1].toLowerCase()];
      if (word) { put(`**${word}**`); return alert[0].length; }
    }
    const close = closeBracket(open, final);
    if (close === MORE) return MORE;
    if (!close) return literal();
    if (close + 1 >= raw.length && !final) return MORE;
    if (raw[close + 1] !== '(') return literal();

    const label = raw.slice(open + 1, close);
    const charm = !picture && label.startsWith('[') && label.endsWith(']') && !label.startsWith('[[');
    const to = readTarget(close + 1, final);
    if (to === MORE) return MORE;
    if (!to) return literal();
    let target = to.inner.trim();
    const titled = /^(<[^>]*>|\S+)\s+(?:"[^"]*"|'[^']*')$/.exec(target);
    if (titled) target = titled[1];
    if (/^<.*>$/.test(target)) target = target.slice(1, -1);
    target = target.replace(/\\([()\\_*[\]])/g, '$1');
    const local = /^(?:[a-z][a-z0-9+.-]*:\/\/|\/|~\/|\.{1,2}\/|#)/i.test(target);
    // His own marks look like links: `[[help]](the distinction …`. A link says where it goes.
    if (/\s/.test(target) && !/^(?:file:\/\/|\/|~\/|\.{1,2}\/)/i.test(target)) return literal();
    if (charm && !local) return literal();
    if (!local && target && !/[./#:]/.test(target)) return literal();
    // `row[i](obj.key)` is code, unless there is such a file.
    if (!local && !picture && /[\p{L}\p{N}_]/u.test(before()) && !links.resolve(target, {})) return literal();
    if (!target && !label.trim()) return literal();

    if (picture) show(target, inside(label).replace(/[*`]/g, ''));
    else {
      const nested = /^!\[/.test(label.trim());
      if (nested && !inLabel) put(cleanReply(label, ctx));
      else {
        const words = inside(label);
        link(charm ? `[${words}]` : words, target);
      }
    }
    return to.end - i;
  }

  // An address on its own, such as https://… in the middle of a sentence.
  function bare(url) {
    const web = /^https?:/i.test(url);
    const found = links.resolve(url, {});
    const local = !web || /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])/i.test(url);
    const words = local ? (found ? nameOf(url) : url.replace(/^\w+:\/\//, '')) : shortAddress(url);
    if (!found || inLabel) put(words);
    else put(`[${words}](${found.url})`);
  }

  function readPlain(i, final) {
    PLAIN.lastIndex = i;
    let run = PLAIN.exec(raw)?.[0] || '';
    const end = i + run.length;
    if (end === raw.length ? !final : raw[end] === ':') {
      // The start of an address may be the end of these words.
      const word = /(?:^|[^\p{L}\p{N}_])([a-z]{1,12})$/iu.exec(run.slice(-14));
      const low = word?.[1].toLowerCase();
      if (low && (word.index || run.length > 14 || word[0] !== word[1] || !/[\p{L}\p{N}_]/u.test(before()))) {
        if (end === raw.length) {
          if (SCHEMES.some((s) => s.startsWith(low))) run = run.slice(0, -low.length);
        } else if (SCHEMES.includes(low)) {
          const rest = raw.slice(end, end + 3);
          if (rest === '://' || (!final && end + 3 > raw.length && '://'.startsWith(rest))) run = run.slice(0, -low.length);
        }
      }
    }
    if (run) { put(run); return run.length; }
    const word = /^[a-z]+/i.exec(raw.slice(i, i + 14));
    if (!word) { put(raw[i]); return 1; }
    const stop = i + word[0].length;
    if (!raw.startsWith('://', stop)) return MORE;
    ADDRESS.lastIndex = i;
    const found = ADDRESS.exec(raw)[0];
    if (i + found.length >= raw.length && !final) return MORE;
    let url = found;
    for (;;) {
      const less = url.replace(/[.,;:!?'’*_~…]+$/, '');
      const count = (c) => less.split(c).length;
      const cut = (less.endsWith(')') && count(')') > count('(')) || (less.endsWith(']') && count(']') > count('['))
        ? less.slice(0, -1) : less;
      if (cut === url) break;
      url = cut;
    }
    if (url.length <= word[0].length + 3) { put(found); return found.length; }
    bare(url);
    return url.length;
  }

  function readMath(i, final) {
    const block = raw.startsWith('$$', i);
    const m = block ? at(/\$\$([^$]{1,1500})\$\$/y, i) : at(/\$(\\[a-zA-Z][^$\n]{0,300})\$/y, i);
    // Prices, `$$ to $$$`, are not a formula.
    if (m && (!block || /\\[a-zA-Z]|[=^_+×÷≤≥<>]|\d\s*[-*/]\s*\d/.test(m[1]))) { put(plainMath(m[1])); return m[0].length; }
    if (!m && !final && (block ? at(/\$\$[^$]{0,1500}\$?$/y, i) : at(/\$(?:\\(?:[a-zA-Z][^$\n]{0,300})?)?$/y, i))) return MORE;
    put('$');
    return 1;
  }

  function readEscape(i, final) {
    if (i + 1 >= raw.length && !final) return MORE;
    const c = raw[i + 1];
    if (c === '(' || c === '[') {
      const shut = c === '(' ? '\\)' : '\\]';
      const eol = c === '(' ? raw.indexOf('\n', i) : raw.indexOf('\n\n', i);
      const end = raw.indexOf(shut, i + 2);
      if (end > 0 && (eol < 0 || end < eol) && end - i < 1500) {
        const math = raw.slice(i + 2, end);
        if (/\\[a-zA-Z]|[=^_]/.test(math)) { put(plainMath(math)); return end + 2 - i; }
      } else if (end < 0 && eol < 0 && !final && raw.length - i < 1500) return MORE;
    }
    put(raw.slice(i, i + 2));
    return Math.min(2, raw.length - i);
  }

  function readEntity(i, final) {
    const m = at(/&(#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,8});/iy, i);
    if (!m) {
      if (!final && at(/&#?[a-z\d]{0,9}$/iy, i)) return MORE;
      put('&');
      return 1;
    }
    let shown = ENTITIES[m[1]] ?? ENTITIES[m[1].toLowerCase()];
    if (m[1][0] === '#') {
      const point = /^#x/i.test(m[1]) ? parseInt(m[1].slice(2), 16) : Number(m[1].slice(1));
      try { shown = String.fromCodePoint(point); } catch { shown = undefined; }
    }
    // A tag he is being told about must not become one.
    if (shown === '<') {
      if (!final && at(/&lt;\/?[a-z]{0,7}$/iy, i)) return MORE;
      if (at(/&lt;\/?(?:details|summary|br)\b/iy, i)) shown = undefined;
    }
    put(shown ?? m[0]);
    return m[0].length;
  }

  function token(i, final) {
    const c = raw[i];
    switch (c) {
      case '`': return readCode(i, final);
      case '~': return readTildes(i, final);
      case ':': return readDirective(i, final);
      case '<': return readTag(i, final);
      case '[': case '!': return readBracket(i, final);
      case '$': return readMath(i, final);
      case '&': return readEntity(i, final);
      case '\\': return readEscape(i, final);
      case '\ue200': return readToken(i, final);
      case '\x1b': if (!final && raw.length - i < 16) return MORE; return 1;
      case '【': {
        const m = at(/【[^】\n]{1,200}】/y, i);
        if (m?.[0].includes('†')) { drop(); return m[0].length; }
        if (!m && !final && !/\n/.test(raw.slice(i)) && raw.length - i < 200) return MORE;
        put(c);
        return 1;
      }
      default:
    }
    if (c >= '\ue000' && c <= '\uf8fe') { drop(); return 1; }
    return readPlain(i, final);
  }

  function read(final) {
    let i = 0;
    pairs = null;
    while (i < raw.length) {
      let used;
      if (fence) used = readFence(i, final);
      else {
        const white = at(WHITE, i);
        if (white) {
          if (white[0].endsWith('\r') && i + white[0].length === raw.length && !final) {
            // The other half of a line ending may still be coming.
            if (white[0].length > 1) gap += white[0].slice(0, -1).replace(/\r\n?/g, '\n');
            i += white[0].length - 1;
            break;
          }
          gap += white[0].replace(/\r\n?/g, '\n');
          used = white[0].length;
        } else used = token(i, final);
      }
      if (used === MORE) break;
      i += used;
    }
    raw = raw.slice(i);
    const fresh = out;
    out = '';
    return fresh;
  }

  return {
    push(text) {
      raw += half + String(text ?? '');
      half = '';
      const cut = /(?:[\ud800-\udbff]|\x1b(?:\[[0-9;?]*|\][^\x07\x1b]{0,4000}\x1b?)?)$/.exec(raw);
      if (cut) { half = cut[0]; raw = raw.slice(0, cut.index); }
      if (raw.includes('\x1b')) raw = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
      return read(false);
    },
    // What was said before a tool ran and what is said after it are two passages.
    pause() {
      if (half[0] !== '\x1b') raw += half;
      half = '';
      let rest = read(true);
      if (fence) {
        put(`\n${fence.mark.repeat(fence.size)}`);
        fence = null;
        rest += out;
        out = '';
      }
      if (began && !gap.includes('\n\n')) next = '\n\n';
      return rest;
    },
    end() {
      if (half[0] !== '\x1b') raw += half;
      half = '';
      return read(true);
    },
  };
}

/** The whole reply at once. */
export function cleanReply(text, ctx = {}) {
  const stream = createReplyStream(ctx);
  return stream.push(text) + stream.end();
}

/** A reply with the marks that only said what was done kept apart from its words. */
export function readReply(text, ctx = {}) {
  const activities = [];
  const shown = cleanReply(text, { ...ctx, activity: (a) => activities.push(a) });
  return { text: shown, activities };
}

// ---------------------------------------------------------------------------
// Titles, alerts, tools and errors: everything else that is read on the glass.

const CREDITS = /(?:^|(?<!\s)\s+)(?:Quote \d+ · "|Dictated(?: and edited)? · "|From my Book · ")[\s\S]*$/;

// Only the first line or two is ever shown, so no more than that is read.
function withoutMarks(text) {
  return text.slice(0, 3000)
    .replace(/!\[((?:[^[\]]|\[[^[\]]*\])*)\]\([^)\s]*\)/g, '$1')
    .replace(/(?<!\[)\[((?:[^[\]]|\[\[[^[\]]*\]\]|\[[^[\]]*\])+)\]\((?:https?:|\/|file:|#|conversation:)[^)\s]*\)/g, '$1')
    .replace(/<\/?(?:details|summary|br)[^>]*>/g, ' ')
    .replace(/(?<!`)(`+)(?!`)([^\n]*?[^`\n])\1(?!`)/g, '$2')
    .replace(/(^|\s)`{3,}\w*(?=\s|$)/g, '$1')
    .replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, '$1')
    .replace(/(?<![\w*])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\w*])/g, '$1')
    .replace(/\\([\\`*_{}[\]()#+.!<>$|~-])/g, '$1');
}

function clip(text, size) {
  if (text.length <= size) return text;
  const cut = text.slice(0, size - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > size * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:([]+$/, '')}…`;
}

/** The part before a bare `(`, which is where careful spelling ends. */
function spelled(lines) {
  const end = lines.findIndex((l) => l.trim() === '(');
  const head = end < 0 ? lines : lines.slice(0, end);
  return head.some((l) => l.trim()) ? head : lines.filter((l) => l.trim() !== '(');
}

/** What a room is called on the Desk: his own first words, without anyone's marks. */
export function plainTitle(raw, fallback = '') {
  let text = String(raw ?? '').replace(/\r\n?/g, '\n').trim();
  if (/^(?:(?:Session|Claude|Codex)\s+)?[\da-f]{8}(?:-[\da-f-]{4,})?$/i.test(text)) text = '';
  text = text.replace(/^\[(?:Chat|Code|Think|Build)\s+Mode[^\]]*\]\s*/i, '').replace(/^@\[Quote\]\s*/i, '').replace(CREDITS, '');
  if (!text) return fallback;
  let lines = spelled(text.split('\n').map((l) => l.trim())).filter((l) => l && !/^[-=*_]{3,}$/.test(l));
  const own = lines.filter((l) => l[0] !== '>');
  lines = (own.length ? own : lines).map((l) => l.slice(0, 3000).replace(/^[\s>]*(?:#{1,6}\s+|[-*+]\s+)?/, ''));
  text = withoutMarks(lines.join(' ')).replace(/\s+/g, ' ').trim();
  // Another app may already have pressed the lines together.
  text = text.replace(/^>\s+/, '').replace(/\s\((?:\s.*)?$/, '').trim() || text;
  return clip(text, 100) || fallback;
}

/** A folder an agent made to try something out. A room opened there isn't his. */
export function scratchFolder(cwd) {
  return /^(?:\/private)?\/(?:tmp|var\/folders)(?:\/|$)|\/Library\/Application Support\/Claude\/side-session-notes\//.test(String(cwd || ''));
}

/** The first words of a reply, for an alert. */
export function plainPreview(text, size = 140) {
  const lines = spelled(String(text ?? '').split('\n').map((l) => l.trim().slice(0, 3000)))
    .filter((l) => l && !/^(?:`{3}|~{3}|[\s:|-]+$|!\[|<\/?details|[-*_]{3,}$)/.test(l))
    .map((l) => l.replace(/^[\s>]*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)?(?:\[[ xX]\]\s+)?/, '').replace(/\s+/g, ' ').replace(/ ?\| ?/g, ' '));
  return clip(withoutMarks(lines.join(' ')).replace(/\s+/g, ' ').trim(), size);
}

const TOOL_NAMES = [
  ['Command', /^(?:bash|shell|exec|exec_?command|command_?execution|local_shell(?:_call)?|run_?command|execute|terminal|command_status|send_command_input|write_stdin|run_terminal.*)$/],
  ['Web search', /^(?:web_?search(?:_call)?|search_web|google_search)$/],
  ['Web page', /^(?:web_?fetch|read_url_content|fetch|open_url)$/],
  ['Search', /^(?:grep|glob|search|find|ls|list_dir|grep_search|codebase_search|file_search|find_by_name|toolsearch|tool_search)$/],
  ['File', /^(?:read|read_?file|view|view_file|open|view_file_outline|view_code_item)$/],
  ['Edit', /^(?:edit|multi_?edit|write|write_?file|edit_file|write_to_file|notebook_?edit|file_?change|apply_patch|replace_file_content|multi_replace_file_content|str_replace.*|delete|move)$/],
  ['Aide', /^(?:agent|task|sub_?agent_?activity|collab.*|spawn_agent|invoke_subagent|define_subagent|manage_subagents|browser_subagent|wait_agent|close_agent)$/],
  ['Message', /^(?:send_?message|send_input|senduserfile|notify_user|push_?notification|message_user)$/],
  ['Picture', /^(?:image_?view|view_image|image_?generation|generate_image|imagegen)$/],
  ['Plan', /^(?:todowrite|todo_write|update_plan|update_steps|task_boundary|task(?:create|update|list|get|stop|output)|manage_task|enterplanmode|exitplanmode|plan)$/],
  ['Summary', /^(?:context_?compaction|compaction|compact)$/],
  ['Skill', /^(?:skill|activate_skill)$/],
  ['Timer', /^(?:schedule|schedulewakeup|croncreate|crondelete|cronlist|monitor|sleep|wait)$/],
  ['Question', /^(?:askuserquestion|request_user_input(?:_async)?|ask_user)$/],
];

const PATHLIKE = /^(?:~|\.{0,2}|[A-Za-z0-9_.@-]+)\/\S*$/;

const arePaths = (text) => text.includes(', ') && text.split(', ').every((p) => !p.includes(',') && p.slice(0, -1).includes('/'));

function plainDetail(name, detail) {
  let text = Array.isArray(detail) ? detail.join(' ') : typeof detail === 'string' ? detail : '';
  text = text.replace(/\s+/g, ' ').trim();
  if (!text || /^[[{]/.test(text)) return '';
  if (name === 'Command') {
    const shell = /^(?:\S*\/)?(?:zsh|bash|sh) -\w*c (['"]?)([\s\S]*)\1$/.exec(text);
    if (shell) text = shell[2].replace(/'\\''|'"'"'/g, "'").trim();
    text = text.replace(/^cd (?:'[^']*'|"[^"]*"|[^\s;&|]+)\s*(?:&&|;)\s*/, '');
  } else if (/^https?:\/\//.test(text)) text = shortAddress(text);
  else if (/^select:/.test(text)) return '';
  else if (arePaths(text)) text = text.split(', ').map((p) => p.split('/').pop()).join(', ');
  else if (PATHLIKE.test(text) || /^\/.*\.\w{1,6}$/.test(text)) text = text.replace(/\/$/, '').split('/').pop();
  text = text.replace(/\/Users\/[^/\s]+\//g, '~/');
  return clip(text, 90);
}

/** A tool in one plain word, with what it was used on. */
export function plainTool(tool = {}) {
  const raw = String(tool.name || 'tool').trim();
  const mcp = /^mcp__.+?__(.+)$/.exec(raw);
  const bareName = mcp ? mcp[1] : raw;
  const key = bareName.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().replace(/[\s-]+/g, '_');
  const flat = key.replace(/_/g, '');
  let name = mcp ? '' : TOOL_NAMES.find(([, re]) => re.test(key) || re.test(flat))?.[0] || '';
  if (!name && mcp && /browser|chrome/i.test(raw)) name = 'Browser';
  if (!name && /^mcp_?tool_?call$|^call_mcp_tool$|^dynamic_tool_call$/.test(key)) name = 'Tool';
  let detail = plainDetail(name, tool.detail);
  if (!name) {
    // A sentence from the engine is already plain. A code name becomes words.
    const words = /\s/.test(bareName) ? bareName : key.replace(/_/g, ' ').trim();
    name = words ? words[0].toUpperCase() + words.slice(1) : 'Tool';
    name = clip(name.replace(/\/Users\/[^/\s]+\//g, '~/'), 60);
  } else if (name === 'Tool' && detail) detail = detail.replace(/_/g, ' ');
  if (name === 'Browser' && !detail) detail = clip(key.replace(/^browser_/, '').replace(/_(?:context_)?mcp$/, '').replace(/_/g, ' '), 60);
  const { name: _n, detail: _d, ...rest } = tool;
  return { ...rest, name, ...(detail && detail.toLowerCase() !== name.toLowerCase() ? { detail } : {}) };
}

// "You've hit your 5-hour limit · resets 8am (America/Chicago) · out of usage credits"
// "You've hit your Fable limit · resets Dec 30 at 4am (America/Phoenix). Switch to another model, or …"
// Say which limit it was: a week, five hours and one model are three meters,
// and a full one beside two that look empty reads to him as being shut out.
// One model running out leaves the others. A week or five hours running out
// leaves the wait, or usage credits when he has any, so say when he has none.
const USED_UP = /^You.ve hit your (?:([^·\n]{1,40}?) )?limit\b(?: for ([\w-]+(?:\.[\w-]+)*(?: [\w-]+(?:\.[\w-]+)*)?))?/i;
const BACK_AT = /(?:resets|try again at)(?: ([A-Z][a-z]{2} \d{1,2})(?:st|nd|rd|th)?(?:, \d{4})?)?(?: at|,)? (\d{1,2}(?::\d\d)?) ?([ap])m\b(?: \(([\w/+-]+)\))?/i;

const NO_CREDITS = /\bout of (usage credits|extra usage)\b/i;

function usedUp(text, who, clock) {
  const [hit, kind = '', named = ''] = USED_UP.exec(text) || [];
  if (!hit) return '';
  const model = named || (/^(?:weekly|usage|session|\d.*|.*(?:hour|org|monthly|daily).*)$/i.test(kind) ? '' : kind);
  const stretch = /^(?:(?:\d+|[a-z]+)[- ]hour|session)$/i.test(kind) ? kind.toLowerCase().replace(' ', '-') : '';
  const [back, day, hour, half, zone] = BACK_AT.exec(text) || [];
  // The Mac's clock now, and by what it reads rather than what the zone is called.
  const away = zone && !sameClock(zone, clock || macZone());
  const spent = model ? `You’ve used up your ${model}`
    : /^weekly$/i.test(kind) ? `You’ve used up this week’s ${who}`
    : stretch ? `You’ve used up ${who}’s ${stretch} limit`
    : `You’ve used up your ${who} for now`;
  const credits = model ? '' : NO_CREDITS.exec(text)?.[1].toLowerCase();
  const when = back ? ` It’s back ${day ? `${day} ` : ''}at ${hour.replace(/:00$/, '')} ${half.toLowerCase()}m${away ? ` in ${zone.split('/').pop().replace(/_/g, ' ')}` : ''}.` : '';
  return `${spent}${credits ? ` and you’re out of ${credits}` : ''}.${when}${model ? ' Another model can go on from here.' : ''}`;
}

/** An error in words he can act on. */
export function plainError(message, engine = '', clock = '') {
  let text = String(message?.message ?? message ?? '').replace(/\x1b\[[0-9;]*m/g, '').trim();
  const who = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }[engine] || 'The agent';
  if (!text) return `${who} stopped without saying why.`;
  const inner = /"message"\s*:\s*"((?:[^"\\]|\\.)+)"/.exec(text);
  if (inner) { try { text = JSON.parse(`"${inner[1]}"`); } catch { text = inner[1]; } }
  text = text.replace(/^(?:Error:\s*)+/i, '').replace(/^API Error:?\s*(?:\d{3}\b)?[\s:·-]*/i, '').trim() || text;
  const spent = usedUp(text, who, clock);
  if (spent) return spent;
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH|ETIMEDOUT|fetch failed|Unable to connect|Can.t reach the API|check your internet|Connection error|network (?:error|connection)|socket hang up|stream disconnected/i.test(text)) {
    return `The Mac lost its internet connection, so ${who === 'The agent' ? 'the agent' : who} stopped.`;
  }
  if (/Connection lost mid-response/i.test(text)) return 'The Mac lost its internet connection partway. The reply above may be cut short.';
  if (/RPC timeout:? *(?:initialize|session\/|thread\/|turn\/start|account)/i.test(text) || /did not (?:start|initialize) in time/i.test(text)) {
    return `${who} took too long to start, so your order never reached it.`;
  }
  if (/does not support this model|requires? (?:a )?newer version|version [\d.]+ or newer/i.test(text)) return `${who} on the Mac needs an update before it can use this model.`;
  if (/overloaded/i.test(text)) return `${who} is overloaded right now. Try again in a minute.`;
  if (/^(?:RPC timeout|\S+ timed out after \d+ms)|timed? ?out/i.test(text) && text.length < 120) return `${who} took too long to answer.`;
  if (/app-server (?:exited|disconnected)|ACP process closed|exited with code|^write EPIPE|spawn \S+ ENOENT/i.test(text)) return `${who} closed before it finished.`;
  if (/^(?:authentication|OAuth|Not logged in|Invalid API key|Please run \/login)/i.test(text)) return `${who} is signed out on the Mac.`;
  return clip(text.replace(/\/Users\/[^/\s]+\//g, '~/').replace(/\s+/g, ' '), 400);
}
