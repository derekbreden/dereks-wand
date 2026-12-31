import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createArchiveStore, ROOM_IDLE_MS } from './archives.mjs';
import {
  MAX_ATTACHMENT_BYTES,
  createAttachmentStore,
  toPublicAttachment,
} from './attachments.mjs';
import {
  applySecurityHeaders,
  createAuthManager,
  renderPairPageHtml,
} from './auth.mjs';
import { createCarTripManager } from './cartrip.mjs';
import { createBook } from './book.mjs';
import { createAttentionStore, isPoeticWriter } from './attention.mjs';
import { feedbackFor } from './feedback.mjs';
import { createDraftStore } from './drafts.mjs';
import { recoverQuoteDraft } from '../public/wand.js';
import { BACK_IN_THE_BOX, draftMatches, inTheBox, neverArrived, openingFiles, openingWords } from './desk.mjs';
import { cleanSpans, createOrderStore, orderMetadata, textForEngine } from './orders.mjs';
import { createClipStore } from './clips.mjs';
import { isCliAntigravitySession } from './engines/antigravity.mjs';
import { pickDefaultEffort, withDefaultEffort } from './engines/effort.mjs';
import { cleanReply, createReplyStream, plainError, plainPreview, plainTitle, plainTool } from './engines/glass.mjs';
import { YOU_STOPPED } from './engines/user-text.mjs';
import { createLinks } from './engines/links.mjs';
import { createFolderStore } from './folders.mjs';
import { createLocalFilesHandler } from './local-files.mjs';
import { createPushManager } from './push.mjs';
import { generateQrSvg } from './qr.mjs';
import { createRoomReader, withEndings } from './room.mjs';
import { createTitleStore } from './titles.mjs';
import { attachVoiceWebSocket, handleVoiceTranscribeHttp } from './voice.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB
const ENGINE_STATUS_TIMEOUT_MS = 20000;
const ENGINE_SESSIONS_TIMEOUT_MS = 8000;
const ROOM_TIMEOUT_MS = 45_000; // a long room on a busy Mac still opens
const COMPLETED_RUN_RETENTION_MS = 15 * 60 * 1000;
const DEFAULT_PING_INTERVAL_MS = 20_000; // < Cloudflare's 100s idle timeout

const STATIC_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
};

const MUTATING_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

function ensurePrivateDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dirPath, 0o700);
  } catch {
    // Ignore
  }
}

