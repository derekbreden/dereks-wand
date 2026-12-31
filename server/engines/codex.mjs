import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { canOpen, formatAttachmentPathsNote } from '../attachments.mjs';
import { withDefaultEffort } from './effort.mjs';
import { querySqliteJson } from './sqlite.mjs';
import { hasOtherWriter, liveThreads, pendingInputs, queueWithWriter } from './codex-queue.mjs';
import { plainTitle, scratchFolder } from './glass.mjs';
import { readUserMessage } from './user-text.mjs';

export const id = 'codex';
export const label = 'Codex';

const HOME = os.homedir();
const DEFAULT_CWD = process.env.THINK_ROOT_DIR || path.join(HOME, 'Developer');
const CODEX_BIN = process.env.THINK_CODEX_BIN || '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex';
const CODEX_HOME = process.env.CODEX_HOME || path.join(HOME, '.codex');
const CODEX_STATE_DB = path.join(CODEX_HOME, 'state_5.sqlite');
const CODEX_HISTORY_DB = path.join(CODEX_HOME, 'thread_history_1.sqlite');
// Signing in over a phone's hotspot can take most of a minute. Waiting costs
// nothing, and giving up loses his order.
const START_TIMEOUT_MS = 90_000;
const CODEX_MODELS_FALLBACK_FILE = path.join(HOME, '.codex', 'models-no-required-opener.json');

const PICTURE = /\.(?:png|jpe?g|gif|webp|heic)$/i;

const DEFAULT_MODELS = [
  { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], default: true },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
  { id: 'gpt-6-luna', label: 'GPT-6-Luna', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
].map(withDefaultEffort);

function sqlQuote(str) {
  return `'${String(str ?? '').replace(/'/g, "''")}'`;
}

function normalizePath(p) {
  if (!p) return '';
  let out = String(p).trim();
  if (out.length > 1 && out.endsWith('/')) out = out.slice(0, -1);
  return out;
}

function toIsoFromEpoch(val) {
  if (!val) return new Date(0).toISOString();
  const n = Number(val);
  if (Number.isNaN(n) || n <= 0) return new Date(0).toISOString();
  const ms = n > 1e12 ? n : n * 1000;
  return new Date(ms).toISOString();
}

function titleOf(name, preview) {
  const first = readUserMessage(preview);
  return plainTitle(name) || plainTitle(first.text) || plainTitle(first.files.map((f) => f.name).join(', '), 'Untitled');
}

function summarizeCodexItem(item) {
  if (!item || typeof item !== 'object') return '';
  if (typeof item.command === 'string') return item.command;
  if (Array.isArray(item.command)) return item.command.join(' ');
  if (typeof item.query === 'string') return item.query;
  if (typeof item.arguments?.title === 'string') return item.arguments.title;
  if (typeof item.tool === 'string') return item.tool;
  if (typeof item.path === 'string') return item.path;
  if (typeof item.filePath === 'string') return item.filePath;
  if (Array.isArray(item.changes) && item.changes.length > 0) {
    return item.changes.map((c) => c.path || c.file).filter(Boolean).join(', ');
  }
  return '';
}

export class CodexAppServerClient {
  constructor() {
    this.onToolCall = null;
    this.child = null;
    this.rl = null;
    this.nextId = 1;
    this.pending = new Map();
    this.threadListeners = new Map();
    this.readyPromise = null;
  }

  async ensureReady() {
    if (this.child && !this.child.killed && this.child.exitCode === null && this.readyPromise) {
      return this.readyPromise;
    }
    this.readyPromise = this._start();
    try {
      await this.readyPromise;
    } catch (err) {
      this.readyPromise = null;
      throw err;
    }
  }

