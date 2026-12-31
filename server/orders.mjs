import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { feedbackFor, feedbackIndex, originalReading, withNotes } from './feedback.mjs';
import { createDeskIndex } from './desk.mjs';
import { YOU_STOPPED } from './engines/user-text.mjs';

// Offsets count UTF-16 units on all three surfaces, including UITextView.
const ORIGINS = new Set(['tapped', 'transcribed', 'edited_transcript']);
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const short = (value, size = 256) => typeof value === 'string' ? value.slice(0, size) : '';
const list = value => Array.isArray(value) ? value : [];
const isBoundary = (text, index) => !/[\uDC00-\uDFFF]/.test(text[index]);

export function cleanSpans(text, input) {
  const spans = [];
  let cursor = 0;
  for (const item of list(input).slice(0, 2048)) {
    if (!item || !ORIGINS.has(item.origin)) continue;
    const { start, end, origin, audioClipId, asrRaw } = item;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)
      || start < cursor || end <= start || end > text.length
      || !isBoundary(text, start) || !isBoundary(text, end)) continue;
    const span = { start, end, origin };
    if (origin !== 'tapped') {
      if (typeof asrRaw === 'string') span.asrRaw = asrRaw.slice(0, 250_000);
      if (typeof audioClipId === 'string' && /^[\w-]{1,80}$/.test(audioClipId)) span.audioClipId = audioClipId;
    }
    spans.push(span);
    cursor = end;
  }
  return spans;
}

export function cleanQuotes(input) {
  const quotes = [];
  const seen = new Set();
  for (const q of list(input)) {
    if (!q || typeof q.excerpt !== 'string' || !q.excerpt.trim()) continue;
    const replyText = short(q.replyText, 250_000);
    // A repeated passage needs an independent editor on both clients.
    const id = typeof q.id === 'string' && UUID.test(q.id) && !seen.has(q.id.toLowerCase()) ? q.id : randomUUID();
    seen.add(id.toLowerCase());
    const quote = {
      id,
      excerpt: q.excerpt.slice(0, 250_000),
      sourceRole: q.sourceRole === 'user' ? 'user' : 'assistant',
      replyText,
      createdAt: Number.isSafeInteger(Math.trunc(q.createdAt)) && q.createdAt > 0
        ? Math.trunc(q.createdAt) : Date.now(),
      spans: cleanSpans(replyText, q.spans),
    };
    for (const key of ['author', 'sourceEngine', 'sourceSessionID', 'sourceMessageID']) {
      if (short(q[key])) quote[key] = short(q[key]);
    }
    quotes.push(quote);
  }
  return quotes;
}

export function orderMetadata({ prompt, quotes, spans, readings, castID }) {
  const clean = {};
  const text = typeof prompt === 'string' ? prompt : '';
  const offset = text.length - text.trimStart().length;
  const length = text.trim().length;
  const voices = cleanSpans(text, spans)
    .filter(s => s.end > offset && s.start < offset + length)
    .map(s => ({ ...s, start: Math.max(0, s.start - offset), end: Math.min(s.end - offset, length) }));
  const staged = cleanQuotes(quotes);
  const definitions = list(readings).filter(r => r && typeof r.word === 'string' && r.word.trim()
    && typeof r.definition === 'string' && r.definition.trim())
    .map(({ word, definition }) => ({ word, definition }));
  if (voices.length) clean.spans = voices;
  if (staged.length) clean.quotes = staged;
  if (definitions.length) clean.readings = definitions;
  if (typeof castID === 'string' && UUID.test(castID)) clean.castID = castID;
  return clean;
}

