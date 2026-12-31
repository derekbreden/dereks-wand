import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ROOM_IDLE_MS = 24 * 60 * 60 * 1000;
const MAX_ID_CHARS = 240;
const MAX_TITLE_CHARS = 240;
const MAX_CWD_CHARS = 480;

function ensurePrivateDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dirPath, 0o700);
  } catch {
    // Ignore
  }
}

function writeJsonAtomic(filePath, data) {
  ensurePrivateDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

function makeKey(engine, id) {
  const cleanEngine = String(engine || '').trim().slice(0, 64);
  const cleanId = String(id || '').trim().slice(0, MAX_ID_CHARS);
  if (!cleanEngine || !cleanId) return '';
  return `${cleanEngine}:${cleanId}`;
}

export function createArchiveStore({
  stateDir = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'think'),
} = {}) {
  const archivesPath = path.join(stateDir, 'archived-sessions.json');
  let archived = new Map();
  let restored = new Map();
  let readError;

  function room({ engine, id, title, cwd, automatic, mode, writable, sourceApp }) {
    return {
      engine: String(engine).trim().slice(0, 64),
      id: String(id).trim().slice(0, MAX_ID_CHARS),
      title: String(title || '').trim().slice(0, MAX_TITLE_CHARS),
      cwd: String(cwd || '').trim().slice(0, MAX_CWD_CHARS),
      ...(automatic ? { automatic: true, mode, writable, sourceApp } : {}),
    };
  }

  try {
    const saved = JSON.parse(fs.readFileSync(archivesPath, 'utf8'));
    if (!Array.isArray(saved.archived)) throw new Error('Missing room list');
    for (const entry of saved.archived) {
      const key = makeKey(entry?.engine, entry?.id);
      if (key) archived.set(key, { ...room(entry), archivedAt: Number.isFinite(Date.parse(entry.archivedAt))
        ? entry.archivedAt : new Date().toISOString() });
    }
    for (const entry of saved.restored || []) {
      const key = makeKey(entry?.engine, entry?.id);
      if (key && !archived.has(key) && Number.isFinite(Date.parse(entry.updatedAt))) {
        restored.set(key, { ...room(entry), updatedAt: entry.updatedAt });
      }
    }
  } catch (err) {
    // Keep the Desk available, but never overwrite an unreadable archive.
    if (err.code !== 'ENOENT') {
      readError = err;
      console.warn('Could not read Archived Rooms:', err.code || err.name);
    }
  }

  // Write a sweep in one transaction. Dropping older entries to make room
  // would put them straight back on the Desk on the next refresh.
  function save(next, back) {
    if (readError) throw readError;
    writeJsonAtomic(archivesPath, {
      version: 2,
      updatedAt: new Date().toISOString(),
      archived: [...next.values()],
      restored: [...back.values()],
    });
    archived = next;
    restored = back;
  }

  function archive({ engine, id, title = '', cwd = '' } = {}) {
    const key = makeKey(engine, id);
    if (!key) {
      const err = new Error('Engine and session id are required');
      err.statusCode = 400;
      throw err;
    }
    const existing = archived.get(key);
    const record = {
      ...room({ engine, id, title: title || existing?.title, cwd: cwd || existing?.cwd }),
      archivedAt: new Date().toISOString(),
    };
    const back = new Map(restored);
    back.delete(key);
    save(new Map(archived).set(key, record), back);
    return { ...record };
  }

  function unarchive(engine, id) {
    const key = makeKey(engine, id);
    const entry = archived.get(key);
    if (!entry) return false;
    const next = new Map(archived);
    next.delete(key);
    save(next, new Map(restored).set(key, { ...room(entry), updatedAt: new Date().toISOString() }));
    return true;
  }

  function reconcile(rooms, now = Date.now()) {
    if (readError) return Infinity;
    const cutoff = now - ROOM_IDLE_MS;
    const due = [];
    const awake = [];
    let nextDue = Infinity;
    for (const item of rooms) {
      const key = makeKey(item.engine, item.id);
      const entry = archived.get(key);
      // A swipe stays a swipe, even on a live room.
      if (!key || (entry && !entry.automatic)) continue;
      const stamp = item.updatedAt && Date.parse(item.updatedAt);
      const last = Math.max(stamp || 0, item.activity || 0, Date.parse(restored.get(key)?.updatedAt) || 0);
      if (item.running || last > cutoff) {
        // New work in another app can revive an automatically filed room.
        if (entry) awake.push(key);
        if (!item.running && stamp > 0) nextDue = Math.min(nextDue, last + ROOM_IDLE_MS);
      } else if (!entry && stamp > 0) {
        due.push({ key, item, last });
      }
    }
    if (due.length || awake.length) {
      const next = new Map(archived);
      const back = new Map(restored);
      const archivedAt = new Date(now).toISOString();
      for (const key of awake) next.delete(key);
      // The first sweep may file years at once. Keep recent work first.
      for (const { key, item } of due.sort((a, b) => b.last - a.last)) {
        next.set(key, { ...room({ ...item, automatic: true }), archivedAt });
        back.delete(key);
      }
      save(next, back);
    }
    return nextDue;
  }

  return {
    archivesPath,
    archive,
    unarchive,
    reconcile,
    isArchived: (engine, id) => archived.has(makeKey(engine, id)),
    isAutomatic: (engine, id) => Boolean(archived.get(makeKey(engine, id))?.automatic),
    listArchived: () => [...archived.values()].sort((a, b) => Date.parse(b.archivedAt) - Date.parse(a.archivedAt))
      .map(item => ({ ...item })),
    listRestored: () => [...restored.values()],
    count: () => archived.size,
  };
}
