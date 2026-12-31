#!/usr/bin/env node
// Private, Mac-only. Generate leads, never a read receipt. No network calls.
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodeEvent } from '../server/attention.mjs';
import { cleanReply } from '../server/engines/glass.mjs';
import { readUserMessage, YOU_STOPPED } from '../server/engines/user-text.mjs';
import { receiptGaps } from './accepted.mjs';
import { rawTurns } from './order-sources.mjs';
import { queueTimes, queuedAt } from './queued-time.mjs';

const tidy = s => (s || '').replace(/\r\n?/g, '\n').trim();
const plain = s => tidy(s).replace(/!?\[([^\]]+)]\([^)]+\)/g, '$1')
  .replace(/[*_\x60]/g, '').replace(/^>\s*/gm, '').replace(/\s+/gu, ' ').trim();
const digest = text => createHash('sha256').update(tidy(text)).digest('hex');
const at = t => new Date(t).toLocaleString('sv-SE');
const time = iso => Date.parse(iso);
const peek = (s, n = 140) => plain(s).slice(0, n);
const keyOf = row => row.engine + ':' + row.session;
const includes = (s, needle) => s.toLowerCase().includes(needle.toLowerCase());
const busy = status => ['starting','queued','running'].includes(status);
function excerpt(text, find) {
  const start = find ? Math.max(0, text.toLowerCase().indexOf(find.toLowerCase()) - 45) : 0;
  return (start ? '…' : '') + text.slice(start, start + 140).replace(/\s+/gu, ' ').trim();
}

function read(file, fn, fallback) {
  if (!fs.existsSync(file)) return fallback;
  function query(name) {
    const db = new DatabaseSync(name, { readOnly: true });
    try { db.exec('PRAGMA busy_timeout=3000'); return fn(db); }
    finally { db.close(); }
  }
  try { return query(file); }
  catch (error) {
    if (error.errcode !== 14 || fs.existsSync(file + '-wal') || fs.existsSync(file + '-shm')) throw error;
    return query(pathToFileURL(file).href + '?immutable=1');
  }
}

export function eventsIn(stateDir, { since, room = '', kind = '', limit = 200, app = '', find = '' }) {
  return read(path.join(stateDir, 'attention.sqlite'), db => {
    const stmt = db.prepare(
      "SELECT * FROM events WHERE at>=? AND (?='' OR session=?) AND (?='' OR kind=?) AND (?='' OR app=?) " +
      "ORDER BY at DESC,seq DESC");
    const matches = [];
    for (const row of stmt.iterate(since, room, room, kind, kind, app, app)) {
      const event = decodeEvent(row);
      if (find && !includes(JSON.stringify(event), find)) continue;
      matches.push(event);
      if (matches.length === limit) break;
    }
    return matches;
  }, []);
}

export function ordersIn(stateDir, since) {
  return read(path.join(stateDir, 'orders.sqlite'), db => {
    // A failed reply to a quote, an order rejected at startup and an
    // interrupted run leave different records. Old stores lack newer tables.
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t => t.name));
    const fields = ['c.*'], joins = [];
    function add(table, on, columns) {
      if (!tables.has(table)) return;
      fields.push(columns);
      joins.push('LEFT JOIN ' + table + ' ON ' + on);
    }
    add('results', 'results.run=c.run', 'results.status AS result');
    add('failed_starts', 'failed_starts.cast=c.id', 'failed_starts.cast AS failed,failed_starts.queue AS pending');
    add('endings', 'endings.run=c.run', 'endings.note,endings.error,endings.prompt AS opening');
    add('ending_queues', 'ending_queues.run=c.run', 'ending_queues.queue AS waiting');
    const casts = db.prepare('SELECT ' + fields.join(',') + ' FROM casts c ' + joins.join(' ') +
      ' WHERE c.created>=? ORDER BY c.id').all(since);
    const quotes = [], queues = queueTimes(stateDir);
    for (const c of casts) {
      const meta = JSON.parse(c.metadata);
      c.castID = meta.castID;
      const queued = queuedAt(queues, c, c.castID);
      if (queued) c.queuedAt = queued;
      for (const q of meta.quotes || []) {
        if (q.sourceRole === 'user' || !q.excerpt || !q.sourceSessionID) continue;
        quotes.push({ engine: q.sourceEngine, session: q.sourceSessionID, kind: 'quote', message: q.sourceMessageID,
          text: q.excerpt, at: q.createdAt || queued || c.created, cast: c.id, sent: queued || c.created, detail: {} });
      }
    }
    return { casts, quotes };
  }, { casts: [], quotes: [] });
}

