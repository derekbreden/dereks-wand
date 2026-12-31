import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanQuotes, cleanSpans } from './orders.mjs';

const MAX_DRAFTS = 200;
const MAX_DRAFT_TEXT_CHARS = 250_000;
const MAX_KEY_CHARS = 320;
const MAX_DRAFT_ATTACHMENTS = 10;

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

function sanitizeAttachments(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list.slice(0, MAX_DRAFT_ATTACHMENTS)) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id.trim()) continue;
    out.push({
      id: item.id.slice(0, 64),
      name: String(item.name || 'attachment').slice(0, 160),
      mimeType: String(item.mimeType || 'application/octet-stream').slice(0, 100),
      size: Math.max(0, Number(item.size) || 0),
      isImage: Boolean(item.isImage),
      url: `/api/attachments/${encodeURIComponent(item.id.slice(0, 64))}`,
    });
  }
  return out;
}

function parseTimestampMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  const parsed = Date.parse(String(raw || ''));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : Date.now();
}

export function createDraftStore({
  stateDir = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'think'),
} = {}) {
  const draftsPath = path.join(stateDir, 'drafts.json');
  const drafts = new Map();
  const deleted = new Map();
  const tray = new Map();
  const casting = new Set();
  let version = crypto.randomUUID();

  function loadFromDisk() {
    try {
      const raw = fs.readFileSync(draftsPath, 'utf8');
      const parsed = JSON.parse(raw);
      for (const quote of cleanQuotes(parsed.tray)) tray.set(quote.id.toLowerCase(), quote);
      for (const [key, when] of Object.entries(parsed.deletedDrafts || {})) {
        if (Number.isFinite(when)) deleted.set(key, when);
      }
      const entries = parsed?.drafts && typeof parsed.drafts === 'object' ? parsed.drafts : {};
      for (const [key, entry] of Object.entries(entries)) {
        if (!key || !entry || typeof entry !== 'object') continue;
        const text = typeof entry.text === 'string' ? entry.text.slice(0, MAX_DRAFT_TEXT_CHARS) : '';
        const attachments = sanitizeAttachments(entry.attachments);
        const quotes = cleanQuotes(entry.quotes);
        if (!text.trim() && attachments.length === 0 && !quotes.length) continue;
        drafts.set(key.slice(0, MAX_KEY_CHARS), {
          text,
          attachments,
          quotes,
          spans: cleanSpans(text, entry.spans),
          updatedAt: parseTimestampMs(entry.updatedAt),
        });
      }
    } catch {
      // No saved drafts yet
    }
  }

  function persist() {
    version = crypto.randomUUID();
    // Prune oldest if we ever exceed MAX_DRAFTS
    if (drafts.size > MAX_DRAFTS) {
      const sorted = Array.from(drafts.entries()).sort((a, b) => b[1].updatedAt - a[1].updatedAt);
      drafts.clear();
      for (const [k, v] of sorted.slice(0, MAX_DRAFTS)) {
        drafts.set(k, v);
      }
    }
    while (deleted.size > MAX_DRAFTS * 2) deleted.delete(deleted.keys().next().value);
    writeJsonAtomic(draftsPath, {
      version: 2,
      updatedAt: new Date().toISOString(),
      drafts: Object.fromEntries(drafts),
      deletedDrafts: Object.fromEntries(deleted),
      tray: Array.from(tray.values()),
    });
  }

  loadFromDisk();

  function upsertDraft({ key, text = '', attachments = [], quotes, spans, updatedAt, force = false } = {}) {
    const cleanKey = typeof key === 'string' ? key.trim().slice(0, MAX_KEY_CHARS) : '';
    if (!cleanKey) {
      const err = new Error('Draft key is required');
      err.statusCode = 400;
      throw err;
    }

    const incomingTs = parseTimestampMs(updatedAt);
    const existing = drafts.get(cleanKey);
    if (!force && (existing?.updatedAt > incomingTs || deleted.get(cleanKey) >= incomingTs)) {
      return { ok: true, ignoredStale: true, key: cleanKey, draft: existing || null };
    }

    const cleanText = typeof text === 'string' ? text.slice(0, MAX_DRAFT_TEXT_CHARS) : '';
    const cleanAttachments = sanitizeAttachments(attachments);
    // Old clients know only text and attachments. Preserve a newer client's
    // deck on an old-style save. Explicit [] always clears a field.
    const staged = cleanQuotes(quotes ?? existing?.quotes);
    const origins = cleanSpans(cleanText, spans ?? (cleanText === existing?.text ? existing.spans : []));

    if (!cleanText.trim() && !cleanAttachments.length && !staged.length) {
      deleteDraft(cleanKey, incomingTs);
      return { ok: true, deleted: true, key: cleanKey, draft: null };
    }

    const record = {
      text: cleanText,
      attachments: cleanAttachments,
      quotes: staged,
      spans: origins,
      updatedAt: incomingTs,
    };
    deleted.delete(cleanKey);
    drafts.set(cleanKey, record);
    persist();
    return { ok: true, key: cleanKey, draft: record };
  }

  function deleteDraft(key, through) {
    const cleanKey = typeof key === 'string' ? key.trim().slice(0, MAX_KEY_CHARS) : '';
    if (!cleanKey) return false;
    const when = through ?? Date.now();
    if (!Number.isFinite(when) || when <= 0) {
      throw Object.assign(new Error('Invalid draft time'), { statusCode: 400 });
    }
    // A slow cast can finish after the next draft has started on either device.
    if (through != null && (drafts.get(cleanKey)?.updatedAt > through || deleted.get(cleanKey) >= through)) return false;
    const removed = drafts.delete(cleanKey);
    deleted.set(cleanKey, Math.max(when, deleted.get(cleanKey) || 0));
    persist();
    return removed;
  }

  // A new room has no session ID yet. Reserve the draft before starting an
  // agent, even when two devices have made different Cast IDs for it.
  async function castDraft(reference, dispatch) {
    if (reference == null) return dispatch(); // Older clients and actions such as Escape.
    const { key, updatedAt } = reference;
    if (typeof key !== 'string' || !key.trim() || key !== key.trim() || key.length > MAX_KEY_CHARS ||
        !Number.isFinite(updatedAt) || updatedAt <= 0) {
      throw Object.assign(new Error('Invalid draft revision.'), { statusCode: 400 });
    }
    const conflict = message => Object.assign(new Error(message), { statusCode: 409, draftConflict: true });
    if (casting.has(key)) throw conflict('A cast of this draft is already in progress.');
    if (deleted.get(key) >= updatedAt) throw conflict('This draft was already sent or cleared. Nothing was sent again.');
    if (drafts.get(key)?.updatedAt > updatedAt) throw conflict('This draft changed on another device. Check the new wording before casting.');

    casting.add(key);
    try {
      const result = await dispatch();
      // Only a receipt retires the draft. The client may disappear before
      // receiving it, or a newer edit may have arrived in the meantime.
      if (result.ok !== false && result.runId) {
        try { deleteDraft(key, updatedAt); }
        catch (error) { console.warn('Could not save the draft removal after delivery:', error.code); }
      }
      return result;
    } finally {
      casting.delete(key);
    }
  }

  function listTray() {
    return Array.from(tray.values()).reverse();
  }

  function holdQuote(input) {
    const [quote] = cleanQuotes([input]);
    if (!quote) throw Object.assign(new Error('A passage is required'), { statusCode: 400 });
    tray.set(quote.id.toLowerCase(), quote);
    persist();
    return listTray();
  }

  function removeQuote(id) {
    if (tray.delete(id.toLowerCase())) persist();
    return listTray();
  }

  return {
    draftsPath,
    version: () => version,
    castDraft,
    listDrafts: () => Object.fromEntries(drafts),
    deletedDrafts: () => Object.fromEntries(deleted),
    upsertDraft,
    deleteDraft,
    listTray,
    holdQuote,
    removeQuote,
  };
}
