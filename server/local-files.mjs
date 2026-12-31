import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { dressPage } from '../public/think-client.js';
import { canOpen } from './attachments.mjs';
import { applySecurityHeaders } from './auth.mjs';
import { nameOf } from './engines/glass.mjs';
import { canShow, closedPage, isReadable, readablePage } from './readable.mjs';

const BLOCKED_SEGMENTS = new Set([
  '.git',
  '.ssh',
  '.gnupg',
  '.aws',
  '.kube',
  '.system_generated',
]);

const BLOCKED_NAMES = new Set([
  '.env',
  '.netrc',
  '.npmrc',
  '.pypirc',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
]);

const BLOCKED_NAME_PREFIXES = [
  '.env.',
  'id_rsa.',
  'id_ed25519.',
  'id_ecdsa.',
  'id_dsa.',
];

const BLOCKED_SUFFIXES = [
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
];

const MIME_TYPES = {
  '.pdf': 'application/pdf',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.yaml': 'text/plain; charset=utf-8',
  '.yml': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.heic': 'image/heic',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.stl': 'model/stl',
  '.3mf': 'model/3mf',
};

// What a reply may show from outside the four folders, one file at a time.
const SHOWABLE = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.svg', '.html', '.htm', '.pdf', '.md', '.markdown',
  '.txt', '.csv', '.tsv', '.mp4', '.mov', '.webm', '.mp3', '.m4a', '.wav', '.ogg', '.glb', '.gltf', '.stl',
  '.3mf', '.step', '.stp', '.docx', '.xlsx', '.pptx', '.pages', '.numbers', '.key',
]);
// What a page shown that way may load from beside itself.
const PAGE_PARTS = new Set([...SHOWABLE, '.css', '.js', '.mjs', '.json', '.woff', '.woff2', '.ttf', '.otf', '.wasm', '.ico']);

function isBlockedName(name) {
  const low = String(name || '').toLowerCase();
  if (BLOCKED_SEGMENTS.has(low) || BLOCKED_NAMES.has(low)) return true;
  if (BLOCKED_NAME_PREFIXES.some((prefix) => low.startsWith(prefix))) return true;
  if (BLOCKED_SUFFIXES.some((suffix) => low.endsWith(suffix))) return true;
  return false;
}

function hasBlockedSegment(segments) {
  return segments.some((seg) => seg && isBlockedName(seg));
}

function isWithinRoot(realTarget, realRoot) {
  const rel = path.relative(realRoot, realTarget);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function guessContentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function parseSingleByteRange(rangeHeader, totalSize) {
  if (typeof rangeHeader !== 'string') return null;
  const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!match) return { invalid: true };
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return { invalid: true };
  if (totalSize === 0) return { invalid: true };

  let start;
  let end;
  if (!startStr) {
    const suffixLen = Number(endStr);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffixLen);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    end = endStr ? Number(endStr) : totalSize - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end)) return { invalid: true };
    if (start < 0 || start >= totalSize) return { invalid: true };
    end = Math.min(end, totalSize - 1);
    if (end < start) return { invalid: true };
  }
  return { invalid: false, start, end };
}

// Older work is kept in iCloud, off the disk, with a link in its place. Reading such a
// file in the usual way would hold up everything else here until it has come down.
const KEPT = path.join(os.homedir(), 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'Agent transcripts');
const BRCTL = '/usr/bin/brctl';
const isAway = (stat) => stat.size > 0 && stat.blocks === 0;
const borrowed = new Map(); // file → the timer that sends it back

async function bringBack(file, patience) {
  execFile(BRCTL, ['download', file], () => {});
  for (const until = Date.now() + patience; Date.now() < until;) {
    await new Promise((go) => { setTimeout(go, 200); });
    const stat = await fs.promises.stat(file);
    if (isAway(stat)) continue;
    borrowed.set(file, null);
    return stat;
  }
  return null;
}

/** The disk is what this Mac runs short of, so a file goes back once he is done with it. */
function returnLater(file) {
  if (!borrowed.has(file)) return;
  clearTimeout(borrowed.get(file));
  borrowed.set(file, setTimeout(() => {
    borrowed.delete(file);
    execFile(BRCTL, ['evict', file], () => {});
  }, 10 * 60_000).unref());
}

// A page from outside the four folders could have come from anyone. It runs, and
// opens links, but it is a stranger to this server: it can't read a room or send an order.
const WALLED = new Set(['.html', '.htm', '.svg', '.xml']);
const WALL = 'sandbox allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox';
// A walled page has no storage, and asking for it would stop the page's own script.
const STORAGE = `<script>for (const name of ['localStorage', 'sessionStorage']) {
  const kept = new Map();
  Object.defineProperty(window, name, { configurable: true, value: {
    getItem: (key) => kept.get(String(key)) ?? null, setItem: (key, value) => { kept.set(String(key), String(value)); },
    removeItem: (key) => { kept.delete(String(key)); }, clear: () => kept.clear(),
    key: (i) => [...kept.keys()][i] ?? null, get length() { return kept.size; },
  } });
}</script>`;

