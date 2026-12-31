// A reading of the record. Never rewrite a prompt or use these labels to
// decide whether to follow an instruction. All offsets point into the original.
import { divideDraft } from '../public/wand.js';
import { namesCommand, SINGLE_QUOTES } from './book-language.mjs';

function protectedRanges(text) {
  const ranges = [];
  let fence;
  for (const { 0: line, index: start } of text.matchAll(/[^\n]+/g)) {
    const marker = line.match(/^ {0,3}(\x60{3,}|~{3,})/)?.[1];
    if (marker || fence) {
      if (!fence) fence = marker;
      else if (marker?.startsWith(fence) && line.trim() === marker) fence = null;
      ranges.push([start, start + line.length, 'code']);
    } else if (/^\s*>(?:\s|$)/.test(line)) {
      ranges.push([start, start + line.length, 'quote']);
    } else if (/^↳ Quote \d+\s*$/.test(line)) {
      ranges.push([start, start + line.length, 'credit']);
    } else {
      for (const m of line.matchAll(/(\x60+).*?\1|~~.*?(?:~~|$)/g)) {
        // Keep inline literals in the surrounding sentence. Mask them only
        // when looking for a use. A literal ~~ is not a withdrawal.
        if (m[1]) continue;
        ranges.push([start + m.index, start + m.index + m[0].length, 'withdrawn']);
      }
    }
  }
  return ranges;
}

function replyRanges(text, quotes, cast, reviews) {
  let pos = 0;
  const ranges = [];
  const expected = new Set(Object.keys(reviews).filter(id => reviews[id].cast === cast));
  for (const quote of quotes) {
    const excerpt = quote.excerpt.split('\n').map(line => line ? '> ' + line : '>').join('\n').trim();
    const start = text.indexOf(excerpt, pos);
    const review = reviews[quote.id];
    if (start < 0) {
      if (review?.cast === cast) throw new Error('Cannot locate reviewed quote');
      continue;
    }
    pos = start + excerpt.length;
    const reply = quote.replyText?.trim();
    if (!reply || review?.cast !== cast) continue;
    pos += text.slice(pos).match(/^\s*/)[0].length;
    if (!text.startsWith(reply, pos) || (review.starts && !reply.startsWith(review.starts))) {
      throw new Error('Cannot locate reviewed reply');
    }
    ranges.push([pos, pos + reply.length, review.kind, review.why ||
      'The old reply box did not distinguish a spell from a ramble.', quote.id]);
    expected.delete(quote.id);
    pos += reply.length;
  }
  if (expected.size) throw new Error('Cannot verify the old quote reply');
  return ranges;
}

