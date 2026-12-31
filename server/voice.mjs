import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { WebSocketServer } from 'ws';

const execFileAsync = promisify(execFile);

const LOCKBOX_BIN = path.join(os.homedir(), '.local/bin/lockbox');
const OPENAI_REALTIME_URL = 'wss://api.openai.com/v1/realtime?intent=transcription';
const OPENAI_TRANSCRIBE_URL = 'https://api.openai.com/v1/audio/transcriptions';
function voicePrompt(vocabulary) {
  const base = 'Dereks Wand, Claude, Codex, Antigravity, GitHub, ~/Developer, PWA, Safari, iPhone';
  const words = vocabulary?.();
  return words ? base + ', ' + words : base;
}

const MAX_WS_PAYLOAD = 256 * 1024; // 256 KiB
const MAX_PRE_READY_BUFFER_BYTES = 2 * 1024 * 1024; // 2 MiB safety cap while awaiting session.updated
const MAX_HTTP_AUDIO_BYTES = 12 * 1024 * 1024; // 12 MiB
const MIN_COMMIT_PCM_BYTES = 4800; // 100ms at 24kHz PCM16 mono
const HEARTBEAT_INTERVAL_MS = 20_000; // < Cloudflare's 100s idle timeout
// A slow uplink can still be sending speech after the microphone stops.
const COMMIT_TIMEOUT_MS = 20_000;
const READY_AFTER_STOP_MS = 10_000;
const HTTP_TRANSCRIBE_TIMEOUT_MS = 45_000;

// Secret lives strictly in RAM — never logged, printed, serialized, or written to disk.
let cachedOpenAiKey = null;
let inflightKeyPromise = null;

async function getOpenAiApiKey() {
  if (cachedOpenAiKey) return cachedOpenAiKey;
  if (inflightKeyPromise) return inflightKeyPromise;

  inflightKeyPromise = (async () => {
    if (!fs.existsSync(LOCKBOX_BIN)) {
      throw new Error('lockbox CLI not found; store OpenAI key via "lockbox set openai"');
    }
    const { stdout } = await execFileAsync(LOCKBOX_BIN, ['get', 'openai'], {
      timeout: 5000,
      maxBuffer: 64 * 1024,
    });
    const val = stdout.trim();
    if (!val) {
      throw new Error('No key stored in lockbox for "openai"');
    }
    cachedOpenAiKey = val;
    return val;
  })().finally(() => {
    inflightKeyPromise = null;
  });

  return inflightKeyPromise;
}

function sanitizeMessage(msg, secret) {
  let text = String(msg || 'Voice transcription error');
  if (secret && text.includes(secret)) {
    text = text.split(secret).join('[redacted]');
  }
  return text.slice(0, 400);
}

function toBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  return Buffer.from(String(data || ''), 'utf8');
}

