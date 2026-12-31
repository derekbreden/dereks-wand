// The reader's observations belong to this use of the words. A later order
// with identical text, even in this room, gets a separate reading.
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { createRepeats, phrases, repeatMark } from './repeats.mjs';
import { analyzeDraft, SINGLE_QUOTES } from './book-language.mjs';
import { createHash } from 'node:crypto';

const fingerprint = text => createHash('sha256').update(text).digest('hex');

// A room may still be served by the process that accepted the order. That
// reader already returns the cast metadata. Keep a ready-to-draw copy there
// as well as the edits, in one transaction. Never treat a previous edit as
// the original Book reading when an explanation changes or is withdrawn.
export function originalReading(feedback) {
  return feedback && Object.hasOwn(feedback, 'original') ? feedback.original ?? undefined : feedback;
}

// Recognizing a previous use, judging what could be left out, and
// suggesting a different wording are independent readings of one passage.
const layerOf = kind => kind === 'keep' || kind === 'implicit' ? 'judgment' : kind;

export function withNotes(feedback, notes) {
  feedback = originalReading(feedback);
  const tokens = (feedback?.tokens ?? []).filter(t =>
    !(t.kind === 'implicit' && notes.some(n => layerOf(n.kind) === 'judgment' && n.start < t.end && t.start < n.end)) &&
    !(t.repeat && notes.some(n => n.kind === 'repeat' && n.start < t.end && t.start < n.end)));
  notes = notes.map(n => n.kind === 'repeat' ? repeatMark(n.start, n.end, n.note) : n);
  return { tokens: [...tokens, ...notes].sort((a, b) => a.start - b.start || b.end - a.end),
    warnings: feedback?.warnings ?? [] };
}

export function feedbackFor(book, text, spans) {
  if (!book || !text || text === '`' || text.length > 250_000) return;
  try {
    const { tokens, warnings } = book.analyze({ text, spans });
    if (tokens.length || warnings.length) return { tokens, warnings };
  } catch {
    // A missing Book or a problem reading the words cannot prevent a cast.
  }
}

// Preserve the words, definitions and notes from that day. Older parsers
// sometimes swallowed the following text into a standing order and flagged
// its real closing mark. Re-read just the parentheses in those messages.
function restoreStructure(text, reading) {
  let tokens = reading?.tokens;
  if (!tokens?.length) return reading;
  if (text.includes('(((') && reading.warnings?.some(w => w.code === 'E102') &&
      tokens.some(t => t.kind === 'persistent' && text.startsWith('(((', t.start))) {
    const current = analyzeDraft(text, [], new Map(), new Map(), 'derek');
    const paren = t => t.kind === 'persistent' || t.kind === 'aside';
    const unmatched = w => w.code === 'E102' && text[w.start] === ')';
    if (current.warnings.filter(unmatched).length < reading.warnings.filter(unmatched).length) {
      tokens = [...tokens.filter(t => !paren(t)), ...current.tokens.filter(paren)]
        .sort((a, b) => a.start - b.start || b.end - a.end);
      reading = { ...reading, tokens, warnings: [
        ...reading.warnings.filter(w => !unmatched(w)), ...current.warnings.filter(unmatched)
      ].sort((a, b) => a.start - b.start) };
    }
  }
  // A later close can also obscure the fixed boundary between fields.
  const additions = [];
  for (const { start, kind } of tokens) {
    if (kind !== 'aside' || (start && text[start - 1] !== '\n') ||
        !/^\([ \t]*\r?\n/.test(text.slice(start)) ||
        tokens.some(t => t.kind === 'boundary' && t.start === start)) continue;
    additions.push({ start, end: start + 1, kind: 'boundary' });
  }
  if (!additions.length) return reading;
  return { ...reading, tokens: [...tokens, ...additions].sort((a, b) => a.start - b.start || b.end - a.end),
    warnings: reading.warnings?.filter(w => w.code !== 'W205' ||
      !additions.some(a => w.end <= a.start && !text.slice(w.end, a.start).trim())) ?? [] };
}

function protectedProse(text) {
  let fence = '';
  const protectedRanges = [];
  for (const m of text.matchAll(/[^\n]+/g)) {
    const line = m[0];
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker || fence || /^\s*>(?:\s|$)/.test(line) || line.trim() === '(') {
      protectedRanges.push([m.index, m.index + line.length]);
      if (!fence && marker) fence = marker;
      else if (marker?.startsWith(fence) && line.trim() === marker) fence = '';
    } else {
      for (const pattern of [SINGLE_QUOTES, /(`+)[^`]*?\1|https?:\/\/\S+|"[^"]*"|“[^”]*”|~~.+?~~/gi]) {
        for (const x of line.matchAll(pattern)) {
          protectedRanges.push([m.index + x.index, m.index + x.index + x[0].length, x[0] === line]);
        }
      }
    }
  }
  protectedRanges.sort((a, b) => a[0] - b[0]);
  return protectedRanges;
}