  async _start() {
    if (!fs.existsSync(CODEX_BIN)) {
      throw new Error(`Codex binary not found at ${CODEX_BIN}`);
    }

    const child = spawn(CODEX_BIN, ['app-server', '--listen', 'stdio://'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    this.child = child;

    const rl = readline.createInterface({ input: child.stdout });
    this.rl = rl;

    rl.on('line', (line) => {
      if (!line.trim()) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }

      // Server requests have their own ID space, independent of ours.
      if (msg.method === 'item/tool/call' && msg.id !== undefined && this.onToolCall) {
        let result;
        try {
          result = this.onToolCall(msg.params);
        } catch {
          result = { success: false, contentItems: [{ type: 'inputText', text: 'Lookup unavailable.' }] };
        }
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
        return;
      }
      if (!msg.method && msg.id !== undefined && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          const err = new Error(msg.error.message || JSON.stringify(msg.error));
          err.code = msg.error.code;
          err.data = msg.error.data;
          err.rpcError = msg.error;
          entry.reject(err);
        } else {
          entry.resolve(msg.result);
        }
        return;
      }

      if (msg.method) {
        const params = msg.params || {};
        const threadId = params.threadId || params.thread?.id;
        if (threadId && this.threadListeners.has(threadId)) {
          for (const listener of Array.from(this.threadListeners.get(threadId))) {
            try {
              listener(msg.method, params);
            } catch {
              // isolate listener errors
            }
          }
        }
      }
    });

    child.stderr.on('data', () => {
      // swallow noisy rust tracing logs unless needed
    });

    child.on('exit', () => {
      if (this.child === child) {
        this.child = null;
        this.readyPromise = null;
      }
      for (const [, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error('codex app-server exited'));
      }
      this.pending.clear();
      for (const [, listeners] of this.threadListeners) {
        for (const listener of Array.from(listeners)) {
          try {
            listener('__server_exit__', {});
          } catch {
            // ignore
          }
        }
      }
    });

    await this._rawRequest('initialize', {
      clientInfo: { name: 'think', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    }, START_TIMEOUT_MS);
    this._rawNotify('initialized', {});
  }

  _rawRequest(method, params, timeoutMs = 20_000) {
    if (!this.child || this.child.exitCode !== null) {
      return Promise.reject(new Error('codex app-server is not running'));
    }
    const reqId = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error(`codex RPC timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(reqId, { resolve, reject, timer });
      this.child.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: reqId, method, params })}\n`
      );
    });
  }

  _rawNotify(method, params) {
    if (!this.child || this.child.exitCode !== null) return;
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async request(method, params = {}, timeoutMs = 20_000) {
    await this.ensureReady();
    return this._rawRequest(method, params, timeoutMs);
  }

  subscribeThread(threadId, listener) {
    if (!this.threadListeners.has(threadId)) {
      this.threadListeners.set(threadId, new Set());
    }
    this.threadListeners.get(threadId).add(listener);
    return () => {
      const set = this.threadListeners.get(threadId);
      if (!set) return;
      set.delete(listener);
      if (set.size === 0) this.threadListeners.delete(threadId);
    };
  }

  close() {
    this.readyPromise = null;
    if (this.rl) {
      try {
        this.rl.close();
      } catch {
        // ignore
      }
      this.rl = null;
    }
    if (this.child) {
      const c = this.child;
      this.child = null;
      try {
        c.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  }
}

const serverClient = new CodexAppServerClient();

export function closeServer() {
  // A caller removing a disposable home must wait for the last SQLite writes.
  const child = serverClient.child;
  const stopped = child && new Promise(resolve => child.once('close', resolve));
  serverClient.close();
  return stopped;
}

export async function setTitle(sessionId, title = '') {
  if (!sessionId) return { ok: false, error: 'Missing sessionId' };
  const clean = String(title || '').trim();
  if (!clean) return { ok: false, error: 'Empty title' };
  try {
    await serverClient.request('thread/name/set', { threadId: sessionId, name: clean }, 6000);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || 'Codex thread rename unavailable' };
  }
}

function readFallbackModelsFile() {
  try {
    if (!fs.existsSync(CODEX_MODELS_FALLBACK_FILE)) return DEFAULT_MODELS;
    const data = JSON.parse(fs.readFileSync(CODEX_MODELS_FALLBACK_FILE, 'utf8'));
    const list = Array.isArray(data?.models) ? data.models : [];
    const mapped = list
      .filter((m) => m.visibility === 'list' && m.slug)
      .map((m, i) => withDefaultEffort({
        id: m.slug,
        label: m.display_name || m.slug,
        efforts: (m.supported_reasoning_levels || []).map((e) => e.effort || e).filter(Boolean),
        default: i === 0,
      }));
    return mapped.length > 0 ? mapped : DEFAULT_MODELS;
  } catch {
    return DEFAULT_MODELS;
  }
}

export async function getStatus() {
  if (!fs.existsSync(CODEX_BIN)) {
    return {
      id,
      label,
      ok: false,
      authMode: 'missing',
      detail: `Codex binary not found at ${CODEX_BIN}`,
      models: DEFAULT_MODELS,
    };
  }

  try {
    const [accRes, modelRes] = await Promise.all([
      serverClient.request('account/read', {}).catch(() => null),
      serverClient.request('model/list', { limit: 25 }).catch(() => null),
    ]);

    const modelsRaw = Array.isArray(modelRes?.data) ? modelRes.data : [];
    const models = modelsRaw.length > 0
      ? modelsRaw.map((m) => withDefaultEffort({
        id: m.model || m.id,
        label: m.displayName || m.model || m.id,
        efforts: (m.supportedReasoningEfforts || [])
          .map((e) => (typeof e === 'string' ? e : e.reasoningEffort || e.effort))
          .filter(Boolean),
        default: Boolean(m.isDefault),
      }))
      : readFallbackModelsFile();

    const account = accRes?.account;
    const authMode = account?.type || 'chatgpt';
    const detail = account?.email
      ? `${account.email}${account.planType ? ` (${account.planType})` : ''}`
      : 'Codex app-server ready';

    return {
      id,
      label,
      ok: true,
      authMode,
      detail,
      models,
    };
  } catch (err) {
    return {
      id,
      label,
      ok: false,
      authMode: 'error',
      detail: err.message,
      models: readFallbackModelsFile(),
    };
  }
}

// The Desk used to abandon the whole list at 8s, two seconds before
// thread/list would even try the local index. Read the same top-level rooms
// directly. An attached conversation belongs inside its parent, and a thread
// with no preview hasn't had its first turn yet.
function indexedThreads(cwd, limit) {
  const db = new DatabaseSync(CODEX_STATE_DB, { readOnly: true });
  try {
    const rows = db.prepare(`SELECT id, name, preview, cwd, updated_at_ms AS updatedAt
       FROM threads
       WHERE archived = 0 AND preview <> '' AND attached_thread_parent_id IS NULL
         AND source IN ('cli', 'vscode', '{"custom":"atlas"}', '{"custom":"chatgpt"}')
         ${cwd ? 'AND cwd = ?' : ''}
       ORDER BY updated_at_ms DESC, id DESC`);
    const threads = [];
    for (const row of rows.iterate(...(cwd ? [cwd] : []))) {
      if (!cwd && scratchFolder(row.cwd)) continue;
      threads.push(row);
      if (threads.length >= limit) break;
    }
    return threads;
  } finally {
    db.close();
  }
}

export async function listSessions({ cwd, limit = 25, all = false } = {}) {
  const normFilter = normalizePath(cwd);
  const safeLimit = Math.max(1, Math.min(Number(limit) || 25, 200));
  let items;
  try {
    items = indexedThreads(normFilter, all ? Infinity : safeLimit);
  } catch {
    // A fresh install, busy database or another version of the index.
    const params = { limit: safeLimit };
    if (normFilter) params.cwd = normFilter;
    items = [];
    do {
      const res = await serverClient.request('thread/list', params, 3000);
      items.push(...res.data.filter(t => normFilter || !scratchFolder(t.cwd)));
      params.cursor = res.nextCursor;
    } while (all && params.cursor);
  }
  const live = await liveThreads(CODEX_HISTORY_DB, items.map(t => t.id));
  return items.map(t => ({
    id: t.id,
    engine: id,
    running: t.status?.type === 'active' || live.has(t.id),
    title: titleOf(t.name, t.preview),
    cwd: normalizePath(t.cwd || ''),
    updatedAt: toIsoFromEpoch(t.updatedAt),
    mode: 'build',
  }));
}

/** The folder a room began in, whatever the app that asks believes. */
export async function getFolder(threadId) {
  const [row] = await querySqliteJson(CODEX_STATE_DB, `SELECT cwd FROM threads WHERE id = ${sqlQuote(threadId)};`);
  return normalizePath(row?.cwd || '');
}

export async function setArchived(threadId, archived = true) {
  if (!threadId) return { ok: false, error: 'Missing threadId' };
  try {
    await serverClient.request(
      archived ? 'thread/archive' : 'thread/unarchive',
      { threadId },
      6000,
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || 'Codex archive update failed' };
  }
}

function extractCodexText(item) {
  if (!item) return '';
  if (typeof item.text === 'string') return item.text.trim();
  if (Array.isArray(item.content)) {
    return item.content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .filter(Boolean)
      .join('\n')
      .trim();
  }
  return '';
}

function extractCodexReasoning(item) {
  if (!item) return '';
  const parts = [];
  if (Array.isArray(item.summary)) {
    for (const s of item.summary) {
      if (typeof s === 'string' && s.trim()) parts.push(s.trim());
      else if (s?.text) parts.push(String(s.text).trim());
    }
  }
  if (Array.isArray(item.content)) {
    for (const c of item.content) {
      if (typeof c === 'string' && c.trim()) parts.push(c.trim());
      else if (c?.text) parts.push(String(c.text).trim());
    }
  }
  if (typeof item.text === 'string' && item.text.trim()) parts.push(item.text.trim());
  return parts.join('\n').trim();
}

function readCodexMessage(item, ts) {
  const { text, files, badge } = readUserMessage(extractCodexText(item));
  for (const part of Array.isArray(item.content) ? item.content : []) {
    if (part?.type === 'localImage' && part.path && !files.some((f) => f.path === part.path)) {
      files.push({ path: part.path, name: path.basename(part.path) });
    }
  }
  if (!text && !files.length && !badge) return null;
  return { role: 'user', text, thinking: '', ts, ...(item.clientId ? { clientId: item.clientId } : {}), ...(files.length ? { files } : {}), ...(badge ? { badge } : {}) };
}

// Codex keeps its own copy of every picture he sent, in the room's record on
// the Mac. That is the one to show once the file itself has moved or won't open.
const keptAs = (file) => crypto.createHash('sha256').update(file).digest('hex').slice(0, 24);
const keptPictures = new Map(); // room → what looking found

async function recordOf(threadId) {
  const [row] = await querySqliteJson(CODEX_STATE_DB, `SELECT rollout_path FROM threads WHERE id = ${sqlQuote(threadId)};`);
  try {
    const stat = row && fs.statSync(row.rollout_path);
    return stat && !(stat.size > 0 && stat.blocks === 0) ? row.rollout_path : null;
  } catch {
    return null;
  }
}

/** Each picture in a room's record: `see(id, address)` until it says it has seen enough. */
async function eachKept(threadId, see) {
  const file = await recordOf(threadId);
  if (!file) return;
  const input = fs.createReadStream(file, { encoding: 'utf8' });
  try {
    for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
      if (!line.includes('<image name=') || !line.includes('"input_image"')) continue;
      let parts;
      try { parts = JSON.parse(line).payload?.content; } catch { continue; }
      for (const [i, part] of (Array.isArray(parts) ? parts : []).entries()) {
        const from = /<image name=[^>]*? path="([^"]+)">/.exec(part?.text || '')?.[1];
        const address = parts[i + 1]?.image_url;
        if (from && typeof address === 'string' && address.startsWith('data:image/') && see(keptAs(from), address)) return;
      }
    }
  } catch {
    // The record has gone, or this Mac won't let it be read.
  } finally {
    input.destroy();
  }
}

