#!/usr/bin/env node
// Private, Mac-only. When each key that stayed in an order went down.
// It shows only what was sent, checked against the order itself. Something
// taken out leaves a count, never its letters.
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodeEvent } from '../server/attention.mjs';
import { digest, textForEngine } from '../server/orders.mjs';
import { tapSamples } from '../public/taps.js';

// One press can be several code points, as a thumb with a skin tone is.
const segmenter = new Intl.Segmenter();
const points = text => Array.from(segmenter.segment(text || ''), part => part.segment);
const median = list => {
  const s = [...list].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2);
};
const clock = t => {
  const d = new Date(t), two = n => String(n).padStart(2, '0');
  return two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds()) + '.' + String(d.getMilliseconds()).padStart(3, '0');
};
const seconds = ms => (ms / 1000).toFixed(ms < 10_000 ? 1 : 0) + ' s';
const shown = text => text.replace(/\n/g, '⏎');
const textOf = box => box ? box.marks.map(m => m.ch).join('') : '';
const solid = part => part.filter(ch => /\S/u.test(ch)).length;

function read(file, fn, fallback) {
  if (!fs.existsSync(file)) return fallback;
  const db = new DatabaseSync(file, { readOnly: true });
  try { db.exec('PRAGMA busy_timeout=3000'); return fn(db); }
  finally { db.close(); }
}

function indexOf(hay, needle) {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j].ch !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

// The longest passage that what came shares with what it replaced.
function overlap(came, gone) {
  let best = { n: 0 }, above = new Uint32Array(gone.length + 1);
  for (let i = 1; i <= came.length; i++) {
    const row = new Uint32Array(gone.length + 1);
    for (let j = 1; j <= gone.length; j++) {
      if (came[i - 1] !== gone[j - 1].ch) continue;
      row[j] = above[j - 1] + 1;
      if (row[j] > best.n) best = { n: row[j], i: i - row[j], j: j - row[j] };
    }
    above = row;
  }
  return best;
}

// Several characters at once are a paste, a completion or a move. A passage
// still standing in this draft was copied, and arrives now. One that was cut,
// or was keyed in another draft or on another device, keeps the times of its keys.
function arrived(came, from) {
  const { gone, here, near, far } = from;
  const within = (lists, part) => {
    for (const marks of lists) {
      const at = indexOf(marks, part);
      if (at >= 0) return marks.slice(at, at + part.length);
    }
  };
  const piece = part => {
    // A short completion could match anywhere. A repeated mark is never one.
    // Only this draft's own record is trusted for so short a passage.
    const short = solid(part) < 6;
    if (short && !(part.length >= 3 && solid(part) && part.every(ch => ch === part[0]))) return null;
    const stayed = within([gone], part);
    if (stayed) return stayed.map(m => ({ ...m, moved: true }));
    if (within(here, part)) return part.map(ch => ({ ch, copied: true }));
    return (within(near, part) ?? (short ? null : within(far, part)))?.map(m => ({ ...m, moved: true })) ?? null;
  };
  const whole = piece(came);
  if (whole) return whole;
  // One change can touch both ends, as quotation marks around a selection do.
  if (gone.length && came.length * gone.length <= 4_000_000) {
    const { n, i, j } = overlap(came, gone);
    const shared = came.slice(i, i + n);
    if (n && (solid(shared) >= 6 || (n >= 3 && solid(shared) && shared.every(ch => ch === shared[0])))) {
      const rest = part => part.length ? arrived(part, { ...from, gone: [] }) : [];
      return [...rest(came.slice(0, i)), ...gone.slice(j, j + n).map(m => ({ ...m })), ...rest(came.slice(i + n))];
    }
  }
  const out = [];
  let line = [];
  const flush = () => { out.push(...(piece(line) ?? line.map(ch => ({ ch })))); line = []; };
  for (const ch of came) {
    if (ch !== '\n') { line.push(ch); continue; }
    flush();
    out.push({ ch });
  }
  flush();
  return out;
}

