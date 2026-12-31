import crypto from 'node:crypto';
import fs from 'node:fs';
import http2 from 'node:http2';
import os from 'node:os';
import path from 'node:path';

const MAX_TOKENS = 40;
const MAX_ACTIVITIES = 40;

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

function cleanHexToken(raw) {
  const s = String(raw || '').replace(/[\s<>-]+/g, '').trim().toLowerCase();
  return /^[a-f0-9]{32,512}$/.test(s) ? s : '';
}

function base64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function createPushManager({
  stateDir = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'think'),
} = {}) {
  const tokensPath = path.join(stateDir, 'push-tokens.json');
  const apnsConfigPath = path.join(stateDir, 'apns.json');

  const deviceTokens = new Map(); // deviceId -> { deviceId, deviceToken, environment, bundleId, activityPushToStartToken, updatedAt }
  const activityTokens = new Map(); // runId -> { runId, sessionId, engine, pushToken, environment, bundleId, updatedAt }

  let cachedJwt = { token: '', issuedAtSec: 0 };

  function loadFromDisk() {
    try {
      const raw = fs.readFileSync(tokensPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.devices)) {
        for (const d of parsed.devices) {
          if (!d?.deviceId || !d?.deviceToken) continue;
          const clean = cleanHexToken(d.deviceToken);
          if (!clean) continue;
          deviceTokens.set(String(d.deviceId), {
            deviceId: String(d.deviceId),
            deviceToken: clean,
            environment: d.environment === 'development' ? 'development' : 'production',
            bundleId: String(d.bundleId || 'com.example.think').slice(0, 120),
            activityPushToStartToken: cleanHexToken(d.activityPushToStartToken || '') || null,
            updatedAt: d.updatedAt || new Date().toISOString(),
          });
        }
      }
    } catch {
      // Optional file
    }
  }

  function persist() {
    const list = Array.from(deviceTokens.values())
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      .slice(0, MAX_TOKENS);
    writeJsonAtomic(tokensPath, {
      version: 1,
      updatedAt: new Date().toISOString(),
      devices: list,
    });
  }

  function loadApnsConfig() {
    try {
      const raw = fs.readFileSync(apnsConfigPath, 'utf8');
      const cfg = JSON.parse(raw);
      if (!cfg?.teamId || !cfg?.keyId || !cfg?.privateKeyPath) return null;
      const pem = fs.readFileSync(String(cfg.privateKeyPath), 'utf8');
      if (!pem.includes('PRIVATE KEY')) return null;
      return {
        teamId: String(cfg.teamId).trim(),
        keyId: String(cfg.keyId).trim(),
        bundleId: String(cfg.bundleId || 'com.example.think').trim(),
        pem,
      };
    } catch {
      return null;
    }
  }

  function getApnsJwt(cfg) {
    const nowSec = Math.floor(Date.now() / 1000);
    if (cachedJwt.token && nowSec - cachedJwt.issuedAtSec < 45 * 60) {
      return cachedJwt.token;
    }
    const header = base64Url(JSON.stringify({ alg: 'ES256', kid: cfg.keyId }));
    const claims = base64Url(JSON.stringify({ iss: cfg.teamId, iat: nowSec }));
    const unsigned = `${header}.${claims}`;
    const sig = crypto.sign('sha256', Buffer.from(unsigned), {
      key: cfg.pem,
      dsaEncoding: 'ieee-p1363',
    });
    const jwt = `${unsigned}.${base64Url(sig)}`;
    cachedJwt = { token: jwt, issuedAtSec: nowSec };
    return jwt;
  }

  function sendApnsRequest({ environment, topic, pushType, deviceToken, payload, cfg }) {
    return new Promise((resolve) => {
      const host =
        environment === 'development'
          ? 'https://api.sandbox.push.apple.com'
          : 'https://api.push.apple.com';
      let client;
      try {
        client = http2.connect(host);
      } catch {
        resolve({ ok: false });
        return;
      }
      const timeout = setTimeout(() => {
        try {
          client.close();
        } catch {
          // Ignore
        }
        resolve({ ok: false, timeout: true });
      }, 6000);
      timeout.unref?.();

      client.on('error', () => {
        clearTimeout(timeout);
        resolve({ ok: false });
      });

      const body = Buffer.from(JSON.stringify(payload), 'utf8');
      const req = client.request({
        ':method': 'POST',
        ':path': `/3/device/${deviceToken}`,
        authorization: `bearer ${getApnsJwt(cfg)}`,
        'apns-topic': topic,
        'apns-push-type': pushType,
        'apns-priority': '10',
        'content-type': 'application/json',
        'content-length': body.length,
      });

      let status = 0;
      req.on('response', (headers) => {
        status = Number(headers[':status']) || 0;
      });
      req.on('end', () => {
        clearTimeout(timeout);
        try {
          client.close();
        } catch {
          // Ignore
        }
        resolve({ ok: status >= 200 && status < 300, status });
      });
      req.on('error', () => {
        clearTimeout(timeout);
        try {
          client.close();
        } catch {
          // Ignore
        }
        resolve({ ok: false });
      });
      req.end(body);
    });
  }

  loadFromDisk();

  function registerDevice({ deviceId, deviceToken, environment = 'production', bundleId = 'com.example.think', activityPushToStartToken = null } = {}) {
    const clean = cleanHexToken(deviceToken);
    if (!clean) {
      const err = new Error('Valid hex APNs deviceToken is required');
      err.statusCode = 400;
      throw err;
    }
    const idKey = String(deviceId || `tok_${clean.slice(0, 12)}`).slice(0, 80);
    const record = {
      deviceId: idKey,
      deviceToken: clean,
      environment: environment === 'development' ? 'development' : 'production',
      bundleId: String(bundleId || 'com.example.think').slice(0, 120),
      activityPushToStartToken: cleanHexToken(activityPushToStartToken || '') || null,
      updatedAt: new Date().toISOString(),
    };
    deviceTokens.set(idKey, record);
    persist();
    return { ...record };
  }

  function unregisterDevice(deviceId) {
    if (!deviceId) return false;
    const removed = deviceTokens.delete(String(deviceId));
    if (removed) persist();
    return removed;
  }

  function registerActivity({ runId, sessionId = '', engine = '', pushToken, environment = 'production', bundleId = 'com.example.think' } = {}) {
    const clean = cleanHexToken(pushToken);
    const cleanRun = String(runId || '').trim().slice(0, 80);
    if (!clean || !cleanRun) {
      const err = new Error('runId and valid hex pushToken are required');
      err.statusCode = 400;
      throw err;
    }
    if (activityTokens.size >= MAX_ACTIVITIES) {
      const oldestKey = activityTokens.keys().next().value;
      if (oldestKey) activityTokens.delete(oldestKey);
    }
    const rec = {
      runId: cleanRun,
      sessionId: String(sessionId || '').slice(0, 200),
      engine: String(engine || '').slice(0, 64),
      pushToken: clean,
      environment: environment === 'development' ? 'development' : 'production',
      bundleId: String(bundleId || 'com.example.think').slice(0, 120),
      updatedAt: new Date().toISOString(),
    };
    activityTokens.set(cleanRun, rec);
    return { ...rec };
  }

  function listRegisteredDevices() {
    return Array.from(deviceTokens.values()).map((d) => ({
      deviceId: d.deviceId,
      environment: d.environment,
      bundleId: d.bundleId,
      hasActivityPushToStart: Boolean(d.activityPushToStartToken),
      updatedAt: d.updatedAt,
    }));
  }

  async function notifyRunCompleted(run, { status = 'done', preview = '' } = {}) {
    const cfg = loadApnsConfig();
    if (!cfg) return { sent: 0, configured: false };
    const title = status === 'error' ? 'Dereks Wand · Turn hit an error' : 'Dereks Wand · Reply ready';
    const bodyText = String(preview || run?.promptPreview || 'Your agent finished on Mac.').slice(0, 140);
    let sent = 0;

    // 1. Live Activity end update if registered for this runId
    const act = run?.runId ? activityTokens.get(run.runId) : null;
    if (act) {
      activityTokens.delete(run.runId);
      const res = await sendApnsRequest({
        environment: act.environment,
        topic: `${act.bundleId || cfg.bundleId}.push-type.liveactivity`,
        pushType: 'liveactivity',
        deviceToken: act.pushToken,
        cfg,
        payload: {
          aps: {
            timestamp: Math.floor(Date.now() / 1000),
            event: 'end',
            'dismissal-date': Math.floor(Date.now() / 1000) + 180,
            'content-state': {
              statusText: status === 'error' ? 'Error' : 'Reply ready',
              isRunning: false,
            },
          },
        },
      });
      if (res.ok) sent += 1;
    }

    // 2. Standard APNs alert for each registered iOS device
    for (const dev of deviceTokens.values()) {
      const res = await sendApnsRequest({
        environment: dev.environment,
        topic: dev.bundleId || cfg.bundleId,
        pushType: 'alert',
        deviceToken: dev.deviceToken,
        cfg,
        payload: {
          aps: {
            alert: { title, body: bodyText },
            sound: 'default',
            'thread-id': run?.sessionId || run?.runId || 'think',
          },
          engine: run?.engine || '',
          sessionId: run?.sessionId || '',
          runId: run?.runId || '',
        },
      });
      if (res.ok) sent += 1;
    }
    return { sent, configured: true };
  }

  return {
    tokensPath,
    registerDevice,
    unregisterDevice,
    registerActivity,
    listRegisteredDevices,
    notifyRunCompleted,
  };
}
