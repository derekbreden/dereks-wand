// Mac only. A Raw room lives in the Wand, outside the transcript index.
// Use just the visible messages. Do not scan the folder for unrelated files.
import fs from 'node:fs';
import path from 'node:path';
import { YOU_STOPPED } from '../server/engines/user-text.mjs';
import { matchesEnding } from '../server/orders.mjs';

export function rawTurns(state, session) {
  if (!/^[\w-]+$/.test(session || '')) return [];
  const file = path.join(state, 'raw-sessions', session + '.json');
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return []; }
  if (data?.id !== session || !Array.isArray(data.messages)) return [];
  const rows = [];
  for (const [i, message] of data.messages.entries()) {
    if (!message || !['user', 'assistant'].includes(message.role) || typeof message.text !== 'string') continue;
    const { role, text, ts, clientId } = message;
    rows.push({ session_key: 'raw:' + session, seq: i + 1, role,
      ...(role === 'user' && typeof clientId === 'string' && clientId ? { clientId } : {}),
      origin: role === 'user' ? 'human' : 'assistant', text, timestamp: ts, local: true });
  }
  return rows;
}

// A run may have several orders. An interrupted run kept the opening
// message, never proof of a later steer, an answer, or a transcript turn.
export function interruptedOrders(db) {
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='endings'").get();
  if (!has) return () => undefined;
  const columns = db.prepare('PRAGMA table_info(endings)').all().map(col => col.name);
  if (!['prompt','metadata','run','session','engine','note'].every(name => columns.includes(name)))
    return () => undefined;
  const get = db.prepare('SELECT prompt,metadata,note FROM endings WHERE run=? AND engine=? AND session=?');
  return (cast, metadata) => {
    if (!cast.session || !metadata.castID) return;
    const row = get.get(cast.run, cast.engine, cast.session);
    if (typeof row?.prompt !== 'string') return;
    try {
      if (!matchesEnding(cast, metadata, row.prompt, JSON.parse(row.metadata)?.castID)) return;
    } catch { return; }
    return { text: row.prompt, stopped: row.note === YOU_STOPPED };
  };
}