function sendClientJson(ws, payload) {
  if (!ws || ws.readyState !== ws.OPEN) return false;
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function mapAudioMime(rawContentType) {
  const base = String(rawContentType || 'audio/webm').split(';')[0].trim().toLowerCase();
  switch (base) {
    case 'audio/mp4':
    case 'audio/m4a':
    case 'audio/x-m4a':
    case 'audio/aac':
    case 'video/mp4':
      return { filename: 'recording.m4a', mime: 'audio/mp4' };
    case 'audio/webm':
    case 'video/webm':
      return { filename: 'recording.webm', mime: 'audio/webm' };
    case 'audio/wav':
    case 'audio/wave':
    case 'audio/x-wav':
      return { filename: 'recording.wav', mime: 'audio/wav' };
    case 'audio/ogg':
    case 'application/ogg':
      return { filename: 'recording.ogg', mime: 'audio/ogg' };
    case 'audio/mpeg':
    case 'audio/mp3':
      return { filename: 'recording.mp3', mime: 'audio/mpeg' };
    case 'audio/flac':
      return { filename: 'recording.flac', mime: 'audio/flac' };
    default:
      return { filename: 'recording.webm', mime: base || 'audio/webm' };
  }
}

function buildSessionUpdatePayload(vocabulary) {
  return {
    type: 'session.update',
    session: {
      type: 'transcription',
      audio: {
        input: {
          format: { type: 'audio/pcm', rate: 24000 },
          transcription: {
            model: 'gpt-live-transcribe',
            language: 'en',
            prompt: voicePrompt(vocabulary),
          },
          noise_reduction: { type: 'near_field' },
          turn_detection: null,
        },
      },
    },
  };
}

function handleVoiceStreamConnection(clientWs, { clips, vocabulary }) {
  const recording = clips?.recorder();
  let upstream = null;
  let apiKeyRef = null;
  let upstreamReady = false;
  let sessionUpdateSent = false;
  let commitPending = false;
  let commitSent = false;
  let closed = false;
  let totalAppendedBytes = 0;
  let accumulatedDelta = '';
  let commitTimer = null;

  const pendingFrames = [];
  let pendingBytes = 0;

  function complete(transcript, partial = false) {
    const clip = commitPending && transcript.trim() ? recording?.save() : null;
    sendClientJson(clientWs, { type: 'completed', transcript, ...(partial && { partial }), ...clip });
  }

  const heartbeat = setInterval(() => {
    if (clientWs.readyState === clientWs.OPEN) {
      try {
        clientWs.ping();
      } catch {
        // Ignore transient ping failure
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref?.();

  function clearCommitTimer() {
    if (commitTimer) {
      clearTimeout(commitTimer);
      commitTimer = null;
    }
  }

  function closeUpstream(code = 1000) {
    if (!upstream) return;
    const ref = upstream;
    upstream = null;
    try {
      if (ref.readyState === globalThis.WebSocket.CONNECTING || ref.readyState === globalThis.WebSocket.OPEN) {
        ref.close(code);
      }
    } catch {
      // Ignore
    }
  }

  function cleanupAndClose(clientCode = 1000, clientReason = '') {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearCommitTimer();
    pendingFrames.length = 0;
    pendingBytes = 0;
    closeUpstream(1000);
    try {
      if (clientWs.readyState === clientWs.OPEN || clientWs.readyState === clientWs.CONNECTING) {
        clientWs.close(clientCode, clientReason);
      }
    } catch {
      // Ignore
    }
  }

  function sendUpstreamJson(obj) {
    if (!upstream || upstream.readyState !== globalThis.WebSocket.OPEN) return false;
    try {
      upstream.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  function forwardPcmBuffer(buf) {
    if (!buf || buf.length === 0) return;
    const sent = sendUpstreamJson({
      type: 'input_audio_buffer.append',
      audio: buf.toString('base64'),
    });
    if (sent) {
      totalAppendedBytes += buf.length;
    }
  }

  function flushPendingFrames() {
    if (!upstreamReady || !upstream || upstream.readyState !== globalThis.WebSocket.OPEN) return;
    while (pendingFrames.length > 0) {
      const buf = pendingFrames.shift();
      pendingBytes = Math.max(0, pendingBytes - buf.length);
      forwardPcmBuffer(buf);
    }
  }

  function armCommitTimeout(ms = COMMIT_TIMEOUT_MS) {
    clearCommitTimer();
    commitTimer = setTimeout(() => {
      if (closed) return;
      complete(accumulatedDelta.trim(), true);
      cleanupAndClose(1000, 'commit timeout');
    }, ms);
    commitTimer.unref?.();
  }

  function executeCommit() {
    if (closed || commitSent) return;
    flushPendingFrames();

    if (totalAppendedBytes === 0) {
      commitSent = true;
      sendClientJson(clientWs, { type: 'completed', transcript: '' });
      cleanupAndClose(1000, 'completed');
      return;
    }

    // OpenAI Realtime requires >= 100ms (4800 bytes at 24kHz PCM16) to commit.
    // Pad very short utterances with trailing silence so quick taps never fail.
    if (totalAppendedBytes < MIN_COMMIT_PCM_BYTES) {
      const pad = Buffer.alloc(MIN_COMMIT_PCM_BYTES - totalAppendedBytes);
      forwardPcmBuffer(pad);
    }

    commitSent = true;
    const ok = sendUpstreamJson({ type: 'input_audio_buffer.commit' });
    if (!ok) {
      complete(accumulatedDelta.trim(), true);
      cleanupAndClose(1000, 'upstream closed');
      return;
    }

    armCommitTimeout(COMMIT_TIMEOUT_MS);
  }

  function sendSessionUpdateOnce() {
    if (sessionUpdateSent || closed) return;
    if (!upstream || upstream.readyState !== globalThis.WebSocket.OPEN) return;
    sessionUpdateSent = true;
    sendUpstreamJson(buildSessionUpdatePayload(vocabulary));
  }

  clientWs.on('message', (data, isBinary) => {
    if (closed) return;

    if (isBinary) {
      if (commitPending) return;
      const buf = toBuffer(data);
      if (buf.length === 0) return;
      recording?.append(buf);

      if (upstreamReady && upstream?.readyState === globalThis.WebSocket.OPEN) {
        forwardPcmBuffer(buf);
      } else if (pendingBytes + buf.length <= MAX_PRE_READY_BUFFER_BYTES) {
        pendingFrames.push(buf);
        pendingBytes += buf.length;
      }
      return;
    }

    let msg;
    try {
      msg = JSON.parse(toBuffer(data).toString('utf8'));
    } catch {
      return;
    }

    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'cancel') {
      cleanupAndClose(1000, 'cancelled');
      return;
    }

    if (msg.type === 'commit') {
      if (commitPending) return;
      commitPending = true;
      if (upstreamReady) {
        executeCommit();
      } else {
        // Still waiting for session.updated — arm safety timeout so commit never hangs
        armCommitTimeout(READY_AFTER_STOP_MS);
      }
    }
  });

  clientWs.on('close', () => {
    cleanupAndClose(1000);
  });

  clientWs.on('error', () => {
    cleanupAndClose(1011);
  });

  // Connect upstream OpenAI Realtime Transcription WebSocket (GA API — no OpenAI-Beta header)
  (async () => {
    let apiKey;
    try {
      apiKey = await getOpenAiApiKey();
      apiKeyRef = apiKey;
    } catch (err) {
      if (closed) return;
      sendClientJson(clientWs, {
        type: 'error',
        message: sanitizeMessage(err?.message || 'OpenAI API key unavailable'),
      });
      cleanupAndClose(1011, 'auth error');
      return;
    }

    if (closed) return;

    try {
      upstream = new globalThis.WebSocket(OPENAI_REALTIME_URL, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
      });
    } catch (err) {
      sendClientJson(clientWs, {
        type: 'error',
        message: sanitizeMessage(err?.message || 'Failed to open transcription socket', apiKeyRef),
      });
      cleanupAndClose(1011, 'upstream init failed');
      return;
    }

    upstream.addEventListener('open', () => {
      if (closed) {
        closeUpstream(1000);
        return;
      }
      sendSessionUpdateOnce();
    });

    upstream.addEventListener('message', (event) => {
      if (closed) return;
      let rawText = '';
      if (typeof event.data === 'string') {
        rawText = event.data;
      } else if (event.data instanceof ArrayBuffer) {
        rawText = Buffer.from(event.data).toString('utf8');
      } else {
        return;
      }

      let msg;
      try {
        msg = JSON.parse(rawText);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      switch (msg.type) {
        case 'session.created': {
          sendSessionUpdateOnce();
          break;
        }

        case 'session.updated': {
          if (!upstreamReady) {
            upstreamReady = true;
            sendClientJson(clientWs, { type: 'ready' });
            flushPendingFrames();
            if (commitPending) {
              executeCommit();
            }
          }
          break;
        }

        case 'conversation.item.input_audio_transcription.delta': {
          const delta = typeof msg.delta === 'string' ? msg.delta : '';
          if (delta) {
            accumulatedDelta += delta;
            sendClientJson(clientWs, { type: 'delta', delta });
          }
          break;
        }

        case 'conversation.item.input_audio_transcription.completed': {
          const transcript = typeof msg.transcript === 'string' ? msg.transcript : '';
          complete(transcript);
          if (commitPending) {
            cleanupAndClose(1000, 'completed');
          } else {
            accumulatedDelta = '';
          }
          break;
        }

        case 'conversation.item.input_audio_transcription.failed': {
          const message = sanitizeMessage(
            msg.error?.message || msg.message || 'Audio transcription failed',
            apiKeyRef,
          );
          sendClientJson(clientWs, { type: 'error', message });
          if (commitPending) {
            cleanupAndClose(1011, 'transcription failed');
          }
          break;
        }

        case 'error': {
          const message = sanitizeMessage(
            msg.error?.message || msg.message || 'Upstream transcription error',
            apiKeyRef,
          );
          sendClientJson(clientWs, { type: 'error', message });
          if (commitPending || !upstreamReady) {
            cleanupAndClose(1011, 'upstream error');
          }
          break;
        }

        default:
          break;
      }
    });

    upstream.addEventListener('error', (event) => {
      if (closed) return;
      const errMsg = sanitizeMessage(
        event?.message || event?.error?.message || 'Upstream transcription connection error',
        apiKeyRef,
      );
      sendClientJson(clientWs, { type: 'error', message: errMsg });
      cleanupAndClose(1011, 'upstream error');
    });

    upstream.addEventListener('close', () => {
      if (closed) return;
      if (commitPending) {
        complete(accumulatedDelta.trim(), true);
        cleanupAndClose(1000, 'upstream closed');
      } else {
        sendClientJson(clientWs, {
          type: 'error',
          message: 'Upstream transcription connection closed unexpectedly',
        });
        cleanupAndClose(1011, 'upstream closed');
      }
    });
  })();
}

export function attachVoiceWebSocket(server, { auth, getRuntimePort, getPublicUrl, clips, vocabulary } = {}) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD,
  });

  wss.on('connection', (ws) => {
    handleVoiceStreamConnection(ws, { clips, vocabulary });
  });

  const onUpgrade = (req, socket, head) => {
    const runtimePort =
      typeof getRuntimePort === 'function' ? getRuntimePort() : server.address()?.port;
    const publicBaseUrl = typeof getPublicUrl === 'function' ? getPublicUrl() : '';

    let pathname = '';
    try {
      const parsed = new URL(req.url || '/', `http://127.0.0.1:${runtimePort || 4788}`);
      pathname = parsed.pathname;
    } catch {
      socket.destroy();
      return;
    }

    if (pathname !== '/api/voice/stream') {
      socket.destroy();
      return;
    }

    const authResult = auth?.authenticateRequest?.(req, runtimePort);
    if (!authResult?.ok) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const originOk = auth?.validateOrigin?.(req, {
      runtimePort,
      publicBaseUrl,
    });
    if (!originOk) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  };

  server.on('upgrade', onUpgrade);

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    server.off('upgrade', onUpgrade);
    for (const client of wss.clients) {
      try {
        client.close(1001, 'server closing');
      } catch {
        // Ignore
      }
    }
    try {
      wss.close();
    } catch {
      // Ignore
    }
  };

  server.once('close', close);

  return { wss, close };
}

function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        const err = new Error('That recording is too long to send.');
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

function defaultSendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

export async function handleVoiceTranscribeHttp(req, res, {
  sendJson = defaultSendJson, clips, vocabulary, prompt, onAudio, model = 'gpt-4o-transcribe',
} = {}) {
  let audioBuffer;
  try {
    audioBuffer = await readRawBody(req, MAX_HTTP_AUDIO_BYTES);
  } catch (err) {
    const status = err?.statusCode === 413 ? 413 : 400;
    sendJson(res, status, { ok: false, error: err?.message || 'Failed to read audio body' });
    return;
  }

  if (!audioBuffer || audioBuffer.length === 0) {
    sendJson(res, 400, { ok: false, error: 'Empty audio recording' });
    return;
  }

  onAudio?.(audioBuffer);
  let apiKey;
  try {
    apiKey = await getOpenAiApiKey();
  } catch (err) {
    sendJson(res, 503, { ok: false, error: sanitizeMessage(err?.message || 'OpenAI key unavailable') });
    return;
  }

  const { filename, mime } = mapAudioMime(req.headers['content-type']);
  const form = new FormData();
  form.append('file', new Blob([audioBuffer], { type: mime }), filename);
  form.append('model', model);
  form.append('language', 'en');
  const hint = prompt ?? voicePrompt(vocabulary);
  if (hint) form.append('prompt', hint);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), HTTP_TRANSCRIBE_TIMEOUT_MS);
  timeout.unref?.();
  const onResClose = () => {
    if (!res.writableEnded) controller.abort();
  };
  res.on('close', onResClose);

  try {
    const response = await fetch(OPENAI_TRANSCRIBE_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: form,
      signal: controller.signal,
    });

    const textBody = await response.text();
    let parsed = null;
    try {
      parsed = JSON.parse(textBody);
    } catch {
      // Non-JSON response
    }

    if (!response.ok) {
      const detail = parsed?.error?.message || parsed?.message || textBody.slice(0, 240) || `HTTP ${response.status}`;
      sendJson(res, 502, {
        ok: false,
        error: sanitizeMessage(`Transcription failed: ${detail}`, apiKey),
      });
      return;
    }

    const text = typeof parsed?.text === 'string' ? parsed.text : '';
    const clip = text.trim() && !controller.signal.aborted ? clips?.keep(audioBuffer, mime) : null;
    sendJson(res, 200, { ok: true, text, ...clip });
  } catch (err) {
    if (res.writableEnded) return;
    const isAbort = err?.name === 'AbortError';
    sendJson(res, isAbort ? 504 : 502, {
      ok: false,
      error: sanitizeMessage(
        isAbort ? 'Transcription request timed out' : err?.message || 'Transcription request failed',
        apiKey,
      ),
    });
  } finally {
    clearTimeout(timeout);
    res.off('close', onResClose);
  }
}
