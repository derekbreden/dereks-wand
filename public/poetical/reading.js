// All positions refer to the original UTF-16 string, like a textarea selection.
// A reading is a projection. Copying it never changes the underlying draft.
const houseNames = ['Family Card House', 'Family Cardhouse'];
const houseWords = ['Card House', 'Cardhouse'];
const pairs = [
  houseNames, houseWords,
  ['Poetical', 'Poetic I', 'PoeticI', 'poetic eye', 'Poetic aid'],
  ['at tension', 'attention'], ['low key', 'Loki'], ['real eyes', 'realize', 'realise'],
  ['I', 'eye'], ['my self', 'myself'], ['re fine', 'refine'], ['stasis', 'spaces'],
  ['target', 'tangent'], ['say', 'save'], ['words', 'was'], ['a kin', 'akin'],
  ["I'm", 'Im', 'I am', 'I’m'], ['key words', 'keywords'],
  ['there', 'their', 'they’re'], ['to', 'too', 'two'], ['here', 'hear'],
  ['your', 'you’re'], ['right', 'write'], ['its', 'it’s'], ['where', 'wear'],
  ['teh', 'the'], ['adn', 'and'], ['dont', 'don’t'], ['cant', 'can’t'],
  ['thats', 'that’s'], ['its', "it's"], ['youre', 'you’re'], ['alot', 'a lot'],
  ['im', 'I’m'], ['id', 'I’d'], ['wont', 'won’t'], ['ive', 'I’ve'],
];
const maxWords = Math.max(...pairs.flat().map(s => s.split(' ').length));

// A small, offline spelling vocabulary. Add the writer's own longer words from
// this draft. Candidate strings never replace the original while they type.
const vocabulary = new Set((
  'about after again agree already always another answer attention because before between ' +
  'both bring built choose could course different does doing during each enough every except ' +
  'first follow forget friend from getting going good guess happened have hear heard hello ' +
  'here highly hope know language least left letter little longer looking maybe mean means ' +
  'message might moment more much need never next note notes obvious often once only other ' +
  'ours pause people phone photo photos place please point poetic probably problem question ' +
  'read really remember reply right said same save should some something sound space spaces ' +
  'spell spelling still talking thank that their them then there these they thing think this ' +
  'thought through time today together trying understand until very voice want what when where ' +
  'which while will with without word words world would write writing written your yourself'
).split(' '));

function oneEdit(a, b) {
  if (a.length > b.length) return oneEdit(b, a);
  if (b.length - a.length > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (b.length > a.length) return a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && b[i] === a[i + 1] && a.slice(i + 2) === b.slice(i + 2));
}

export function words(text) {
  return Array.from(text.matchAll(/\S+/gu), m =>
    ({ start: m.index, end: m.index + m[0].length, raw: m[0] }));
}

export function draft(text = '', bpm = 72) {
  return { text, bpm, changes: [], gaps: [], takes: [] };
}

export function revise(d, text) {
  const old = d.text;
  if (old === text) return d;
  let a = 0, b = old.length, c = text.length;
  while (a < b && a < c && old[a] === text[a]) a++;
  while (b > a && c > a && old[b - 1] === text[c - 1]) { b--; c--; }
  const move = ranges => ranges.flatMap(r => {
    if (r.end <= a) return [r];
    if (r.start >= b) return [{ ...r, start: r.start + c - b, end: r.end + c - b }];
    return [];
  });
  const tokens = words(text);
  const starts = new Set(tokens.map(w => w.start)), ends = new Set(tokens.map(w => w.end));
  return { ...d, text,
    changes: move(d.changes).filter(r => starts.has(r.start) && ends.has(r.end)),
    gaps: move(d.gaps).filter(r => ends.has(r.start) && starts.has(r.end)),
    // A take remains available even when the user rewrites its transcript.
  };
}

function replaceRange(ranges, item) {
  return ranges.filter(r => r.end <= item.start || r.start >= item.end);
}

export function reading(d, start, end, value) {
  const r = { start, end, value };
  const changes = replaceRange(d.changes, r);
  if (value && value !== d.text.slice(start, end)) changes.push(r);
  return { ...d, changes };
}