// Replay every revision in order. One character arriving alone in an edit is
// a key. A restored box is never keyed, and a send empties its draft
// everywhere, whether or not the app recorded the empty box.
export function replay(events) {
  const boxes = new Map(), cuts = [];
  const cut = (marks, draft) => { if (marks.length > 1) { cuts.unshift({ marks, draft }); cuts.length = Math.min(cuts.length, 64); } };
  const ordered = events.filter(e => e.kind === 'cast' || (['edit', 'snapshot'].includes(e.kind) && typeof e.text === 'string'))
    .sort((a, b) => a.at - b.at || (a.seq ?? 0) - (b.seq ?? 0));
  for (const e of ordered) {
    if (e.kind === 'cast') {
      const sent = e.detail?.draft ?? e.target;
      for (const box of boxes.values()) {
        if (box.draft !== sent) continue;
        if (box.client !== e.client) { box.stale = true; continue; }
        cut(box.marks, sent); box.marks = []; box.last = e.at;
      }
      continue;
    }
    const draft = e.detail?.draft ?? '', target = e.target ?? '';
    const key = [e.client, draft, target].join('\n');
    if (!boxes.has(key)) boxes.set(key, { client: e.client, platform: e.platform, draft, target, marks: [], removals: [], last: 0 });
    const box = boxes.get(key), next = points(e.text);
    const ends = before => {
      let head = 0, tail = 0;
      while (head < before.length && head < next.length && before[head].ch === next[head]) head++;
      while (tail < before.length - head && tail < next.length - head &&
        before[before.length - 1 - tail].ch === next[next.length - 1 - tail]) tail++;
      return [head, tail];
    };
    // After a send from another device this one either kept its words or let them go.
    if (box.stale) {
      const [head, tail] = ends(box.marks);
      if ((head + tail) * 2 < Math.min(box.marks.length, next.length)) { cut(box.marks, draft); box.marks = []; }
      box.stale = false;
    }
    const prev = box.marks, [head, tail] = ends(prev);
    const gone = prev.slice(head, prev.length - tail), came = next.slice(head, next.length - tail);
    const kept = [...prev.slice(0, head), ...prev.slice(prev.length - tail)];
    let fresh = [];
    if (came.length === 1 && e.kind === 'edit') fresh = [{ ch: came[0], at: e.at, how: 'key', origin: box }];
    else if (came.length) {
      const recent = [...boxes.values()].sort((a, b) => b.last - a.last);
      // Look in this draft first: what was cut from it, then its other boxes here and on
      // another device. Words crossing the line are recorded where they land first.
      const lists = same => [...cuts.filter(c => (c.draft === draft) === same).map(c => c.marks),
        ...recent.filter(o => o !== box && (o.draft === draft) === same).map(o => o.marks)];
      fresh = arrived(came, { gone, here: [kept], near: lists(true), far: lists(false) })
        .map(m => m.how ? m : { ch: m.ch, at: e.at, how: 'together', origin: box, ...(m.copied && { copied: true }) });
    }
    box.marks = [...prev.slice(0, head), ...fresh, ...prev.slice(prev.length - tail)];
    if (gone.length) {
      box.removals.push({ at: e.at, count: gone.length });
      cut(gone, draft);
      // Which one of a row of the same mark went is not on record. Nor which
      // of two passages that read the same.
      const seam = head + fresh.length, alike = part => part.length === gone.length && part.every((m, k) => m.ch === gone[k].ch);
      for (const part of [box.marks.slice(Math.max(0, head - gone.length), head), box.marks.slice(seam, seam + gone.length)]) {
        if (alike(part)) for (const m of part) m.unsure = true;
      }
      for (let i = head - 1; i >= 0 && box.marks[i].ch === gone[0].ch; i--) box.marks[i].unsure = true;
      for (let i = seam; i < box.marks.length && box.marks[i].ch === gone.at(-1).ch; i++) box.marks[i].unsure = true;
    }
    box.last = e.at;
  }
  return [...boxes.values()];
}