// Quotation marks inside careful prose are his too. They can be searched as
// text, but a quoted word or a reference to an earlier use is not a new use.
function useText(text) {
  const blank = s => ' '.repeat(s.length);
  return text.replace(/(\x60+).*?\1|https?:\/\/\S+/gu, blank)
    .replace(SINGLE_QUOTES, blank).replace(/"[^"]*"|“[^”]*”/gu, blank)
    .replace(/\b(?:last\s+true|(?:was|is)\s+the\s+first|(?:the\s+)?(?:word|charm|command|spelling|meaning of|autocorrect of))\s+(?:\[\[)?[\p{L}\p{N}_-]+/giu, blank)
    .replace(/[\p{L}\p{N}_-]+(?=\s+(?:command|charm)\b)/giu, blank);
}

export function usesWord(row, word) {
  if (!word.trim() || row.mentions?.some(m => m.toLowerCase() === word.toLowerCase())) return false;
  const escaped = word.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');
  const rx = new RegExp('(?<![\\p{L}\\p{N}_-])' + escaped + '(?![\\p{L}\\p{N}_-])', 'giu');
  return row.parts.some(p => {
    if (p.kind !== 'spell') return false;
    const text = useText(p.text);
    for (const m of text.matchAll(rx)) {
      if (!namesCommand(text.slice(Math.max(0, m.index - 64), m.index), text.slice(m.index + m[0].length), m[0])) return true;
    }
    return false;
  });
}

export function readParts({ text, cast, quotes = [], spans = [], external }, review = {}, replies = {}) {
  if (text.trim() === '\x60') return [{ start: 0, end: text.length, text, kind: 'escape' }];
  const { spell, rambling, tangent } = divideDraft({ text });
  const ranges = [];
  if (external || review.kind) {
    ranges.push([0, text.length, review.kind ?? 'open']);
  } else if (review.divide) {
    const boundary = text.indexOf(review.divide);
    if (boundary < 0 || text.lastIndexOf(review.divide) !== boundary) throw new Error('Check the historical opening');
    ranges.push([0, boundary, 'spell'], [boundary, text.length, review.after || 'ramble']);
    if (review.voice) spans = [...spans, { start: boundary, end: text.length, origin: 'transcribed' }];
  } else if (tangent) {
    const end = spell.text.length, next = text.length - rambling.text.length;
    ranges.push([0, end, 'spell'], [next, text.length, 'ramble']);
  } else {
    ranges.push([0, text.length, review.whole ? 'spell' : 'open']);
  }
  ranges.push(...replyRanges(text, quotes, cast, replies));
  // A spoken spell can occur in the middle of a rant. Require provenance
  // and both markers. Quoted examples and unmatched starts cannot promote it.
  const protectedText = protectedRanges(text);
  for (const s of spans) {
    if (!['transcribed', 'edited_transcript'].includes(s.origin)) continue;
    const voice = text.slice(s.start, s.end);
    const pattern = /\b(?:(?:start|begin|speak a) spell|that is a spell)\b[.,:\s]+(.+?)(?:\s+That was (?:the )?spell[.,]?)?\s+end spell\b/gdis;
    for (const m of voice.matchAll(pattern)) {
      const start = s.start + m.indices[1][0], end = s.start + m.indices[1][1];
      if (!/\b(?:start|begin|speak a) spell\b|\bthat is a spell\b/i.test(useText(voice).slice(m.index, m.indices[1][0]))) continue;
      if (protectedText.some(([a, b]) => a < end && s.start + m.index < b)) continue;
      ranges.push([start, end, 'spell', 'He opened and ended a spell aloud.']);
    }
  }
  // When the whole reply starts with a tangent, the mark still belongs
  // to the glass. The reply review only concerns his words.
  if (tangent) ranges.push([spell.text.length, text.length - rambling.text.length, 'divider']);
  ranges.push(...protectedText);
  const cuts = [...new Set(ranges.flatMap(([a, b]) => [a, b]))].sort((a, b) => a - b);
  const parts = [];
  for (let i = 1; i < cuts.length; i++) {
    let start = cuts[i - 1], end = cuts[i];
    const raw = text.slice(start, end);
    if (!raw.trim()) continue;
    const [, , kind, why, reply] = ranges.findLast(([a, b]) => a <= start && end <= b);
    start += raw.length - raw.trimStart().length;
    end -= raw.length - raw.trimEnd().length;
    parts.push({ kind, start, end, text: text.slice(start, end), ...(why && { why }), ...(reply && { reply }) });
  }
  return parts;
}

export function readRecord(rows, reviews = {}, before = Infinity) {
  const active = new Map(), byRoom = new Map(), records = [];
  for (const row of rows.filter(r => r.at < before).sort((a, b) => a.at - b.at)) {
    const { quotes, spans, ...identity } = row;
    const review = row.review ?? reviews.casts?.[row.cast] ?? {};
    delete identity.review;
    const item = { ...identity, parts: [], ...(review.why && { why: review.why }) };
    records.push(item);
    if (review.correctedBy) item.correctedBy = review.correctedBy;
    if (review.mentions) item.mentions = review.mentions;
    if (review.follows) item.follows = review.follows;
    const run = row.room + '/' + (row.run || 'transcript');
    try {
      if (row.missing) item.kind = 'missing';
      else item.parts = readParts(row, review, reviews.replies);
    } catch (error) {
      item.kind = 'open';
      item.parts = [{ kind: 'open', text: row.text, start: 0, end: row.text.length }];
      item.why = error.message;
    }
    if (item.kind) {
      if (row.room && !row.failed) {
        active.delete(run);
        byRoom.delete(row.room);
      }
      continue;
    }
    const has = kind => item.parts.some(p => p.kind === kind);
    item.kind = has('escape') ? 'escape' : has('spell') ? 'spell' : has('open') ? 'open' :
      has('ramble') ? 'ramble' : has('quote') ? 'quote' : 'other';
    if (row.failed || !row.room) continue;
    if (item.kind === 'escape') {
      // An engine that queues Escape starts a new run for the character
      // itself. Only an immediately preceding run in this room can qualify.
      const previous = byRoom.get(row.room);
      const target = active.get(run) ?? (previous?.run && previous.run !== row.run
        ? active.get(row.room + '/' + previous.run) : undefined);
      if (target && !target.escapedBy) {
        target.escapedBy = row.key;
        target.kind = 'escaped';
        item.follows = target.key;
        for (const p of target.parts) if (p.kind === 'spell') p.kind = 'escaped';
      }
    } else if (item.kind === 'spell') {
      active.set(run, item);
    } else if (item.kind === 'open' || item.kind === 'quote') {
      // No proof which spell the character would release across this turn.
      active.delete(run);
    } else if (item.kind === 'ramble' && active.has(run) && !active.get(run).escapedBy) {
      item.follows ??= active.get(run).key;
    }
    byRoom.set(row.room, item);
  }
  return records;
}
