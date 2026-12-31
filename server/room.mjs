// One room as both screens draw it: every message read once, on the Mac.
// The contract is tests/fixtures/glass.json.

import path from 'node:path';

import { isImageMime, toPublicAttachment } from './attachments.mjs';
import { cleanReply, plainError, plainTool, readReply } from './engines/glass.mjs';
import { YOU_STOPPED } from './engines/user-text.mjs';

const KINDS = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.heic': 'image/heic', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.md': 'text/markdown',
  '.txt': 'text/plain', '.csv': 'text/csv', '.html': 'text/html', '.mp4': 'video/mp4', '.mov': 'video/quicktime',
  '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
};
const PICTURE_NAME = /\.(?:png|jpe?g|gif|webp|heic|svg)$/i;

/** What was on the glass and never reached the engine's own record. */
function unkept(said, kept) {
  const bare = (text) => text.replace(/\s+/g, '');
  const [whole, had] = [bare(said), bare(kept)];
  let at = had.length;
  if (!whole.startsWith(had)) {
    const end = had.slice(-80);
    const found = end.length < 20 ? -1 : whole.lastIndexOf(end);
    if (found < 0) return '';
    at = found + end.length;
  }
  let i = 0;
  for (let seen = 0; seen < at; i += 1) if (/\S/.test(said[i])) seen += 1;
  return said.slice(i).trim();
}

/** Say where a reply was cut off and why, with the words he had already seen. */
export function withEndings(messages, endings, { complete = false } = {}) {
  const out = messages.slice();
  const when = (message) => Date.parse(message.ts || '');
  for (const { started, ended, note, error, said, prompt, metadata, attachments } of endings) {
    const cast = metadata.castID?.toLowerCase();
    let from = cast ? out.findLastIndex((m) => m.castID?.toLowerCase() === cast) : -1;
    // Two identical orders can arrive within a second. Time cannot override
    // an identity or attach the first failure to the successful retry.
    if (from < 0 && !(complete && error)) from = out.findIndex((m) => m.role === 'user' &&
      !m.castID && (!prompt || m.text === prompt) && when(m) >= started - 5000 && when(m) <= ended);
    if (from < 0) {
      // Stopped so soon that the engine never wrote his order down.
      if (!prompt || (!complete && when(out.find((m) => m.ts) || {}) > started)) continue;
      const after = out.findIndex((m) => when(m) > started);
      from = after < 0 ? out.length : after;
      out.splice(from, 0, { role: 'user', text: prompt, thinking: '', ts: new Date(started).toISOString(), ...metadata, ...(attachments.length ? { attachments } : {}) });
    }
    let to = from + 1;
    while (to < out.length && (out[to].role !== 'user' || (!complete && when(out[to]) <= ended))) to += 1;
    const reply = out.slice(from + 1, to).filter((m) => m.role === 'assistant');
    const more = unkept(said, reply.map((m) => m.text || '').join(''));
    const why = { ...(note ? { note } : {}), ...(error && !reply.some((m) => m.error) ? { error } : {}) };
    const last = reply.length ? out.lastIndexOf(reply.at(-1)) : -1;
    if (more || last < 0) {
      if (last >= 0) out[last] = { ...out[last], note: undefined };
      out.splice(last < 0 ? to : last + 1, 0, { role: 'assistant', text: more, thinking: '', ts: new Date(ended).toISOString(), ...why });
    } else out[last] = { ...out[last], ...why };
  }
  return out;
}

