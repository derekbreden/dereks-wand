#!/usr/bin/env node
// Read the cast from the Wand itself. The words passed on the command line
// are a selection, never an instruction to change the message.
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { noteWriter } from '../server/feedback.mjs';
import { createBook } from '../server/book.mjs';
import { digest, textForEngine } from '../server/orders.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true,
  options: { cast: { type: 'string' }, session: { type: 'string' }, occurrence: { type: 'string' }, layer: { type: 'string' } } });
const [kind, phrase] = positionals;
const replacement = kind === 'rewrite' ? positionals[2] : undefined;
const note = positionals.at(-1);
async function readCast(row) {
  if (values.cast && row.prompt) return row.prompt;
  const base = 'http://127.0.0.1:' + Number(process.env.THINK_PORT || 4788) + '/api/';
  async function read(route) {
    const response = await fetch(base + route, { redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (response.ok) return response.json();
  }
  const { castID } = row.metadata;
  const { run } = await read('runs/' + encodeURIComponent(row.run)) ?? {};
  if (!values.cast && (run?.status !== 'running' || run.sessionId !== row.session)) {
    throw new Error('No active Wand turn for this session. Use --cast with the order’s UUID for an older message.');
  }
  if (row.prompt) return row.prompt;
  if (castID && run?.castID === castID) return run.prompt;
  const room = await read('sessions/' + encodeURIComponent(row.engine) + '/' + encodeURIComponent(row.session));
  const found = room?.messages?.filter(m => m.role === 'user' && castID && m.castID === castID);
  if (found?.length !== 1) throw new Error('Could not find this cast in its room.');
  return found[0].text;
}
try {
  if (!phrase || positionals.length !== (kind === 'clear' ? 2 : kind === 'rewrite' ? 4 : 3)) {
    throw new Error('Usage: node scripts/feedback.mjs [--cast ID | --session ID] [--occurrence N] implicit|keep|repeat|rewrite|clear "exact words" [replacement for rewrite] [why]');
  }
  const env = process.env;
  const session = values.session || (env.CLAUDECODE && env.CLAUDE_CODE_SESSION_ID)
    || env.CODEX_THREAD_ID || env.ANTIGRAVITY_ROOT_CONVERSATION_ID || env.ANTIGRAVITY_CONVERSATION_ID
    || env.CLAUDE_CODE_SESSION_ID || env.OPENCODE_SESSION_ID;
  if ((!session && !values.cast) || (values.session && values.cast)) throw new Error('Provide one session ID or cast UUID.');
  const stateDir = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local/state/think');
  const writer = noteWriter(stateDir, createBook({ stateDir }));
  try {
    const cast = writer.find({ session, castID: values.cast });
    const text = await readCast(cast);
    if (typeof text !== 'string' || digest(textForEngine(text, cast.metadata)) !== cast.wire) throw new Error('Could not verify the original order.');
    const marks = writer.mark(cast, text, { kind, phrase, note, replacement, layer: values.layer, occurrence: values.occurrence && Number(values.occurrence) });
    console.log('Saved ' + marks.length + ' note(s) on cast ' + cast.metadata.castID + '.');
  } finally { writer.close(); }
} catch (err) { console.error(err.message); process.exitCode = 1; }
