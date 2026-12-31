import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createThinkServer } from '../server/app.mjs';
import { createAuthManager, DEVICE_COOKIE_NAME } from '../server/auth.mjs';
import { pickDefaultEffort } from '../server/engines/effort.mjs';
import { querySqliteJson } from '../server/engines/sqlite.mjs';
import { isSyntheticUserEntry, sanitizeHumanUserText } from '../server/engines/user-text.mjs';
import { createFolderStore } from '../server/folders.mjs';
import { PRESETS } from '../server/presets.mjs';
import { generateQrSvg } from '../server/qr.mjs';
import { pickDefaultEffort as clientPickDefaultEffort, renderMarkdown, rewriteLocalUrl } from '../public/think-client.js';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeDeveloperRoot() {
  const root = makeTempDir('think-dev-');
  fs.mkdirSync(path.join(root, 'notebook'));
  fs.mkdirSync(path.join(root, 'notebook', '.git')); // Even if git, notebook defaults to think
  fs.mkdirSync(path.join(root, 'example-app'));
  fs.mkdirSync(path.join(root, 'example-app', '.git'));
  fs.writeFileSync(path.join(root, 'example-app', 'package.json'), '{}');
  fs.mkdirSync(path.join(root, 'homesodamachine'));
  fs.mkdirSync(path.join(root, 'homesodamachine', '.git'));
  fs.mkdirSync(path.join(root, 'notes'));
  fs.mkdirSync(path.join(root, '.claude')); // Hidden dotdir must be ignored
  return root;
}

function httpRequest(port, { method = 'GET', reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const reqHeaders = { ...headers };
    if (payload !== null && !reqHeaders['content-type'] && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    if (payload !== null) {
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers: reqHeaders,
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
            // Non-JSON response
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text,
            json,
          });
        });
      },
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function openSse(port, { reqPath, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path: reqPath,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c.toString('utf8')));
        const done = new Promise((resEnd) => {
          res.on('end', () => resEnd(chunks.join('')));
        });
        resolve({ req, res, chunks, done });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('server/qr.mjs generates valid spec-compliant SVG QR code', async () => {
  const svg = await generateQrSvg('https://wand.example.com/pair#abc123token');
  assert.match(svg, /^<svg[\s>]/);
  assert.match(svg, /<\/svg>$/);
  assert.match(svg, /<path/);
  await assert.rejects(() => generateQrSvg(''), /non-empty/);
});

