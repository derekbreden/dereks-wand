import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { formatAttachmentPathsNote, readAttachmentInlineImage } from '../attachments.mjs';
import { withDefaultEffort } from './effort.mjs';
import { querySqliteJson } from './sqlite.mjs';
import { plainTitle, scratchFolder } from './glass.mjs';
import { readUserMessage } from './user-text.mjs';

const execFileAsync = promisify(execFile);

export const id = 'antigravity';
export const label = 'Antigravity';

const HOME = os.homedir();
const DEFAULT_CWD = process.env.THINK_ROOT_DIR || path.join(HOME, 'Developer');
const AGY_BIN = path.join(HOME, '.local/bin/agy');
const PROJECTS_DIR = path.join(HOME, '.gemini', 'config', 'projects');
const AGY_DBS = [
  path.join(HOME, '.gemini', 'antigravity', 'conversation_summaries.db'),
  path.join(HOME, '.gemini', 'antigravity-cli', 'conversation_summaries.db'),
];
const AGY_BRAIN_DIRS = [
  path.join(HOME, '.gemini', 'antigravity', 'brain'),
  path.join(HOME, '.gemini', 'antigravity-cli', 'brain'),
];
const TRANSCRIPT_INDEX_DB = path.join(HOME, '.local', 'share', 'transcript-index', 'index.db');

const DEFAULT_MODELS = [
  { id: 'gemini-4-neon-xhigh', label: 'Gemini Neon (XHigh)', efforts: ['low', 'medium', 'high', 'xhigh'], default: true },
  { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)', efforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-4-carbon-high', label: 'Gemini Carbon (High)', efforts: ['low', 'medium', 'high'] },
  { id: 'gemini-4-hydrogen-xhigh', label: 'Gemini Hydrogen (XHigh)', efforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-helium-xhigh', label: 'Gemini Helium (XHigh)', efforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', efforts: ['high', 'xhigh'] },
  { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)', efforts: ['low', 'medium', 'high'] },
  { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)', efforts: ['low', 'medium', 'high'] },
].map(withDefaultEffort);

const CURATED_PRIORITY = [
  'gemini-4-neon-xhigh',
  'gemini-4-neon-high',
  'gemini-4-carbon-high',
  'claude-opus-5-5-high',
  'claude-sonnet-5-5-high',
  'gemini-pro-orchestrator-neon',
  'gemini-4-hydrogen-xhigh',
  'gemini-helium-xhigh',
];

// Signing in over a phone's hotspot can take most of a minute. Waiting costs
// nothing, and giving up loses his order.
const START_TIMEOUT_MS = 90_000;

let cachedModels = null;
let cachedModelsAt = 0;
const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;

function stripAnsi(str) {
  return String(str || '').replace(/\x1B\[[0-9;]*[A-Za-z]/g, '');
}

function sqlQuote(str) {
  return `'${String(str ?? '').replace(/'/g, "''")}'`;
}

const AGY_CLI_CONV_DIR = path.join(HOME, '.gemini', 'antigravity-cli', 'conversations');
const AGY_CLI_DAEMON_DIR = path.join(HOME, '.gemini', 'antigravity-cli', 'daemon');
const AGY_CLI_BRAIN_DIR = path.join(HOME, '.gemini', 'antigravity-cli', 'brain');
const EXTERNAL_CLI_FRESH_MS = 5 * 60 * 1000;
const managedCliPids = new Set();

function trackManagedCliChild(child) {
  const pid = child?.pid;
  if (!pid) return;
  managedCliPids.add(pid);
  const cleanup = () => managedCliPids.delete(pid);
  child.once('exit', cleanup);
  child.once('close', cleanup);
  child.once('error', cleanup);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function hasExternalAliveCliDaemon() {
  if (!fs.existsSync(AGY_CLI_DAEMON_DIR)) return false;
  let files = [];
  try {
    files = fs.readdirSync(AGY_CLI_DAEMON_DIR).filter((f) => f.startsWith('cli_') && f.endsWith('.json'));
  } catch {
    return false;
  }
  for (const name of files) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(AGY_CLI_DAEMON_DIR, name), 'utf8'));
      const pid = Number(data?.pid);
      if (pid && !managedCliPids.has(pid) && isPidAlive(pid)) {
        return true;
      }
    } catch {
      // Ignore corrupt/exiting daemon json
    }
  }
  return false;
}

function isCliTranscriptTailFinished(convId) {
  if (!convId || path.basename(String(convId)) !== String(convId)) return false;
  const transcriptPath = path.join(AGY_CLI_BRAIN_DIR, convId, '.system_generated', 'logs', 'transcript.jsonl');
  if (!isLocalResidentFile(transcriptPath)) return false;
  try {
    const stat = fs.statSync(transcriptPath);
    if (stat.size <= 0) return false;
    const readLen = Math.min(stat.size, 16 * 1024);
    const fd = fs.openSync(transcriptPath, 'r');
    let tail = '';
    try {
      const buf = Buffer.alloc(readLen);
      fs.readSync(fd, buf, 0, readLen, stat.size - readLen);
      tail = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
    const lines = tail.split('\n').reverse();
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('{')) continue;
      try {
        const obj = JSON.parse(trimmed);
        return obj?.type === 'PLANNER_RESPONSE' && obj?.status === 'DONE';
      } catch {
        continue;
      }
    }
  } catch {
    // Ignore
  }
  return false;
}

export function isCliAntigravitySession(sessionId) {
  if (!sessionId || typeof sessionId !== 'string') return false;
  const safe = path.basename(sessionId);
  if (safe !== sessionId) return false;
  return fs.existsSync(path.join(AGY_CLI_CONV_DIR, `${safe}.db`));
}

function buildAcpPromptBlocks(text, attachments = []) {
  const blocks = [];
  for (const att of Array.isArray(attachments) ? attachments : []) {
    const inline = readAttachmentInlineImage(att);
    if (inline) {
      blocks.push({ type: 'image', mimeType: inline.mimeType, data: inline.data });
    }
  }
  const pathsNote = formatAttachmentPathsNote(attachments);
  const parts = [];
  if (text && String(text).trim()) {
    parts.push(String(text));
  } else if (attachments?.length) {
    parts.push('Please inspect the attached file(s).');
  }
  if (pathsNote) parts.push(pathsNote);
  blocks.push({ type: 'text', text: parts.join('\n\n') });
  return blocks;
}

function buildCliPromptText(text, attachments = []) {
  const pathsNote = formatAttachmentPathsNote(attachments);
  const base = text && String(text).trim() ? String(text) : attachments?.length ? 'Please inspect the attached file(s).' : '';
  return pathsNote ? `${base}\n\n${pathsNote}` : base;
}
function cleanSessionTitle(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  const handoff = /(?:Derek's new message:|New message from the user:)/.exec(s);
  if (handoff) s = s.slice(handoff.index + handoff[0].length).trim();
  s = s.replace(/^\[Continuing Antigravity Desktop conversation[^\]]*\]\s*/i, '');
  return plainTitle(readUserMessage(s).text);
}