function sendLocalError(res, status, message) {
  applySecurityHeaders(res, { noStore: true });
  res.setHeader('Cache-Control', 'private, no-store');
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(message);
}

/**
 * Authenticated read-only handler for /api/local/{dev,brain,brain-cli,codex}/<path>.
 * Mirrors local-url's mount layout and security restrictions over Think's fail-closed auth.
 *
 * A file anywhere else opens only at an address this server signed because a
 * reply pointed at it: /api/local/shown/<signature and path>/<name>.
 */
export function createLocalFilesHandler({
  rootDir = null,
  devRoot = rootDir || process.env.THINK_ROOT_DIR || path.join(os.homedir(), 'Developer'),
  brainRoot = path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
  brainCliRoot = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
  codexRoot = path.join(os.homedir(), '.codex', 'visualizations'),
  keptRoot = KEPT,
  mounts = null,
  stateDir = null,
  linksFor = null,
  patience = 45_000,
} = {}) {
  const mountTable = {
    dev: path.resolve(devRoot),
    brain: path.resolve(brainRoot),
    'brain-cli': path.resolve(brainCliRoot),
    codex: path.resolve(codexRoot),
    ...(mounts
      ? Object.fromEntries(Object.entries(mounts).map(([k, v]) => [k, path.resolve(v)]))
      : {}),
  };

  const kept = {
    brain: path.join(keptRoot, 'antigravity', 'brain'),
    codex: path.join(keptRoot, 'codex', 'visualizations'),
  };

  const realRoots = new Map();
  function realRootOf(root) {
    const known = realRoots.get(root);
    if (known && Date.now() - known.at < 30_000) return known.real;
    let real = null;
    try { real = fs.realpathSync(root); } catch { /* not on this Mac */ }
    realRoots.set(root, { real, at: Date.now() });
    return real;
  }

  /** The folder a mount's file really sits in: the mount itself, or where its older work is kept. */
  function holding(mount, real) {
    return [mountTable[mount], kept[mount]]
      .map((root) => root && realRootOf(root))
      .find((root) => root && isWithinRoot(real, root)) || null;
  }

  let key = null;
  function signingKey() {
    if (key) return key;
    const file = stateDir && path.join(stateDir, 'shown.key');
    try {
      key = file && fs.readFileSync(file);
    } catch { /* the first file shown makes it */ }
    if (!key || key.length < 32) {
      key = crypto.randomBytes(32);
      if (file) {
        fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, key, { mode: 0o600 });
      }
    }
    return key;
  }

  const seal = (encoded) => crypto.createHmac('sha256', signingKey()).update(encoded).digest('base64url').slice(0, 27);

  function unsealed(token) {
    const [mark, encoded] = String(token).split('.');
    if (!mark || !encoded) return null;
    const good = Buffer.from(seal(encoded));
    const given = Buffer.from(mark);
    if (good.length !== given.length || !crypto.timingSafeEqual(good, given)) return null;
    return Buffer.from(encoded, 'base64url').toString('utf8');
  }

  const encoded = (segment) => encodeURIComponent(segment).replace(/[()'*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

  /** The address a phone can open a file at, or null when it can't or mustn't. */
  function urlFor(file, { line = 0, query = '', hash = '' } = {}) {
    let stat;
    let real;
    const abs = path.resolve(file);
    try {
      stat = fs.statSync(abs);
      real = fs.realpathSync(abs);
      if (stat.isDirectory()) {
        if (!fs.statSync(path.join(real, 'index.html')).isFile()) return null;
      } else if (!stat.isFile()) return null;
    } catch {
      return null;
    }
    const tail = line ? `?line=${line}#L${line}` : `${query || ''}${hash || ''}`;
    for (const [mount, root] of Object.entries(mountTable)) {
      const rel = path.relative(root, abs);
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      const realRoot = holding(mount, real);
      if (!realRoot) continue;
      const parts = rel.split(path.sep).filter(Boolean);
      if (hasBlockedSegment(parts) || hasBlockedSegment(path.relative(realRoot, real).split(path.sep))) return null;
      return `/api/local/${mount}/${parts.map(encoded).join('/')}${stat.isDirectory() && parts.length ? '/' : ''}${tail}`;
    }
    if (!stat.isFile() || !mayShow(real, SHOWABLE) || !canOpen(real)) return null;
    const name = Buffer.from(real).toString('base64url');
    return `/api/local/shown/${seal(name)}.${name}/${encoded(path.basename(abs))}${tail}`;
  }

  /** The file behind an address `urlFor` made, when it is one he may open. */
  function fileAt(address) {
    const [, mount, rest = ''] = /^\/api\/local\/([^/]+)\/([^?#]*)/.exec(String(address || '')) || [];
    try {
      const file = mount === 'shown' ? shownFile(rest)
        : mountTable[mount] && path.join(mountTable[mount], ...rest.split('/').filter(Boolean).map(decodeURIComponent));
      return file && urlFor(file) ? file : null;
    } catch {
      return null;
    }
  }

  // Keynote files end in `.key`, like private keys. A real one is a package or a zip.
  function mayShow(file, kinds) {
    const ext = path.extname(file).toLowerCase();
    if (!kinds.has(ext) || hasBlockedSegment(file.split(path.sep).slice(0, -1))) return false;
    if (ext !== '.key') return !isBlockedName(path.basename(file));
    try {
      if (isAway(fs.statSync(file))) return false;
      const fd = fs.openSync(file, 'r');
      try {
        const head = Buffer.alloc(4);
        fs.readSync(fd, head, 0, 4, 0);
        return head.toString('latin1') === 'PK\u0003\u0004';
      } finally { fs.closeSync(fd); }
    } catch { return false; }
  }

  function shownFile(rest) {
    const [token, ...parts] = rest.split('/');
    const file = unsealed(token);
    if (!file) return null;
    const names = parts.filter(Boolean).map((part) => decodeURIComponent(part));
    if (names.some((n) => n === '.' || n === '..' || /[\0/\\]/.test(n))) return null;
    if (names.length <= 1 && (!names[0] || names[0] === path.basename(file))) return mayShow(file, SHOWABLE) ? file : null;
    if (!/\.html?$/i.test(file)) return null;
    const folder = path.dirname(file);
    const beside = fs.realpathSync(path.join(folder, ...names));
    return isWithinRoot(beside, folder) && mayShow(beside, PAGE_PARTS) ? beside : null;
  }

  function wantsPage(req) {
    if (/[?&]raw=1(?:&|$)/.test(String(req.url || ''))) return false;
    const dest = String(req.headers?.['sec-fetch-dest'] || '');
    if (dest) return dest === 'document' || dest === 'iframe';
    return /\btext\/html\b/.test(String(req.headers?.accept || ''));
  }

  function handleRequest(req, res, pathname) {
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      sendLocalError(res, 405, 'Method Not Allowed');
      return;
    }

    const rawPath = String(req.url || pathname).split(/[?#]/, 1)[0];
    if (/(?:^|\/)(?:\.\.|%2e%2e|%2e\.|\.%2e)(?:\/|$)/i.test(rawPath)) {
      sendLocalError(res, 403, 'Forbidden path');
      return;
    }

    const rest = pathname.slice('/api/local/'.length);
    const slashIdx = rest.indexOf('/');
    if (slashIdx <= 0) {
      sendLocalError(res, 404, 'Not Found');
      return;
    }

    const mountName = rest.slice(0, slashIdx);
    const rawRel = rest.slice(slashIdx + 1);
    if (mountName === 'shown') {
      let file = null;
      let stat = null;
      try {
        file = shownFile(rawRel);
        stat = file && fs.statSync(file);
      } catch { /* it has gone */ }
      if (!stat?.isFile()) sendLocalError(res, 404, 'This file is no longer on the Mac.');
      else send(req, res, method, file, stat, WALLED.has(path.extname(file).toLowerCase()));
      return;
    }
    const mountRoot = mountTable[mountName];
    if (!mountRoot) {
      sendLocalError(res, 404, 'Unknown mount');
      return;
    }

    let decodedParts;
    try {
      decodedParts = rawRel
        .split('/')
        .filter((seg) => seg.length > 0)
        .map((seg) => decodeURIComponent(seg));
    } catch {
      sendLocalError(res, 400, 'Malformed path encoding');
      return;
    }

    if (decodedParts.length === 0) {
      sendLocalError(res, 403, 'Directory listing disabled');
      return;
    }

    for (const seg of decodedParts) {
      if (seg === '.' || seg === '..' || seg.includes('\0') || seg.includes('/') || seg.includes('\\')) {
        sendLocalError(res, 403, 'Forbidden path');
        return;
      }
    }
    if (hasBlockedSegment(decodedParts)) {
      sendLocalError(res, 403, 'Forbidden path');
      return;
    }

    let realRoot;
    try {
      realRoot = fs.realpathSync(mountRoot);
    } catch {
      sendLocalError(res, 404, 'Not Found');
      return;
    }

    const candidate = path.resolve(realRoot, ...decodedParts);
    if (!isWithinRoot(candidate, realRoot)) {
      sendLocalError(res, 403, 'Forbidden path');
      return;
    }

    let realTarget;
    let stat;
    try {
      realTarget = fs.realpathSync(candidate);
      stat = fs.statSync(realTarget);
      if (stat.isDirectory()) {
        const indexCandidate = path.join(realTarget, 'index.html');
        realTarget = fs.realpathSync(indexCandidate);
        stat = fs.statSync(realTarget);
      }
    } catch {
      sendLocalError(res, 404, 'Not Found');
      return;
    }

    if (!stat.isFile()) {
      sendLocalError(res, 404, 'Not Found');
      return;
    }

    const home = holding(mountName, realTarget);
    if (!home) {
      sendLocalError(res, 403, 'Forbidden symlink target');
      return;
    }

    const relRealSegments = path.relative(home, realTarget).split(path.sep);
    if (hasBlockedSegment(relRealSegments)) {
      sendLocalError(res, 403, 'Forbidden path');
      return;
    }

    send(req, res, method, realTarget, stat);
  }

  async function send(req, res, method, file, stat, walled = false) {
    try {
      const here = isAway(stat) ? await bringBack(file, patience) : stat;
      if (res.destroyed) return;
      if (!here) sendLocalError(res, 503, 'This is in iCloud and still on its way to the Mac. Try again in a minute.');
      else await sendFile(req, res, method, file, here, walled);
      returnLater(file);
    } catch (error) {
      console.warn('Could not send a file:', error.code || error.message);
      if (!res.headersSent) sendLocalError(res, error.code === 'ENOENT' ? 404 : 500, 'This file could not be read.');
      else res.destroy();
    }
  }

  async function sendFile(req, res, method, realTarget, stat, walled) {
    // A file can be listed and still refuse to open. Find out before promising one.
    await (await fs.promises.open(realTarget)).close();
    const totalSize = stat.size;
    const contentType = guessContentType(realTarget);
    const readable = wantsPage(req) && !canShow(realTarget) ? isReadable(realTarget, stat) : null;
    if (readable !== null) {
      const line = Number(/[?&]line=(\d{1,7})/.exec(String(req.url || ''))?.[1]) || 0;
      const page = Buffer.from(readable
        ? readablePage(realTarget, { line, links: linksFor?.(path.dirname(realTarget)) })
        : closedPage(realTarget, stat));
      applySecurityHeaders(res, { noStore: true });
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.setHeader('Cache-Control', 'private, no-store');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': page.length });
      res.end(method === 'HEAD' ? undefined : page);
      return;
    }
    // A Mac screenshot's name holds a narrow space that a plain header can't carry.
    const name = path.basename(realTarget).replace(/["\\\r\n]/g, '_');
    const safeFilename = name.replace(/[^\x20-\x7e]/g, '_');

    applySecurityHeaders(res, { noStore: true });
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"${safeFilename === name ? '' : `; filename*=UTF-8''${encodeURIComponent(name)}`}`);
    if (walled) res.setHeader('Content-Security-Policy', WALL);
    if (wantsPage(req) && contentType.startsWith('text/html') && totalSize < 2e7) {
      // Letter for letter, whatever the page was written in.
      let page = dressPage((await fs.promises.readFile(realTarget)).toString('latin1'), Buffer.from(nameOf(realTarget)).toString('latin1'));
      if (walled) page = page.replace(/^(?:\xef\xbb\xbf)?\s*(?:<!--[\s\S]*?-->\s*)*(?:<!doctype[^>]*>)?/i, (start) => start + STORAGE);
      const whole = Buffer.from(page, 'latin1');
      res.writeHead(200, { 'Content-Length': whole.length });
      res.end(method === 'HEAD' ? undefined : whole);
      return;
    }

    res.setHeader('Accept-Ranges', 'bytes');
    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const parsedRange = parseSingleByteRange(rangeHeader, totalSize);
      if (parsedRange?.invalid) {
        res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` });
        res.end();
        return;
      }
      if (parsedRange) {
        const { start, end } = parsedRange;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${totalSize}`,
          'Content-Length': end - start + 1,
        });
        if (method === 'HEAD') {
          res.end();
          return;
        }
        const stream = fs.createReadStream(realTarget, { start, end });
        stream.on('error', () => {
          if (!res.headersSent) sendLocalError(res, 500, 'Read failed');
          else res.destroy();
        });
        stream.pipe(res);
        return;
      }
    }

    res.writeHead(200, { 'Content-Length': totalSize });
    if (method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(realTarget);
    stream.on('error', () => {
      if (!res.headersSent) sendLocalError(res, 500, 'Read failed');
      else res.destroy();
    });
    stream.pipe(res);
  }

  return { handleRequest, mounts: mountTable, urlFor, fileAt };
}
