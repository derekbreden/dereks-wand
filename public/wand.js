import { combineVoiceText, escapeHtml as esc, readableLines, renderInlineMarkdown, renderMarkdown } from './think-client.js';

// A bare opening line is shared syntax in both directions. Quoted turns, code,
// ((…)) and closed asides are part of the words and never delimit a card.
export function splitSpell(text) {
  return splitOriginal(text.replace(/\r\n?/g, '\n'));
}

function splitOriginal(text) {
  if (!text.includes('(')) return null;
  const lines = text.split('\n');
  let fence = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (marker && !fence) { fence = marker[1]; continue; }
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !line.slice(marker[0].length).trim()) fence = '';
      continue;
    }
    if (!i || !/^\((?!\()/.test(line)) continue;
    if (line.trim() !== '(') {
      let depth = 0;
      for (const c of line) {
        if (c === '(') depth++;
        if (c === ')' && --depth === 0) break;
      }
      if (!depth) continue;
    }
    const spell = lines.slice(0, i).join('\n').replace(/[\r\n]+$/, '');
    if (!spell.trim()) continue;
    const notes = [line.slice(1), ...lines.slice(i + 1)].join('\n').trimStart();
    return { spell, notes };
  }
  return null;
}

export function spellToSpeech(text, expanded = false) {
  return text
    .replace(/([a-zA-Z])\(\((er|est)\)\)(?!\w)/g, '$1$2')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\bIm a\b/g, expanded ? 'I am a' : "I'm a")
    .replace(/[\[\]*`~]/g, '')
    .replace(/[(]+/g, ', ').replace(/[)]+/g, ', ')
    .replace(/!!|<</g, ' ').replace(/\n+/g, '. ')
    .replace(/([.!?,])\./g, '$1').trim();
}

// UTF-16 matches textarea selection offsets and the wire format. Gaps were
// tapped. An edit within an utterance keeps the original hearing with it.
export function editSpans(before, after, spans) {
  if (!spans.length || before === after) return spans;
  let left = 0;
  while (left < before.length && before[left] === after[left]) left++;
  // Never split the two UTF-16 units of one character when adjacent emoji share a unit.
  if (/[\uDC00-\uDFFF]/.test(before[left])) left--;
  let right = before.length;
  const delta = after.length - right;
  while (right > left && right + delta > left && before[right - 1] === after[right + delta - 1]) right--;
  if (/[\uDC00-\uDFFF]/.test(before[right])) right++;
  const out = [];
  for (const span of spans) {
    if (span.origin === 'tapped') continue;
    if (span.end <= left) { out.push(span); continue; }
    if (span.start >= right) {
      out.push({ ...span, start: span.start + delta, end: span.end + delta });
      continue;
    }
    // Replacement text belongs only to the first affected recording.
    const coversStart = span.start < left || (span.start === left && right <= span.end);
    const start = coversStart ? span.start : right + delta;
    const end = (coversStart ? Math.max(span.end, right) : span.end) + delta;
    if (end > start) out.push({
      ...span, start, end, origin: 'edited_transcript',
      asrRaw: span.asrRaw ?? before.slice(span.start, span.end),
    });
  }
  return out;
}

function section({ text, spans = [] }, start, end = text.length) {
  return {
    text: text.slice(start, end),
    spans: spans.filter(s => start < end && s.start < end && s.end > start).map(s => ({
      ...s, start: Math.max(0, s.start - start), end: Math.min(end, s.end) - start,
    })),
  };
}

function append(a, separator, b) {
  const offset = a.text.length + separator.length;
  return {
    text: a.text + separator + b.text,
    spans: [...(a.spans || []), ...(b.spans || []).map(s => ({
      ...s, start: s.start + offset, end: s.end + offset,
    }))],
  };
}

// Each partial replaces the same original selection, even if focus has since
// moved to the other field. Keep the words and clip offsets on both sides.
export function dictate(draft, raw, { audioClipId } = {}) {
  const { text, selectionStart = text.length, selectionEnd = selectionStart } = draft;
  const spoken = raw.trimStart();
  if (!spoken) return draft;
  const before = section(draft, 0, selectionStart);
  const after = section(draft, selectionEnd);
  const speech = { text: spoken, spans: [{
    start: 0, end: spoken.length, origin: 'transcribed',
    asrRaw: raw, ...(audioClipId ? { audioClipId } : {}),
  }] };
  const separator = selectionStart === text.length
    ? combineVoiceText(text, spoken).slice(text.length, -spoken.length) : '';
  const first = append(before, separator, speech);
  const result = append(first, '', after);
  if (draft.selectionStart != null) result.selectionStart = result.selectionEnd = first.text.length;
  return result;
}

// Only the fixed line splits an editable draft. Older inline opens, quoted
// parentheses, and code are still the author's words. Preserve blank lines
// beyond the ones in the separator, along with UTF-16 voice offsets.
export function divideDraft({ text = '', spans = [] } = {}) {
  const draft = { text, spans };
  let fence = '';
  if (text.includes('(')) {
    for (const { 0: line, index } of text.matchAll(/^[^\n]*/gm)) {
      const marker = line.match(/^ {0,3}(`{3,}|~{3,})/);
      if (marker && !fence) { fence = marker[1]; continue; }
      if (fence) {
        if (marker && marker[1].startsWith(fence) && !line.slice(marker[0].length).trim()) fence = '';
        continue;
      }
      if (line.trimEnd() !== '(') continue;
      const end = index - (text.slice(0, index).match(/(?:\r?\n){1,2}$/)?.[0].length || 0);
      return {
        spell: section(draft, 0, end),
        rambling: section(draft, Math.min(text.length, index + line.length + 1)),
        tangent: true,
      };
    }
  }
  return { spell: draft, rambling: { text: '', spans: [] }, tangent: false };
}

