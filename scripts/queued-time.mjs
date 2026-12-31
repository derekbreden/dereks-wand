// Local history only. A queue tap can precede the order store by a whole
// answer. Do not infer it from a draft, the order of the turns or the text.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function queueTimes(state) {
  const file = path.join(state, 'attention.sqlite');
  const times = new Map();
  if (!fs.existsSync(file)) return times;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=3000');
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='events'").get()) return times;
    // The clocks on the tap and its acknowledgement belong to one device.
    // 'received' can be hours later when activity was uploaded in a batch.
    const events = db.prepare(`
      SELECT at, client, kind, engine, session, target, json_extract(detail,'$.castID') AS id
      FROM events WHERE app='wand' AND json_valid(detail) AND
      (kind='cast' OR (kind='action' AND target='Cast accepted'))
      ORDER BY at,seq`);
    const attempts = new Map();
    for (const e of events.iterate()) {
      if (typeof e.id !== 'string' || !e.id) continue;
      const id = e.id.toLowerCase();
      if (e.kind === 'cast') {
        // More than one attempt with this identifier makes the tap ambiguous.
        times.delete(id);
        attempts.set(id, attempts.has(id) || e.target !== 'queue' ? null : e);
        continue;
      }
      const tap = attempts.get(id);
      if (tap?.session && tap.session === e.session && tap.client === e.client && tap.engine === e.engine)
        times.set(id, tap);
    }
  } finally { db.close(); }
  return times;
}

export function queuedAt(times, cast, id) {
  const tap = typeof id === 'string' && times.get(id.toLowerCase());
  if (tap && !cast.failed && tap.session === cast.session && tap.engine === cast.engine &&
      Number.isSafeInteger(tap.at) && tap.at > 0 && tap.at < cast.created) return tap.at;
}