export function setGap(d, word, count) {
  if (!word?.canSpace) return d;
  const r = { start: word.end, end: word.next };
  const gaps = replaceRange(d.gaps, r);
  if (count != null) gaps.push({ ...r, count: Math.max(0, Math.min(64, count)) });
  return { ...d, gaps };
}

export function project(d) {
  const tokens = words(d.text);
  const changes = new Map(d.changes.map(r => [r.start, r]));
  const gaps = new Map(d.gaps.map(r => [r.start, r]));
  const parts = [];
  const prefix = d.text.slice(0, tokens[0]?.start ?? d.text.length);
  let text = prefix;
  for (let i = 0; i < tokens.length; i++) {
    const { start } = tokens[i], change = changes.get(start);
    while (tokens[i + 1]?.end <= change?.end) i++;
    const end = tokens[i].end, next = tokens[i + 1]?.start;
    const raw = d.text.slice(start, end);
    const value = change?.value ?? raw;
    const between = d.text.slice(end, next);
    const canSpace = next != null && /^ +$/.test(between);
    const mark = canSpace && gaps.get(end);
    const n = mark?.count ?? (mark?.ms != null ? Math.max(1, Math.min(24,
      Math.round(mark.ms * d.bpm / 60000) + (mark.pause ? 1 : 0))) : null);
    const after = n == null ? between : ' '.repeat(n);
    parts.push({ start, end, next, raw, value, canSpace, after, mark });
    text += value + after;
  }
  return { text, prefix, parts };
}

export function alternatives(d, parts, index) {
  const w = parts[index];
  if (!w) return [];
  const choices = new Map();
  function match(source, end) {
    const m = source.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u);
    if (!m) return;
    const match = m[2].replace(/ +/g, ' ').toLowerCase();
    const groups = pairs.filter(group => group.some(s => s.toLowerCase() === match));
    if (!choices.size && !groups.length && end === w.end && /^[a-z]{4,32}$/.test(match) && !vocabulary.has(match)) {
      const candidates = new Set([...vocabulary, ...(d.text.toLowerCase().match(/[a-z]{4,32}/g) ?? [])]);
      const similar = [...candidates].filter(s => s !== match && oneEdit(s, match)).slice(0, 3);
      if (similar.length) groups.push(similar);
    }
    if (!choices.size && (groups.length || end === w.end)) {
      choices.set(source, { value: source, end, original: true });
    }
    for (const group of groups) {
      for (let s of group) {
        if (s.toLowerCase() === match) continue;
        if (group === houseNames || group === houseWords) {
          if (m[2] === m[2].toLowerCase()) s = s.toLowerCase();
          if (m[2] === m[2].toUpperCase()) s = s.toUpperCase();
        } else if (/^[A-Z]/.test(m[2]) && /^[a-z]/.test(s)) s = s[0].toUpperCase() + s.slice(1);
        const value = m[1] + s + m[3];
        if (!choices.has(value)) choices.set(value, { value, end });
        if (group === houseNames) {
          const both = m[1] + m[2] + ' and ' + s + m[3];
          choices.set(both, { value: both, end });
        }
      }
    }
  }
  // Try the longest phrase first. Never absorb a line break or another choice.
  let last = index;
  while (last + 1 < parts.length && last + 1 < index + maxWords && parts[last].canSpace &&
    parts[last + 1].raw === parts[last + 1].value) last++;
  for (let i = last; i > index; i--) match(d.text.slice(w.start, parts[i].end), parts[i].end);
  match(w.raw, w.end);
  if (!choices.has(w.value) && w.value !== w.raw) choices.set(w.value, { value: w.value, end: w.end });
  return [...choices.values()];
}

// Consecutive taps set the pace. A break starts another measurement.
export function tapTempo(times, now) {
  const last = times.at(-1);
  if (now - last < 280) return { times };
  const next = now - last > 1550 ? [now] : [...times.slice(-5), now];
  const intervals = next.slice(1).map((t, i) => t - next[i]).sort((a, b) => a - b);
  const median = intervals[Math.floor(intervals.length / 2)];
  return { times: next, bpm: median && Math.max(40, Math.min(200, Math.round(60000 / median))) };
}