// Text-only engines have no input channel for provenance. Include the same
// bylines, voice passages and Book readings the author sees. Never insert a
// system message, look up extra words or forward audio / a rejected spelling.
export function textForEngine(prompt, meta = {}) {
  const lines = [];
  for (const [i, q] of (meta.quotes || []).entries()) {
    const name = q.author || q.sourceEngine || q.sourceRole;
    // He sees a page's title. Say where it is, so the reader can open it too.
    const from = q.sourceFile ? name.replace(` (${path.basename(q.sourceFile)})`, '') + ` (${q.sourceFile})` : name;
    lines.push('Quote ' + (i + 1) + ' · ' + JSON.stringify(from));
  }
  for (const s of meta.spans || []) {
    if (s.origin === 'tapped') continue;
    const voice = s.origin === 'transcribed' ? 'Dictated' : 'Dictated and edited';
    // Point at the words rather than duplicating a spoken request.
    const passage = prompt.slice(s.start, s.end);
    const sample = passage.length > 64 ? passage.slice(0, 28) + '…' + passage.slice(-28) : passage;
    lines.push(voice + ' · ' + JSON.stringify(sample));
  }
  for (const r of meta.readings || []) {
    lines.push('From my Book · ' + JSON.stringify(r.word) + ' — ' + JSON.stringify(r.definition));
  }
  return lines.length ? prompt + '\n\n' + lines.join('\n') : prompt;
}

export const digest = text => createHash('sha256').update(text.replace(/\r\n?/g, '\n').trim()).digest('hex');

// A run can contain several casts. The interruption describes its opening
// order. Use the same evidence whether reading a room or studying its history.
export function matchesEnding(cast, meta, prompt, endingID) {
  return Boolean(endingID && endingID === meta.castID && typeof prompt === 'string'
    && digest(textForEngine(prompt, meta)) === cast.wire);
}

