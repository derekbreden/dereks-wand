import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { formatAttachmentPathsNote } from '../attachments.mjs';
import { withDefaultEffort } from './effort.mjs';
import { querySqliteJson } from './sqlite.mjs';
import { plainTitle, scratchFolder } from './glass.mjs';
import { isSyntheticUserEntry, readUserMessage, sanitizeHumanUserText } from './user-text.mjs';

const execFileAsync = promisify(execFile);

export const id = 'claude';
export const label = 'Claude Code';

const HOME = os.homedir();
const DEFAULT_CWD = process.env.THINK_ROOT_DIR || path.join(HOME, 'Developer');
const CLAUDE_BIN_CANDIDATES = [
  path.join(HOME, '.local', 'bin', 'claude'),
  path.join(HOME, 'Library', 'Application Support', 'Claude', 'claude-code-fixed', 'a', 'claude.app', 'Contents', 'MacOS', 'claude'),
  path.join(HOME, 'Library', 'Application Support', 'Claude', 'claude-code-fixed', 'b', 'claude.app', 'Contents', 'MacOS', 'claude'),
];
const LOCKBOX_BIN = path.join(HOME, '.local/bin/lockbox');
const CLAUDE_PROJECTS_DIR = path.join(HOME, '.claude', 'projects');
const TRANSCRIPT_INDEX_DB = path.join(HOME, '.local', 'share', 'transcript-index', 'index.db');

const CLAUDE_MODELS = [
  { id: 'opus', label: 'Claude Opus (Latest)', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], default: true },
  { id: 'sonnet', label: 'Claude Sonnet (Latest)', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { id: 'haiku', label: 'Claude Haiku (Latest)', efforts: ['low', 'medium', 'high'] },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
].map(withDefaultEffort);

let cachedClaudeBin = null;
let cachedClaudeBinVersion = '';
let cachedClaudeBinAt = 0;
const CLAUDE_BIN_CACHE_TTL_MS = 5 * 60 * 1000;

let cachedAuth = null;
let cachedAuthAt = 0;
const AUTH_CACHE_TTL_MS = 5 * 60 * 1000;
const CLAUDE_VERSION_TIMEOUT_MS = 6000;
// Signing in over a phone's hotspot is slow, and giving up loses his order.
const CLAUDE_AUTH_TIMEOUT_MS = 60_000;