// A plain order can be stored as a fingerprint alone. Use each provider
// occurrence once, in its own room. A refused repeat never had a turn.
export function matchOrders(casts, rows, runs) {
  const sources = new Set(casts.filter(c => c.session).map(keyOf));
  const byOrder = new Map(), matched = new Map(), used = new Set();
  const stopped = new Set(runs.filter(r => r.note === YOU_STOPPED).map(r => r.runId));
  for (const r of rows) {
    if (r.role !== 'user' || !sources.has(r.session_key)) continue;
    const clean = readUserMessage(r.text).text;
    for (const wire of new Set([digest(r.text), ...(clean ? [digest(clean)] : [])])) {
      const key = r.session_key + ':' + wire;
      if (!byOrder.has(key)) byOrder.set(key, []);
      byOrder.get(key).push(r);
    }
  }
  const possible = c => {
    if (c.failed || !c.session || (c.engine === 'raw' && c.error)) return [];
    const turns = byOrder.get(keyOf(c) + ':' + c.wire) || [];
    return c.engine === 'raw' ? turns.filter(r => !r.clientId || r.clientId === c.castID) : turns;
  };
  const count = new Map();
  for (const c of casts) {
    for (const r of possible(c)) count.set(r, (count.get(r) || 0) + 1);
  }
  for (const c of casts) {
    const turns = possible(c);
    const turn = turns.find(r => !used.has(r));
    if (!turn) continue;
    used.add(turn);
    matched.set(c.id, turn);
    // Name an order from the transcript only when it is unique both ways.
    if (turns.length === 1 && count.get(turn) === 1) {
      turn.cast = c.id;
      turn.sentAt = c.queuedAt ?? c.created;
    }
    if (stopped.has(c.run) || c.note === YOU_STOPPED) turn.stopped = true;
  }
  return matched;
}

// A second message can add to the first before an answer starts. Keep both.
// A last message with no reply has no passage to rank, so keep it separately.
export function returnsIn(rows) {
  const last = new Map(), returns = [], human = [], tails = [];
  for (const r of rows) {
    const k = r.session_key;
    if (r.role === 'user') {
      human.push(r);
      const old = last.get(k);
      if (old?.answer) returns.push({ ...old, next: r });
      if (old && !old.answer && !old.request.stopped) {
        old.requests.push(r);
        old.request = r;
      } else {
        if (old && !old.answer) tails.push(...old.requests);
        last.set(k, { request: r, requests: [r] });
      }
    } else if (r.text.trim() && !r.text.startsWith('::browser-complete') &&
        (!r.text.includes('codex-annotation') || cleanReply(r.text).trim())) {
      const old = last.get(k) || { requests: [] };
      old.answer = r;
      last.set(k, old);
    }
  }
  for (const old of last.values()) {
    if (old.answer) returns.push(old);
    else tails.push(...old.requests);
  }
  return { human, tails, returns: returns.sort((a, b) => time(b.answer.timestamp) - time(a.answer.timestamp)) };
}