test('server/folders.mjs scans Developer, applies smart defaults, persists prefs, blocks traversal', async () => {
  const rootDir = makeFakeDeveloperRoot();
  const stateDir = makeTempDir('think-state-');

  try {
    const store = createFolderStore({ rootDir, stateDir });
    const list = await store.listFolders();
    const names = list.map((f) => f.name);

    assert.equal(list[0].isRoot, true);
    assert.equal(list[0].defaultMode, 'think');
    assert.ok(names.includes('notebook'));
    assert.ok(names.includes('example-app'));
    assert.ok(names.includes('homesodamachine'));
    assert.ok(names.includes('notes'));
    assert.ok(!names.includes('.claude'), 'hidden dotdirs must be excluded');

    const byName = Object.fromEntries(list.map((f) => [f.name, f]));
    assert.equal(byName.notebook.defaultMode, 'think');
    assert.equal(byName['example-app'].defaultMode, 'build');
    assert.equal(byName.homesodamachine.defaultMode, 'build');
    assert.equal(byName.notes.defaultMode, 'think');

    // Path traversal blocked
    assert.equal(store.resolveFolder('../etc'), null);
    assert.equal(store.resolveFolder('/etc'), null);
    assert.equal(store.resolveFolder('example-app/../notebook'), null);
    // A room that began somewhere else still opens, and goes on there.
    assert.equal(store.roomFolder(os.tmpdir()).path, path.resolve(os.tmpdir()));
    assert.equal(store.roomFolder('/gone/for/good').isRoot, true);

    // Persist preferences
    const updated = store.setPrefs('notebook', {
      mode: 'raw',
      engine: 'raw',
      model: 'claude-sonnet',
      rawOptions: { includeContext: true, parallel: true },
    });
    assert.equal(updated.prefs.mode, 'raw');
    assert.equal(updated.prefs.rawOptions.parallel, true);

    // Reload from disk in fresh instance
    const store2 = createFolderStore({ rootDir, stateDir });
    const reloaded = store2.getPrefs('notebook');
    assert.equal(reloaded.mode, 'raw');
    assert.equal(reloaded.engine, 'raw');
    assert.equal(reloaded.rawOptions.includeContext, true);
    assert.equal(reloaded.rawOptions.parallel, true);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('server/auth.mjs enforces localhost trust, remote fail-closed, single-use QR, revocation, and Origin', () => {
  const stateDir = makeTempDir('think-auth-');
  let fakeNow = Date.parse('2026-12-23T10:00:00Z');

  try {
    const auth = createAuthManager({
      stateDir,
      publicUrl: 'https://wand.example.com',
      localPort: 4788,
      now: () => fakeNow,
    });

    // Localhost without proxy headers -> trusted
    const localReq = {
      headers: { host: '127.0.0.1:4788' },
      socket: { remoteAddress: '127.0.0.1' },
    };
    assert.equal(auth.isLocalRequest(localReq, 4788), true);
    assert.equal(auth.authenticateRequest(localReq, 4788).ok, true);

    // Localhost with CF-Connecting-IP or X-Forwarded-For -> NOT trusted
    const spoofedCf = {
      headers: { host: '127.0.0.1:4788', 'cf-connecting-ip': '203.0.113.5' },
      socket: { remoteAddress: '127.0.0.1' },
    };
    assert.equal(auth.isLocalRequest(spoofedCf, 4788), false);
    assert.equal(auth.authenticateRequest(spoofedCf, 4788).ok, false);

    const spoofedXff = {
      headers: { host: 'localhost:4788', 'x-forwarded-for': '198.51.100.7' },
      socket: { remoteAddress: '127.0.0.1' },
    };
    assert.equal(auth.isLocalRequest(spoofedXff, 4788), false);
    assert.equal(auth.authenticateRequest(spoofedXff, 4788).ok, false);

    // Wrong host -> NOT trusted
    const remoteReq = {
      headers: { host: 'wand.example.com', 'cf-connecting-ip': '203.0.113.5' },
      socket: { remoteAddress: '127.0.0.1' },
    };
    assert.equal(auth.authenticateRequest(remoteReq, 4788).ok, false);

    // Create pairing token with fragment
    const pair = auth.createPairingToken();
    assert.match(pair.url, /^https:\/\/wand\.example\.com\/pair#[A-Za-z0-9_-]{32,}$/);

    // Redeem once
    const redeemed = auth.redeemPairingToken(pair.token, {
      deviceName: 'Derek iPhone',
      userAgent: 'Mozilla/5.0 (iPhone)',
    });
    assert.equal(redeemed.ok, true);
    assert.equal(redeemed.device.name, 'Derek iPhone');
    assert.match(redeemed.cookieHeader, /HttpOnly/);
    assert.match(redeemed.cookieHeader, /Secure/);
    assert.match(redeemed.cookieHeader, /SameSite=Lax/);
    assert.match(redeemed.cookieHeader, /Max-Age=15552000/);

    // Raw token must NEVER be persisted in devices.json
    const cookieVal = redeemed.cookieHeader.split(';')[0].split('=')[1];
    const savedDisk = fs.readFileSync(auth.devicesPath, 'utf8');
    assert.ok(!savedDisk.includes(cookieVal), 'raw device token must not be written to disk');

    // Replay same pairing token -> MUST fail
    const replay = auth.redeemPairingToken(pair.token);
    assert.equal(replay.ok, false);

    // Expired pairing token -> MUST fail
    const pair2 = auth.createPairingToken();
    fakeNow += 10 * 60 * 1000 + 1000;
    const expired = auth.redeemPairingToken(pair2.token);
    assert.equal(expired.ok, false);

    // Remote request with valid device cookie -> succeeds and stays stable across calls
    const authedRemote = {
      headers: {
        host: 'wand.example.com',
        'cf-connecting-ip': '203.0.113.5',
        cookie: `${DEVICE_COOKIE_NAME}=${cookieVal}`,
      },
      socket: { remoteAddress: '127.0.0.1' },
    };
    const r1 = auth.authenticateRequest(authedRemote, 4788);
    const r2 = auth.authenticateRequest(authedRemote, 4788);
    assert.equal(r1.ok, true);
    assert.equal(r1.isLocal, false);
    assert.equal(r1.device.id, redeemed.device.id);
    assert.equal(r2.ok, true);

    // Revoke device -> immediately fails closed
    const rev = auth.revokeDevice(redeemed.device.id);
    assert.equal(rev.ok, true);
    assert.equal(auth.authenticateRequest(authedRemote, 4788).ok, false);

    // Origin validation
    assert.equal(
      auth.validateOrigin({
        headers: { host: 'wand.example.com', 'cf-connecting-ip': '1.2.3.4', origin: 'https://wand.example.com' },
        socket: { remoteAddress: '127.0.0.1' },
      }),
      true,
    );
    assert.equal(
      auth.validateOrigin({
        headers: { host: 'wand.example.com', 'cf-connecting-ip': '1.2.3.4', origin: 'https://evil.example' },
        socket: { remoteAddress: '127.0.0.1' },
      }),
      false,
    );
    assert.equal(
      auth.validateOrigin({
        headers: { host: 'wand.example.com', 'cf-connecting-ip': '1.2.3.4', origin: 'null' },
        socket: { remoteAddress: '127.0.0.1' },
      }),
      false,
    );
    assert.equal(
      auth.validateOrigin({
        headers: { host: 'wand.example.com', 'cf-connecting-ip': '1.2.3.4' },
        socket: { remoteAddress: '127.0.0.1' },
      }),
      false,
    );
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('HTTP server: fail-closed remote auth, QR pairing, devices, sessions, SSE streaming/replay, heartbeat & real stop', async () => {
  const rootDir = makeFakeDeveloperRoot();
  const stateDir = makeTempDir('think-http-');

  let stopCalledCount = 0;

  const mockClaudeEngine = {
    id: 'claude',
    label: 'Claude',
    async getStatus() {
      return {
        id: 'claude',
        label: 'Claude',
        ok: true,
        authMode: 'oauth',
        detail: 'Signed in',
        models: [{ id: 'claude-sonnet', label: 'Sonnet', efforts: ['low', 'medium', 'high'] }],
      };
    },
    async listSessions({ cwd }) {
      return [
        {
          id: 'sess-1',
          engine: 'claude',
          title: 'First architecture pass',
          cwd,
          updatedAt: '2026-12-23T09:00:00.000Z',
          mode: 'think',
        },
      ];
    },
    async getSessionMessages({ id }) {
      return [
        { role: 'user', text: 'Explain the folder layout', thinking: '', ts: '2026-12-23T08:59:00.000Z' },
        { role: 'assistant', text: `History for ${id}`, thinking: 'Checked files', ts: '2026-12-23T09:00:00.000Z' },
      ];
    },
    startTurn({ sessionId, prompt, onEvent }) {
      const sid = sessionId || 'sess-live-1';
      let stopped = false;
      let finishResolve;
      const done = new Promise((resolve) => {
        finishResolve = resolve;
      });

      if (prompt.includes('HOLD_FOR_STOP')) {
        setTimeout(() => {
          if (stopped) return;
          onEvent({ type: 'init', sessionId: sid });
          onEvent({ type: 'delta', text: 'Working on it...' });
        }, 15);
        return {
          runId: 'engine-run-hold',
          stop: async () => {
            stopCalledCount += 1;
            stopped = true;
            finishResolve({ sessionId: sid, text: 'Working on it...', stopped: true });
          },
          done,
        };
      }

      // Normal streaming turn
      setTimeout(() => {
        onEvent({ type: 'init', sessionId: sid });
        onEvent({ type: 'thinking', text: 'Reading context...' });
        onEvent({ type: 'tool', name: 'Read', detail: 'README.md' });
        onEvent({ type: 'delta', text: 'Hello ' });
        onEvent({ type: 'delta', text: 'Derek!' });
        onEvent({ type: 'done', sessionId: sid, text: 'Hello Derek!' });
        finishResolve({ sessionId: sid, text: 'Hello Derek!' });
      }, 20);

      return {
        runId: 'engine-run-fast',
        stop: async () => {
          stopped = true;
          finishResolve({ sessionId: sid, text: '', stopped: true });
        },
        done,
      };
    },
  };

  const presets = {
    think: { id: 'think', label: 'Think', hint: 'Look, don’t touch — read-only', engines: ['claude'] },
    build: { id: 'build', label: 'Build', hint: 'Full hands on this folder', engines: ['claude'] },
    raw: { id: 'raw', label: 'Raw', hint: 'Zero hidden IDE prompt — direct API', engines: ['raw'] },
  };

  const app = createThinkServer({
    engines: [mockClaudeEngine],
    presets,
    rootDir,
    stateDir,
    publicUrl: 'https://wand.example.com',
    port: 0,
    pingIntervalMs: 60,
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;

  try {
    // 1. Unauthenticated /api/health works remotely and includes security headers
    const health = await httpRequest(port, {
      reqPath: '/api/health',
      headers: { Host: 'wand.example.com', 'CF-Connecting-IP': '203.0.113.5' },
    });
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.publicUrl, 'https://wand.example.com');
    assert.equal(health.headers['x-robots-tag'], 'noindex, nofollow');
    assert.equal(health.headers['x-frame-options'], 'DENY');
    assert.equal(health.headers['x-content-type-options'], 'nosniff');
    assert.equal(health.headers['referrer-policy'], 'no-referrer');
    assert.equal(health.headers['cache-control'], 'no-store');

    // 2. Fail-closed: remote /api/bootstrap & /api/sessions without cookie -> 401
    const remoteDenied = await httpRequest(port, {
      reqPath: '/api/bootstrap',
      headers: { Host: 'wand.example.com', 'CF-Connecting-IP': '203.0.113.5' },
    });
    assert.equal(remoteDenied.status, 401);

    const remoteSessionsDenied = await httpRequest(port, {
      reqPath: '/api/sessions',
      headers: { Host: 'wand.example.com', 'X-Forwarded-For': '203.0.113.5' },
    });
    assert.equal(remoteSessionsDenied.status, 401);

    // 3. GET /pair serves clean minimal page leaking ZERO folder/personal info
    const pairPage = await httpRequest(port, {
      reqPath: '/pair',
      headers: { Host: 'wand.example.com', 'CF-Connecting-IP': '203.0.113.5' },
    });
    assert.equal(pairPage.status, 200);
    assert.match(pairPage.text, /history\.replaceState/);
    assert.match(pairPage.text, /\/api\/pair\/redeem/);
    assert.ok(!pairPage.text.includes('example-app'));
    assert.ok(!pairPage.text.includes('notebook'));

    // 4. Localhost bootstrap succeeds directly without cookie
    const localBoot = await httpRequest(port, {
      reqPath: '/api/bootstrap',
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(localBoot.status, 200);
    assert.equal(localBoot.json.auth.isLocal, true);
    assert.equal(localBoot.json.engines.length, 1);
    assert.ok(localBoot.json.folders.some((f) => f.name === 'notebook' && f.defaultMode === 'think'));
    assert.ok(localBoot.json.folders.some((f) => f.name === 'example-app' && f.defaultMode === 'build'));

    // 5. Mac creates QR pairing token -> Phone redeems over tunnel -> Cookie authenticates
    const createdPair = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/pair/create',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
    });
    assert.equal(createdPair.status, 200);
    assert.match(createdPair.json.svg, /^<svg[\s>]/);
    assert.match(createdPair.json.url, /^https:\/\/wand\.example\.com\/pair#/);
    const token = createdPair.json.url.split('#')[1];

    // Cross-origin redeem attempt -> 403
    const badOriginRedeem = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/pair/redeem',
      headers: {
        Host: 'wand.example.com',
        'CF-Connecting-IP': '203.0.113.5',
        Origin: 'https://evil.example',
      },
      body: { token, deviceName: 'Attacker' },
    });
    assert.equal(badOriginRedeem.status, 403);

    // Legitimate phone redeem -> 200 + Set-Cookie
    const redeemRes = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/pair/redeem',
      headers: {
        Host: 'wand.example.com',
        'CF-Connecting-IP': '203.0.113.5',
        Origin: 'https://wand.example.com',
      },
      body: { token, deviceName: 'Derek iPhone 16' },
    });
    assert.equal(redeemRes.status, 200);
    assert.equal(redeemRes.json.ok, true);
    const setCookie = Array.isArray(redeemRes.headers['set-cookie'])
      ? redeemRes.headers['set-cookie'][0]
      : redeemRes.headers['set-cookie'];
    assert.match(setCookie, /think_device=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /Secure/);
    assert.match(setCookie, /SameSite=Lax/);
    const deviceCookiePair = setCookie.split(';')[0];

    // Replay same token -> 401
    const replayRes = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/pair/redeem',
      headers: {
        Host: 'wand.example.com',
        'CF-Connecting-IP': '203.0.113.5',
        Origin: 'https://wand.example.com',
      },
      body: { token },
    });
    assert.equal(replayRes.status, 401);

    // Remote authenticated bootstrap with device cookie -> 200
    const phoneBoot = await httpRequest(port, {
      reqPath: '/api/bootstrap',
      headers: {
        Host: 'wand.example.com',
        'CF-Connecting-IP': '203.0.113.5',
        Cookie: deviceCookiePair,
      },
    });
    assert.equal(phoneBoot.status, 200);
    assert.equal(phoneBoot.json.auth.isLocal, false);
    assert.equal(phoneBoot.json.auth.device.name, 'Derek iPhone 16');

    // 6. Folder preferences PUT
    const prefRes = await httpRequest(port, {
      method: 'PUT',
      reqPath: '/api/folders/notebook/prefs',
      headers: {
        Host: 'wand.example.com',
        'CF-Connecting-IP': '203.0.113.5',
        Origin: 'https://wand.example.com',
        Cookie: deviceCookiePair,
      },
      body: { mode: 'build', engine: 'claude', model: 'claude-sonnet' },
    });
    assert.equal(prefRes.status, 200);
    assert.equal(prefRes.json.prefs.mode, 'build');

    // 7. Live SSE stream + Last-Event-ID replay
    const sendRes = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/chat/send',
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
      },
      body: {
        cwd: path.join(rootDir, 'notebook'),
        mode: 'think',
        engine: 'claude',
        model: 'claude-sonnet',
        prompt: 'Say hello',
      },
    });
    assert.equal(sendRes.status, 201);
    const fastRunId = sendRes.json.runId;

    const sse1 = await openSse(port, {
      reqPath: `/api/runs/${fastRunId}/stream`,
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(sse1.res.statusCode, 200);
    assert.match(sse1.res.headers['content-type'], /text\/event-stream/);
    assert.equal(sse1.res.headers['x-accel-buffering'], 'no');
    const fullStreamText = await sse1.done;
    assert.match(fullStreamText, /event: thinking/);
    assert.match(fullStreamText, /event: tool/);
    assert.match(fullStreamText, /Hello /);
    assert.match(fullStreamText, /Derek!/);
    assert.match(fullStreamText, /event: done/);

    // Replay from Last-Event-ID: 4 -> skips earlier events (init=1, thinking=2, tool=3, delta1=4)
    const sseReplay = await openSse(port, {
      reqPath: `/api/runs/${fastRunId}/stream`,
      headers: { Host: `127.0.0.1:${port}`, 'Last-Event-ID': '4' },
    });
    const replayText = await sseReplay.done;
    assert.ok(!replayText.includes('event: thinking'), 'must not replay events <= Last-Event-ID');
    assert.match(replayText, /Derek!/);
    assert.match(replayText, /event: done/);

    // 8. Long-running turn: heartbeat `: ping` + running indicator in /api/sessions + real stop()
    const holdRes = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/chat/send',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: {
        cwd: path.join(rootDir, 'example-app'),
        mode: 'build',
        engine: 'claude',
        prompt: 'HOLD_FOR_STOP please',
      },
    });
    assert.equal(holdRes.status, 201);
    const holdRunId = holdRes.json.runId;

    const holdSse = await openSse(port, {
      reqPath: `/api/runs/${holdRunId}/stream`,
      headers: { Host: `127.0.0.1:${port}` },
    });

    // Wait briefly for initial event + at least one `: ping` heartbeat
    await new Promise((r) => setTimeout(r, 150));

    const liveSessions = await httpRequest(port, {
      reqPath: `/api/sessions?cwd=${encodeURIComponent(path.join(rootDir, 'example-app'))}`,
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(liveSessions.status, 200);
    assert.ok(liveSessions.json.sessions.some((s) => s.running === true && s.runId === holdRunId));

    const stopRes = await httpRequest(port, {
      method: 'POST',
      reqPath: `/api/runs/${holdRunId}/stop`,
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
    });
    assert.equal(stopRes.status, 200);
    assert.equal(stopRes.json.stopped, true);
    assert.equal(stopCalledCount, 1);

    const holdStreamOutput = await holdSse.done;
    assert.match(holdStreamOutput, /: ping/, 'SSE stream must emit heartbeat comments');
    assert.match(holdStreamOutput, /event: done/);
    assert.match(holdStreamOutput, /"stopped":true/);

    // 9. Session messages endpoint
    const msgRes = await httpRequest(port, {
      reqPath: `/api/sessions/claude/sess-1?cwd=${encodeURIComponent(path.join(rootDir, 'example-app'))}`,
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(msgRes.status, 200);
    assert.equal(msgRes.json.messages.length, 2);

    // 10. Revoke device from Mac -> phone cookie immediately returns 401
    const devicesRes = await httpRequest(port, {
      reqPath: '/api/devices',
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(devicesRes.status, 200);
    assert.equal(devicesRes.json.devices.length, 1);
    const devId = devicesRes.json.devices[0].id;

    const revokeRes = await httpRequest(port, {
      method: 'DELETE',
      reqPath: `/api/devices/${devId}`,
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
    });
    assert.equal(revokeRes.status, 200);

    const phoneAfterRevoke = await httpRequest(port, {
      reqPath: '/api/bootstrap',
      headers: {
        Host: 'wand.example.com',
        'CF-Connecting-IP': '203.0.113.5',
        Cookie: deviceCookiePair,
      },
    });
    assert.equal(phoneAfterRevoke.status, 401);

    // 11. Static PWA files & traversal protection
    const indexRes = await httpRequest(port, {
      reqPath: '/',
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(indexRes.status, 200);
    assert.match(indexRes.headers['content-type'], /text\/html/);
    assert.match(indexRes.text, /manifest\.webmanifest/);
    assert.match(indexRes.text, /id="quickNewRoomBtn"[\s\S]*?>New Room<\/span>/);
    assert.ok(!indexRes.text.includes('mode-seg-btn'), 'fake Chat/Code mode toggle should be removed');

    const swRes = await httpRequest(port, {
      reqPath: '/sw.js',
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(swRes.status, 200);
    assert.match(swRes.headers['content-type'], /javascript/);

    const traversalRes = await httpRequest(port, {
      reqPath: '/../server/auth.mjs',
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(traversalRes.status, 404);
  } finally {
    await app.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('HTTP server: mid-turn steer, end-of-turn queue, cancel/promote, and auto-drain on done', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'think-steer-dev-'));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'think-steer-state-'));
  fs.mkdirSync(path.join(rootDir, 'example-app'));

  const steeredCalls = [];
  const startedPrompts = [];
  let finishTurn1 = null;
  let turnNum = 0;

  const mockEngine = {
    id: 'mock',
    label: 'Mock',
    async getStatus() {
      return { id: 'mock', label: 'Mock', ok: true, authMode: 'ready', detail: 'ok', models: [{ id: 'm1', label: 'M1' }] };
    },
    async listSessions() {
      return [];
    },
    async getSessionMessages() {
      return [];
    },
    startTurn({ prompt, sessionId, onEvent }) {
      turnNum += 1;
      const myTurn = turnNum;
      const sid = sessionId || 'sess-steer-1';
      startedPrompts.push({ myTurn, prompt, sid });
      let resolveDone;
      const done = new Promise((resolve) => {
        resolveDone = resolve;
      });
      setTimeout(() => {
        onEvent({ type: 'init', sessionId: sid });
        onEvent({ type: 'delta', text: `turn${myTurn}:` });
      }, 15);
      if (myTurn === 1) {
        finishTurn1 = () => {
          onEvent({ type: 'done', sessionId: sid, text: 'turn1:done' });
          resolveDone({ sessionId: sid, text: 'turn1:done' });
        };
      } else {
        setTimeout(() => {
          onEvent({ type: 'done', sessionId: sid, text: `turn${myTurn}:done` });
          resolveDone({ sessionId: sid, text: `turn${myTurn}:done` });
        }, 40);
      }
      return {
        runId: `eng-run-${myTurn}`,
        sessionId: sid,
        async steer(text) {
          steeredCalls.push(text);
          return { ok: true, mode: 'steer' };
        },
        async stop() {
          resolveDone({ sessionId: sid, stopped: true });
        },
        done,
      };
    },
  };

  const app = createThinkServer({
    engines: [mockEngine],
    presets: { think: { id: 'think', label: 'Chat', engines: ['mock'] } },
    rootDir,
    stateDir,
    port: 0,
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;

  try {
    const startRes = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/chat/send',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: { cwd: path.join(rootDir, 'example-app'), mode: 'think', engine: 'mock', prompt: 'first prompt' },
    });
    assert.equal(startRes.status, 201);
    const run1Id = startRes.json.runId;

    // 1. Mid-turn steer (primary default)
    const steerRes = await httpRequest(port, {
      method: 'POST',
      reqPath: `/api/runs/${run1Id}/steer`,
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: { prompt: 'adjust course mid-turn' },
    });
    assert.equal(steerRes.status, 200);
    assert.equal(steerRes.json.delivery, 'steer');
    assert.deepEqual(steeredCalls, ['adjust course mid-turn']);

    // 2. End-of-turn queue (secondary option) + cancel + promote
    const q1 = await httpRequest(port, {
      method: 'POST',
      reqPath: `/api/runs/${run1Id}/queue`,
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: { prompt: 'drop me' },
    });
    const q2 = await httpRequest(port, {
      method: 'POST',
      reqPath: `/api/runs/${run1Id}/queue`,
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: { prompt: 'run after turn completes' },
    });
    assert.equal(q2.json.queue.length, 2);

    const delRes = await httpRequest(port, {
      method: 'DELETE',
      reqPath: `/api/runs/${run1Id}/queue/${q1.json.item.id}`,
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.queue.length, 1);

    // 3. Finish turn 1 -> queued item auto-starts as turn 2 on the same session!
    await new Promise((r) => setTimeout(r, 40));
    finishTurn1();
    await new Promise((r) => setTimeout(r, 120));

    assert.equal(startedPrompts.length, 2);
    assert.equal(startedPrompts[1].prompt, 'run after turn completes');
    assert.equal(startedPrompts[1].sid, 'sess-steer-1');
  } finally {
    await app.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('HTTP server: attachments upload/download/fail-closed + attachment-only send + crash-proof drafts', async () => {
  const rootDir = makeTempDir('think-att-root-');
  const stateDir = makeTempDir('think-att-state-');
  fs.mkdirSync(path.join(rootDir, 'example-app'));

  const receivedTurns = [];
  const mockEngine = {
    id: 'mock',
    label: 'Mock',
    async getStatus() {
      return { id: 'mock', label: 'Mock', ok: true, authMode: 'ready', detail: 'ok', models: [] };
    },
    async listSessions() {
      return [];
    },
    async getSessionMessages() {
      return [];
    },
    startTurn({ prompt, attachments, onEvent }) {
      receivedTurns.push({ prompt, attachments });
      const done = new Promise((resolve) => {
        setTimeout(() => {
          onEvent({ type: 'init', sessionId: 'sess-att-1' });
          onEvent({ type: 'delta', text: 'Saw your photo!' });
          onEvent({ type: 'done', sessionId: 'sess-att-1', text: 'Saw your photo!' });
          resolve({ sessionId: 'sess-att-1', text: 'Saw your photo!' });
        }, 20);
      });
      return { runId: 'mock-att-run', stop: async () => {}, done };
    },
  };

  const app = createThinkServer({
    engines: [mockEngine],
    presets: { think: { id: 'think', label: 'Chat', engines: ['mock'] } },
    rootDir,
    stateDir,
    publicUrl: 'https://wand.example.com',
    port: 0,
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;

  try {
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );

    // 1. Remote unauthenticated attachment upload -> 401
    const unauthUpload = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/attachments',
          method: 'POST',
          headers: {
            Host: 'wand.example.com',
            'CF-Connecting-IP': '203.0.113.5',
            Origin: 'https://wand.example.com',
            'Content-Type': 'image/png',
            'X-Attachment-Name': 'secret.png',
            'Content-Length': pngBytes.length,
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        },
      );
      req.on('error', reject);
      req.end(pngBytes);
    });
    assert.equal(unauthUpload, 401);

    // 2. Local authenticated raw binary upload -> 201
    const uploadRes = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/attachments',
          method: 'POST',
          headers: {
            Host: `127.0.0.1:${port}`,
            Origin: `http://127.0.0.1:${port}`,
            'Content-Type': 'image/png',
            'X-Attachment-Name': encodeURIComponent('my photo.png'),
            'Content-Length': pngBytes.length,
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () =>
            resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }),
          );
        },
      );
      req.on('error', reject);
      req.end(pngBytes);
    });
    assert.equal(uploadRes.status, 201);
    assert.equal(uploadRes.json.ok, true);
    assert.equal(uploadRes.json.attachment.isImage, true);
    assert.equal(uploadRes.json.attachment.name, 'my photo.png');
    const attId = uploadRes.json.attachment.id;

    // 3. Download attachment returns exact bytes (and remote without cookie fails 401)
    const remoteGet = await httpRequest(port, {
      reqPath: `/api/attachments/${attId}`,
      headers: { Host: 'wand.example.com', 'CF-Connecting-IP': '203.0.113.5' },
    });
    assert.equal(remoteGet.status, 401);

    const localGet = await new Promise((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port, path: `/api/attachments/${attId}`, method: 'GET' },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, buf: Buffer.concat(chunks), headers: res.headers }));
        },
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(localGet.status, 200);
    assert.equal(localGet.headers['content-type'], 'image/png');
    assert.equal(Buffer.compare(localGet.buf, pngBytes), 0);

    // 4. Send message with ONLY an attachment (empty text) -> 201 and forwarded to engine
    const sendRes = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/chat/send',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: {
        cwd: path.join(rootDir, 'example-app'),
        mode: 'think',
        engine: 'mock',
        prompt: '',
        attachmentIds: [attId],
      },
    });
    assert.equal(sendRes.status, 201);
    assert.equal(receivedTurns.length, 1);
    assert.equal(receivedTurns[0].attachments.length, 1);
    assert.equal(receivedTurns[0].attachments[0].id, attId);
    assert.ok(fs.existsSync(receivedTurns[0].attachments[0].path));

    // 5. Crash-proof per-chat drafts: save, reject stale timestamp, survive daemon restart, delete
    const put1 = await httpRequest(port, {
      method: 'PUT',
      reqPath: '/api/drafts',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: {
        key: 'session:mock:chat-a',
        text: 'Long dictated thought for Chat A',
        attachments: [uploadRes.json.attachment],
        updatedAt: 2000,
      },
    });
    assert.equal(put1.status, 200);
    assert.equal(put1.json.ok, true);

    // Stale older write (updatedAt: 1000) MUST NOT overwrite newer draft (updatedAt: 2000)
    const putStale = await httpRequest(port, {
      method: 'PUT',
      reqPath: '/api/drafts',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: {
        key: 'session:mock:chat-a',
        text: 'Older stale text',
        attachments: [],
        updatedAt: 1000,
      },
    });
    assert.equal(putStale.status, 200);
    assert.equal(putStale.json.ignoredStale, true);

    // POST /api/drafts (sendBeacon style) for Chat B
    const beaconB = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/drafts',
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
        'Content-Type': 'text/plain;charset=UTF-8',
      },
      body: { key: 'session:mock:chat-b', text: 'Separate draft for Chat B', updatedAt: 3000 },
    });
    assert.equal(beaconB.status, 200);

    // Bootstrap returns both isolated drafts
    const bootRes = await httpRequest(port, {
      reqPath: '/api/bootstrap',
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(bootRes.status, 200);
    assert.equal(bootRes.json.drafts['session:mock:chat-a'].text, 'Long dictated thought for Chat A');
    assert.equal(bootRes.json.drafts['session:mock:chat-a'].attachments.length, 1);
    assert.equal(bootRes.json.drafts['session:mock:chat-b'].text, 'Separate draft for Chat B');

    // Restart server from same stateDir -> drafts survive completely intact!
    await app.close();
    const app2 = createThinkServer({
      engines: [mockEngine],
      presets: { think: { id: 'think', label: 'Chat', engines: ['mock'] } },
      rootDir,
      stateDir,
      port: 0,
    });
    await new Promise((resolve) => app2.server.listen(0, '127.0.0.1', resolve));
    const port2 = app2.server.address().port;
    try {
      const afterRestart = await httpRequest(port2, {
        reqPath: '/api/drafts',
        headers: { Host: `127.0.0.1:${port2}` },
      });
      assert.equal(afterRestart.status, 200);
      assert.equal(afterRestart.json.drafts['session:mock:chat-a'].text, 'Long dictated thought for Chat A');
      assert.equal(afterRestart.json.drafts['session:mock:chat-b'].text, 'Separate draft for Chat B');

      const delDraft = await httpRequest(port2, {
        method: 'DELETE',
        reqPath: `/api/drafts/${encodeURIComponent('session:mock:chat-a')}`,
        headers: { Host: `127.0.0.1:${port2}`, Origin: `http://127.0.0.1:${port2}` },
      });
      assert.equal(delDraft.status, 200);
      assert.equal(delDraft.json.deleted, true);
    } finally {
      await app2.close();
    }
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('HTTP server: Antigravity Desktop session is strictly read-only unless forkFromDesktop is set', async () => {
  const rootDir = makeTempDir('think-ro-root-');
  const stateDir = makeTempDir('think-ro-state-');
  fs.mkdirSync(path.join(rootDir, 'example-app'));

  let startCalls = 0;
  const mockAgyEngine = {
    id: 'antigravity',
    label: 'Antigravity',
    async getStatus() {
      return { id: 'antigravity', label: 'Antigravity', ok: true, authMode: 'google-oauth', detail: 'ok', models: [] };
    },
    async listSessions() {
      return [];
    },
    async getSessionMessages() {
      return [];
    },
    startTurn({ options, onEvent }) {
      startCalls += 1;
      const done = new Promise((resolve) => {
        setTimeout(() => {
          onEvent({ type: 'init', sessionId: 'cli-fork-1' });
          onEvent({ type: 'done', sessionId: 'cli-fork-1', text: `forked=${Boolean(options?.forkFromDesktop)}` });
          resolve({ sessionId: 'cli-fork-1', text: `forked=${Boolean(options?.forkFromDesktop)}` });
        }, 15);
      });
      return { runId: 'agy-fork-run', stop: async () => {}, done };
    },
  };

  const app = createThinkServer({
    engines: [mockAgyEngine],
    presets: { think: { id: 'think', label: 'Chat', engines: ['antigravity'] } },
    rootDir,
    stateDir,
    port: 0,
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;

  try {
    // 1. Sending to a non-CLI (Desktop) session ID without forkFromDesktop -> 409 and engine NOT called
    const blocked = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/chat/send',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: {
        cwd: path.join(rootDir, 'example-app'),
        mode: 'think',
        engine: 'antigravity',
        sessionId: 'desktop-only-nonexistent-cli-id',
        prompt: 'hello',
      },
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.json.readOnlyDesktop, true);
    assert.equal(startCalls, 0);

    // 2. Sending with explicit options.forkFromDesktop: true -> 201 and engine called cleanly
    const forked = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/chat/send',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: {
        cwd: path.join(rootDir, 'example-app'),
        mode: 'think',
        engine: 'antigravity',
        sessionId: 'desktop-only-nonexistent-cli-id',
        prompt: 'branch this',
        options: { forkFromDesktop: true },
      },
    });
    assert.equal(forked.status, 201);
    assert.equal(startCalls, 1);
  } finally {
    await app.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('HTTP server: atomic content-hashed shell assets, private no-store anti-skew headers, and out-of-bar file input', async () => {
  const rootDir = makeFakeDeveloperRoot();
  const stateDir = makeTempDir('think-shell-ver-');
  const app = createThinkServer({
    engines: [],
    presets: { think: { id: 'think', label: 'Chat', engines: [] } },
    rootDir,
    stateDir,
    port: 0,
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;

  try {
    const health = await httpRequest(port, { reqPath: '/api/health' });
    assert.equal(health.status, 200);
    assert.match(health.json.buildHash, /^[a-f0-9]{12}$/);

    const indexRes = await httpRequest(port, { reqPath: '/' });
    assert.equal(indexRes.status, 200);
    assert.equal(indexRes.headers['cache-control'], 'private, no-store, max-age=0');
    assert.ok(indexRes.text.includes(`<meta name="think-build" content="${health.json.buildHash}">`));
    assert.match(indexRes.text, /href="\/styles\.css\?v=[a-f0-9]{10}"/);
    assert.match(indexRes.text, /src="\/app\.js\?v=[a-f0-9]{10}"/);

    // Verify native <input id="attachInput"> lives outside .composer-bar so it can never shift or appear in the button row
    const composerBarChunk = indexRes.text.slice(
      indexRes.text.indexOf('<div class="composer-bar">'),
      indexRes.text.indexOf('</form>'),
    );
    assert.ok(!composerBarChunk.includes('attachInput'), 'attachInput must not be inside .composer-bar');
    assert.ok(indexRes.text.includes('id="attachInput"'));

    const cssRes = await httpRequest(port, { reqPath: '/styles.css' });
    assert.equal(cssRes.status, 200);
    assert.equal(cssRes.headers['cache-control'], 'private, no-store, max-age=0');

    const appJsRes = await httpRequest(port, { reqPath: '/app.js' });
    assert.equal(appJsRes.status, 200);
    assert.equal(appJsRes.headers['cache-control'], 'private, no-store, max-age=0');
    assert.match(appJsRes.text, /from '\.\/think-client\.js\?v=[a-f0-9]{10}'/);

    const taps = appJsRes.text.match(/from '\.(\/taps\.js\?v=[a-f0-9]{10})'/)?.[1];
    assert.ok(taps);
    assert.match((await httpRequest(port, { reqPath: taps })).text, /function installTaps/);

    const clientJsRes = await httpRequest(port, { reqPath: '/think-client.js' });
    assert.equal(clientJsRes.status, 200);
    assert.equal(clientJsRes.headers['cache-control'], 'private, no-store, max-age=0');
    assert.match(clientJsRes.text, /from '\.\/voice\.js\?v=[a-f0-9]{10}'/);

    const swRes = await httpRequest(port, { reqPath: '/sw.js' });
    assert.equal(swRes.status, 200);
    assert.equal(swRes.headers['cache-control'], 'private, no-store, max-age=0');
    assert.ok(swRes.text.includes(`think-shell-${health.json.buildHash}`));
    assert.ok(swRes.text.includes(taps));
    assert.match(swRes.text, /\/styles\.css\?v=[a-f0-9]{10}/);
    assert.match(swRes.text, /\/think-client\.js\?v=[a-f0-9]{10}/);

    // Verify spike traversal protection and live blank-canvas spike routes
    const trav = await httpRequest(port, { reqPath: '/spikes/../server/app.mjs' });
    assert.ok(trav.status === 403 || trav.status === 404);

    const exploreRes = await httpRequest(port, { reqPath: '/explore' });
    assert.equal(exploreRes.status, 200);
    assert.equal(exploreRes.headers['cache-control'], 'private, no-store, max-age=0');

    for (const n of [1, 2, 3]) {
      const sp = await httpRequest(port, { reqPath: `/s/${n}` });
      assert.equal(sp.status, 200);
      assert.equal(sp.headers['cache-control'], 'private, no-store, max-age=0');
      assert.match(sp.text, new RegExp(`href="/spikes/s${n}/styles\\.css\\?v=[a-f0-9]{10}"`));
      assert.match(sp.text, new RegExp(`src="/spikes/s${n}/app\\.js\\?v=[a-f0-9]{10}"`));
    }

    // Optional preview screenshots can contain room titles. Even absent files require authentication.
    const remotePrev = await httpRequest(port, {
      reqPath: '/spikes/previews/s1-thread.png',
      headers: { Host: 'wand.example.com', 'CF-Connecting-IP': '203.0.113.5' },
    });
    assert.equal(remotePrev.status, 401);
    const localPrev = await httpRequest(port, { reqPath: '/spikes/previews/s1-thread.png' });
    assert.equal(localPrev.status, 404);

    for (const reqPath of ['/poetical', '/poetical/', '/poetical/index.html', '/poetical/app.js',
      '/poetical/reading.js', '/poetical/styles.css', '/poetical/icon.svg', '/poetical/manifest.webmanifest']) {
      const remote = await httpRequest(port, {
        reqPath, headers: { Host: 'wand.example.com', 'CF-Connecting-IP': '203.0.113.5' },
      });
      assert.equal(remote.status, 401, reqPath);
      const local = await httpRequest(port, { reqPath });
      assert.match(local.headers['cache-control'], /no-store/);
      if (reqPath === '/poetical') {
        assert.equal(local.status, 307);
        assert.equal(local.headers.location, '/poetical/');
      } else {
        assert.equal(local.status, 200, reqPath);
        assert.ok(local.text.length);
      }
    }
    assert.equal((await httpRequest(port, { reqPath: '/poetical/.env' })).status, 404);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('HTTP server: swipe-to-archive persistence, fail-closed auth, native engine hook, restart durability, and send auto-unarchive', async () => {
  const rootDir = makeFakeDeveloperRoot();
  const stateDir = makeTempDir('think-archive-');
  const nativeArchiveCalls = [];

  const makeMockEngine = () => ({
    id: 'mock',
    label: 'Mock Engine',
    async getStatus() {
      return { id: 'mock', label: 'Mock Engine', ok: true, authMode: 'ready', models: [] };
    },
    async listSessions() {
      return [
        {
          id: 'sess-alpha',
          engine: 'mock',
          title: 'Alpha planning room',
          cwd: rootDir,
          updatedAt: '2026-12-23T12:00:00.000Z',
          running: false,
        },
        {
          id: 'sess-beta',
          engine: 'mock',
          title: 'Beta live room',
          cwd: rootDir,
          updatedAt: '2026-12-23T13:00:00.000Z',
          running: true,
        },
      ];
    },
    async getSessionMessages() {
      return [];
    },
    async setArchived(sessionId, archived) {
      nativeArchiveCalls.push({ sessionId, archived });
      return { ok: true };
    },
    startTurn({ sessionId, onEvent }) {
      const resolvedId = sessionId || 'sess-new';
      const done = Promise.resolve().then(() => {
        onEvent({ type: 'delta', text: 'Back online' });
        onEvent({ type: 'done', sessionId: resolvedId, text: 'Back online' });
        return { sessionId: resolvedId, text: 'Back online' };
      });
      return { runId: 'run-unarch', stop: async () => {}, done };
    },
  });

  const presets = { think: { id: 'think', label: 'Chat', engines: ['mock'], defaultEngine: 'mock' } };
  let app = createThinkServer({
    engines: [makeMockEngine()],
    presets,
    rootDir,
    stateDir,
    port: 0,
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  let port = app.server.address().port;

  try {
    // 1. Remote fail-closed 401 on archive endpoints
    const remoteHeaders = { Host: 'wand.example.com', 'CF-Connecting-IP': '203.0.113.9' };
    const rList = await httpRequest(port, { reqPath: '/api/archives', headers: remoteHeaders });
    assert.equal(rList.status, 401);
    const rArch = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/sessions/mock/sess-alpha/archive',
      headers: { ...remoteHeaders, Origin: 'https://wand.example.com' },
      body: { title: 'Alpha' },
    });
    assert.equal(rArch.status, 401);

    // 2. Cross-origin 403 on mutating archive endpoint
    const badOrigin = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/sessions/mock/sess-alpha/archive',
      headers: { Origin: 'https://evil.example' },
      body: { title: 'Alpha' },
    });
    assert.equal(badOrigin.status, 403);

    // 3. Unknown engine -> 404
    const unknownEng = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/sessions/nope/sess-alpha/archive',
      body: {},
    });
    assert.equal(unknownEng.status, 404);

    // 4. Archive both an idle and a running room (non-destructive)
    const arch1 = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/sessions/mock/sess-alpha/archive',
      body: { title: 'Alpha planning room', cwd: rootDir },
    });
    assert.equal(arch1.status, 200);
    assert.equal(arch1.json.ok, true);
    assert.equal(arch1.json.archivedCount, 1);
    assert.equal(arch1.json.nativeSynced, true);

    const arch2 = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/sessions/mock/sess-beta/archive',
      body: { title: 'Beta live room', cwd: rootDir },
    });
    assert.equal(arch2.status, 200);
    assert.equal(arch2.json.archivedCount, 2);
    assert.deepEqual(nativeArchiveCalls, [
      { sessionId: 'sess-alpha', archived: true },
      { sessionId: 'sess-beta', archived: true },
    ]);

    // 5. GET /api/sessions hides both from sessions AND activeSessions, reports archivedCount
    const sessRes = await httpRequest(port, { reqPath: '/api/sessions?includeActive=1' });
    assert.equal(sessRes.status, 200);
    assert.equal(sessRes.json.sessions.length, 0);
    assert.equal(sessRes.json.activeSessions.length, 0);
    assert.equal(sessRes.json.archivedCount, 2);

    // 6. GET /api/bootstrap reports archivedCount
    const bootRes = await httpRequest(port, { reqPath: '/api/bootstrap' });
    assert.equal(bootRes.status, 200);
    assert.equal(bootRes.json.archivedCount, 2);

    // 7. Persistence across server restart
    await app.close();
    app = createThinkServer({
      engines: [makeMockEngine()],
      presets,
      rootDir,
      stateDir,
      port: 0,
    });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    port = app.server.address().port;

    const listRes = await httpRequest(port, { reqPath: '/api/archives' });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.count, 2);
    assert.equal(listRes.json.archived.length, 2);

    const afterRestartSess = await httpRequest(port, { reqPath: '/api/sessions?includeActive=1' });
    assert.equal(afterRestartSess.json.sessions.length, 0);
    assert.equal(afterRestartSess.json.archivedCount, 2);

    // 8. Unarchive sess-alpha restores it and calls native setArchived(false)
    const unarch = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/sessions/mock/sess-alpha/unarchive',
      body: {},
    });
    assert.equal(unarch.status, 200);
    assert.equal(unarch.json.unarchived, true);
    assert.equal(unarch.json.archivedCount, 1);
    assert.equal(unarch.json.nativeSynced, true);

    const afterUnarchSess = await httpRequest(port, { reqPath: '/api/sessions?includeActive=1' });
    assert.deepEqual(
      afterUnarchSess.json.sessions.map((s) => s.id),
      ['sess-alpha'],
    );
    assert.equal(afterUnarchSess.json.archivedCount, 1);

    // 9. Sending a new message into archived sess-beta automatically unarchives it
    const sendRes = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/chat/send',
      body: {
        cwd: rootDir,
        mode: 'think',
        engine: 'mock',
        sessionId: 'sess-beta',
        prompt: 'Revive this room',
      },
    });
    assert.equal(sendRes.status, 201);

    const afterRevive = await httpRequest(port, { reqPath: '/api/archives' });
    assert.equal(afterRevive.status, 200);
    assert.equal(afterRevive.json.count, 0);
    assert.ok(nativeArchiveCalls.some((c) => c.sessionId === 'sess-beta' && c.archived === false));
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('HTTP server: foreground resume run status API, activeRun prompt/lastSeq metadata, and shell CSS/SW resilience', async () => {
  const rootDir = makeFakeDeveloperRoot();
  const stateDir = makeTempDir('think-resume-');
  let finishTurn1 = null;
  let turnCount = 0;

  const mockEngine = {
    id: 'mock',
    label: 'Mock Engine',
    async getStatus() {
      return { id: 'mock', label: 'Mock Engine', ok: true, authMode: 'ready', models: [] };
    },
    async listSessions() {
      return [
        {
          id: 'sess-resume-1',
          engine: 'mock',
          title: 'Resume test room',
          cwd: rootDir,
          updatedAt: new Date().toISOString(),
          running: true,
        },
      ];
    },
    async getSessionMessages() {
      return [
        { role: 'user', text: 'First prompt for resume test' },
        { role: 'assistant', text: '', thinking: 'Thinking on disk already...' },
      ];
    },
    startTurn({ sessionId, prompt, onEvent }) {
      turnCount += 1;
      const myTurn = turnCount;
      const sid = sessionId || 'sess-resume-1';
      let resolveDone;
      const done = new Promise((r) => {
        resolveDone = r;
      });
      setTimeout(() => {
        onEvent({ type: 'init', sessionId: sid });
        onEvent({ type: 'thinking', text: `Thinking for turn ${myTurn}` });
        onEvent({ type: 'delta', text: `Partial reply ${myTurn}` });
        if (myTurn === 1) {
          finishTurn1 = () => {
            onEvent({ type: 'done', sessionId: sid, text: 'Partial reply 1' });
            resolveDone({ sessionId: sid, text: 'Partial reply 1' });
          };
        } else {
          setTimeout(() => {
            onEvent({ type: 'done', sessionId: sid, text: `Partial reply ${myTurn}` });
            resolveDone({ sessionId: sid, text: `Partial reply ${myTurn}` });
          }, 40);
        }
      }, 15);
      return { runId: `eng-run-${myTurn}`, stop: async () => {}, done };
    },
  };

  const app = createThinkServer({
    engines: [mockEngine],
    presets: { think: { id: 'think', label: 'Chat', engines: ['mock'], defaultEngine: 'mock' } },
    rootDir,
    stateDir,
    port: 0,
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;

  try {
    // 1. Critical inline CSS in index.html prevents unstyled raw DOM dump if external CSS fails
    const indexRes = await httpRequest(port, { reqPath: '/' });
    assert.equal(indexRes.status, 200);
    assert.ok(indexRes.text.includes('id="critical-shell-css"'));
    assert.ok(indexRes.text.includes('.hidden { display: none !important; }'));

    // 2. Service Worker guards against 5xx/non-CSS responses and falls back by pathname
    const swRes = await httpRequest(port, { reqPath: '/sw.js' });
    assert.equal(swRes.status, 200);
    assert.ok(swRes.text.includes('isValidShellResponse'));
    assert.ok(swRes.text.includes('ignoreSearch: true'));

    // 3. Remote fail-closed 401 on GET /api/runs/:runId
    const remoteRun = await httpRequest(port, {
      reqPath: '/api/runs/does-not-exist',
      headers: { Host: 'wand.example.com', 'CF-Connecting-IP': '203.0.113.10' },
    });
    assert.equal(remoteRun.status, 401);

    // 4. Local 404 for unknown run
    const missingRun = await httpRequest(port, { reqPath: '/api/runs/does-not-exist' });
    assert.equal(missingRun.status, 404);

    // 5. Start turn 1 and queue turn 2 while turn 1 is still active
    const send1 = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/chat/send',
      body: {
        cwd: rootDir,
        mode: 'think',
        engine: 'mock',
        sessionId: 'sess-resume-1',
        prompt: 'First prompt for resume test',
      },
    });
    assert.equal(send1.status, 201);
    const run1Id = send1.json.runId;

    await new Promise((r) => setTimeout(r, 60));

    // Queue follow-up
    const qRes = await httpRequest(port, {
      method: 'POST',
      reqPath: `/api/runs/${encodeURIComponent(run1Id)}/queue`,
      body: { prompt: 'Second queued prompt' },
    });
    assert.equal(qRes.status, 200);

    // GET /api/sessions/:engine/:id includes authoritative activeRun with prompt + lastSeq + queue
    const sessRes = await httpRequest(port, { reqPath: '/api/sessions/mock/sess-resume-1' });
    assert.equal(sessRes.status, 200);
    assert.equal(sessRes.json.activeRun?.runId, run1Id);
    assert.equal(sessRes.json.activeRun?.prompt, 'First prompt for resume test');
    assert.ok(sessRes.json.activeRun?.lastSeq >= 3);
    assert.equal(sessRes.json.activeRun?.queue?.length, 1);

    // GET /api/runs/:runId returns running status and lastSeq
    const runInfo1 = await httpRequest(port, { reqPath: `/api/runs/${encodeURIComponent(run1Id)}` });
    assert.equal(runInfo1.status, 200);
    assert.equal(runInfo1.json.run.status, 'running');
    assert.equal(runInfo1.json.run.prompt, 'First prompt for resume test');
    assert.ok(runInfo1.json.run.lastSeq >= 3);

    // Finish turn 1 -> verify run1 records nextRunId pointing to turn 2!
    assert.equal(typeof finishTurn1, 'function');
    finishTurn1();
    await new Promise((r) => setTimeout(r, 120));

    const runInfoAfter = await httpRequest(port, { reqPath: `/api/runs/${encodeURIComponent(run1Id)}` });
    assert.equal(runInfoAfter.status, 200);
    assert.equal(runInfoAfter.json.run.status, 'done');
    assert.ok(runInfoAfter.json.run.nextRunId && runInfoAfter.json.run.nextRunId !== run1Id);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('HTTP server: native iOS Bearer token pairing, fail-closed Bearer auth, and APNs/Live Activity registration', async () => {
  const rootDir = makeFakeDeveloperRoot();
  const stateDir = makeTempDir('think-ios-auth-');
  const app = createThinkServer({
    engines: [],
    presets: { think: { id: 'think', label: 'Chat', engines: [] } },
    rootDir,
    stateDir,
    publicUrl: 'https://wand.example.com',
    port: 0,
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;

  try {
    // 1. Create pairing link locally
    const pairCreate = await httpRequest(port, { method: 'POST', reqPath: '/api/pair/create' });
    assert.equal(pairCreate.status, 200);
    const token = pairCreate.json.url.split('#')[1];
    assert.ok(token && token.length >= 20);

    // 2. Redeem from iOS native client (remote via Cloudflare headers + Origin + returnToken: true)
    const remoteBase = {
      Host: 'wand.example.com',
      'CF-Connecting-IP': '203.0.113.42',
      Origin: 'https://wand.example.com',
    };
    const redeem = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/pair/redeem',
      headers: remoteBase,
      body: { token, deviceName: 'Derek iPhone 15 Pro', returnToken: true },
    });
    assert.equal(redeem.status, 200);
    assert.equal(redeem.json.ok, true);
    assert.ok(typeof redeem.json.deviceToken === 'string' && redeem.json.deviceToken.length >= 20);
    const bearer = redeem.json.deviceToken;

    // 3. Invalid Bearer token fails closed (401)
    const badBearer = await httpRequest(port, {
      reqPath: '/api/bootstrap',
      headers: { ...remoteBase, Authorization: 'Bearer invalid-token-1234567890' },
    });
    assert.equal(badBearer.status, 401);

    // 4. Valid Bearer token authenticates cleanly across bootstrap and push registration
    const goodBoot = await httpRequest(port, {
      reqPath: '/api/bootstrap',
      headers: { ...remoteBase, Authorization: `Bearer ${bearer}` },
    });
    assert.equal(goodBoot.status, 200);
    assert.equal(goodBoot.json.auth.device.name, 'Derek iPhone 15 Pro');

    // 5. Register APNs device token + Live Activity push token
    const regPush = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/push/register',
      headers: { ...remoteBase, Authorization: `Bearer ${bearer}` },
      body: {
        deviceToken: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
        environment: 'development',
        bundleId: 'com.example.think',
      },
    });
    assert.equal(regPush.status, 200);
    assert.equal(regPush.json.ok, true);

    const regAct = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/push/activity',
      headers: { ...remoteBase, Authorization: `Bearer ${bearer}` },
      body: {
        runId: 'run_live_1',
        sessionId: 'sess_1',
        engine: 'antigravity',
        pushToken: '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
      },
    });
    assert.equal(regAct.status, 200);
    assert.equal(regAct.json.ok, true);

    // 6. Unauthenticated remote push registration fails closed (401)
    const unauthPush = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/push/register',
      headers: remoteBase,
      body: { deviceToken: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' },
    });
    assert.equal(unauthPush.status, 401);

    // 7. Revoking the paired device immediately invalidates its Bearer token
    const revoke = await httpRequest(port, {
      method: 'DELETE',
      reqPath: `/api/devices/${encodeURIComponent(redeem.json.device.id)}`,
      headers: { ...remoteBase, Authorization: `Bearer ${bearer}` },
    });
    assert.equal(revoke.status, 200);

    const afterRevoke = await httpRequest(port, {
      reqPath: '/api/bootstrap',
      headers: { ...remoteBase, Authorization: `Bearer ${bearer}` },
    });
    assert.equal(afterRevoke.status, 401);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('authenticated /api/local/* serves PDFs/HTML across mounts with Range support and strict path guards', async () => {
  const rootDir = makeFakeDeveloperRoot();
  const brainDir = makeTempDir('think-brain-');
  const brainCliDir = makeTempDir('think-brain-cli-');
  const codexDir = makeTempDir('think-codex-');
  const outsideDir = makeTempDir('think-outside-');
  const stateDir = makeTempDir('think-state-');

  const pdfBytes = '%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n';
  fs.mkdirSync(path.join(rootDir, 'notebook', 'research'), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'notebook', 'research', 'report.pdf'), pdfBytes);
  fs.writeFileSync(path.join(rootDir, 'notebook', '.env'), 'SECRET=nope\n');
  fs.writeFileSync(path.join(rootDir, 'notebook', 'private.key'), 'KEY=nope\n');
  fs.writeFileSync(path.join(rootDir, 'notebook', '.git', 'config'), '[core]\n');
  fs.writeFileSync(path.join(outsideDir, 'escape.txt'), 'secret outside');
  fs.symlinkSync(
    path.join(outsideDir, 'escape.txt'),
    path.join(rootDir, 'notebook', 'escape-link.txt'),
  );
  fs.writeFileSync(path.join(brainDir, 'preview.html'), '<h1>Brain Preview</h1>');
  fs.writeFileSync(path.join(brainCliDir, 'cli-preview.html'), '<h1>CLI Brain</h1>');
  fs.writeFileSync(path.join(codexDir, 'chart.svg'), '<svg></svg>');

  const app = createThinkServer({
    engines: [],
    stateDir,
    rootDir,
    localMounts: {
      dev: rootDir,
      brain: brainDir,
      'brain-cli': brainCliDir,
      codex: codexDir,
    },
    publicUrl: 'https://wand.example.com',
    port: 0,
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;

  try {
    const remoteBase = {
      Host: 'wand.example.com',
      'CF-Connecting-IP': '203.0.113.55',
    };

    // 1. Fail closed when unauthenticated over remote tunnel
    const unauth = await httpRequest(port, {
      reqPath: '/api/local/dev/notebook/research/report.pdf',
      headers: remoteBase,
    });
    assert.equal(unauth.status, 401);

    // Pair once to obtain both PWA cookie and native iOS Bearer token
    const pair = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/pair/create',
      headers: { Host: `localhost:${port}`, Origin: `http://localhost:${port}` },
    });
    assert.equal(pair.status, 200);
    const token = pair.json.url.split('#')[1];
    assert.ok(token && token.length >= 20);
    const redeem = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/pair/redeem',
      headers: { ...remoteBase, Origin: 'https://wand.example.com' },
      body: { token, deviceName: 'iPhone 15 Pro', returnToken: true },
    });
    assert.equal(redeem.status, 200);
    const cookieHeader = redeem.headers['set-cookie']?.[0]?.split(';')[0] || '';
    const bearer = redeem.json.deviceToken;

    // 2. Cookie-authenticated PDF fetch returns inline PDF headers & SAMEORIGIN
    const pdfRes = await httpRequest(port, {
      reqPath: '/api/local/dev/notebook/research/report.pdf',
      headers: { ...remoteBase, Cookie: cookieHeader },
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers['content-type'], 'application/pdf');
    assert.equal(pdfRes.headers['accept-ranges'], 'bytes');
    assert.equal(pdfRes.headers['x-frame-options'], 'SAMEORIGIN');
    assert.match(pdfRes.headers['content-disposition'] || '', /^inline;/);
    assert.equal(pdfRes.text, pdfBytes);

    // 3. Bearer-authenticated Range request returns 206 Partial Content
    const rangeRes = await httpRequest(port, {
      reqPath: '/api/local/dev/notebook/research/report.pdf',
      headers: { ...remoteBase, Authorization: `Bearer ${bearer}`, Range: 'bytes=0-7' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers['content-range'], `bytes 0-7/${Buffer.byteLength(pdfBytes)}`);
    assert.equal(rangeRes.text, '%PDF-1.7');

    // 4. HEAD and remaining mounts (brain, brain-cli, codex)
    const headRes = await httpRequest(port, {
      method: 'HEAD',
      reqPath: '/api/local/brain/preview.html',
      headers: { ...remoteBase, Authorization: `Bearer ${bearer}` },
    });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(headRes.text, '');

    const cliRes = await httpRequest(port, {
      reqPath: '/api/local/brain-cli/cli-preview.html',
      headers: { ...remoteBase, Cookie: cookieHeader },
    });
    assert.equal(cliRes.status, 200);
    assert.equal(cliRes.text, '<h1>CLI Brain</h1>');

    const codexRes = await httpRequest(port, {
      reqPath: '/api/local/codex/chart.svg',
      headers: { ...remoteBase, Cookie: cookieHeader },
    });
    assert.equal(codexRes.status, 200);
    assert.equal(codexRes.headers['content-type'], 'image/svg+xml');

    // 5. Blocked secrets, .git, traversal, and escaping symlinks stay forbidden
    for (const badPath of [
      '/api/local/dev/notebook/.env',
      '/api/local/dev/notebook/private.key',
      '/api/local/dev/notebook/.git/config',
      '/api/local/dev/notebook/escape-link.txt',
      '/api/local/dev/notebook/%2e%2e/escape.txt',
    ]) {
      const blocked = await httpRequest(port, {
        reqPath: badPath,
        headers: { ...remoteBase, Cookie: cookieHeader },
      });
      assert.equal(blocked.status, 403, `Expected 403 for ${badPath}, got ${blocked.status}`);
    }
  } finally {
    await app.close().catch(() => {});
    for (const d of [rootDir, brainDir, brainCliDir, codexDir, outsideDir, stateDir]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
});

test('think-client rewrites localhost:4777, file://, and agent-embed URLs to /api/local/*', () => {
  assert.equal(
    rewriteLocalUrl('http://localhost:4777/dev/notebook/research/report.pdf#page=2'),
    '/api/local/dev/notebook/research/report.pdf#page=2',
  );
  assert.equal(
    rewriteLocalUrl('file:///Users/example/Developer/notebook/research/sample.json'),
    '/api/local/dev/notebook/research/sample.json',
  );
  assert.equal(
    rewriteLocalUrl('file:///Users/example/.gemini/antigravity/brain/abc/strip.html'),
    '/api/local/brain/abc/strip.html',
  );
  assert.equal(
    rewriteLocalUrl('file:///Users/example/.gemini/antigravity-cli/brain/xyz/strip.html'),
    '/api/local/brain-cli/xyz/strip.html',
  );

  const rendered = renderMarkdown(
    [
      '- Open in Chrome: http://localhost:4777/dev/notebook/research/report.pdf',
      '- Local file: [sample.json](file:///Users/example/Developer/notebook/research/sample.json)',
      '<agent-embed src="file:///Users/example/.gemini/antigravity/brain/abc/comp-preview-strip.html"></agent-embed>',
    ].join('\n'),
  );
  assert.match(rendered, /href="\/api\/local\/dev\/notebook\/research\/report\.pdf"/);
  assert.match(rendered, /href="\/api\/local\/dev\/notebook\/research\/sample\.json"/);
  assert.match(rendered, /class="embed-pill embed-pill-link" href="\/api\/local\/brain\/abc\/comp-preview-strip\.html"/);
});

test('session renaming overlays titles across sessions/detail/archives, syncs engines, enforces auth/Origin, and persists across restarts', async () => {
  const rootDir = makeFakeDeveloperRoot();
  const stateDir = makeTempDir('think-titles-state-');
  const titleSyncCalls = [];

  const mockEngine = {
    id: 'claude',
    label: 'Claude Mock',
    async getStatus() {
      return { id: 'claude', label: 'Claude Mock', ok: true, authMode: 'oauth', models: [] };
    },
    async listSessions() {
      return [
        {
          id: 'sess-rename-1',
          engine: 'claude',
          title: 'Original messy first prompt text',
          cwd: path.join(rootDir, 'notebook'),
          updatedAt: new Date().toISOString(),
          mode: 'think',
        },
      ];
    },
    async getSessionMessages() {
      return [{ role: 'user', text: 'Original messy first prompt text', ts: new Date().toISOString() }];
    },
    async setTitle(sessionId, title) {
      titleSyncCalls.push({ sessionId, title });
      return { ok: true };
    },
    async startRun() {
      throw new Error('unused');
    },
  };

  let app = createThinkServer({
    engines: [mockEngine],
    stateDir,
    rootDir,
    publicUrl: 'https://wand.example.com',
    port: 0,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  let port = app.server.address().port;

  try {
    const remoteBase = {
      Host: 'wand.example.com',
      'CF-Connecting-IP': '203.0.113.77',
    };

    // 1. Remote unauthenticated rename fails closed (401)
    const unauth = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/sessions/claude/sess-rename-1/title',
      headers: { ...remoteBase, Origin: 'https://wand.example.com' },
      body: { title: 'Blocked' },
    });
    assert.equal(unauth.status, 401);

    // 2. Cross-origin rename rejected (403)
    const badOrigin = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/sessions/claude/sess-rename-1/title',
      headers: { Host: `127.0.0.1:${port}`, Origin: 'https://evil.example' },
      body: { title: 'Blocked' },
    });
    assert.equal(badOrigin.status, 403);

    // 3. Unknown engine -> 404
    const badEngine = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/sessions/unknown/sess-rename-1/title',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: { title: 'Nope' },
    });
    assert.equal(badEngine.status, 404);

    // 4. Missing non-string title -> 400
    const badBody = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/sessions/claude/sess-rename-1/title',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: { title: 1234 },
    });
    assert.equal(badBody.status, 400);

    // 5. Valid POST rename cleans whitespace, syncs native engine, and overlays sessions + detail
    const renamed = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/sessions/claude/sess-rename-1/title',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: { title: '  Chapter 4:\n  Outline & Arc  ' },
    });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.json.ok, true);
    assert.equal(renamed.json.title, 'Chapter 4: Outline & Arc');
    assert.equal(renamed.json.cleared, false);
    assert.equal(renamed.json.nativeSynced, true);
    assert.deepEqual(titleSyncCalls, [{ sessionId: 'sess-rename-1', title: 'Chapter 4: Outline & Arc' }]);

    const listRes = await httpRequest(port, {
      reqPath: '/api/sessions',
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.sessions[0].title, 'Chapter 4: Outline & Arc');

    const detailRes = await httpRequest(port, {
      reqPath: '/api/sessions/claude/sess-rename-1',
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.json.title, 'Chapter 4: Outline & Arc');

    // 6. Restart server -> persisted custom title still overlays cleanly
    await app.close();
    app = createThinkServer({
      engines: [mockEngine],
      stateDir,
      rootDir,
      publicUrl: 'https://wand.example.com',
      port: 0,
    });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    port = app.server.address().port;

    const afterRestart = await httpRequest(port, {
      reqPath: '/api/sessions',
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(afterRestart.status, 200);
    assert.equal(afterRestart.json.sessions[0].title, 'Chapter 4: Outline & Arc');

    // 7. Archiving carries custom title, and PATCH with empty title clears override
    const archRes = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/sessions/claude/sess-rename-1/archive',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: { cwd: path.join(rootDir, 'notebook') },
    });
    assert.equal(archRes.status, 200);
    assert.equal(archRes.json.archived.title, 'Chapter 4: Outline & Arc');

    const cleared = await httpRequest(port, {
      method: 'PATCH',
      reqPath: '/api/sessions/claude/sess-rename-1/title',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: { title: '   ' },
    });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.json.cleared, true);
    assert.equal(cleared.json.title, '');

    const detailCleared = await httpRequest(port, {
      reqPath: '/api/sessions/claude/sess-rename-1',
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(detailCleared.status, 200);
    assert.equal(detailCleared.json.title, null);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('server/engines/sqlite.mjs reads WAL-mode SQLite DB cleanly even when -shm/-wal are absent after clean close', async () => {
  const { execFileSync } = await import('node:child_process');
  const tmpDir = makeTempDir('think-wal-');
  const dbPath = path.join(tmpDir, 'summaries.db');
  try {
    execFileSync('sqlite3', [
      dbPath,
      "PRAGMA journal_mode=WAL; CREATE TABLE conversation_summaries(conversation_id TEXT, title TEXT); INSERT INTO conversation_summaries VALUES ('e280', 'Think app'); PRAGMA wal_checkpoint(TRUNCATE);",
    ]);
    fs.rmSync(`${dbPath}-shm`, { force: true });
    fs.rmSync(`${dbPath}-wal`, { force: true });
    assert.equal(fs.existsSync(`${dbPath}-shm`), false);
    assert.equal(fs.existsSync(`${dbPath}-wal`), false);

    // Confirm raw file:...?mode=ro fails on a cleanly-closed WAL DB without -shm
    assert.throws(() => {
      execFileSync('sqlite3', ['-json', `file:${dbPath}?mode=ro`, 'SELECT conversation_id FROM conversation_summaries;'], {
        stdio: 'pipe',
      });
    });

    const rows = await querySqliteJson(dbPath, 'SELECT conversation_id, title FROM conversation_summaries;');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].conversation_id, 'e280');
    assert.equal(rows[0].title, 'Think app');
    // Zero-write immutable read should leave no stray -wal/-shm behind
    assert.equal(fs.existsSync(`${dbPath}-shm`), false);
    assert.equal(fs.existsSync(`${dbPath}-wal`), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('default efforts: max or highest available across all models, never ultra or persistent', () => {
  for (const fn of [pickDefaultEffort, clientPickDefaultEffort]) {
    assert.equal(fn(['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], 'gpt-6.3-astra'), 'max');
    assert.equal(fn(['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], 'gpt-6.2-sol'), 'max');
    assert.equal(fn(['low', 'medium', 'high', 'xhigh', 'max'], 'opus'), 'max');
    assert.equal(fn(['low', 'medium', 'high', 'xhigh', 'max'], 'claude-fable-5-2'), 'max');
    assert.equal(fn(['low', 'medium', 'high'], 'haiku'), 'high');
    assert.equal(fn(['low', 'medium', 'high', 'xhigh'], 'gemini-4-neon-xhigh'), 'xhigh');
    assert.equal(fn(['low', 'medium', 'high', 'xhigh'], 'gemini-pro-orchestrator-neon'), 'xhigh');
    assert.equal(fn(['low', 'medium', 'high'], 'claude-opus-5-5-high'), 'high');
    assert.equal(fn(['low', 'medium', 'high', 'xhigh'], 'gemini-4-neon-high'), 'high');
  }
});

test('global prefs: remembers lastFolder across chats with zero per-folder settings memory', async () => {
  const rootDir = makeFakeDeveloperRoot();
  const stateDir = makeTempDir('think-global-prefs-');
  const sentTurns = [];

  const mockEngine = {
    id: 'codex',
    label: 'Codex',
    async getStatus() {
      return {
        id: 'codex',
        label: 'Codex',
        ok: true,
        authMode: 'chatgpt',
        detail: 'Ready',
        models: [
          { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], default: true },
        ],
      };
    },
    async listSessions() {
      return [];
    },
    async getSessionMessages() {
      return [];
    },
    startTurn({ cwd, model, effort, sessionId, onEvent }) {
      sentTurns.push({ cwd, model, effort, sessionId });
      const sid = sessionId || 'sess-new-1';
      setTimeout(() => {
        onEvent({ type: 'init', sessionId: sid });
        onEvent({ type: 'done', sessionId: sid, text: 'ok' });
      }, 5);
      return {
        runId: 'r1',
        stop: async () => {},
        done: Promise.resolve({ sessionId: sid, text: 'ok' }),
      };
    },
  };

  const app = createThinkServer({
    engines: [mockEngine],
    rootDir,
    stateDir,
    publicUrl: 'https://wand.example.com',
    port: 0,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;

  try {
    // 1. PUT /api/prefs sets global lastFolder and model settings
    const saved = await httpRequest(port, {
      method: 'PUT',
      reqPath: '/api/prefs',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: { lastFolder: 'notebook', engine: 'codex', model: 'gpt-6.3-astra', effort: 'max' },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.prefs.lastFolder, 'notebook');
    assert.equal(saved.json.prefs.engine, 'codex');

    // 2. Bootstrap returns top-level global prefs and EVERY folder shares the same prefs (no per-folder divergence)
    const boot = await httpRequest(port, {
      reqPath: '/api/bootstrap',
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(boot.status, 200);
    assert.equal(boot.json.prefs.lastFolder, 'notebook');
    assert.equal(boot.json.engines[0].models[0].defaultEffort, 'max');
    for (const f of boot.json.folders) {
      assert.equal(f.prefs.engine, 'codex');
      assert.equal(f.prefs.lastFolder, 'notebook');
    }

    // 3. Replying inside an existing old room in example-app does NOT overwrite lastFolder = notebook
    const replyOld = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/chat/send',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: {
        cwd: path.join(rootDir, 'example-app'),
        mode: 'think',
        engine: 'codex',
        model: 'gpt-6.3-astra',
        sessionId: 'existing-old-sess',
        prompt: 'Follow-up in old room',
      },
    });
    assert.equal(replyOld.status, 201);
    assert.equal(sentTurns[0].effort, 'max', 'server should default omitted effort to max (not ultra)');

    const bootAfterOldReply = await httpRequest(port, {
      reqPath: '/api/bootstrap',
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(bootAfterOldReply.json.prefs.lastFolder, 'notebook');

    // 4. Starting a brand-new room in homesodamachine updates lastFolder -> homesodamachine
    const newChat = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/chat/send',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: {
        cwd: path.join(rootDir, 'homesodamachine'),
        mode: 'think',
        engine: 'codex',
        model: 'gpt-6.3-astra',
        prompt: 'Brand new room',
      },
    });
    assert.equal(newChat.status, 201);

    const bootAfterNewChat = await httpRequest(port, {
      reqPath: '/api/bootstrap',
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(bootAfterNewChat.json.prefs.lastFolder, 'homesodamachine');
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('HTTP server: mid-turn steer with attachment emits sanitized public attachments on SSE steered frame', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'think-steer-att-dev-'));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'think-steer-att-state-'));
  fs.mkdirSync(path.join(rootDir, 'notebook'));

  let finishTurn = null;
  const mockEngine = {
    id: 'mock',
    label: 'Mock',
    available: true,
    defaultModel: 'mock-1',
    defaultEffort: 'max',
    models: [{ id: 'mock-1', label: 'Mock 1', efforts: ['max'], defaultEffort: 'max' }],
    async listSessions() {
      return [];
    },
    async getSessionMessages() {
      return [];
    },
    async startTurn({ sessionId, onEvent }) {
      const sid = sessionId || 'sess-steer-att';
      let resolveDone;
      const done = new Promise((r) => {
        resolveDone = r;
      });
      finishTurn = () => {
        onEvent({ type: 'done', sessionId: sid, text: 'finished' });
        resolveDone({ sessionId: sid, text: 'finished' });
      };
      return {
        runId: 'eng-steer-att-1',
        sessionId: sid,
        async steer(text, steerAttachments = []) {
          onEvent({ type: 'steered', text, attachments: steerAttachments });
          return { ok: true, mode: 'steer' };
        },
        async stop() {
          resolveDone({ sessionId: sid, stopped: true });
        },
        done,
      };
    },
  };

  const app = createThinkServer({
    engines: [mockEngine],
    presets: { think: { id: 'think', label: 'Chat', engines: ['mock'] } },
    rootDir,
    stateDir,
    port: 0,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;

  try {
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
      'base64',
    );
    const upRes = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/attachments',
          method: 'POST',
          headers: {
            Host: `127.0.0.1:${port}`,
            Origin: `http://127.0.0.1:${port}`,
            'Content-Type': 'image/png',
            'X-Attachment-Name': 'poetry.png',
            'Content-Length': pngBytes.length,
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () =>
            resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }),
          );
        },
      );
      req.on('error', reject);
      req.end(pngBytes);
    });
    assert.equal(upRes.status, 201);
    const attId = upRes.json.attachment.id;

    const startRes = await httpRequest(port, {
      method: 'POST',
      reqPath: '/api/chat/send',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: { cwd: path.join(rootDir, 'notebook'), mode: 'think', engine: 'mock', prompt: 'I want to write poetry' },
    });
    assert.equal(startRes.status, 201);
    const runId = startRes.json.runId;

    const steerRes = await httpRequest(port, {
      method: 'POST',
      reqPath: `/api/runs/${runId}/steer`,
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
      body: {
        prompt: 'Like this is pretty close. This might be poetry.',
        attachmentIds: [attId],
      },
    });
    assert.equal(steerRes.status, 200);
    assert.equal(steerRes.json.delivery, 'steer');
    assert.equal(steerRes.json.attachments.length, 1);

    finishTurn();

    const sseRes = await httpRequest(port, {
      reqPath: `/api/runs/${runId}/stream?after=0`,
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(sseRes.status, 200);
    const steeredBlocks = sseRes.text
      .split('\n\n')
      .filter((blk) => blk.includes('event: steered'));
    assert.equal(steeredBlocks.length, 1, 'should emit exactly one steered SSE frame');
    const dataLine = steeredBlocks[0].split('\n').find((l) => l.startsWith('data: '));
    const steeredPayload = JSON.parse(dataLine.slice('data: '.length));
    assert.equal(steeredPayload.text, 'Like this is pretty close. This might be poetry.');
    assert.equal(steeredPayload.attachments.length, 1);
    assert.equal(steeredPayload.attachments[0].id, attId);
    assert.equal(steeredPayload.attachments[0].isImage, true);
    assert.equal(steeredPayload.attachments[0].path, undefined, 'must never leak internal Mac file path over SSE');
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('no hidden system prompts in presets or harness engine adapters', () => {
  for (const [key, preset] of Object.entries(PRESETS)) {
    assert.equal(preset.systemPrompt, '', `PRESETS.${key}.systemPrompt must be empty (no hidden prompts)`);
  }
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const agySrc = fs.readFileSync(path.join(repoRoot, 'server/engines/antigravity.mjs'), 'utf8');
  const claudeSrc = fs.readFileSync(path.join(repoRoot, 'server/engines/claude.mjs'), 'utf8');
  const codexSrc = fs.readFileSync(path.join(repoRoot, 'server/engines/codex.mjs'), 'utf8');
  assert.ok(!agySrc.includes('Chat Mode — Intellectual Partner'), 'antigravity.mjs must not prepend hidden Chat Mode prompt');
  assert.ok(!claudeSrc.includes("'--system-prompt'"), 'claude.mjs must not inject --system-prompt');
  assert.ok(!codexSrc.includes('developerInstructions'), 'codex.mjs must not inject developerInstructions');
});

test('user-text sanitizer drops synthetic harness gibberish and keeps only real human messages', () => {
  // 1. Claude Code compaction summary entries
  assert.equal(isSyntheticUserEntry({ isCompactSummary: true }), true);
  assert.equal(isSyntheticUserEntry({ isVisibleInTranscriptOnly: true }), true);
  assert.equal(isSyntheticUserEntry({ isMeta: true }), true);
  assert.equal(
    sanitizeHumanUserText(
      'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion...',
      { isCompactSummary: true },
    ),
    '',
  );
  assert.equal(
    sanitizeHumanUserText(
      'Continue the conversation from where it left off without asking the user any further questions.',
    ),
    '',
  );

  // 2. Claude Code <task-notification> and local-command wrappers
  assert.equal(
    sanitizeHumanUserText('<task-notification><task-id>bx3kc9d5g</task-id><status>completed</status></task-notification>'),
    '',
  );
  assert.equal(sanitizeHumanUserText('<local-command-stdout>ok</local-command-stdout>'), '');
  assert.equal(sanitizeHumanUserText('<environment_context>cwd=/tmp</environment_context>'), '');

  // 3. Preserves real human speech while stripping spliced system-reminder / Think attachment plumbing / legacy Chat Mode
  assert.equal(
    sanitizeHumanUserText(
      'Yes fix it\n\n<system-reminder>internal note</system-reminder>\n\n[Attached files on Mac:\n- a.png (image/png, 10 KB): /tmp/a.png]\n(Use your Read tool on any attached image or file path above to inspect it directly.)',
    ),
    'Yes fix it',
  );
  assert.equal(
    sanitizeHumanUserText('[Chat Mode — Intellectual Partner]\nSome old prompt\n---\n\nMy actual question'),
    'My actual question',
  );
  assert.equal(
    sanitizeHumanUserText('<USER_REQUEST>\nHello there\n</USER_REQUEST>\n<ADDITIONAL_METADATA>meta</ADDITIONAL_METADATA>'),
    'Hello there',
  );

  // 4. Content-block arrays (e.g. Claude Desktop queued_command.prompt) never become "[object Object]"
  assert.equal(
    sanitizeHumanUserText([
      { type: 'text', text: 'Its [[rich]] with ((multiple)) meanings' },
    ]),
    'Its [[rich]] with ((multiple)) meanings',
  );
  assert.equal(
    sanitizeHumanUserText([{ type: 'text', text: '<task-notification><task-id>abc</task-id></task-notification>' }]),
    '',
  );
});