function parseSemverTuple(raw) {
  const match = String(raw || '').match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return [0, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemver(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

async function resolveClaudeBin(force = false) {
  if (!force && cachedClaudeBin && fs.existsSync(cachedClaudeBin) && Date.now() - cachedClaudeBinAt < CLAUDE_BIN_CACHE_TTL_MS) {
    return { bin: cachedClaudeBin, version: cachedClaudeBinVersion };
  }

  const existing = CLAUDE_BIN_CANDIDATES.filter((p) => fs.existsSync(p));
  if (existing.length === 0) {
    cachedClaudeBin = null;
    cachedClaudeBinVersion = '';
    cachedClaudeBinAt = Date.now();
    return { bin: null, version: '' };
  }

  const probed = await Promise.all(
    existing.map(async (binPath) => {
      try {
        // Fast path: symlink target like .../versions/2.1.358 already names the exact semver without spawning
        const linkTarget = fs.lstatSync(binPath).isSymbolicLink() ? fs.readlinkSync(binPath) : '';
        const linkTuple = parseSemverTuple(path.basename(linkTarget));
        if (linkTuple.some((n) => n > 0)) {
          return { binPath, verTuple: linkTuple, verStr: linkTuple.join('.') };
        }
      } catch {
        // Fall back to --version probe
      }
      try {
        const { stdout } = await execFileAsync(binPath, ['--version'], { timeout: CLAUDE_VERSION_TIMEOUT_MS });
        const raw = String(stdout || '').trim();
        const verTuple = parseSemverTuple(raw);
        const verStr = verTuple.some((n) => n > 0) ? verTuple.join('.') : raw;
        return { binPath, verTuple, verStr };
      } catch {
        return { binPath, verTuple: [0, 0, 0], verStr: '' };
      }
    }),
  );

  probed.sort((a, b) => compareSemver(b.verTuple, a.verTuple));
  const best = probed[0];
  cachedClaudeBin = best.binPath;
  cachedClaudeBinVersion = best.verStr;
  cachedClaudeBinAt = Date.now();
  return { bin: cachedClaudeBin, version: cachedClaudeBinVersion };
}

function extractJsonObject(raw) {
  const s = String(raw || '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch {
    return null;
  }
}

function sqlQuote(str) {
  return `'${String(str ?? '').replace(/'/g, "''")}'`;
}

function normalizePath(p) {
  if (!p) return '';
  let out = String(p).trim();
  if (out.length > 1 && out.endsWith('/')) out = out.slice(0, -1);
  return out;
}

function encodeClaudeProjectDir(cwd) {
  return normalizePath(cwd).replace(/[^a-zA-Z0-9-]/g, '-');
}

function isLocalResidentFile(filePath) {
  try {
    const ls = fs.lstatSync(filePath);
    if (ls.isSymbolicLink()) {
      const target = fs.readlinkSync(filePath);
      if (target.includes('Mobile Documents')) return false;
      const ts = fs.statSync(filePath);
      return ts.isFile() && (ts.size === 0 || ts.blocks > 0);
    }
    return ls.isFile() && (ls.size === 0 || ls.blocks > 0);
  } catch {
    return false;
  }
}

async function lockboxHas(name) {
  if (!fs.existsSync(LOCKBOX_BIN)) return false;
  try {
    await execFileAsync(LOCKBOX_BIN, ['has', name], { timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

async function checkAuth(force = false) {
  if (!force && cachedAuth && Date.now() - cachedAuthAt < AUTH_CACHE_TTL_MS) {
    return cachedAuth;
  }

  const { bin: claudeBin, version } = await resolveClaudeBin(force);
  let loggedIn = false;
  let authMethod = 'none';
  let authProbeSucceeded = false;
  if (claudeBin) {
    try {
      const { stdout } = await execFileAsync(claudeBin, ['auth', 'status'], { timeout: CLAUDE_AUTH_TIMEOUT_MS });
      const parsed = extractJsonObject(stdout);
      if (parsed) {
        authProbeSucceeded = true;
        loggedIn = Boolean(parsed.loggedIn);
        authMethod = parsed.authMethod || 'none';
      }
    } catch (err) {
      // non-zero exit when logged out still prints JSON on stdout sometimes
      const parsed = extractJsonObject(err?.stdout);
      if (parsed) {
        authProbeSucceeded = true;
        loggedIn = Boolean(parsed.loggedIn);
        authMethod = parsed.authMethod || 'none';
      }
    }
  }

  // Never downgrade a verified OAuth subscription to API-key fallback on a transient timeout
  if (!authProbeSucceeded && cachedAuth?.loggedIn && cachedAuth.bin === claudeBin) {
    cachedAuthAt = Date.now();
    return cachedAuth;
  }

  let hasApiKey = false;
  if (!loggedIn) {
    hasApiKey = await lockboxHas('anthropic');
  }

  const info = { loggedIn, authMethod, hasApiKey, bin: claudeBin, version };
  cachedAuth = info;
  cachedAuthAt = Date.now();
  return info;
}

export async function getStatus() {
  const auth = await checkAuth(true);
  if (!auth.bin) {
    return {
      id,
      label,
      ok: false,
      authMode: 'missing',
      detail: `Claude CLI not found at ${CLAUDE_BIN_CANDIDATES[0]}`,
      models: CLAUDE_MODELS,
    };
  }

  const verNote = auth.version ? ` v${auth.version}` : '';
  if (auth.loggedIn) {
    return {
      id,
      label,
      ok: true,
      authMode: 'oauth',
      detail: `Signed in via Claude subscription (${auth.authMethod})${verNote}`,
      models: CLAUDE_MODELS,
    };
  }

  if (auth.hasApiKey) {
    return {
      id,
      label,
      ok: true,
      authMode: 'api-fallback',
      detail: `Working via Anthropic API key (lockbox)${verNote}. Run \`claude auth login\` once for subscription billing.`,
      models: CLAUDE_MODELS,
    };
  }

  return {
    id,
    label,
    ok: false,
    authMode: 'needs-login',
    detail: 'Run `claude auth login` for subscription billing, or `lockbox set anthropic` for API fallback.',
    models: CLAUDE_MODELS,
  };
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content.trim();
  if (content && !Array.isArray(content) && typeof content === 'object') {
    if (typeof content.text === 'string') return content.text.trim();
    return '';
  }
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block);
    } else if (block && typeof block === 'object' && typeof block.text === 'string' && (!block.type || block.type === 'text')) {
      parts.push(block.text);
    }
  }
  return parts.join('\n').trim();
}

function imageBlocks(content) {
  if (!Array.isArray(content)) return [];
  return content.filter((block) => block?.type === 'image' && block.source?.type === 'base64' && block.source.data);
}

// Claude writes down what each command is for. That reads better than the command.
function toolDetail(input) {
  const inp = input && typeof input === 'object' ? input : {};
  const detail = (inp.command && inp.description) || inp.command || inp.file_path || inp.path || inp.pattern
    || inp.query || inp.url || inp.description || inp.title || inp.skill || inp.to || '';
  return typeof detail === 'string' ? detail.replace(/\s+/g, ' ').trim().slice(0, 400) : '';
}

function extractToolsFromContent(content) {
  if (!Array.isArray(content)) return [];
  const tools = [];
  for (const block of content) {
    if (!block || block.type !== 'tool_use') continue;
    const name = block.name || 'tool';
    const detail = toolDetail(block.input);
    tools.push({
      id: block.id || undefined,
      name,
      ...(detail ? { detail } : {}),
      state: 'done',
    });
  }
  return tools;
}

function extractThinkingFromContent(content) {
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (block && block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
      parts.push(block.thinking.trim());
    }
  }
  return parts.join('\n\n').trim();
}

const FAILED = /^(?:API Error\b|You've hit your [^·\n]{0,40}limit\b|Claude AI usage limit reached|Credit balance is too low|Invalid API key)/;

// Claude writes down a reply that failed as if it had said the error.
const isFailedReply = (entry, text = extractTextFromContent(entry.message?.content)) =>
  Boolean(entry.isApiErrorMessage) || (entry.message?.model === '<synthetic>' && FAILED.test(text));

function summarizeLocalClaudeFile(filePath, fallbackId) {
  let unfinished = false;
  // His order broke off, and nothing he said or Claude did came after it.
  const follow = (entry) => {
    if (entry.isSidechain) return;
    if (entry.type === 'assistant') unfinished = isFailedReply(entry);
    else if (entry.type === 'user' && unfinished && !isSyntheticUserEntry(entry)) unfinished = false;
  };
  let title = '';
  let firstUserPrompt = '';
  let fileCwd = '';
  let updatedAt = '';
  let hasTurn = false;

  const stat = fs.lstatSync(filePath);
  updatedAt = stat.mtime.toISOString();

  // Read head & tail without loading huge 50MB transcripts unnecessarily when listing
  const size = stat.size;
  const maxHead = Math.min(size, 64 * 1024);
  const fd = fs.openSync(filePath, 'r');
  try {
    const headBuf = Buffer.alloc(maxHead);
    fs.readSync(fd, headBuf, 0, maxHead, 0);
    const headLines = headBuf.toString('utf8').split('\n');
    for (const line of headLines) {
      if (!line.trim()) continue;
      let j;
      try {
        j = JSON.parse(line);
      } catch {
        continue;
      }
      if (!fileCwd && j.cwd) fileCwd = normalizePath(j.cwd);
      if (j.type === 'custom-title' && j.customTitle) title = String(j.customTitle).trim();
      if (j.type === 'ai-title' && j.aiTitle && !title) title = String(j.aiTitle).trim();
      if (j.type === 'summary' && j.summary && !title) title = String(j.summary).trim();
      // A backup or a rename touches the file. The room is as old as its last word.
      if (j.timestamp && size <= maxHead) updatedAt = j.timestamp;
      follow(j);
      if (!j.isSidechain && ((j.type === 'user' && !j.isMeta) || j.type === 'assistant')) {
        if (extractTextFromContent(j.message?.content) || extractThinkingFromContent(j.message?.content)) {
          hasTurn = true;
        }
      }
      if (!firstUserPrompt && j.type === 'user' && !isSyntheticUserEntry(j)) {
        const text = sanitizeHumanUserText(extractTextFromContent(j.message?.content), j);
        if (text) {
          firstUserPrompt = text.slice(0, 2000);
        }
      }
    }

    if (size > maxHead) {
      hasTurn = true;
      const tailLen = Math.min(size - maxHead, 64 * 1024);
      const tailBuf = Buffer.alloc(tailLen);
      fs.readSync(fd, tailBuf, 0, tailLen, size - tailLen);
      const tailLines = tailBuf.toString('utf8').split('\n');
      for (const line of tailLines) {
        if (!line.trim()) continue;
        let j;
        try {
          j = JSON.parse(line);
        } catch {
          continue;
        }
        if (!fileCwd && j.cwd) fileCwd = normalizePath(j.cwd);
        if (j.type === 'custom-title' && j.customTitle) title = String(j.customTitle).trim();
        if (j.type === 'ai-title' && j.aiTitle && !title) title = String(j.aiTitle).trim();
        if (j.type === 'summary' && j.summary && !title) title = String(j.summary).trim();
        if (j.timestamp) updatedAt = j.timestamp;
        follow(j);
      }
    }
  } finally {
    fs.closeSync(fd);
  }

  // Skip empty/metadata-only stubs (e.g. 1-line `ai-title` files emitted even under `--no-session-persistence`)
  if (!hasTurn) return null;

  return {
    id: fallbackId,
    engine: id,
    title: plainTitle(title) || plainTitle(firstUserPrompt, 'Untitled'),
    cwd: fileCwd,
    updatedAt,
    mode: 'build',
    ...(unfinished ? { unfinished } : {}),
  };
}

export async function listSessions({ cwd, limit = 25, all = false } = {}) {
  const normFilter = cwd ? normalizePath(cwd) : '';
  const safeLimit = all ? Infinity : Math.max(1, Math.min(Number(limit) || 25, 200));
  const sessionsById = new Map();

  // 1. Scan live local resident .jsonl files (never touch dataless iCloud symlinks)
  if (fs.existsSync(CLAUDE_PROJECTS_DIR)) {
    let projectDirs = [];
    if (normFilter) {
      const encoded = encodeClaudeProjectDir(normFilter);
      const candidate = path.join(CLAUDE_PROJECTS_DIR, encoded);
      if (fs.existsSync(candidate)) projectDirs = [candidate];
    } else {
      try {
        projectDirs = fs.readdirSync(CLAUDE_PROJECTS_DIR)
          .filter((d) => !/^(?:-private)?-(?:tmp|var-folders)(?:-|$)/i.test(d))
          .map((d) => path.join(CLAUDE_PROJECTS_DIR, d))
          .filter((d) => {
            try {
              return fs.statSync(d).isDirectory();
            } catch {
              return false;
            }
          });
      } catch {
        projectDirs = [];
      }
    }

    const localCandidates = [];
    for (const dir of projectDirs) {
      let files = [];
      try {
        files = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.endsWith('.jsonl')) continue;
        const fullPath = path.join(dir, file);
        if (!isLocalResidentFile(fullPath)) continue;
        try {
          const st = fs.lstatSync(fullPath);
          localCandidates.push({
            filePath: fullPath,
            sessionId: file.slice(0, -'.jsonl'.length),
            mtimeMs: st.mtimeMs,
          });
        } catch {
          // ignore
        }
      }
    }

    localCandidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const cand of localCandidates.slice(0, safeLimit * 3)) {
      try {
        const meta = summarizeLocalClaudeFile(cand.filePath, cand.sessionId);
        if (!meta) continue;
        if (normFilter && meta.cwd && meta.cwd !== normFilter) continue;
        if (!meta.cwd && normFilter) meta.cwd = normFilter;
        sessionsById.set(meta.id, meta);
      } catch {
        // ignore unreadable local file
      }
    }
  }

  // 2. Merge with local transcript-index SQLite DB so offloaded iCloud sessions appear with zero iCloud downloads
  const cwdWhere = normFilter ? `AND cwd = ${sqlQuote(normFilter)}` : '';
  const indexedRows = await querySqliteJson(
    TRANSCRIPT_INDEX_DB,
    `SELECT session_id, title, cwd, COALESCE(ended_at, started_at) AS updated_at
     FROM sessions
     WHERE runtime = 'claude'
       AND is_subagent = 0
       AND turn_count > 0
       ${cwdWhere}
     ORDER BY COALESCE(ended_at, started_at) DESC
     LIMIT ${all ? -1 : safeLimit * 2};`
  );

  // The index calls a room by its id when no app named it. His first words do better.
  const unnamed = indexedRows.filter((row) => row.session_id && !plainTitle(row.title));
  const firstWords = new Map();
  if (unnamed.length) {
    const keys = unnamed.map((row) => sqlQuote(`claude:${row.session_id}`)).join(',');
    const rows = await querySqliteJson(
      TRANSCRIPT_INDEX_DB,
      `SELECT session_key, text, MIN(seq) AS seq FROM turns
       WHERE session_key IN (${keys}) AND +role = 'user' AND origin IN ('human', 'queue_op') GROUP BY session_key;`,
    );
    for (const row of rows) firstWords.set(row.session_key.slice('claude:'.length), sanitizeHumanUserText(row.text));
  }

  for (const row of indexedRows) {
    if (!row.session_id || (!normFilter && scratchFolder(row.cwd))) continue;
    row.title = plainTitle(row.title) || plainTitle(firstWords.get(row.session_id));
    const updatedAt = row.updated_at || new Date(0).toISOString();
    const existing = sessionsById.get(row.session_id);
    if (existing) {
      if ((!existing.title || existing.title === 'Untitled') && row.title) {
        existing.title = row.title;
      }
      continue;
    }
    sessionsById.set(row.session_id, {
      id: row.session_id,
      engine: id,
      title: row.title || 'Untitled',
      cwd: normalizePath(row.cwd || ''),
      updatedAt,
      mode: 'build',
    });
  }

  return Array.from(sessionsById.values())
    .sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : b.updatedAt < a.updatedAt ? -1 : 0))
    .slice(0, safeLimit);
}