function partsOf(text) {
  return text && text.length <= 250000 ? phrases(text, protectedProse(text)) : [];
}

// Match in his own prose only. An occurrence in a quoted order, an example
// in code, or a tangent of its own must never absorb a comment on his words.
export function locate(text, phrase, occurrence) {
  if (!phrase?.trim() || phrase !== phrase.trim()) throw new Error('Use the exact passage without surrounding space.');
  const places = [];
  const protectedRanges = protectedProse(text);
  let cursor = 0;
  for (let i = text.indexOf(phrase); i >= 0; i = text.indexOf(phrase, i + phrase.length)) {
    while (cursor < protectedRanges.length && protectedRanges[cursor][1] <= i) cursor++;
    const [start, end, wholeInline] = protectedRanges[cursor] ?? [text.length];
    // A whole spelling can be the thing he sent. The reader must select
    // both backticks explicitly. Inner words, examples and quotes stay out.
    const literal = wholeInline && start === i && end === i + phrase.length && /^`[^`]+`$/.test(phrase);
    if (i + phrase.length <= start || literal) places.push(i);
  }
  if (places.length > 1 && occurrence === undefined) throw new Error('Repeated passage. Supply --occurrence 1, 2, …');
  const start = places[(occurrence ?? 1) - 1];
  if (start === undefined) throw new Error('No such passage in this order.');
  const end = start + phrase.length;
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text);
  if (segmenter.containing(start)?.index !== start || (end < text.length && segmenter.containing(end)?.index !== end)) {
    throw new Error('Keep the whole character.');
  }
  return { start, end };
}

function setup(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS word_notes (
    id INTEGER PRIMARY KEY, cast_id INTEGER NOT NULL, source TEXT NOT NULL, notes TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS by_cast_note ON word_notes(cast_id,id);`);
}

// Only a reader on the Mac writes these. There is no remote write route,
// no hidden instructions added to a prompt, and no second model call.
export function feedbackIndex(db) {
  setup(db);
  const repeats = createRepeats(db);
  const newest = db.prepare('SELECT source,notes FROM word_notes WHERE cast_id=? ORDER BY id DESC LIMIT 1');
  const changed = db.prepare(`SELECT n.id, c.metadata, n.notes FROM casts c JOIN word_notes n ON n.cast_id=c.id
    WHERE c.run=? AND n.id>? ORDER BY n.id`);
  return {
    remember(id, text) { repeats.index(id, partsOf(text)); },
    read(id, text, feedback) { return repeats.read(id, partsOf(text), restoreStructure(text, feedback)); },
    forCast(id, text) {
      const row = newest.get(id);
      return row && row.source === fingerprint(text) ? JSON.parse(row.notes) : [];
    },
    changes(run, cursor) {
      return changed.all(run, cursor).map(row => {
        const { castID, feedback } = JSON.parse(row.metadata);
        return { id: row.id, castID, feedback: withNotes(feedback, JSON.parse(row.notes)) };
      });
    },
  };
}