function linkKey(raw) {
  if (!raw) return '';
  try {
    const url = new URL(/^(https?:\/\/|\/)/i.test(raw) ? raw : 'https://' + raw, 'https://local.invalid');
    const full = url.pathname + url.hash;
    if (/^\/api\/local\//.test(url.pathname)) return full.slice('/api/local'.length);
    if (url.hostname === 'local.invalid' || (['localhost','127.0.0.1'].includes(url.hostname) && url.port === '4777')) return full;
    return url.pathname === '/' ? '' : url.host + full;
  } catch { return ''; }
}

function sameLink(s, raw) {
  const key = linkKey(raw);
  if (!key) return '';
  const links = [...s.matchAll(/\]\(([^)\s]+)\)/g)].map(m => linkKey(m[1]));
  if (links.includes(key)) return 'exact';
  if (!key.includes('#') && links.some(link => link.split('#')[0] === key)) return 'page';
  return '';
}

// Evidence belongs only to the quoted words or the specific destination.
// A first line visible in a long block identifies the block, not its siblings.
export function inspectPassage(answer, part, evidence, words) {
  const line = plain(part);
  const hits = [];
  const when = time(answer.timestamp);
  for (const e of evidence) {
    if (e.at < when) continue;
    if (e.detail?.role === 'user') continue;
    const link = e.kind === 'open' && sameLink(part, e.target);
    if (link) {
      const kind = link === 'page' ? 'page opened, section unknown' :
        keyOf(e) === answer.session_key ? 'link tapped' : 'destination opened elsewhere';
      hits.push({ kind, at: at(e.at), target: e.target });
      continue;
    }
    if (keyOf(e) !== answer.session_key) continue;
    if (answer.message && e.message && !e.message.startsWith('stream') && answer.message !== e.message) continue;
    const quote = plain(e.text);
    if (e.kind === 'quote' && quote && (quote.includes(line) || line.includes(quote))) {
      hits.push({ kind: 'quoted words', at: at(e.at), excerpt: peek(e.text), cast: e.cast,
        covers: quote.includes(line.replace(/^(?:[-*]|\d+[.)])\s+/, '')) });
    }
    if (e.kind === 'visible' && Number(e.detail.top) === 0 &&
        (!e.detail.hash || e.detail.hash === digest(answer.text))) {
      const cue = plain(e.detail.cue);
      if (cue.length >= 12 && (line.includes(cue) || cue.includes(line))) {
        hits.push({ kind: 'block on screen', at: at(e.at), top: e.detail.top, bottom: e.detail.bottom,
          sameReply: e.detail.hash ? e.detail.hash === digest(answer.text) : undefined, cue });
      }
    }
  }
  if (line.length >= 22) {
    for (const w of words) {
      if ((w.sentAt ?? time(w.timestamp)) > when && w.plain.includes(line)) {
        hits.push({ kind: 'repeated in later words', room: w.session_key, seq: w.seq });
        break;
      }
    }
  }
  return hits;
}