function findLocalClaudeTranscript(sessionId, cwd) {
  if (!sessionId || path.basename(String(sessionId)) !== String(sessionId)) return null;
  if (!fs.existsSync(CLAUDE_PROJECTS_DIR)) return null;
  if (cwd) {
    const direct = path.join(CLAUDE_PROJECTS_DIR, encodeClaudeProjectDir(cwd), `${sessionId}.jsonl`);
    if (isLocalResidentFile(direct)) return direct;
  }
  try {
    for (const dir of fs.readdirSync(CLAUDE_PROJECTS_DIR)) {
      const candidate = path.join(CLAUDE_PROJECTS_DIR, dir, `${sessionId}.jsonl`);
      if (isLocalResidentFile(candidate)) return candidate;
    }
  } catch {
    return null;
  }
  return null;
}

/** The folder a room began in, whatever the app that asks believes. */
export async function getFolder(sessionId) {
  const file = findLocalClaudeTranscript(sessionId);
  return (file && summarizeLocalClaudeFile(file, sessionId)?.cwd) || '';
}

export async function setTitle(sessionId, title = '') {
  if (!sessionId || path.basename(String(sessionId)) !== String(sessionId)) {
    return { ok: false, error: 'Invalid sessionId' };
  }
  const clean = String(title || '').trim();
  if (!clean) return { ok: false, error: 'Empty title' };
  const filePath = findLocalClaudeTranscript(sessionId);
  if (!filePath) return { ok: false, error: 'Local Claude transcript not found' };
  try {
    const stat = fs.statSync(filePath);
    let prefix = '';
    if (stat.size > 0) {
      const fd = fs.openSync(filePath, 'r');
      try {
        const last = Buffer.alloc(1);
        fs.readSync(fd, last, 0, 1, stat.size - 1);
        if (last[0] !== 0x0a) prefix = '\n';
      } finally {
        fs.closeSync(fd);
      }
    }
    const line = `${JSON.stringify({ type: 'custom-title', customTitle: clean, sessionId })}\n`;
    fs.appendFileSync(filePath, `${prefix}${line}`, 'utf8');
    try {
      fs.utimesSync(filePath, stat.atime, stat.mtime);
    } catch {
      // Best-effort mtime preservation
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to update Claude custom-title' };
  }
}

// A picture he sent is written inside the transcript. Name it, so it can be asked for.
function readClaudeMessage(content, entry, ts) {
  const { text, files, badge } = readUserMessage(extractTextFromContent(content), entry);
  const kept = imageBlocks(content).map((_, i) => `${entry.uuid}-${i}`);
  const pictures = files.length ? [] : kept;
  // A file he pointed at can move. The picture Claude was given stays.
  const named = files.filter((f) => /\.(?:png|jpe?g|gif|webp|heic)$/i.test(f.path || f.name || ''));
  if (named.length === kept.length) named.forEach((file, i) => { file.kept = kept[i]; });
  if (!text && !files.length && !badge && !pictures.length) return null;
  return {
    role: 'user', text, thinking: '', ts,
    ...(badge ? { badge } : {}), ...(files.length ? { files } : {}), ...(pictures.length ? { pictures } : {}),
  };
}

/** A picture he sent in a Claude room: { mimeType, bytes } */
export async function readPicture({ id: sessionId, picture } = {}) {
  const [, uuid, index] = /^([\da-f-]{36})-(\d{1,2})$/i.exec(String(picture || '')) || [];
  const filePath = uuid && findLocalClaudeTranscript(sessionId);
  if (!filePath) return null;
  const input = fs.createReadStream(filePath, { encoding: 'utf8' });
  try {
    for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
      if (!line.includes(uuid) || !line.includes('"base64"')) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      if (entry.uuid !== uuid) continue;
      const block = imageBlocks(entry.message?.content ?? entry.attachment?.prompt)[Number(index)];
      return block ? { mimeType: block.source.media_type || 'image/jpeg', bytes: Buffer.from(block.source.data, 'base64') } : null;
    }
    return null;
  } finally {
    input.destroy();
  }
}