export function timedGaps(text, times, offset = 0) {
  const tokens = words(text);
  return tokens.slice(1, times.length).flatMap((w, i) => {
    const start = tokens[i].end, end = w.start;
    if (!/^ +$/.test(text.slice(start, end))) return [];
    return [{ start: offset + start, end: offset + end, ms: Math.max(0, times[i + 1] - times[i]) }];
  });
}

// The paired service gives us sound levels and a transcript, not word times.
// Match the longest interior pauses to nearby word boundaries by spoken length.
// Never turn leading/trailing quiet, punctuation or a line break into a gap.
export function guessGaps(text, { frames = [], pauses = [], durationMs = 0 } = {}, offset = 0) {
  const tokens = words(text);
  if (tokens.length < 2 || !durationMs) return [];
  let start = 0, end = durationMs;
  if (frames.length > 4) {
    const levels = frames.map(f => f.db).sort((a, b) => a - b);
    const low = levels[Math.floor(levels.length * .15)], high = levels[Math.floor(levels.length * .98)];
    if (high - low < 6) return [];
    // Loud road noise can persist well above the floor of an entire take.
    // Where pitch is available, favor sustained voiced frames over rumble.
    const pitched = frames.filter(f => f.hz != null && f.db > low + 4).length >= 4;
    const active = frames.filter(f => f.db >= Math.max(low + 4, high - (pitched && !f.hz ? 5 : 17)));
    const speech = active.filter((f, i) => f.ms - active[i - 1]?.ms <= 80 || active[i + 1]?.ms - f.ms <= 80);
    if (speech.length < 2) return [];
    start = speech[0].ms;
    end = speech.at(-1).ms + 40;
    pauses = speech.slice(1).map((f, i) => ({ startMs: speech[i].ms + 40, endMs: f.ms }));
  }
  const pausesInLine = pauses.filter(p => p.startMs > start && p.endMs < end && p.endMs - p.startMs >= 200)
    .sort((a, b) => a.startMs - b.startMs);
  const voiceMs = end - start - pausesInLine.reduce((sum, p) => sum + p.endMs - p.startMs, 0);
  if (voiceMs <= 0) return [];
  const weights = tokens.map(w => 2 + Math.min(10, w.raw.length));
  const total = weights.reduce((a, b) => a + b);
  const bounds = [];
  let used = 0;
  for (let i = 1; i < tokens.length; i++) {
    used += weights[i - 1];
    bounds.push({ fraction: used / total, start: tokens[i - 1].end, end: tokens[i].start });
  }
  let silence = 0, index = 0;
  const found = new Map();
  for (const [i, p] of pausesInLine.entries()) {
    const fraction = (p.startMs - start - silence) / voiceMs;
    const ms = p.endMs - p.startMs;
    silence += ms;
    const last = pausesInLine.length <= bounds.length ? bounds.length - pausesInLine.length + i : bounds.length - 1;
    while (index < last && Math.abs(bounds[index + 1].fraction - fraction) <
      Math.abs(bounds[index].fraction - fraction)) index++;
    const b = bounds[index];
    if (/^ +$/.test(text.slice(b.start, b.end)) && (!found.has(index) || found.get(index).ms < ms)) {
      found.set(index, { start: offset + b.start, end: offset + b.end, ms, pause: true });
    }
    if (pausesInLine.length <= bounds.length) index++;
  }
  return [...found.values()];
}

export function insertTake(d, at, text, audioClipId, prosody) {
  if (!text.trim()) return d;
  const left = d.text.slice(0, at), right = d.text.slice(at);
  const lead = /\S$/.test(left) ? ' ' : '';
  const tail = /^\S/.test(right) ? ' ' : '';
  const next = revise(d, left + lead + text + tail + right);
  return { ...next,
    gaps: [...next.gaps, ...guessGaps(text, prosody, left.length + lead.length)],
    takes: [...d.takes, { text, audioClipId }],
  };
}
