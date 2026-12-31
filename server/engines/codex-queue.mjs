import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { querySqliteJson } from './sqlite.mjs';

const quote = s => "'" + String(s).replaceAll("'", "''") + "'";
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && !!a && a.toLowerCase() === b.toLowerCase();
const uncertain = 'Couldn’t confirm delivery. Check this room in Codex before casting again.';

// Only a refusal to open this exact room is proof that no input was sent.
// In particular -32600 alone also means many unrelated things.
export function hasOtherWriter(error, threadId) {
  const found = /^thread (\S+) already has an active writer\.?$/i.exec(error?.message || '');
  return same(found?.[1], threadId);
}

export async function pendingInputs(client, threadId) {
  const inputs = [];
  let cursor;
  do {
    const page = await client.request('thread/queue/list', { threadId, cursor, limit: 100 }, 6000);
    inputs.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor);
  return inputs;
}

// A hard exit leaves the lock file and inProgress row behind. On the Mac
// check whether anyone actually holds the exclusive lock. Darwin's O_SHLOCK
// is in sys/fcntl.h, but Node only exports O_NONBLOCK. Never create, remove
// or wait on the file. An unreadable lock is not evidence of a crash.
function hasWriter(history, id) {
  const file = path.join(path.dirname(history), 'thread-writer-locks', id + '.lock');
  if (process.platform !== 'darwin') return fs.existsSync(file);
  const O_SHLOCK = 0x10;
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW | O_SHLOCK);
    fs.closeSync(fd);
    return false;
  } catch (error) {
    return error.code !== 'ENOENT';
  }
}

// Another app-server reports someone else's live turn as "interrupted".
// Only show a live room when both its latest turn and writer agree.
export async function liveThreads(history, ids) {
  const candidates = ids.filter(id => /^[\da-f-]+$/i.test(id));
  if (!candidates.length) return new Set();
  // The activity light is optional. Never hold up the list of rooms on a
  // busy history database. The Wand also knows its own live turns.
  let db;
  try {
    db = new DatabaseSync(history, { readOnly: true });
    const rows = db.prepare(`
      SELECT thread_id FROM thread_turns t
      WHERE thread_id IN (${candidates.map(() => '?').join(',')}) AND status='inProgress'
      AND rollout_ordinal=(SELECT max(rollout_ordinal) FROM thread_turns WHERE thread_id=t.thread_id)`).all(...candidates);
    return new Set(rows.map(r => r.thread_id).filter(id => hasWriter(history, id)));
  } catch {
    return new Set();
  } finally {
    db?.close();
  }
}

// Follow the queue receipt into its exact turn. Reading the last turn or
// matching the prompt would claim a different cast when words repeat.
async function savedTurn(history, threadId, clientId) {
  const rows = await querySqliteJson(history, `
    SELECT t.turn_id, t.status, t.error_json, a.item_json
    FROM thread_items u JOIN thread_turns t USING(thread_id,turn_id)
    LEFT JOIN thread_items a ON a.thread_id=t.thread_id AND a.turn_id=t.turn_id
      AND a.item_type='agentMessage' AND a.rollout_ordinal>u.rollout_ordinal
    WHERE u.thread_id=${quote(threadId)} AND u.item_type='userMessage'
      AND json_extract(u.item_json,'$.clientId')=${quote(clientId)} COLLATE NOCASE
    ORDER BY a.rollout_ordinal`);
  if (!rows.length) return null;
  const { turn_id: id, status, error_json } = rows[0];
  return { id, status, error: JSON.parse(error_json || 'null'),
    items: rows.filter(r => r.item_json).map(r => JSON.parse(r.item_json)) };
}

// If the other app closes before pickup, resume alone leaves the queue
// untouched. Claim only our receipt, only at the front, and only after
// Codex gives us the room. Never send another copy of the input.
export async function pickUp(client, threadId, receipt, signal) {
  const { thread } = await client.request('thread/resume', { threadId, excludeTurns: true });
  if (signal.aborted || thread?.id !== threadId || thread.status?.type !== 'idle') return;
  const [first] = await pendingInputs(client, threadId);
  if (signal.aborted || first?.id !== receipt.id || !same(first.clientUserMessageId, receipt.clientUserMessageId)) return;
  const result = await client.request('thread/queue/start', { threadId, queuedSubmissionId: first.id });
  return result?.turn?.id;
}

