// The same words, here and in another order. Repetition is evidence, never
// permission to leave the words out. No fragments of another room are copied.
import { createHash } from 'node:crypto';

const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });

// Match whole words in a single stretch of his prose. Three substantial
// words or a complete short order, ignoring case and space between words.
export function phrases(text, protectedRanges) {
  if (!text || text.length > 250000) return [];
  const parts = [];
  let cursor = 0;
  for (const [from, to] of [...protectedRanges, [text.length, text.length]]) {
    if (cursor < from) {
      const prose = text.slice(cursor, from);
      for (const item of prose.matchAll(/[\p{L}\p{M}\p{N}]+(?:[’'-][\p{L}\p{M}\p{N}]+)*/gu)) {
        const start = cursor + item.index;
        parts.push({ start, end: start + item[0].length });
        if (parts.length > 4096) return [];
      }
    }
    cursor = Math.max(cursor, to);
  }
  const n = Math.min(3, parts.length);
  if (!n) return [];
  if (n < 3 && text.trim().replace(/\s*\($/, '').trim() !== text.slice(parts[0].start, parts.at(-1).end)) return [];
  const result = [];
  for (let i = n - 1; i < parts.length; i++) {
    const start = parts[i - n + 1].start, end = parts[i].end;
    if (end - start > 160) continue;
    const words = text.slice(start, end).replace(/[ \t]+/g, ' ').normalize('NFC').toLowerCase();
    if (words.length < (n === 1 ? 7 : n === 2 ? 10 : 13) || /[^\p{L}\p{M}\p{N} ’'-]/u.test(words)) continue;
    result.push({ start, end, key: createHash('sha256').update(words).digest('hex') });
  }
  return result;
}

// The installed clients already know how to draw and inspect the teal ink.
// Only named charms have a word to look up. A repeat has a source instead.
export function repeatMark(start, end, note) {
  return { start, end, kind: 'charm', repeat: true, note };
}

export function createRepeats(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS repeated_words (
    phrase TEXT NOT NULL, owner INTEGER NOT NULL, PRIMARY KEY (phrase,owner)
  ) WITHOUT ROWID`);
  const save = db.prepare('INSERT OR IGNORE INTO repeated_words(phrase, owner) VALUES (?,?)');
  const seen = db.prepare(`SELECT r.phrase,c.id,c.created FROM repeated_words r
    JOIN casts c ON c.id=r.owner
    WHERE r.phrase IN (SELECT value FROM json_each(?)) AND r.owner<>?
      AND NOT EXISTS (SELECT 1 FROM failed_starts f WHERE f.cast=r.owner)
    ORDER BY c.id DESC`);
  return {
    index(id, parts) {
      for (const { key } of parts) save.run(key, id);
    },
    read(id, parts, feedback) {
      if (!parts.length) return feedback;
      const keys = new Set(parts.map(p => p.key));
      const other = new Map();
      for (const row of seen.all(JSON.stringify([...keys]), id ?? 0)) {
        if (!other.has(row.phrase)) other.set(row.phrase, row);
      }
      const hits = [];
      const local = new Set();
      for (const { start, end, key } of parts) {
        const source = other.get(key);
        if (source || local.has(key)) {
          const last = hits.at(-1);
          if (start < last?.end) {
            if (last.id === source?.id) last.end = end;
          } else hits.push({ start, end, id: source?.id, time: source?.created });
        }
        local.add(key);
      }
      const tokens = feedback?.tokens?.filter(t => !t.repeat) || [];
      for (const { start, end, time } of hits.slice(0, 64)) {
        if (tokens.some(t => t.word && t.start === start && t.end === end)) continue;
        tokens.push(repeatMark(start, end, time
          ? 'You also wrote these words on ' + date.format(time) + '.'
          : 'You used these same words earlier in this message.'));
      }
      if (!tokens.length && !feedback?.warnings?.length) return;
      tokens.sort((a,b) => a.start - b.start || b.end - a.end);
      return { tokens, warnings: feedback?.warnings ?? [] };
    },
  };
}