async function withKeptPictures(threadId, messages) {
  const lost = messages.flatMap((m) => m.files || []).filter((f) => f.path && PICTURE.test(f.path) && !canOpen(f.path));
  if (!lost.length) return messages;
  const known = keptPictures.get(threadId) || new Map();
  const wanted = new Set(lost.map((f) => keptAs(f.path)).filter((key) => !known.has(key)));
  if (wanted.size) {
    const missing = new Set(wanted);
    await eachKept(threadId, (key) => { known.set(key, true); missing.delete(key); return !missing.size; });
    for (const key of missing) known.set(key, false);
    keptPictures.set(threadId, known);
  }
  for (const file of lost) if (known.get(keptAs(file.path))) file.kept = keptAs(file.path);
  return messages;
}

/** A picture he sent in a Codex room: { mimeType, bytes } */
export async function readPicture({ id: threadId, picture } = {}) {
  let found = null;
  await eachKept(threadId, (key, address) => {
    if (key !== picture) return false;
    const [, mimeType, data] = /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(address) || [];
    found = data ? { mimeType, bytes: Buffer.from(data, 'base64') } : null;
    return true;
  });
  return found;
}

export async function getSessionMessages({ id: threadId } = {}) {
  if (!threadId) return [];
  // A queued cast can outlive the Wand daemon. Take the queue snapshot
  // first, then let a delivered turn supersede it by client id.
  const queued = await pendingInputs(serverClient, threadId).catch(() => []);
  const messages = await readHistory(threadId);
  for (const submission of queued) {
    const clientId = submission.clientUserMessageId;
    if (clientId && messages.some(m => m.clientId?.toLowerCase() === clientId.toLowerCase())) continue;
    const item = { clientId, content: submission.input };
    const message = readCodexMessage(item, '');
    if (message) messages.push({ ...message, badge: 'Queued in Codex on the Mac' });
  }
  return withKeptPictures(threadId, messages);
}

