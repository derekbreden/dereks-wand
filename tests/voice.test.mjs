import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import vm from 'node:vm';
import WebSocket from 'ws';

import { applySecurityHeaders, createAuthManager } from '../server/auth.mjs';
import { attachVoiceWebSocket, handleVoiceTranscribeHttp } from '../server/voice.mjs';
import { createClipStore } from '../server/clips.mjs';

const execFileAsync = promisify(execFile);
const FFMPEG_BIN = '/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sendJson(res, statusCode, payload) {
  applySecurityHeaders(res, { noStore: true });
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function startVoiceTestServer({ publicUrl = 'https://wand.example.com' } = {}) {
  const stateDir = makeTempDir('think-voice-state-');
  const clips = createClipStore({ stateDir });
  const vocabulary = () => 'Think, spell, Im a, my self';
  let port = 0;

  const auth = createAuthManager({
    stateDir,
    publicUrl,
    localPort: 0,
  });

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);

    if (method === 'POST') {
      const originOk = auth.validateOrigin(req, {
        runtimePort: port,
        publicBaseUrl: publicUrl,
      });
      if (!originOk) {
        sendJson(res, 403, { error: 'Origin validation failed' });
        return;
      }
    }

    const authResult = auth.authenticateRequest(req, port);
    if (!authResult.ok) {
      sendJson(res, 401, { error: 'Authentication required' });
      return;
    }

    if (method === 'POST' && parsedUrl.pathname === '/api/voice/transcribe') {
      await handleVoiceTranscribeHttp(req, res, { sendJson, clips, vocabulary });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  attachVoiceWebSocket(server, {
    auth,
    clips,
    vocabulary,
    getRuntimePort: () => port,
    getPublicUrl: () => publicUrl,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;

  return {
    port,
    server,
    auth,
    stateDir,
    clips,
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
      fs.rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

async function synthesizeSpeechClip(tempDir, phrase) {
  const aiffPath = path.join(tempDir, 'speech.aiff');
  const pcmPath = path.join(tempDir, 'speech.pcm');
  const m4aPath = path.join(tempDir, 'speech.m4a');

  // On a busy Mac the voice alone takes 18 seconds to start.
  await execFileAsync('/usr/bin/say', ['-r', '175', '-o', aiffPath, phrase], {
    timeout: 60_000,
  });

  await execFileAsync(
    FFMPEG_BIN,
    ['-y', '-i', aiffPath, '-ar', '24000', '-ac', '1', '-f', 's16le', pcmPath],
    { timeout: 15_000 },
  );

  await execFileAsync(
    FFMPEG_BIN,
    ['-y', '-i', aiffPath, '-ar', '24000', '-ac', '1', '-c:a', 'aac', '-b:a', '64k', m4aPath],
    { timeout: 15_000 },
  );

  return {
    pcm: fs.readFileSync(pcmPath),
    m4a: fs.readFileSync(m4aPath),
  };
}

function connectWsExpectReject(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    let settled = false;

    ws.on('unexpected-response', (_req, res) => {
      if (settled) return;
      settled = true;
      res.resume();
      resolve({ statusCode: res.statusCode });
    });

    ws.on('open', () => {
      if (settled) return;
      settled = true;
      ws.close();
      reject(new Error('Expected WebSocket upgrade to be rejected, but it opened'));
    });

    ws.on('error', (err) => {
      if (settled) return;
      settled = true;
      resolve({ error: err });
    });
  });
}

function postRawAudio(port, reqPath, { headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: reqPath,
        headers: {
          'Content-Length': body.length,
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // Non-JSON
          }
          resolve({ status: res.statusCode, json, text });
        });
      },
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

test('voice WS rejects unauthorized remote upgrade with 401 and bad origin with 403', async () => {
  const srv = await startVoiceTestServer();
  try {
    // 1. Remote request without device cookie -> 401
    const unauth = await connectWsExpectReject(`ws://127.0.0.1:${srv.port}/api/voice/stream`, {
      Host: 'wand.example.com',
      'CF-Connecting-IP': '203.0.113.5',
      Origin: 'https://wand.example.com',
    });
    assert.equal(unauth.statusCode, 401, 'Unauthorized remote WS upgrade must return 401');

    // 2. Localhost request with spoofed evil Origin -> 403
    const badOrigin = await connectWsExpectReject(`ws://127.0.0.1:${srv.port}/api/voice/stream`, {
      Host: `127.0.0.1:${srv.port}`,
      Origin: 'https://evil.example',
    });
    assert.equal(badOrigin.statusCode, 403, 'Cross-origin WS upgrade must return 403');

    // 3. Unknown WS path -> rejected / destroyed
    const wrongPath = await connectWsExpectReject(`ws://127.0.0.1:${srv.port}/api/not-voice`, {
      Host: `127.0.0.1:${srv.port}`,
      Origin: `http://127.0.0.1:${srv.port}`,
    });
    assert.ok(wrongPath.error || wrongPath.statusCode, 'Non-voice WS path must be rejected');
  } finally {
    await srv.close();
  }
});

test('voice live WS streaming and POST /api/voice/transcribe HTTP fallback transcribe synthesized speech accurately', { skip: process.env.THINK_LIVE_TESTS !== '1' }, async () => {
  const srv = await startVoiceTestServer();
  const audioDir = makeTempDir('think-voice-audio-');

  try {
    const phrase = 'Hello Derek, testing live voice transcription for Think.';
    const { pcm, m4a } = await synthesizeSpeechClip(audioDir, phrase);
    assert.ok(pcm.length > 24000 * 2, 'Synthesized PCM16 24kHz clip should exceed 1 second');
    assert.ok(m4a.length > 1000, 'Synthesized M4A clip should be non-empty');

    // 1. Live WebSocket streaming test on authorized localhost
    const wsResult = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/api/voice/stream`, {
        headers: {
          Host: `127.0.0.1:${srv.port}`,
          Origin: `http://127.0.0.1:${srv.port}`,
        },
      });

      const deltas = [];
      let readyReceived = false;
      let completedTranscript = null;
      let settled = false;
      let streamingStarted = false;

      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(overallTimer);
        try {
          ws.close();
        } catch {
          // Ignore
        }
        reject(err);
      };

      const overallTimer = setTimeout(() => {
        fail(new Error(`Voice WS test timed out (ready=${readyReceived}, deltas=${deltas.length})`));
      }, 25_000);

      async function streamAudio() {
        if (streamingStarted) return;
        streamingStarted = true;
        const chunkBytes = 4800; // 100ms at 24kHz PCM16 LE
        for (let offset = 0; offset < pcm.length; offset += chunkBytes) {
          if (ws.readyState !== WebSocket.OPEN) return;
          ws.send(pcm.subarray(offset, Math.min(offset + chunkBytes, pcm.length)));
          await new Promise((r) => setTimeout(r, 40));
        }
        // Brief trailing silence (400ms) so live deltas flush smoothly before commit
        const silence = Buffer.alloc(4800);
        for (let i = 0; i < 4; i += 1) {
          if (ws.readyState !== WebSocket.OPEN) return;
          ws.send(silence);
          await new Promise((r) => setTimeout(r, 40));
        }
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'commit' }));
        }
      }

      ws.on('open', () => {
        // Start streaming immediately (also verifies pre-ready buffering before session.updated!)
        streamAudio().catch(fail);
      });

      ws.on('message', (data) => {
        let msg;
        try {
          msg = JSON.parse(data.toString('utf8'));
        } catch {
          return;
        }
        if (msg.type === 'ready') {
          readyReceived = true;
        } else if (msg.type === 'delta') {
          deltas.push(msg.delta);
        } else if (msg.type === 'completed') {
          completedTranscript = msg.transcript;
          if (!settled) {
            settled = true;
            clearTimeout(overallTimer);
            resolve({ readyReceived, deltas, completedTranscript, audioClipId: msg.audioClipId });
          }
        } else if (msg.type === 'error') {
          fail(new Error(`Upstream error from /api/voice/stream: ${msg.message}`));
        }
      });

      ws.on('error', fail);
      ws.on('close', () => {
        if (!settled) {
          fail(new Error('WebSocket closed before completed event was received'));
        }
      });
    });

    assert.equal(wsResult.readyReceived, true, 'Must receive ready event after session.updated');
    const recording = srv.clips.get(wsResult.audioClipId);
    assert.equal(recording.mime, 'audio/wav');
    assert.deepEqual(fs.readFileSync(recording.file).subarray(44, 44 + pcm.length), pcm);
    assert.ok(wsResult.deltas.length > 0, `Must receive live delta events (got ${wsResult.deltas.length})`);
    assert.ok(typeof wsResult.completedTranscript === 'string' && wsResult.completedTranscript.length > 0);

    const joinedDeltas = wsResult.deltas.join('').trimStart().toLowerCase();
    const completedLower = wsResult.completedTranscript.toLowerCase();
    assert.match(completedLower, /hello/, `Expected "hello" in completed transcript: "${wsResult.completedTranscript}"`);
    assert.match(completedLower, /voice|transcription/, `Expected "voice" or "transcription" in completed transcript: "${wsResult.completedTranscript}"`);
    assert.match(completedLower, /think/, `Expected "think" in completed transcript: "${wsResult.completedTranscript}"`);
    assert.ok(joinedDeltas.length > 0, 'Concatenated deltas must be non-empty');

    // 2. HTTP fallback test: POST /api/voice/transcribe with synthesized .m4a clip
    const httpRes = await postRawAudio(srv.port, '/api/voice/transcribe', {
      headers: {
        Host: `127.0.0.1:${srv.port}`,
        Origin: `http://127.0.0.1:${srv.port}`,
        'Content-Type': 'audio/mp4',
      },
      body: m4a,
    });

    assert.equal(httpRes.status, 200, `Expected 200 from /api/voice/transcribe, got ${httpRes.status}: ${httpRes.text}`);
    assert.equal(httpRes.json?.ok, true);
    const fallback = srv.clips.get(httpRes.json.audioClipId);
    assert.deepEqual(fs.readFileSync(fallback.file), m4a);
    assert.ok((await srv.clips.prosody(fallback)).frames.some(f => f.hz));
    assert.ok(typeof httpRes.json?.text === 'string' && httpRes.json.text.length > 0);
    const httpLower = httpRes.json.text.toLowerCase();
    assert.match(httpLower, /hello/, `Expected "hello" in HTTP transcript: "${httpRes.json.text}"`);
    assert.match(httpLower, /voice|transcription/, `Expected "voice" or "transcription" in HTTP transcript: "${httpRes.json.text}"`);
    assert.match(httpLower, /think/, `Expected "think" in HTTP transcript: "${httpRes.json.text}"`);

    // 3. HTTP fallback rejects empty audio cleanly with 400
    const emptyRes = await postRawAudio(srv.port, '/api/voice/transcribe', {
      headers: {
        Host: `127.0.0.1:${srv.port}`,
        Origin: `http://127.0.0.1:${srv.port}`,
        'Content-Type': 'audio/mp4',
      },
      body: Buffer.alloc(0),
    });
    assert.equal(emptyRes.status, 400);
    assert.equal(emptyRes.json?.ok, false);
  } finally {
    await srv.close();
    fs.rmSync(audioDir, { recursive: true, force: true });
  }
});

