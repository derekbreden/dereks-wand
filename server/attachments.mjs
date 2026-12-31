import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024; // 25 MiB per file
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
export const MAX_INLINE_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MiB inline base64 cap

const EXT_MIME_MAP = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.xml': 'application/xml',
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.ts': 'text/typescript',
  '.py': 'text/x-python',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
};

const MIME_EXT_MAP = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'application/json': '.json',
  'text/csv': '.csv',
};

const VALID_ID_RE = /^att_[a-f0-9]{16,32}$/;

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

function normalizeMime(rawMime, filename) {
  const base = String(rawMime || '').split(';')[0].trim().toLowerCase();
  const ext = path.extname(String(filename || '')).toLowerCase();
  if (base && base !== 'application/octet-stream') {
    if (base === 'image/jpg') return 'image/jpeg';
    return base;
  }
  return EXT_MIME_MAP[ext] || 'application/octet-stream';
}

function sanitizeFilename(rawName, mimeType) {
  let decoded = String(rawName || '').trim();
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // Keep raw if not URI-encoded
  }
  const baseName = path.basename(decoded).replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_').trim();
  const fallbackExt = MIME_EXT_MAP[mimeType] || '';
  if (!baseName || baseName === '.' || baseName === '..') {
    return mimeType.startsWith('image/') ? `photo${fallbackExt || '.jpg'}` : `attachment${fallbackExt || '.bin'}`;
  }
  const ext = path.extname(baseName);
  const stem = baseName.slice(0, ext ? baseName.length - ext.length : baseName.length).slice(0, 90) || 'attachment';
  const safeExt = (ext || fallbackExt).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
  return `${stem}${safeExt}`;
}

// macOS keeps a screenshot he dragged in from its corner where no other app may
// open it, though it can be listed. Try only there: elsewhere trying can ask him.
const SHUT = /^(?:\/private)?\/(?:var\/folders|tmp)\//;

export function canOpen(file) {
  try {
    if (!SHUT.test(file)) return fs.existsSync(file);
    fs.closeSync(fs.openSync(file, 'r'));
    return true;
  } catch {
    return false;
  }
}

export function isImageMime(mimeType) {
  const m = String(mimeType || '').toLowerCase();
  return m.startsWith('image/') && m !== 'image/svg+xml';
}

export function formatBytesShort(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
  return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
}

export function toPublicAttachment(meta) {
  if (!meta || typeof meta !== 'object') return null;
  return {
    id: meta.id,
    name: meta.name,
    mimeType: meta.mimeType,
    size: meta.size,
    isImage: Boolean(meta.isImage),
    url: `/api/attachments/${encodeURIComponent(meta.id)}`,
    createdAt: meta.createdAt,
  };
}

export function formatAttachmentPathsNote(attachments) {
  if (!Array.isArray(attachments) || attachments.length === 0) return '';
  const lines = attachments.map((att) => {
    const kind = att.mimeType || 'application/octet-stream';
    const size = formatBytesShort(att.size);
    return `- ${att.name} (${kind}, ${size}): ${att.path}`;
  });
  return `[Attached files on Mac:\n${lines.join('\n')}]`;
}

export function readAttachmentInlineImage(att) {
  if (!att || !att.isImage || !att.path) return null;
  try {
    const stat = fs.statSync(att.path);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_INLINE_IMAGE_BYTES) return null;
    const supported = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (!supported.includes(att.mimeType)) return null;
    const data = fs.readFileSync(att.path).toString('base64');
    return { mimeType: att.mimeType, data };
  } catch {
    return null;
  }
}

export function readAttachmentTextPreview(att, maxChars = 48_000) {
  if (!att || att.isImage || !att.path) return null;
  const textish =
    att.mimeType?.startsWith('text/') ||
    ['application/json', 'application/xml', 'application/javascript'].includes(att.mimeType);
  if (!textish) return null;
  try {
    const stat = fs.statSync(att.path);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return null;
    const raw = fs.readFileSync(att.path, 'utf8');
    return raw.length > maxChars ? `${raw.slice(0, maxChars)}\n…[truncated]` : raw;
  } catch {
    return null;
  }
}