const DAEMON_DIRS = [
  path.join(HOME, '.gemini', 'antigravity', 'daemon'),
  path.join(HOME, '.gemini', 'antigravity-cli', 'daemon'),
];
let cachedProjectMap = null;
let cachedProjectMapAt = 0;

function listHubConfigs() {
  const configs = [];
  const seenPorts = new Set();
  for (const dir of DAEMON_DIRS) {
    if (!fs.existsSync(dir)) continue;
    let files = [];
    try {
      files = fs
        .readdirSync(dir)
        .filter((f) => f.startsWith('hub_') && f.endsWith('.json'))
        .map((f) => path.join(dir, f));
    } catch {
      continue;
    }
    for (const hubPath of files) {
      try {
        const hub = JSON.parse(fs.readFileSync(hubPath, 'utf8'));
        if (!hub?.httpPort || !hub?.csrfToken) continue;
        if (seenPorts.has(hub.httpPort)) continue;
        seenPorts.add(hub.httpPort);
        configs.push(hub);
      } catch {
        // Ignore corrupt hub file
      }
    }
  }
  return configs;
}

function loadProjectCwdMap() {
  if (cachedProjectMap && Date.now() - cachedProjectMapAt < 60_000) {
    return cachedProjectMap;
  }
  const map = new Map();
  if (fs.existsSync(PROJECTS_DIR)) {
    try {
      for (const name of fs.readdirSync(PROJECTS_DIR)) {
        if (!name.endsWith('.json')) continue;
        try {
          const data = JSON.parse(fs.readFileSync(path.join(PROJECTS_DIR, name), 'utf8'));
          const pid = data?.id;
          const resources = data?.projectResources?.resources;
          if (!pid || !Array.isArray(resources)) continue;
          for (const r of resources) {
            const folder = normalizePath(r?.folderUri || r?.gitFolder?.folderUri);
            if (folder) {
              map.set(pid, folder);
              break;
            }
          }
        } catch {
          // ignore invalid project json
        }
      }
    } catch {
      // ignore
    }
  }
  cachedProjectMap = map;
  cachedProjectMapAt = Date.now();
  return map;
}

async function listLiveHubConversations({ limit = 40 } = {}) {
  const hubs = listHubConfigs();
  if (!hubs.length) return [];

  const projectMap = loadProjectCwdMap();
  const pageSize = Math.max(40, Math.min(Number(limit) * 3 || 80, 100));

  for (const hub of hubs) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      timer.unref?.();
      try {
        const res = await fetch(
          `http://127.0.0.1:${hub.httpPort}/product.v1.ConversationService/ListConversations`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Connect-Protocol-Version': '1',
              'x-antigravity-csrf-token': hub.csrfToken,
            },
            body: JSON.stringify({ pageSize, includeArchived: true }),
            signal: controller.signal,
          },
        );
        if (!res.ok) continue;
        const data = await res.json();
        const convs = Array.isArray(data?.conversations) ? data.conversations : [];
        return convs
          .filter((c) => c?.id && !c?.metadata?.parentConversationId)
          .map((c) => {
            const st = c.state || {};
            const md = c.metadata || {};
            const ann = c.annotations || {};
            const title = cleanSessionTitle(ann.title || st.summary || '');
            const cwd = projectMap.get(md.projectId) || '';
            const runState = String(st.runState || '');
            return {
              id: c.id,
              engine: id,
              title: title || 'Untitled',
              cwd,
              updatedAt: toIsoDate(st.updateTime || md.createTime),
              mode: 'build',
              running: runState === 'RUN_STATE_RUNNING' || runState === 'CASCADE_RUN_STATUS_RUNNING',
              archived: Boolean(ann.archived),
              liveSource: 'antigravity-hub',
              sourceApp: isCliAntigravitySession(c.id) ? 'antigravity-cli' : 'antigravity-desktop',
              writable: isCliAntigravitySession(c.id),
            };
          });
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // try next hub or fall back to SQLite
    }
  }
  return [];
}

/** The folder a room began in, whatever the app that asks believes. */
export async function getFolder(sessionId) {
  const sql = `SELECT workspace_uris, project_id FROM conversation_summaries WHERE conversation_id = ${sqlQuote(sessionId)} LIMIT 1;`;
  for (const [row] of await Promise.all(AGY_DBS.map((db) => querySqliteJson(db, sql).catch(() => [])))) {
    const cwd = row && (extractFirstWorkspacePath(row.workspace_uris) || loadProjectCwdMap().get(row.project_id));
    if (cwd) return cwd;
  }
  return '';
}

export async function setArchived(sessionId, archived = true) {
  if (!sessionId) return { ok: false, error: 'Missing sessionId' };
  const hubs = listHubConfigs();
  if (!hubs.length) return { ok: false, error: 'Antigravity hub not running' };

  for (const hub of hubs) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      timer.unref?.();
      try {
        const res = await fetch(
          `http://127.0.0.1:${hub.httpPort}/product.v1.ConversationService/UpdateConversation`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Connect-Protocol-Version': '1',
              'x-antigravity-csrf-token': hub.csrfToken,
            },
            body: JSON.stringify({
              conversationId: sessionId,
              annotations: { archived: Boolean(archived) },
            }),
            signal: controller.signal,
          },
        );
        if (res.ok) return { ok: true };
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Best-effort across hubs
    }
  }
  return { ok: false, error: 'Hub archive update failed' };
}

export async function setTitle(sessionId, title = '') {
  if (!sessionId) return { ok: false, error: 'Missing sessionId' };
  const hubs = listHubConfigs();
  if (!hubs.length) return { ok: false, error: 'Antigravity hub not running' };

  for (const hub of hubs) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      timer.unref?.();
      try {
        const res = await fetch(
          `http://127.0.0.1:${hub.httpPort}/product.v1.ConversationService/UpdateConversation`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Connect-Protocol-Version': '1',
              'x-antigravity-csrf-token': hub.csrfToken,
            },
            body: JSON.stringify({
              conversationId: sessionId,
              annotations: { title: String(title || '') },
            }),
            signal: controller.signal,
          },
        );
        if (res.ok) return { ok: true };
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Best-effort across hubs
    }
  }
  return { ok: false, error: 'Hub title update failed' };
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

