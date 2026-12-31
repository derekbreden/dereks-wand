import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX_TITLES = 3000;
const MAX_ID_CHARS = 240;
const MAX_TITLE_CHARS = 180;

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

export function cleanCustomTitle(raw) {
  return String(raw ?? '')
    .replace(/ *[\r\n\t]+ */g, ' ')
    .trim()
    .slice(0, MAX_TITLE_CHARS);
}

export function createTitleStore({
  stateDir = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'think'),
} = {}) {
  const titlesPath = path.join(stateDir, 'session-titles.json');
  const titles = new Map(); // `${engine}:${id}` -> { engine, id, title, updatedAt }

  function loadFromDisk() {
    try {
      const raw = fs.readFileSync(titlesPath, 'utf8');
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed?.titles) ? parsed.titles : [];
      for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        const key = makeKey(entry.engine, entry.id);
        const title = cleanCustomTitle(entry.title);
        if (!key || !title) continue;
        titles.set(key, {
          engine: String(entry.engine).trim().slice(0, 64),
          id: String(entry.id).trim().slice(0, MAX_ID_CHARS),
          title,
          updatedAt:
            typeof entry.updatedAt === 'string' && Number.isFinite(Date.parse(entry.updatedAt))
              ? entry.updatedAt
              : new Date().toISOString(),
        });
      }
    } catch {
      // No custom titles file yet
    }
  }

  function sortedEntries() {
    return Array.from(titles.values()).sort((a, b) => {
      const ta = Date.parse(a.updatedAt || '') || 0;
      const tb = Date.parse(b.updatedAt || '') || 0;
      return tb - ta;
    });
  }

  function persist() {
    const items = sortedEntries();
    if (items.length > MAX_TITLES) {
      titles.clear();
      for (const item of items.slice(0, MAX_TITLES)) {
        titles.set(makeKey(item.engine, item.id), item);
      }
    }
    writeJsonAtomic(titlesPath, {
      version: 1,
      updatedAt: new Date().toISOString(),
      titles: sortedEntries(),
    });
  }

  loadFromDisk();

  function getTitle(engine, id) {
    const key = makeKey(engine, id);
    if (!key) return null;
    return titles.get(key)?.title || null;
  }

  function setTitle({ engine, id, title } = {}) {
    const key = makeKey(engine, id);
    if (!key) {
      const err = new Error('Engine and session id are required');
      err.statusCode = 400;
      throw err;
    }
    const cleaned = cleanCustomTitle(title);
    if (!cleaned) {
      const removed = titles.delete(key);
      if (removed) persist();
      return { engine: String(engine).trim(), id: String(id).trim(), title: '', cleared: true };
    }
    const record = {
      engine: String(engine).trim().slice(0, 64),
      id: String(id).trim().slice(0, MAX_ID_CHARS),
      title: cleaned,
      updatedAt: new Date().toISOString(),
    };
    titles.set(key, record);
    persist();
    return { ...record, cleared: false };
  }

  return {
    titlesPath,
    getTitle,
    setTitle,
  };
}
