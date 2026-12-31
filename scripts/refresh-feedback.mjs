#!/usr/bin/env node
// Fill older Wand messages from the verified originals. A turn can hold the
// previous daemon open for hours. While a reload is waiting, its room GETs
// can use these readings without interrupting a single active conversation.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { createBook } from '../server/book.mjs';
import { noteWriter } from '../server/feedback.mjs';
import { digest, textForEngine } from '../server/orders.mjs';
import { sanitizeHumanUserText } from '../server/engines/user-text.mjs';
import { interruptedOrders, rawTurns } from './order-sources.mjs';

const { values } = parseArgs({ options: { 'until-reload': { type: 'string' } } });
const pid = Number(values['until-reload']);
if (values['until-reload'] !== undefined && !(Number.isSafeInteger(pid) && pid > 1)) throw new Error('Expected the current daemon PID.');
const stateDir = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local/state/think');
const db = new DatabaseSync(path.join(stateDir,'orders.sqlite'), { readOnly: true });
db.exec('PRAGMA busy_timeout=3000');
const writer = noteWriter(stateDir, createBook({stateDir}));
const file = process.env.THINK_TRANSCRIPT_INDEX || path.join(os.homedir(),'.local/share/transcript-index/index.db');
const index = fs.existsSync(file) && new DatabaseSync(file,{readOnly:true});
const spoken = index && index.prepare(`SELECT text FROM turns WHERE session_key=? AND +role='user'
  AND origin IN ('cli_input','human','queue_op','attachment') ORDER BY seq`);
const pending = db.prepare(`SELECT c.* FROM casts c WHERE id>? AND c.session IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM failed_starts f WHERE f.cast=c.id) ORDER BY id`);
const empty = digest('');
const interrupted = interruptedOrders(db);
async function live(row) {
  const get = async route => {
    const url = 'http://127.0.0.1:' + Number(process.env.THINK_PORT || 4788) + '/api/' + route;
    const res = await fetch(url, { redirect:'error', signal:AbortSignal.timeout(12000) });
    if (res.ok) return res.json();
  };
  const id = row.metadata.castID;
  const run = (await get('runs/' + encodeURIComponent(row.run)))?.run;
  if (run?.castID === id) return run.prompt;
  const room = await get('sessions/' + encodeURIComponent(row.engine) + '/' + encodeURIComponent(row.session));
  const hits = room?.messages?.filter(m => m.role === 'user' && m.castID === id);
  if (hits?.length === 1) return hits[0].text;
}

async function refresh(since) {
  const rooms = new Map(), verified = [];
  let changed = 0, missed = 0;
  const rows = pending.all(since);
  let cursor = rows.at(-1)?.id ?? since;
  for (const row of rows) {
    row.metadata = JSON.parse(row.metadata);
    if (!row.metadata.castID || row.wire === empty) continue;
    try {
      let text = row.prompt || interrupted(row, row.metadata)?.text;
      const key = row.engine + ':' + row.session;
      if (!text && row.engine === 'raw') {
        if (!rooms.has(key)) rooms.set(key, rawTurns(stateDir, row.session).filter(t => t.role === 'user'));
        text = rooms.get(key).find(t => (!t.clientId || t.clientId === row.metadata.castID) && digest(t.text) === row.wire)?.text;
      } else if (!text && spoken) {
        if (!rooms.has(key)) {
          const lines = new Map();
          for (const turn of spoken.all(key)) {
            const clean = sanitizeHumanUserText(turn.text).replace(/^(?:\[Attached: [^\]\n]+\]\s*)+/, '');
            for (const raw of [turn.text, clean]) lines.set(digest(raw),raw.trim());
          }
          rooms.set(key, lines);
        }
        text = rooms.get(key).get(row.wire);
      }
      if (!text) text = await live(row);
      if (!text || digest(textForEngine(text,row.metadata)) !== row.wire) throw new Error('No matching order.');
      if (writer.refresh(row,text)) changed++;
      verified.push([row,text]);
    } catch {
      missed++;
      cursor = Math.min(cursor, row.id - 1);
    }
  }
  // On the initial pass an earlier message can also refer to a later use.
  if (!since) for (const [row, text] of verified) if (writer.refresh(row,text)) changed++;
  if (changed || !since) console.log(JSON.stringify({ verified: verified.length, changed, missed }));
  return cursor;
}

let cursor = 0;
try {
  do {
    if (pid) {
      try { process.kill(pid, 0); } catch { break; }
    }
    cursor = await refresh(cursor);
    if (pid) await sleep(8000);
  } while (pid);
} finally { writer.close(); db.close(); if (index) index.close(); }