function tiersOf(values, ratio) {
  const tiers = [];
  for (const value of [...values].sort((a, b) => a - b)) {
    const tier = tiers.at(-1);
    if (tier && !(value >= median(tier) * ratio && value - tier.at(-1) >= 80)) tier.push(value);
    else tiers.push([value]);
  }
  return tiers;
}

// Sort the gaps into tiers, quick to slow. A gap in the quickest tier joins
// two presses into one group. The beat is counted from the start of one group
// to the start of the next, and only where two or more of those agree.
export function figure(times) {
  const t = times.filter(Number.isFinite).sort((a, b) => a - b);
  const gaps = t.slice(1).map((v, i) => v - t[i]);
  if (!gaps.length) return { presses: t.length, span: 0, gaps, kinds: [], tiers: [], groups: [t.length], unit: [t.length], repeats: 1, text: String(t.length) };
  const tiers = tiersOf(gaps, 1.6);
  const slowest = median(tiers.at(-1));
  const named = tiers.map((tier, i) => {
    const middle = median(tier), share = middle / slowest;
    const name = tiers.length === 1 ? 'even' : i === 0 ? 'quick' : i === tiers.length - 1 ? 'slow'
      : share >= 0.4 && share <= 0.62 ? 'half' : 'mid';
    return { name, median: middle, count: tier.length, min: tier[0], max: tier.at(-1) };
  });
  const tierOf = gap => named[tiers.findIndex(tier => gap >= tier[0] && gap <= tier.at(-1))];
  const joins = gap => tierOf(gap) === named[0] && gap < 350;
  const groups = [1], starts = [t[0]];
  gaps.forEach((gap, i) => { if (joins(gap)) groups[groups.length - 1]++; else { groups.push(1); starts.push(t[i + 1]); } });
  const steps = tiersOf(starts.slice(1).map((v, i) => v - starts[i]), 1.25)
    .filter(tier => tier.length > 1 && tier.at(-1) / tier[0] <= 1.35 && tier[0] >= 250)
    .sort((a, b) => b.length - a.length || b[0] - a[0])[0];
  let unit = groups, repeats = 1;
  for (let size = 2; size <= groups.length / 2; size++) {
    if (groups.length % size || groups.some((g, i) => g !== groups[i % size]) || new Set(groups.slice(0, size)).size < 2) continue;
    unit = groups.slice(0, size); repeats = groups.length / size;
    break;
  }
  const text = repeats > 1 ? '(' + unit.join('·') + ') × ' + repeats : groups.join('·');
  return { presses: t.length, span: t.at(-1) - t[0], gaps, kinds: gaps.map(gap => tierOf(gap).name), tiers: named, groups, unit, repeats, text,
    ...(steps && { beat: median(steps), perMinute: Math.round(60000 / median(steps)), beatFrom: steps.length }) };
}

// His own mark, set to time. Two presses in one column show as a digit.
export function strip(times, mark, width = 96) {
  const t = times.filter(Number.isFinite).sort((a, b) => a - b), span = t.length ? t.at(-1) - t[0] : 0;
  if (!t.length) return { per: 20, line: '' };
  const per = Math.max(20, Math.ceil(span / (width - 1) / 10) * 10);
  const cols = Array(Math.round(span / per) + 1).fill(0);
  for (const v of t) cols[Math.round((v - t[0]) / per)]++;
  return { per, line: cols.map(n => n === 0 ? ' ' : n === 1 ? mark : String(n)).join('') };
}

