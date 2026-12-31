import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { composeOrder } from '../public/wand.js';
import { plainError } from './engines/glass.mjs';
import { sanitizeHumanUserText } from './engines/user-text.mjs';

// A cast is already the writer's text. Don't parse it as a provider's summary,
// correct the spelling, or interpret Markdown in it. Use the words above a
// tangent when present and prefer what he wrote to what he quoted.
export function openingWords(prompt, fallback = '') {
  const lines = String(prompt || '').split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
  const tangent = lines.indexOf('(');
  const part = tangent > 0 ? lines.slice(0, tangent) : lines.filter(line => line !== '(');
  const own = part.filter(line => !/^>(?:\s|$)/.test(line));
  const text = (own.length ? own : part.map(line => line.replace(/^> ?/, ''))).join(' ').trim();
  // A lone ` is Escape. It says something about an order, not what one is.
  if (!text || text === '`') return fallback;
  if (text.length <= 100) return text;
  let cut = '';
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    if (cut.length + segment.length > 99) break;
    cut += segment;
  }
  const space = cut.lastIndexOf(' ');
  return (space > 60 ? cut.slice(0, space) : cut).trimEnd() + '…';
}

// What a room is called while all he has given it is a picture or a file.
export function openingFiles(files) {
  const all = files || [];
  const pictures = all.filter(file => /^image\//.test(file.mimeType || '')).length;
  const kind = pictures === all.length ? 'picture' : pictures ? 'attachment' : 'file';
  return all.length ? all.length + ' ' + kind + (all.length > 1 ? 's' : '') : '';
}

const WHO = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };

// One line under an order no agent got. Say why only where that is known.
export function neverArrived(error, engine) {
  const who = WHO[engine] || 'the agent';
  const why = plainError(error, engine).replace(/, so \S+(?: \S+)? stopped\.$/, '.');
  if (/never reached|didn’t reach|before it could confirm delivery/.test(why)) return why;
  const missed = `This didn’t reach ${who}.`;
  return !error || /didn’t record this order|stopped without saying why/.test(why) ? missed : `${missed} ${why}`;
}

// Said while the words of an order no agent got wait in the box again.
export const BACK_IN_THE_BOX = 'Your words went back in the box.';

export function draftMatches(draft, prompt, quotes = []) {
  if (!draft) return false;
  if (draft.quotes?.length) {
    // A newer card can have the very same words. Compare the occurrences,
    // allowing for the different order above and below the tangent.
    const sent = new Map(quotes.map(q => [q.id.toLowerCase(), q]));
    if (sent.size !== draft.quotes.length || draft.quotes.some(q => {
      const old = sent.get(q.id.toLowerCase());
      return !old || old.excerpt !== q.excerpt || old.replyText !== q.replyText;
    })) return false;
    if (composeOrder(draft).prompt === prompt.trim()) return true;
  }
  return draft.text.trim() === prompt.trim();
}

export function inTheBox(messages, draft) {
  const [order, answer] = messages.slice(-2);
  if (!answer?.missed || !draftMatches(draft, order.text, order.quotes)) return messages;
  return [...messages.slice(0, -1), { ...answer, error: `${answer.error} ${BACK_IN_THE_BOX}` }];
}