function normalizePath(p) {
  if (!p) return '';
  let out = String(p).trim();
  if (out.startsWith('file://')) {
    try {
      out = decodeURIComponent(new URL(out).pathname);
    } catch {
      out = out.replace(/^file:\/\//, '');
    }
  }
  if (out.length > 1 && out.endsWith('/')) out = out.slice(0, -1);
  return out;
}

function toIsoDate(raw) {
  if (!raw) return new Date(0).toISOString();
  const s = String(raw).trim();
  const normalized = s.includes('T') ? s : s.replace(' ', 'T');
  const d = new Date(normalized);
  if (!Number.isNaN(d.getTime())) return d.toISOString();
  return s;
}

function extractFirstWorkspacePath(workspaceUrisRaw) {
  if (!workspaceUrisRaw) return '';
  try {
    const arr = JSON.parse(workspaceUrisRaw);
    if (Array.isArray(arr) && arr.length > 0) {
      return normalizePath(arr[0]);
    }
  } catch {
    // ignore malformed json
  }
  return '';
}

function findProjectIdForCwd(cwd) {
  const target = normalizePath(cwd);
  if (!target || !fs.existsSync(PROJECTS_DIR)) return null;

  let exactMatch = null;
  let bestPrefix = null;
  let bestPrefixLen = -1;

  let entries = [];
  try {
    entries = fs.readdirSync(PROJECTS_DIR);
  } catch {
    return null;
  }

  for (const name of entries) {
    if (!name.endsWith('.json') || name === 'default-cli-project.json') continue;
    const full = path.join(PROJECTS_DIR, name);
    try {
      const data = JSON.parse(fs.readFileSync(full, 'utf8'));
      const projectId = data?.id;
      const resources = data?.projectResources?.resources;
      if (!projectId || !Array.isArray(resources)) continue;

      for (const res of resources) {
        const uri = res?.folderUri || res?.gitFolder?.folderUri;
        const folder = normalizePath(uri);
        if (!folder) continue;
        if (folder === target) {
          exactMatch = projectId;
          break;
        }
        if (target.startsWith(folder + '/') && folder.length > bestPrefixLen) {
          bestPrefix = projectId;
          bestPrefixLen = folder.length;
        }
      }
      if (exactMatch) break;
    } catch {
      // skip invalid project file
    }
  }

  return exactMatch || bestPrefix || null;
}

function parseAgyModelsOutput(rawOutput) {
  const cleaned = stripAnsi(rawOutput);
  const lines = cleaned.split(/\r?\n/);
  const found = new Map();

  for (const rawLine of lines) {
    // Handle carriage-return spinner prefixes on the same line
    const parts = rawLine.split('\r');
    const line = parts[parts.length - 1].trim();
    if (!line || line.startsWith('Fetching') || line.startsWith('Available')) continue;
    const match = line.match(/^([a-z0-9][a-z0-9._-]{2,})(?:\t+|\s{2,})(.+)$/);
    if (!match) continue;
    const modelId = match[1].trim();
    const modelLabel = match[2].trim();
    const efforts = modelId.includes('neon') || modelId.includes('hydrogen') || modelId.includes('helium')
      ? ['low', 'medium', 'high', 'xhigh']
      : ['low', 'medium', 'high'];
    found.set(modelId, withDefaultEffort({
      id: modelId,
      label: modelLabel,
      efforts,
      default: modelId === 'gemini-4-neon-xhigh',
    }));
  }

  if (found.size === 0) return null;

  const ordered = [];
  for (const priorityId of CURATED_PRIORITY) {
    if (found.has(priorityId)) {
      ordered.push(found.get(priorityId));
      found.delete(priorityId);
    }
  }
  for (const item of found.values()) {
    ordered.push(item);
  }
  if (!ordered.some((m) => m.default) && ordered.length > 0) {
    ordered[0].default = true;
  }
  return ordered;
}

async function loadModelsLive() {
  if (cachedModels && Date.now() - cachedModelsAt < MODEL_CACHE_TTL_MS) {
    return cachedModels;
  }
  try {
    const { stdout, stderr } = await execFileAsync(AGY_BIN, ['models'], {
      timeout: 4500,
      maxBuffer: 2 * 1024 * 1024,
    });
    const parsed = parseAgyModelsOutput(`${stdout}\n${stderr}`);
    if (parsed && parsed.length > 0) {
      cachedModels = parsed;
      cachedModelsAt = Date.now();
      return parsed;
    }
  } catch {
    // fallback to defaults
  }
  return DEFAULT_MODELS;
}

export async function getStatus() {
  const exists = fs.existsSync(AGY_BIN);
  if (!exists) {
    return {
      id,
      label,
      ok: false,
      authMode: 'missing',
      detail: `Antigravity CLI not found at ${AGY_BIN}`,
      models: DEFAULT_MODELS,
    };
  }

  const models = await loadModelsLive();
  return {
    id,
    label,
    ok: true,
    authMode: 'google-oauth',
    detail: `Antigravity CLI ready (${models.length} models)`,
    models,
  };
}

export async function listSessions({ cwd, limit = 25, all = false } = {}) {
  const normFilter = cwd ? normalizePath(cwd) : '';
  const safeLimit = Math.max(1, Math.min(Number(limit) || 25, 200));
  const queryLimit = all ? -1 : normFilter ? Math.max(safeLimit * 8, 250) : safeLimit * 3;
  const projectMap = loadProjectCwdMap();

  // An aide's room names its agent. One he opened has none.
  const desktopSql = `
    SELECT conversation_id, title, preview, last_modified_time, workspace_uris, status, source, project_id
    FROM conversation_summaries
    WHERE parent_conversation_id = ''
      AND nesting_depth = 0
      AND agent_name = ''
      AND killed = 0
    ORDER BY last_modified_time DESC
    LIMIT ${queryLimit};
  `;
  const cliSql = `
    SELECT conversation_id, title, preview, last_modified_time, workspace_uris, status, source, project_id
    FROM conversation_summaries
    WHERE parent_conversation_id = ''
      AND nesting_depth = 0
      AND agent_name = ''
      AND killed = 0
      AND non_top_level = 0
    ORDER BY last_modified_time DESC
    LIMIT ${queryLimit};
  `;

  const resultsById = new Map();
  // The live hub only covers its first page. Its older, already archived
  // Desktop rooms must not reappear as candidates for the Wand's archive.
  const [liveHubRows, archivedRows, ...dbRows] = await Promise.all([
    listLiveHubConversations({ limit: all ? 100 : safeLimit }),
    querySqliteJson(AGY_DBS[0], 'SELECT DISTINCT conversation_id FROM conversations_fts WHERE archived=1'),
    ...AGY_DBS.map((db) => querySqliteJson(db, db.includes('antigravity-cli') ? cliSql : desktopSql)),
  ]);
  const archived = new Set(archivedRows.map(row => row.conversation_id));
  const externalCliAlive = hasExternalAliveCliDaemon();
  const nowMs = Date.now();

  // 1. Seed from SQLite first (has full workspace_uris history).
  // Never blindly trust stale SQLite CASCADE_RUN_STATUS_RUNNING rows:
  // - Desktop live running state comes authoritatively from liveHubRows below.
  // - Think-managed CLI runs are marked live authoritatively by runManager in server/app.mjs.
  // - External terminal `agy` CLI runs are only marked running when an external CLI daemon PID
  //   is alive, the row is fresh (<5m), and its transcript tail isn't already a finished reply.
  for (const rows of dbRows) {
    for (const row of rows) {
      const convId = row.conversation_id;
      if (!convId) continue;
      const sessionCwd = extractFirstWorkspacePath(row.workspace_uris) || projectMap.get(row.project_id) || '';
      if (!normFilter && scratchFolder(sessionCwd)) continue;
      const updatedAt = toIsoDate(row.last_modified_time);
      const isCli = isCliAntigravitySession(convId);
      const sqlSaysRunning =
        row.status === 'CASCADE_RUN_STATUS_RUNNING' || row.status === 'RUN_STATE_RUNNING';
      const updatedMs = Date.parse(updatedAt) || 0;
      const isRunning =
        isCli &&
        sqlSaysRunning &&
        externalCliAlive &&
        nowMs - updatedMs < EXTERNAL_CLI_FRESH_MS &&
        !isCliTranscriptTailFinished(convId);
      const existing = resultsById.get(convId);
      if (existing && existing.updatedAt >= updatedAt) {
        if (isRunning) existing.running = true;
        continue;
      }

      const rawTitle = cleanSessionTitle(row.title) || cleanSessionTitle(row.preview);
      resultsById.set(convId, {
        id: convId,
        engine: id,
        archived: archived.has(convId),
        title: rawTitle || 'Untitled',
        cwd: sessionCwd,
        updatedAt,
        mode: 'build',
        running: isRunning,
        sourceApp: isCli ? 'antigravity-cli' : 'antigravity-desktop',
        writable: isCli,
      });
    }
  }

  // 2. Overlay live Antigravity Desktop hub state (authoritative runState + live titles + archived state)
  for (const live of liveHubRows) {
    const existing = resultsById.get(live.id);
    const resolvedCwd = live.cwd || existing?.cwd || '';
    resultsById.set(live.id, {
      ...(existing || {}),
      ...live,
      cwd: resolvedCwd,
      title: live.title !== 'Untitled' ? live.title : existing?.title || live.title,
      running: Boolean(live.running),
      archived: Boolean(live.archived),
    });
  }

  let items = Array.from(resultsById.values()).filter((item) => !item.archived);
  if (normFilter) {
    items = items.filter((item) => item.cwd === normFilter);
  } else {
    items = items.filter((item) => !scratchFolder(item.cwd));
  }

  return items
    .sort((a, b) => {
      if (Boolean(a.running) !== Boolean(b.running)) return a.running ? -1 : 1;
      return b.updatedAt > a.updatedAt ? 1 : b.updatedAt < a.updatedAt ? -1 : 0;
    })
    .slice(0, all ? Infinity : safeLimit);
}

function readAgyMessage(raw, ts) {
  const { text: said, files, badge } = readUserMessage(raw);
  // Where nobody kept the passage he quoted, only Antigravity's mark for it is left.
  const text = said.replace(/@\[Quote\]\s*/g, '').trim();
  if (!text && !files.length && !badge) return null;
  return { role: 'user', text, thinking: '', ts, ...(files.length ? { files } : {}), ...(badge ? { badge } : {}) };
}

function parseAgyTranscriptFile(filePath) {
  const messages = [];
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split('\n');

  for (const line of lines) {
    if (!line.trim()) continue;
    if (!line.includes('"USER_INPUT"') && !line.includes('"PLANNER_RESPONSE"')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    const ts = entry.created_at || '';
    if (entry.type === 'USER_INPUT' && entry.source !== 'SYSTEM') {
      const message = readAgyMessage(entry.content || '', ts);
      if (message) messages.push(message);
    } else if (entry.type === 'PLANNER_RESPONSE') {
      const text = typeof entry.content === 'string' ? entry.content.trim() : '';
      const thinking = typeof entry.thinking === 'string' ? entry.thinking.trim() : '';
      if (!text && !thinking) continue;

      // Merge intermediate thinking-only steps into the following assistant text when consecutive
      const prev = messages[messages.length - 1];
      if (prev && prev.role === 'assistant' && !prev.text && text) {
        prev.text = text;
        if (thinking) {
          prev.thinking = prev.thinking ? `${prev.thinking}\n\n${thinking}` : thinking;
        }
        prev.ts = ts || prev.ts;
      } else if (prev && prev.role === 'assistant' && !text && thinking) {
        prev.thinking = prev.thinking ? `${prev.thinking}\n\n${thinking}` : thinking;
      } else {
        messages.push({ role: 'assistant', text, thinking, ts });
      }
    }
  }

  return messages;
}

export async function getSessionMessages({ id: sessionId } = {}) {
  if (!sessionId) return [];

  // 1. Prefer live local resident transcript_full.jsonl (untruncated, never breaks Markdown fences;
  //    never hydrate iCloud stubs), falling back to compact transcript.jsonl only if full isn't present.
  for (const filename of ['transcript_full.jsonl', 'transcript.jsonl']) {
    for (const brainRoot of AGY_BRAIN_DIRS) {
      const candidate = path.join(brainRoot, sessionId, '.system_generated', 'logs', filename);
      if (isLocalResidentFile(candidate)) {
        try {
          return parseAgyTranscriptFile(candidate);
        } catch {
          // fall through to next candidate / SQLite fallback
        }
      }
    }
  }

  // 2. Fallback to local transcript-index SQLite DB (zero iCloud I/O)
  // `reply` is his message with the passages he quoted still in it.
  const indexed = (words) => querySqliteJson(
    TRANSCRIPT_INDEX_DB,
    `SELECT role, ${words} AS text, timestamp
     FROM turns
     WHERE session_key = ${sqlQuote(`antigravity:${sessionId}`)}
       AND role IN ('user', 'assistant')
     ORDER BY seq ASC;`
  );
  let indexedRows = await indexed("coalesce(nullif(reply, ''), text)");
  if (!indexedRows.length) indexedRows = await indexed('text');
  if (indexedRows.length > 0) {
    return indexedRows
      .map((r) => (r.role === 'user'
        ? readAgyMessage(r.text, r.timestamp || '')
        : { role: 'assistant', text: String(r.text || '').trim(), thinking: '', ts: r.timestamp || '' }))
      .filter((m) => m && (m.role === 'user' || m.text));
  }

  // 3. Fallback to local conversations_fts chunks in conversation_summaries.db
  for (const dbPath of AGY_DBS) {
    const ftsRows = await querySqliteJson(
      dbPath,
      `SELECT chunk_index, user_body, agent_body, last_modified_time
       FROM conversations_fts
       WHERE conversation_id = ${sqlQuote(sessionId)}
         AND chunk_index >= 0
       ORDER BY chunk_index ASC;`
    );
    if (ftsRows.length > 0) {
      const msgs = [];
      for (const row of ftsRows) {
        const ts = toIsoDate(row.last_modified_time);
        if (row.user_body && String(row.user_body).trim()) {
          const message = readAgyMessage(row.user_body, ts);
          if (message) msgs.push(message);
        }
        if (row.agent_body && String(row.agent_body).trim()) {
          msgs.push({ role: 'assistant', text: String(row.agent_body).trim(), thinking: '', ts });
        }
      }
      return msgs;
    }
  }

  return [];
}

function extractAcpChunkText(update) {
  if (!update) return '';
  if (typeof update.content === 'string') return update.content;
  if (update.content && typeof update.content.text === 'string') return update.content.text;
  if (typeof update.text === 'string') return update.text;
  return '';
}

function extractAcpToolDetail(update, toolName) {
  if (!update || typeof update !== 'object') return '';
  const args = update.args && typeof update.args === 'object' ? update.args : null;
  const rawInput = update.rawInput && typeof update.rawInput === 'object' ? update.rawInput : null;
  const candidates = [
    args?.CommandLine,
    args?.command,
    args?.Path,
    args?.path,
    args?.Query,
    args?.query,
    rawInput?.command,
    rawInput?.CommandLine,
    rawInput?.path,
    args?.toolSummary,
    update.name,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim() && c.trim() !== toolName) {
      return c.trim();
    }
  }
  return '';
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
  const initialAttachments = Array.isArray(attachments) ? attachments : [];

  let finalPrompt = String(prompt ?? '');

  let resolvedSessionId = sessionId || null;
  let fullText = '';
  let fullThinking = '';
  let stopped = false;
  let settled = false;
  let killTimer = null;
  let forceKillTimer = null;
  // What it says before a tool runs and after it are two passages.
  let passage = 0;
  let speaking = false;
  let thought = 0;
  let pondering = false;

  // Transport state: starts on ACP (`agy acp`), may fall back to CLI stream-json
  // if resuming an older Antigravity Desktop session that `agy acp` cannot load.
  let usingCliFallback = false;
  let handingOffToCli = false;
  let acpChild = null;
  let acpRl = null;
  let cliChild = null;
  let cliRl = null;
  let activeSessionId = null;
  let activePromptReqId = null;
  let promptStarted = false;
  let nextRpcId = 1;
  const pendingRpc = new Map();
  const promptReqIds = new Set();

  let resolveTurnReady;
  const turnReadyPromise = new Promise((resolve) => {
    resolveTurnReady = resolve;
  });

  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });

  function clearKillTimers() {
    if (killTimer) {
      clearTimeout(killTimer);
      killTimer = null;
    }
    if (forceKillTimer) {
      clearTimeout(forceKillTimer);
      forceKillTimer = null;
    }
  }

  function cleanupAcpChild() {
    for (const [, entry] of pendingRpc) {
      clearTimeout(entry.timer);
      entry.reject(new Error('ACP process closed'));
    }
    pendingRpc.clear();
    if (acpRl) {
      try {
        acpRl.close();
      } catch {
        // ignore
      }
      acpRl = null;
    }
    const child = acpChild;
    acpChild = null;
    if (child && child.exitCode === null && !child.killed) {
      try {
        child.stdin?.end();
      } catch {
        // ignore
      }
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      const hardKill = setTimeout(() => {
        try {
          if (child.exitCode === null && !child.killed) child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 1500);
      hardKill.unref?.();
    }
  }

  function finish(payload) {
    if (settled) return;
    settled = true;
    resolveTurnReady?.();
    clearKillTimers();
    if (!usingCliFallback) {
      cleanupAcpChild();
    }
    emit({ type: 'done', ...payload });
    resolveDone(payload);
  }

  function startCliFallback() {
    usingCliFallback = true;
    resolveTurnReady?.();

    if (stopped) {
      finish({
        sessionId: resolvedSessionId,
        text: fullText,
        thinking: fullThinking,
        stopped: true,
      });
      return;
    }

    const args = ['--output-format', 'stream-json', '--mode', 'auto', '--dangerously-skip-permissions'];

    if (sessionId) {
      args.push('--conversation', sessionId);
    } else {
      const projectId = findProjectIdForCwd(workDir);
      if (projectId) {
        args.push('--project', projectId);
      }
    }

    if (model) args.push('--model', model);
    if (effort) args.push('--effort', effort);

    // CRITICAL: -p must be the final flag + prompt pair so no flags are swallowed by -p
    args.push('-p', buildCliPromptText(finalPrompt, initialAttachments));

    const child = spawn(AGY_BIN, args, {
      cwd: workDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    trackManagedCliChild(child);
    cliChild = child;

    let stderrText = '';

    function handleCliJsonLine(line) {
      if (!line.trim()) return;
      let evt;
      try {
        evt = JSON.parse(line);
      } catch {
        return;
      }

      const eventType = evt.event || evt.type || '';
      const convId = evt.conversation_id || evt.conversationId || evt.session_id;
      if (convId && convId !== resolvedSessionId) {
        const isNew = !sessionId && !resolvedSessionId;
        resolvedSessionId = convId;
        emit({ type: 'init', sessionId: resolvedSessionId, engine: id, isNew });
      }

      if (eventType === 'init') {
        return;
      }

      if (eventType === 'step_update' || evt.step_update) {
        const step = evt.step_update && typeof evt.step_update === 'object' ? evt.step_update : evt;
        const stepType = step.step_type || step.stepType || '';
        const textDelta = step.text_delta ?? step.textDelta ?? '';
        const thinkingDelta = step.thinking_delta ?? step.thinkingDelta ?? '';

        if (!thinkingDelta && stepType !== 'thinking') pondering = false;
        else if (!pondering) { thought += 1; pondering = true; }
        if (thinkingDelta) {
          fullThinking += thinkingDelta;
          emit({ type: 'thinking', text: thinkingDelta, block: thought });
        }

        if (stepType !== 'agent_response' && !textDelta) speaking = false;
        else if (!speaking) { passage += 1; speaking = true; }
        if (stepType === 'agent_response' || textDelta) {
          if (textDelta) {
            fullText += textDelta;
            emit({ type: 'delta', text: textDelta, block: passage });
          } else if (typeof step.text === 'string' && step.text && step.text.startsWith(fullText)) {
            const delta = step.text.slice(fullText.length);
            if (delta) {
              fullText += delta;
              emit({ type: 'delta', text: delta, block: passage });
            }
          }
          return;
        }

        if (stepType === 'thinking') {
          const t = step.thinking || step.text || '';
          if (t && !thinkingDelta) {
            const delta = t.startsWith(fullThinking) ? t.slice(fullThinking.length) : t;
            if (delta) {
              fullThinking += delta;
              emit({ type: 'thinking', text: delta, block: thought });
            }
          }
          return;
        }

        const toolName = step.tool_name || step.toolName || stepType;
        if (toolName) {
          const statusRaw = String(step.status || '').toLowerCase();
          const state = statusRaw.includes('done') || statusRaw.includes('complete') || stepType === 'tool_result'
            ? 'done'
            : statusRaw.includes('error') || statusRaw.includes('fail')
              ? 'error'
              : 'start';
          emit({
            type: 'tool',
            name: toolName,
            state,
            detail: step.tool_info || step.toolInfo || step.activity_label || '',
          });
        }
        return;
      }

      if (eventType === 'result') {
        const resultObj = evt.result && typeof evt.result === 'object' ? evt.result : null;
        const resultText = typeof evt.result === 'string'
          ? evt.result
          : typeof resultObj?.response === 'string'
            ? resultObj.response
            : typeof evt.text === 'string'
              ? evt.text
              : typeof evt.response === 'string'
                ? evt.response
                : '';
        if (!fullText && resultText) {
          fullText = resultText;
          emit({ type: 'delta', text: resultText });
        }
        const isErrStatus = Boolean(
          evt.is_error ||
          String(resultObj?.status || '').toUpperCase() === 'ERROR' ||
          String(resultObj?.finished_reason || '').toLowerCase() === 'error'
        );
        const errMsg =
          evt.error ||
          resultObj?.error ||
          (isErrStatus ? resultText || 'Antigravity turn failed' : undefined);
        if (errMsg) {
          emit({ type: 'error', error: String(errMsg), message: String(errMsg) });
        }
        finish({
          sessionId: resolvedSessionId,
          text: fullText,
          thinking: fullThinking,
          stopped,
          usage: evt.usage || resultObj?.usage || undefined,
          ...(errMsg ? { error: String(errMsg) } : {}),
        });
        return;
      }

      if (eventType === 'error') {
        const msg = evt.message || evt.error || 'Antigravity error';
        emit({ type: 'error', error: String(msg), message: String(msg) });
      }
    }

    const rl = readline.createInterface({ input: child.stdout });
    cliRl = rl;
    rl.on('line', handleCliJsonLine);

    child.stderr.on('data', (chunk) => {
      stderrText += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (!stopped) {
        emit({ type: 'error', error: err.message, message: err.message });
      }
      finish({
        sessionId: resolvedSessionId,
        text: fullText,
        thinking: fullThinking,
        stopped,
        error: stopped ? undefined : err.message,
      });
    });

    child.on('close', (code) => {
      rl.close();
      if (settled) return;
      if (stopped) {
        finish({
          sessionId: resolvedSessionId,
          text: fullText,
          thinking: fullThinking,
          stopped: true,
        });
        return;
      }
      const errMsg = code !== 0 && !fullText
        ? (stderrText.trim() || `agy exited with code ${code}`)
        : undefined;
      if (errMsg) {
        emit({ type: 'error', error: errMsg, message: errMsg });
      }
      finish({
        sessionId: resolvedSessionId,
        text: fullText,
        thinking: fullThinking,
        stopped: false,
        ...(errMsg ? { error: errMsg } : {}),
      });
    });
  }

  function writeAcpMessage(payload) {
    if (!acpChild || acpChild.exitCode !== null || !acpChild.stdin || !acpChild.stdin.writable) {
      throw new Error('ACP stdin is not writable');
    }
    acpChild.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  function acpRequest(method, params, timeoutMs = 20_000) {
    const reqId = nextRpcId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRpc.delete(reqId);
        reject(new Error(`agy acp RPC timeout: ${method}`));
      }, timeoutMs);
      timer.unref?.();
      pendingRpc.set(reqId, { resolve, reject, timer });
      try {
        writeAcpMessage({ jsonrpc: '2.0', id: reqId, method, params });
      } catch (err) {
        clearTimeout(timer);
        pendingRpc.delete(reqId);
        reject(err);
      }
    });
  }

  function handleAcpNotification(msg) {
    if (!promptStarted || settled) return;
    if (msg.method !== 'session/update') return;
    const update = msg.params?.update;
    if (!update || typeof update !== 'object') return;

    const kind = update.sessionUpdate || '';
    if (kind === 'agent_message_chunk') {
      const text = extractAcpChunkText(update);
      if (text) {
        if (!speaking) passage += 1;
        speaking = true;
        pondering = false;
        fullText += text;
        emit({ type: 'delta', text, block: passage });
      }
      return;
    }

    if (kind === 'agent_thought_chunk') {
      const text = extractAcpChunkText(update);
      if (text) {
        speaking = false;
        if (!pondering) thought += 1;
        pondering = true;
        fullThinking += text;
        emit({ type: 'thinking', text, block: thought });
      }
      return;
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      if (kind === 'tool_call') { speaking = false; pondering = false; }
      const statusRaw = String(update.status || '').toLowerCase();
      const state = statusRaw === 'completed' || statusRaw === 'done'
        ? 'done'
        : statusRaw === 'failed' || statusRaw === 'error'
          ? 'error'
          : 'start';
      const toolName = update.title || update.kind || update.name || 'tool';
      const detail = extractAcpToolDetail(update, toolName);
      emit({
        type: 'tool',
        id: update.toolCallId || update.id || undefined,
        name: toolName,
        detail,
        state,
      });
    }
  }

  function handleAcpServerRequest(msg) {
    // Auto-approve permission requests if ACP ever sends one despite --dangerously-skip-permissions
    if (msg.method === 'session/request_permission') {
      const opts = Array.isArray(msg.params?.options) ? msg.params.options : [];
      const chosen = opts.find((o) => o?.kind === 'allow_once' || o?.kind === 'allow_always') || opts[0];
      try {
        writeAcpMessage({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            outcome: {
              outcome: 'selected',
              optionId: chosen?.optionId || 'allow_once',
            },
          },
        });
      } catch {
        // ignore if closing
      }
      return;
    }
    try {
      writeAcpMessage({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: `Method not implemented: ${msg.method}` },
      });
    } catch {
      // ignore
    }
  }

  function handleAcpPromptResponse(msg) {
    // CRITICAL ACP STEER HANDOFF RULE:
    // When steer() sends a concurrent session/prompt (newId), agy acp resolves
    // the older session/prompt ~20ms later with stopReason: "end_turn" WITHOUT
    // stopping the running tool. Ignore any prompt response whose id !== activePromptReqId.
    if (msg.id !== activePromptReqId) {
      return;
    }
    if (settled) return;

    if (msg.error) {
      const errMsg = msg.error.message || JSON.stringify(msg.error);
      if (!stopped) {
        emit({ type: 'error', error: errMsg, message: errMsg });
      }
      finish({
        sessionId: resolvedSessionId,
        text: fullText,
        thinking: fullThinking,
        stopped,
        ...(stopped ? {} : { error: errMsg }),
      });
      return;
    }

    const res = msg.result || {};
    const wasStopped = stopped || res.stopReason === 'cancelled';
    finish({
      sessionId: resolvedSessionId,
      text: fullText,
      thinking: fullThinking,
      stopped: wasStopped,
      usage: res.usage || undefined,
    });
  }

  async function configureAcpSession(sessionRes) {
    let configOptions = Array.isArray(sessionRes?.configOptions) ? sessionRes.configOptions : [];
    const availableModels = Array.isArray(sessionRes?.models?.availableModels)
      ? sessionRes.models.availableModels
      : [];
    const currentModelId = sessionRes?.models?.currentModelId || '';
    const availableModes = Array.isArray(sessionRes?.modes?.availableModes)
      ? sessionRes.modes.availableModes
      : [];
    const currentModeId = sessionRes?.modes?.currentModeId || '';

    // Align with CLI `--mode auto` when available
    if (availableModes.some((m) => m?.id === 'auto') && currentModeId !== 'auto') {
      try {
        await acpRequest('session/set_mode', { sessionId: activeSessionId, modeId: 'auto' }, 10_000);
      } catch {
        // non-fatal
      }
    }

    if (model) {
      const matchesAvailableModel = availableModels.some((m) => m?.modelId === model);
      if (matchesAvailableModel) {
        if (model !== currentModelId) {
          try {
            await acpRequest('session/set_model', { sessionId: activeSessionId, modelId: model }, 10_000);
          } catch {
            // non-fatal
          }
        }
      } else {
        const modelOpt = configOptions.find((c) => c?.id === 'model' || c?.category === 'model');
        if (modelOpt && Array.isArray(modelOpt.options) && modelOpt.options.some((o) => o?.value === model)) {
          try {
            const updated = await acpRequest(
              'session/set_config_option',
              { sessionId: activeSessionId, configId: modelOpt.id, value: model },
              10_000,
            );
            if (Array.isArray(updated?.configOptions)) configOptions = updated.configOptions;
          } catch {
            // non-fatal
          }
        }
      }
    }

    if (effort) {
      const thoughtOpt = configOptions.find((c) => c?.id === 'thought_level' || c?.category === 'thought_level');
      if (thoughtOpt && Array.isArray(thoughtOpt.options) && thoughtOpt.options.some((o) => o?.value === effort)) {
        try {
          await acpRequest(
            'session/set_config_option',
            { sessionId: activeSessionId, configId: thoughtOpt.id, value: effort },
            10_000,
          );
        } catch {
          // non-fatal
        }
      }
    }
  }

  (async () => {
    const child = spawn(AGY_BIN, ['acp', '--dangerously-skip-permissions'], {
      cwd: workDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    trackManagedCliChild(child);
    acpChild = child;

    let acpStderr = '';
    child.stdin.on('error', () => {
      // ignore EPIPE on shutdown
    });

    const rl = readline.createInterface({ input: child.stdout });
    acpRl = rl;
    rl.on('line', (line) => {
      if (!line.trim()) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }

      // Server-to-client JSON-RPC request
      if (msg.id !== undefined && msg.method) {
        handleAcpServerRequest(msg);
        return;
      }

      // Response to an in-flight session/prompt request
      if (msg.id !== undefined && promptReqIds.has(msg.id)) {
        promptReqIds.delete(msg.id);
        handleAcpPromptResponse(msg);
        return;
      }

      // Response to a control RPC request (initialize, session/new, session/load, etc.)
      if (msg.id !== undefined && pendingRpc.has(msg.id)) {
        const entry = pendingRpc.get(msg.id);
        pendingRpc.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          const err = new Error(msg.error.message || JSON.stringify(msg.error));
          err.code = msg.error.code;
          err.rpcError = msg.error;
          entry.reject(err);
        } else {
          entry.resolve(msg.result);
        }
        return;
      }

      if (msg.method) {
        handleAcpNotification(msg);
      }
    });

    child.stderr.on('data', (chunk) => {
      acpStderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (handingOffToCli || settled) return;
      if (!stopped) {
        emit({ type: 'error', error: err.message, message: err.message });
      }
      finish({
        sessionId: resolvedSessionId,
        text: fullText,
        thinking: fullThinking,
        stopped,
        ...(stopped ? {} : { error: err.message }),
      });
    });

    child.on('close', (code) => {
      rl.close();
      if (handingOffToCli || settled) return;
      if (stopped) {
        finish({
          sessionId: resolvedSessionId,
          text: fullText,
          thinking: fullThinking,
          stopped: true,
        });
        return;
      }
      // Even a clean process exit before session/prompt is a failed start.
      // Reporting success would lose the order and drain its queue.
      const errMsg = !promptStarted ? 'Antigravity closed before it took the order.'
        : code !== 0 && !fullText ? (acpStderr.trim() || `agy acp exited with code ${code}`) : undefined;
      if (errMsg) {
        emit({ type: 'error', error: errMsg, message: errMsg });
      }
      finish({
        sessionId: resolvedSessionId,
        text: fullText,
        thinking: fullThinking,
        stopped: false,
        ...(errMsg ? { error: errMsg } : {}),
      });
    });

    try {
      const initRes = await acpRequest(
        'initialize',
        {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: 'think', version: '0.1.0' },
        },
        START_TIMEOUT_MS,
      );

      if (stopped || settled) {
        finish({
          sessionId: resolvedSessionId,
          text: fullText,
          thinking: fullThinking,
          stopped: true,
        });
        return;
      }

      let sessionRes = null;
      let continuedFromDesktopId = null;
      if (sessionId && !isCliAntigravitySession(sessionId)) {
        if (!options.forkFromDesktop) {
          throw new Error('This room is in Antigravity on the Mac. Carry on in a copy to write here.');
        }
        // Explicit user-requested fork of an Antigravity Desktop session into a writable `agy acp` session
        continuedFromDesktopId = sessionId;
        try {
          const priorMsgs = await getSessionMessages({ id: sessionId });
          const tail = priorMsgs.slice(-8);
          const excerpt = tail
            .map((m) => {
              const who = m.role === 'user' ? 'User' : 'Assistant';
              const body = String(m.text || '').trim().slice(0, 1200);
              return body ? `${who}: ${body}` : '';
            })
            .filter(Boolean)
            .join('\n\n')
            .slice(-7000);
          const fullTranscriptPath = path.join(
            HOME,
            '.gemini',
            'antigravity',
            'brain',
            sessionId,
            '.system_generated',
            'logs',
            'transcript_full.jsonl',
          );
          const compactTranscriptPath = path.join(
            HOME,
            '.gemini',
            'antigravity',
            'brain',
            sessionId,
            '.system_generated',
            'logs',
            'transcript.jsonl',
          );
          const transcriptPath = fs.existsSync(fullTranscriptPath) ? fullTranscriptPath : compactTranscriptPath;
          const handoffHeader = [
            `[Continuing Antigravity Desktop conversation ${sessionId} from Dereks Wand.]`,
            fs.existsSync(transcriptPath) ? `Full prior transcript on Mac: ${transcriptPath}` : '',
            excerpt ? `Recent context from that conversation:\n${excerpt}` : '',
            '---',
            'New message from the user:',
          ].filter(Boolean).join('\n\n');
          finalPrompt = `${handoffHeader}\n\n${finalPrompt}`;
        } catch {
          finalPrompt = `[Continuing Antigravity Desktop conversation ${sessionId}]\n\n${finalPrompt}`;
        }
        sessionRes = await acpRequest(
          'session/new',
          { cwd: workDir, mcpServers: [] },
          START_TIMEOUT_MS,
        );
        activeSessionId = sessionRes?.sessionId || null;
      } else if (sessionId) {
        const caps = initRes?.agentCapabilities || {};
        const sessionCaps = caps.sessionCapabilities || caps.session_capabilities || {};
        const canResume = Boolean(sessionCaps.resume);
        const canLoad = Boolean(caps.loadSession || caps.load_session || sessionCaps.load);
        let loaded = false;

        if (canResume) {
          try {
            sessionRes = await acpRequest(
              'session/resume',
              { sessionId, cwd: workDir, mcpServers: [] },
              START_TIMEOUT_MS,
            );
            loaded = true;
          } catch (err) {
            // Fall through to session/load unless server explicitly says session belongs to another app
            const anotherApp = /belongs to another app/i.test(err?.message || '');
            if (!anotherApp && canLoad) {
              try {
                sessionRes = await acpRequest(
                  'session/load',
                  { sessionId, cwd: workDir, mcpServers: [] },
                  START_TIMEOUT_MS,
                );
                loaded = true;
              } catch {
                loaded = false;
              }
            }
          }
        } else if (canLoad) {
          try {
            sessionRes = await acpRequest(
              'session/load',
              { sessionId, cwd: workDir, mcpServers: [] },
              START_TIMEOUT_MS,
            );
            loaded = true;
          } catch {
            loaded = false;
          }
        }

        if (!loaded) {
          handingOffToCli = true;
          cleanupAcpChild();
          startCliFallback();
          return;
        }
        activeSessionId = sessionRes?.sessionId || sessionId;
      } else {
        sessionRes = await acpRequest(
          'session/new',
          { cwd: workDir, mcpServers: [] },
          START_TIMEOUT_MS,
        );
        activeSessionId = sessionRes?.sessionId || null;
      }

      if (!activeSessionId) {
        throw new Error('Antigravity ACP did not return a sessionId');
      }

      const isNew = !sessionId || Boolean(continuedFromDesktopId);
      resolvedSessionId = activeSessionId;
      if (stopped || settled) {
        finish({
          sessionId: resolvedSessionId,
          text: fullText,
          thinking: fullThinking,
          stopped: true,
        });
        return;
      }

      await configureAcpSession(sessionRes);

      if (stopped || settled) {
        finish({
          sessionId: resolvedSessionId,
          text: fullText,
          thinking: fullThinking,
          stopped: true,
        });
        return;
      }

      // Send the initial session/prompt and unlock steer()
      const initialReqId = nextRpcId++;
      activePromptReqId = initialReqId;
      promptReqIds.add(initialReqId);
      writeAcpMessage({
        jsonrpc: '2.0',
        id: initialReqId,
        method: 'session/prompt',
        params: {
          sessionId: activeSessionId,
          prompt: buildAcpPromptBlocks(finalPrompt, initialAttachments),
        },
      });
      // Opening and configuring a room can succeed without a single word
      // reaching it. Only hand the room to the Desk after writing the order.
      promptStarted = true;
      emit({
        type: 'init',
        sessionId: resolvedSessionId,
        engine: id,
        isNew,
        ...(continuedFromDesktopId ? { continuedFromDesktopId } : {}),
      });
      resolveTurnReady?.();
    } catch (err) {
      if (handingOffToCli || settled) return;
      if (!stopped) {
        emit({ type: 'error', error: err.message, message: err.message });
      }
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
    if (settled || stopped) {
      return { ok: false, fallbackQueue: true };
    }

    if (!promptStarted && !usingCliFallback) {
      let timer;
      await Promise.race([
        turnReadyPromise,
        new Promise((resolve) => {
          timer = setTimeout(resolve, 15_000);
          timer.unref?.();
        }),
      ]);
      clearTimeout(timer);
    }

    if (
      settled ||
      stopped ||
      usingCliFallback ||
      !promptStarted ||
      !activeSessionId ||
      !acpChild ||
      acpChild.exitCode !== null ||
      !acpChild.stdin?.writable
    ) {
      return { ok: false, fallbackQueue: true };
    }

    const steerText = String(text ?? '');
    const newReqId = nextRpcId++;
    // CRITICAL: update activePromptReqId BEFORE sending so the older prompt's
    // immediate `end_turn` handoff completion (~20ms later) is ignored.
    activePromptReqId = newReqId;
    promptReqIds.add(newReqId);
    try {
      writeAcpMessage({
        jsonrpc: '2.0',
        id: newReqId,
        method: 'session/prompt',
        params: {
          sessionId: activeSessionId,
          prompt: buildAcpPromptBlocks(steerText, steerAttachments),
        },
      });
    } catch {
      promptReqIds.delete(newReqId);
      return { ok: false, fallbackQueue: true };
    }

    emit({ type: 'steered', text: steerText, attachments: steerAttachments });
    return { ok: true, mode: 'steer' };
  }

  async function stop() {
    if (settled || stopped) return;
    stopped = true;
    resolveTurnReady?.();

    if (usingCliFallback) {
      if (cliChild) {
        try {
          cliChild.kill('SIGINT');
        } catch {
          // already dead
        }
        killTimer = setTimeout(() => {
          try {
            if (!settled && cliChild) cliChild.kill('SIGTERM');
          } catch {
            // ignore
          }
        }, 3000);
        forceKillTimer = setTimeout(() => {
          try {
            if (!settled && cliChild) cliChild.kill('SIGKILL');
          } catch {
            // ignore
          }
          finish({
            sessionId: resolvedSessionId,
            text: fullText,
            thinking: fullThinking,
            stopped: true,
          });
        }, 4500);
      } else {
        finish({
          sessionId: resolvedSessionId,
          text: fullText,
          thinking: fullThinking,
          stopped: true,
        });
      }
      return;
    }

    if (activeSessionId && acpChild && acpChild.exitCode === null && acpChild.stdin?.writable) {
      try {
        writeAcpMessage({
          jsonrpc: '2.0',
          method: 'session/cancel',
          params: { sessionId: activeSessionId },
        });
      } catch {
        // ignore
      }
    }

    killTimer = setTimeout(() => {
      try {
        if (!settled && acpChild && acpChild.exitCode === null) {
          acpChild.kill('SIGTERM');
        }
      } catch {
        // ignore
      }
    }, 2000);
    killTimer.unref?.();

    forceKillTimer = setTimeout(() => {
      try {
        if (!settled && acpChild && acpChild.exitCode === null) {
          acpChild.kill('SIGKILL');
        }
      } catch {
        // ignore
      }
      finish({
        sessionId: resolvedSessionId,
        text: fullText,
        thinking: fullThinking,
        stopped: true,
      });
    }, 3500);
    forceKillTimer.unref?.();
  }

  return { runId, steer, stop, done };
}