export function leads(rows, evidence, { find = '', room = '', all = false, limit = 25, active = [],
  record = returnsIn(rows) } = {}) {
  const { returns, human } = record;
  const words = human.map(w => ({ ...w, plain: plain(w.text) }));
  const output = [], beside = [];
  for (const { requests, answer, next } of returns) {
    if (!next && !all && active.includes(answer.session_key)) continue;
    if (room && !answer.session_key.endsWith(':' + room)) continue;
    const related = evidence.filter(e => {
      if (e.kind === 'open') return true;
      if (keyOf(e) !== answer.session_key) return false;
      // Identical text can recur in a room. Do not silently let a single
      // selection acknowledge multiple answers. Preserve all ambiguous leads.
      if (e.kind === 'quote') {
        const excerpt = plain(e.text);
        if (!excerpt || !plain(answer.text).includes(excerpt)) return false;
        return !returns.some(other => other.answer !== answer && other.answer.session_key === answer.session_key &&
          time(other.answer.timestamp) <= e.at && plain(other.answer.text).includes(excerpt));
      }
      return true;
    });
    const prompts = requests.map(r => ({ seq: r.seq, text: readUserMessage(r.text).text }));
    const sought = find && prompts.some(r => includes(r.text, find));
    const parts = tidy(answer.text).split(/\n\s*\n|\n(?=(?:[-*] |\d+[.)]\s|\|))/);
    const candidates = [], selected = [];
    for (const [position, part] of parts.entries()) {
      if (!part.trim() || (!find && !all && part.trim().length < 8) || (!sought && !includes(part, find))) continue;
      const hits = inspectPassage(answer, part, related, words);
      if (hits.some(h => h.kind === 'quoted words')) selected.push(position);
      if (!all && hits.some(h => h.kind === 'repeated in later words' || h.covers)) continue;
      candidates.push({ position, passage: peek(part, 260), hits, links: [...part.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)].map(m => m[1]) });
    }
    if (!candidates.length) continue;
    // The closest substantial passage on either side of a selection is easy
    // to lose in a long answer, especially behind a heading or a list.
    if (!find && !all) for (const anchor of selected) {
      for (const direction of [1, -1]) {
        for (let i = anchor + direction; i >= 0 && i < parts.length; i += direction) {
          if (selected.includes(i)) break;
          const p = candidates.find(p => p.position === i);
          if (!p || p.hits.length || (!p.links.length && p.passage.length < 24)) continue;
          p.beside = direction < 0 ? 'above quoted words' : 'below quoted words';
          break;
        }
      }
    }
    if (!find && !all) candidates.sort((a, b) =>
      Number(Boolean(a.hits.length)) - Number(Boolean(b.hits.length)) ||
      Number(Boolean(b.beside)) - Number(Boolean(a.beside)) ||
      Number(Boolean(b.links.length)) - Number(Boolean(a.links.length)));
    const priority = candidates[0].beside && beside.length < Math.ceil(limit / 3);
    (priority ? beside : output).push({ room: answer.session_key, seq: answer.seq, when: at(answer.timestamp),
      request: peek(prompts.at(-1)?.text), requests: prompts.map(r => ({ seq: r.seq, prompt: excerpt(r.text, find) })),
      ...(next?.sentAt <= time(answer.timestamp)
        ? { sentBeforeAnswer: peek(next.text), sentAt: at(next.sentAt), later: '' }
        : { later: peek(next?.text) }),
      passages: all || find ? candidates : candidates.slice(0, 3) });
    if (output.length >= limit && (find || all || beside.length >= Math.ceil(limit / 3))) break;
  }
  return [...beside, ...output].slice(0, limit);
}

