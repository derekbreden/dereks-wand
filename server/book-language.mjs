// Phase 1 and 2 of the command language, in UTF-16 offsets shared by textareas
// and NSTextStorage. Never rewrite text, bind a reference or gate a cast here.
const PAIRS = new Map([['[[', ']]'], ['((', '))'], ['(', ')'], ['!!', '!!'], ['~~', '~~'],
  ['*', '*'], ['**', '**'], ['***', '***'], ['"', '"'], ['“', '”']]);
const META = /\b(?:document|format|pattern|syntax|notation|use of|without|called|empty|literal|brackets?|parens?|parenthes(?:is|es)|mark|delimiters?|form|means?)\b/i;
const MENTION = /\b(?:about|word|called|term|charm|keyword|key word|means?|meaning of|define|defining|defined|like|thought|use of|format for|new|bare)\s+$/i;
const PRIOR_USE = /\b(?:last\s+true|(?:was|is)\s+the\s+first)\s+$/i;
// An equality or a definition of a pair names its operands. Test only
// this occurrence so a later call on the same line stays a call.
export function comparingNames(before, after) {
  // "You missed my first phh. phh" points back once, then asks again.
  // Keep "my first photos" available as a request in its own right.
  if (/\b(?:ignor(?:e|ed|ing)|miss(?:ed|ing)?)\s+(?:my|our)\s+(?:first|earlier|previous|original|last)\s+$/i.test(before)) return true;
  return /^(?:[ \t]*={2,3}[ \t]*[\p{L}\p{N}_-]+|[ \t]+(?:or|and)[ \t]+[\p{L}\p{N}_-]+[ \t]+(?:mean\b|are[ \t]+(?:aliases|the[ \t]+(?:combination|same))\b))/iu.test(after)
    || /[\p{L}\p{N}_-]+[ \t]*={2,3}[ \t]*$/u.test(before)
    || (/[\p{L}\p{N}_-]+[ \t]+(?:or|and)[ \t]+$/iu.test(before)
        && /^[ \t]+(?:mean\b|are[ \t]+(?:aliases|the[ \t]+(?:combination|same))\b)/i.test(after));
}
// Naming a command and using it can happen in the very same line.
export function namesCommand(before, after, name, charms) {
  if (comparingNames(before, after)) return true;
  // In “point X at Y” both names are being taught. Check the other name
  // so “point me at photos” can still use the photos command.
  const other = /\bpoint\s+$/i.test(before)
    ? after.match(/^\s+at\s+([\p{L}\p{N}_-]+)/iu)
    : before.match(/\bpoint\s+([\p{L}\p{N}_-]+)\s+at\s+$/iu);
  if (other && charms?.has(key(other[1]))) return true;
  if (key(name) === 'fix' && /\b(?:the|a|this|that|my|your|our|do not|don['’]t|did you)\s+$/i.test(before)) return true;
  return /\b(?:the|a|this|that|my|your|our)\s+command\s+$/i.test(before)
    || (/\b(?:have|had|has|got)\s+(?:(?:any|no|the|enough|some|much|more)\s+)?context\s+for\s+$/i.test(before)
        && /^(?:[ \t]+(?:whatsover|whatsoever))?[ \t]*\?/i.test(after))
    || (/\b(?:the|a|this|that|my|your|our)\s+$/i.test(before) && /^\s+(?:command|charm)\b/i.test(after))
    || (/\bwhat\s+does\s+$/i.test(before) && /^\s+(?:mean|do)\b/i.test(after))
    || (/\bwhat\s+is\s+$/i.test(before) && /^\s*\?/.test(after));
}
// Only paired single quotes are quotations. Leave I'm, I’d and possessives alone.
export const SINGLE_QUOTES = /(?<![\p{L}\p{N}\p{M}_])'(?!\s)(?:[^']|(?<=[\p{L}\p{N}])'(?=[\p{L}\p{N}]))*'(?![\p{L}\p{N}\p{M}_])|‘(?:[^‘’]|(?<=[\p{L}\p{N}])’(?=[\p{L}\p{N}]))*’(?![\p{L}\p{N}\p{M}_])/gu;
const TAIL = /\b(?:I intend to|in order to|so that I|going to|trying to|want to|need to|have to)\s*$/i;
const LEXICAL = /\b(?:get remember why|(?:agent|button|word|line|file|item|note)[’']s\s+(?:have|are|were|can|don[’']t|aren[’']t|seem|reach))\b/gi;
const key = word => word.normalize('NFC').toLowerCase();
const blank = s => ' '.repeat(s.length);
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const VOICE = 1, SPELL = 2, EDITED = 3;
const INSIDE = 1, WITHDRAWN = 2, QUOTED = 4, INVALID = 8;

function maskLines(text) {
  let fence = '';
  return text.split('\n').map(line => {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (marker && !fence && !line.startsWith('~~~~')) {
      fence = marker[1];
      return blank(line);
    }
    if (fence) {
      if (marker?.[1].startsWith(fence) && !line.slice(marker[0].length).trim()) fence = '';
      return blank(line);
    }
    if (/^\s*>/.test(line)) return blank(line);
    return line.replace(/`[^`]*`|https?:\/\/\S+/gi, blank).replace(SINGLE_QUOTES, s => '\uFFFC'.repeat(s.length));
  });
}

function markChannels(scan, spans) {
  const channels = new Uint8Array(scan.length);
  let cursor = 0;
  for (const span of spans) {
    if ((span?.origin === 'transcribed' || span?.origin === 'edited_transcript')
      && Number.isInteger(span.start) && Number.isInteger(span.end)
      && span.start >= cursor && span.start < span.end) {
      channels.fill(span.origin === 'transcribed' ? VOICE : EDITED, span.start, span.end);
      cursor = span.end;
    }
  }
  // Older dictation clients put the transcript *after* the empty parentheses.
  let start = -1, end = 0;
  for (const m of scan.matchAll(/^[ \t]*\(\)[ \t]+(?=[^=\s])|\n\n|\b(?:(?:speak a|start|begin) spell|that is a spell|end spell)\b/gim)) {
    if (m[0] === '\n\n') start = -1;
    else if (m[0].trim() === '()') {
      if (m.index < end) continue;
      const next = scan.indexOf('\n\n', m.index);
      end = next < 0 ? scan.length : next;
      channels.fill(VOICE, m.index, end);
    } else if (m[0].toLowerCase() === 'end spell') {
      if (start >= 0) {
        for (let i = start; i < m.index; i++) {
          if (channels[i] === VOICE || channels[i] === EDITED) channels[i] = SPELL;
        }
      }
      start = -1;
    } else start = m.index + m[0].length;
  }
  return channels;
}

function spellings(names) {
  // Longest phrase wins. Names ending in a mark (e.g. word.) stand alone.
  const bare = [], pauses = [];
  const wholeLine = new Set();
  for (const word of new Set(names)) {
    if (!word || word.length > 160) continue;
    if (word === '...' || word === '…') pauses.push(escape(word));
    else if (!/[\p{L}\p{N}\p{M}_]$/u.test(word)) wholeLine.add(word);
    else bare.push(word);
  }
  // Keyboards alternate straight and curved apostrophes inside a contraction.
  // Only match them between letters. Quotation marks still delimit quotations.
  const choices = bare.sort((a, b) => b.length - a.length)
    .map(word => escape(word).replace(/(?<=\p{L})['’](?=\p{L})/gu, "['’]")).join('|');
  const alternatives = [...pauses];
  if (choices) alternatives.push(String.raw`(?<![\p{L}\p{M}\p{N}_-])(?:${choices})(?![\p{L}\p{M}\p{N}_-])`);
  const pattern = alternatives.length ? new RegExp(alternatives.join('|'), 'giu') : null;
  return { pattern, wholeLine };
}

// An aside can spell out the preceding word. Let the Book supply it only
// when it actually says the same thing. Nothing about "please" or the
// position of a clause tells us whether the writer could have omitted it.
function expansions(text, tokens, charms, masked, channels) {
  const added = [];
  const comparable = s => key(s.trim().replace(/[.!]$/, '').replace(/\s+/g, ' '));
  let previous;
  for (const part of tokens) {
    const { start, end, kind } = part;
    if (kind === 'charm') {
      previous = !masked[start] && !channels[start] ? part : undefined;
      continue;
    }
    if (kind !== 'aside' || !previous || previous.end > start || end - start > 256
        || text.slice(previous.end, start).trim() || text[end - 1] !== ')'
        || masked[start] || channels.subarray(start, end).some(Boolean)) continue;
    const known = charms.get(key(previous.word));
    if (!known || known.provisional) continue;
    const aside = text.slice(start + 1, end - 1).trim();
    if (!/\s/.test(aside) || /[()\[\]!~*`"“”]/.test(aside)) continue;
    const clause = known.definition.split(/[.,;\n]/, 1)[0];
    const same = comparable(aside) === comparable(clause);
    if (!same) {
      const pair = /[“"]([^”"]+)[”"]\s+and\s+[“"]([^”"]+)[”"]\s+(?:(?:take|send) you to|mean|give you|have) the same\b/gi;
      const matches = [...(known.context || '').matchAll(pair)].some(([, short, long]) =>
        comparable(long) === comparable(short + ' (' + aside + ')') &&
        comparable(short).endsWith(comparable(previous.word)) &&
        comparable(text.slice(0, previous.end)).endsWith(comparable(short)));
      if (!matches) continue;
    }
    added.push({ start, end, kind: 'implicit',
      note: 'Your Book already gives me “' + aside + '” when you say “' + previous.word + '”.' });
  }
  return added;
}

export function analyzeDraft(text, spans, charms, heard, syntax) {
  if (!text.trim()) return { tokens: [], warnings: [], readings: [], declarations: [], blocking: false };
  const lines = maskLines(text);
  const scan = lines.join('\n');
  const channels = markChannels(scan, spans);
  const masked = new Uint8Array(text.length);
  const strict = syntax !== 'plain';
  const tokens = [], warnings = [], stack = [], declarations = [];
  const introduced = new Map();
  const readings = new Map();
  const continued = new Set();
  const token = (start, end, kind, word) => {
    if (tokens.length < 4096 && end > start) tokens.push({ start, end, kind, ...(word ? { word } : {}) });
  };
  function warn(start, length, code, message, fix) {
    if (warnings.length >= 100 || start >= text.length) return;
    // Keep real delimiter failures in voice. Suppress tapped spelling advice.
    if (channels[start] === VOICE && !['E101', 'E102', 'E104', 'E106', 'W208', 'W209'].includes(code)) return;
    warnings.push({ start, end: Math.min(text.length, start + length), code, message, fix });
  }
  function mark(start, end, flag) {
    for (let i = start; i < end; i++) masked[i] |= flag;
  }

  const namesEmptyForm = new Map();
  function boundary(start, line) {
    token(start, start + 1, 'boundary');
    if (!scan.slice(start + 1).trim()) return;
    let prev = line - 1;
    while (prev >= 0 && !lines[prev].trim()) prev--;
    continued.add(prev);
  }
  function close({ op, start, line, nested }, end) {
    // A later close can make this a question about dropping the aside.
    // It cannot move the fixed line between the two writing fields.
    if (op === '(' && (!start || text[start - 1] === '\n') &&
        text.slice(start, start + lines[line].length).trimEnd() === '(') boundary(start, line);
    const inner = scan.slice(start + op.length, end - PAIRS.get(op).length);
    const length = end - start;
    if (op === '"' || op === '“') {
      mark(start, end, QUOTED);
      return;
    }
    if (!inner.trim()) {
      // All it holds is code or an address, or it belongs to a name in code.
      if (text.slice(start + op.length, end - PAIRS.get(op).length).trim()) {
        if (op[0] === '(') token(start, end, op === '((' ? 'persistent' : 'aside');
        return;
      }
      if (op === '(' && /[\p{L}\p{N}_]/u.test(scan[start - 1] || '')) return;
      // An empty (( )) or [[ ]] is how he names the mark itself.
      if (warnings.length >= 100 || op === '((' || op === '[[') return;
      const empty = scan.slice(start, end);
      if (!namesEmptyForm.has(line)) {
        namesEmptyForm.set(line, META.test(lines[line]) || /\(\)\s+(?:as|is|are|for|marks?)\b/i.test(lines[line]));
      }
      if (op === '(' && channels[start] === VOICE && /^\s*\(\)\s+\S/.test(lines[line])) {
        warn(start, length, 'W208', 'The words came after ().', 'Reading the paragraph as a spoken aside.');
      } else if (['!!', '~~'].includes(op) || !namesEmptyForm.get(line)) {
        warn(start, length, 'E103', 'Nothing inside ' + empty.trim().slice(0, 8) + '.', 'Add the words or name the mark.');
      }
      return;
    }
    if (op === '[[') {
      const word = inner.trim();
      if (nested || /\[\[|\]\]/.test(word)) {
        mark(start, end, INVALID);
        if (nested && charms.has(key(word))) {
          warn(start, length, 'W207', word + ' is already in your Book.', 'Use its name without brackets.');
        }
        return;
      }
      if (word.length > 160 || /[\p{Cc}\u2028\u2029]/u.test(word)) {
        warn(start, length, 'W203', 'This reads like a whole request.', 'Use ((…)) for what you only want to say once.');
        return;
      }
      const known = charms.get(key(word));
      token(start, end, known ? 'charm' : 'new', known?.word ?? word);
      mark(start, end, INSIDE);
      if (!known && introduced.size < 128 && !introduced.has(key(word))) introduced.set(key(word), end);
      if (!known && word.split(/\s+/).length > 4) {
        warn(start, length, 'W203', 'A phrase to use again?', 'Use ((…)) for what you only want to say once.');
      } else if (word === '...' || word === '…') {
        if (!stack.some(parent => parent.op === '~~')) {
          warn(start, length, 'W206', 'The pause can also mean a blank to fill.', 'Use [[]] to name the brackets.');
        }
      } else if (known && !known.provisional) {
        warn(start, length, 'W207', word + ' is already in your Book.', 'Keep the brackets to refine it, or use it bare.');
      }
      return;
    }
    if (op === '((' && inner.trim() !== inner) {
      warn(start, length, 'W201', 'Which words does this go with?', 'Close the space just inside the parentheses.');
    }
    if (op === '~~') mark(start, end, WITHDRAWN);
    const opposite = op === '!!' ? '~~' : op === '~~' ? '!!' : '';
    if (opposite && inner.trim().startsWith(opposite) && inner.trim().endsWith(opposite)) {
      warn(start, length, 'E104', 'Both required and crossed out.', 'Keep the mark you mean to act on.');
    }
    token(start, end, op === '((' ? 'persistent' : op === '(' ? 'aside' : 'operator');
  }

  let offset = 0;
  for (const [line, source] of lines.entries()) {
    if (!/[\[\](!~*"“”)]/.test(source)) { offset += source.length + 1; continue; }
    let skip = -1;
    for (const match of source.matchAll(/\[\[\[|\[\[|\]\]|\(\(|[()]|!!|~~|\*{1,3}|["“”]/g)) {
      const op = match[0];
      const start = offset + match.index;
      if (start < skip) continue;
      const top = stack.at(-1);
      // In “which 65" Bravia” the mark is inches. A quotation never opens on a number,
      // and one that is open keeps the last mark to close with.
      if (op === '"' && /\d/.test(scan[start - 1] || '')
        && (top?.op !== '"' || source.slice(match.index + 1).split('"').length % 2 === 0)) continue;
      // Quoted names and code are mentions, not instructions.
      if (top && ['"', '“'].includes(top.op)) {
        if (op === top.closer) close(stack.pop(), start + op.length);
        continue;
      }
      if (!strict && !['"', '“', '”'].includes(op)) continue;
      // Three touching opens could start either (((a))b) or (((a)b)).
      // A pair closing first puts the standing order INSIDE the aside.
      // Keep the original grouping when all three close together.
      if (op === ')' && top?.op === '(' && stack.at(-2)?.op === '((' &&
          stack.at(-2).start + 2 === top.start && scan[start + 1] === ')') {
        let end = start + 2;
        while (scan[end] === ')') end++;
        if ((end - start) % 2 === 0) {
          Object.assign(stack.at(-2), { op: '(', closer: ')' });
          Object.assign(top, { op: '((', closer: '))', start: top.start - 1 });
        }
      }
      if (top && (op === top.closer || (top.op === '((' && op === ')' && scan[start + 1] === ')'))) {
        skip = start + top.closer.length;
        close(stack.pop(), skip);
        continue;
      }
      const nested = op === '[[' && stack.some(item => item.op === '[[');
      if (op === '[[[' || nested) {
        warn(start, op.length, 'E106', 'A charm inside another charm.', 'Put [[one]] beside [[another]].');
        if (op === '[[[') continue;
      }
      if (!PAIRS.has(op)) {
        if (op === ')' && /(?:\d|[:;]-?)$/.test(scan.slice(Math.max(0, start - 2), start))) continue; // 1) or :)
        const count = op === ')' && scan[start + 1] === ')' ? 2 : op.length;
        const closer = scan.slice(start, start + count);
        const index = stack.findLastIndex(item => item.closer === closer);
        warn(start, count, 'E102', 'Unexpected ' + closer + '.',
          index >= 0 ? 'Close ' + top.closer + ' first.' : 'Check the opening mark or remove ' + closer + '.');
        if (index >= 0) stack.length = index;
        skip = start + count;
        continue;
      }
      const previous = scan[start - 1] || '';
      if (op === '*' && /[\p{L}\p{N}]/u.test(previous)) {
        token(start, start + 1, 'operator'); // word* is an erratum.
        continue;
      }
      if (op === '*' && /\s|^$/.test(scan[start + 1] || '')) {
        if (source.slice(0, match.index).trim()) warn(start, 1, 'E105', 'A star on its own.', 'Put it next to the word.');
        continue;
      }
      if (op === '!!' && /[\p{L}\p{N}]/u.test(previous) && !source.includes('!!', match.index + 2)) continue;
      if (stack.length < 64) stack.push({ op, start, line, closer: PAIRS.get(op), nested });
    }
    offset += source.length + 1;
  }
  for (const { op, start, line, closer } of stack) {
    if (op === '(' || op === '((') {
      if (op === '(' && !scan.slice(scan.lastIndexOf('\n', start) + 1, start).trim()) {
        boundary(start, line);
      } else {
        token(start, text.length, op === '((' ? 'persistent' : 'aside');
      }
      continue;
    }
    if (op === '~~') mark(start, text.length, WITHDRAWN);
    if (op === '"' || op === '“') mark(start, text.length, QUOTED);
    if (op === '[[') mark(start, text.length, INSIDE);
    warn(start, op.length, 'E101', 'Missing ' + closer, 'Close the ' + op + ' with ' + closer);
  }

  const { pattern, wholeLine } = spellings([...charms.keys(), ...heard.keys(), ...introduced.keys()]);
  const last = lines.findLastIndex(line => line.trim());
  offset = 0;
  for (const [line, source] of lines.entries()) {
    const base = offset;
    offset += source.length + 1;
    const trimmed = source.trim();
    if (!trimmed) continue;
    if (source.length === 1 && !['=', '…'].includes(source)) {
      const k = key(source);
      if (!charms.has(k) && !introduced.has(k)) continue;
    }
    const isolated = wholeLine.has(key(trimmed));
    const matches = isolated ? [{ 0: trimmed, index: source.indexOf(trimmed) }] : (pattern ? source.matchAll(pattern) : []);
    for (const m of matches) {
      const start = base + m.index;
      if (masked[start] & (INSIDE | QUOTED)) continue;
      const k = key(m[0]);
      const charm = charms.get(k) ??
        charms.get(k.replace(/(?<=\p{L})’(?=\p{L})/gu, "'")) ??
        charms.get(k.replace(/(?<=\p{L})'(?=\p{L})/gu, "’"));
      const word = charm?.word ?? (channels[start] && heard.get(k));
      if (!word && !(introduced.get(k) <= start)) continue;
      const end = start + m[0].length;
      const before = source.slice(Math.max(0, m.index - 64), m.index);
      // "Since the last true … on Tuesday" dates an earlier order, even with "on".
      if (PRIOR_USE.test(before) || namesCommand(before, source.slice(m.index + m[0].length), m[0], charms)) continue;
      if (MENTION.test(before) && !/^\s+on\b/i.test(scan.slice(end, end + 12))) {
        if (strict) warn(start, m[0].length, 'W204', 'Reading this as a mention.', 'Use “' + m[0] + '” to make that clear.');
        continue;
      }
      token(start, end, word ? 'charm' : 'new', word || m[0]);
    }
    if (!strict) continue;
    let count = 0;
    const lineEnd = base + source.trimEnd().length;
    for (const m of source.matchAll(/<</g)) {
      const start = base + m.index;
      if (masked[start] & QUOTED) continue;
      if (count++) warn(start, 2, 'E107', 'Two tags on one line.', 'Move each tag onto the line it names.');
      else if (!source.slice(0, m.index).trim()) warn(start, 2, 'E105', 'No words before <<.', 'Put << after the words it labels.');
      token(start, lineEnd, 'operator');
    }
    const eq = trimmed.startsWith('=') ? source.indexOf('=') : trimmed.endsWith('=') ? source.lastIndexOf('=') : -1;
    if (eq >= 0 && !/[=!<>]=|=[=>]/.test(source.slice(Math.max(0, eq - 1), eq + 2))) {
      warn(base + eq, 1, 'E108', 'One side of = is empty.', 'Give both sides of the meaning.');
    }
    const tail = line === last && TAIL.exec(source);
    const broken = [...source.matchAll(/\b(?:could|would|should|might|must|can|will)\s+to\b/gi)];
    if (tail) broken.push(tail);
    for (const m of broken) {
      const start = base + m.index;
      if (masked[start]) continue;
      const voice = channels[start] === VOICE;
      warn(start, m[0].trim().length, voice ? 'W209' : 'E109',
        voice ? 'The transcript may have missed something.' : 'A thought may be unfinished.',
        'Check for a missing word or leave a pause with …');
    }
    // Leave a placeholder at each masked UTF-16 offset. Neither links nor
    // punctuation in a quote, withdrawn text or raw dictation count here.
    const active = source.replace(/./g, (c, i) =>
      masked[base + i] || channels[base + i] === VOICE || c !== text[base + i] ? '\uFFFC' : c);
    if (!/[()\[\]:,]| - | — /.test(active) && active.replaceAll('\uFFFC', ' ').trim().split(/\s+/).length >= 14) {
      const links = [...active.matchAll(/\b(?:to|for|on)\s+[a-z]{3,}\b(?!-)/gi)];
      if (links.length >= 4) warn(base + links[0].index, links[0][0].length, 'W202',
        'Several readings may fit.', 'Follow each through and try them together.');
    }
    for (const m of active.matchAll(LEXICAL)) {
      warn(base + m.index, m[0].length, 'W206', 'Two spellings may be at work.', 'Keep both readings in mind.');
    }
    const pause = /(?:…|\.\.\.)(?=\s*$|\s+[A-Z])/.exec(source);
    if (pause && !continued.has(line) && !trimmed.startsWith('....') && !masked[base + pause.index]) {
      warn(base + pause.index, pause[0].length, 'W205', 'A pause.', 'Read across it for what comes next.');
    }
  }
  tokens.sort((a, b) => a.start - b.start || b.end - a.end);
  warnings.sort((a, b) => a.start - b.start);
  for (const { start, end, word, kind } of tokens) {
    if (!word || channels[start] === VOICE || masked[start] & (WITHDRAWN | QUOTED | INVALID)) continue;
    const bracketed = text.startsWith('[[', start);
    // One spelling correction marks an entire clip as edited. Its other
    // ordinary words must not start carrying private definitions as a result.
    if (!bracketed && channels[start] === EDITED) continue;
    if (bracketed) {
      const before = scan.slice(Math.max(0, start - 64), start);
      if (namesCommand(before, scan.slice(end), word, charms)) continue;
      if (MENTION.test(before) || /\b(?:document|describe|discuss|syntax|example of)\s+$/i.test(before)) continue;
      if (kind === 'new' && text.slice(start + 2, end - 2).trim() === word) {
        declarations.push({ word, start, end, spoken: channels[start] === SPELL });
      }
    }
    const charm = charms.get(key(word));
    if (charm?.id && !charm.provisional) readings.set(charm.id, { word: charm.word, definition: charm.definition });
  }
  if (strict) {
    const echoes = expansions(text, tokens, charms, masked, channels);
    if (echoes.length) {
      tokens.push(...echoes.slice(0, 4096 - tokens.length));
      tokens.sort((a, b) => a.start - b.start || b.end - a.end);
    }
  }
  return { tokens, warnings, readings: [...readings.values()], declarations, blocking: false };
}