// Codex says which of its words are the answer and which it said on the way.
const onTheWay = ({ phase }) => (phase ? { working: phase === 'commentary' } : {});

async function readHistory(threadId) {
  try {
    const res = await serverClient.request('thread/read', { threadId, includeTurns: true }, 12_000);
    const turns = Array.isArray(res?.thread?.turns) ? res.thread.turns : [];
    const messages = [];
    const live = turns.some(t => t.status === 'interrupted' && !t.completedAt)
      && (await liveThreads(CODEX_HISTORY_DB, [threadId])).has(threadId);

    for (const turn of turns) {
      const items = Array.isArray(turn.items) ? turn.items : [];
      let pendingThinking = [];
      for (const item of items) {
        const ts = item.completedAtMs || item.startedAtMs
          ? toIsoFromEpoch(item.completedAtMs || item.startedAtMs)
          : '';
        if (item.type === 'userMessage') {
          const message = readCodexMessage(item, ts);
          if (message) messages.push(message);
        } else if (item.type === 'reasoning') {
          const r = extractCodexReasoning(item);
          if (r) pendingThinking.push(r);
        } else if (item.type === 'agentMessage') {
          const text = extractCodexText(item);
          const thinking = pendingThinking.join('\n\n');
          pendingThinking = [];
          if (text || thinking) messages.push({ role: 'assistant', text, thinking, ts, ...onTheWay(item) });
        }
      }
      const error = turn.status === 'failed' && turn.error?.message ? String(turn.error.message) : '';
      const note = turn.status === 'interrupted' && !(live && turn === turns.at(-1)) ? 'Stopped before it finished.' : '';
      if (pendingThinking.length > 0 || error || (note && messages.at(-1)?.role !== 'assistant')) {
        messages.push({ role: 'assistant', text: '', thinking: pendingThinking.join('\n\n'), ts: '', ...(error ? { error } : {}) });
      }
      if (note) messages.at(-1).note = note;
    }

    return messages;
  } catch {
    // Fallback to thread_history_1.sqlite read-only
    const rows = await querySqliteJson(
      CODEX_HISTORY_DB,
      `SELECT item_type, item_json, created_at_ms
       FROM thread_items
       WHERE thread_id = ${sqlQuote(threadId)}
         AND item_type IN ('userMessage', 'agentMessage', 'reasoning')
       ORDER BY rollout_ordinal ASC;`
    );
    const messages = [];
    let pendingThinking = [];
    for (const row of rows) {
      let item;
      try {
        item = JSON.parse(row.item_json);
      } catch {
        continue;
      }
      const ts = toIsoFromEpoch(row.created_at_ms);
      if (row.item_type === 'userMessage') {
        const message = readCodexMessage(item, ts);
        if (message) messages.push(message);
      } else if (row.item_type === 'reasoning') {
        const r = extractCodexReasoning(item);
        if (r) pendingThinking.push(r);
      } else if (row.item_type === 'agentMessage') {
        const text = extractCodexText(item);
        const thinking = pendingThinking.join('\n\n');
        pendingThinking = [];
        if (text || thinking) messages.push({ role: 'assistant', text, thinking, ts, ...onTheWay(item) });
      }
    }
    return messages;
  }
}