// The existing draft record works across clients. A draft with no rambling
// stays as typed. A cast always includes the tangent, even for just a file.
export function joinDraft(spell, rambling) {
  // Some keyboards replace the field in one input event without a paste
  // event. Adopt an existing leading tangent there as well.
  if (/^\([ \t]*\r?\n/.test(rambling.text)) rambling = divideDraft(rambling).rambling;
  if (!rambling.text) return spell;
  if (divideDraft(spell).tangent) return append(spell, '\n', rambling);
  return append(spell, spell.text ? '\n\n(\n' : '(\n', rambling);
}

function quotedLines(quote) {
  return quote.excerpt.split('\n').map(line => line ? `> ${line}` : '>').join('\n').trim();
}

export function composeOrder({ text = '', spans = [], quotes = [] }, editors) {
  const order = { prompt: '', spans: [], quotes: [] };
  function add(body, parts = [], fields = [], gap = '\n\n') {
    if (!body.trim()) return;
    if (order.prompt) order.prompt += gap;
    const offset = order.prompt.length;
    const left = body.length - body.trimStart().length;
    const right = body.trimEnd().length;
    for (const part of parts) {
      const start = offset + Math.max(left, part.start) - left;
      const end = offset + Math.min(right, part.end) - left;
      if (end > start) order.spans.push({ ...part, start, end });
    }
    // Carry the draft's ink across Cast until the Mac returns its own reading.
    // A quote and its reply can contain the same words. Use their actual offsets.
    for (const [field, at] of fields) {
      if (!field?.text || !body.startsWith(field.text, at)) continue;
      for (const key of ['tokens', 'warnings']) {
        for (const mark of field.analysis?.[key] || []) {
          const start = offset + Math.max(left, mark.start + at) - left;
          const end = offset + Math.min(right, mark.end + at) - left;
          if (start >= end) continue;
          order.feedback ??= { tokens: [], warnings: [] };
          order.feedback[key].push({ ...mark, start, end });
        }
      }
    }
    order.prompt += body.slice(left, right);
  }
  // One tangent for the entire cast. Keep each quote with the first
  // part of its own answer and number credits in the same order.
  const cards = quotes.filter(q => q.excerpt?.trim());
  const below = [];
  function excerpt(quote, gap) {
    order.quotes.push(quote);
    add(quotedLines(quote), [], [], gap);
  }
  for (const quote of cards) {
    const reply = divideDraft({ text: quote.replyText || '', spans: quote.spans });
    const ramble = reply.rambling.text.trim();
    const onlyRamble = ramble && !reply.spell.text.trim();
    if (!onlyRamble) {
      excerpt(quote);
      add(reply.spell.text, reply.spell.spans, [[editors?.quoteEditors?.get(quote.id), 0]]);
    }
    if (ramble) below.push({ quote, words: reply.rambling, number: onlyRamble ? 0 : order.quotes.length });
  }
  const { spell, rambling } = divideDraft({ text, spans });
  if (!below.length) {
    const body = append(spell, (spell.text ? '\n\n' : '') + '(' + (rambling.text ? '\n' : ''), rambling);
    add(body.text, body.spans, [[editors?.editor, 0], [editors?.rambling, body.text.length - rambling.text.length]]);
    return order;
  }
  add(spell.text, spell.spans, [[editors?.editor, 0]]);
  add('(');
  let gap = '\n';
  for (const { quote, words, number } of below) {
    if (!number) {
      excerpt(quote, gap);
      gap = '\n\n';
    } else if (cards.length > 1 || spell.text.trim()) {
      // A second blockquote would be a second order on the same words.
      add(`↳ Quote ${number}`, [], [], gap);
      gap = '\n';
    }
    add(words.text, words.spans, [[editors?.quoteRamblings?.get(quote.id), 0]], gap);
    gap = '\n\n';
  }
  add(rambling.text, rambling.spans, [[editors?.rambling, 0]], gap);
  return order;
}

// When the agent never received the order, give the Mac the two general
// fields without also copying the cards into them. Check the entire cast
// before accepting a reconstruction, including the order of repeated quotes.
export function recoverQuoteDraft(prompt, { quotes = [], spans = [] }) {
  if (!quotes.length) return;
  const { spell, rambling, tangent } = divideDraft({ text: prompt, spans });
  if (!tangent) return;
  const heads = [], mixed = [], only = [];
  for (const quote of quotes) {
    const parts = divideDraft({ text: quote.replyText });
    const words = parts.rambling.text.trim();
    if (words && !parts.spell.text.trim()) {
      only.push({ quote, words: quotedLines(quote) + '\n\n' + words });
    } else {
      heads.push(quote);
      if (words) mixed.push({ number: heads.length, words });
    }
  }
  const head = divideDraft({ text: composeOrder({ quotes: heads }).prompt }).spell.text;
  if (!spell.text.startsWith(head)) return;
  const general = section(spell, head ? head.length + 2 : 0);
  // Credits arrive in reading order. Interleave ramble-only cards with
  // continuations in their original order below the line.
  const deck = [];
  let top = 0, lower = 0, next = 0, offset = 0;
  while (lower < only.length || next < mixed.length) {
    if (lower < only.length && rambling.text.startsWith(only[lower].words, offset)) {
      const { quote, words } = only[lower++];
      deck.push(quote);
      offset += words.length;
    } else {
      if (next === mixed.length) return;
      const { number, words } = mixed[next++];
      const label = quotes.length > 1 || general.text.trim() ? `↳ Quote ${number}\n` : '';
      if (!rambling.text.startsWith(label + words, offset)) return;
      deck.push(...heads.slice(top, number));
      top = number;
      offset += label.length + words.length;
    }
    if (offset < rambling.text.length) offset += 2;
  }
  deck.push(...heads.slice(top));
  const draft = { ...joinDraft(general, section(rambling, offset)), quotes: deck };
  if (composeOrder(draft).prompt === prompt) return draft;
}

// The heading should begin with his answer, even when he repeats the
// passage verbatim. Keep its actual position so its ink travels with it.
function liveWords(text, base) {
  let quote, start;
  let end = text.length;
  for (const { 0: line, index } of text.matchAll(/[^\r\n]+/g)) {
    const words = line.trimStart();
    if (!words) continue;
    if (/^>(?:[ \t]|$)/.test(words)) {
      if (start != null) { end = index; break; }
      const excerpt = words.slice(1).trimStart();
      if (excerpt) quote ??= { start: base + index + line.length - excerpt.length, words: excerpt.trimEnd() };
    } else {
      start ??= index + line.length - words.length;
    }
  }
  if (start == null) return quote;
  return { start: base + start, words: text.slice(start, end).trimEnd() };
}

// Limit the search to this run. Further rambling can add context to a spell,
// but a backtick releases it and a new spell takes its place.
export function liveOrder(messages, first) {
  if (!Number.isInteger(first) || first < 0) return null;
  let current = null;
  for (let i = first; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== 'user') continue;
    if (m.text === '`') {
      if (current) current = { ...current, escaped: true };
      continue;
    }
    const { spell, rambling, tangent } = divideDraft(m);
    const cast = tangent && Boolean(spell.text.trim()) && spell.text.trim() !== '`';
    if (current?.cast && !cast) continue;
    const heading = spell.text.trim() ? liveWords(spell.text, 0)
      : liveWords(rambling.text, (m.text || '').length - rambling.text.length);
    current = { index: i, castID: m.castID, cast, escaped: false,
      rambling: tangent && !cast && Boolean(rambling.text.trim()),
      start: heading?.start ?? -1,
      words: heading?.words || m.attachments?.[0]?.name || 'Attachment' };
  }
  return current;
}

export async function sendEscape(api, runId) {
  const payload = { prompt: '`', castID: crypto.randomUUID() };
  const response = await api.steerRun(runId, payload);
  if (response.ok !== true || !['steer', 'queued'].includes(response.delivery)) {
    throw new Error('Couldn’t confirm Escape. Check the room before trying again.');
  }
  return { response, payload };
}

const labels = new Map([
  ['rewrite', 'Another wording'], ['implicit', 'Why these words?'], ['keep', 'Why keep these words?'],
  ['charm', 'In your Book'], ['new', 'New word'], ['operator', 'Mark'],
  ['persistent', 'Standing order'], ['aside', 'Aside'], ['boundary', 'End of the spell'],
]);

// Sweep the original UTF-16 offsets once. Skipping quote markers and rendering
// the tangent separately must not move a reading onto another occurrence.
function ink(text, spans, feedback, mode = 'sent') {
  const { tokens = [], warnings = [] } = feedback || {};
  const edges = [];
  function range({ start, end }, kind) {
    if (Number.isInteger(start) && start >= 0 && start < end && Number.isInteger(end) && end <= text.length
        && !/[\uDC00-\uDFFF]/.test(text[start]) && !/[\uDC00-\uDFFF]/.test(text[end])) {
      edges.push([start, kind, 1], [end, kind, -1]);
    }
  }
  for (const part of spans) if (part.origin !== 'tapped') range(part, part.origin === 'edited_transcript' ? 'edited' : 'dictated');
  for (const t of tokens) if (labels.has(t.kind)) range(t, t.kind);
  for (const w of warnings) range(w, 'warn');
  edges.sort((a, b) => a[0] - b[0]);
  const active = new Map();
  let index = 0;
  return (start = 0, end = text.length) => {
    let html = '';
    while (start < end) {
      while (index < edges.length && edges[index][0] <= start) {
        const [, kind, delta] = edges[index++];
        const count = (active.get(kind) || 0) + delta;
        if (count) active.set(kind, count);
        else active.delete(kind);
      }
      const next = Math.min(edges[index]?.[0] ?? end, end);
      const words = esc(text.slice(start, next));
      const kinds = [...active.keys()].join(' ');
      if (!kinds) html += words;
      else if (mode === 'draft') html += `<mark class="${kinds}">${words}</mark>`;
      else {
        const action = mode === 'sent' ? ` data-feedback="${start}" tabindex="0" role="button" aria-haspopup="dialog" aria-description="Read the feedback on these words"` : '';
        html += `<span class="word-ink ${kinds}"${action}>${words}</span>`;
      }
      start = next;
    }
    return html;
  };
}

export function paintDraft(text, spans, tokens, warnings) {
  return ink(text, spans, { tokens, warnings }, 'draft')() + (text.endsWith('\n') ? '\n' : '');
}

export function previewWords({ text, spans = [], feedback }, start = 0, end = text.length) {
  if (/[\uDC00-\uDFFF]/.test(text[end])) end--;
  return ink(text, spans, feedback, 'preview')(start, end);
}