test('public/voice-worklet.js downsamples 48kHz & 44.1kHz Float32 to 24kHz PCM16 LE 100ms chunks with RMS level', () => {
  const workletSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '..', 'public', 'voice-worklet.js'),
    'utf8',
  );

  for (const inputRate of [48000, 44100]) {
    let RegisteredProcessor = null;
    let registeredName = null;

    class MockAudioWorkletProcessor {
      constructor() {
        this.posted = [];
        this.port = {
          onmessage: null,
          postMessage: (msg, transfer) => {
            this.posted.push({ msg, transfer });
          },
        };
      }
    }

    const sandbox = {
      sampleRate: inputRate,
      AudioWorkletProcessor: MockAudioWorkletProcessor,
      registerProcessor: (name, cls) => {
        registeredName = name;
        RegisteredProcessor = cls;
      },
      Float32Array,
      Int16Array,
      Math,
      Number,
    };

    vm.runInNewContext(workletSrc, sandbox);
    assert.equal(registeredName, 'pcm24k-worklet-processor');
    assert.equal(typeof RegisteredProcessor, 'function');

    const proc = new RegisteredProcessor();
    // Feed 0.25s of a 440Hz sine wave in 128-sample Web Audio render quanta
    const totalIn = Math.floor(inputRate * 0.25);
    const full = new Float32Array(totalIn);
    for (let i = 0; i < totalIn; i += 1) {
      full[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / inputRate);
    }

    for (let off = 0; off < totalIn; off += 128) {
      const slice = full.subarray(off, Math.min(off + 128, totalIn));
      const keepAlive = proc.process([[slice]]);
      assert.equal(keepAlive, true);
    }

    // 0.25s at 24kHz = 6,000 samples -> 2 full 100ms chunks (2,400 samples = 4,800 bytes each)
    // True RMS of 0.4-amplitude sine wave is 0.4 / sqrt(2) ≈ 0.2828
    assert.equal(proc.posted.length, 2, `Expected 2 full 100ms chunks for ${inputRate}Hz input`);
    for (const item of proc.posted) {
      assert.equal(item.msg.pcm.byteLength, 4800);
      assert.ok(Array.isArray(item.transfer) && item.transfer[0] === item.msg.pcm);
      assert.ok(item.msg.level > 0.24 && item.msg.level < 0.33, `Expected true normalized RMS ~0.283, got ${item.msg.level}`);
    }

    // Flush remaining ~0.05s (~1,200 samples)
    proc.port.onmessage({ data: 'flush' });
    assert.equal(proc.posted.length, 3);
    assert.ok(proc.posted[2].msg.pcm.byteLength > 2000 && proc.posted[2].msg.pcm.byteLength < 4800);
  }
});