// Words he sent while Claude worked are written down when they waited and again when they went.
const asSent = ({ text, badge = '', files = [] }, content) => JSON.stringify([
  text, badge, files, imageBlocks(content).map(({ source: { data } }) => [data.length, data.slice(-80)]),
]);

async function parseLocalClaudeMessages(filePath) {
  const messages = [];
  let sent = '';
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    if (entry.isSidechain) continue;
    const ts = entry.timestamp || '';

    if (entry.type === 'user') {
      if (isSyntheticUserEntry(entry)) continue;
      const message = readClaudeMessage(entry.message?.content, entry, ts);
      if (!message) continue;
      messages.push(message);
      sent = asSent(message, entry.message?.content);
    } else if (entry.type === 'attachment' && entry.attachment?.type === 'queued_command') {
      if (isSyntheticUserEntry(entry)) continue;
      const message = readClaudeMessage(entry.attachment.prompt, entry, ts);
      if (!message) continue;
      const said = asSent(message, entry.attachment.prompt);
      if (messages.at(-1)?.role === 'user' && sent === said) continue;
      messages.push({ ...message, badge: message.badge || 'Sent mid-turn' });
      sent = said;
    } else if (entry.type === 'assistant') {
      let text = extractTextFromContent(entry.message?.content);
      if (isFailedReply(entry, text)) {
        messages.push({ role: 'assistant', text: '', thinking: '', error: text || 'Claude stopped', ts });
        continue;
      }
      if (entry.message?.model === '<synthetic>' && text === 'No response requested.') text = '';
      const thinking = extractThinkingFromContent(entry.message?.content);
      const tools = extractToolsFromContent(entry.message?.content);
      if (!text && !thinking && tools.length === 0) continue;

      const mergeTools = (target, incoming) => {
        if (!incoming.length) return;
        if (!Array.isArray(target.tools)) target.tools = [];
        for (const t of incoming) {
          if (t.id && target.tools.some((x) => x.id === t.id)) continue;
          target.tools.push(t);
        }
      };

      // Words said on the way to the answer come before it goes back to work.
      const why = text && entry.message?.stop_reason;
      const working = why ? { working: why === 'tool_use' } : {};
      const prev = messages[messages.length - 1];
      if (prev && prev.role === 'assistant' && !prev.text && !prev.error) {
        if (text) Object.assign(prev, { text }, working);
        if (thinking) prev.thinking = prev.thinking ? `${prev.thinking}\n\n${thinking}` : thinking;
        mergeTools(prev, tools);
        prev.ts = ts || prev.ts;
      } else {
        messages.push({
          role: 'assistant',
          text,
          thinking,
          ...(tools.length ? { tools } : {}),
          ...working,
          ts,
        });
      }
    }
  }

  return messages;
}

