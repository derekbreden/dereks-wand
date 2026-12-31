// Where a link in a reply goes when it is tapped on a phone.
//
// On the Mac a reply can point at a file, a line in it, a page on localhost or
// another room. None of those open from anywhere else as written. A link that
// could go nowhere comes back as null, and glass.mjs shows its words alone.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const UUID = '[\\da-f]{8}-(?:[\\da-f]{4}-){3}[\\da-f]{12}';
const ONLY_UUID = new RegExp(`^${UUID}$`, 'i');
const LOCAL_HOST = /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::(\d+))?(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i;
const PICTURE = /\.(?:png|jpe?g|gif|webp|heic|svg|avif|bmp|tiff?)$/i;
const PAGE = /\.html?$/i;

export const roomLink = (engine, id) => (ONLY_UUID.test(String(id || '')) ? `/room/${engine}/${id}` : null);

function decoded(text) {
  try { return decodeURIComponent(text); } catch { return text; }
}

const isThere = (file) => { try { fs.statSync(file); return true; } catch { return false; } };

/** A conversation's own log is that conversation. */
function roomOfLog(file) {
  const id = new RegExp(UUID, 'gi');
  if (/\/\.gemini\/antigravity(?:-cli)?\/brain\//.test(file) && file.includes('/.system_generated/')) {
    return roomLink('antigravity', file.match(id)?.[0]);
  }
  if (/\/\.claude\/projects\/[^/]+\/[^/]+\.jsonl$/.test(file)) return roomLink('claude', path.basename(file, '.jsonl'));
  if (/\/\.codex\/(?:archived_)?sessions\/.*\.jsonl$/.test(file)) return roomLink('codex', file.match(id)?.at(-1));
  return null;
}

// Claude's app names a room by its own record, which holds the id of the log.
const desktopRooms = new Map();
function claudeRoom(local, home) {
  if (desktopRooms.has(local)) return desktopRooms.get(local);
  let id = null;
  const root = path.join(home, 'Library', 'Application Support', 'Claude', 'claude-code-sessions');
  try {
    for (const account of fs.readdirSync(root)) {
      const place = path.join(root, account);
      if (!fs.statSync(place).isDirectory()) continue;
      for (const org of fs.readdirSync(place)) {
        const file = path.join(place, org, `${local}.json`);
        if (isThere(file)) id = JSON.parse(fs.readFileSync(file, 'utf8')).cliSessionId || id;
      }
    }
  } catch { /* the app may not be here */ }
  desktopRooms.set(local, id);
  return id;
}

/**
 * localFiles  from local-files.mjs: `mounts` and `urlFor(file, { line, query, hash })`
 * cwd         the folder the room works in, for relative links
 */
export function createLinks({ localFiles, cwd = '', engine = '', sessionId = '', publicUrl = '', port = 4788, home = os.homedir() } = {}) {
  const mounts = localFiles?.mounts || {};
  const bases = [
    cwd,
    engine === 'antigravity' && sessionId && mounts.brain && path.join(mounts.brain, sessionId),
    engine === 'antigravity' && sessionId && mounts['brain-cli'] && path.join(mounts['brain-cli'], sessionId),
    mounts.dev,
  ].filter(Boolean);
  const seen = new Map();
  let missed = 0;

  function opened(file, extra = {}) {
    const room = roomOfLog(file);
    if (room) return { url: room, kind: 'room' };
    const url = localFiles?.urlFor?.(file, extra);
    if (!url) return null;
    return { url, file, kind: PICTURE.test(file) ? 'picture' : PAGE.test(file) || !path.extname(file) ? 'page' : 'file' };
  }

  // `plan.md:42`, `plan.md#L42-L60`, `page.html?view=jump#third` or a plain path.
  function find(text, places) {
    for (const written of new Set([text, decoded(text)])) {
      const shapes = [[written, {}]];
      const line = /^(.*?)(?::(\d+)(?:[-–:]\d+)*|#L(\d+)(?:[-–:]?L?\d+)*)$/.exec(written);
      if (line) shapes.push([line[1], { line: Number(line[2] || line[3]) }]);
      const parts = /^([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(written);
      if (parts && (parts[2] || parts[3])) shapes.push([parts[1], { query: parts[2], hash: parts[3] }]);
      for (const [name, extra] of shapes) {
        if (!name) continue;
        for (const place of places) {
          const file = path.resolve(place, name);
          if (isThere(file)) return opened(file, extra);
        }
      }
    }
    return null;
  }

  function onServer(route, query = '', hash = '') {
    const [, mount, rest] = /^\/(?:api\/local\/)?([\w-]+)(\/.*)?$/.exec(route || '') || [];
    if (!mount || !mounts[mount]) return null;
    const file = path.join(mounts[mount], decoded(rest || '/'));
    return isThere(file) ? opened(file, { query, hash }) : null;
  }

  function resolve(target) {
    const text = String(target || '').trim().replace(/&amp;/g, '&');
    if (!text) return null;
    const known = seen.get(text);
    // A file he is being told about may be written a moment later.
    const found = known && (known.found || Date.now() - known.at < 5000) ? known.found : look(text);
    if (!found) missed += 1;
    if (found !== known?.found || !known) seen.set(text, { found, at: Date.now() });
    return found;
  }

  function look(text) {
    const host = LOCAL_HOST.exec(text);
    if (host) {
      const [, onPort, route = '/', query, hash] = host;
      if (Number(onPort) === 4777) return onServer(route, query, hash);
      if (Number(onPort) !== Number(port)) return null;
      if (route.startsWith('/api/local/')) return onServer(route, query, hash);
      return publicUrl ? { url: `${publicUrl}${route}${query || ''}${hash || ''}`, kind: 'web' } : null;
    }
    if (/^https?:\/\/[^\s/]+\.?[^\s/]*/i.test(text)) {
      const picture = PICTURE.test(text.split(/[?#]/)[0]);
      return { url: text.replace(/ /g, '%20').replace(/\((?![^()]*\))/g, '%28').replace(/(?<!\([^()]*)\)/g, '%29'), kind: picture ? 'picture' : 'web' };
    }
    if (/^file:\/\//i.test(text)) return find(text.replace(/^file:\/\/(?:localhost)?/i, ''), ['/']);
    if (/^(?:vscode|cursor|windsurf)(?:-insiders)?:\/\/file/i.test(text)) return find(text.replace(/^[\w-]+:\/\/file/i, ''), ['/']);
    let m = new RegExp(`^(?:conversation|antigravity):/+(?:conversation/)?(${UUID})`, 'i').exec(text);
    if (m) return { url: roomLink('antigravity', m[1]), kind: 'room' };
    m = new RegExp(`^codex:/+(?:threads?|local)/(${UUID})`, 'i').exec(text);
    if (m) return { url: roomLink('codex', m[1]), kind: 'room' };
    m = new RegExp(`^(?:think:/)?/room/(antigravity|claude|codex|raw)/([\\w-]+)$`, 'i').exec(text);
    if (m) return { url: `/room/${m[1]}/${m[2]}`, kind: 'room' };
    m = new RegExp(`^#?(local_${UUID})$`, 'i').exec(text);
    if (m) {
      const url = roomLink('claude', claudeRoom(m[1], home));
      return url && { url, kind: 'room' };
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^/:]+\.\w{1,8}:\d/.test(text)) return null;
    if (text.startsWith('#')) return null;
    if (/^\/api\/(?:attachments|local)\//.test(text)) return text.startsWith('/api/local/') && !text.startsWith('/api/local/shown/')
      ? onServer(...(/^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(text)).slice(1)) : { url: text };
    if (text.startsWith('~/')) return find(text.slice(2), [home]);
    if (text.startsWith('/')) {
      const [, route, query, hash] = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(text);
      return find(text, ['/']) || onServer(route, query, hash);
    }
    return find(text, bases);
  }

  /** A path written as code, when it is a file he can open. */
  function file(text) {
    const found = resolve(text);
    if (!found || (found.kind === 'page' && !PAGE.test(found.file || ''))) return null;
    return { ...found, shown: text.replace(/^file:\/\//i, '').replace(`${home}/`, '~/') };
  }

  return { resolve, file, room: roomLink, missed: () => missed };
}