// A mark repeated in a row, and a word said several times in a row. For a
// word the beat is in where each one starts.
export function runsIn(box, { min = 3, letters = false } = {}) {
  const { marks } = box, found = [];
  const near = (from, to) => shown(marks.slice(Math.max(0, from), to).map(m => m.ch).join(''));
  function add(ch, i, j, part, presses, word) {
    const keyed = presses.filter(m => m.how === 'key'), times = keyed.map(m => m.at).sort((a, b) => a - b);
    const run = { target: box.target, ch, count: presses.length, start: i, keyed: keyed.length, together: presses.length - keyed.length,
      moved: part.some(m => m.moved), unsure: part.some(m => m.unsure), ...(word && { word: true }) };
    if (times.length > 1 && (!word || keyed.length === presses.length)) {
      const before = marks[i - 1], after = marks[j];
      Object.assign(run, { from: times[0], times: times.map(v => v - times[0]), ...figure(times), ...strip(times, points(ch)[0]),
        takenOut: [...new Set(part.map(m => m.origin))].flatMap(o => o.removals)
          .filter(r => r.at > times[0] && r.at < times.at(-1)).reduce((n, r) => n + r.count, 0),
        wordsBefore: near(i - 24, i), wordsAfter: near(j, j + 24),
        ...(before?.at < times[0] && { waitBefore: times[0] - before.at }),
        ...(!word && after?.at > times.at(-1) && { waitAfter: after.at - times.at(-1) }) });
    }
    found.push(run);
  }
  for (let i = 0, j; i < marks.length; i = j) {
    for (j = i + 1; j < marks.length && marks[j].ch === marks[i].ch;) j++;
    const ch = marks[i].ch;
    if (j - i < min || /^\s+$/u.test(ch) || (!letters && /[\p{L}\p{N}]/u.test(ch))) continue;
    add(ch, i, j, marks.slice(i, j), marks.slice(i, j));
  }
  const words = [];
  for (let i = 0, j; i < marks.length; i = j) {
    for (j = i; j < marks.length && /\S/u.test(marks[j].ch);) j++;
    if (j > i) words.push({ i, j, text: marks.slice(i, j).map(m => m.ch).join('') });
    else j++;
  }
  for (let w = 0, v; w < words.length; w = v) {
    for (v = w + 1; v < words.length && words[v].text === words[w].text;) v++;
    if (v - w < min || !/[\p{L}\p{N}]/u.test(words[w].text)) continue;
    const i = words[w].i, j = words[v - 1].j;
    add(words[w].text, i, j, marks.slice(i, j), words.slice(w, v).map(word => marks[word.i]), true);
  }
  return found.sort((a, b) => a.start - b.start);
}

// What stayed, in the order the keys went down. A new line at each stop,
// each jump to another place and each passage that arrived together.
export function bursts(boxes, stop = 1500) {
  const all = boxes.flatMap(box => box.marks.map((m, pos) => ({ ...m, pos, box })))
    .sort((a, b) => a.at - b.at || a.pos - b.pos);
  const removals = [...new Set([...boxes, ...all.map(m => m.origin)].map(box => box.removals))].flat();
  const lines = [];
  let line, last;
  for (const m of all) {
    const follows = last && m.box === last.box && m.pos === last.pos + 1 && m.how === last.how &&
      !!m.copied === !!last.copied && (m.how === 'together' ? m.at === last.at : m.at - last.at < stop);
    if (!follows) {
      const takenOut = last ? removals.filter(r => r.at > last.at && r.at <= m.at).reduce((n, r) => n + r.count, 0) : 0;
      lines.push(line = { at: m.at, target: m.box.target, how: m.copied ? 'copied' : m.how, text: '',
        ...(last && { wait: m.at - last.at }), ...(takenOut && { takenOut }),
        ...(last && m.box === last.box && m.pos !== last.pos + 1 && { jump: true }) });
    }
    line.text += m.ch;
    last = m;
  }
  return lines;
}

function findCast(stateDir, { cast, session }) {
  return read(path.join(stateDir, 'orders.sqlite'), db => {
    const pick = 'SELECT id,run,engine,session,created,wire,prompt,metadata FROM casts WHERE ';
    const row = cast && /^\d+$/.test(cast) ? db.prepare(pick + 'id=?').get(Number(cast))
      : cast ? db.prepare(pick + "json_extract(metadata,'$.castID')=?").get(cast)
      : db.prepare(pick + 'session=? ORDER BY id DESC LIMIT 1').get(session);
    return row && { ...row, metadata: JSON.parse(row.metadata) };
  });
}

