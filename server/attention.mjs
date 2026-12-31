import fs from 'node:fs';
import path from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

// Only the Mac reader opens this file. The paired API can append but cannot
// fetch the trace. It never goes in a room, prompt, Book or push payload.
const idPattern = /^[a-zA-Z0-9_-]{8,80}$/;
const isObject = v => v && typeof v === 'object' && !Array.isArray(v);
const limited = (v, n) => typeof v === 'string' ? v.slice(0, n) : '';
const day = 86400_000;

function invalid() {
  throw Object.assign(new Error('Invalid activity batch'), { statusCode: 400 });
}

// A grant installed into PoeticI's own container only authorizes appending to
// its iPhone stream. It cannot pair, read other data, or write Wand events.
export function isPoeticWriter(stateDir, authorization) {
  const token = /^Bearer (pai_[\w-]{43})$/.exec(authorization || '')?.[1];
  if (!token) return false;
  try {
    const file = path.join(stateDir, 'poetici-writer.sha256');
    const expected = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
    return expected.length === 32 && timingSafeEqual(expected, createHash('sha256').update(token).digest());
  } catch { return false; }
}

function cleanEvent(e, now) {
  if (!isObject(e) || !idPattern.test(limited(e.id, 81)) ||
      !Number.isSafeInteger(e.at) || e.at <= 0 || e.at > now + day ||
      !/^[a-z][a-zA-Z0-9._-]{0,47}$/.test(limited(e.kind, 49))) invalid();
  const detail = Object.create(null);
  if (isObject(e.detail)) {
    for (const [key, value] of Object.entries(e.detail)) {
      if (!/^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/.test(key) ||
          /password|credential|cookie|auth|token|secret|header|recording|screenshot/i.test(key)) continue;
      if (typeof value === 'boolean' || Number.isFinite(value)) detail[key] = value;
      else if (typeof value === 'string') detail[key] = limited(value, 1024);
    }
    if (JSON.stringify(detail).length > 4096) invalid();
  }
  const target = limited(e.target, 1024);
  // Body text has only explicit uses. No keyboard stream or generic input dump.
  const text = ['edit', 'quote', 'snapshot'].includes(e.kind) && typeof e.text === 'string' ? e.text : null;
  if (text && text.length > 250_000) invalid();
  return [e.id, e.at, e.kind, limited(e.screen, 256), limited(e.engine, 50),
    limited(e.session, 384), limited(e.message, 384), target, JSON.stringify(detail),
    text === null ? null : deflateRawSync(Buffer.from(text), { level: 1 })];
}

export function decodeEvent({ body, detail, ...event }) {
  return { ...event, detail: JSON.parse(detail), ...(body != null ? {
    text: inflateRawSync(body, { maxOutputLength: 1_000_000 }).toString(),
  } : {}) };
}

export function createAttentionStore({ stateDir, now = Date.now, maxBytes = 128 * 1024 * 1024,
  keepDays = 90 } = {}) {
  let db, insert;
  function connect() {
    const file = path.join(stateDir, 'attention.sqlite');
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.closeSync(fs.openSync(file, 'a', 0o600));
    fs.chmodSync(file, 0o600);
    db = new DatabaseSync(file);
    db.exec(`
      PRAGMA busy_timeout = 2000;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, received INTEGER NOT NULL,
        app TEXT NOT NULL, platform TEXT NOT NULL, client TEXT NOT NULL,
        id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, screen TEXT,
        engine TEXT, session TEXT, message TEXT, target TEXT, detail TEXT NOT NULL, body BLOB,
        UNIQUE(app,client,id)
      );
      CREATE INDEX IF NOT EXISTS by_time ON events(at);
      CREATE INDEX IF NOT EXISTS by_room ON events(engine,session,at);
      CREATE INDEX IF NOT EXISTS by_kind ON events(kind,at);
    `);
    insert = db.prepare(`INSERT OR IGNORE INTO events
      (received,app,platform,client,id,at,kind,screen,engine,session,message,target,detail,body)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  }

  function append({ app, platform, client, events }, poeticOnly = false) {
    if (poeticOnly && (app !== 'poetici' || platform !== 'ios')) {
      throw Object.assign(new Error('Outside writer scope'), { statusCode: 403 });
    }
    if (!['wand', 'poetici'].includes(app) || !['web','mac','ios'].includes(platform) ||
        !idPattern.test(limited(client, 81)) || !Array.isArray(events) ||
        !events.length || events.length > 64) invalid();
    const received = now();
    const rows = events.map(e => cleanEvent(e, received));
    if (!insert) connect();
    let accepted = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of rows) accepted += Number(insert.run(received, app, platform, client, ...row).changes);
      db.prepare('DELETE FROM events WHERE at < ?').run(received - day * keepDays);
      // Count indexes as well as compressed revisions. SQLite reuses free
      // pages, so rotating history never requires a second copy on disk.
      const size = db.prepare(`SELECT (page_count-freelist_count)*page_size AS bytes
        FROM pragma_page_count,pragma_freelist_count,pragma_page_size`);
      while (size.get().bytes > maxBytes) {
        const trim = db.prepare(`DELETE FROM events WHERE seq IN
          (SELECT seq FROM events ORDER BY at,seq LIMIT 256 OFFSET 0)
          AND seq NOT IN (SELECT seq FROM events ORDER BY at DESC,seq DESC LIMIT 64)`);
        if (!trim.run().changes) break;
      }
      db.exec('COMMIT');
      return { ok: true, accepted };
    } catch (err) { db.exec('ROLLBACK'); throw err; }
  }
  return { append, close() { db?.close(); } };
}