function writeJsonAtomic(filePath, data) {
  ensurePrivateDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

function withTimeout(promise, ms, label = 'operation') {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([Promise.resolve(promise), timeoutPromise]).finally(() => {
    clearTimeout(timer);
  });
}

function normalizeEngineRegistry(enginesInput, getEngineFn) {
  const list = Array.isArray(enginesInput)
    ? enginesInput.filter(Boolean)
    : enginesInput && typeof enginesInput === 'object'
      ? Object.values(enginesInput).filter(Boolean)
      : [];

  const byId = new Map();
  for (const eng of list) {
    if (eng?.id) byId.set(eng.id, eng);
  }

  return {
    list: () => Array.from(byId.values()),
    get: (id) => {
      if (!id) return null;
      if (typeof getEngineFn === 'function') {
        const found = getEngineFn(id);
        if (found) return found;
      }
      return byId.get(id) || null;
    },
  };
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  applySecurityHeaders(res, { noStore: true });
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (v !== undefined) res.setHeader(k, v);
  }
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readRawBody(req, maxBytes = MAX_ATTACHMENT_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        const err = new Error(`That is too large to send. The most is ${Math.round(maxBytes / (1024 * 1024))} MB.`);
        err.statusCode = 413;
        reject(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function readJsonBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > limit) {
        settled = true;
        const err = new Error('That is too much to send at once.');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('JSON body must be an object');
          err.statusCode = 400;
          reject(err);
          return;
        }
        resolve(parsed);
      } catch {
        const err = new Error('Invalid JSON body');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function formatSseFrame({ seq, type, data }) {
  return `id: ${seq}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function createRunManager({
  stateDir = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'think'),
  pingIntervalMs = DEFAULT_PING_INTERVAL_MS,
  onRunFinished = null,
  orders = null,
  book = null,
  drafts = null,
  linksFor = null,
} = {}) {
  const activeRunsPath = path.join(stateDir, 'active-runs.json');
  const runs = new Map(); // runId -> run
  const aliasToRunId = new Map(); // engineRunId -> runId
  const sessionToRunId = new Map(); // `${engine}:${sessionId}` -> runId

  // Mark any stale running records from a previous daemon crash/restart
  markStaleRunsInterrupted();

  function markStaleRunsInterrupted() {
    try {
      const raw = fs.readFileSync(activeRunsPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.runs)) {
        let changed = false;
        const updated = parsed.runs.map((r) => {
          if (r && r.status === 'running') {
            changed = true;
            // If the Mac went away before the app gave this room an address,
            // keep its opening and queue. Never infer delivery from a preview.
            if (!r.sessionId && r.opening) {
              const { opening, ...summary } = r;
              try {
                const error = 'The Mac restarted before it could confirm delivery. Check the app before sending again.';
                orders?.desk.failStart({
                  ...summary, ...opening, finishedAtMs: Date.now(),
                  wire: textForEngine(opening.prompt, opening.metadata),
                }, error, r.queue);
              } catch (error) { console.warn('Could not save the interrupted opening:', error.code); }
              return { ...summary, status: 'interrupted', updatedAt: new Date().toISOString() };
            }
            // Codex keeps working without the Wand. The others stopped with it.
            if (r.engine !== 'codex') {
              try { orders?.cutOff(r, { note: 'The Mac restarted before this finished.' }); }
              catch (error) { console.warn('Could not note a reply that was cut off:', error.code); }
            }
            return { ...r, status: 'interrupted', updatedAt: new Date().toISOString() };
          }
          return r;
        });
        if (changed) {
          writeJsonAtomic(activeRunsPath, {
            version: 1,
            updatedAt: new Date().toISOString(),
            runs: updated.slice(-50),
          });
        }
      }
    } catch {
      // No existing active-runs.json yet
    }
  }

  function publicQueue(run) {
    return (run.queue || []).map((q) => ({
      id: q.id,
      prompt: q.prompt,
      ...q.metadata,
      attachments: Array.isArray(q.attachments) ? q.attachments.map(toPublicAttachment).filter(Boolean) : [],
      queuedAt: q.queuedAt,
    }));
  }

  function summarizeRun(run, { includePrompt = false } = {}) {
    return {
      runId: run.runId,
      sessionId: run.sessionId,
      engine: run.engine,
      cwd: run.cwd,
      mode: run.mode,
      model: run.model,
      effort: run.effort,
      status: run.status,
      startedAt: run.startedAt,
      updatedAt: run.updatedAt,
      promptPreview: run.promptPreview,
      castID: run.metadata.castID,
      ...(includePrompt
        ? {
            prompt: run.prompt || '',
            ...run.metadata,
            attachments: Array.isArray(run.publicAttachments) ? run.publicAttachments : [],
          }
        : {}),
      eventCount: run.events.length,
      lastSeq: Math.max(0, (run.nextSeq || 1) - 1),
      nextRunId: run.nextRunId || null,
      ...(run.note ? { note: run.note } : {}),
      ...(run.error ? { error: run.error } : {}),
      canSteer: run.status === 'running' && typeof run.steerFn === 'function',
      queue: publicQueue(run),
    };
  }

  function persistRuns() {
    try {
      const summaries = Array.from(runs.values())
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        .slice(0, 50)
        .map(run => {
          const summary = summarizeRun(run);
          if (run.status === 'running' && !run.sessionId) {
            summary.opening = { prompt: run.prompt, metadata: run.metadata, publicAttachments: run.publicAttachments };
          }
          return summary;
        });
      writeJsonAtomic(activeRunsPath, {
        version: 1,
        updatedAt: new Date().toISOString(),
        runs: summaries,
      });
    } catch {
      // Non-fatal
    }
  }

  function pruneOldRuns() {
    const cutoff = Date.now() - COMPLETED_RUN_RETENTION_MS;
    for (const [id, run] of runs.entries()) {
      if (run.status !== 'running' && run.finishedAtMs && run.finishedAtMs < cutoff && run.subscribers.size === 0) {
        runs.delete(id);
        for (const [alias, target] of aliasToRunId.entries()) {
          if (target === id) aliasToRunId.delete(alias);
        }
        for (const [sessKey, target] of sessionToRunId.entries()) {
          if (target === id) sessionToRunId.delete(sessKey);
        }
      }
    }
  }

  function getRun(id) {
    if (!id) return null;
    const direct = runs.get(id);
    if (direct) return direct;
    const mapped = aliasToRunId.get(id);
    return mapped ? runs.get(mapped) || null : null;
  }

  function getActiveRunForSession(engineId, sessionId) {
    if (!engineId || !sessionId) return null;
    const runId = sessionToRunId.get(`${engineId}:${sessionId}`);
    if (!runId) return null;
    const run = runs.get(runId);
    if (!run || run.status !== 'running') return null;
    return run;
  }

  function bindSession(run, sessionId) {
    // A completion promise can resolve after done has started the successor.
    if (run.status !== 'running' || !sessionId || typeof sessionId !== 'string') return;
    const owner = getActiveRunForSession(run.engine, sessionId);
    if (owner && owner !== run) return;
    if (sessionId !== run.sessionId) {
      const previous = `${run.engine}:${run.sessionId}`;
      if (sessionToRunId.get(previous) === run.runId) sessionToRunId.delete(previous);
      run.sessionId = sessionId;
      try { orders?.bind(run); } catch (error) { console.warn('Could not index this room:', error.code); }
      persistRuns();
    }
    sessionToRunId.set(`${run.engine}:${sessionId}`, run.runId);
  }

  // A reader can annotate the words while answering. Check at tool
  // boundaries and once before the final frame, never on every token.
  function publishNotes(run) {
    if (!orders?.changes) return;
    try {
      for (const { id, castID, feedback } of orders.changes(run.runId, run.noteCursor || 0)) {
        run.noteCursor = id;
        if (!castID) continue;
        if (run.metadata.castID === castID) run.metadata.feedback = feedback;
        writeFrameToRun(run, 'feedback', { castID, feedback });
      }
    } catch (error) { console.warn('Could not read comments:', error.code); }
  }

  function rememberCast(run, prompt, metadata) {
    // A language service or history failure must not prevent a cast, or
    // cause a successful steer to be queued and carried out a second time.
    try {
      orders?.record(run, prompt, metadata);
    } catch (error) {
      console.warn('Could not save cast history:', error.code);
    }
    try {
      book?.rememberDeclarations({ text: prompt, spans: metadata.spans });
    } catch (error) {
      console.warn('Could not remember a new word:', error.code);
    }
  }

  // The box was cleared when the Mac took his order. No agent got it, so put
  // his words back where he wrote them, unless he is already on the next ones.
  function giveBack(run) {
    if (!drafts || !run.accepted) return false;
    const key = `session:${run.engine}:${run.sessionId || run.runId}`;
    const held = drafts.listDrafts()[key];
    const { quotes, spans } = run.metadata;
    if (held && !draftMatches(held, run.prompt, quotes)) return false;
    const draft = held?.quotes?.length
      ? { text: held.text, quotes: held.quotes, spans: held.spans }
      : recoverQuoteDraft(run.prompt, run.metadata) ?? { text: run.prompt, quotes, spans };
    return Boolean(drafts.upsertDraft({ key, ...draft, attachments: run.publicAttachments }).draft);
  }

  function closeSubscribers(run) {
    for (const sub of run.subscribers) {
      clearInterval(sub.heartbeat);
      try {
        sub.res.end();
      } catch {
        // Already closed
      }
    }
    run.subscribers.clear();
  }

  function writeFrameToRun(run, type, rawEvent = {}) {
    const nowIso = new Date().toISOString();
    run.updatedAt = nowIso;
    const eventData = {
      ...rawEvent,
      type,
      runId: run.runId,
      sessionId: rawEvent.sessionId || run.sessionId || null,
      ts: rawEvent.ts || nowIso,
    };
    const frame = {
      seq: run.nextSeq++,
      type,
      data: eventData,
    };
    run.events.push(frame);
    const payload = formatSseFrame(frame);
    for (const sub of Array.from(run.subscribers)) {
      try {
        sub.res.write(payload);
      } catch {
        clearInterval(sub.heartbeat);
        run.subscribers.delete(sub);
      }
    }
    return eventData;
  }

  function say(run, type, text) {
    if (!text) return;
    if (type === 'delta') run.accumulatedText += text;
    else run.accumulatedThinking += text;
    writeFrameToRun(run, type, { text });
  }

  // A room gets its id after it starts, and links in it can depend on that.
  function linksOf(run) {
    if (!linksFor) return undefined;
    let links = null;
    let id;
    const now = () => {
      if (!links || id !== run.sessionId) {
        id = run.sessionId;
        links = linksFor({ engine: run.engine, sessionId: run.sessionId, cwd: run.cwd });
      }
      return links;
    };
    return { resolve: (...a) => now().resolve(...a), file: (...a) => now().file(...a), room: (...a) => now().room(...a) };
  }

  function emitEvent(run, rawEvent) {
    if (!rawEvent || typeof rawEvent !== 'object') return;
    if (run.status !== 'running') return;

    const type = typeof rawEvent.type === 'string' && rawEvent.type ? rawEvent.type : 'message';
    if (type === 'tool' || type === 'done' || type === 'error') publishNotes(run);
    if (rawEvent.sessionId) {
      bindSession(run, rawEvent.sessionId);
    }

    // Another app's private marks never reach the glass. See engines/glass.mjs.
    if (type === 'delta' || type === 'thinking') {
      const { block } = rawEvent;
      const piece = typeof rawEvent.text === 'string' ? rawEvent.text : typeof rawEvent.delta === 'string' ? rawEvent.delta : '';
      const reader = run.readers[type];
      if (block !== undefined) {
        if (reader.block !== undefined && reader.block !== block) say(run, type, reader.pause());
        reader.block = block;
      }
      say(run, type, reader.push(piece));
      return;
    }
    if (type === 'tool') {
      // What was said before this began belongs above it. Word of how it is going may come mid-sentence.
      if (rawEvent.state === 'start' && run.engine !== 'codex' && !(rawEvent.id && run.begun.has(rawEvent.id))) {
        if (rawEvent.id) run.begun.add(rawEvent.id);
        say(run, 'delta', run.readers.delta.pause());
      }
      rawEvent = plainTool(rawEvent);
    }
    if (type === 'done' || type === 'error') {
      say(run, 'thinking', run.readers.thinking.end());
      say(run, 'delta', run.readers.delta.end());
      if (type === 'done') {
        run.accumulatedText ||= cleanReply(rawEvent.text || '', { links: run.links });
        run.accumulatedThinking ||= cleanReply(rawEvent.thinking || '', { links: run.links });
        rawEvent = { ...rawEvent, text: run.accumulatedText };
        if (rawEvent.thinking !== undefined) rawEvent.thinking = run.accumulatedThinking;
      }
      if (type === 'done' && (rawEvent.stopped || run.stopping)) {
        const who = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }[run.engine] || 'The agent';
        run.note = run.stoppedBy === 'you' ? YOU_STOPPED
          : run.stopping ? 'The Mac restarted before this finished.' : `${who} stopped before it finished.`;
        rawEvent = { ...rawEvent, note: run.note };
      }
      const failure = rawEvent.error || (type === 'error' && rawEvent.message);
      if (failure) {
        run.missed = type === 'error' && orders?.missed(run) ? neverArrived(failure, run.engine) : '';
        const plain = run.missed || plainError(failure, run.engine);
        if (plain !== String(failure)) console.warn(`${run.runId} (${run.engine}): ${String(failure).slice(0, 600)}`);
        const error = run.missed && giveBack(run) ? `${plain} ${BACK_IN_THE_BOX}` : plain;
        rawEvent = { ...rawEvent, error, message: error };
      }
    }

    // Adapters echo the actual text sent. Restore the glass view before
    // publishing the very first SSE frame, including mid-turn steers.
    if (type === 'steered') {
      const pending = run.steers.find(s => s.wire === rawEvent.text);
      if (pending) rawEvent = { ...rawEvent, text: pending.prompt, ...pending.metadata };
    }
    const sanitizedEvent =
      type === 'steered' && Array.isArray(rawEvent.attachments)
        ? {
            ...rawEvent,
            attachments: rawEvent.attachments.map(toPublicAttachment).filter(Boolean),
          }
        : rawEvent;

    const eventData = writeFrameToRun(run, type, sanitizedEvent);

    if (type === 'done' || type === 'error') {
      const wasStopped = Boolean(eventData.stopped || run.stopping);
      run.status = type === 'error' ? 'error' : wasStopped ? 'stopped' : 'done';
      if (type === 'error') run.error = eventData.error || eventData.message;
      run.finishedAtMs = Date.now();
      try {
        orders?.finish(run, eventData.text || run.accumulatedText, run.missed || eventData.error || eventData.message,
          run.status === 'error' ? publicQueue(run) : []);
      }
      catch (error) { console.warn('Could not index this reply:', error.code); }
      persistRuns();

      if (typeof onRunFinished === 'function' && !wasStopped) {
        Promise.resolve(
          onRunFinished(run, {
            status: run.status,
            preview: (type === 'error' && eventData.error)
              || plainPreview(run.accumulatedText) || String(run.promptPreview || '').slice(0, 140),
          }),
        ).catch(() => {});
      }

      // Auto-drain end-of-turn queue only when turn completed normally (not stopped or errored)
      if (run.status === 'done' && run.queue.length > 0 && run.engineRef) {
        const nextItem = run.queue.shift();
        const remainingQueue = run.queue.splice(0);
        startRun({
          engine: run.engineRef,
          cwd: run.cwd,
          prompt: nextItem.prompt,
          metadata: nextItem.metadata,
          attachments: nextItem.attachments || [],
          mode: nextItem.mode || run.mode,
          model: nextItem.model || run.model,
          effort: nextItem.effort || run.effort,
          sessionId: run.sessionId,
          options: nextItem.options || run.options || {},
          fromQueue: true,
          initialQueue: remainingQueue,
        })
          .then((nextSummary) => {
            run.nextRunId = nextSummary.runId;
            persistRuns();
            writeFrameToRun(run, 'queued_started', {
              nextRunId: nextSummary.runId,
              sessionId: nextSummary.sessionId || run.sessionId,
              prompt: nextItem.prompt,
              ...nextItem.metadata,
              attachments: Array.isArray(nextItem.attachments)
                ? nextItem.attachments.map(toPublicAttachment).filter(Boolean)
                : [],
              queue: nextSummary.queue || [],
            });
          })
          .catch((err) => {
            writeFrameToRun(run, 'error', {
              error: plainError(err, run.engineId),
            });
          })
          .finally(() => {
            closeSubscribers(run);
          });
      } else {
        if (wasStopped && run.queue.length > 0) {
          run.queue = [];
        }
        closeSubscribers(run);
      }
    }
  }

  async function startRun({ engine, cwd, prompt, metadata = {}, attachments = [], mode, model, effort, sessionId, options, initialQueue = [], fromQueue = false }) {
    pruneOldRuns();

    // Reserve the room synchronously, before starting an adapter or yielding.
    // Two devices can both be looking at an idle room. Preserve the first
    // writer and the second device's draft. Never turn a second send into
    // an implicit steer, or let an old room overwrite its queued successor.
    const owner = getActiveRunForSession(engine.id, sessionId);
    if (owner) {
      throw Object.assign(new Error('This room is already working. Reopen it to add your order or queue it.'), { statusCode: 409 });
    }

    const runId = `run_${crypto.randomBytes(8).toString('hex')}`;
    const nowIso = new Date().toISOString();
    const resolvedAttachments = Array.isArray(attachments) ? attachments : [];
    const run = {
      runId,
      engine: engine.id,
      engineRef: engine,
      cwd,
      mode,
      model: model || null,
      effort: effort || null,
      options: options && typeof options === 'object' ? options : {},
      sessionId: sessionId || null,
      prompt: String(prompt || ''),
      metadata,
      steers: [],
      publicAttachments: resolvedAttachments.map(toPublicAttachment).filter(Boolean),
      opensRoom: !sessionId || Boolean(options?.forkFromDesktop),
      promptPreview: openingWords(prompt, openingFiles(resolvedAttachments)),
      status: 'running',
      startedAt: nowIso,
      updatedAt: nowIso,
      events: [],
      nextSeq: 1,
      nextRunId: null,
      accumulatedText: '',
      accumulatedThinking: '',
      subscribers: new Set(),
      stopFn: null,
      steerFn: null,
      queue: Array.isArray(initialQueue) ? [...initialQueue] : [],
      stopping: false,
      finishedAtMs: null,
      accepted: fromQueue,
    };
    if (metadata.castID && metadata.feedback) {
      writeFrameToRun(run, 'feedback', { castID: metadata.castID, feedback: metadata.feedback });
    }
    run.links = linksOf(run);
    run.begun = new Set();
    let marks = 0;
    run.readers = {
      delta: createReplyStream({
        links: run.links,
        activity: (a) => writeFrameToRun(run, 'tool', { ...a, state: 'done', id: `said-${marks += 1}` }),
      }),
      thinking: createReplyStream({ links: run.links }),
    };

    runs.set(runId, run);
    if (run.sessionId) {
      bindSession(run, run.sessionId);
    }
    persistRuns();

    // Queued follow-ups have already been acknowledged to the editor.
    // Retain them and their successors on the Desk if dispatch fails.
    run.awaitingAcceptance = engine.id === 'codex';
    const recordOnReceipt = run.awaitingAcceptance && !fromQueue;
    if (!recordOnReceipt) rememberCast(run, prompt, metadata);
    let handle;
    try {
      handle = await Promise.resolve(
        engine.startTurn({
          sessionId: run.sessionId || undefined,
          castID: metadata.castID,
          cwd,
          prompt: textForEngine(prompt, metadata),
          attachments: resolvedAttachments,
          mode,
          model,
          effort,
          options: run.options,
          onEvent: (ev) => emitEvent(run, ev),
        }),
      );
    } catch (err) {
      emitEvent(run, {
        type: 'error',
        error: err?.message || String(err),
      });
      if (run.error && run.error !== err?.message) throw Object.assign(new Error(run.error), { statusCode: err?.statusCode });
      throw err;
    }

    if (handle?.runId && handle.runId !== runId) {
      aliasToRunId.set(handle.runId, runId);
    }
    if (handle?.sessionId) {
      bindSession(run, handle.sessionId);
    }
    if (typeof handle?.stop === 'function') {
      run.stopFn = handle.stop;
    }
    if (typeof handle?.steer === 'function') {
      run.steerFn = handle.steer;
    }

    if (run.stopping && run.stopFn) {
      Promise.resolve(run.stopFn()).catch(() => {});
    }

    if (handle?.done && typeof handle.done.then === 'function') {
      handle.done.then(
        (result) => {
          if (result?.sessionId) bindSession(run, result.sessionId);
          if (run.status === 'running') {
            if (result?.error) {
              emitEvent(run, {
                type: 'error',
                error: String(result.error),
                sessionId: run.sessionId,
              });
            } else {
              emitEvent(run, {
                type: 'done',
                sessionId: run.sessionId,
                text: result?.text ?? run.accumulatedText,
                stopped: Boolean(result?.stopped || run.stopping),
              });
            }
          }
        },
        (err) => {
          if (run.status === 'running') {
            if (run.stopping) {
              emitEvent(run, {
                type: 'done',
                sessionId: run.sessionId,
                text: run.accumulatedText,
                stopped: true,
              });
            } else {
              emitEvent(run, {
                type: 'error',
                error: err?.message || String(err),
                sessionId: run.sessionId,
              });
            }
          }
        },
      );
    }

    // A Codex room may be in use by a different process. Wait for a
    // turn or a durable queue receipt before either client clears its draft.
    if (handle?.acceptance) {
      const receipt = await handle.acceptance;
      if (!receipt.ok) {
        const error = run.error || receipt.error || 'The agent couldn’t take this order.';
        if (run.status === 'running') emitEvent(run, { type: 'error', error });
        throw Object.assign(new Error(run.error || error), { statusCode: 502 });
      }
      if (receipt.delivery === 'queued') {
        run.handoff = true;
        run.steerFn = null;
      }
    }
    run.awaitingAcceptance = false;
    run.accepted = true;
    if (recordOnReceipt) rememberCast(run, prompt, metadata);
    if (recordOnReceipt && run.status !== 'running') {
      try { orders?.finish(run, run.accumulatedText, run.error, publicQueue(run)); }
      catch (error) { console.warn('Could not index this reply:', error.code); }
    }
    persistRuns();
    return { ...summarizeRun(run), feedback: metadata.feedback };
  }

  async function stopRun(runId, by) {
    const run = getRun(runId);
    if (!run) return { ok: false, notFound: true };
    if (run.status !== 'running') {
      return { ok: true, runId: run.runId, stopped: run.status === 'stopped', alreadyFinished: true };
    }

    // Removing a queued handoff can lose the race with Desktop taking it.
    // Let an actual completion win until cancellation is confirmed.
    run.stopping = !run.handoff;
    run.stoppedBy = by;
    if (run.stopFn) {
      let result;
      try {
        const stop = run.engine === 'codex' ? run.stopFn({ shutdown: !by }) : run.stopFn();
        result = await withTimeout(Promise.resolve(stop), 5000, 'engine.stop');
      } catch {
        if (run.engine === 'codex' && by) result = { refused: 'Couldn’t confirm Stop. Check this room in Codex on the Mac.' };
      }
      if (result?.refused && run.status === 'running') {
        run.stopping = false;
        run.stoppedBy = null;
        throw Object.assign(new Error(result.refused), { statusCode: 409 });
      }
    }

    if (run.status === 'running') {
      emitEvent(run, {
        type: 'done',
        stopped: true,
        sessionId: run.sessionId,
        text: run.accumulatedText,
      });
    }

    return { ok: true, runId: run.runId, stopped: true };
  }

  async function steerRun(runId, { prompt, metadata = {}, attachments = [], mode, model, effort, options } = {}) {
    const run = getRun(runId);
    if (!run) return { ok: false, notFound: true };
    if (run.status !== 'running') {
      return { ok: false, alreadyFinished: true, runId: run.runId };
    }
    const cleanPrompt = String(prompt ?? '').trim();
    const cleanAttachments = Array.isArray(attachments) ? attachments : [];
    const publicAtts = cleanAttachments.map(toPublicAttachment).filter(Boolean);
    if (!cleanPrompt && cleanAttachments.length === 0) {
      return { ok: false, error: 'There is nothing to send yet.' };
    }

    const escape = cleanPrompt === '`' && !cleanAttachments.length;
    const waitingForEscape = run.queue[0]?.prompt === '`' && !run.queue[0].attachments.length;
    if (waitingForEscape && escape) {
      throw Object.assign(new Error('Escape is already queued in this room.'), { statusCode: 409 });
    }
    if (!waitingForEscape && typeof run.steerFn === 'function') {
      const prevCount = run.events.length;
      const pending = { prompt: cleanPrompt, metadata, wire: textForEngine(cleanPrompt, metadata) };
      run.steers.push(pending);
      try {
        // The adapters bound their own readiness and dispatch waits. Racing
        // another timer here could queue a second copy while the first writes.
        const res = await run.steerFn(pending.wire, cleanAttachments, metadata.castID);
        if (res && res.ok) {
          rememberCast(run, cleanPrompt, metadata);
          const emittedFrames = run.events
            .slice(prevCount)
            .filter((f) => f.type === 'steered' && String(f.data?.text ?? '').trim() === cleanPrompt);
          if (emittedFrames.length === 0 && run.status === 'running') {
            writeFrameToRun(run, 'steered', {
              text: cleanPrompt,
              ...metadata,
              attachments: publicAtts,
              delivery: 'steer',
            });
          } else if (publicAtts.length > 0) {
            // Backfill replay frames if a custom/mock engine emitted steered without attachments
            for (const f of emittedFrames) {
              if (!Array.isArray(f.data?.attachments) || f.data.attachments.length === 0) {
                f.data.attachments = publicAtts;
              }
            }
          }
          return {
            ok: true,
            delivery: 'steer',
            runId: run.runId,
            castID: metadata.castID,
            feedback: metadata.feedback,
            attachments: publicAtts,
            queue: publicQueue(run),
          };
        }
        if (!res?.fallbackQueue) throw new Error('No delivery acknowledgement');
      } catch {
        // A missing acknowledgement isn't a rejection. Let the client keep
        // its draft, and never retry a potentially completed order for it.
        throw Object.assign(new Error('Couldn’t confirm delivery. Check this room before casting again.'), { statusCode: 502 });
      } finally {
        run.steers = run.steers.filter(s => s !== pending);
      }
    }

    // If the turn finished while awaiting steer, tell the caller so it can fire a fresh turn
    if (run.status !== 'running') {
      return { ok: false, alreadyFinished: true, runId: run.runId };
    }

    // A lone Escape qualifies this cast. If the engine cannot take it
    // immediately it must precede the next order in the same room.
    if (escape && !run.sessionId) {
      throw Object.assign(new Error('The agent has not connected to this room yet.'), { statusCode: 409 });
    }
    return enqueueFollowup(runId, {
      prompt: cleanPrompt,
      metadata,
      attachments: cleanAttachments,
      ...(escape ? {} : { mode, model, effort, options }),
    }, escape);
  }

  function enqueueFollowup(runId, { prompt, metadata = {}, attachments = [], mode, model, effort, options } = {}, first = false) {
    const run = getRun(runId);
    if (!run) return { ok: false, notFound: true };
    if (run.status !== 'running') {
      return { ok: false, alreadyFinished: true, runId: run.runId };
    }
    const cleanPrompt = String(prompt ?? '').trim();
    const cleanAttachments = Array.isArray(attachments) ? attachments : [];
    if (!cleanPrompt && cleanAttachments.length === 0) {
      return { ok: false, error: 'There is nothing to send yet.' };
    }

    const item = {
      id: `q_${crypto.randomBytes(6).toString('hex')}`,
      prompt: cleanPrompt,
      metadata,
      attachments: cleanAttachments,
      mode: mode || run.mode,
      model: model || run.model,
      effort: effort || run.effort,
      options: options && typeof options === 'object' ? options : run.options || {},
      queuedAt: new Date().toISOString(),
    };
    if (first) run.queue.unshift(item);
    else run.queue.push(item);
    writeFrameToRun(run, 'queue_updated', { queue: publicQueue(run) });
    persistRuns();
    return {
      ok: true,
      delivery: 'queued',
      runId: run.runId,
      castID: metadata.castID,
      item: {
        id: item.id,
        prompt: item.prompt,
        ...item.metadata,
        attachments: cleanAttachments.map(toPublicAttachment).filter(Boolean),
        queuedAt: item.queuedAt,
      },
      queue: publicQueue(run),
    };
  }

  function removeQueued(runId, itemId) {
    const run = getRun(runId);
    if (!run) return { ok: false, notFound: true };
    const before = run.queue.length;
    run.queue = run.queue.filter((q) => q.id !== itemId);
    if (run.queue.length === before) return { ok: false, notFound: true };
    if (run.status === 'running') {
      writeFrameToRun(run, 'queue_updated', { queue: publicQueue(run) });
    }
    persistRuns();
    return { ok: true, runId: run.runId, queue: publicQueue(run) };
  }

  async function promoteQueued(runId, itemId) {
    const run = getRun(runId);
    if (!run) return { ok: false, notFound: true };
    const idx = run.queue.findIndex((q) => q.id === itemId);
    if (idx < 0) return { ok: false, notFound: true };
    if (run.status !== 'running') return { ok: false, alreadyFinished: true, runId: run.runId };
    const [item] = run.queue.splice(idx, 1);
    if (run.status === 'running') {
      writeFrameToRun(run, 'queue_updated', { queue: publicQueue(run) });
    }
    persistRuns();
    try {
      const result = await steerRun(runId, item);
      if (result.ok) return result;
    } catch (err) {
      if (!drafts) throw err;
    }
    // Promotion took the item out of the auto-draining queue. Never put an
    // uncertain order back into that queue. Keep it available for review.
    const source = { sourceEngine: run.engine, sourceSessionID: run.sessionId };
    const saved = drafts?.holdQuote({
      ...source, sourceRole: 'user', author: 'Unconfirmed order',
      excerpt: item.prompt || item.attachments.map(a => a.name).join('\n'),
    });
    const message = saved ? 'Delivery unconfirmed. The text is in your Spell Tray. Check the room before casting again.'
      : 'Delivery unconfirmed. Check the room before casting again.';
    throw Object.assign(new Error(message), { statusCode: 502 });
  }

  async function stopAll() {
    const running = Array.from(runs.values()).filter((r) => r.status === 'running');
    await Promise.allSettled(running.map((r) => stopRun(r.runId)));
  }

  function listActiveRuns() {
    pruneOldRuns();
    return Array.from(runs.values())
      .filter((r) => r.status === 'running')
      .map(summarizeRun);
  }

  function attachStream(runId, req, res, lastEventId = 0) {
    const run = getRun(runId);
    if (!run) {
      sendJson(res, 404, { error: 'That turn has ended.' });
      return;
    }

    applySecurityHeaders(res, { noStore: false });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    res.write('retry: 3000\n\n: connected\n\n');

    const startAfter = Number.isFinite(lastEventId) && lastEventId > 0 ? lastEventId : 0;
    for (const frame of run.events) {
      if (frame.seq > startAfter) {
        res.write(formatSseFrame(frame));
      }
    }

    if (run.status !== 'running') {
      res.end();
      return;
    }

    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(heartbeat);
      }
    }, pingIntervalMs);
    heartbeat.unref?.();

    const sub = { res, heartbeat };
    run.subscribers.add(sub);

    const cleanup = () => {
      clearInterval(heartbeat);
      run.subscribers.delete(sub);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  return {
    activeRunsPath,
    getRun,
    getActiveRunForSession,
    startRun,
    steerRun,
    enqueueFollowup,
    removeQueued,
    promoteQueued,
    stopRun,
    stopAll,
    listActiveRuns,
    attachStream,
    summarizeRun,
  };
}