// A local index of actual casts. Provider transcripts remain authoritative
// for the conversation. No heuristic parsing of a user's own words as a footer.
export function createOrderStore({ stateDir, transcriptIndex }) {
  fs.mkdirSync(stateDir, { mode: 0o700, recursive: true });
  const file = path.join(stateDir, 'orders.sqlite');
  const db = new DatabaseSync(file);
  fs.chmodSync(file, 0o600);
  db.exec(`
    CREATE TABLE IF NOT EXISTS casts (
      id INTEGER PRIMARY KEY, run TEXT NOT NULL, engine TEXT NOT NULL, session TEXT,
      created INTEGER NOT NULL, wire TEXT NOT NULL, prompt TEXT NOT NULL, metadata TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS by_room ON casts(engine,session);
    CREATE INDEX IF NOT EXISTS by_run ON casts(run);
    CREATE TABLE IF NOT EXISTS quoted (quoteID TEXT COLLATE NOCASE, castID INTEGER, position INTEGER);
    CREATE INDEX IF NOT EXISTS by_quote ON quoted(quoteID);
    CREATE TABLE IF NOT EXISTS results (run TEXT PRIMARY KEY, status TEXT, preview TEXT);
    CREATE TABLE IF NOT EXISTS endings (
      run TEXT PRIMARY KEY, engine TEXT NOT NULL, session TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER NOT NULL,
      note TEXT NOT NULL, error TEXT NOT NULL, said TEXT NOT NULL,
      prompt TEXT NOT NULL, metadata TEXT NOT NULL, attachments TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS endings_by_room ON endings(engine,session);
    CREATE TABLE IF NOT EXISTS ending_queues (run TEXT PRIMARY KEY, queue TEXT NOT NULL);
  `);
  const desk = createDeskIndex(db, digest, transcriptIndex);
  const notes = feedbackIndex(db);
  const insert = db.prepare('INSERT INTO casts (run,engine,session,created,wire,prompt,metadata) VALUES (?,?,?,?,?,?,?)');
  const index = db.prepare('INSERT INTO quoted VALUES (?,?,?)');
  const bind = db.prepare('UPDATE casts SET session=? WHERE run=? AND session IS NOT ?');
  const finish = db.prepare('INSERT OR IGNORE INTO results VALUES (?,?,?)');
  const end = db.prepare('INSERT OR IGNORE INTO endings VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const keepQueue = db.prepare('INSERT OR IGNORE INTO ending_queues VALUES (?,?)');
  const ends = db.prepare(`SELECT run,started,ended,note,error,said,prompt,metadata,attachments FROM endings
    WHERE engine=? AND session=? ORDER BY started`);
  const atEnd = db.prepare('SELECT id,wire,metadata FROM casts WHERE run=? AND engine=? AND session=?');
  // Raw saves a session file only after a return. A room consisting entirely
  // of interrupted requests can still have a name, messages and later notes.
  // Require an opening here and no turns outside this evidence.
  const rawRooms = db.prepare(`SELECT c.session AS id, max(e.ended) AS ended,
      max(json_extract(e.metadata,'$.rawFolder')) AS cwd
    FROM casts c LEFT JOIN endings e ON e.run=c.run AND e.engine=c.engine AND e.session=c.session
      LEFT JOIN openings o ON o.run=c.run
    WHERE c.engine='raw' AND c.session IS NOT NULL
    GROUP BY c.session HAVING count(o.run)>0 AND count(*)=count(e.run)
      AND min(e.error<>'')=1 AND max(coalesce(json_extract(e.metadata,'$.ephemeral'),0))=0`);
  const lastEnd = db.prepare(`SELECT ended,note FROM endings e WHERE engine=? AND session=?
    AND run=(SELECT run FROM casts WHERE engine=e.engine AND session=e.session ORDER BY id DESC LIMIT 1)`);
  // A failed repeat must never take a delivered turn's cast ID or quotes.
  const lookup = db.prepare(`SELECT id,prompt,wire,metadata,
    (engine='raw' AND EXISTS (SELECT 1 FROM endings e WHERE e.run=casts.run AND e.error<>'')) AS unsaved
    FROM casts WHERE engine=? AND session=?
    AND NOT EXISTS (SELECT 1 FROM failed_starts f WHERE f.cast=casts.id) ORDER BY id`);
  const why = db.prepare(`
    SELECT casts.engine, casts.session AS sessionId, casts.created AS createdAt,
      casts.metadata, quoted.position, results.status, results.preview AS result
    FROM quoted JOIN casts ON casts.id=quoted.castID LEFT JOIN results ON results.run=casts.run
    WHERE quoted.quoteID=? ORDER BY casts.id DESC LIMIT 100`);
  const missed = (run) => run.events.every(e => ['error', 'queue_updated', 'status', 'feedback'].includes(e.type)
    || (e.type === 'init' && run.awaitingAcceptance));
  // The engine's own record can stop short of what he saw, and rarely says who
  // stopped it. Keep both for a reply that was cut off. See room.mjs.
  function cutOff(run, { note = run.note, error = '', said = '', queue = run.queue } = {}) {
    if (!run.sessionId || !(note || error)) return;
    end.run(run.runId, run.engine, run.sessionId, Date.parse(run.startedAt) || 0, run.finishedAtMs || Date.now(),
      note || '', short(String(error || ''), 500), short(said, 250_000), run.prompt || '',
      JSON.stringify({ ...(run.metadata || { castID: run.castID }), ...(run.engine === 'raw'
        ? { rawFolder: run.cwd || '', ephemeral: Boolean(run.options?.ephemeral) } : {}) }),
      JSON.stringify(run.publicAttachments || []));
    // Pending follow-ups are not casts yet. A failed start saves them on
    // the Desk. After startup, keep the same evidence for local recall when
    // the rolling run list expires. Never enqueue it again or undo Stop.
    if (queue?.length && note !== YOU_STOPPED) {
      keepQueue.run(run.runId, JSON.stringify(queue.map(({ id, castID, metadata, prompt, queuedAt, attachments }) =>
        ({ id, castID: castID || metadata?.castID, prompt, queuedAt, files: attachments?.length || 0 }))));
    }
  }
  function readFeedback(shown, id, book) {
    const saved = originalReading(shown.feedback);
    const base = book ? notes.read(id, shown.text, saved ?? feedbackFor(book, shown.text, shown.spans)) : saved;
    const marks = shown.castID && id ? notes.forCast(id, shown.text) : [];
    return marks.length || base || shown.feedback
      ? { ...shown, feedback: marks.length ? withNotes(base, marks) : base } : shown;
  }
  return {
    desk,
    cutOff,
    interruptedRawRooms: () => rawRooms.all().map(({ id, ended, cwd }) => ({
      engine: 'raw', id, mode: 'raw', cwd: cwd || '', title: desk.title('raw', id) || 'Raw Conversation',
      updatedAt: new Date(ended).toISOString(), writable: true,
    })),
    endings: (engine, sessionId, book) => ends.all(engine, sessionId).map(({ run, metadata, attachments, ...row }) => {
      const { rawFolder, ephemeral, ...opening } = JSON.parse(metadata);
      const matches = atEnd.all(run, engine, sessionId).map(c => ({ ...c, meta: JSON.parse(c.metadata) }))
        .filter(c => matchesEnding(c, c.meta, row.prompt, opening.castID));
      if (matches.length === 1) {
        const { id, meta } = matches[0];
        opening.feedback = readFeedback({ ...meta, text: row.prompt }, id, book).feedback;
      } else if (opening.castID) delete opening.feedback;
      return { ...row, metadata: opening, attachments: JSON.parse(attachments) };
    }),
    // His last order there was taken and broke off, and not because he stopped
    // it. Once anything newer is in the room, that is the room's news.
    unfinished(engine, sessionId, updatedAt) {
      const end = lastEnd.get(engine, sessionId);
      return Boolean(end) && end.note !== YOU_STOPPED && !(Date.parse(updatedAt) > end.ended + 10 * 60_000);
    },
    record(run, prompt, metadata) {
      const text = textForEngine(prompt, metadata);
      const wire = digest(text);
      db.exec('BEGIN');
      try {
        const { lastInsertRowid } = insert.run(run.runId, run.engine, run.sessionId ?? null,
          Date.now(), wire, text === prompt ? '' : prompt, JSON.stringify(metadata));
        notes.remember(lastInsertRowid, prompt);
        desk.open(run, prompt);
        metadata.quotes?.forEach((q, i) => index.run(q.id, lastInsertRowid, i));
        db.exec('COMMIT');
        run.hasOrders = true;
        if (metadata.quotes?.length) run.hasQuotedOrders = true;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    bind(run) {
      if (run.hasOrders) bind.run(run.sessionId, run.runId, run.sessionId);
    },
    // No agent has taken this order. Opening a Codex room can precede the
    // actual turn acknowledgement.
    missed,
    finish(run, text, error = run.error, queue) {
      desk.touch(run.engine, run.sessionId, run.finishedAtMs);
      if (run.hasQuotedOrders) finish.run(run.runId, run.status, short(text, 640).trim());
      // A refused follow-up still needs a place on the Desk.
      if (run.status === 'error' && missed(run)) {
        desk.failStart({ ...run, wire: textForEngine(run.prompt, run.metadata) }, error, queue);
      } else cutOff(run, { error, said: run.accumulatedText, queue: queue?.length ? queue : run.queue });
    },
    history(quoteID) {
      return why.all(quoteID).map(({ metadata, position, ...row }) => ({
        ...row, quote: JSON.parse(metadata).quotes[position],
      }));
    },
    changes: notes.changes,
    read: notes.read,
    restore(engine, sessionId, messages, book) {
      // Codex echoes client ids on native turns, steers and queued inputs.
      // Resolve those first. A queued, rejected or repeated order must never
      // supply the provenance of someone else's identical words.
      const byText = new Map();
      const byId = new Map();
      const ids = new Set(messages.map(m => m.clientId?.toLowerCase()).filter(Boolean));
      for (const row of lookup.all(engine, sessionId)) {
        row.metadata = JSON.parse(row.metadata);
        const id = row.metadata.castID?.toLowerCase();
        if (id && ids.has(id)) {
          byId.set(id, row);
          continue;
        }
        if (row.unsaved) continue;
        if (!byText.has(row.wire)) byText.set(row.wire, []);
        byText.get(row.wire).push(row);
      }
      // Sessions can be truncated from the front. Match repetitions from the end.
      const out = messages.slice();
      for (let i = out.length - 1; i >= 0; --i) {
        const msg = out[i];
        if (msg.role !== 'user') continue;
        const { clientId, ...message } = msg;
        const entry = clientId ? byId.get(clientId.toLowerCase()) : msg.text && byText.get(digest(msg.text))?.pop();
        if (clientId) out[i] = message;
        const matched = entry && entry.wire === digest(msg.text || '');
        if (matched) {
          out[i] = { ...message, text: entry.prompt || msg.text, ...entry.metadata };
        }
        out[i] = readFeedback(out[i], matched ? entry.id : null, book);
      }
      return desk.restore(engine, sessionId, out);
    },
    close: () => db.close(),
  };
}