test('delayed dictation can finish, but interrupted words stay in the draft without casting', async () => {
  const source = fs.readFileSync(path.resolve(import.meta.dirname, '../public/voice.js'), 'utf8');
  let socket;
  class Socket {
    static OPEN = 1;
    readyState = Socket.OPEN;
    constructor() { socket = this; }
    send() {}
    close() {}
    receive(data) { this.onmessage({ data: JSON.stringify(data) }); }
  }
  class AudioContext {
    resume() {}
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createGain() { return { ...this.createMediaStreamSource(), gain: {} }; }
    close() { return Promise.resolve(); }
  }
  const context = vm.createContext({
    window: { location: { protocol: 'http:', host: 'localhost' }, AudioContext },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    WebSocket: Socket, setTimeout, clearTimeout,
  });
  const create = vm.runInContext(source.replace('export function createVoiceController',
    'function createVoiceController') + '\ncreateVoiceController', context);
  for (const outcome of ['completed', 'partial', 'closed']) {
    const events = [];
    const voice = create({
      onError() { events.push('review'); },
      onFinal(text) { events.push(text); },
    });
    await voice.start();
    socket.onopen();
    socket.receive({ type: 'completed', transcript: 'With me' });
    socket.receive({ type: 'delta', delta: 'rose' });
    await voice.stop();
    assert.equal(voice.getState(), 'finalizing');
    if (outcome === 'closed') socket.onclose();
    else socket.receive({ type: 'completed', partial: outcome === 'partial',
      transcript: outcome === 'partial' ? 'rose' : 'rose with me please' });
    assert.equal(voice.getState(), 'idle');
    assert.deepEqual(events, outcome === 'completed' ? ['With me rose with me please'] : ['review', 'With me rose']);
  }
});