export function noteWriter(stateDir, book) {
  const db = new DatabaseSync(path.join(stateDir, 'orders.sqlite'));
  db.exec('PRAGMA busy_timeout=3000');
  setup(db);
  const repeats = createRepeats(db);
  const latest = db.prepare('SELECT source,notes FROM word_notes WHERE cast_id=? ORDER BY id DESC LIMIT 1');
  const put = db.prepare('INSERT INTO word_notes(cast_id,source,notes) VALUES(?,?,?)');
  const existing = db.prepare('SELECT metadata,wire FROM casts WHERE id=?');
  const show = db.prepare('UPDATE casts SET metadata=? WHERE id=?');
  // A still running older server inserts an interrupted opening directly
  // from this snapshot. Update only its display, in the same transaction.
  const hasEndings = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='endings'").get();
  const snapshot = hasEndings && db.prepare(`SELECT e.run,e.metadata FROM endings e JOIN casts c
    ON c.run=e.run AND c.engine=e.engine AND c.session=e.session WHERE c.id=? AND e.prompt=?`);
  const displayAtEnd = hasEndings && db.prepare('UPDATE endings SET metadata=? WHERE run=?');
  function display(cast, text, notes) {
    const row = existing.get(cast.id);
    if (!row || row.wire !== cast.wire) throw new Error('The original order changed.');
    const meta = JSON.parse(row.metadata);
    if (!meta.castID || meta.castID !== cast.metadata.castID) throw new Error('The order ID changed.');
    let original = restoreStructure(text, originalReading(meta.feedback)) ?? feedbackFor(book, text, meta.spans);
    if (book) {
      const parts = partsOf(text);
      repeats.index(cast.id, parts);
      original = repeats.read(cast.id, parts, original);
    }
    const feedback = notes.length ? { ...withNotes(original, notes), original: original ?? null } : original;
    const value = JSON.stringify(feedback);
    let changed = value !== JSON.stringify(meta.feedback);
    if (changed) show.run(JSON.stringify({ ...meta, feedback }), cast.id);
    // The last frame may have been saved after the last mark. Check this
    // even if the cast's own display was already up to date.
    const copy = snapshot?.get(cast.id, text);
    if (copy) {
      const opening = JSON.parse(copy.metadata);
      if (opening.castID === meta.castID && value !== JSON.stringify(opening.feedback)) {
        displayAtEnd.run(JSON.stringify({ ...opening, feedback }), copy.run);
        changed = true;
      }
    }
    return changed;
  }
  return {
    refresh(cast, text) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = latest.get(cast.id);
        if (row && row.source !== fingerprint(text)) throw new Error('The original message changed.');
        const changed = display(cast, text, row ? JSON.parse(row.notes) : []);
        db.exec('COMMIT');
        return changed;
      } catch (err) { db.exec('ROLLBACK'); throw err; }
    },
    find({ session, castID }) {
      const rows = castID
        ? db.prepare("SELECT * FROM casts WHERE json_extract(metadata,'$.castID')=? COLLATE NOCASE LIMIT 2").all(castID)
        : db.prepare("SELECT * FROM casts WHERE session=? ORDER BY id DESC LIMIT 1").all(session);
      if (rows.length !== 1 || db.prepare('SELECT 1 FROM failed_starts WHERE failed_starts.cast=?').get(rows[0].id)) throw new Error('Could not identify a single Wand order.');
      const row = rows[0];
      return { ...row, metadata: JSON.parse(row.metadata) };
    },
    mark(cast, text, { kind, phrase, note, occurrence, replacement, layer }) {
      if (!['implicit', 'keep', 'repeat', 'rewrite', 'clear'].includes(kind)) throw new Error('Choose implicit, keep, repeat, rewrite or clear.');
      if (layer !== undefined && (kind !== 'clear' || !['repeat','judgment','rewrite'].includes(layer))) {
        throw new Error('Use --layer repeat, judgment or rewrite with clear.');
      }
      if (kind === 'rewrite' && (typeof replacement !== 'string' || replacement.length > 4000 ||
          !replacement.trim() || replacement !== replacement.trim() || replacement === phrase)) {
        throw new Error('Give a different wording without surrounding space. For an omission use implicit.');
      }
      if (kind !== 'clear' && (!note?.trim() || note.length > 500)) throw new Error('Give a short reason, up to 500 characters.');
      const { start, end } = locate(text, phrase, occurrence);
      const source = fingerprint(text);
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = latest.get(cast.id);
        if (row && row.source !== source) throw new Error('The original message changed.');
        const notes = row ? JSON.parse(row.notes) : [];
        const inLayer = n => layerOf(n.kind) === (layer ?? layerOf(kind));
        const kept = notes.filter(n => n.start !== start || n.end !== end ||
          (!(kind === 'clear' && !layer) && !inLayer(n)));
        if (kind === 'clear' && kept.length === notes.length) throw new Error('There is no note on those words.');
        if (kept.some(n => inLayer(n) && n.start < end && start < n.end)) throw new Error('This overlaps another note. Clear that passage first.');
        if (kind !== 'clear') kept.push({ start, end, kind, note: note.trim(), ...(kind === 'rewrite' ? { replacement } : {}) });
        if (kept.length > 100) throw new Error('Too many notes on one message.');
        put.run(cast.id, source, JSON.stringify(kept));
        display(cast, text, kept);
        db.exec('COMMIT');
        return kept;
      } catch (err) { db.exec('ROLLBACK'); throw err; }
    },
    close: () => db.close(),
  };
}