// A plain order is stored as a fingerprint alone. Ask the Wand for its words.
export async function orderText(stateDir, options) {
  const row = findCast(stateDir, options);
  if (!row || row.prompt) return row?.prompt ?? '';
  const base = 'http://127.0.0.1:' + Number(process.env.THINK_PORT || 4788) + '/api/';
  const get = async route => {
    try {
      const response = await fetch(base + route, { redirect: 'error', signal: AbortSignal.timeout(15000) });
      if (response.ok) return await response.json();
    } catch { /* The Wand may be closed. The boxes themselves are tried next. */ }
  };
  const { castID } = row.metadata;
  const { run } = await get('runs/' + encodeURIComponent(row.run)) ?? {};
  if (castID && run?.castID === castID && typeof run.prompt === 'string') return run.prompt;
  const room = row.session && await get('sessions/' + encodeURIComponent(row.engine) + '/' + encodeURIComponent(row.session));
  const found = room?.messages?.filter(m => m.role === 'user' && castID && m.castID === castID);
  return found?.length === 1 && typeof found[0].text === 'string' ? found[0].text : '';
}

// The way the Wand joins what is above the line with what is below it.
function joined(boxes) {
  const of = name => textOf(boxes.find(box => box.target === name));
  const spell = of('spell'), rambling = of('rambling');
  return (rambling ? spell + (spell ? '\n\n(\n' : '(\n') + rambling : spell).trim();
}

// Nothing is shown from a box unless its words stand in the order as whole
// lines, and each place in the order is given to one box only. The sender's
// own boxes are placed first.
function placed(order, boxes, sender) {
  const taken = [], kept = [];
  const ranked = [...boxes].sort((a, b) => Number(b.client === sender) - Number(a.client === sender) || b.last - a.last);
  for (const box of ranked) {
    const text = textOf(box).trim();
    for (let at = text ? order.indexOf(text) : -1; at >= 0; at = order.indexOf(text, at + 1)) {
      const end = at + text.length;
      if (!/(^|\n)[ \t]*$/.test(order.slice(0, at)) || !/^[ \t]*(\n|$)/.test(order.slice(end))) continue;
      if (taken.some(([from, to]) => at < to && end > from)) continue;
      taken.push([at, end]);
      // Space at either end of a box is not sent.
      const blank = m => /^\s+$/u.test(m.ch);
      let from = 0, to = box.marks.length;
      while (from < to && blank(box.marks[from])) from++;
      while (to > from && blank(box.marks[to - 1])) to--;
      kept.push({ ...box, marks: box.marks.slice(from, to) });
      break;
    }
  }
  return { kept, covered: taken.reduce((n, [from, to]) => n + to - from, 0) };
}