// Codex owns the durable queue and consumes it in the existing conversation,
// including when the writer has the room open but is between turns.
export async function queueWithWriter({ client, history, threadId, input, clientId }) {
  let receipt;
  try {
    const result = await client.request('thread/queue/add', {
      threadId, input, clientUserMessageId: clientId,
    });
    receipt = result?.queuedSubmission;
  } catch (error) {
    if (error.rpcError) {
      throw new Error('This room is open in Codex on the Mac. Codex couldn’t queue your order. Try again when the room is free.');
    }
    // A lost acknowledgement is not permission to send a second copy.
    receipt = await pendingInputs(client, threadId).then(list =>
      list.find(q => same(q.clientUserMessageId, clientId))).catch(() => null);
    if (!receipt && await savedTurn(history, threadId, clientId)) {
      receipt = { clientUserMessageId: clientId };
    }
  }
  if (!same(receipt?.clientUserMessageId, clientId)) throw new Error(uncertain);
  const queuedSubmissionId = receipt.id;
  const cancel = new AbortController();
  let ownedTurn;
  return {
    async remove() {
      if (ownedTurn) {
        await client.request('turn/interrupt', { threadId, turnId: ownedTurn }, 4000);
        return true;
      }
      if (!queuedSubmissionId) return false;
      const result = await client.request('thread/queue/delete', { threadId, queuedSubmissionId }, 4000);
      return result?.deleted === true;
    },
    close() {
      cancel.abort();
      if (ownedTurn) client.request('thread/unsubscribe', { threadId }).catch(() => {});
    },
    async follow(emit) {
      let missingSince = 0;
      let writerGoneSince = 0;
      let checkWriterAt = Date.now() + 15_000;
      const shown = new Set();
      let started = false;
      while (!cancel.signal.aborted) {
        const turn = await savedTurn(history, threadId, clientId);
        if (cancel.signal.aborted) return;
        if (turn) {
          missingSince = 0;
          if (!started) emit({ type: 'status', text: 'Working in Codex on the Mac…' });
          started = true;
          for (const item of turn.items) {
            if (!item.text || shown.has(item.id)) continue;
            shown.add(item.id);
            emit({ type: 'delta', text: item.text, block: item.id });
          }
          if (turn.status === 'failed') throw new Error(turn.error?.message || 'Codex couldn’t finish this order.');
          if (turn.status === 'completed' || turn.status === 'interrupted') {
            return { stopped: turn.status === 'interrupted' };
          }
          // Give Codex time to flush a normal shutdown. Once this cast
          // has a turn, it is never eligible for queue pickup again.
          if (process.platform === 'darwin' && turn.status === 'inProgress' && !hasWriter(history, threadId)) {
            writerGoneSince ||= Date.now();
            if (Date.now() - writerGoneSince >= 10_000) {
              throw new Error('Codex closed before it finished. Your order is in this room. It wasn’t sent again.');
            }
          } else writerGoneSince = 0;
        } else {
          const list = await pendingInputs(client, threadId).catch(() => null);
          if (list?.some(q => q.id === queuedSubmissionId)) {
            missingSince = 0;
            if (!started && !ownedTurn && list[0].id === queuedSubmissionId && Date.now() >= checkWriterAt) {
              checkWriterAt = Date.now() + 60_000;
              try {
                ownedTurn = await pickUp(client, threadId, receipt, cancel.signal);
              } catch (error) {
                if (!hasOtherWriter(error, threadId)) {
                  emit({ type: 'status', text: 'Still queued in Codex. Waiting for this room to reopen…' });
                }
              }
            }
          } else {
            // Dequeue and writing the first user item are separate operations.
            missingSince ||= Date.now();
            if (Date.now() - missingSince > 30_000) throw new Error(uncertain);
          }
        }
        await sleep(2000, undefined, { signal: cancel.signal, ref: false }).catch(() => {});
      }
    },
  };
}