// An error belongs to this attempt, even when the work was finished in
// another room. A missing reply in the index is weaker evidence still.
function attempts(casts, runs, { record = returnsIn([]), room = '', find = '', all = false,
  matches = matchOrders(casts, record.human, runs) } = {}) {
  const byRun = new Map(runs.map(r => [r.runId, r]));
  const stoppedByUser = c => (c.note || byRun.get(c.run)?.note) === YOU_STOPPED;
  const active = new Set(runs.filter(r => busy(r.status)).map(r => r.engine + ':' + r.sessionId));
  const byText = new Map(), queues = new Set(), used = new Set(matches.values());
  const incomplete = [], stopped = [];
  function add(info, text = '', list = incomplete) {
    if (room && !info.room?.endsWith(':' + room) && info.run !== room) return;
    if (find && !includes(text, find)) return;
    list.push({ ...info, prompt: excerpt(text, find) });
  }
  for (const c of casts) {
    if (!c.wire || c.wire === digest('') || c.wire === digest('(') || stoppedByUser(c)) continue;
    if (!byText.has(c.wire)) byText.set(c.wire, []);
    byText.get(c.wire).push(c);
  }
  const covered = new Set();
  for (const c of casts) {
    const run = byRun.get(c.run);
    const source = c.session && keyOf(c);
    const turn = matches.get(c.id);
    const deliberate = stoppedByUser(c);
    const status = c.failed || c.error ? 'error' : c.note ? 'interrupted' : c.result || run?.status;
    if (!deliberate && (busy(status) || status === 'done')) continue;
    if (!deliberate && source && !['error','interrupted','stopped'].includes(status)) continue;
    if (turn) covered.add(turn);
    if (deliberate && !all && !find && !room) continue;
    // Never borrow the first words of a run for a different steer in it.
    const opening = c.opening && digest(c.opening) === c.wire ? c.opening : '';
    const preview = c.castID && c.castID === run?.castID ? run.promptPreview : '';
    const words = c.prompt || opening || (turn && readUserMessage(turn.text).text) || preview;
    const info = { cast: c.id, when: at(c.created), run: c.run, room: source, ...(turn && { seq: turn.seq }) };
    if (deliberate) {
      add({ ...info, status: YOU_STOPPED }, words, stopped);
      continue;
    }
    const sameText = (byText.get(c.wire) || []).filter(other => other !== c).map(other =>
      ({ cast: other.id, room: other.session && keyOf(other), ...(other.failed && { failedStart: true }) }));
    add({ ...info, status: status || 'no room',
      ...(c.failed && { failedStart: true }), ...(sameText.length && { sameText }) }, words);
    // A queued follow-up is not a cast yet. Keep the individual messages,
    // even if a search or a second steer omits their parent.
    if (queues.has(c.run)) continue;
    queues.add(c.run);
    const waiting = c.pending || c.waiting;
    for (const q of waiting ? JSON.parse(waiting) : run?.queue || []) {
      add({ run: c.run, room: source, queueId: q.id, when: at(q.queuedAt || c.created),
        status: 'queued at interruption', files: q.files ?? q.attachments?.length ?? 0 }, q.prompt);
    }
  }
  for (const r of record.tails) {
    if (covered.has(r) || active.has(r.session_key) || (room && !r.session_key.endsWith(':' + room))) continue;
    const { text, files, badge } = readUserMessage(r.text);
    if (badge || (!text && !files.length) || text === '`') continue;
    // The CLI index also contains single-command probes. Keep those for
    // a targeted lookup, without losing a follow-up in an existing room.
    if (!all && !room && !find && r.origin === 'cli_input' && r.seq === 1 && !files.length && !used.has(r)) continue;
    add({ room: r.session_key, seq: r.seq, when: at(r.timestamp), ...(r.cast && { cast: r.cast }),
      status: 'no later reply indexed', ...(files.length && { attached: true }) }, text);
  }
  return { incomplete, stopped: all || room || find ? stopped : undefined };
}

export function unfinished(casts, runs, options) {
  return attempts(casts, runs, options).incomplete;
}