export function castRhythm(stateDir, { cast, session, text, hours = 24, min = 3, stop = 1500, letters = false } = {}) {
  const row = findCast(stateDir, { cast, session });
  if (!row) throw Error('No such order here.');
  const castID = row.metadata.castID;
  const said = words => typeof words === 'string' && words && digest(textForEngine(words, row.metadata)) === row.wire
    ? words.replace(/\r\n?/g, '\n') : '';
  return read(path.join(stateDir, 'attention.sqlite'), db => {
    // The web keeps an order's ID in the message and its draft in the target.
    const sent = castID && db.prepare("SELECT * FROM events WHERE kind='cast' AND at BETWEEN ? AND ? AND (message=? OR detail LIKE ?) ORDER BY at DESC LIMIT 1")
      .get(row.created - 6 * 3600_000, row.created + 600_000, castID, '%"castID":"' + castID + '"%');
    const event = sent && decodeEvent(sent);
    const until = event?.at ?? row.created;
    const draft = event ? event.detail.draft ?? event.target : 'session:' + row.engine + ':' + row.session;
    const events = db.prepare("SELECT * FROM events WHERE app='wand' AND kind IN ('edit','snapshot','cast') AND at BETWEEN ? AND ? ORDER BY at,seq")
      .all(until - hours * 3600_000, until).map(decodeEvent).filter(e => e.seq !== event?.seq);
    const result = { cast: row.id, castID, room: row.engine + ':' + row.session, sent: until, draft, found: !!event,
      checked: false, leftOut: 0, boxes: [], runs: [], bursts: [] };
    // A box can be emptied a moment before its send is recorded, one box a
    // moment before another. Take the moment that accounts for most of the order.
    const emptied = events.filter(e => e.kind === 'edit' && e.text === '' && e.detail.draft === draft && e.at >= until - 5000).map(e => e.at - 1);
    let best;
    for (const end of [until, ...emptied.reverse()]) {
      const mine = replay(events.filter(e => e.at <= end)).filter(box => box.draft === draft && box.marks.length);
      const order = said(text) || said(row.prompt) || said(joined(mine.filter(box => !event || box.client === event.client)));
      if (!order) continue;
      result.checked = true;
      const fit = placed(order, mine, event?.client);
      if (!best || fit.covered > best.covered) best = { ...fit, leftOut: mine.length - fit.kept.length };
    }
    if (best) {
      const boxes = best.kept;
      result.leftOut = best.leftOut;
      boxes.sort((a, b) => Number(a.target.includes('rambling')) - Number(b.target.includes('rambling')) || a.target.localeCompare(b.target));
      result.boxes = boxes.map(box => ({ target: box.target, platform: box.platform,
        keyed: box.marks.filter(m => m.how === 'key').length, together: box.marks.filter(m => m.how !== 'key').length }));
      result.runs = boxes.flatMap(box => runsIn(box, { min, letters }));
      result.runs.forEach((run, i) => {
        run.n = i + 1;
        const same = run.text && result.runs.slice(0, i).find(other => other.text && other.groups.length > 1 &&
          (other.text === run.text || other.groups.join('·') === run.unit.join('·')));
        if (same) run.like = same.n;
      });
      result.bursts = bursts(boxes, stop);
    }
    return result;
  }, null);
}