export async function getSessionMessages({ id: sessionId, cwd } = {}) {
  if (!sessionId) return [];

  const localPath = findLocalClaudeTranscript(sessionId, cwd);
  if (localPath) {
    try {
      return await parseLocalClaudeMessages(localPath);
    } catch {
      // fall back to transcript-index
    }
  }

  const rows = await querySqliteJson(
    TRANSCRIPT_INDEX_DB,
    `SELECT role, origin, text, timestamp
     FROM turns
     WHERE session_key = ${sqlQuote(`claude:${sessionId}`)}
       AND role IN ('user', 'assistant')
     ORDER BY seq ASC;`
  );

  let waiting = '';
  return rows
    .map((r) => {
      const ts = r.timestamp || '';
      if (r.role === 'user') {
        // The index already knows a helper's report from his own words, and
        // keeps words he sent mid-turn twice: when they waited and when they went.
        const his = ['human', 'queue_op', 'wrap_up_button', ''].includes(r.origin ?? '') || r.text.startsWith('[Request interrupted by user');
        if (!his || r.text === waiting) return null;
        waiting = r.text;
        return readClaudeMessage(r.text, {}, ts);
      }
      waiting = '';
      const text = String(r.text || '').trim();
      return FAILED.test(text) && text.length < 400
        ? { role: 'assistant', text: '', thinking: '', error: text, ts }
        : { role: 'assistant', text, thinking: '', ts };
    })
    .filter((m) => m && (m.role === 'user' || m.text || m.error));
}

