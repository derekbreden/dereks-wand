import os from 'node:os';
import path from 'node:path';

import { createThinkServer } from './app.mjs';
import { disposeEngines, ENGINES, getEngine } from './engines/index.mjs';
import { PRESETS } from './presets.mjs';

const BIND_HOST = '127.0.0.1'; // Strictly loopback only — never 0.0.0.0
const PORT = Number(process.env.THINK_PORT || 4788);
const STATE_DIR = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'think');
const ROOT_DIR = process.env.THINK_ROOT_DIR || path.join(os.homedir(), 'Developer');
const PUBLIC_URL = (process.env.THINK_PUBLIC_URL || '').trim().replace(/\/+$/, '');

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`[think] Invalid THINK_PORT: ${process.env.THINK_PORT}`);
  process.exit(1);
}

const app = createThinkServer({
  engines: ENGINES,
  getEngine,
  presets: PRESETS,
  stateDir: STATE_DIR,
  rootDir: ROOT_DIR,
  publicUrl: PUBLIC_URL,
  port: PORT,
});

app.server.listen(PORT, BIND_HOST, () => {
  console.log(`[think] listening strictly on http://${BIND_HOST}:${PORT}`);
  if (PUBLIC_URL) {
    console.log(`[think] public tunnel URL: ${PUBLIC_URL}`);
  }
  console.log(`[think] workspace root: ${ROOT_DIR}`);
  console.log(`[think] state dir: ${STATE_DIR}`);
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[think] received ${signal}, shutting down cleanly...`);
  try {
    await app.close();
    if (typeof disposeEngines === 'function') {
      disposeEngines();
    }
  } finally {
    process.exit(0);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
