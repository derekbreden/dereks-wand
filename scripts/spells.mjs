#!/usr/bin/env node
// Mac only. Read each order once, even when it also appears in the transcript.
// No server, updates to orders, draft access, or submission of messages.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { sanitizeHumanUserText } from '../server/engines/user-text.mjs';
import { digest, textForEngine } from '../server/orders.mjs';
import { readRecord, usesWord } from '../server/spell-record.mjs';
import { interruptedOrders, rawTurns } from './order-sources.mjs';
import { queueTimes, queuedAt } from './queued-time.mjs';
import { connectReadings } from './reading-paths.mjs';

const defaultReviews = JSON.parse(fs.readFileSync(process.env.THINK_SPELL_READINGS || new URL('../docs/spell-readings.json', import.meta.url)));
const stamp = at => new Date(at).toLocaleString('sv-SE');

export function collect({ state = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local/state/think'),
  index = process.env.THINK_TRANSCRIPT_INDEX || path.join(os.homedir(), '.local/share/transcript-index/index.db'),
  reviews = defaultReviews, before = Infinity, room = '' } = {}) {
  const orders = new DatabaseSync(path.join(state, 'orders.sqlite'), { readOnly: true });
  let db;
  try {
    db = new DatabaseSync(index, { readOnly: true });
    const turns = db.prepare("SELECT seq, timestamp, text FROM turns WHERE session_key=? AND +role='user' " +
      "AND origin IN ('human','cli_input','queue_op','attachment') ORDER BY seq");
    const rooms = new Map();
    function history(key) {
      if (!rooms.has(key)) {
        let rows = turns.all(key);
        if (!rows.length && key.startsWith('raw:'))
          rows = rawTurns(state, key.slice(4)).filter(t => t.role === 'user');
        rooms.set(key, rows.map(t => ({
          ...t, clean: t.local ? t.text : sanitizeHumanUserText(t.text), at: Date.parse(t.timestamp),
        })));
      }
      return rooms.get(key);
    }
    const rows = [];
    const queues = queueTimes(state);
    const interrupted = interruptedOrders(orders);
    const casts = orders.prepare('SELECT c.*, f.cast IS NOT NULL AS failed FROM casts c ' +
      'LEFT JOIN failed_starts f ON f.cast=c.id ORDER BY c.id').all();
    for (const c of casts) {
      const meta = JSON.parse(c.metadata);
      const key = meta.castID || 'cast-' + c.id;
      const source = c.session ? c.engine + ':' + c.session : null;
      const saved = interrupted(c, meta);
      const match = source && !c.failed && history(source).find(t => !t.used &&
        (!t.clientId || t.clientId === meta.castID) &&
        !(t.local && saved && !saved.stopped) &&
        (digest(t.clean) === c.wire || digest(t.text) === c.wire));
      if (match) match.used = true;
      // An unsent attempt may retain the complete original. Delivery is a
      // separate fact from the original wording.
      const original = c.prompt || (saved?.text ?? (c.wire === digest('') ? '' :
        [match?.clean, match?.text].find(s => s && digest(s) === c.wire)));
      const verified = original != null && digest(textForEngine(original, meta)) === c.wire;
      const queued = queuedAt(queues, c, meta.castID);
      rows.push({ at: queued ?? c.created, number: c.id, engine: c.engine, room: source, run: c.run,
        ...(queued && { queuedAt: queued, recordedAt: c.created }),
        ...(saved && (saved.stopped ? { stopped: true } : { interrupted: true })),
        ...(match && !match.local && Number.isFinite(match.at) && { transcriptAt: match.at }),
        key, cast: meta.castID, turn: match?.seq, failed: Boolean(c.failed),
        ...(verified ? { text: original, quotes: meta.quotes, spans: meta.spans } : { missing: true }) });
    }
    for (const r of reviews.earlier ?? []) {
      const messages = history(r.room);
      const options = messages.filter(t => r.fingerprint ? digest(t.clean) === r.fingerprint :
        r.starts && t.clean.startsWith(r.starts));
      const t = options.find(t => t.seq === r.turn) ?? (options.length === 1 && options[0]);
      if (!t || t.used) {
        // A missing archive or a changed text cannot lend its reading to a
        // different turn. Keep searching the sources that can be checked.
        rows.push({ key: r.room + '#' + r.turn, room: r.room, turn: r.turn, engine: r.room.split(':')[0],
          at: r.at, missing: true, why: 'Check the original source for “' + r.starts + '”.' });
        continue;
      }
      t.used = true;
      rows.push({ key: r.room + '#' + t.seq, at: t.at, room: r.room, turn: t.seq,
        engine: r.room.split(':')[0], text: t.clean, review: r });
    }
    // An explicitly requested room can also supply older, unmarked context.
    // Do not silently add all indexed user rows (including automation tests).
    if (room) {
      const real = db.prepare('SELECT session_key FROM sessions WHERE session_key=? AND is_subagent=0').get(room);
      if (!real && !rows.some(r => r.room === room)) throw Error('No main room ' + room);
      if (real) history(room);
    }
    for (const [key, messages] of rooms) {
      for (const t of messages) {
        if (t.used || !t.clean || (room !== key && t.clean !== '\x60')) continue;
        rows.push({ key: key + '#' + t.seq, room: key, engine: key.split(':')[0], turn: t.seq,
          at: t.at, text: t.clean, external: true });
      }
    }
    return connectReadings(readRecord(rows, reviews, before), reviews.together)
      .filter(r => !room || room === r.room);
  } finally { db?.close(); orders.close(); }
}

