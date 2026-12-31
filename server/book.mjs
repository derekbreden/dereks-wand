import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { analyzeDraft } from './book-language.mjs';

const run = promisify(execFile);
const key = word => word.normalize('NFC').toLowerCase();
const channels = new Set(['tapped', 'transcribed', 'edited_transcript']);

const defaultProfile = {
  id: 'personal', name: 'My Book', author: 'Derek', syntax: 'derek',
  books: [{ name: 'Charms', author: 'Derek', path: 'harness/memory/global/charms.md', repo: 'harness' }],
  lexicon: 'harness/tools/charm-lint/spoken_lexicon.json',
};

function badRequest(message) {
  throw Object.assign(new Error(message), { statusCode: 400 });
}

function checkWord(word) {
  if (typeof word !== 'string' || !word.trim() || word.length > 160 || /[\p{Cc}\u2028\u2029]|\[\[|\]\]/u.test(word)) {
    badRequest('Choose a word, phrase or mark on one line, without the outer brackets.');
  }
  return word.trim();
}

// Join soft wraps in prose. Keep paragraph breaks, quotations and numbered steps.
function prose(text) {
  return text.trim().replace(/\x60([^\x60\n]+)\x60/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/([^\n])\n(?!\s*\n|[-*>] |\d+\. )\s*/g, '$1 ');
}

// Read the headings in the Book itself. Do not keep a second vocabulary in the app.
function readMarkdown(text, source) {
  const rows = [];
  const headings = [...text.matchAll(/^##[ \t]+(.+)$/gm)];
  for (const [i, heading] of headings.entries()) {
    const start = heading.index + heading[0].length;
    const body = text.slice(start, headings[i + 1]?.index).split(/^---\s*$/m, 1)[0];
    const marks = [...body.matchAll(/^\*\*([^*\n]+)\*\*(?:[ \t]+\([^\n]*?\))?[ \t]+·[ \t]*/gm)];
    const fields = new Map();
    for (const [j, match] of marks.entries()) {
      const raw = body.slice(match.index + match[0].length, marks[j + 1]?.index).trim();
      fields.set(match[1], { text: prose(raw), raw, index: match.index });
    }
    const action = fields.get('Do') ?? fields.get('Working reading') ?? fields.get('Definition');
    const definition = action?.text || prose(body);
    if (!definition) continue;
    const context = ['In context', 'Where', 'One use'].map(field => fields.get(field)?.text).filter(Boolean).join('\n\n');
    const evidence = fields.get('Evidence')?.raw ?? fields.get(source.author + "'s definition")?.raw ??
      [...fields].find(([name]) => name.startsWith(source.author + ','))?.[1].raw;
    const line = text.slice(0, start + (action?.index ?? 0)).split('\n').length;
    for (const word of heading[1].split(/\s+\/\s+/).map(s => s.trim()).filter(Boolean)) {
      const charm = { word, definition, context: context || undefined, open: fields.get('Open')?.text,
        author: source.author, book: source.name };
      rows.push({ charm, evidence, line, source });
    }
  }
  return rows;
}

function readLexicon(text, source) {
  const rows = [];
  for (const entry of JSON.parse(text).entries ?? []) {
    const word = entry.spelled_tapped || entry.key;
    const definition = entry.agent_reading?.when_tapped || entry.thought;
    if (typeof word !== 'string' || !word.trim() || typeof definition !== 'string') continue;
    const charm = { word, definition, context: entry.agent_reading?.when_voice_asr_only, open: entry.open,
      author: source.author, book: source.name };
    const heard = [...(entry.heard_asr || []), entry.thought].filter(item => typeof item === 'string');
    rows.push({ charm, evidence: entry.evidence?.join('\n'), heard, source });
  }
  return rows;
}

// Only the owner's local profile can name files. A request can never pick a path or repo.
function readProfile(stateDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(stateDir, 'language-book.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return defaultProfile;
    throw new Error('Check the format of language-book.json.', { cause: error });
  }
}

function liveLayer(rootDir, source, read) {
  const file = path.resolve(rootDir, source.path);
  let stamp;
  let rows = [];
  return () => {
    try {
      const stat = fs.statSync(file);
      const next = [stat.ino, stat.mtimeMs, stat.size].join(':');
      if (stamp !== next) {
        rows = read(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), source);
        stamp = next;
      }
      return rows;
    } catch {
      // Missing subscriptions and in-progress edits must never block drafting.
      return [];
    }
  };
}

// Trace only a preconfigured Book line, offline. Never forward a raw commit message,
// repository path, session or the contents of a cross-repository hop to the client.
async function trace(rootDir, row) {
  if (!row?.line || !row.source.repo) return [];
  const cwd = path.resolve(rootDir, row.source.repo);
  const file = path.relative(cwd, path.resolve(rootDir, row.source.path));
  if (file.startsWith('..') || file.startsWith('-') || path.isAbsolute(file)) return [];
  const history = [];
  let scratch;
  try {
    // git why tries to fetch notes even offline. Git clears FETCH_HEAD before
    // checking protocol permissions. Give it a disposable worktree directory
    // so looking up a word can never clobber the owner's last fetch.
    const repo = path.join(cwd, '.git');
    const head = fs.readFileSync(path.join(repo, 'HEAD'));
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'wand-why-'));
    fs.writeFileSync(path.join(scratch, 'HEAD'), head);
    fs.writeFileSync(path.join(scratch, 'commondir'), repo + '\n');
    const options = {
      cwd, timeout: 3000, maxBuffer: 512 * 1024,
      env: { ...process.env, PATH: path.join(os.homedir(), '.local/bin') + ':' + process.env.PATH,
        GIT_DIR: scratch, GIT_WORK_TREE: cwd, GIT_INDEX_FILE: path.join(repo, 'index'),
        GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    };
    const { stdout } = await run('git', ['why', file, String(row.line), '--json'], options);
    for (const hop of JSON.parse(stdout).hops) {
      if (hop.path !== file || !/^[0-9a-f]{40,64}$/.test(hop.commit) || /^0+$/.test(hop.commit)) break;
      history.push({
        word: row.charm.word, book: row.charm.book, author: hop.model || row.charm.author,
        definition: hop.experience || hop.subject,
        context: hop.derived_from?.note || hop.begins_here?.note || undefined, commit: hop.commit,
      });
      if (hop.derived_from?.repo || hop.derived_from?.unresolved) break;
    }
    // A date without a time becomes yesterday evening on Derek's phone.
    if (history.length) {
      const args = ['log', '--no-walk', '--format=%H %at', ...history.map(item => item.commit)];
      const dates = (await run('git', args, options)).stdout.trim().split('\n');
      const when = new Map(dates.map(line => line.split(' ')));
      for (const item of history) item.createdAt = Number(when.get(item.commit)) * 1000 || undefined;
    }
  } catch {
    // With no git-why, no checkout or no connection, the Book's own evidence still works.
  } finally {
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  }
  return history;
}