async function main() {
  const { values: o } = parseArgs({ options: {
    days: { type: 'string', default: '2' }, room: { type: 'string', default: '' },
    find: { type: 'string', default: '' }, limit: { type: 'string', default: '25' },
    events: { type: 'boolean' }, kind: { type: 'string' }, app: { type: 'string' },
    all: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (o.help) return console.log('node scripts/recall.mjs [--days 2] [--find words] [--room id] [--all] [--limit 25] [--json]\n' +
    'For exact events, including private uncast text, use --events [--app wand|poetici] [--kind edit|snapshot|quote|visible|open|gap|…].');
  const days = Number(o.days), limit = Number(o.limit);
  if (!(days > 0 && days <= 365) || !Number.isSafeInteger(limit) || limit < 1 || limit > 10000) throw Error('Check --days and --limit');
  const since = Date.now() - days * 86400_000;
  const state = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local/state/think');
  if (!o.events && (o.kind || o.app)) throw Error('Add --events to inspect private activity.');
  if (o.events) {
    const events = eventsIn(state, { ...o, since, limit });
    for (const event of events) console.log(JSON.stringify({ when: at(event.at), ...event }));
    if (!events.length) console.error('No matching activity in this window. Coverage unknown.');
    return;
  }
  // Don't open uncast revisions for an ordinary recall. Only an explicit,
  // scoped --events query does that. No writes to the transcript index.
  const observed = read(path.join(state, 'attention.sqlite'), db =>
    db.prepare("SELECT at,kind,engine,session,message,target,detail,body FROM events WHERE at>=? AND app='wand' AND (kind IN ('quote','open','gap') OR (kind='visible' AND message!='')) ORDER BY at DESC LIMIT 20000")
      .all(since).map(decodeEvent), []);
  const { quotes, casts } = ordersIn(state, since);
  const index = process.env.THINK_TRANSCRIPT_INDEX || path.join(os.homedir(), '.local/share/transcript-index/index.db');
  const rows = read(index, db => db.prepare(
    "SELECT t.session_key,t.seq,t.role,t.origin,t.timestamp,t.text " +
    "FROM turns t INDEXED BY idx_turns_timestamp JOIN sessions s ON s.session_key=t.session_key " +
    "WHERE t.timestamp>=? AND s.is_subagent=0 AND (t.role='user' OR ?='' OR s.session_id=?) AND " +
    "((t.role='user' AND t.origin IN ('human','queue_op','attachment','cli_input')) " +
    "OR (t.role='assistant' AND t.origin='assistant')) ORDER BY t.session_key,t.seq"
  ).all(new Date(since).toISOString(), o.room, o.room), null);
  if (!rows) throw Error('Local transcript index is missing.');
  const indexed = rows.length;
  const covered = new Set(rows.map(t => t.session_key));
  for (const c of casts) {
    if (c.engine !== 'raw' || !c.session || covered.has(keyOf(c))) continue;
    covered.add(keyOf(c));
    for (const t of rawTurns(state, c.session)) {
      if (Date.parse(t.timestamp) >= since && (t.role === 'user' || !o.room || o.room === c.session))
        rows.push(t);
    }
  }
  if (!rows.length) console.error('No indexed conversation in this window.');
  let active = [], runs = [];
  try {
    runs = JSON.parse(fs.readFileSync(path.join(state, 'active-runs.json'))).runs || [];
    active = runs.filter(r => busy(r.status)).map(r => r.engine + ':' + r.sessionId);
  } catch { console.error('Active room list unavailable. Verify the work before reporting.'); }
  const matches = matchOrders(casts, rows, runs);
  const record = returnsIn(rows);
  const candidates = leads(rows, [...quotes, ...observed], { ...o, limit, active, record });
  const { incomplete, stopped } = attempts(casts, runs, { ...o, record, matches });
  const receipts = o.find ? [] : receiptGaps(state, { since, casts, runs, room:o.room })
    .map(({at: tap,accepted,...item}) => ({ ...item, when:at(tap), accepted:at(accepted) }));
  const summary = { since: at(since), through: at(Date.now()), casts: casts.length, indexed, ...(rows.length > indexed && { raw: rows.length - indexed }),
    quotes: quotes.length, events: observed.length, gaps: observed.filter(e => e.kind === 'gap').length };
  if (o.json) return console.log(JSON.stringify({ summary, candidates, incomplete, stopped, receipts }));
  console.log('Leads only. Read the room, later words and actions. Check either side of a quote. A display is not a reading.');
  console.log(summary);
  if (receipts.length) {
    console.log('The Wand acknowledged these sends. No corresponding order or queue item found here. Wording and outcome unknown.');
    for (const item of receipts) console.log(JSON.stringify(item));
  }
  if (incomplete.length) {
    console.log('\nCheck these attempts and transcript endings for a return elsewhere. Matching text does not compare pictures.');
    for (const item of incomplete) console.log(JSON.stringify(item));
  }
  if (stopped?.length) {
    console.log('\nRecorded stops. History only.');
    for (const item of stopped) console.log(JSON.stringify(item));
  }
  for (const item of candidates) {
    console.log('\n' + item.when + '  ' + item.room + ' #' + item.seq);
    for (const q of item.requests) console.log('  #' + q.seq + ' ' + q.prompt);
    if (item.later) console.log('  Later in room → ' + item.later);
    if (item.sentBeforeAnswer) console.log('  Already sent at ' + item.sentAt + ' → ' + item.sentBeforeAnswer);
    for (const p of item.passages) {
      console.log('  • ' + (p.beside ? '[' + p.beside + '] ' : '') + p.passage);
      for (const url of p.links) console.log('    ' + url);
      for (const hit of p.hits.slice(0, 4)) console.log('    ' + JSON.stringify(hit));
    }
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