function main() {
  const { values: v } = parseArgs({ options: { all: { type: 'boolean' }, json: { type: 'boolean' },
    room: { type: 'string' }, find: { type: 'string' }, word: { type: 'string' }, before: { type: 'string' },
    page: { type: 'boolean' }, together: { type: 'string' } } });
  if (v.together) {
    if (v.room || v.word || v.find || v.page) throw Error('Use --together NAME alone, with --json or with --before.');
    if (!Object.hasOwn(defaultReviews.together, v.together)) throw Error('Unknown path. Choose ' + Object.keys(defaultReviews.together).join(', '));
    v.all = true;
  }
  const before = v.before ? Date.parse(v.before) : Infinity;
  if (Number.isNaN(before)) throw Error('Use a date and time, including the time zone.');
  const record = collect({ room: v.room, before });
  const missing = record.filter(r => r.missing);
  if (missing.length) console.error('Originals unavailable for ' + missing.map(r => r.key).join(', '));
  if (v.page) {
    if (v.room || v.find || v.word || v.all || v.json) throw Error('Use --page by itself or with --before.');
    return import('./spell-page.mjs').then(m => console.log(m.writePage(record)));
  }
  const selected = record.filter(row => (v.all || row.kind === 'spell') &&
    (!v.together || row.together?.some(path => path.id === v.together)) &&
    (!v.word || usesWord(row, v.word)) &&
    (!v.find || (v.all ? [row] : row.parts.filter(p => p.kind === 'spell'))
      .some(p => p.text?.toLowerCase().includes(v.find.toLowerCase()))));
  if (v.json) {
    return console.log(JSON.stringify(v.all ? selected : selected.map(({ text, parts, ...row }) =>
      ({ ...row, parts: parts.filter(p => p.kind === 'spell') }))));
  }
  if (v.together) console.log(selected.length ? defaultReviews.together[v.together].why : 'The full path is unavailable in this selection.');
  const paths = new Map();
  for (const r of selected) {
    console.log('\n' + stamp(r.at) + (r.queuedAt ? ' queued' : '') + (r.number ? '  Cast ' + r.number : '') +
      '  ' + (r.room || r.engine) + (r.turn ? ' #' + r.turn : '') + (r.failed ? '  NOT DELIVERED' : r.interrupted ? '  INTERRUPTED' : r.stopped ? '  STOPPED' : '') + '  ' + r.kind);
    if (r.transcriptAt && (r.queuedAt || Math.abs(r.transcriptAt - r.at) >= 60000))
      console.log('  Transcript time  ' + stamp(r.transcriptAt));
    for (const p of r.parts) if (v.all || p.kind === 'spell') {
      console.log('  ' + p.kind + '    ' + p.text.replaceAll('\n', '\n           '));
      if (p.why) console.log('    ' + p.why);
    }
    if (r.why) console.log('  ' + r.why);
    for (const field of ['follows', 'correctedBy', 'escapedBy']) if (r[field]) console.log('  ' + field, r[field]);
    for (const {label,key} of r.returns ?? []) console.log('  ' + label, key);
    for (const path of r.together ?? []) paths.set(path.id, path);
  }
  for (const path of paths.values()) {
    if (path.id !== v.together) console.log('  --together ' + path.id + '    ' + path.title);
  }
  console.error(selected.length + ' of ' + record.length + ' records. Local time. Use --all for context and check the original exchange.');
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
