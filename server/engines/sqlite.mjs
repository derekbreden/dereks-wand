import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const MAX_BUFFER = 16 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 8000;

async function runSqliteJson(args, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const { stdout } = await execFileAsync('sqlite3', args, {
    maxBuffer: MAX_BUFFER,
    timeout: timeoutMs,
  });
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed);
  return Array.isArray(parsed) ? parsed : [];
}

/**
 * Safely query a SQLite database (including WAL-mode databases) as JSON without mutating data.
 *
 * Background: opening a WAL-mode SQLite DB with `file:...?mode=ro` fails with SQLITE_CANTOPEN (14)
 * whenever no active writer holds the `-shm` index file (e.g., after a clean CLI exit removes `-wal`
 * and `-shm`). We try three progressively safer read-only strategies:
 *   1. `file:<path>?mode=ro` — fastest and completely zero-write when `-shm` is present (reads live WAL).
 *   2. `file:<path>?mode=ro&immutable=1` — zero-write read when neither `-wal` nor `-shm` exists (clean close).
 *   3. `<path>` with `PRAGMA query_only=ON;` — reads live uncheckpointed WAL even if `-shm` is missing while
 *      blocking all SQL write statements.
 */
export async function querySqliteJson(dbPath, sql, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!dbPath || !fs.existsSync(dbPath)) return [];

  const roArgs = ['-json', '-cmd', '.timeout 2500', `file:${dbPath}?mode=ro`, sql];
  try {
    return await runSqliteJson(roArgs, timeoutMs);
  } catch {
    // Fall through to WAL-safe fallbacks
  }

  const hasWal = fs.existsSync(`${dbPath}-wal`);
  const hasShm = fs.existsSync(`${dbPath}-shm`);
  if (!hasWal && !hasShm) {
    try {
      return await runSqliteJson(
        ['-json', '-cmd', '.timeout 2500', `file:${dbPath}?mode=ro&immutable=1`, sql],
        timeoutMs,
      );
    } catch {
      // Fall through to query_only fallback
    }
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await runSqliteJson(
        ['-json', '-cmd', '.timeout 2500', '-cmd', 'PRAGMA query_only=ON;', dbPath, sql],
        timeoutMs,
      );
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 90));
      }
    }
  }

  return [];
}