function roughReading(word, context) {
  const phrase = '[[' + word + ']]';
  const index = context.indexOf(phrase);
  if (index !== -1) {
    const after = context.slice(index + phrase.length);
    const meaning = after.match(/^\s*(?:(?:means?|is|says?)\s+|[:=—]\s*)([^\r\n]+)/i)?.[1]?.trim();
    if (meaning) return meaning.slice(0, 2000);
    const before = context.slice(context.lastIndexOf('\n', index) + 1, index);
    const line = (before + word + after.split('\n', 1)[0]).trim();
    if (line !== word && line.length <= 500) return line;
  }
  return context ? 'Use “' + word + '” the way I used it here.' : 'Use “' + word + '” again with this same meaning.';
}

export function createBook({
  stateDir = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local/state/think'),
  rootDir = process.env.THINK_ROOT_DIR || path.join(os.homedir(), 'Developer'),
  profile = readProfile(stateDir),
} = {}) {
  const { id = 'personal', name = 'My Book', author = 'Me', books = [], syntax = 'derek', lexicon } = profile;
  if (!/^[a-z0-9_-]{1,64}$/i.test(id)) throw new Error('Invalid Book profile id.');
  const layers = books.map(source => liveLayer(rootDir, { author, name: 'Charms', ...source }, readMarkdown));
  if (lexicon) layers.unshift(liveLayer(rootDir, { author, name: 'Spoken words', path: lexicon }, readLexicon));

  // Private changes are separate from the shared, read-only Books. One append per
  // revision. Replaying them never touches the checkout, even for borrowed words.
  const dir = path.join(stateDir, 'book', id);
  const log = path.join(dir, 'revisions.jsonl');
  const revisions = new Map();
  function index(revision) {
    const k = key(revision.word);
    if (!revisions.has(k)) revisions.set(k, []);
    revisions.get(k).push(revision);
  }
  let separator = '';
  if (fs.existsSync(log)) {
    const contents = fs.readFileSync(log, 'utf8');
    if (contents && !contents.endsWith('\n')) separator = '\n';
    for (const line of contents.split('\n')) {
      if (!line.trim()) continue;
      try { index(JSON.parse(line)); } catch { /* Ignore a torn append, preserving all other revisions. */ }
    }
  }

  function registry() {
    const rows = new Map();
    for (const layer of layers) {
      for (const row of layer()) rows.set(key(row.charm.word), row);
    }
    const charms = new Map(Array.from(rows, ([k, row]) => [k, row.charm]));
    for (const [k, history] of revisions) {
      const { derivedFrom, ...charm } = history.at(-1);
      // A newly supplied real definition outranks an earlier placeholder.
      if (!charm.provisional || !charms.has(k)) charms.set(k, charm);
    }
    return { rows, charms };
  }

  function list() {
    return { charms: [...registry().charms.values()], name, author, syntax };
  }

  function define({ word: raw, context = '', definition, origin = 'tapped' } = {}) {
    const word = checkWord(raw);
    if (typeof context !== 'string' || context.length > 250_000) badRequest('The context is too long.');
    if (definition != null && (typeof definition !== 'string' || definition.length > 32_000)) {
      badRequest('Use up to 32,000 characters for a definition.');
    }
    if (!channels.has(origin)) badRequest('Unknown input channel.');
    const k = key(word);
    const { rows, charms } = registry();
    const current = charms.get(k);
    const value = definition?.trim();
    if (current && (!value || (value === current.definition && !current.provisional))) return { charm: current };
    const history = revisions.get(k) || [];
    const previous = history.at(-1);
    const source = rows.get(k);
    const charm = {
      word: current?.word ?? word, definition: value || roughReading(word, context),
      context: context || current?.context, provisional: !value,
      open: value ? undefined : 'What should happen next time you use it?',
      version: 'v0.' + (history.length + 1), book: name, author, origin, createdAt: Date.now(),
      id: randomUUID(), previousId: previous?.id,
    };
    // Keep the borrowed wording even if its Book moves or is later revised.
    const derivedFrom = source && current === source.charm ? { ...current, context: source.evidence || current.context } : undefined;
    const revision = { ...charm, derivedFrom };
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(log, separator + JSON.stringify(revision) + '\n', { mode: 0o600, flush: true });
    separator = '';
    index(revision);
    return { charm };
  }

  async function why(raw) {
    const k = key(checkWord(raw));
    const row = registry().rows.get(k);
    const history = [];
    for (const { derivedFrom, ...charm } of (revisions.get(k) ?? []).slice().reverse()) {
      history.push(charm);
      if (derivedFrom && (derivedFrom.definition !== row?.charm.definition || derivedFrom.book !== row?.charm.book)) {
        history.push(derivedFrom);
      }
    }
    if (row) {
      const source = { ...row.charm, context: row.evidence || row.charm.context };
      if (history[0]?.provisional) history.unshift(source);
      else history.push(source);
      history.push(...await trace(rootDir, row));
    }
    return { history };
  }

  function parse({ text = '', spans = [] } = {}) {
    if (typeof text !== 'string' || text.length > 250_000) badRequest('Use up to 250,000 characters for a draft.');
    const { rows, charms } = registry();
    const heard = new Map();
    for (const row of rows.values()) {
      for (const surface of row.heard ?? []) heard.set(key(surface), row.charm.word);
    }
    return analyzeDraft(text, Array.isArray(spans) ? spans : [], charms, heard, syntax);
  }

  function analyze(draft) {
    const { declarations, ...result } = parse(draft);
    return result;
  }

  // Drafting is read-only until a tap or a cast. Keep a bounded, verbatim
  // passage with each new word, even for an order with very large quotes.
  function rememberDeclarations({ text = '', spans = [] } = {}) {
    const charms = [];
    if (typeof text !== 'string' || !text.includes('[[')) return { charms };
    const seen = new Set();
    const { declarations } = parse({ text, spans });
    for (const { word, start, end, spoken } of declarations) {
      const k = key(word);
      if (seen.has(k)) continue;
      seen.add(k);
      const span = Array.isArray(spans) && spans.find(s => s?.start <= start && start < s.end);
      const origin = spoken ? 'transcribed' : channels.has(span?.origin) ? span.origin : 'tapped';
      let left = Math.max(0, Math.min(start - 1024, text.length - 4096));
      let right = Math.min(text.length, left + 4096);
      if (/[\uDC00-\uDFFF]/.test(text[left])) left++;
      if (/[\uDC00-\uDFFF]/.test(text[right])) right--;
      const context = text.slice(left, right);
      if (end > right) continue;
      charms.push(define({ word, context, origin }).charm);
      if (charms.length === 16) break;
    }
    return { charms };
  }

  function voicePrompt() {
    const { rows, charms } = registry();
    // An unconfirmed stub can be an accidental selection. Do not send it to ASR.
    const words = [...charms.values()].filter(c => !c.provisional).map(c => c.word);
    const variants = [...rows.values()].flatMap(row => row.heard || []);
    let vocabulary = '';
    for (const word of new Set([...variants, ...words])) {
      if (word.length > 64 || !/\p{L}/u.test(word)) continue;
      if (vocabulary.length + word.length + 2 > 600) break;
      vocabulary += (vocabulary ? ', ' : '') + word;
    }
    return vocabulary;
  }

  return { list, define, why, analyze, voicePrompt, rememberDeclarations };
}
