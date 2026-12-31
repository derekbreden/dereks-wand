import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEVICE_COOKIE_NAME = 'think_device';
export const DEVICE_COOKIE_MAX_AGE_SEC = 15552000; // 180 days
export const PAIRING_TTL_MS = 10 * 60 * 1000; // 10 minutes

const PROXY_HEADERS = [
  'cf-connecting-ip',
  'cf-ray',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'forwarded',
  'true-client-ip',
];

const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function constantTimeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function ensurePrivateDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dirPath, 0o700);
  } catch {
    // Ignore on filesystems that don't support chmod
  }
}

function writeJsonAtomic(filePath, data) {
  ensurePrivateDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

export function parseCookies(cookieHeader) {
  const out = Object.create(null);
  if (typeof cookieHeader !== 'string' || !cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

function parseHostHeader(rawHost) {
  if (typeof rawHost !== 'string') return null;
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed || /[\s/\\@]/.test(trimmed)) return null;
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    if (end === -1) return null;
    const hostname = trimmed.slice(0, end + 1);
    const rest = trimmed.slice(end + 1);
    if (!rest) return { hostname, port: '' };
    if (!rest.startsWith(':')) return null;
    const port = rest.slice(1);
    if (!/^\d+$/.test(port)) return null;
    return { hostname, port };
  }
  const colonIdx = trimmed.lastIndexOf(':');
  if (colonIdx === -1) return { hostname: trimmed, port: '' };
  const hostname = trimmed.slice(0, colonIdx);
  const port = trimmed.slice(colonIdx + 1);
  if (!/^\d+$/.test(port)) return null;
  return { hostname, port };
}

export function inferDeviceName(userAgent = '') {
  const ua = String(userAgent || '');
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android';
  if (/Macintosh|Mac OS X/i.test(ua)) {
    if (/Chrome/i.test(ua) && !/Edg/i.test(ua)) return 'Mac Chrome';
    if (/Safari/i.test(ua)) return 'Mac Safari';
    return 'Mac';
  }
  return 'Paired Device';
}

function sanitizeDeviceName(name, userAgent) {
  const cleaned = String(name || '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 64);
  return cleaned || inferDeviceName(userAgent);
}

function publicDeviceRecord(record) {
  return {
    id: record.id,
    name: record.name,
    userAgent: record.userAgent || '',
    createdAt: record.createdAt,
    lastSeenAt: record.lastSeenAt,
  };
}

export function applySecurityHeaders(res, { noStore = false } = {}) {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  if (noStore) {
    res.setHeader('Cache-Control', 'no-store');
  }
}

export function createAuthManager({
  stateDir = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'think'),
  publicUrl = process.env.THINK_PUBLIC_URL || '',
  localPort = Number(process.env.THINK_PORT || 4788),
  now = () => Date.now(),
} = {}) {
  const devicesPath = path.join(stateDir, 'devices.json');
  const pairingTokens = new Map(); // tokenHash -> { expiresAt }
  const lastSeenPersistMs = new Map(); // deviceId -> timestamp

  let devices = loadDevices();

  function loadDevices() {
    try {
      const raw = fs.readFileSync(devicesPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.devices)) {
        return parsed.devices.filter(
          (d) => d && typeof d.id === 'string' && typeof d.tokenHash === 'string' && d.tokenHash.length === 64,
        );
      }
    } catch {
      // First run or unreadable file -> fail-closed empty device list
    }
    return [];
  }

  function saveDevices() {
    writeJsonAtomic(devicesPath, { version: 1, devices });
  }

  function prunePairingTokens() {
    const current = now();
    for (const [hash, entry] of pairingTokens.entries()) {
      if (entry.expiresAt <= current) {
        pairingTokens.delete(hash);
      }
    }
  }

  function hasProxyHeader(headers = {}) {
    for (const h of PROXY_HEADERS) {
      if (headers[h] !== undefined && headers[h] !== '') {
        return true;
      }
    }
    return false;
  }

  function isLocalRequest(req, runtimePort = localPort) {
    const headers = req?.headers || {};
    if (hasProxyHeader(headers)) return false;

    const remoteAddr = req?.socket?.remoteAddress;
    if (remoteAddr && !LOOPBACK_IPS.has(remoteAddr)) {
      return false;
    }

    const parsedHost = parseHostHeader(headers.host);
    if (!parsedHost) return false;
    if (!LOOPBACK_HOSTS.has(parsedHost.hostname)) return false;

    const expectedPort = runtimePort ? String(runtimePort) : '';
    if (expectedPort) {
      if (parsedHost.port) {
        return parsedHost.port === expectedPort;
      }
      return expectedPort === '80';
    }
    return true;
  }

  function findDeviceByToken(rawToken) {
    if (typeof rawToken !== 'string' || rawToken.length < 16) return null;
    const hash = sha256Hex(rawToken);
    for (const dev of devices) {
      if (constantTimeHexEqual(dev.tokenHash, hash)) {
        return dev;
      }
    }
    return null;
  }

  function extractBearerToken(authHeader) {
    if (typeof authHeader !== 'string') return '';
    const match = authHeader.match(/^\s*Bearer\s+(\S+)\s*$/i);
    return match ? match[1].trim() : '';
  }

  function authenticateRequest(req, runtimePort = localPort) {
    const isLocal = isLocalRequest(req, runtimePort);
    const cookies = parseCookies(req?.headers?.cookie);
    const cookieToken = cookies[DEVICE_COOKIE_NAME];
    const bearerToken = extractBearerToken(req?.headers?.authorization);
    const rawToken = cookieToken || bearerToken;
    const matchedDevice = rawToken ? findDeviceByToken(rawToken) : null;

    if (matchedDevice) {
      const ts = now();
      const iso = new Date(ts).toISOString();
      matchedDevice.lastSeenAt = iso;
      const prevPersist = lastSeenPersistMs.get(matchedDevice.id) || 0;
      if (ts - prevPersist >= 60_000) {
        lastSeenPersistMs.set(matchedDevice.id, ts);
        try {
          saveDevices();
        } catch {
          // Non-fatal
        }
      }
      return {
        ok: true,
        isLocal,
        device: publicDeviceRecord(matchedDevice),
      };
    }

    if (isLocal) {
      return {
        ok: true,
        isLocal: true,
        device: null,
      };
    }

    return {
      ok: false,
      isLocal: false,
      device: null,
    };
  }

  function validateOrigin(req, { runtimePort = localPort, publicBaseUrl = publicUrl } = {}) {
    const headers = req?.headers || {};
    const isLocal = isLocalRequest(req, runtimePort);
    const rawOrigin = headers.origin;
    const rawReferer = headers.referer;
    const secFetchSite = String(headers['sec-fetch-site'] || '').toLowerCase();

    if (rawOrigin === 'null') return false;
    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      return false;
    }

    const allowed = new Set();
    const portStr = runtimePort ? String(runtimePort) : '';
    if (isLocal) {
      if (portStr) {
        allowed.add(`http://127.0.0.1:${portStr}`);
        allowed.add(`http://localhost:${portStr}`);
        allowed.add(`http://[::1]:${portStr}`);
      }
      if (headers.host) {
        allowed.add(`http://${String(headers.host).trim().toLowerCase()}`);
      }
    } else {
      if (headers.host) {
        allowed.add(`https://${String(headers.host).trim().toLowerCase()}`);
      }
      if (publicBaseUrl) {
        try {
          allowed.add(new URL(publicBaseUrl).origin.toLowerCase());
        } catch {
          // Ignore malformed publicUrl
        }
      }
    }

    if (typeof rawOrigin === 'string' && rawOrigin.trim()) {
      try {
        const parsedOrigin = new URL(rawOrigin.trim()).origin.toLowerCase();
        return allowed.has(parsedOrigin);
      } catch {
        return false;
      }
    }

    if (typeof rawReferer === 'string' && rawReferer.trim()) {
      try {
        const parsedReferer = new URL(rawReferer.trim()).origin.toLowerCase();
        return allowed.has(parsedReferer);
      } catch {
        return false;
      }
    }

    // Remote mutating requests MUST provide a matching Origin or same-origin Referer.
    if (!isLocal) {
      return false;
    }

    // Direct localhost non-browser callers (e.g. curl or local tests) without Origin/Referer
    return true;
  }

  function createPairingToken({ publicBaseUrl = publicUrl, localBaseUrl = `http://127.0.0.1:${localPort}` } = {}) {
    prunePairingTokens();
    const token = crypto.randomBytes(32).toString('base64url');
    const hash = sha256Hex(token);
    const expiresAtMs = now() + PAIRING_TTL_MS;
    pairingTokens.set(hash, { expiresAt: expiresAtMs });

    const cleanLocal = String(localBaseUrl).replace(/\/+$/, '');
    const cleanPublic = String(publicBaseUrl || '').trim().replace(/\/+$/, '');
    const primaryBase = cleanPublic || cleanLocal;

    return {
      token,
      url: `${primaryBase}/pair#${token}`,
      localUrl: `${cleanLocal}/pair#${token}`,
      hasPublicUrl: Boolean(cleanPublic),
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  function buildDeviceCookieHeader(rawToken) {
    return `${DEVICE_COOKIE_NAME}=${rawToken}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${DEVICE_COOKIE_MAX_AGE_SEC}`;
  }

  function redeemPairingToken(rawToken, { deviceName = '', userAgent = '' } = {}) {
    prunePairingTokens();
    if (typeof rawToken !== 'string' || rawToken.trim().length < 16) {
      return { ok: false, error: 'Invalid pairing link.' };
    }
    const hash = sha256Hex(rawToken.trim());
    const entry = pairingTokens.get(hash);
    if (!entry) {
      return { ok: false, error: 'Pairing link expired or already used.' };
    }
    // Single-use: burn immediately before anything else
    pairingTokens.delete(hash);
    if (entry.expiresAt <= now()) {
      return { ok: false, error: 'Pairing link expired.' };
    }

    const deviceToken = crypto.randomBytes(32).toString('base64url');
    const isoNow = new Date(now()).toISOString();
    const record = {
      id: `dev_${crypto.randomBytes(8).toString('hex')}`,
      name: sanitizeDeviceName(deviceName, userAgent),
      userAgent: String(userAgent || '').slice(0, 200),
      tokenHash: sha256Hex(deviceToken),
      createdAt: isoNow,
      lastSeenAt: isoNow,
    };

    devices.push(record);
    saveDevices();

    return {
      ok: true,
      device: publicDeviceRecord(record),
      deviceToken,
      cookieHeader: buildDeviceCookieHeader(deviceToken),
    };
  }

  function listDevices() {
    return devices
      .slice()
      .sort((a, b) => String(b.lastSeenAt || b.createdAt).localeCompare(String(a.lastSeenAt || a.createdAt)))
      .map(publicDeviceRecord);
  }

  function revokeDevice(id) {
    const idx = devices.findIndex((d) => d.id === id);
    if (idx === -1) return { ok: false, error: 'Device not found' };
    const [removed] = devices.splice(idx, 1);
    lastSeenPersistMs.delete(id);
    saveDevices();
    return { ok: true, revoked: publicDeviceRecord(removed) };
  }

  return {
    devicesPath,
    isLocalRequest,
    authenticateRequest,
    validateOrigin,
    createPairingToken,
    redeemPairingToken,
    listDevices,
    revokeDevice,
  };
}

/**
 * Minimal unauthenticated pairing page served at GET /pair.
 * Contains zero personal data. Reads #token from fragment, strips it from the
 * URL bar immediately, redeems via POST /api/pair/redeem, and shows an iOS
 * Safari "Add to Home Screen" guide once paired.
 */
export function renderPairPageHtml({ alreadyPaired = false, deviceName = '' } = {}) {
  const safeDeviceJson = JSON.stringify(String(deviceName || ''));
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="robots" content="noindex, nofollow">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="default">
  <meta name="apple-mobile-web-app-title" content="Dereks Wand">
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
  <title>Pair Device — Dereks Wand</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #faf9f6;
      --card: #ffffff;
      --border: #e6e2da;
      --text: #191816;
      --muted: #6b665d;
      --accent: #3d5a80;
      --ok: #2d6a4f;
      --ok-bg: rgba(45, 106, 79, 0.10);
      --err: #b42318;
      --err-bg: rgba(180, 35, 24, 0.10);
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #121211;
        --card: #1b1a18;
        --border: #2c2a26;
        --text: #f2efe9;
        --muted: #a19b90;
        --accent: #7da2ce;
        --ok: #52b788;
        --ok-bg: rgba(82, 183, 136, 0.14);
        --err: #f97066;
        --err-bg: rgba(249, 112, 102, 0.14);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      padding: calc(24px + env(safe-area-inset-top)) 20px calc(24px + env(safe-area-inset-bottom));
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .card {
      width: 100%;
      max-width: 420px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 20px;
      padding: 28px 24px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.06);
    }
    .mark {
      width: 44px;
      height: 44px;
      border-radius: 12px;
      display: grid;
      place-items: center;
      background: var(--accent);
      color: #fff;
      font-weight: 700;
      font-size: 20px;
      margin-bottom: 16px;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 22px;
      line-height: 1.25;
      letter-spacing: -0.02em;
    }
    p {
      margin: 0 0 16px;
      color: var(--muted);
      font-size: 15px;
      line-height: 1.5;
    }
    .status {
      padding: 12px 14px;
      border-radius: 12px;
      font-size: 14px;
      font-weight: 500;
      margin-bottom: 18px;
    }
    .status.ok { background: var(--ok-bg); color: var(--ok); }
    .status.err { background: var(--err-bg); color: var(--err); }
    .steps {
      list-style: none;
      padding: 0;
      margin: 0 0 22px;
      display: grid;
      gap: 10px;
    }
    .steps li {
      display: flex;
      gap: 12px;
      align-items: flex-start;
      padding: 12px;
      border: 1px solid var(--border);
      border-radius: 12px;
      font-size: 14px;
      line-height: 1.45;
    }
    .num {
      flex: 0 0 24px;
      height: 24px;
      border-radius: 999px;
      background: var(--accent);
      color: #fff;
      display: grid;
      place-items: center;
      font-size: 12px;
      font-weight: 700;
    }
    .btn {
      display: inline-flex;
      width: 100%;
      align-items: center;
      justify-content: center;
      min-height: 48px;
      border-radius: 12px;
      border: none;
      background: var(--accent);
      color: #fff;
      font-size: 16px;
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
    }
    .hidden { display: none; }
  </style>
</head>
<body>
  <main class="card">
    <img class="mark" src="/icon.svg" alt="Dereks Wand">
    <h1 id="title">Pairing this device…</h1>
    <p id="subtitle">Exchanging your one-time QR code for a private device session.</p>
    <div id="status" class="status hidden"></div>

    <div id="guide" class="hidden">
      <ol class="steps">
        <li>
          <span class="num">1</span>
          <span>In Safari, tap the <strong>Share</strong> button (square with an up arrow) at the bottom of the screen.</span>
        </li>
        <li>
          <span class="num">2</span>
          <span>Scroll down and tap <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.</span>
        </li>
        <li>
          <span class="num">3</span>
          <span>Open <strong>Dereks Wand</strong> from your Home Screen — your paired login comes with it.</span>
        </li>
      </ol>
      <a class="btn" href="/">Open Dereks Wand Now</a>
    </div>
  </main>

  <script>
    (async () => {
      const titleEl = document.getElementById('title');
      const subtitleEl = document.getElementById('subtitle');
      const statusEl = document.getElementById('status');
      const guideEl = document.getElementById('guide');

      const alreadyPaired = ${alreadyPaired ? 'true' : 'false'};
      const existingDeviceName = ${safeDeviceJson};

      const hash = window.location.hash || '';
      const token = hash.startsWith('#') ? hash.slice(1).trim() : '';

      // Strip the one-time token from the URL bar and history immediately
      if (window.location.hash) {
        history.replaceState(null, '', '/pair');
      }

      if (!token) {
        if (alreadyPaired) {
          titleEl.textContent = 'Already paired!';
          subtitleEl.textContent = 'This browser is already connected. Add Dereks Wand to your Home Screen or open it right now.';
          statusEl.className = 'status ok';
          statusEl.textContent = 'Connected as ' + (existingDeviceName || 'Paired Device');
          guideEl.classList.remove('hidden');
          return;
        }
        titleEl.textContent = 'Ready to pair';
        subtitleEl.textContent = 'Open Dereks Wand on your Mac, tap Pair Phone, and scan the fresh QR code with your iPhone Camera.';
        return;
      }

      function guessName() {
        const ua = navigator.userAgent || '';
        if (/iPhone/i.test(ua)) return 'iPhone';
        if (/iPad/i.test(ua)) return 'iPad';
        if (/Macintosh/i.test(ua)) return 'Mac';
        return 'Mobile Browser';
      }

      try {
        const res = await fetch('/api/pair/redeem', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token, deviceName: guessName() })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
          if (alreadyPaired) {
            titleEl.textContent = 'Already paired!';
            subtitleEl.textContent = 'That one-time QR code was already redeemed, and this browser is connected. Add Dereks Wand to your Home Screen below.';
            statusEl.className = 'status ok';
            statusEl.textContent = 'Connected as ' + (existingDeviceName || 'Paired Device');
            guideEl.classList.remove('hidden');
            return;
          }
          throw new Error(data.error || 'Could not pair this device.');
        }

        titleEl.textContent = 'Paired!';
        subtitleEl.textContent = 'This browser is now trusted for 180 days. Add Dereks Wand to your Home Screen for a clean full-screen app.';
        statusEl.className = 'status ok';
        statusEl.textContent = 'Connected as ' + (data.device && data.device.name ? data.device.name : 'Paired Device');
        guideEl.classList.remove('hidden');
      } catch (err) {
        titleEl.textContent = 'Pairing link didn’t work';
        subtitleEl.textContent = 'Pairing codes expire after 10 minutes and can only be scanned once. Generate a fresh QR code on your Mac.';
        statusEl.className = 'status err';
        statusEl.textContent = err.message || 'Pairing failed.';
      }
    })();
  </script>
</body>
</html>
`;
}