// Older plain casts kept a fingerprint rather than a second copy of the
// transcript. Only accept the *first human turn* and only if the actual order
// matches. Resuming a room created elsewhere must not rename it after a reply.
// An opening of only `(` takes its name from the next words he says there.
function recoverOpenings(db, indexFile, digest, save) {
  if (!indexFile || !fs.existsSync(indexFile)) return;
  let index;
  try {
    index = new DatabaseSync(indexFile, { readOnly: true });
    const turns = index.prepare(`SELECT text FROM turns WHERE session_key=? AND +role='user'
      AND origin IN ('cli_input','human','queue_op','attachment') ORDER BY seq LIMIT 12`);
    const rooms = db.prepare(`SELECT engine,session,run,prompt,wire FROM casts c
      WHERE session IS NOT NULL AND id=(SELECT min(id) FROM casts WHERE engine=c.engine AND session=c.session)
      AND NOT EXISTS (SELECT 1 FROM openings WHERE run=c.run AND title<>'') ORDER BY id DESC LIMIT 500`);
    for (const row of rooms.all()) {
      const [text, ...later] = turns.all(row.engine + ':' + row.session).map(turn => turn.text);
      if (!text) continue;
      const read = said => sanitizeHumanUserText(said).replace(/^\[Attached: [^\]\n]+\]\s*/, '');
      const original = digest(text) === row.wire ? text : read(text);
      if (!original || digest(original) !== row.wire) continue;
      save.run(row.run, openingWords(row.prompt || original)
        || later.reduce((name, said) => name || openingWords(read(said)), ''));
    }
  } catch (error) {
    // The optional transcript index may be absent, busy or on another schema.
    console.warn('Could not recover older room names:', error.code);
  } finally {
    index?.close();
  }
}