const glyphs = {
  book: '<path d="M12 6C9 4 5 3 2 4v15c4-1 7 0 10 2 3-2 6-3 10-2V4c-4-.5-7 0-10 2v15"/>',
  tray: '<path d="M2 13 6 5h12l4 8v6H2zM2 13h6l1.5 3h5l1.5-3h6"/>',
  quote: '<path d="M4 14V9a4 4 0 0 1 4-4M4 11h6v7H4zM14 14V9a4 4 0 0 1 4-4m-4 6h6v7h-6z"/>',
  hear: '<path d="M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="3" fill="currentColor"/>',
  mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 18v4"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  fresh: '<path d="M5 19 19 5M7 5h12v12"/>',
  down: '<path d="m5 9 7 7 7-7"/>',
  arrow: '<path d="m9 5 7 7-7 7"/>',
  why: '<path d="M3 12a9 9 0 1 0 3-7l-3 3M3 3v5h5m4-1v6l3 2"/>',
};
const icon = id => `<svg class="wand-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8">${glyphs[id]}</svg>`;
const dateLabel = n => n ? new Date(n).toLocaleString(undefined, { month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit' }) : '';
const post = body => ({ method: 'POST', body: JSON.stringify(body) });
const contains = (range, pos) => pos >= range.start && pos < range.end;

// `live` is what the agent is doing right now, while its words still arrive.
export function renderReply(text, lane = '', live = '', answer = true) {
  // While words arrive, a last `(` may still be the first of `((`. Wait for its line.
  if (live) text = text.replace(/\n\([ \t]*$/, '');
  const split = splitSpell(text);
  const listen = typeof window !== 'undefined' && window.speechSynthesis;
  const card = split ? `<div class="spell-card">
    <div class="spell-lines">${split.spell.split('\n').map((line, index) => {
      const words = line.replace(/^(?:>[ \t]?)+/, '');
      return words.trim()
        ? `<div class="spell-line${words === line ? '' : ' quoted'}" tabindex="0" role="button" data-line="${index}" title="Quote this line">${renderInlineMarkdown(esc(words))}</div>`
        : '<div class="stanza-space"></div>';
    }).join('')}</div>
    <div class="spell-actions">
      <button type="button" data-quote-spell>${icon('quote')}Quote for order</button>
      ${listen ? `<button type="button" data-hear title="Hear this spell">${icon('hear')}Hear</button>` : ''}
      <button type="button" data-hold-spell title="Hold in Spell Tray">${icon('tray')}Hold</button>
      <button type="button" data-source title="Why this spell?" aria-label="Why this spell?">${icon('why')}</button>
    </div>
  </div>` : '';
  const notes = split ? split.notes : text;
  const foot = (notes && answer ? `<button type="button" data-pick-line class="quote-line">${icon('quote')}Quote a line</button>` : '') +
    (live ? `<span class="live-now"><span class="live-dot"></span><span>${esc(live)}</span></span>` : '');
  return `<section class="wand-reply" data-lane="${esc(lane)}">${card}${notes ? `<div class="spell-notes">${renderMarkdown(notes, { live: Boolean(live) })}</div>` : ''}${
    foot && `<div class="reply-foot">${foot}</div>`}</section>`;
}

// His own characters, exactly. Only the `>` that marks a passage he quoted becomes the shape of a quote.
function hisWords(text, paint, offset = 0) {
  const lines = text.split('\n');
  const isQuoted = (line) => /^>(?: |\r?$)/.test(line);
  let html = '';
  for (let i = 0; i < lines.length; ) {
    const quoted = isQuoted(lines[i]);
    let end = i + 1;
    while (end < lines.length && isQuoted(lines[end]) === quoted) end += 1;
    const words = lines.slice(i, end);
    const after = offset + words.join('\n').length;
    if (quoted) html += `<blockquote class="sent-quote${i ? '' : ' first'}${end < lines.length ? '' : ' last'}">${hisWords(words.map((line) => line.replace(/^> ?|\r$/g, '')).join('\n'))}</blockquote>`;
    else {
      // The quote's own space stands in for one empty line beside it.
      if (i && !words[0].trim()) offset += words.shift().length + 1;
      if (end < lines.length && words.length && !words.at(-1).trim()) words.pop();
      const prose = words.join('\n');
      html += paint ? paint(offset, offset + prose.length) : esc(prose);
    }
    offset = after + 1;
    i = end;
  }
  return html;
}

// Try the small omissions first, then a rewording of the whole thought.
// Every step still addresses the original UTF-16 string.
export function wordChanges(text, feedback) {
  const options = (feedback?.tokens || []).filter(t =>
    (t.kind === 'implicit' || (t.kind === 'rewrite' && typeof t.replacement === 'string')) &&
    Number.isInteger(t.start) && Number.isInteger(t.end) && t.start >= 0 && t.start < t.end && t.end <= text.length);
  if (!options.length) return [];
  const chars = new Intl.Segmenter(undefined, { granularity:'grapheme' }).segment(text);
  const fitting = options.filter(t => chars.containing(t.start).index === t.start &&
    (t.end === text.length || chars.containing(t.end).index === t.end));
  const edits = [];
  for (const t of fitting) {
    const after = t.kind === 'rewrite' ? t.replacement : '';
    if (edits.some(e => !!e.after === !!after && e.start < t.end && t.start < e.end)) continue;
    const notes = [...new Set((feedback.tokens || []).filter(n => n.note && n.start < t.end && t.start < n.end).map(n => n.note))];
    edits.push({id: after ? t.start : ~t.start, start:t.start, end:t.end, before:text.slice(t.start,t.end), after, notes});
  }
  return edits.sort((a,b) => Number(!!a.after) - Number(!!b.after) || a.start - b.start);
}

export function choosing(edits, chosen, step) {
  const result = new Set(chosen);
  for (const e of edits) if (e.start < step.end && step.start < e.end) result.delete(e.id);
  result.add(step.id);
  return result;
}

// Consume at most one space at a cut. Never normalize his other spaces,
// punctuation, quoted lines or the boundary above his rambling.
export function together(text, edits, chosen) {
  let result = '', cursor = 0;
  const selected = edits.filter(e => chosen.has(e.id)).sort((a,b) => a.start - b.start);
  for (const e of selected) {
    if (e.start < cursor) continue;
    result += text.slice(cursor, e.start) + e.after;
    cursor = e.end;
    if (!e.after) {
      const left = result.at(-1), right = text[cursor];
      if (right === ' ' && !selected.some(e => e.start === cursor) && (!left || /[ \r\n]/.test(left))) cursor++;
      else if (left === ' ' && (!right || /[\r\n,.!?)]/.test(right))) result = result.slice(0,-1);
    }
  }
  return result + text.slice(cursor);
}

export function renderUserText(text, spans = [], quotes = [], readings = [], feedback) {
  if (text === '`') return '<div class="sent-escape"><kbd>&#96;</kbd> Escape</div>';
  const paint = ink(text, spans, feedback);
  const parts = divideDraft({ text });
  const split = parts.tangent ? { spell: parts.spell.text, notes: parts.rambling.text } : splitOriginal(text);
  // The divider can also open a closed aside. Use the same offsets as
  // the words around it so a tap gives both readings of this character.
  const at = split && text.indexOf('(', split.spell.length);
  const html = split
    ? (split.spell && `<span class="sent-spell">${hisWords(split.spell, paint)}</span>`) +
      `<span class="sent-tangent">${paint(at, at + 1)}</span>` +
      (split.notes && `<span class="sent-notes">${hisWords(split.notes, paint, text.length - split.notes.length)}</span>`)
    : hisWords(text, paint);
  const fromVoice = spans.filter(s => s.origin !== 'tapped');
  const chips = [
    feedback?.tokens?.some(t => t.kind === 'implicit' || t.kind === 'rewrite') && '<button type="button" data-review-changes>Pull apart</button>',
    readings.length && '<button type="button" data-review-readings>From your Book</button>',
    fromVoice.length && `<button type="button" data-review-voice>${icon('hear')}${fromVoice.some(s => s.origin === 'edited_transcript') ? 'Edited dictation' : 'Dictated'}</button>`,
    ...quotes.map((q, i) => `<button type="button" data-review-order="${i}">${icon('why')}${esc(q.author || q.sourceEngine || 'Quote')}${quotes.length > 1 ? ` · ${i + 1}` : ''}</button>`),
  ].filter(Boolean);
  return `<div class="msg-user-bubble">${html}</div>${chips.length ? `<div class="sent-origins">${chips.join('')}</div>` : ''}`;
}


// Each textarea stays the native editing surface. Its sibling mirror paints
// marks and never participates in hit testing, scrolling or speech.
class SpellEditor {
  constructor(wand, input, onChange) {
    this.wand = wand;
    this.input = input;
    this.onChange = onChange;
    this.text = '';
    this.spans = [];
    this.analysis = {};
    this.canvas = document.createElement('div');
    this.canvas.className = 'spell-mirror';
    this.canvas.setAttribute('aria-hidden', 'true');
    const frame = document.createElement('div');
    frame.className = 'spell-frame';
    input.before(frame);
    frame.append(this.canvas, input);
    this.hints = document.createElement('div');
    this.hints.className = 'spell-hints';
    frame.after(this.hints);
    input.addEventListener('scroll', () => this.syncScroll());
    input.addEventListener('compositionstart', () => {
      this.composing = true;
      this.canvas.classList.remove('show-ink');
    });
    input.addEventListener('compositionend', () => {
      this.composing = false;
      this.paint();
    });
    input.addEventListener('input', () => {
      const next = input.value;
      this.spans = editSpans(this.text, next, this.spans);
      this.text = next;
      this.refresh();
      this.onChange();
    });
    input.addEventListener('focus', () => { wand.focused = this; });
    input.addEventListener('select', () => this.showHints());
    input.addEventListener('click', () => {
      this.showHints();
      if (input.selectionStart !== input.selectionEnd) return;
      const pos = input.selectionStart;
      const reading = this.analysis.tokens?.find(t => t.note && contains(t, pos));
      if (reading) return wand.openFeedback({ ...this.snapshot(), feedback: this.analysis }, pos);
      const token = this.analysis.tokens?.find(t => t.word && contains(t, pos));
      if (token) return this.inspect(token);
      const warning = this.analysis.warnings?.find(w => contains(w, pos));
      if (warning) wand.openWarning(warning, this.text);
    });
  }

  snapshot() { return { text: this.text, spans: this.spans }; }

  selection() {
    const { selectionStart, selectionEnd, selectionDirection } = this.input;
    return { selectionStart, selectionEnd, selectionDirection };
  }

  set({ text = '', spans = [], selectionStart, selectionEnd, selectionDirection } = {}) {
    this.input.value = text;
    this.text = this.input.value;
    this.spans = spans || [];
    if (selectionStart != null) this.input.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    this.refresh();
  }

  dispose() {
    clearTimeout(this.timer);
    this.request?.abort();
    if (this.wand.focused === this) this.wand.focused = this.wand.editor;
  }

  syncScroll() {
    this.canvas.scrollTop = this.input.scrollTop;
    this.canvas.scrollLeft = this.input.scrollLeft;
  }

  refresh() {
    clearTimeout(this.timer);
    this.request?.abort();
    this.analysis = {};
    this.paint();
    if (!this.text.trim()) return;
    const request = this.request = new AbortController();
    this.timer = setTimeout(async () => {
      try {
        const result = await this.wand.api.apiFetch('/api/charms/analyze', {
          ...post(this.snapshot()), signal: request.signal,
        });
        if (request.signal.aborted) return;
        this.analysis = result;
        this.paint();
      } catch {
        // Losing a connection must never lock a draft or change the cursor.
      }
    }, 160);
  }

  paint() {
    const { tokens = [], warnings = [] } = this.analysis;
    this.canvas.innerHTML = paintDraft(this.text, this.spans, tokens, warnings);
    this.canvas.classList.toggle('show-ink', !this.composing && Boolean(this.canvas.querySelector('.implicit')));
    this.syncScroll();
    this.showHints();
  }

  inspect(token) {
    const origin = this.spans.find(s => contains(s, token.start))?.origin || 'tapped';
    this.wand.openWord(token.word, this, origin);
  }

  replace(start, end, value) {
    if (this.input.readOnly) return;
    this.input.focus();
    this.input.setRangeText(value, start, end, 'end');
    this.input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  showHints() {
    const { warnings = [], tokens = [], readings = [] } = this.analysis;
    const bar = this.hints;
    bar.replaceChildren();
    function hint(text, callback, kind, title = text) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text;
      button.title = title;
      button.className = kind;
      button.addEventListener('click', callback);
      bar.append(button);
    }
    const selection = this.text.slice(this.input.selectionStart, this.input.selectionEnd).trim();
    if (selection && selection.length <= 100 && !selection.includes('\n')) {
      const word = selection.replace(/^\[\[(.+)\]\]$/, '$1');
      hint(`Define “${word}”`, () => this.inspect({ word, start: this.input.selectionStart }), 'teach');
    }
    if (readings.length) hint('From your Book', () => this.wand.openReadings(readings), 'readings');
    for (const token of tokens.filter(t => t.note).slice(0, 5)) {
      hint(this.text.slice(token.start, token.end), () => this.wand.openFeedback({
        ...this.snapshot(), feedback: this.analysis,
      }, token.start), 'reading', token.note);
    }
    for (const warning of warnings.slice(0, 5)) {
      hint(warning.message, () => this.wand.openWarning(warning, this.text), 'soft-warn');
    }
    const voiced = this.spans.filter(s => s.origin !== 'tapped');
    if (voiced.length) {
      hint(voiced.some(s => s.origin === 'edited_transcript') ? 'Edited dictation' : 'Dictated',
        () => this.wand.reviewVoice(this.text, voiced), 'voice');
      const match = [...this.text.matchAll(/\bI(?:['’]?m| am) a\b/g)].find(m => voiced.some(s => contains(s, m.index)));
      if (match) {
        for (const spelling of ["I'm a", 'Im a', 'I am a']) {
          if (match[0].replace('’', "'") !== spelling) {
            hint(spelling, () => this.replace(match.index, match.index + match[0].length, spelling), 'flip', `Spell it “${spelling}”`);
          }
        }
      }
    }
    const seen = new Set();
    for (const token of tokens) {
      if (!token.word || seen.has(token.word) || seen.size >= 8) continue;
      seen.add(token.word);
      hint(token.kind === 'new' ? `Define ${token.word}` : token.word, () => this.inspect(token),
        token.kind === 'new' ? 'teach' : 'known', `What does “${token.word}” mean?`);
    }
  }
}

const spellPicker = `<div class="spell-picks" aria-label="From your Book"></div>`;
export function freshRoomHeading() {
  return `<div class="empty-stage">
    <svg class="wand-flourish" viewBox="0 0 148 64" aria-hidden="true">
      <path d="M8 55Q45 59 82 24Q107 1 137 12M9 54Q43 45 85 21" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"/>
      <path d="M11 53 75 26 13 56Q7 57 11 53Z" fill="currentColor"/>
      <path d="M86 4Q88 18 102 20Q88 21 86 36Q84 21 70 20Q84 18 86 4ZM113 25Q113 34 122 35Q113 36 113 45Q112 36 104 35Q112 34 113 25ZM55 9Q55 15 61 16Q55 17 55 23Q54 17 49 16Q54 15 55 9Z" fill="var(--gold)"/>
      <circle cx="69" cy="43" r="2" fill="currentColor"/><circle cx="126" cy="19" r="1.5" fill="var(--gold)"/>
    </svg>
    <h1>Cast a spell</h1>
    ${spellPicker}
  </div>`;
}

function clipPlayer(s) {
  if (!s.audioClipId) return '';
  const url = '/api/voice/clips/' + esc(encodeURIComponent(s.audioClipId));
  return `<div class="voice-clip">
    <div class="wave-strip"></div>
    <audio controls preload="none" src="${url}"></audio>
  </div>`;
}

// A short envelope of the actual recording. Use peaks in each time bucket
// so brief emphases survive when a long clip is seen on a small phone.
export function renderWave({ frames = [], durationMs }) {
  if (!Number.isFinite(durationMs) || !frames.length) return '';
  const bars = Math.min(92, frames.length);
  const peaks = new Float32Array(bars);
  for (let i = 0; i < frames.length; i++) {
    const bar = Math.floor(i * bars / frames.length);
    peaks[bar] = Math.max(peaks[bar], Math.min(1, (Number(frames[i].db) + 54) / 48) || 0);
  }
  const path = Array.from(peaks, (peak, i) => {
    const h = Math.round(peak * 16);
    return `M${i * 3 + 1} ${16 - h}v${2 * h + 0.5}`;
  }).join('');
  const seconds = Math.round(durationMs / 1000);
  const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  return `<svg aria-hidden="true" viewBox="0 0 ${bars * 3} 33" preserveAspectRatio="none">
    <path d="${path}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
  </svg><span>${time}</span>`;
}


function historyRow(entry) {
  const channel = { tapped:'Tapped', transcribed:'Dictated', edited_transcript:'Edited dictation' }[entry.origin];
  const receipt = [entry.author, entry.book, dateLabel(entry.createdAt), channel].filter(Boolean);
  return `<li><div class="wand-meta">${esc(receipt.join(' · '))}</div>
    ${entry.context ? `<blockquote>${esc(entry.context)}</blockquote>` : ''}
    <p class="word-copy">${esc(entry.definition)}</p></li>`;
}

function attribution(q) {
  const who = q.author || q.sourceEngine || 'Assistant';
  const engine = q.sourceEngine?.toLowerCase() !== who.toLowerCase() ? q.sourceEngine : '';
  return [who, engine].filter(Boolean).join(' · ');
}

function replyPreview(quote) {
  if (!quote?.replyText) return '';
  const { spell, rambling } = divideDraft({ text: quote.replyText, spans: quote.spans });
  const above = spell.text ? `<span class="sent-spell">${previewWords(spell)}</span>` : '';
  const below = rambling.text ? `<span class="sent-tangent">(</span><span class="sent-notes">${previewWords(rambling)}</span>` : '';
  return `<p class="word-copy">${above}${below}</p>`;
}

function quoteField(number, part) {
  const name = part === 'spell' ? 'SPELL CAREFULLY' : 'Ramble';
  const id = `quote-${number}-${part}`;
  const action = `Dictate ${part} for quote ${number}`;
  return `<div class="writing-row" data-quote-field="${part}">
    ${part === 'spell' ? `<label class="spell-caution" for="${id}">${name}</label>` : ''}
    <textarea id="${id}" rows="1" class="composer-input" aria-label="${name} for quote ${number}"
      placeholder="${part === 'spell' ? 'Spell or cast as quoted…' : 'Ramble…'}" autocorrect="off" autocapitalize="off" spellcheck="false"></textarea>
    <button type="button" class="btn-mic" data-quote-mic="${part}" aria-label="${action}" title="${action}"></button>
  </div>`;
}

export class Wand {
  constructor({ api, state, el, onChange, onMic, onFresh, onSource, openRoomPlane, readOnly }) {
    Object.assign(this, { api, state, el, onChange, onMic, onFresh, onSource, openRoomPlane, readOnly });
    this.quotes = [];
    this.book = [];
    this.tray = [];
    this.quoteEditors = new Map();
    this.quoteRamblings = new Map();
    this.editor = this.focused = new SpellEditor(this, el.promptInput, onChange);
    this.rambling = new SpellEditor(this, el.ramblingInput, onChange);
    this.inputs = [this.editor, this.rambling];
    this.bindMic(this.editor, el.micBtn);
    this.bindMic(this.rambling, el.ramblingMicBtn);
    this.deck = document.getElementById('orderDeck');
    this.dialog = document.getElementById('wandDialog');
    this.dialog.addEventListener('click', e => {
      if (e.target === this.dialog || e.target.closest('[data-dismiss]')) this.dialog.close();
    });
    this.dialog.addEventListener('close', () => {
      if (this.dialog.open) return;
      this.dialog.innerHTML = '';
      this.panel = null;
    });
    for (const button of document.querySelectorAll('[data-book]')) {
      button.innerHTML = icon('book') + '<span>Book</span>';
      button.addEventListener('click', () => this.openBook());
    }
    for (const button of document.querySelectorAll('[data-tray]')) {
      button.innerHTML = icon('tray') + '<span>Spell Tray</span><b hidden></b>';
      button.addEventListener('click', () => this.openTray());
    }
    this.bindTranscript();
  }

  get quoteInputs() { return [...this.quoteEditors.values(), ...this.quoteRamblings.values()]; }
  get allInputs() { return [...this.inputs, ...this.quoteInputs]; }

  bindMic(editor, mic) {
    editor.mic = mic;
    mic.innerHTML = icon('mic') + '<span class="mic-stop-icon hidden"></span>';
    mic.addEventListener('click', () => this.onMic(editor));
  }

  // Staging another quote redraws the deck. A recording follows the original
  // quote and the side chosen for it, even when focus moves to another field.
  get activeVoiceEditor() {
    const editor = this.state.voiceEditor;
    if (!editor?.quoteID) return editor;
    return (editor.part === 'rambling' ? this.quoteRamblings : this.quoteEditors).get(editor.quoteID);
  }

  syncMicrophones() {
    const { voiceState } = this.state;
    const target = this.activeVoiceEditor;
    for (const editor of this.allInputs) {
      const mic = editor.mic;
      const active = editor === target && voiceState !== 'idle';
      const recording = active && voiceState === 'recording';
      editor.input.readOnly = active;
      mic.classList.remove('recording', 'connecting', 'finalizing');
      if (active) mic.classList.add(voiceState);
      mic.disabled = voiceState !== 'idle' && !recording;
      mic.setAttribute('aria-label', recording ? 'Finish dictation' : mic.title);
      mic.querySelector('svg').classList.toggle('hidden', recording);
      mic.querySelector('.mic-stop-icon').classList.toggle('hidden', !recording);
      if (!recording) mic.style.removeProperty('--mic-ring');
    }
  }

  quoteSelections() {
    return new Map([...this.quoteEditors].map(([id, spell]) => [
      id, { spell: spell.selection(), rambling: this.quoteRamblings.get(id).selection() },
    ]));
  }

  snapshot() {
    const draft = joinDraft(this.editor.snapshot(), this.rambling.snapshot());
    return { ...draft, quotes: this.quotes };
  }

  prepare() {
    const order = composeOrder(this.snapshot(), this);
    const readings = new Map();
    for (const editor of this.allInputs) {
      for (const r of editor.analysis.readings || []) readings.set(r.word, { word: r.word, definition: r.definition });
    }
    return { ...order, readings: [...readings.values()] };
  }

  load(draft, selections, quoteSelections) {
    const { spell, rambling } = divideDraft(draft || {});
    this.editor.set({ ...spell, ...selections?.[0] });
    this.rambling.set({ ...rambling, ...selections?.[1] });
    this.focused = this.rambling.text && !this.editor.text ? this.rambling : this.editor;
    this.quotes = structuredClone(draft?.quotes || []);
    this.collapsed = false;
    this.renderDeck(quoteSelections);
  }

  // A pasted two-part message belongs in both editors. A bare pasted line
  // consumes the built-in tangent instead of leaving another in the text.
  pasteTangent(editor, text) {
    if (editor.input.readOnly || !text.includes('(')) return false;
    const { spell, rambling, tangent } = divideDraft({ text: text.replace(/\r\n?/g, '\n') });
    if (!tangent) return false;
    const { selectionStart, selectionEnd } = editor.input;
    const lower = editor.quoteID ? this.quoteRamblings.get(editor.quoteID) : this.rambling;
    if (editor === lower) {
      const merged = [spell.text, rambling.text].filter(Boolean).join('\n\n');
      editor.replace(selectionStart, selectionEnd, merged);
    } else {
      if (lower.input.readOnly) {
        this.notice('Finish dictating before pasting both parts.');
        return true;
      }
      editor.replace(selectionStart, selectionEnd, spell.text);
      const separator = rambling.text && lower.text ? '\n\n' : '';
      lower.replace(0, 0, rambling.text + separator);
    }
    return true;
  }

  async refreshBook() {
    const { charms } = await this.api.apiFetch('/api/charms');
    this.book = charms || [];
    this.renderPicks();
    return this.book;
  }

  renderPicks() {
    const picks = this.el.messagesContainer.querySelector('.spell-picks');
    if (!picks) return;
    const available = this.book.map(item => item.word);
    const words = [...new Set(['my self', 'spell', 'word.', ...available].filter(w => available.includes(w)))].slice(0, 3);
    if (words.length) {
      picks.innerHTML = `<span>From your Book</span>${words.map(w => `<button type="button" data-word="${esc(w)}">${esc(w)}</button>`).join('')}`;
    }
  }

  refresh() {
    this.refreshBook().catch(() => {});
    this.fetchTray().catch(() => {});
  }

  panelFor(title, html = '', back) {
    const dialog = this.dialog;
    dialog.innerHTML = `<div class="wand-panel">
      <header>${back ? '<button type="button" data-back aria-label="Back">‹</button>' : ''}
        <h2 id="wandHeading">${esc(title)}</h2>
        <button type="button" aria-label="Close" data-dismiss>${icon('close')}</button>
      </header>
      <div class="wand-scroll">${html}</div>
    </div>`;
    if (back) dialog.querySelector('[data-back]').onclick = back;
    this.panel = dialog.querySelector('.wand-scroll');
    if (!dialog.open) dialog.showModal();
    return this.panel;
  }

  openWarning(w, text) {
    this.panelFor('Check the spelling', `<blockquote>${esc(text.slice(w.start, w.end))}</blockquote>
      <p>${esc(w.message)}</p>${w.fix ? `<p>${esc(w.fix)}</p>` : ''}
      <div class="wand-meta">${esc(w.code)} · You can still cast it as written.</div>`);
  }

  // Look up the tapped offset in the same message. Never resolve by matching
  // the words: one occurrence could be his and another somebody else's.
  openFeedback({ text, feedback, readings = [], spans = [] }, at) {
    const here = item => contains(item, at);
    const tokens = (feedback?.tokens || []).filter(t => labels.has(t.kind) && here(t));
    const warnings = (feedback?.warnings || []).filter(here);
    const voice = spans.filter(s => s.origin !== 'tapped' && here(s));
    const word = tokens.find(t => t.word)?.word;
    const saved = word && readings.find(r => r.word === word);
    const inspect = () => this.book.some(c => c.word === word) ? this.openWord(word) : this.openBook(word);
    if (word && !saved && tokens.length === 1 && !tokens[0].note && !warnings.length && !voice.length) return inspect();
    if (!tokens.length && !warnings.length && voice.length) return this.reviewVoice(text, voice);
    const reason = {
      aside: 'This goes with the words beside it, for this request.',
      persistent: 'This goes with the words beside it, here and next time.',
      operator: 'These marks belong to the words you wrote.',
      boundary: 'This is where careful spelling ends.',
    };
    const excerpt = t => `<blockquote>${esc(text.slice(t.start, t.end))}</blockquote>`;
    const first = tokens.find(t => t.note) || tokens.toSorted((a, b) => (a.end - a.start) - (b.end - b.start))[0];
    const explanations = tokens.filter(t => t.kind !== 'aside' || !tokens.some(other =>
      other.note && other.start === t.start && other.end === t.end));
    const panel = this.panelFor(first?.repeat ? 'Your own words' : labels.get(first?.kind) || 'Check the spelling',
      explanations.map(t => {
        const note = t.note || (t.word && saved?.definition) || reason[t.kind];
        return excerpt(t) + (t.replacement ? `<p class="word-copy">→ ${esc(t.replacement)}</p>` : '') + (note ? `<p class="word-copy">${esc(note)}</p>` : '');
      }).join('') +
      warnings.map(w => excerpt(w) + `<p>${esc(w.message)}</p>` + (w.fix ? `<p>${esc(w.fix)}</p>` : '')).join('') +
      `<div class="word-actions">
        ${word ? `<button type="button" data-meaning>“${esc(word)}” in your Book</button>` : ''}
        ${voice.length ? '<button type="button" data-voice>Review dictation</button>' : ''}
      </div>`);
    if (word) panel.querySelector('[data-meaning]').onclick = inspect;
    if (voice.length) panel.querySelector('[data-voice]').onclick = () => this.reviewVoice(text, voice);
  }

  openChanges({ text, feedback }) {
    const edits = wordChanges(text, feedback);
    if (!edits.length) return;
    let chosen = new Set();
    const nextIndex = () => edits.findLastIndex(e => chosen.has(e.id)) + 1;
    const panel = this.panelFor('Pull apart', `<div class="word-changes">
      <div class="wand-meta">Try a different reading. Your original stays in the room.</div>
      <div class="change-nav"><button type="button" data-reset>As sent</button>
        <button type="button" data-next>Next change →</button>
        <button type="button" data-all>Together</button></div>
      <div class="change-preview" aria-live="polite"></div>
      <div class="change-list">${edits.map((edit,i) =>
        `<section><button type="button" data-step="${i}" aria-pressed="false">
        <span class="choice"></span><span class="change-pair"><span>${esc(edit.before)}</span>
        <strong>${edit.after ? '→ ' + esc(edit.after) : 'Leave out'}</strong></span></button>
        ${edit.notes.map(n => '<p>' + esc(n) + '</p>').join('')}</section>`).join('')}</div></div>`);
    const result = panel.querySelector('.change-preview');
    const next = panel.querySelector('[data-next]');
    const steps = panel.querySelectorAll('[data-step]');
    const update = () => {
      const reading = together(text, edits, chosen);
      result.textContent = reading || 'No words left.';
      result.classList.toggle('changed', chosen.size > 0);
      next.disabled = nextIndex() === edits.length;
      steps.forEach((button,i) => {
        const yes = chosen.has(edits[i].id);
        button.setAttribute('aria-pressed', String(yes));
        button.querySelector('.choice').textContent = yes ? '✓' : String(i + 1);
      });
    };
    steps.forEach((button,i) => button.onclick = () => {
      const key = edits[i].id;
      if (chosen.has(key)) chosen.delete(key);
      else chosen = choosing(edits, chosen, edits[i]);
      update();
    });
    next.onclick = () => {
      const edit = edits[nextIndex()];
      if (edit) chosen = choosing(edits, chosen, edit);
      update();
    };
    panel.querySelector('[data-reset]').onclick = () => { chosen.clear(); update(); };
    panel.querySelector('[data-all]').onclick = () => { chosen = edits.reduce((set,e) => choosing(edits,set,e), new Set()); update(); };
    update();
  }

  openReadings(readings) {
    this.panelFor('From your Book', `<div class="wand-meta">These meanings travel with your words.</div>
      ${readings.map(r => `<h3>${esc(r.word)}</h3><p class="word-copy">${esc(r.definition)}</p>`).join('')}`);
  }

  reviewVoice(text, spans) {
    const panel = this.panelFor('Dictation', `<div class="wand-meta">Your agent sees which words were dictated and which you edited.</div>
      ${spans.filter(s => s.origin !== 'tapped').map(s => `
        <h3>${s.origin === 'edited_transcript' ? 'Edited dictation' : 'Dictated'}</h3>
        <blockquote>${esc(text.slice(s.start, s.end))}</blockquote>
        ${s.origin === 'edited_transcript' && s.asrRaw ? `<details><summary>First hearing</summary><p>${esc(s.asrRaw)}</p></details>` : ''}
        ${clipPlayer(s)}`).join('')}`);
    const players = panel.querySelectorAll('audio');
    if (players.length) {
      const note = document.createElement('p');
      note.className = 'wand-meta';
      note.textContent = 'Your Mac keeps up to 64 recent recordings (192 MB total).';
      panel.append(note);
    }
    for (const player of players) {
      const strip = player.previousElementSibling;
      this.api.apiFetch(player.getAttribute('src') + '/prosody')
        .then(data => { strip.innerHTML = renderWave(data); })
        .catch(error => {
          if (error.status === 404) {
            strip.textContent = 'This recording is no longer on your Mac.';
            player.hidden = true;
          }
        });
    }
  }

  async openBook(filter = '') {
    const panel = this.panelFor('Book', `<input type="search" placeholder="Find or define a word…" aria-label="Find or define a word" autocorrect="off" autocapitalize="off" spellcheck="false">
      <div class="book-list"></div>`);
    const input = panel.querySelector('input');
    const list = panel.querySelector('.book-list');
    input.value = filter;
    const show = () => {
      const value = input.value.trim();
      const entries = this.book.filter(c => c.word.toLowerCase().includes(value.toLowerCase()));
      const define = value && !this.book.some(c => c.word.toLowerCase() === value.toLowerCase());
      list.innerHTML = (define ? `<button type="button" data-create>Define “${esc(value)}”</button>` : '') +
        entries.map(c => `<button type="button" data-word="${esc(c.word)}">
          <span>${esc(c.word)}</span>${c.provisional ? '<small>Draft</small>' : ''}${icon('arrow')}</button>`).join('');
      if (!list.childElementCount) list.innerHTML = '<p class="wand-meta">Type a new word above to give it a meaning.</p>';
    };
    list.onclick = event => {
      const button = event.target.closest('button');
      if (!button) return;
      this.openWord(button.dataset.word || input.value.trim(), null, 'tapped', () => this.openBook(input.value));
    };
    input.oninput = show;
    show();
    try { await this.refreshBook(); show(); }
    catch { if (!this.book.length) list.textContent = 'Couldn’t read your Book. Check the connection to your Mac.'; }
  }

  async openWord(word, editor, origin = 'tapped', back = null) {
    const panel = this.panelFor(word, '<p class="wand-meta">Reading your Book…</p>', back);
    const target = editor || this.focused;
    const context = editor?.text || '';
    const body = { word, context, origin };
    const fail = error => {
      const warning = document.createElement('p');
      warning.className = 'book-error';
      warning.textContent = error.message || 'Couldn’t reach your Mac.';
      panel.querySelector('.book-error')?.remove();
      panel.prepend(warning);
    };
    const remember = async definition => {
      const { charm } = await this.api.apiFetch('/api/charms/define', post({ ...body, definition }));
      this.book = [charm, ...this.book.filter(c => c.word !== charm.word)];
      this.renderPicks();
      for (const input of this.allInputs) input.refresh();
      return charm;
    };
    let c = this.book.find(c => c.word.toLowerCase() === word.toLowerCase());
    if (!c) {
      try { c = await remember(); }
      catch (err) { panel.innerHTML = ''; fail(err); return; }
    }
    if (this.panel !== panel) return;
    panel.innerHTML = `<div class="wand-meta">${esc([c.book, c.provisional ? 'Draft' : '', c.version].filter(Boolean).join(' · '))}</div>
      <div class="word-actions">
        ${!editor && !this.readOnly() ? '<button type="button" data-insert>Use in draft</button>' : ''}
        <button type="button" data-edit>Refine</button>
        <button type="button" data-why>${icon('why')}Why</button>
      </div>
      <form hidden class="amend">
        <textarea aria-label="Meaning" rows="5" spellcheck="false" autocorrect="off" autocapitalize="off"></textarea>
        <button class="btn-primary">Remember</button>
      </form>
      <section class="meaning">
        <p class="word-copy">${esc(c.definition)}</p>
        ${c.context ? `<h3>In context</h3><p class="word-copy">${esc(c.context)}</p>` : ''}
        ${c.open ? `<h3>Open</h3><p class="word-copy">${esc(c.open)}</p>` : ''}
      </section>
      <ol class="why-list" hidden></ol>`;
    const form = panel.querySelector('form');
    const input = form.querySelector('textarea');
    input.value = c.definition || '';
    const edit = panel.querySelector('[data-edit]');
    const why = panel.querySelector('[data-why]');
    const history = panel.querySelector('.why-list');
    const meaning = panel.querySelector('.meaning');
    const insert = panel.querySelector('[data-insert]');
    if (insert) insert.onclick = () => {
      this.dialog.close();
      this.openRoomPlane();
      target.replace(target.input.selectionStart, target.input.selectionEnd, c.word);
    };
    edit.onclick = () => {
      form.hidden = !form.hidden;
      history.hidden = true;
      meaning.hidden = !form.hidden;
      edit.textContent = form.hidden ? 'Refine' : 'Cancel';
      why.textContent = 'Why';
      if (!form.hidden) input.focus();
    };
    form.onsubmit = async e => {
      e.preventDefault();
      if (!input.value.trim()) return input.focus();
      const save = form.querySelector('button');
      save.disabled = true;
      try {
        await remember(input.value);
        if (this.panel === panel) this.openWord(c.word, editor, origin, back);
      } catch (err) { fail(err); }
      finally { save.disabled = false; }
    };
    why.onclick = async () => {
      history.hidden = !history.hidden;
      meaning.hidden = !history.hidden || !form.hidden;
      why.textContent = history.hidden ? 'Why' : 'Meaning';
      if (history.hidden || history.childElementCount) return;
      history.textContent = 'Looking back…';
      try {
        const { history: items } = await this.api.apiFetch(`/api/why?word=${encodeURIComponent(c.word)}`);
        history.innerHTML = items?.length ? items.map(historyRow).join('') : historyRow(c);
      } catch { history.textContent = 'Couldn’t read the history.'; }
    };
  }


  async fetchTray(options, suffix = '') {
    const ticket = this.trayTicket = Symbol();
    const { quotes } = await this.api.apiFetch('/api/tray' + suffix, options);
    if (ticket !== this.trayTicket) return;
    this.tray = quotes || [];
    for (const count of document.querySelectorAll('[data-tray] b')) {
      count.textContent = String(this.tray.length);
      count.hidden = !this.tray.length;
    }
  }

  async openTray() {
    const panel = this.panelFor('Spell Tray', '<p class="wand-meta">Looking for held spells…</p>');
    const show = () => {
      if (this.panel !== panel) return;
      panel.innerHTML = this.tray.length ? this.tray.map(q => `<article class="tray-quote" data-id="${esc(q.id)}">
        <div class="wand-meta">${esc(attribution(q))} · ${esc(dateLabel(q.createdAt))}</div>
        <blockquote>${esc(q.excerpt)}</blockquote>
        ${replyPreview(q)}
        <div class="word-actions">
          ${!this.readOnly() ? '<button type="button" data-use>Quote here</button>' : ''}
          <button type="button" data-fresh>Fresh start</button>
          <button type="button" data-why>Why</button>
          <button type="button" data-remove>Remove</button>
        </div>
      </article>`).join('') :
        `<div class="tray-empty">${icon('tray')}<p>Tap Hold on a spell or quote to bring it to another room.</p></div>`;
    };
    panel.onclick = async e => {
      const button = e.target.closest('button');
      const quote = this.tray.find(q => q.id === button?.closest('article')?.dataset.id);
      if (!quote) return;
      if (button.hasAttribute('data-use')) {
        this.dialog.close();
        this.openRoomPlane();
        this.stage(structuredClone(quote));
      }
      if (button.hasAttribute('data-why')) this.openOrigin(quote, () => this.openTray());
      if (button.hasAttribute('data-fresh')) this.fresh([quote], false);
      if (button.hasAttribute('data-remove')) {
        button.disabled = true;
        try { await this.fetchTray({ method: 'DELETE' }, '/' + encodeURIComponent(quote.id)); show(); }
        catch { button.disabled = false; button.textContent = 'Retry removal'; }
      }
    };
    try { await this.fetchTray(); show(); }
    catch { panel.textContent = 'Couldn’t read your Spell Tray. Check the connection to your Mac.'; }
  }

  openSourceSpell(q, message, index) {
    const before = this.state.messages.slice(0, index).findLast(msg => msg.role === 'user');
    this.panelFor('Why this spell?', `${before?.text ? `
      <div class="wand-meta">You · ${esc(dateLabel(before.ts))}</div>
      <p class="word-copy">${previewWords(before)}</p>` : ''}
      <div class="wand-meta">${esc([attribution(q), dateLabel(message.ts)].filter(Boolean).join(' · '))}</div>
      <blockquote>${esc(q.excerpt)}</blockquote>`);
  }

  async openOrigin(q, back) {
    const panel = this.panelFor('Why this quote?', `<div class="wand-meta">${esc(attribution(q))} · ${esc(dateLabel(q.createdAt))}</div>
      <blockquote>${esc(q.excerpt)}</blockquote>
      ${q.sourceSessionID && q.sourceEngine ? '<div class="word-actions"><button type="button" data-origin>Open original room</button></div>' : ''}
      <ol class="why-list"></ol>`, back);
    const source = panel.querySelector('[data-origin]');
    if (source) source.onclick = () => {
      this.dialog.close();
      this.onSource(q.sourceEngine, q.sourceSessionID);
    };
    const list = panel.querySelector('ol');
    try {
      const { history = [] } = await this.api.apiFetch(`/api/why?quoteID=${encodeURIComponent(q.id)}`);
      list.innerHTML = history.map(item => `<li>
        <div class="wand-meta">${esc([item.engine, dateLabel(item.createdAt), item.status].filter(Boolean).join(' · '))}</div>
        ${replyPreview(item.quote)}
        ${item.result ? `<p class="word-copy">${esc(item.result)}</p>` : ''}
        ${item.engine && item.sessionId ? `<button type="button" class="btn-subtle" data-engine="${esc(item.engine)}" data-session="${esc(item.sessionId)}">Open order</button>` : ''}
      </li>`).join('');
      list.onclick = e => {
        const button = e.target.closest('[data-session]');
        if (!button) return;
        this.dialog.close();
        this.onSource(button.dataset.engine, button.dataset.session);
      };
    } catch { list.textContent = 'Couldn’t read order history.'; }
  }

  fresh(quotes, move = true) {
    const panel = this.panelFor('Fresh start', `<p class="wand-meta">${move
      ? 'Move the quotes and their replies to a new room. Your other words and files stay here.'
      : 'Start a new room with this quote.'}</p>
      <div class="book-list">${this.state.engines.map(item => `<button type="button" data-engine="${esc(item.id)}">
        <span>${esc(item.label || item.id)}</span>${icon('fresh')}</button>`).join('')}</div>`);
    panel.onclick = event => {
      const button = event.target.closest('[data-engine]');
      if (!button) return;
      this.dialog.close();
      this.onFresh(button.dataset.engine, quotes, move);
    };
  }

  stage(quote) {
    if (this.readOnly()) {
      this.fresh([quote], false);
      return;
    }
    // Keep the tray ID through the order so Why in the tray finds the result.
    // A second copy in one deck needs a separate ID and independent reply.
    if (this.quotes.some(q => q.id.toLowerCase() === quote.id.toLowerCase())) quote = { ...quote, id: crypto.randomUUID() };
    this.quotes.push(quote);
    this.collapsed = false;
    this.deckChanged();
    const scroller = this.deck.querySelector('.order-scroll');
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }

  async hold(q, move, button) {
    if (button) button.disabled = true;
    try {
      const snapshot = structuredClone(q);
      await this.fetchTray(post({ quote: snapshot }));
      // Leave any newer edits alone, including new drafts opened while waiting.
      if (move && this.quotes.includes(q) && q.replyText === snapshot.replyText) {
        this.quotes = this.quotes.filter(x => x !== q);
        this.deckChanged();
      }
      this.notice('Held in Spell Tray');
    } catch { this.notice('Couldn’t hold this quote. Check the connection to your Mac.'); }
    finally { if (button) button.disabled = false; }
  }

  notice(message) {
    const alert = document.getElementById('wandNotice');
    alert.textContent = message;
    alert.hidden = false;
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => { alert.hidden = true; }, 2400);
  }

  deckChanged() {
    this.renderDeck(this.quoteSelections());
    this.onChange(true);
  }

  showReplyKinds() {
    if (!this.collapsed) return;
    const spell = [...this.quoteEditors.values()].some(editor => editor.text.trim());
    const ramble = [...this.quoteRamblings.values()].some(editor => editor.text.trim());
    this.deck.querySelector('[data-reply-kinds]').textContent = spell
      ? (ramble ? 'Spell + ramble' : 'Spell')
      : (ramble ? 'Ramble' : 'As quoted');
  }

  renderDeck(selections) {
    const deck = this.deck;
    for (const editor of this.quoteInputs) editor.dispose();
    this.quoteEditors.clear();
    this.quoteRamblings.clear();
    deck.hidden = this.quotes.length === 0;
    deck.innerHTML = '';
    if (!this.quotes.length) return;
    const count = this.quotes.length;
    const seen = new Map();
    deck.innerHTML = `<div class="order-header">
      <button type="button" data-collapse aria-expanded="${!this.collapsed}">${icon('down')}${count} ${count === 1 ? 'quote' : 'quotes'}<span data-reply-kinds></span></button>
      <button type="button" data-fresh>${icon('fresh')}Fresh start</button></div>
      <div class="order-scroll" ${this.collapsed ? 'hidden' : ''}>
        ${this.quotes.map((q, i) => {
          const repeat = 1 + (seen.get(q.excerpt) || 0);
          seen.set(q.excerpt, repeat);
          return `<article class="order" data-index="${i}">
            <div class="order-tools">
              <button type="button" data-why title="Why this quote?">${icon('why')}<span>${esc(attribution(q))}${repeat > 1 ? ` · #${repeat}` : ''}</span></button>
              <button type="button" data-again>Again</button>
              <button type="button" data-hold>Hold</button>
              <button type="button" data-remove aria-label="Remove quote">${icon('close')}</button>
            </div>
            <blockquote tabindex="0">${esc(q.excerpt)}</blockquote>
            ${quoteField(i + 1, 'spell')}
            <div class="tangent" aria-label="Tangent">(</div>
            ${quoteField(i + 1, 'rambling')}
          </article>`;
        }).join('')}
      </div>`;
    const scroller = deck.querySelector('.order-scroll');
    // Show the whole card when it fits. On a short screen, keep the active
    // editor in sight even if the other half of a long reply is offscreen.
    scroller.addEventListener('focusin', event => {
      const row = event.target.closest('.order');
      if (row) (row.offsetHeight <= scroller.clientHeight ? row : event.target).scrollIntoView({ block: 'nearest' });
    });
    deck.querySelector('[data-collapse]').onclick = event => {
      this.collapsed = !this.collapsed;
      scroller.hidden = this.collapsed;
      event.currentTarget.setAttribute('aria-expanded', String(!this.collapsed));
      if (this.collapsed) this.showReplyKinds();
      else for (const editor of this.quoteInputs) this.resizeReply(editor);
    };
    deck.querySelector('[data-fresh]').onclick = () => this.fresh(this.quotes);
    for (const row of deck.querySelectorAll('.order')) {
      const q = this.quotes[Number(row.dataset.index)];
      const draft = divideDraft({ text: q.replyText, spans: q.spans });
      for (const field of row.querySelectorAll('[data-quote-field]')) {
        const part = field.dataset.quoteField;
        const editor = new SpellEditor(this, field.querySelector('textarea'), immediate => {
          const reply = joinDraft(this.quoteEditors.get(q.id).snapshot(), this.quoteRamblings.get(q.id).snapshot());
          q.replyText = reply.text;
          q.spans = reply.spans;
          this.showReplyKinds();
          this.resizeReply(editor);
          this.onChange(immediate);
        });
        editor.quoteID = q.id;
        editor.part = part;
        (part === 'spell' ? this.quoteEditors : this.quoteRamblings).set(q.id, editor);
        this.bindMic(editor, field.querySelector('[data-quote-mic]'));
        editor.mic.hidden = this.el.micBtn.classList.contains('hidden');
        editor.set({ ...draft[part], ...selections?.get(q.id)?.[part] });
        this.resizeReply(editor);
      }
      row.querySelector('[data-why]').onclick = () => this.openOrigin(q);
      row.querySelector('[data-remove]').onclick = () => {
        this.quotes = this.quotes.filter(item => item !== q);
        this.deckChanged();
      };
      row.querySelector('[data-again]').onclick = () => this.stage({
        ...q, id: crypto.randomUUID(), createdAt: Date.now(), replyText: '', spans: [],
      });
      row.querySelector('[data-hold]').onclick = e => this.hold(q, true, e.currentTarget);
    }
    this.showReplyKinds();
    if (this.state.voiceState !== 'idle') this.syncMicrophones();
  }

  resizeReply(editor) {
    const input = editor.input;
    input.style.height = 'auto';
    // The same CSS limit as the main editor keeps whole lines in view.
    if (input.scrollHeight) input.style.height = `${input.scrollHeight}px`;
    editor.syncScroll();
  }

  quote(excerpt, message, lane = '', replyText = '') {
    const engine = this.state.currentSession?.engine || this.state.engineId;
    const own = message.role === 'user';
    const author = own ? 'You' : lane || message.author || this.state.engines.find(e => e.id === engine)?.label || engine;
    return {
      id: crypto.randomUUID(), excerpt, sourceMessageID: message.id || message.ts || undefined,
      sourceRole: own ? 'user' : 'assistant', sourceEngine: engine, sourceSessionID: this.state.currentSession?.id,
      author, createdAt: Date.now(), replyText, spans: [],
    };
  }

  pickLine(notes, message, lane) {
    const lines = notes.split('\n');
    const panel = this.panelFor('Quote a line', readableLines(notes).map(({ at, html }) => html.trim()
      ? `<button class="pick-line" type="button" data-line="${at}">${html}</button>`
      : '<div class="stanza-space"></div>').join(''));
    panel.onclick = e => {
      const button = e.target.closest('[data-line]');
      if (!button) return;
      const words = button.innerText.trim(); // what he sees is what he quotes
      this.dialog.close();
      this.stage(this.quote(words || lines[Number(button.dataset.line)], message, lane));
    };
  }

  speak(text, button) {
    const stop = () => { button.innerHTML = icon('hear') + 'Hear'; };
    window.speechSynthesis.cancel();
    if (this.speaking === button) {
      this.speaking = null;
      stop();
      return;
    }
    const utterance = new SpeechSynthesisUtterance(spellToSpeech(text));
    utterance.onend = utterance.onerror = () => {
      if (this.speaking === button) this.speaking = null;
      stop();
    };
    this.speaking = button;
    button.innerHTML = icon('stop') + 'Stop';
    window.speechSynthesis.speak(utterance);
  }

  bindTranscript() {
    const messages = this.el.messagesContainer;
    const tool = document.getElementById('quoteSelection');
    let inPage = null;
    const selected = () => {
      if (inPage) return inPage;
      const selection = document.getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount) return;
      const range = selection.getRangeAt(0);
      const root = range.commonAncestorContainer;
      const reply = (root.nodeType === 1 ? root : root.parentElement)?.closest('.wand-reply,.msg-user-bubble');
      if (!reply || !messages.contains(reply)) return;
      const text = selection.toString();
      if (!text.trim()) return;
      const message = this.state.messages[Number(reply.closest('[data-turn]').dataset.turn)];
      return { text, message, lane: reply.dataset.lane, range };
    };
    const offer = () => {
      if (!tool.isConnected) document.body.append(tool);
      const current = selected();
      tool.hidden = !current;
      if (!current) return;
      const rect = current.rect || current.range.getBoundingClientRect();
      tool.style.left = `${Math.max(8, Math.min(innerWidth - tool.offsetWidth - 8, rect.left))}px`;
      tool.style.top = `${Math.max(4, rect.top > 50 ? rect.top - 46 : Math.min(innerHeight - 50, rect.bottom + 4))}px`;
    };
    document.addEventListener('selectionchange', () => { inPage = null; offer(); });
    // A page drawn in a reply is its own window, and tells the app what he selects there.
    this.selectInPage = (page, text, rect, clear) => {
      const turn = page.closest('[data-turn]');
      if (!turn) return;
      const message = this.state.messages[Number(turn.dataset.turn)];
      inPage = text.trim() && message ? { text, rect, clear, message, lane: page.closest('.wand-reply')?.dataset.lane } : null;
      offer();
    };
    document.addEventListener('pointerdown', e => {
      if (!inPage || tool.contains(e.target)) return;
      inPage.clear();
      inPage = null;
      tool.hidden = true;
    });
    tool.addEventListener('pointerdown', e => e.preventDefault());
    tool.onclick = e => {
      const selection = selected();
      if (!selection) return;
      this.stage(this.quote(selection.text, selection.message, selection.lane, e.target.closest('[data-word-order]') ? 'word.' : ''));
      document.getSelection().removeAllRanges();
      selection.clear?.();
      inPage = null;
      tool.hidden = true;
    };
    messages.addEventListener('scroll', () => { tool.hidden = true; }, true);
    this.el.messagesScroll.addEventListener('scroll', () => { tool.hidden = true; });
    messages.addEventListener('keydown', e => {
      if (e.target.matches('.spell-line,[data-feedback]') && ['Enter', ' '].includes(e.key)) {
        e.preventDefault();
        e.target.click();
      }
    });
    messages.addEventListener('click', e => {
      if (e.target.closest('a') || selected()) return;
      const element = e.target.closest('button,.spell-line,[data-feedback]');
      if (!element) return;
      if (element.dataset.word) return this.openWord(element.dataset.word);
      const turn = element.closest('[data-turn]');
      if (!turn) return;
      const msg = this.state.messages[Number(turn.dataset.turn)];
      if (!msg) return;
      if (element.hasAttribute('data-feedback')) return this.openFeedback(msg, Number(element.dataset.feedback));
      if (element.hasAttribute('data-review-changes')) return this.openChanges(msg);
      if (element.hasAttribute('data-review-voice')) return this.reviewVoice(msg.text, msg.spans);
      if (element.hasAttribute('data-review-readings')) return this.openReadings(msg.readings);
      if (element.hasAttribute('data-review-order')) return this.openOrigin(msg.quotes[Number(element.dataset.reviewOrder)]);
      const reply = element.closest('.wand-reply');
      if (!reply) return;
      const lane = reply.dataset.lane;
      const text = lane ? msg.lanes?.[lane] : msg.text;
      const split = splitSpell(text || '');
      if (element.hasAttribute('data-pick-line')) return this.pickLine(split?.notes || text, msg, lane);
      if (!split) return;
      const { spell } = split;
      if (element.hasAttribute('data-hear')) return this.speak(spell, element);
      const quote = this.quote(spell, msg, lane);
      if (element.hasAttribute('data-hold-spell')) return this.hold(quote, false, element);
      if (element.hasAttribute('data-source')) return this.openSourceSpell(quote, msg, Number(turn.dataset.turn));
      if (element.hasAttribute('data-quote-spell')) this.stage(quote);
      if (element.hasAttribute('data-line')) {
        quote.excerpt = spell.split('\n')[Number(element.dataset.line)];
        this.stage(quote);
      }
    });
  }
}