function formatClaudePromptWithAttachments(text, attachments = []) {
  const cleanText = String(text ?? '').trim();
  const list = Array.isArray(attachments) ? attachments : [];
  if (!list.length) return String(text ?? '');
  const note = formatAttachmentPathsNote(list);
  const body = cleanText || 'Please inspect the attached file(s).';
  return `${body}\n\n${note}\n(Use your Read tool on any attached image or file path above to inspect it directly.)`;
}

export function startTurn({
  sessionId,
  cwd,
  prompt,
  attachments = [],
  mode = 'think',
  model,
  effort,
  options = {},
  onEvent,
} = {}) {
  const runId = crypto.randomUUID();
  const workDir = cwd || DEFAULT_CWD;
  const emit = typeof onEvent === 'function' ? onEvent : () => {};
  const initialPromptText = formatClaudePromptWithAttachments(prompt, attachments);

  let child = null;
  let resolvedSessionId = sessionId || null;
  let fullText = '';
  let fullThinking = '';
  let stderrText = '';
  let stopped = false;
  let settled = false;
  let resultReceived = false;
  let retryingWithApiKey = false;
  let killTimer = null;
  let forceKillTimer = null;
  const pendingSteers = [];

  let resolveChildReady;
  let childReadyPromise = new Promise((resolve) => {
    resolveChildReady = resolve;
  });

  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });

  function finish(payload) {
    if (settled) return;
    settled = true;
    resolveChildReady?.();
    if (killTimer) clearTimeout(killTimer);
    if (forceKillTimer) clearTimeout(forceKillTimer);
    emit({ type: 'done', ...payload });
    resolveDone(payload);
  }

  function writeUserMessage(targetChild, content) {
    const line = `${JSON.stringify({
      type: 'user',
      message: { role: 'user', content: String(content ?? '') },
    })}\n`;
    targetChild.stdin.write(line);
  }

  function buildClaudeArgs() {
    const claudeArgs = [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--replay-user-messages',
      '--permission-mode', 'bypassPermissions',
    ];

    if (sessionId) claudeArgs.push('--resume', sessionId);
    if (model) claudeArgs.push('--model', model);
    if (effort) claudeArgs.push('--effort', effort);
    if (options.ephemeral) claudeArgs.push('--no-session-persistence');
    return claudeArgs;
  }

  function spawnAttempt({ claudeBin, useOAuth, allowApiFallback }) {
    const claudeArgs = buildClaudeArgs();
    let spawnBin = claudeBin;
    let spawnArgs = claudeArgs;
    const childEnv = { ...process.env };

    if (useOAuth) {
      // Ensure Claude subscription OAuth is used, never an accidental API key
      delete childEnv.ANTHROPIC_API_KEY;
    } else {
      // lockbox run uses os.execvpe so signals go directly to claude
      spawnBin = LOCKBOX_BIN;
      spawnArgs = ['run', '-e', 'anthropic', '--', claudeBin, ...claudeArgs];
    }

    const proc = spawn(spawnBin, spawnArgs, {
      cwd: workDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: childEnv,
    });
    child = proc;
    stderrText = '';
    resultReceived = false;

    proc.stdin.on('error', () => {
      // ignore EPIPE on shutdown/interrupt
    });

    // Write the initial prompt immediately as NDJSON; keep stdin open for mid-turn steer()
    try {
      writeUserMessage(proc, initialPromptText);
      for (const s of pendingSteers) {
        writeUserMessage(proc, s);
      }
    } catch {
      // close/error handler will settle
    }
    resolveChildReady?.();

    const activeToolBlocks = new Map(); // index -> { name, id, json }
    let passage = 0;
    let thought = 0;
    const toolNamesById = new Map();
    let receivedStreamDeltas = false;
    let receivedThinkingDeltas = false;
    let rateLimitRejected = false;
    let handedOffToFallback = false;

    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => {
      if (handedOffToFallback || settled) return;
      if (!line.trim()) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }

      if (msg.session_id && msg.session_id !== resolvedSessionId) {
        const isNew = !sessionId && !resolvedSessionId;
        resolvedSessionId = msg.session_id;
        emit({ type: 'init', sessionId: resolvedSessionId, engine: id, isNew });
      }

      if (msg.type === 'system') {
        return;
      }

      if (msg.type === 'rate_limit_event') {
        if (msg.rate_limit_info?.status === 'rejected') {
          rateLimitRejected = true;
        }
        return;
      }

      if (msg.type === 'user') {
        // Ignore replayed user messages (--replay-user-messages) so they are never mistaken for assistant output
        if (msg.isReplay) return;
        const content = msg.message?.content;
        if (Array.isArray(content)) {
          for (const block of content) {
            if (block?.type === 'tool_result' && block.tool_use_id) {
              emit({
                type: 'tool',
                id: block.tool_use_id,
                name: toolNamesById.get(block.tool_use_id) || 'tool',
                state: block.is_error ? 'error' : 'done',
              });
            }
          }
        }
        return;
      }

      if (msg.type === 'stream_event' && msg.event) {
        const ev = msg.event;
        if (ev.type === 'content_block_start') {
          const cb = ev.content_block;
          if (cb?.type === 'tool_use') {
            const toolName = cb.name || 'tool';
            activeToolBlocks.set(ev.index, { name: toolName, id: cb.id, json: '' });
            if (cb.id) toolNamesById.set(cb.id, toolName);
            emit({ type: 'tool', name: toolName, state: 'start', id: cb.id });
          } else if (cb?.type === 'text') passage += 1;
          else if (cb?.type === 'thinking') thought += 1;
        } else if (ev.type === 'content_block_delta') {
          const delta = ev.delta;
          if (delta?.type === 'text_delta' && delta.text) {
            receivedStreamDeltas = true;
            fullText += delta.text;
            emit({ type: 'delta', text: delta.text, block: passage });
          } else if (delta?.type === 'thinking_delta' && delta.thinking) {
            receivedThinkingDeltas = true;
            fullThinking += delta.thinking;
            emit({ type: 'thinking', text: delta.thinking, block: thought });
          } else if (delta?.type === 'input_json_delta' && activeToolBlocks.has(ev.index)) {
            activeToolBlocks.get(ev.index).json += delta.partial_json || '';
          }
        } else if (ev.type === 'content_block_stop') {
          const tool = activeToolBlocks.get(ev.index);
          if (tool) {
            activeToolBlocks.delete(ev.index);
            let detail = '';
            try { detail = toolDetail(JSON.parse(tool.json)); } catch { /* it had nothing to say */ }
            if (detail && tool.id) emit({ type: 'tool', name: tool.name, state: 'start', id: tool.id, detail });
          }
        }
        return;
      }

      if (msg.type === 'assistant') {
        // Ignore synthetic error placeholders (e.g. OAuth rate limit banners) so `result` handles them cleanly
        if (msg.message?.model === '<synthetic>') return;
        if (!receivedThinkingDeltas) {
          const thinking = extractThinkingFromContent(msg.message?.content);
          if (thinking) {
            fullThinking += (fullThinking ? '\n\n' : '') + thinking;
            emit({ type: 'thinking', text: thinking });
          }
        }
        if (!receivedStreamDeltas) {
          const text = extractTextFromContent(msg.message?.content);
          if (text) {
            fullText += text;
            emit({ type: 'delta', text });
          }
        }
        return;
      }

      if (msg.type === 'result') {
        resultReceived = true;
        try {
          proc.stdin.end();
        } catch {
          // ignore
        }

        const resultStr = typeof msg.result === 'string' ? msg.result : '';
        const isOAuthRateLimit =
          useOAuth &&
          allowApiFallback &&
          !retryingWithApiKey &&
          !stopped &&
          msg.is_error &&
          !fullText &&
          !fullThinking &&
          (msg.api_error_status === 429 ||
            rateLimitRejected ||
            /hit your .* limit|rate.?limit|out_of_credits/i.test(resultStr));

        if (isOAuthRateLimit) {
          handedOffToFallback = true;
          retryingWithApiKey = true;
          rl.close();
          child = null;
          childReadyPromise = new Promise((resolve) => {
            resolveChildReady = resolve;
          });
          (async () => {
            const hasKey = await lockboxHas('anthropic');
            if (stopped || settled) {
              finish({ sessionId: resolvedSessionId, text: fullText, thinking: fullThinking, stopped: true });
              return;
            }
            if (hasKey) {
              resolvedSessionId = sessionId || null;
              spawnAttempt({ claudeBin, useOAuth: false, allowApiFallback: false });
            } else {
              const errMsg = resultStr || 'Claude OAuth rate limit reached';
              emit({ type: 'error', error: errMsg, message: errMsg });
              finish({
                sessionId: resolvedSessionId,
                text: fullText,
                thinking: fullThinking,
                stopped,
                usage: msg.usage,
                error: errMsg,
              });
            }
          })();
          return;
        }

        if (msg.is_error) {
          const errMsg = resultStr || 'Claude turn failed';
          emit({ type: 'error', error: errMsg, message: errMsg });
          finish({
            sessionId: resolvedSessionId,
            text: fullText,
            thinking: fullThinking,
            stopped,
            usage: msg.usage,
            error: errMsg,
          });
          return;
        }
        if (!fullText && resultStr) {
          fullText = resultStr;
          emit({ type: 'delta', text: resultStr });
        }
        finish({
          sessionId: resolvedSessionId,
          text: fullText,
          thinking: fullThinking,
          stopped,
          usage: msg.usage,
        });
      }
    });

    proc.stderr.on('data', (chunk) => {
      stderrText += chunk.toString('utf8');
    });

    proc.on('error', (err) => {
      if (handedOffToFallback || settled) return;
      if (!stopped) emit({ type: 'error', error: err.message, message: err.message });
      finish({
        sessionId: resolvedSessionId,
        text: fullText,
        thinking: fullThinking,
        stopped,
        ...(stopped ? {} : { error: err.message }),
      });
    });

    proc.on('close', (code) => {
      rl.close();
      if (handedOffToFallback || settled) return;
      if (stopped) {
        finish({ sessionId: resolvedSessionId, text: fullText, thinking: fullThinking, stopped: true });
        return;
      }
      const errMsg = code !== 0 && !fullText
        ? (stderrText.trim() || `claude exited with code ${code}`)
        : undefined;
      if (errMsg) emit({ type: 'error', error: errMsg, message: errMsg });
      finish({
        sessionId: resolvedSessionId,
        text: fullText,
        thinking: fullThinking,
        stopped: false,
        ...(errMsg ? { error: errMsg } : {}),
      });
    });
  }

  (async () => {
    try {
      const auth = await checkAuth();
      if (!auth.bin) {
        const msg = `Claude CLI not found at ${CLAUDE_BIN_CANDIDATES[0]}`;
        emit({ type: 'error', error: msg, message: msg });
        finish({ sessionId: resolvedSessionId, text: '', thinking: '', stopped: false, error: msg });
        return;
      }
      if (!auth.loggedIn && !auth.hasApiKey) {
        const msg = 'Claude Code is not authenticated. Run `claude auth login` or add `anthropic` via `lockbox set anthropic`.';
        emit({ type: 'error', error: msg, message: msg });
        finish({ sessionId: resolvedSessionId, text: '', thinking: '', stopped: false, error: msg });
        return;
      }

      if (stopped) {
        finish({ sessionId: resolvedSessionId, text: '', thinking: '', stopped: true });
        return;
      }

      const useOAuth = Boolean(auth.loggedIn && !options.useApiKey);
      spawnAttempt({ claudeBin: auth.bin, useOAuth, allowApiFallback: useOAuth });
    } catch (err) {
      if (!stopped) emit({ type: 'error', error: err.message, message: err.message });
      finish({
        sessionId: resolvedSessionId,
        text: fullText,
        thinking: fullThinking,
        stopped,
        ...(stopped ? {} : { error: err.message }),
      });
    }
  })();

  async function steer(text, steerAttachments = []) {
    if (settled || stopped || resultReceived) {
      return { ok: false, fallbackQueue: true };
    }

    if (!child) {
      let timer;
      await Promise.race([
        childReadyPromise,
        new Promise((resolve) => {
          timer = setTimeout(resolve, 3000);
          timer.unref?.();
        }),
      ]);
      clearTimeout(timer);
    }

    if (
      settled ||
      stopped ||
      resultReceived ||
      !child ||
      !child.stdin ||
      !child.stdin.writable ||
      child.stdin.writableEnded
    ) {
      return { ok: false, fallbackQueue: true };
    }

    const steerText = String(text ?? '');
    const formattedSteer = formatClaudePromptWithAttachments(steerText, steerAttachments);
    try {
      writeUserMessage(child, formattedSteer);
      pendingSteers.push(formattedSteer);
    } catch {
      return { ok: false, fallbackQueue: true };
    }

    emit({ type: 'steered', text: steerText, attachments: steerAttachments });
    return { ok: true, mode: 'steer' };
  }

  async function stop() {
    if (settled || stopped) return;
    stopped = true;
    resolveChildReady?.();
    if (child) {
      try {
        child.stdin?.end();
      } catch {
        // ignore
      }
      try {
        child.kill('SIGINT');
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        try {
          if (!settled && child) child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }, 3000);
      killTimer.unref?.();
      forceKillTimer = setTimeout(() => {
        try {
          if (!settled && child) child.kill('SIGKILL');
        } catch {
          // ignore
        }
        finish({ sessionId: resolvedSessionId, text: fullText, thinking: fullThinking, stopped: true });
      }, 4500);
      forceKillTimer.unref?.();
    } else {
      finish({ sessionId: resolvedSessionId, text: fullText, thinking: fullThinking, stopped: true });
    }
  }

  return { runId, steer, stop, done };
}