// A spell, a table, a picture or a page of words is for him, whenever it was said.
const FOR_HIM = /^(?:\(|#{1,6} .*|\|.*\||!\[.*)$/m;

/**
 * Short notes on the way to an answer, set apart so the answer stands out.
 * Claude and Codex say which words are which. For the rest, words followed by
 * more of them before he spoke again were on the way.
 */
function withNotesApart(messages) {
  let answered = false;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const { role, text, working, ...rest } = messages[i];
    if (role === 'user') answered = false;
    if (role === 'user' || !text) continue;
    const note = answered && (working ?? true) && text.length <= 700 && !FOR_HIM.test(text);
    messages[i] = { role, text, ...rest, ...(note ? { working: true } : {}) };
    answered = true;
  }
  return messages;
}

/**
 * localFiles   the address of a file on the Mac
 * attachments  the files he sent from this app
 * folder       where an engine keeps what he uploaded, when it only gives a name
 */
export function createRoomReader({ localFiles, attachments, linksFor }) {
  // Reading a long room again is the common case. Its words don't change.
  const read = new Map();
  const remember = (key, links, make) => {
    const known = read.get(key);
    if (known && Date.now() < known.until) return known.made;
    const missed = links?.missed?.() || 0;
    const made = make();
    if (read.size > 4000) for (const old of [...read.keys()].slice(0, 1000)) read.delete(old);
    // Something it points at wasn't there. An agent may be about to write it.
    read.set(key, { made, until: (links?.missed?.() || 0) > missed ? Date.now() + 5000 : Infinity });
    return made;
  };

  function attached(file, engine, sessionId) {
    const own = /\/attachments\/(att_[a-f0-9]{16,32})\//.exec(file.path || '');
    const saved = own && attachments?.getAttachment(own[1]);
    if (saved) return toPublicAttachment(saved);
    const places = file.path ? [file.path] : engine === 'antigravity'
      ? ['brain', 'brain-cli'].filter((m) => localFiles.mounts[m]).map((m) => path.join(localFiles.mounts[m], sessionId, '.user_uploaded', file.name))
      : [];
    for (const place of places) {
      const url = localFiles.urlFor(place);
      if (!url) continue;
      const mimeType = KINDS[path.extname(place).toLowerCase()] || 'application/octet-stream';
      return { id: `file_${url}`, name: file.name, mimeType, size: 0, isImage: isImageMime(mimeType), url };
    }
    return file.kept ? picture(file.kept, file.name, engine, sessionId) : null;
  }

  // One the engine kept in its own record of the room.
  const picture = (key, name, engine, sessionId) => ({
    id: `picture_${key}`, name, mimeType: 'image/jpeg', size: 0, isImage: true,
    url: `/api/sessions/${engine}/${encodeURIComponent(sessionId)}/pictures/${key}`,
  });

  function sent(message, engine, sessionId) {
    const { files = [], pictures = [], ...rest } = message;
    if (!files.length && !pictures.length) return rest;
    const found = files.map((file) => attached(file, engine, sessionId));
    const shown = [
      ...found.filter(Boolean),
      ...pictures.map((key, i) => picture(key, pictures.length > 1 ? `Picture ${i + 1}` : 'Picture', engine, sessionId)),
    ];
    const gone = files.filter((_, i) => !found[i]);
    const badge = rest.badge || (!rest.text && !shown.length && gone.length
      ? `${gone.every((f) => PICTURE_NAME.test(f.name)) ? (gone.length > 1 ? `${gone.length} pictures` : 'A picture') : gone[0].name}, no longer on the Mac` : '');
    return { ...rest, ...(badge ? { badge } : {}), ...(shown.length ? { attachments: shown } : {}) };
  }

  /** Messages as an engine reads them from disk, made ready to draw. */
  function clear(messages, { engine, sessionId, cwd }) {
    const links = linksFor({ engine, sessionId, cwd });
    const place = `${engine}\n${sessionId}\n${cwd || ''}\n`;
    const out = [];
    let doing = null; // what was done before the next words

    const settle = () => {
      if (doing) out.push(doing);
      doing = null;
    };
    for (const message of messages) {
      if (message.role === 'user') {
        const shown = message.attachments ? message : sent(message, engine, sessionId);
        if (!shown.text && !shown.badge && !shown.attachments?.length) continue;
        settle();
        // Said under the reply he stopped, the way it is said live.
        if (shown.badge === YOU_STOPPED) {
          if (out.at(-1)?.role === 'assistant') out[out.length - 1] = { ...out.at(-1), note: YOU_STOPPED };
          else out.push({ role: 'assistant', text: '', thinking: '', ts: shown.ts || '', note: YOU_STOPPED });
          continue;
        }
        out.push(shown);
        continue;
      }
      const { text, activities } = remember(`${place}${message.text || ''}`, links, () => readReply(message.text || '', { links }));
      const thinking = message.thinking ? remember(`${place}\n${message.thinking}`, links, () => cleanReply(message.thinking, { links })) : '';
      const tools = [...(message.tools || []).map(plainTool), ...activities.map((a) => ({ ...a, state: 'done' }))];
      const error = message.error ? plainError(message.error, engine) : '';
      if (!text && !thinking && !tools.length && !error && !message.note) continue;
      if (error && !text && !doing && out.at(-1)?.error === error) continue;
      const next = {
        ...message,
        text,
        thinking: [doing?.thinking, thinking].filter(Boolean).join('\n\n'),
        ts: message.ts || doing?.ts || '',
      };
      const all = [...(doing?.tools || []), ...tools];
      if (all.length) next.tools = all;
      else delete next.tools;
      if (error) next.error = error;
      doing = null;
      if (text || error || message.note) out.push(next);
      else doing = next;
    }
    settle();
    return withNotesApart(out);
  }

  return { clear };
}