function buildCodexInput(text, attachments = []) {
  const input = [];
  const nonImages = [];
  for (const att of Array.isArray(attachments) ? attachments : []) {
    if (att?.isImage && att.path) {
      input.push({ type: 'localImage', path: att.path });
    } else if (att) {
      nonImages.push(att);
    }
  }
  const pathsNote = formatAttachmentPathsNote(nonImages);
  let finalText = String(text ?? '');
  if (!finalText.trim() && (input.length > 0 || nonImages.length > 0)) {
    finalText = 'Please inspect the attached file(s).';
  }
  if (pathsNote) {
    finalText = `${finalText}\n\n${pathsNote}`;
  }
  input.push({ type: 'text', text: finalText });
  return input;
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
  castID,
  onEvent,
} = {}) {
  const runId = crypto.randomUUID();
  const clientId = castID || runId;
  const input = buildCodexInput(prompt, attachments);
  const workDir = cwd || DEFAULT_CWD;
  const emit = typeof onEvent === 'function' ? onEvent : () => {};

  let threadId = sessionId || null;
  let turnId = null;
  let fullText = '';
  let fullThinking = '';
  let stopped = false;
  let settled = false;
  let unsubscribe = null;
  let stopTimeout = null;
  let handoff = null;
  let addingToQueue = false;
  let dispatching = false;
  // HTTP acceptance is separate from the eventual answer. A room id alone
  // is not an acknowledgement that the order reached Codex.
  const { promise: acceptance, resolve: accept } = Promise.withResolvers();

  let resolveTurnReady;
  const turnReadyPromise = new Promise((resolve) => {
    resolveTurnReady = resolve;
  });

  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });

  function setTurnId(nextTurnId) {
    if (!nextTurnId) return;
    if (!turnId) {
      turnId = nextTurnId;
      accept({ ok: true });
      resolveTurnReady?.();
    }
  }

  function finish(payload) {
    if (settled) return;
    settled = true;
    handoff?.close();
    accept({ ok: false, error: payload.error || 'Stopped before this order reached Codex.' });
    resolveTurnReady?.();
    if (stopTimeout) clearTimeout(stopTimeout);
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
      // Relinquish the subscription after the last turn. Do not keep the
      // room subscribed just because the shared status reader is long-lived.
      if (serverClient.child && !serverClient.threadListeners.has(threadId)) {
        serverClient.request('thread/unsubscribe', { threadId }, 6000).catch(() => {});
      }
    }
    emit({ type: 'done', ...payload });
    resolveDone(payload);
  }

  (async () => {
    try {
      const sandbox = 'danger-full-access';

      if (sessionId) {
        const resumeParams = {
          threadId: sessionId,
          cwd: workDir,
          sandbox,
          approvalPolicy: 'never',
        };
        if (model) resumeParams.model = model;
        let busy = false;
        try {
          const resumed = await serverClient.request('thread/resume', { ...resumeParams, excludeTurns: true }, START_TIMEOUT_MS);
          threadId = resumed?.thread?.id || sessionId;
          // The shared app-server can itself still have a turn in flight.
          busy = resumed?.thread?.status?.type === 'active';
        } catch (error) {
          if (stopped || !hasOtherWriter(error, sessionId)) throw error;
          busy = true;
        }
        if (busy && !stopped) {
          addingToQueue = true;
          handoff = await queueWithWriter({ client: serverClient, history: CODEX_HISTORY_DB, threadId, input, clientId });
          addingToQueue = false;
          if (settled) { handoff.close(); return; }
          accept({ ok: true, delivery: 'queued' });
          resolveTurnReady();
          emit({ type: 'init', sessionId: threadId, engine: id, isNew: false });
          emit({ type: 'status', text: 'Queued in this room. Codex on the Mac will use its current settings.' });
          const outcome = await handoff.follow(event => {
            if (event.type === 'delta') fullText += (fullText ? '\n\n' : '') + event.text;
            emit(event);
          });
          if (outcome) finish({ sessionId: threadId, text: fullText, thinking: '', ...outcome });
          return;
        }
      } else {
        const startParams = {
          cwd: workDir,
          sandbox,
          approvalPolicy: 'never',
        };
        if (model) startParams.model = model;
        if (options.ephemeral) startParams.ephemeral = true;
        const started = await serverClient.request('thread/start', startParams, START_TIMEOUT_MS);
        threadId = started?.thread?.id;
      }

      if (!threadId) {
        throw new Error('Codex did not return a threadId');
      }

      emit({ type: 'init', sessionId: threadId, engine: id, isNew: !sessionId });

      if (stopped) {
        finish({ sessionId: threadId, text: fullText, thinking: fullThinking, stopped: true });
        return;
      }

      unsubscribe = serverClient.subscribeThread(threadId, (method, params) => {
        if (settled) return;

        if (method === '__server_exit__') {
          if (stopped) {
            finish({ sessionId: threadId, text: fullText, thinking: fullThinking, stopped: true });
          } else {
            const msg = 'Codex app-server disconnected unexpectedly';
            emit({ type: 'error', error: msg, message: msg });
            finish({ sessionId: threadId, text: fullText, thinking: fullThinking, stopped: false, error: msg });
          }
          return;
        }

        if (method === 'turn/started') {
          if (params.turn?.id) setTurnId(params.turn.id);
          return;
        }

        // Ignore notifications from an older turn if turnId is known
        if (turnId && params.turnId && params.turnId !== turnId) return;

        if (method === 'item/agentMessage/delta') {
          const delta = params.delta || '';
          if (delta) {
            fullText += delta;
            emit({ type: 'delta', text: delta, block: params.itemId });
          }
          return;
        }

        if (method === 'item/reasoning/textDelta' || method === 'item/reasoning/summaryTextDelta') {
          const delta = params.delta || '';
          if (delta) {
            fullThinking += delta;
            emit({ type: 'thinking', text: delta, block: `${params.itemId}:${params.summaryIndex ?? params.contentIndex ?? 0}` });
          }
          return;
        }

        if (method === 'item/started' && params.item) {
          const item = params.item;
          if (!['userMessage', 'agentMessage', 'reasoning'].includes(item.type)) {
            emit({
              type: 'tool',
              name: item.type,
              state: 'start',
              id: item.id,
              detail: summarizeCodexItem(item),
            });
          }
          return;
        }

        if (method === 'item/completed' && params.item) {
          const item = params.item;
          if (item.type === 'agentMessage' && !fullText) {
            const fallback = extractCodexText(item);
            if (fallback) {
              fullText = fallback;
              emit({ type: 'delta', text: fallback });
            }
          } else if (!['userMessage', 'agentMessage', 'reasoning'].includes(item.type)) {
            const isErr = item.status === 'failed' || (typeof item.exitCode === 'number' && item.exitCode !== 0);
            emit({
              type: 'tool',
              name: item.type,
              state: isErr ? 'error' : 'done',
              id: item.id,
              detail: summarizeCodexItem(item),
            });
          }
          return;
        }

        if (method === 'turn/completed') {
          const completedTurn = params.turn || {};
          if (turnId && completedTurn.id && completedTurn.id !== turnId) return;
          const wasInterrupted = stopped || completedTurn.status === 'interrupted';
          const errMsg = !wasInterrupted && completedTurn.error?.message
            ? String(completedTurn.error.message)
            : undefined;
          if (errMsg) emit({ type: 'error', error: errMsg, message: errMsg });
          finish({
            sessionId: threadId,
            text: fullText,
            thinking: fullThinking,
            stopped: wasInterrupted,
            ...(errMsg ? { error: errMsg } : {}),
          });
        }
      });

      const turnParams = {
        threadId,
        input,
        clientUserMessageId: clientId,
      };
      if (model) turnParams.model = model;
      if (effort) turnParams.effort = effort;

      dispatching = true;
      const startedTurn = await serverClient.request('turn/start', turnParams, START_TIMEOUT_MS);
      if (startedTurn?.turn?.id) {
        setTurnId(startedTurn.turn.id);
      }
      if (!turnId) throw new Error('Missing turn acknowledgement');

      if (stopped && threadId && turnId) {
        serverClient.request('turn/interrupt', { threadId, turnId }, 5000).catch(() => {});
      }
    } catch (err) {
      if (settled) return;
      const failure = dispatching && !turnId && !err.rpcError
        ? 'Couldn’t confirm delivery. Check this room in Codex before casting again.'
        : err.message;
      if (!stopped) emit({ type: 'error', error: failure, message: failure });
      finish({
        sessionId: threadId,
        text: fullText,
        thinking: fullThinking,
        stopped,
        ...(stopped ? {} : { error: failure }),
      });
    }
  })();

  async function steer(text, steerAttachments = [], steerID) {
    if (settled || stopped) {
      return { ok: false, fallbackQueue: true };
    }

    if (!threadId || !turnId) {
      let timer;
      await Promise.race([
        turnReadyPromise,
        new Promise((resolve) => {
          timer = setTimeout(resolve, 3000);
          timer.unref?.();
        }),
      ]);
      clearTimeout(timer);
    }

    if (settled || stopped || !threadId || !turnId) {
      return { ok: false, fallbackQueue: true };
    }

    const steerText = String(text ?? '');
    try {
      const steerRes = await serverClient.request(
        'turn/steer',
        {
          threadId,
          expectedTurnId: turnId,
          clientUserMessageId: steerID,
          input: buildCodexInput(steerText, steerAttachments),
        },
        10_000,
      );
      if (steerRes?.turnId && steerRes.turnId !== turnId) {
        turnId = steerRes.turnId;
      }
      emit({ type: 'steered', text: steerText, attachments: steerAttachments });
      return { ok: true, mode: 'steer' };
    } catch (err) {
      const noActiveTurn =
        /no active turn|expectedTurnId|turn.*not.*active/i.test(err?.message || '');
      if (noActiveTurn) {
        return { ok: false, fallbackQueue: true };
      }
      throw err;
    }
  }

  async function stop({ shutdown = false } = {}) {
    if (settled || stopped) return;
    if (handoff || addingToQueue) {
      // Never interrupt another writer's current turn. A confirmed removal
      // cancels only this order. A daemon restart leaves its receipt intact.
      if (!shutdown) {
        if (addingToQueue) return { refused: 'Codex is confirming your order. Try Stop again in a moment.' };
        const removed = await handoff.remove().catch(() => null);
        if (!removed) return { refused: removed === false
          ? 'This order has left the queue. Stop it in Codex on the Mac.'
          : 'Couldn’t confirm Stop. Check this room in Codex on the Mac.' };
      }
      stopped = true;
      finish({ sessionId: threadId, text: fullText, thinking: '', stopped: true });
      return;
    }
    stopped = true;
    resolveTurnReady?.();
    if (threadId && turnId) {
      serverClient.request('turn/interrupt', { threadId, turnId }, 5000).catch(() => {});
    }
    stopTimeout = setTimeout(() => {
      finish({
        sessionId: threadId,
        text: fullText,
        thinking: fullThinking,
        stopped: true,
      });
    }, 3500);
    stopTimeout.unref?.();
  }

  return { runId, steer, stop, done, acceptance };
}