async function convertHeicIfNeeded(filePath, filename, mimeType) {
  const isHeic =
    mimeType === 'image/heic' ||
    mimeType === 'image/heif' ||
    /\.(heic|heif)$/i.test(filename);
  if (!isHeic || process.platform !== 'darwin') {
    return { filePath, filename, mimeType };
  }
  const jpgName = filename.replace(/\.(heic|heif)$/i, '') + '.jpg';
  const jpgPath = path.join(path.dirname(filePath), jpgName);
  try {
    await execFileAsync('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '88', filePath, '--out', jpgPath], {
      timeout: 10_000,
    });
    if (fs.existsSync(jpgPath) && fs.statSync(jpgPath).size > 0) {
      try {
        fs.chmodSync(jpgPath, 0o600);
      } catch {
        // Ignore
      }
      try {
        fs.unlinkSync(filePath);
      } catch {
        // Ignore
      }
      return { filePath: jpgPath, filename: jpgName, mimeType: 'image/jpeg' };
    }
  } catch {
    // Keep original if sips conversion fails
  }
  return { filePath, filename, mimeType };
}

export function createAttachmentStore({
  stateDir = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'think'),
} = {}) {
  const attachmentsDir = path.join(stateDir, 'attachments');
  ensurePrivateDir(attachmentsDir);

  function metaPathFor(id) {
    return path.join(attachmentsDir, `${id}.json`);
  }

  function dirPathFor(id) {
    return path.join(attachmentsDir, id);
  }

  async function saveAttachment({ buffer, filename, mimeType }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      const err = new Error('That file is empty.');
      err.statusCode = 400;
      throw err;
    }
    if (buffer.length > MAX_ATTACHMENT_BYTES) {
      const err = new Error(`That is too large to send. The most is ${Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024))} MB.`);
      err.statusCode = 413;
      throw err;
    }

    const id = `att_${crypto.randomBytes(10).toString('hex')}`;
    const normMime = normalizeMime(mimeType, filename);
    const safeName = sanitizeFilename(filename, normMime);
    const itemDir = dirPathFor(id);
    ensurePrivateDir(itemDir);

    const initialPath = path.join(itemDir, safeName);
    fs.writeFileSync(initialPath, buffer, { mode: 0o600 });

    const converted = await convertHeicIfNeeded(initialPath, safeName, normMime);
    const stat = fs.statSync(converted.filePath);

    const meta = {
      id,
      name: converted.filename,
      mimeType: converted.mimeType,
      size: stat.size,
      isImage: isImageMime(converted.mimeType),
      path: converted.filePath,
      createdAt: new Date().toISOString(),
    };
    writeJsonAtomic(metaPathFor(id), meta);
    return meta;
  }

  function getAttachment(id) {
    if (typeof id !== 'string' || !VALID_ID_RE.test(id)) return null;
    const mp = metaPathFor(id);
    if (!fs.existsSync(mp)) return null;
    try {
      const meta = JSON.parse(fs.readFileSync(mp, 'utf8'));
      if (!meta?.path || !fs.existsSync(meta.path)) return null;
      // Ensure stored path remains inside attachmentsDir
      const rel = path.relative(attachmentsDir, path.resolve(meta.path));
      if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
      return meta;
    } catch {
      return null;
    }
  }

  function resolveAttachments(input) {
    if (!Array.isArray(input) || input.length === 0) return [];
    const seen = new Set();
    const out = [];
    for (const item of input) {
      if (out.length >= MAX_ATTACHMENTS_PER_MESSAGE) break;
      const id = typeof item === 'string' ? item : item?.id;
      if (!id || seen.has(id)) continue;
      const meta = getAttachment(id);
      if (meta) {
        seen.add(id);
        out.push(meta);
      }
    }
    return out;
  }

  function deleteAttachment(id) {
    if (typeof id !== 'string' || !VALID_ID_RE.test(id)) return false;
    let deleted = false;
    try {
      if (fs.existsSync(metaPathFor(id))) {
        fs.unlinkSync(metaPathFor(id));
        deleted = true;
      }
    } catch {
      // Ignore
    }
    try {
      if (fs.existsSync(dirPathFor(id))) {
        fs.rmSync(dirPathFor(id), { recursive: true, force: true });
        deleted = true;
      }
    } catch {
      // Ignore
    }
    return deleted;
  }

  return {
    attachmentsDir,
    saveAttachment,
    getAttachment,
    resolveAttachments,
    deleteAttachment,
  };
}