export function ticks(times, rate = 48000) {
  const tap = tapSamples(rate), lead = Math.round(rate * 0.15);
  const pcm = new Float32Array(lead + Math.round(rate * (Math.max(...times) / 1000 + 0.35)));
  for (const t of times) {
    const from = lead + Math.round(rate * t / 1000);
    tap.forEach((sample, i) => { pcm[from + i] += sample; });
  }
  const data = Buffer.alloc(2 * pcm.length), header = Buffer.alloc(44);
  pcm.forEach((sample, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample * 3)) * 32767), i * 2));
  header.write('RIFF'); header.writeUInt32LE(36 + data.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function print(result, { keys }) {
  console.log('Order ' + result.cast + ' · ' + result.room + ' · sent ' + new Date(result.sent).toLocaleString('sv-SE') +
    (result.found ? '' : ' · no send recorded, so this is the draft as it stood then'));
  if (!result.checked) return console.log('Could not read this order as it was sent, so none of it is shown. Is the Wand open?');
  console.log('Only what was sent. Say each figure back to him so that he can check it.');
  for (const box of result.boxes) {
    console.log('  ' + box.target.split(':')[0] + ' · ' + box.platform + ' · ' + box.keyed + ' keyed, ' + box.together + ' arrived together');
  }
  if (result.leftOut) console.log('  ' + result.leftOut + ' on record is not in the order as sent, and is left out.');
  if (!result.boxes.length) return console.log('  No keys on record for this order. Dictated, sent from somewhere else or older than the record.');
  for (const run of result.runs) {
    console.log('\n' + run.n + '  ' + run.count + ' × “' + run.ch + '”' + (run.word ? ', from the start of one to the start of the next' : '') + ' · ' + run.target.split(':')[0] +
      (run.wordsBefore || run.wordsAfter ? ' · “' + (run.wordsBefore ?? '') + '” ▸ “' + (run.wordsAfter ?? '') + '”' : ''));
    if (!run.text) { console.log('   Arrived together. No beat on record.'); continue; }
    console.log('   ' + run.line);
    console.log('   one column is ' + run.per + ' ms · first key ' + clock(run.from) + ' · ' + seconds(run.span) +
      (run.waitBefore ? ' · ' + seconds(run.waitBefore) + ' before it' : '') + (run.waitAfter ? ' · ' + seconds(run.waitAfter) + ' after it' : ''));
    console.log('   gaps    ' + run.gaps.join(' ') + ' ms');
    if (keys) console.log('   kinds   ' + run.kinds.join(' '));
    console.log('   figure  ' + run.text + '   ' + run.tiers.map(t => t.name + ' ≈' + t.median + ' ms').join(' · ') +
      (run.beat ? '   beat ≈' + run.beat + ' ms, ' + run.perMinute + ' a minute (' + run.beatFrom + ' intervals agree)' : ''));
    const notes = [run.like && 'same figure as ' + run.like, run.together && run.together + ' of them arrived together',
      run.moved && 'moved here after it was keyed', run.takenOut && run.takenOut + ' characters taken out while it was keyed',
      run.unsure && 'one of this row was taken out, and which one is not on record'].filter(Boolean);
    if (notes.length) console.log('   ' + notes.join(' · '));
  }
  if (!result.runs.length) console.log('\nNo mark repeated in a row. The stops are below.');
  console.log('\nIn the order the keys went down. A new line at each stop, jump or passage that arrived together.');
  for (const line of result.bursts) {
    console.log('  ' + clock(line.at) + '  ' + (line.wait == null ? '' : '+' + seconds(line.wait)).padStart(8) + '  ' +
      (line.target.split(':')[0] + (line.how === 'key' ? '' : ' ' + line.how) + (line.jump ? ' ↰' : '')).padEnd(18) + ' “' + shown(line.text) + '”' +
      (line.takenOut ? '  (' + line.takenOut + ' taken out before this)' : ''));
  }
}

async function main() {
  const { values: o } = parseArgs({ options: {
    cast: { type: 'string' }, session: { type: 'string' }, min: { type: 'string', default: '3' },
    stop: { type: 'string', default: '1.5' }, hours: { type: 'string', default: '24' }, letters: { type: 'boolean' },
    keys: { type: 'boolean' }, wav: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (o.help) return console.log('node scripts/rhythm.mjs [--cast ID] [--session ID] [--min 3] [--stop 1.5] [--hours 24] [--letters] [--keys] [--wav folder] [--json]\n' +
    'The beat of each mark he repeated in an order, then what stayed in the order its keys went down.');
  const env = process.env;
  const session = o.session || (env.CLAUDECODE && env.CLAUDE_CODE_SESSION_ID) || env.CODEX_THREAD_ID ||
    env.ANTIGRAVITY_ROOT_CONVERSATION_ID || env.ANTIGRAVITY_CONVERSATION_ID || env.CLAUDE_CODE_SESSION_ID || env.OPENCODE_SESSION_ID;
  if (!session && !o.cast) throw Error('Provide --cast with an order’s number or UUID, or --session.');
  const min = Number(o.min), stop = Number(o.stop) * 1000, hours = Number(o.hours);
  if (!(min >= 2) || !(stop >= 100) || !(hours > 0 && hours <= 2160)) throw Error('Check --min, --stop and --hours.');
  const stateDir = env.THINK_STATE_DIR || path.join(os.homedir(), '.local/state/think');
  const which = { cast: o.cast, session };
  const result = castRhythm(stateDir, { ...which, text: await orderText(stateDir, which), hours, min, stop, letters: o.letters });
  if (!result) throw Error('No activity record here.');
  if (o.wav) {
    fs.mkdirSync(o.wav, { recursive: true });
    for (const run of result.runs.filter(run => run.times && run.span <= 120_000)) {
      run.wav = path.join(o.wav, 'order-' + result.cast + '-run-' + run.n + '.wav');
      fs.writeFileSync(run.wav, ticks(run.times));
    }
  }
  if (o.json) return console.log(JSON.stringify(result));
  print(result, o);
  for (const run of result.runs) if (run.wav) console.log('\n' + run.n + ' as the Wand’s own tick: ' + run.wav);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(); } catch (err) { console.error(err.message); process.exitCode = 1; }
}