function loadPublicUrlFromConfig(stateDir) {
  try {
    const cfgPath = path.join(stateDir, 'config.json');
    const raw = fs.readFileSync(cfgPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (typeof parsed?.publicUrl === 'string' && parsed.publicUrl.trim()) {
      return parsed.publicUrl.trim().replace(/\/+$/, '');
    }
  } catch {
    // Optional file
  }
  return '';
}

export function createThinkServer({
  engines = [],
  getEngine = null,
  presets = {},
  stateDir = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'think'),
  rootDir = process.env.THINK_ROOT_DIR || path.join(os.homedir(), 'Developer'),
  publicUrl = process.env.THINK_PUBLIC_URL || '',
  publicDir = DEFAULT_PUBLIC_DIR,
  port = Number(process.env.THINK_PORT || 4788),
  pingIntervalMs = DEFAULT_PING_INTERVAL_MS,
  auth: providedAuth = null,
  folders: providedFolders = null,
  carTrip: providedCarTrip = null,
  localMounts = null,
} = {}) {
  const startedAtMs = Date.now();
  const effectivePublicUrl = (publicUrl || loadPublicUrlFromConfig(stateDir) || '').replace(/\/+$/, '');
  const registry = normalizeEngineRegistry(engines, getEngine);
  const auth =
    providedAuth ||
    createAuthManager({
      stateDir,
      publicUrl: effectivePublicUrl,
      localPort: port,
    });
  const folders =
    providedFolders ||
    createFolderStore({
      rootDir,
      stateDir,
    });
  const pushManager = createPushManager({ stateDir });
  const attention = createAttentionStore({ stateDir });
  const draftsStore = createDraftStore({ stateDir });
  const orders = createOrderStore({ stateDir });
  const book = createBook({ stateDir, rootDir });
  function readOrder(body, prompt) {
    const meta = orderMetadata(body);
    for (const quote of meta.quotes || []) {
      const file = localFiles.fileAt(quote.sourceMessageID);
      if (file) quote.sourceFile = file.replace(os.homedir(), '~');
    }
    // Only trust the Book on the paired Mac. Feedback never travels to an engine.
    const feedback = orders.read(null, prompt, feedbackFor(book, prompt, meta.spans));
    if (feedback) meta.feedback = feedback;
    return meta;
  }
  const clips = createClipStore({ stateDir });
  const voice = { clips, vocabulary: book.voicePrompt };
  const linksFor = ({ engine = '', sessionId = '', cwd = '' } = {}) => createLinks({
    localFiles, engine, sessionId, cwd: cwd || rootDir, publicUrl: effectivePublicUrl, port,
  });
  const localFiles = createLocalFilesHandler({
    mounts: localMounts,
    rootDir,
    stateDir,
    linksFor: (folder) => linksFor({ cwd: folder }),
  });
  const runManager = createRunManager({
    stateDir,
    linksFor,
    orders,
    book,
    drafts: draftsStore,
    pingIntervalMs,
    onRunFinished: (run, meta) => pushManager.notifyRunCompleted(run, meta),
  });
  const carTrip =
    providedCarTrip ||
    createCarTripManager({
      stateDir,
    });
  const attachmentsStore = createAttachmentStore({ stateDir });
  const archivesStore = createArchiveStore({ stateDir });
  const titlesStore = createTitleStore({ stateDir });
  const roomReader = createRoomReader({ localFiles, attachments: attachmentsStore, linksFor });
  // A failed refresh is not an empty list. Retain the last successful
  // listing per agent and folder, before applying current archives, names
  // and live turns. An actual empty result replaces it.
  const lastListings = new Map();
  const runningElsewhere = new Set();

  // Only fresh provider results can establish idleness. Recheck the Wand
  // synchronously after the reads, in case a turn started or finished meanwhile.
  function checkIdleRooms(rows, completeEngines = new Set()) {
    const now = Date.now();
    const activity = orders.desk.activitySince(now - ROOM_IDLE_MS);
    const drafts = draftsStore.listDrafts();
    const deleted = draftsStore.deletedDrafts();
    const rooms = new Map();
    for (const row of rows) {
      if (!row?.engine || !row.id || row.archived) continue;
      const key = row.engine + ':' + row.id;
      const previous = rooms.get(key);
      if (!previous || row.running || (!previous.running && Date.parse(row.updatedAt) > Date.parse(previous.updatedAt))) {
        rooms.set(key, row);
      }
    }
    const interrupted = registry.get('raw') ? orders.interruptedRawRooms() : [];
    for (const row of interrupted) if (!rooms.has('raw:' + row.id)) rooms.set('raw:' + row.id, row);
    const failedStarts = orders.desk.recent();
    for (const failed of failedStarts) {
      if (!registry.get(failed.engine)) continue;
      const key = failed.engine + ':' + failed.id;
      const room = rooms.get(key);
      if (room) activity.set(key, Math.max(activity.get(key) || 0, Date.parse(failed.updatedAt)));
      else if (!failed.opened || completeEngines.has(failed.engine)) rooms.set(key, failed);
    }
    const candidates = [];
    for (const [key, room] of rooms) {
      const managed = runManager.getActiveRunForSession(room.engine, room.id);
      const running = Boolean(room.running || managed);
      // Some apps report a running turn with the date of its opening. When
      // that light goes out, the whole time it was on cannot count as idle.
      if (room.running && !managed) runningElsewhere.add(key);
      else if (runningElsewhere.delete(key) && !managed) {
        orders.desk.touch(room.engine, room.id, now);
        activity.set(key, now);
      }
      const last = Math.max(activity.get(key) || 0, drafts['session:' + key]?.updatedAt || 0,
        drafts['fork:' + key]?.updatedAt || 0, deleted['session:' + key] || 0, deleted['fork:' + key] || 0);
      if (last) activity.set(key, last);
      candidates.push({ ...room, running, activity: last });
    }
    let nextDue = Infinity;
    try { nextDue = archivesStore.reconcile(candidates, now); }
    catch (err) { console.warn('Could not save Archived Rooms:', err.code || err.name); }
    return { nextDue, activity, failedStarts, interrupted };
  }

  // The Desk is paged and can be closed on every device. Sweep all folders
  // independently of clients, including on startup after time away.
  let archiveTimer, closing = false;
  async function sweepIdleRooms() {
    let next = Infinity;
    try {
      const complete = new Set();
      const lists = await Promise.all(registry.list().map(async eng => {
        if (!eng.listSessions) return [];
        try {
          const rows = await withTimeout(eng.listSessions({ all: true, limit: Infinity }),
            ENGINE_SESSIONS_TIMEOUT_MS * 3, eng.id + '.listSessions');
          if (!Array.isArray(rows)) return [];
          complete.add(eng.id);
          return rows.map(row => ({ ...row, engine: eng.id }));
        } catch {
          // Try again next time. Never age out the last successful listing.
          return [];
        }
      }));
      if (!closing) next = checkIdleRooms(lists.flat(), complete).nextDue;
    } catch (err) {
      console.warn('Could not archive idle rooms:', err.message);
    } finally {
      // Keep checking for outside activity, but wake sooner for a known deadline.
      if (!closing) {
        archiveTimer = setTimeout(sweepIdleRooms, Math.min(5 * 60_000, Math.max(1, next - Date.now())));
        archiveTimer.unref();
      }
    }
  }

  async function restoreRoom(eng, engineId, sessionId) {
    const automatic = archivesStore.isAutomatic(engineId, sessionId);
    const removed = archivesStore.unarchive(engineId, sessionId);
    let nativeSynced = false;
    if (removed && !automatic && !orders.desk.isLocal(engineId, sessionId) && typeof eng?.setArchived === 'function') {
      try {
        const result = await eng.setArchived(sessionId, false);
        nativeSynced = Boolean(result?.ok ?? result);
      } catch { /* The Wand already restored the room. */ }
    }
    return { ok: true, unarchived: true, removed, archivedCount: archivesStore.count(), nativeSynced };
  }

  /** A room goes on in the folder it began in. What the asking app believes comes second. */
  async function roomFolder(eng, sessionId, cwd) {
    const own = sessionId ? await Promise.resolve(eng.getFolder?.(sessionId)).catch(() => '') : '';
    return own || cwd ? folders.roomFolder(own || cwd) : null;
  }

  function applyCustomTitle(engineId, sessionId, fallbackTitle) {
    const named = titlesStore.getTitle(engineId, sessionId);
    if (named) return named;
    const live = runManager.getActiveRunForSession(engineId, sessionId);
    if (live?.opensRoom && openingWords(live.prompt)) return live.promptPreview;
    return orders.desk.title(engineId, sessionId) || (live?.opensRoom && live.promptPreview)
      || plainTitle(fallbackTitle, fallbackTitle ? 'Untitled' : '');
  }

  function getBoundPort(server) {
    const addr = server?.address?.();
    if (addr && typeof addr === 'object' && addr.port) return addr.port;
    return port;
  }

  function resolveCurrentPublicUrl() {
    return (effectivePublicUrl || loadPublicUrlFromConfig(stateDir) || '').replace(/\/+$/, '');
  }

  let cachedStatuses = null;
  let cachedStatusesAt = 0;
  let inflightStatuses = null;
  const STATUS_CACHE_TTL_MS = 30_000;

  function refreshEngineStatusesBackground() {
    if (inflightStatuses) return inflightStatuses;
    inflightStatuses = (async () => {
      const list = registry.list();
      const results = await Promise.all(
        list.map(async (eng) => {
          try {
            const status = await withTimeout(eng.getStatus(), ENGINE_STATUS_TIMEOUT_MS, `${eng.id}.getStatus`);
            return {
              ...status,
              id: eng.id,
              label: status?.label || eng.label || eng.id,
              ok: Boolean(status?.ok),
              authMode: status?.authMode || (status?.ok ? 'ready' : 'unavailable'),
              detail: status?.detail || '',
              models: Array.isArray(status?.models) ? status.models.map(withDefaultEffort) : [],
            };
          } catch (err) {
            return {
              id: eng.id,
              label: eng.label || eng.id,
              ok: false,
              authMode: 'error',
              detail: err?.message || 'Status check failed',
              models: [],
            };
          }
        }),
      );
      cachedStatuses = results;
      cachedStatusesAt = Date.now();
      return results;
    })().finally(() => {
      inflightStatuses = null;
    });
    return inflightStatuses;
  }

  async function fetchEngineStatuses(force = false) {
    if (!force && cachedStatuses) {
      if (Date.now() - cachedStatusesAt >= STATUS_CACHE_TTL_MS) {
        // Stale-while-revalidate: serve instantly, refresh in background
        refreshEngineStatusesBackground().catch(() => {});
      }
      return cachedStatuses;
    }
    return refreshEngineStatusesBackground();
  }

  // Warm engine statuses right on startup so the first browser load is instant
  server_warm_hook: {
    const warmTimer = setTimeout(() => {
      refreshEngineStatusesBackground().catch(() => {});
    }, 50);
    warmTimer.unref?.();
  }

  const VERSIONED_SHELL_FILES = [
    'index.html',
    'styles.css',
    'cartrip.css',
    'app.js',
    'attention.js',
    'taps.js',
    'think-client.js',
    'voice.js',
    'voice-worklet.js',
    'cartrip.js',
    'wand.js',
    'wand.css',
    'manifest.webmanifest',
    'icon.svg',
    'apple-touch-icon.png',
    'icon-192.png',
    'icon-512.png',
    'sw.js',
  ];
  const assetHashCache = new Map();

  function getFileContentHash(filename) {
    const filePath = path.resolve(publicDir, filename);
    try {
      const stat = fs.statSync(filePath);
      const cacheKey = `${stat.mtimeMs}:${stat.size}`;
      const cached = assetHashCache.get(filename);
      if (cached && cached.key === cacheKey) return cached.hash;
      const hash = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').slice(0, 10);
      assetHashCache.set(filename, { key: cacheKey, hash });
      return hash;
    } catch {
      return '0';
    }
  }

  function getBuildHash() {
    const h = crypto.createHash('sha256');
    for (const name of VERSIONED_SHELL_FILES) {
      h.update(name);
      h.update(':');
      h.update(getFileContentHash(name));
      h.update('\n');
    }
    return h.digest('hex').slice(0, 12);
  }

  function versionedShellAssetUrls() {
    return [
      '/',
      `/styles.css?v=${getFileContentHash('styles.css')}`,
      `/wand.css?v=${getFileContentHash('wand.css')}`,
      `/wand.js?v=${getFileContentHash('wand.js')}`,
      `/cartrip.css?v=${getFileContentHash('cartrip.css')}`,
      `/cartrip.js?v=${getFileContentHash('cartrip.js')}`,
      `/app.js?v=${getFileContentHash('app.js')}`,
      `/attention.js?v=${getFileContentHash('attention.js')}`,
      `/taps.js?v=${getFileContentHash('taps.js')}`,
      `/think-client.js?v=${getFileContentHash('think-client.js')}`,
      `/voice.js?v=${getFileContentHash('voice.js')}`,
      `/voice-worklet.js?v=${getFileContentHash('voice-worklet.js')}`,
      '/manifest.webmanifest',
      '/icon.svg',
      '/apple-touch-icon.png',
      '/icon-192.png',
      '/icon-512.png',
    ];
  }

  function resolveStaticPathname(pathname) {
    if (pathname === '/' || /^\/room\/[a-z]+\/[\w-]+$/.test(pathname)) return '/index.html';
    if (pathname === '/poetical/') return '/poetical/index.html';
    if (pathname === '/explore' || pathname === '/explore/') return '/explore.html';
    const spikeMatch = pathname.match(/^\/s\/([1-3])\/?$/);
    if (spikeMatch) return `/spikes/s${spikeMatch[1]}/index.html`;
    return pathname;
  }

  function serveStaticAsset(pathname, res) {
    const mapped = resolveStaticPathname(pathname);
    const isRootFile = /^\/[a-zA-Z0-9._-]+$/.test(mapped);
    const isSpikeFile = /^\/spikes\/[a-zA-Z0-9._/-]+$/.test(mapped) && !mapped.includes('..');
    const isPoeticalFile = /^\/poetical\/[a-zA-Z0-9_-]+\.(?:html|js|css|svg|png|webmanifest)$/.test(mapped);
    if (!isRootFile && !isSpikeFile && !isPoeticalFile) {
      applySecurityHeaders(res, { noStore: true });
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const filePath = path.resolve(publicDir, mapped.slice(1));
    const rel = path.relative(publicDir, filePath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      applySecurityHeaders(res, { noStore: true });
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    let stat;
    try {
      stat = fs.statSync(filePath);
      if (!stat.isFile()) throw new Error('Not a file');
    } catch {
      applySecurityHeaders(res, { noStore: true });
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = STATIC_MIME_TYPES[ext] || 'application/octet-stream';
    let content = fs.readFileSync(filePath);

    // Inject content-hashed asset URLs atomically so Cloudflare / iOS Safari / SW
    // can NEVER pair fresh HTML with stale CSS or JS from an earlier deploy.
    if (mapped === '/index.html') {
      const buildHash = getBuildHash();
      let html = content.toString('utf8');
      html = html
        .replace(/<meta name="think-build"[^>]*>\s*/i, '')
        .replace('<head>', `<head>\n  <meta name="think-build" content="${buildHash}">`)
        .replace('href="/styles.css"', `href="/styles.css?v=${getFileContentHash('styles.css')}"`)
        .replace('href="/wand.css"', `href="/wand.css?v=${getFileContentHash('wand.css')}"`)
        .replace('href="/cartrip.css"', `href="/cartrip.css?v=${getFileContentHash('cartrip.css')}"`)
        .replace('src="/app.js"', `src="/app.js?v=${getFileContentHash('app.js')}"`)
        .replace('src="/cartrip.js"', `src="/cartrip.js?v=${getFileContentHash('cartrip.js')}"`);
      content = Buffer.from(html, 'utf8');
    } else if (mapped === '/app.js' || mapped === '/wand.js') {
      const js = content
        .toString('utf8')
        .replace(`from './attention.js'`, `from './attention.js?v=${getFileContentHash('attention.js')}'`)
        .replace(`from './taps.js'`, `from './taps.js?v=${getFileContentHash('taps.js')}'`)
        .replace(`from './wand.js'`, `from './wand.js?v=${getFileContentHash('wand.js')}'`)
        .replace(`from './think-client.js'`, `from './think-client.js?v=${getFileContentHash('think-client.js')}'`)
        .replace(`from './voice.js'`, `from './voice.js?v=${getFileContentHash('voice.js')}'`);
      content = Buffer.from(js, 'utf8');
    } else if (mapped === '/think-client.js') {
      const js = content
        .toString('utf8')
        .replace(`from './voice.js'`, `from './voice.js?v=${getFileContentHash('voice.js')}'`);
      content = Buffer.from(js, 'utf8');
    } else if (mapped === '/voice.js') {
      const js = content
        .toString('utf8')
        .replace(`'/voice-worklet.js'`, `'/voice-worklet.js?v=${getFileContentHash('voice-worklet.js')}'`);
      content = Buffer.from(js, 'utf8');
    } else if (mapped === '/sw.js') {
      const buildHash = getBuildHash();
      const sw = content
        .toString('utf8')
        .replace(`'think-shell-v12'`, JSON.stringify(`think-shell-${buildHash}`))
        .replace('/*__THINK_SHELL_ASSETS__*/[]', JSON.stringify(versionedShellAssetUrls()));
      content = Buffer.from(sw, 'utf8');
    } else if (isSpikeFile && ext === '.html') {
      const dirRel = path.dirname(mapped.slice(1));
      let html = content.toString('utf8');
      html = html
        .replace(/href="\.\/styles\.css"/g, `href="/${dirRel}/styles.css?v=${getFileContentHash(`${dirRel}/styles.css`)}"`)
        .replace(/src="\.\/app\.js"/g, `src="/${dirRel}/app.js?v=${getFileContentHash(`${dirRel}/app.js`)}"`);
      content = Buffer.from(html, 'utf8');
    } else if (mapped === '/spikes/think-client.js') {
      const js = content
        .toString('utf8')
        .replace(`from '/voice.js'`, `from '/voice.js?v=${getFileContentHash('voice.js')}'`);
      content = Buffer.from(js, 'utf8');
    } else if (isSpikeFile && ext === '.js') {
      const js = content
        .toString('utf8')
        .replace(`from '/spikes/think-client.js'`, `from '/spikes/think-client.js?v=${getFileContentHash('spikes/think-client.js')}'`);
      content = Buffer.from(js, 'utf8');
    }

    const isStaticIcon = (ext === '.svg' || ext === '.png') && !isPoeticalFile && !mapped.startsWith('/spikes/previews/');
    applySecurityHeaders(res, { noStore: false });
    const headers = {
      'Content-Type': contentType,
      'Content-Length': content.length,
      // private, no-store prevents Cloudflare from rewriting `no-cache` to a 4-hour browser TTL
      'Cache-Control': isStaticIcon ? 'public, max-age=3600' : 'private, no-store, max-age=0',
    };
    if (mapped === '/sw.js') {
      headers['Service-Worker-Allowed'] = '/';
    }
    res.writeHead(200, headers);
    res.end(content);
  }

  const server = http.createServer(async (req, res) => {
    const runtimePort = getBoundPort(server);
    const currentPublicUrl = resolveCurrentPublicUrl();

    try {
      const method = (req.method || 'GET').toUpperCase();
      const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${runtimePort}`);
      const pathname = parsedUrl.pathname;

      // Strict Origin check on ALL mutating requests (including /api/pair/redeem)
      if (MUTATING_METHODS.has(method)) {
        const originOk = auth.validateOrigin(req, {
          runtimePort,
          publicBaseUrl: currentPublicUrl,
        });
        if (!originOk) {
          sendJson(res, 403, { error: 'Origin validation failed' });
          return;
        }
      }

      // 1. Unauthenticated minimal health check (zero personal data)
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          buildHash: getBuildHash(),
          uptimeSec: Math.floor((Date.now() - startedAtMs) / 1000),
          publicUrl: currentPublicUrl || null,
        });
        return;
      }

      // 2. Unauthenticated minimal QR pairing landing page (zero personal data)
      if (method === 'GET' && pathname === '/pair') {
        const existingAuth = auth.authenticateRequest(req, runtimePort);
        const html = renderPairPageHtml({
          alreadyPaired: Boolean(existingAuth.device),
          deviceName: existingAuth.device?.name || '',
        });
        applySecurityHeaders(res, { noStore: true });
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html),
        });
        res.end(html);
        return;
      }

      // 3. Unauthenticated single-use pairing token redemption
      if (method === 'POST' && pathname === '/api/pair/redeem') {
        const body = await readJsonBody(req);
        const result = auth.redeemPairingToken(body.token, {
          deviceName: body.deviceName,
          userAgent: req.headers['user-agent'] || '',
        });
        if (!result.ok) {
          sendJson(res, 401, { ok: false, error: result.error });
          return;
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            device: result.device,
            ...(body.returnToken ? { deviceToken: result.deviceToken } : {}),
          },
          { 'Set-Cookie': result.cookieHeader },
        );
        return;
      }

      // The public shell is anonymous. Poetical includes personal examples
      // and their origins, so every asset needs the existing device pairing.
      const privateAsset = pathname.startsWith('/spikes/previews/') ||
        pathname === '/poetical' || pathname.startsWith('/poetical/');
      if (method === 'GET' && !pathname.startsWith('/api/') && !privateAsset) {
        serveStaticAsset(pathname, res);
        return;
      }

      // 5. Require authentication for the API and all private assets.
      const authResult = auth.authenticateRequest(req, runtimePort);
      if (method === 'POST' && pathname === '/api/attention') {
        const writer = isPoeticWriter(stateDir, req.headers.authorization);
        if (!writer && !authResult.ok) return sendJson(res, 401, { error: 'Authentication required' });
        const batch = await readJsonBody(req, 2 * 1024 * 1024);
        return sendJson(res, 200, attention.append(batch, writer));
      }
      if (!authResult.ok) {
        sendJson(res, 401, { error: 'Authentication required' });
        return;
      }

      if (method === 'GET' && privateAsset) {
        if (pathname === '/poetical') {
          applySecurityHeaders(res, { noStore: true });
          res.writeHead(307, { Location: '/poetical/' });
          res.end();
          return;
        }
        serveStaticAsset(pathname, res);
        return;
      }

      // GET / HEAD /api/local/{dev,brain,brain-cli,codex}/<path>
      if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/api/local/')) {
        const rawPathname = String(req.url || pathname).split('?')[0];
        localFiles.handleRequest(req, res, rawPathname.startsWith('/api/local/') ? rawPathname : pathname);
        return;
      }

      // POST /api/pair/create
      if (method === 'POST' && pathname === '/api/pair/create') {
        const localBaseUrl = `http://localhost:${runtimePort}`;
        const created = auth.createPairingToken({
          publicBaseUrl: currentPublicUrl,
          localBaseUrl,
        });
        const svg = await generateQrSvg(created.url);
        sendJson(res, 200, {
          url: created.url,
          localUrl: created.localUrl,
          hasPublicUrl: created.hasPublicUrl,
          svg,
          expiresAt: created.expiresAt,
        });
        return;
      }

      // GET /api/devices
      if (method === 'GET' && pathname === '/api/devices') {
        sendJson(res, 200, {
          devices: auth.listDevices(),
          currentDeviceId: authResult.device?.id || null,
        });
        return;
      }

      // DELETE /api/devices/:id
      const deviceDeleteMatch = pathname.match(/^\/api\/devices\/([^/]+)$/);
      if (method === 'DELETE' && deviceDeleteMatch) {
        const id = decodeURIComponent(deviceDeleteMatch[1]);
        const result = auth.revokeDevice(id);
        if (!result.ok) {
          sendJson(res, 404, { error: result.error });
          return;
        }
        pushManager.unregisterDevice(id);
        sendJson(res, 200, result);
        return;
      }

      // POST /api/push/register (native iOS APNs device token + Live Activity push-to-start token)
      if (method === 'POST' && pathname === '/api/push/register') {
        const body = await readJsonBody(req);
        const rec = pushManager.registerDevice({
          deviceId: authResult.device?.id || body.deviceId,
          deviceToken: body.deviceToken,
          environment: body.environment,
          bundleId: body.bundleId,
          activityPushToStartToken: body.activityPushToStartToken,
        });
        sendJson(res, 200, { ok: true, deviceId: rec.deviceId, environment: rec.environment });
        return;
      }

      // DELETE /api/push/register
      if (method === 'DELETE' && pathname === '/api/push/register') {
        const removed = pushManager.unregisterDevice(authResult.device?.id);
        sendJson(res, 200, { ok: true, removed });
        return;
      }

      // POST /api/push/activity (per-run Live Activity update push token)
      if (method === 'POST' && pathname === '/api/push/activity') {
        const body = await readJsonBody(req);
        const rec = pushManager.registerActivity({
          runId: body.runId,
          sessionId: body.sessionId,
          engine: body.engine,
          pushToken: body.pushToken,
          environment: body.environment,
          bundleId: body.bundleId,
        });
        sendJson(res, 200, { ok: true, runId: rec.runId });
        return;
      }

      // GET /api/bootstrap
      if (method === 'GET' && pathname === '/api/bootstrap') {
        const [folderList, engineStatuses] = await Promise.all([
          folders.listFolders(),
          fetchEngineStatuses(),
        ]);
        sendJson(res, 200, {
          presets,
          folders: folderList,
          prefs: folders.getGlobalPrefs(),
          engines: engineStatuses,
          activeRuns: runManager.listActiveRuns(),
          drafts: draftsStore.listDrafts(),
          deletedDrafts: draftsStore.deletedDrafts(),
          archivedCount: archivesStore.count(),
          publicUrl: currentPublicUrl || null,
          auth: {
            isLocal: authResult.isLocal,
            device: authResult.device,
          },
        });
        return;
      }

      // PUT /api/prefs (single global remembered new-chat settings — no per-folder settings memory)
      if (method === 'PUT' && pathname === '/api/prefs') {
        const body = await readJsonBody(req);
        try {
          const prefs = folders.setGlobalPrefs(body);
          sendJson(res, 200, { ok: true, prefs });
        } catch (err) {
          sendJson(res, 400, { error: err?.message || 'Invalid preferences' });
        }
        return;
      }

      // PUT /api/folders/:name/prefs (legacy alias onto global prefs)
      const folderPrefsMatch = pathname.match(/^\/api\/folders\/([^/]+)\/prefs$/);
      if (method === 'PUT' && folderPrefsMatch) {
        const folderName = decodeURIComponent(folderPrefsMatch[1]);
        const body = await readJsonBody(req);
        try {
          const updated = folders.setPrefs(folderName, body);
          if (!updated) {
            sendJson(res, 404, { error: 'Your Mac can’t find that folder.' });
            return;
          }
          sendJson(res, 200, { ok: true, folder: updated, prefs: updated.prefs });
        } catch (err) {
          sendJson(res, 400, { error: err?.message || 'Invalid folder preferences' });
        }
        return;
      }

      // GET /api/sessions?cwd=...&engine=...&limit=...
      if (method === 'GET' && pathname === '/api/sessions') {
        const rawCwd = parsedUrl.searchParams.get('cwd') || '';
        const engineFilter = parsedUrl.searchParams.get('engine') || '';
        const limitRaw = Number(parsedUrl.searchParams.get('limit') || 40);
        const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.floor(limitRaw), 1), 200) : 40;

        let resolvedFolder = null;
        if (rawCwd) {
          resolvedFolder = folders.resolveFolder(rawCwd);
          if (!resolvedFolder) {
            sendJson(res, 400, { error: 'Your Mac can’t find that folder.' });
            return;
          }
        }

        const targetEngines = engineFilter
          ? [registry.get(engineFilter)].filter(Boolean)
          : registry.list();

        if (engineFilter && targetEngines.length === 0) {
          sendJson(res, 404, { error: `Your Mac has no agent called “${engineFilter}”.` });
          return;
        }

        const warnings = [];
        const fresh = [];
        const includeAllActive = parsedUrl.searchParams.get('includeActive') === '1';
        const settled = await Promise.all(
          targetEngines.map(async (eng) => {
            const scope = eng.id + ':' + (resolvedFolder?.path || '');
            try {
              const rows = await withTimeout(
                eng.listSessions({ cwd: resolvedFolder?.path, limit }),
                ENGINE_SESSIONS_TIMEOUT_MS,
                `${eng.id}.listSessions`,
              );
              if (!Array.isArray(rows)) throw new Error('No room list returned');
              const rooms = rows.map(row => ({ ...row, engine: row.engine || eng.id }));
              fresh.push(...rooms);
              lastListings.delete(scope);
              lastListings.set(scope, rooms);
              if (lastListings.size > 32) lastListings.delete(lastListings.keys().next().value);
              return rooms;
            } catch (err) {
              warnings.push({ engine: eng.id, message: err?.message || 'Failed to list sessions' });
              // A previous activity light can't tell us who is working now.
              return (lastListings.get(scope) || []).slice(0, limit).map(row => ({ ...row, running: false }));
            }
          }),
        );

        const { activity, failedStarts, interrupted } = checkIdleRooms(fresh);
        if (!engineFilter || engineFilter === 'raw') {
          settled.unshift(interrupted.filter(row => !resolvedFolder || resolvedFolder.path === row.cwd));
        }
        const byKey = new Map();
        for (const list of settled) {
          for (const item of list) {
            if (!item?.id || !item?.engine) continue;
            if (archivesStore.isArchived(item.engine, item.id)) continue;
            const key = `${item.engine}:${item.id}`;
            const activeRun = runManager.getActiveRunForSession(item.engine, item.id);
            const { unfinished, ...room } = item;
            const running = Boolean(activeRun || item.running);
            byKey.set(key, {
              ...room,
              title: applyCustomTitle(item.engine, item.id, item.title),
              running,
              runId: activeRun?.runId || null,
              ...(!running && (unfinished || orders.unfinished(item.engine, item.id, item.updatedAt)) ? { unfinished: true } : {}),
            });
          }
        }

        // A start that never reached the provider is still recent activity.
        // Use the provider's room when available, even if its clock is stale.
        for (const { opened, ...failed } of failedStarts) {
          if (engineFilter && failed.engine !== engineFilter) continue;
          if (resolvedFolder && failed.cwd !== resolvedFolder.path) continue;
          if (!registry.get(failed.engine) || archivesStore.isArchived(failed.engine, failed.id)) continue;
          const key = failed.engine + ':' + failed.id;
          const item = byKey.get(key);
          if (item && (item.running || Date.parse(item.updatedAt) >= Date.parse(failed.updatedAt))) continue;
          const { unfinished, ...room } = item || failed;
          byKey.set(key, {
            ...room,
            title: applyCustomTitle(failed.engine, failed.id, item?.title || failed.title),
            updatedAt: failed.updatedAt,
            // A room that holds answers started long ago. Its last order is what never arrived.
            ...(item || opened ? { undelivered: true } : { failedStart: true }),
          });
        }

        // A restored room may be years below the first page at its provider.
        // Restore is activity on the Desk even though the transcript is unchanged.
        for (const { automatic, ...room } of archivesStore.listRestored()) {
          if (engineFilter && room.engine !== engineFilter) continue;
          if (resolvedFolder && room.cwd !== resolvedFolder.path) continue;
          const key = room.engine + ':' + room.id;
          activity.set(key, Math.max(activity.get(key) || 0, Date.parse(room.updatedAt)));
          if (!byKey.has(key) && automatic && registry.get(room.engine) && !orders.desk.isLocal(room.engine, room.id)) {
            const active = runManager.getActiveRunForSession(room.engine, room.id);
            byKey.set(key, { ...room, title: applyCustomTitle(room.engine, room.id, room.title),
              running: Boolean(active), runId: active?.runId || null });
          }
        }
        // Show the same clock that decides when the room leaves. Decide
        // delivery above using only the provider's own timestamp.
        for (const [key, item] of byKey) {
          const last = activity.get(key);
          if (last > (Date.parse(item.updatedAt) || 0)) item.updatedAt = new Date(last).toISOString();
        }

        // Also surface any live running sessions not yet written to disk
        for (const active of runManager.listActiveRuns()) {
          if (engineFilter && active.engine !== engineFilter) continue;
          if (resolvedFolder && active.cwd && path.resolve(active.cwd) !== path.resolve(resolvedFolder.path)) {
            continue;
          }
          const sessId = active.sessionId || active.runId;
          if (archivesStore.isArchived(active.engine, sessId)) continue;
          const key = `${active.engine}:${sessId}`;
          if (!byKey.has(key) || byKey.get(key).failedStart || byKey.get(key).undelivered) {
            const previous = byKey.get(key);
            byKey.set(key, {
              id: sessId,
              engine: active.engine,
              title: applyCustomTitle(active.engine, sessId, previous?.title || active.promptPreview || 'New conversation'),
              cwd: active.cwd,
              updatedAt: active.updatedAt,
              mode: active.mode,
              running: true,
              runId: active.runId,
            });
          }
        }

        const sessions = Array.from(byKey.values())
          .sort((a, b) => {
            if (Boolean(a.running) !== Boolean(b.running)) return a.running ? -1 : 1;
            const ta = Date.parse(a.updatedAt || '') || 0;
            const tb = Date.parse(b.updatedAt || '') || 0;
            return tb - ta;
          })
          .slice(0, limit);

        let activeSessions = sessions.filter((s) => s.running);
        if (includeAllActive && resolvedFolder) {
          // Also fetch currently running sessions across ALL folders so active Mac work is always visible
          const globalSettled = await Promise.all(
            registry.list().map(async (eng) => {
              try {
                const rows = await withTimeout(
                  eng.listSessions({ limit: 20 }),
                  4000,
                  `${eng.id}.activeSessions`,
                );
                return Array.isArray(rows)
                  ? rows.filter((r) => r?.running).map((r) => ({ ...r, engine: r.engine || eng.id }))
                  : [];
              } catch {
                return [];
              }
            }),
          );
          checkIdleRooms(globalSettled.flat());
          const activeMap = new Map();
          for (const s of activeSessions) activeMap.set(`${s.engine}:${s.id}`, s);
          for (const list of globalSettled) {
            for (const s of list) {
              if (s?.id && s?.engine) {
                if (archivesStore.isArchived(s.engine, s.id)) continue;
                const key = `${s.engine}:${s.id}`;
                if (!activeMap.has(key)) {
                  activeMap.set(key, {
                    ...s,
                    title: applyCustomTitle(s.engine, s.id, s.title),
                    running: true,
                    runId: null,
                  });
                }
              }
            }
          }
          for (const active of runManager.listActiveRuns()) {
            const sid = active.sessionId || active.runId;
            if (archivesStore.isArchived(active.engine, sid)) continue;
            const key = `${active.engine}:${sid}`;
            if (!activeMap.has(key)) {
              activeMap.set(key, {
                id: sid,
                engine: active.engine,
                title: applyCustomTitle(active.engine, sid, active.promptPreview || 'Running…'),
                cwd: active.cwd,
                updatedAt: active.updatedAt,
                mode: active.mode,
                running: true,
                runId: active.runId,
              });
            }
          }
          activeSessions = Array.from(activeMap.values());
        }

        sendJson(res, 200, { sessions, activeSessions, warnings, archivedCount: archivesStore.count(),
          draftVersion: draftsStore.version() });
        return;
      }

      // GET /api/archives
      if (method === 'GET' && pathname === '/api/archives') {
        const archived = archivesStore.listArchived().map((item) => ({
          ...item,
          title: applyCustomTitle(item.engine, item.id, item.title),
        }));
        sendJson(res, 200, {
          archived,
          count: archivesStore.count(),
        });
        return;
      }

      // POST or PATCH /api/sessions/:engine/:id/title
      const sessionTitleMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/([^/]+)\/title$/);
      if ((method === 'POST' || method === 'PATCH') && sessionTitleMatch) {
        const engineId = decodeURIComponent(sessionTitleMatch[1]);
        const sessionId = decodeURIComponent(sessionTitleMatch[2]);
        const eng = registry.get(engineId);
        if (!eng) {
          sendJson(res, 404, { error: `Your Mac has no agent called “${engineId}”.` });
          return;
        }
        const body = await readJsonBody(req);
        if (typeof body.title !== 'string') {
          sendJson(res, 400, { error: 'A title needs some words.' });
          return;
        }
        const record = titlesStore.setTitle({
          engine: engineId,
          id: sessionId,
          title: body.title,
        });
        orders.desk.touch(engineId, sessionId);
        let nativeSynced = false;
        if (!orders.desk.isLocal(engineId, sessionId) && typeof eng.setTitle === 'function') {
          try {
            const syncRes = await eng.setTitle(sessionId, record.title);
            nativeSynced = Boolean(syncRes?.ok ?? syncRes);
          } catch {
            nativeSynced = false;
          }
        }
        sendJson(res, 200, {
          ok: true,
          engine: engineId,
          id: sessionId,
          title: record.title,
          cleared: Boolean(record.cleared),
          nativeSynced,
        });
        return;
      }

      // POST /api/sessions/:engine/:id/archive | /unarchive
      const sessionArchiveMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/([^/]+)\/(archive|unarchive)$/);
      if (method === 'POST' && sessionArchiveMatch) {
        const engineId = decodeURIComponent(sessionArchiveMatch[1]);
        const sessionId = decodeURIComponent(sessionArchiveMatch[2]);
        const action = sessionArchiveMatch[3];
        const eng = registry.get(engineId);
        if (!eng) {
          sendJson(res, 404, { error: `Your Mac has no agent called “${engineId}”.` });
          return;
        }
        const body = await readJsonBody(req);
        if (action === 'archive') {
          const record = archivesStore.archive({
            engine: engineId,
            id: sessionId,
            title: applyCustomTitle(engineId, sessionId, typeof body.title === 'string' ? body.title : ''),
            cwd: typeof body.cwd === 'string' ? body.cwd : '',
          });
          let nativeSynced = false;
          if (!orders.desk.isLocal(engineId, sessionId) && typeof eng.setArchived === 'function') {
            try {
              const syncRes = await eng.setArchived(sessionId, true);
              nativeSynced = Boolean(syncRes?.ok ?? syncRes);
            } catch {
              nativeSynced = false;
            }
          }
          sendJson(res, 200, {
            ok: true,
            archived: record,
            archivedCount: archivesStore.count(),
            nativeSynced,
          });
          return;
        }

        sendJson(res, 200, await restoreRoom(eng, engineId, sessionId));
        return;
      }

      // DELETE /api/archives/:engine/:id
      const archiveDeleteMatch = pathname.match(/^\/api\/archives\/([^/]+)\/([^/]+)$/);
      if (method === 'DELETE' && archiveDeleteMatch) {
        const engineId = decodeURIComponent(archiveDeleteMatch[1]);
        const sessionId = decodeURIComponent(archiveDeleteMatch[2]);
        const eng = registry.get(engineId);
        sendJson(res, 200, await restoreRoom(eng, engineId, sessionId));
        return;
      }

      // GET /api/sessions/:engine/:id?cwd=...
      const sessionDetailMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/([^/]+)$/);
      if (method === 'GET' && sessionDetailMatch) {
        const engineId = decodeURIComponent(sessionDetailMatch[1]);
        const sessionId = decodeURIComponent(sessionDetailMatch[2]);
        const rawCwd = parsedUrl.searchParams.get('cwd') || '';
        const eng = registry.get(engineId);
        if (!eng) {
          sendJson(res, 404, { error: `Your Mac has no agent called “${engineId}”.` });
          return;
        }
        // A tap can beat session/new, or cross it in flight. Let the client
        // attach to the run and replay init to follow it to the real room.
        const starting = runManager.getRun(sessionId);
        if (starting?.runId === sessionId && starting.engine === engineId && starting.status === 'running') {
          sendJson(res, 200, {
            engine: engineId, id: sessionId, cwd: starting.cwd, writable: true,
            title: applyCustomTitle(engineId, sessionId, starting.promptPreview),
            sourceApp: engineId === 'antigravity' ? 'antigravity-cli' : engineId,
            messages: [], activeRun: runManager.summarizeRun(starting, { includePrompt: true }),
          });
          return;
        }
        const local = orders.desk.isLocal(engineId, sessionId);
        const cwdPath = (await roomFolder(eng, !local && sessionId, rawCwd))?.path;
        let messages = [];
        try {
          const result = local ? [] : await withTimeout(
            eng.getSessionMessages({ id: sessionId, cwd: cwdPath }),
            ROOM_TIMEOUT_MS,
            `${eng.id}.getSessionMessages`,
          );
          messages = Array.isArray(result) ? result : [];
        } catch (err) {
          // If it's a brand-new active run not flushed to disk yet, still return activeRun cleanly
          const active = runManager.getActiveRunForSession(engineId, sessionId) || runManager.getRun(sessionId);
          if (!active && orders.desk.hasFailedStart(engineId, sessionId)) {
            messages = [{ role: 'assistant', text: 'Couldn’t load the rest of this room.' }];
          } else if (!active) {
            console.warn('Could not read a room:', err?.message || err);
            sendJson(res, 502, { error: 'Your Mac couldn’t read it just now.' });
            return;
          }
        }

        const activeRun = runManager.getActiveRunForSession(engineId, sessionId);
        const agyIsCli = local || engineId !== 'antigravity' || isCliAntigravitySession(sessionId);
        sendJson(res, 200, {
          engine: engineId,
          id: sessionId,
          cwd: cwdPath || null,
          title: applyCustomTitle(engineId, sessionId, null) || null,
          sourceApp: engineId === 'antigravity' ? (agyIsCli ? 'antigravity-cli' : 'antigravity-desktop') : engineId,
          writable: engineId === 'antigravity' ? agyIsCli : true,
          messages: inTheBox(withEndings(
            roomReader.clear(orders.restore(engineId, sessionId, messages, book), { engine: engineId, sessionId, cwd: cwdPath }),
            orders.endings(engineId, sessionId, book), { complete: engineId === 'raw' },
          ), draftsStore.listDrafts()[`session:${engineId}:${sessionId}`]),
          activeRun: activeRun ? runManager.summarizeRun(activeRun, { includePrompt: true }) : null,
        });
        return;
      }

      // GET /api/sessions/:engine/:id/pictures/:picture (one he sent in that app)
      const pictureMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/([^/]+)\/pictures\/([^/]+)$/);
      if (method === 'GET' && pictureMatch) {
        const [engineId, id, picture] = pictureMatch.slice(1).map(decodeURIComponent);
        const found = await registry.get(engineId)?.readPicture?.({ id, picture });
        if (!found || !/^image\/(?:png|jpeg|gif|webp|heic)$/.test(found.mimeType)) {
          sendJson(res, 404, { error: 'Your Mac no longer has that picture.' });
          return;
        }
        applySecurityHeaders(res, { noStore: false });
        res.writeHead(200, {
          'Content-Type': found.mimeType,
          'Content-Length': found.bytes.length,
          'Cache-Control': 'private, max-age=86400',
        });
        res.end(found.bytes);
        return;
      }

      // POST /api/attachments (raw binary upload with Content-Type + X-Attachment-Name)
      if (method === 'POST' && pathname === '/api/attachments') {
        const buffer = await readRawBody(req, MAX_ATTACHMENT_BYTES);
        const rawName = req.headers['x-attachment-name'] || parsedUrl.searchParams.get('name') || 'attachment';
        const mimeType = req.headers['content-type'] || 'application/octet-stream';
        const saved = await attachmentsStore.saveAttachment({
          buffer,
          filename: String(rawName),
          mimeType: String(mimeType),
        });
        sendJson(res, 201, { ok: true, attachment: toPublicAttachment(saved) });
        return;
      }

      // GET /api/attachments/:id
      const attGetMatch = pathname.match(/^\/api\/attachments\/([^/]+)$/);
      if (method === 'GET' && attGetMatch) {
        const attId = decodeURIComponent(attGetMatch[1]);
        const meta = attachmentsStore.getAttachment(attId);
        if (!meta) {
          sendJson(res, 404, { error: 'Your Mac no longer has that file.' });
          return;
        }
        const bytes = fs.readFileSync(meta.path);
        applySecurityHeaders(res, { noStore: false });
        const safeDispositionName = String(meta.name || 'attachment').replace(/["\\\r\n]/g, '_');
        res.writeHead(200, {
          'Content-Type': meta.mimeType || 'application/octet-stream',
          'Content-Length': bytes.length,
          'Content-Disposition': `inline; filename="${safeDispositionName}"`,
          'Cache-Control': 'private, max-age=86400',
        });
        res.end(bytes);
        return;
      }

      // DELETE /api/attachments/:id
      if (method === 'DELETE' && attGetMatch) {
        const attId = decodeURIComponent(attGetMatch[1]);
        const deleted = attachmentsStore.deleteAttachment(attId);
        sendJson(res, 200, { ok: true, deleted });
        return;
      }

      // The language and its history are private to paired devices.
      if (method === 'GET' && pathname === '/api/charms') {
        sendJson(res, 200, book.list());
        return;
      }
      if (method === 'POST' && pathname === '/api/charms/analyze') {
        const { text = '', spans } = await readJsonBody(req);
        sendJson(res, 200, book.analyze({ text, spans: cleanSpans(typeof text === 'string' ? text : '', spans) }));
        return;
      }
      if (method === 'POST' && (pathname === '/api/charms/define' || pathname === '/api/remember')) {
        sendJson(res, 200, book.define(await readJsonBody(req)));
        return;
      }
      if (method === 'GET' && pathname === '/api/why') {
        const quoteID = parsedUrl.searchParams.get('quoteID');
        sendJson(res, 200, quoteID ? { history: orders.history(quoteID) } : await book.why(parsedUrl.searchParams.get('word')));
        return;
      }
      if (method === 'GET' && pathname === '/api/tray') {
        sendJson(res, 200, { quotes: draftsStore.listTray() });
        return;
      }
      if (method === 'POST' && pathname === '/api/tray') {
        const { quote } = await readJsonBody(req);
        sendJson(res, 200, { quotes: draftsStore.holdQuote(quote) });
        return;
      }
      const trayMatch = pathname.match(/^\/api\/tray\/([^/]+)$/);
      if (method === 'DELETE' && trayMatch) {
        sendJson(res, 200, { quotes: draftsStore.removeQuote(trayMatch[1]) });
        return;
      }

      // GET /api/drafts
      if (method === 'GET' && pathname === '/api/drafts') {
        sendJson(res, 200, { drafts: draftsStore.listDrafts(), deletedDrafts: draftsStore.deletedDrafts(),
          draftVersion: draftsStore.version() });
        return;
      }

      // PUT or POST /api/drafts (POST supports navigator.sendBeacon on iOS pagehide)
      if ((method === 'PUT' || method === 'POST') && pathname === '/api/drafts') {
        const body = await readJsonBody(req);
        const result = draftsStore.upsertDraft({
          key: body.key,
          text: body.text,
          quotes: body.quotes,
          spans: body.spans,
          attachments: body.attachments,
          updatedAt: body.updatedAt,
          force: Boolean(body.force),
        });
        sendJson(res, 200, result);
        return;
      }

      // DELETE /api/drafts/:key
      const draftDeleteMatch = pathname.match(/^\/api\/drafts\/(.+)$/);
      if (method === 'DELETE' && draftDeleteMatch) {
        const key = decodeURIComponent(draftDeleteMatch[1]);
        const through = parsedUrl.searchParams.get('through');
        const deleted = draftsStore.deleteDraft(key, through == null ? undefined : Number(through));
        sendJson(res, 200, { ok: true, deleted });
        return;
      }

      // POST /api/chat/send
      if (method === 'POST' && pathname === '/api/chat/send') {
        const body = await readJsonBody(req);
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        const resolvedAttachments = attachmentsStore.resolveAttachments(body.attachments || body.attachmentIds);
        if (!prompt && resolvedAttachments.length === 0) {
          sendJson(res, 400, { error: 'There is nothing to send yet.' });
          return;
        }

        const requestedId = typeof body.sessionId === 'string' && body.sessionId ? body.sessionId : undefined;
        let folder = (requestedId ? folders.roomFolder : folders.resolveFolder)(body.cwd || folders.rootName);
        if (!folder) {
          sendJson(res, 400, { error: 'Your Mac can’t find that folder.' });
          return;
        }

        const mode = ['think', 'build', 'raw'].includes(body.mode) ? body.mode : folder.prefs.mode || 'think';
        const engineId = typeof body.engine === 'string' && body.engine ? body.engine : mode === 'raw' ? 'raw' : registry.list()[0]?.id;
        const eng = registry.get(engineId);
        if (!eng) {
          sendJson(res, 400, { error: engineId ? `Your Mac has no agent called “${engineId}”.` : 'Choose who should answer first.' });
          return;
        }

        const model = typeof body.model === 'string' && body.model ? body.model : undefined;
        let effort = typeof body.effort === 'string' && body.effort ? body.effort : undefined;
        if (!effort) {
          const statuses = cachedStatuses || (await fetchEngineStatuses().catch(() => []));
          const engStatus = Array.isArray(statuses) ? statuses.find((e) => e.id === eng.id) : null;
          const engModels = Array.isArray(engStatus?.models) ? engStatus.models : [];
          const matchedModel =
            (model ? engModels.find((m) => m.id === model) : null) ||
            engModels.find((m) => m.default) ||
            engModels[0] ||
            null;
          effort = matchedModel?.defaultEffort || pickDefaultEffort(matchedModel?.efforts, matchedModel?.id) || undefined;
        }
        const sessionId = orders.desk.isLocal(eng.id, requestedId) ? undefined : requestedId;
        if (sessionId) folder = await roomFolder(eng, sessionId, folder.path);
        const options = body.options && typeof body.options === 'object' ? body.options : {};

        // Never silently fork an Antigravity Desktop session — require explicit forkFromDesktop opt-in
        if (eng.id === 'antigravity' && sessionId && !isCliAntigravitySession(sessionId) && !options.forkFromDesktop) {
          sendJson(res, 409, {
            error: 'This room is in Antigravity on the Mac. Tap “Carry on in a copy” to write here.',
            readOnlyDesktop: true,
          });
          return;
        }

        // If Derek explicitly sends a new message into a previously archived room, bring it back
        if (sessionId && archivesStore.isArchived(eng.id, sessionId)) {
          await restoreRoom(eng, eng.id, sessionId);
        }

        // Remember global last-selected folder & model defaults ONLY when starting a new room
        // (replying inside an existing old room does not overwrite next-chat defaults).
        if (!sessionId) {
          try {
            folders.setGlobalPrefs({
              lastFolder: folder.name,
              mode,
              engine: eng.id,
              model: model || null,
              effort: effort || null,
              ...(mode === 'raw' && options
                ? {
                    rawOptions: {
                      includeContext: Boolean(options.tools ?? options.includeContext ?? options.readFolder ?? false),
                      parallel: Boolean(options.multiReading ?? options.parallel ?? options.threeWay ?? false),
                    },
                  }
                : {}),
            });
          } catch {
            // Non-fatal
          }
        }

        const summary = await draftsStore.castDraft(body.draft, () => runManager.startRun({
          engine: eng,
          metadata: readOrder(body, prompt),
          cwd: folder.path,
          prompt,
          attachments: resolvedAttachments,
          mode,
          model,
          effort,
          sessionId,
          options,
        }));

        sendJson(res, 201, {
          runId: summary.runId,
          castID: summary.castID,
          feedback: summary.feedback,
          sessionId: summary.sessionId,
          engine: summary.engine,
          cwd: summary.cwd,
          mode: summary.mode,
          model: summary.model,
          attachments: resolvedAttachments.map(toPublicAttachment).filter(Boolean),
        });
        return;
      }

      // GET /api/runs/:runId (authoritative run status for foreground resume & nextRunId chaining)
      const runInfoMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
      if (method === 'GET' && runInfoMatch) {
        const runId = decodeURIComponent(runInfoMatch[1]);
        const run = runManager.getRun(runId);
        if (!run) {
          sendJson(res, 404, { error: 'That turn has ended.' });
          return;
        }
        sendJson(res, 200, { run: runManager.summarizeRun(run, { includePrompt: true }) });
        return;
      }

      // GET /api/runs/:runId/stream
      const streamMatch = pathname.match(/^\/api\/runs\/([^/]+)\/stream$/);
      if (method === 'GET' && streamMatch) {
        const runId = decodeURIComponent(streamMatch[1]);
        const headerId = Number(req.headers['last-event-id'] || 0);
        const queryId = Number(parsedUrl.searchParams.get('lastEventId') || 0);
        const lastEventId = Math.max(
          Number.isFinite(headerId) ? headerId : 0,
          Number.isFinite(queryId) ? queryId : 0,
        );
        runManager.attachStream(runId, req, res, lastEventId);
        return;
      }

      // POST /api/runs/:runId/steer (mid-turn steer at next thinking/tool breakpoint; falls back to queue)
      const steerMatch = pathname.match(/^\/api\/runs\/([^/]+)\/steer$/);
      if (method === 'POST' && steerMatch) {
        const runId = decodeURIComponent(steerMatch[1]);
        const body = await readJsonBody(req);
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        const resolvedAttachments = attachmentsStore.resolveAttachments(body.attachments || body.attachmentIds);
        if (!prompt && resolvedAttachments.length === 0) {
          sendJson(res, 400, { error: 'There is nothing to send yet.' });
          return;
        }
        const result = await draftsStore.castDraft(body.draft, () => runManager.steerRun(runId, {
          prompt,
          metadata: readOrder(body, prompt),
          attachments: resolvedAttachments,
          mode: body.mode,
          model: body.model,
          effort: body.effort,
          options: body.options,
        }));
        if (!result.ok && result.notFound) {
          sendJson(res, 404, { error: 'That turn has ended.' });
          return;
        }
        if (!result.ok && result.alreadyFinished) {
          sendJson(res, 409, { ok: false, alreadyFinished: true, error: 'That turn has ended.' });
          return;
        }
        sendJson(res, 200, result);
        return;
      }

      // POST /api/runs/:runId/queue (secondary option: queue until agent finishes full turn)
      const queueMatch = pathname.match(/^\/api\/runs\/([^/]+)\/queue$/);
      if (method === 'POST' && queueMatch) {
        const runId = decodeURIComponent(queueMatch[1]);
        const body = await readJsonBody(req);
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        const resolvedAttachments = attachmentsStore.resolveAttachments(body.attachments || body.attachmentIds);
        if (!prompt && resolvedAttachments.length === 0) {
          sendJson(res, 400, { error: 'There is nothing to send yet.' });
          return;
        }
        const result = await draftsStore.castDraft(body.draft, () => runManager.enqueueFollowup(runId, {
          prompt,
          metadata: readOrder(body, prompt),
          attachments: resolvedAttachments,
          mode: body.mode,
          model: body.model,
          effort: body.effort,
          options: body.options,
        }));
        if (!result.ok && result.notFound) {
          sendJson(res, 404, { error: 'That turn has ended.' });
          return;
        }
        if (!result.ok && result.alreadyFinished) {
          sendJson(res, 409, { ok: false, alreadyFinished: true, error: 'That turn has ended.' });
          return;
        }
        sendJson(res, 200, result);
        return;
      }

      // DELETE /api/runs/:runId/queue/:itemId
      const queueDeleteMatch = pathname.match(/^\/api\/runs\/([^/]+)\/queue\/([^/]+)$/);
      if (method === 'DELETE' && queueDeleteMatch) {
        const runId = decodeURIComponent(queueDeleteMatch[1]);
        const itemId = decodeURIComponent(queueDeleteMatch[2]);
        const result = runManager.removeQueued(runId, itemId);
        if (!result.ok && result.notFound) {
          sendJson(res, 404, { error: 'That order is no longer waiting.' });
          return;
        }
        sendJson(res, 200, result);
        return;
      }

      // POST /api/runs/:runId/queue/:itemId/steer (promote a queued follow-up to immediate mid-turn steer)
      const queuePromoteMatch = pathname.match(/^\/api\/runs\/([^/]+)\/queue\/([^/]+)\/steer$/);
      if (method === 'POST' && queuePromoteMatch) {
        const runId = decodeURIComponent(queuePromoteMatch[1]);
        const itemId = decodeURIComponent(queuePromoteMatch[2]);
        const result = await runManager.promoteQueued(runId, itemId);
        if (!result.ok && result.notFound) {
          sendJson(res, 404, { error: 'That order is no longer waiting.' });
          return;
        }
        if (!result.ok && result.alreadyFinished) {
          sendJson(res, 409, { ok: false, alreadyFinished: true, error: 'That turn has ended.' });
          return;
        }
        sendJson(res, 200, result);
        return;
      }

      // POST /api/runs/:runId/stop
      const stopMatch = pathname.match(/^\/api\/runs\/([^/]+)\/stop$/);
      if (method === 'POST' && stopMatch) {
        const runId = decodeURIComponent(stopMatch[1]);
        const result = await runManager.stopRun(runId, 'you');
        if (!result.ok && result.notFound) {
          sendJson(res, 404, { error: 'That turn has ended.' });
          return;
        }
        sendJson(res, 200, result);
        return;
      }

      // POST /api/voice/transcribe (HTTP fallback for iOS/browser audio upload -> gpt-4o-transcribe)
      if (method === 'POST' && pathname === '/api/voice/transcribe') {
        await handleVoiceTranscribeHttp(req, res, { sendJson, ...voice });
        return;
      }
      const clipMatch = pathname.match(/^\/api\/voice\/clips\/([\w-]+)(\/prosody)?$/);
      if ((method === 'GET' || method === 'HEAD') && clipMatch) {
        const clip = clips.get(clipMatch[1]);
        if (!clip) {
          sendJson(res, 404, { error: 'This recording is no longer available.' });
        } else if (clipMatch[2]) {
          sendJson(res, 200, await clips.prosody(clip));
        } else {
          applySecurityHeaders(res, { noStore: true });
          clips.serve(clip, req, res);
        }
        return;
      }

      // GET /api/cartrip
      if (method === 'GET' && pathname === '/api/cartrip') {
        const status = await carTrip.getStatus({ refresh: true });
        sendJson(res, 200, status);
        return;
      }

      // POST /api/cartrip/enable
      if (method === 'POST' && pathname === '/api/cartrip/enable') {
        const body = await readJsonBody(req);
        const status = await carTrip.enable({
          durationHours: body.durationHours,
          batteryFloor: body.batteryFloor,
          sleepDisplayOnLidClose: body.sleepDisplayOnLidClose,
          sleepDisplay: Boolean(body.sleepDisplay),
        });
        sendJson(res, 200, status);
        return;
      }

      // POST /api/cartrip/disable
      if (method === 'POST' && pathname === '/api/cartrip/disable') {
        const status = await carTrip.disable();
        sendJson(res, 200, status);
        return;
      }

      // POST /api/cartrip/sleep-display
      if (method === 'POST' && pathname === '/api/cartrip/sleep-display') {
        const result = await carTrip.sleepDisplayNow();
        sendJson(res, result.ok ? 200 : 500, result);
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const status = err?.statusCode && Number.isInteger(err.statusCode) ? err.statusCode : 500;
      if (!res.headersSent) {
        // Words we chose carry a status. Anything else is for the log.
        if (!err?.statusCode) console.warn('Could not answer:', err?.stack || err);
        const payload = { error: (err?.statusCode && err.message) || 'Something went wrong on your Mac.' };
        if (err?.draftConflict) payload.draftConflict = true;
        if (err?.needsInstall) payload.needsInstall = true;
        if (err?.installCommand) payload.installCommand = err.installCommand;
        sendJson(res, status, payload);
      } else {
        try {
          res.end();
        } catch {
          // Ignore
        }
      }
    }
  });

  // His tunnel keeps a quiet connection for 90 seconds. Node hangs up after 5, and an order sent
  // at that moment came back to his phone as "HTTP 502". Let the tunnel be the one to hang up.
  server.keepAliveTimeout = 120_000;
  server.headersTimeout = 125_000;

  server.once('listening', sweepIdleRooms);

  const voiceWs = attachVoiceWebSocket(server, {
    auth,
    ...voice,
    getRuntimePort: () => server.address()?.port || port,
    getPublicUrl: () => resolveCurrentPublicUrl(),
  });

  return {
    server,
    auth,
    folders,
    runManager,
    carTrip,
    attachmentsStore,
    draftsStore,
    close: async () => {
      closing = true;
      clearTimeout(archiveTimer);
      voiceWs?.close?.();
      carTrip.close?.();
      await runManager.stopAll();
      await new Promise((resolve) => server.close(() => resolve()));
      attention.close();
      orders.close();
    },
  };
}