export function createDeskIndex(db, digest, indexFile = path.join(os.homedir(), '.local/share/transcript-index/index.db')) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS openings (run TEXT PRIMARY KEY, title TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS failed_starts (
      cast INTEGER PRIMARY KEY, cwd TEXT NOT NULL, mode TEXT NOT NULL, updated INTEGER NOT NULL,
      error TEXT NOT NULL, attachments TEXT NOT NULL, queue TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS room_activity (
      engine TEXT NOT NULL, session TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(engine,session)
    );
  `);
  // The provider's index can lag behind a cast, a stop or a long answer.
  const touch = db.prepare(`INSERT INTO room_activity VALUES (?,?,?)
    ON CONFLICT(engine,session) DO UPDATE SET updated=max(updated,excluded.updated)`);
  const activity = db.prepare(`SELECT engine,session,max(stamp) AS stamp FROM (
    SELECT engine,session,updated AS stamp FROM room_activity WHERE updated > ?
    UNION ALL SELECT engine,session,created FROM casts WHERE created > ? AND session IS NOT NULL
    UNION ALL SELECT engine,session,ended FROM endings WHERE ended > ?
  ) GROUP BY engine,session`);
  // An empty title holds the place of an opening that had no words.
  const save = db.prepare(`INSERT INTO openings(run,title) VALUES (?,?)
    ON CONFLICT(run) DO UPDATE SET title=excluded.title WHERE openings.title=''`);
  const nameNow = db.prepare(`UPDATE openings SET title=? WHERE title='' AND run=coalesce(
    (SELECT run FROM casts WHERE engine=? AND session=? ORDER BY id LIMIT 1), ?)`);
  recoverOpenings(db, indexFile, digest, save);
  const title = db.prepare(`SELECT title FROM casts JOIN openings USING(run)
    WHERE engine=? AND session=? ORDER BY id LIMIT 1`);
  const local = db.prepare(`SELECT title,f.cast AS failed FROM casts JOIN openings USING(run)
    LEFT JOIN failed_starts f ON f.cast=casts.id WHERE engine=? AND session IS NULL AND run=? LIMIT 1`);
  const missed = db.prepare(`SELECT c.id,c.engine,c.session,c.run,c.created,c.prompt,c.metadata,f.*
    FROM failed_starts f JOIN casts c ON c.id=f.cast
    WHERE c.engine=? AND (c.session=? OR (c.session IS NULL AND c.run=?)) ORDER BY c.id`);
  const hasFailedStart = db.prepare(`SELECT 1 FROM failed_starts f JOIN casts c ON c.id=f.cast
    WHERE c.engine=? AND c.session=? LIMIT 1`);
  // A new room that never opened holds only his order. Once he has given the
  // same order to the same app again, that room is the one that counts.
  const recent = db.prepare(`SELECT c.engine,coalesce(c.session,c.run) AS id,c.session,c.prompt,
      f.cwd,f.mode,max(f.updated) AS updated
    FROM failed_starts f JOIN casts c ON c.id=f.cast
    WHERE (?='' OR c.engine=?) AND (?='' OR f.cwd=?)
      AND NOT (c.session IS NULL AND EXISTS
        (SELECT 1 FROM casts d WHERE d.engine=c.engine AND d.wire=c.wire AND d.id>c.id))
    GROUP BY c.engine,coalesce(c.session,c.run) ORDER BY updated DESC`);
  const find = db.prepare('SELECT id,wire,session FROM casts WHERE run=? AND engine=? ORDER BY id LIMIT 1');
  const keepPrompt = db.prepare('UPDATE casts SET prompt=? WHERE id=?');
  const fail = db.prepare(`INSERT OR IGNORE INTO failed_starts
    (cast,cwd,mode,updated,error,attachments,queue) VALUES (?,?,?,?,?,?,?)`);
  const localRoom = (engine, id) => id?.startsWith('run_') ? local.get(engine, id) : null;

  return {
    touch(engine, id, at = Date.now()) {
      if (id) touch.run(engine, id, at);
    },
    activitySince(since) {
      return new Map(activity.all(since, since, since).map(r => [r.engine + ':' + r.session, r.stamp]));
    },
    open(run, prompt) {
      const words = openingWords(prompt);
      if (run.opensRoom ?? !run.sessionId) save.run(run.runId, openingWords(run.prompt) || words);
      if (words) nameNow.run(words, run.engine, run.sessionId ?? null, run.runId);
    },
    title(engine, id) {
      return title.get(engine, id)?.title || localRoom(engine, id)?.title || '';
    },
    isLocal: (engine, id) => Boolean(localRoom(engine, id)?.failed),
    hasFailedStart: (engine, id) => Boolean(hasFailedStart.get(engine, id)),
    // Run IDs belong to the Wand. They let a failed new room open even when
    // no provider ID was ever assigned. Never send this ID to an engine.
    failStart(run, error, queue = []) {
      const cast = find.get(run.runId, run.engine);
      // The provider id can already be in the index when a restart leaves
      // the older, still unbound snapshot on disk.
      if (!cast || cast.session !== (run.sessionId ?? null) || cast.wire !== digest(run.wire)) return false;
      db.exec('BEGIN');
      try {
        keepPrompt.run(run.prompt, cast.id);
        fail.run(cast.id, run.cwd || '', run.mode || 'think', run.finishedAtMs,
          String(error || '').slice(0, 500), JSON.stringify(run.publicAttachments || []), JSON.stringify(queue));
        db.exec('COMMIT');
        return true;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    recent(engine = '', cwd = '') {
      return recent.all(engine, engine, cwd, cwd).map(row => ({
        id: row.id, engine: row.engine, cwd: row.cwd, mode: row.mode,
        updatedAt: new Date(row.updated).toISOString(), running: false, runId: null,
        title: openingWords(row.prompt, 'Couldn’t start'), writable: true, opened: Boolean(row.session),
        ...(row.engine === 'antigravity' && !row.session ? { sourceApp: 'antigravity-cli' } : {}),
      }));
    },
    // These attempts have no provider turn. Keep them in time order alongside
    // actual messages, without sending them to the engine or replaying them.
    restore(engine, id, messages) {
      const rows = missed.all(engine, id, id);
      if (!rows.length) return messages;
      const out = messages.slice();
      for (const row of rows) {
        const after = out.findIndex(msg => Date.parse(msg.ts) > row.created);
        const attempt = [
          { role: 'user', text: row.prompt, ...JSON.parse(row.metadata), attachments: JSON.parse(row.attachments),
            ts: new Date(row.created).toISOString() },
          { role: 'assistant', text: '', error: neverArrived(row.error, engine), missed: true,
            ts: new Date(row.updated).toISOString() },
        ];
        for (const { id, prompt, queuedAt, ...metadata } of JSON.parse(row.queue)) {
          attempt.push({ role: 'user', text: prompt, ts: queuedAt, ...metadata },
            { role: 'assistant', text: 'This stayed in the queue. It wasn’t sent.', ts: new Date(row.updated).toISOString() });
        }
        out.splice(after < 0 ? out.length : after, 0, ...attempt);
      }
      return out;
    },
  };
}
