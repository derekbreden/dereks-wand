// An acknowledgement can outlast the queue. It attests to a tap and a
// receipt. It cannot tell us what was sent, what ran, or why a queue ended.
// Look only at event identifiers. Never open an edit, quote or snapshot here.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function receiptGaps(state, { since, casts, runs, room = '' }) {
  const index = path.join(state, 'attention.sqlite');
  if (!fs.existsSync(index)) return [];
  const accounted = new Set();
  function remember(id) {
    if (typeof id === 'string') accounted.add(id.toLowerCase());
  }
  function queued(items) {
    if (Array.isArray(items)) for (const q of items) remember(q?.castID ?? q?.metadata?.castID);
  }
  for (const r of runs) {
    remember(r.castID);
    queued(r.queue);
  }
  for (const c of casts) {
    remember(c.castID);
    for (const field of [c.pending, c.waiting]) if (field) {
      try { queued(JSON.parse(field)); } catch { /* It cannot identify the order. */ }
    }
  }
  const db = new DatabaseSync(index, {readOnly:true});
  try {
    db.exec('PRAGMA busy_timeout=3000');
    const columns = db.prepare('PRAGMA table_info(events)').all().map(c => c.name);
    if (!['app','at','engine','session','kind','target','client','detail','seq'].every(c => columns.includes(c))) return [];
    const rows = db.prepare(`SELECT at,client,engine,session,kind,target,json_extract(detail,'$.castID') AS id
      FROM events WHERE app='wand' AND at>=? AND json_valid(detail)
      AND (kind='cast' OR (kind='action' AND target='Cast accepted')) ORDER BY at,seq`);
    const taps = new Map(), seen = new Set();
    for (const r of rows.iterate(since)) {
      if (!r.id || typeof r.id !== 'string') continue;
      const key = r.id.toLowerCase();
      if (accounted.has(key)) continue;
      if (r.kind === 'cast') taps.set(key, taps.has(key) ? null : r);
      else {
        const tap = taps.get(key);
        if (seen.has(key) || !tap || !tap.client || r.client !== tap.client) taps.set(key, null);
        else tap.accepted = r.at;
        seen.add(key);
      }
    }
    const missing = [];
    for (const tap of taps.values()) {
      // The acknowledgement may be recorded in the room the user opened while
      // the Mac was answering. Keep the room of the original tap.
      if (!tap?.accepted || (room && tap.session !== room)) continue;
      missing.push({ castID: tap.id, at: tap.at, accepted: tap.accepted, engine: tap.engine,
        room: tap.session && tap.engine ? tap.engine + ':' + tap.session : null, delivery: tap.target });
    }
    return missing;
  } finally { db.close(); }
}
