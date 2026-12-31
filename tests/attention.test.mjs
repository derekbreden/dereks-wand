import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAttentionStore } from '../server/attention.mjs';
import { createThinkServer } from '../server/app.mjs';
import { createOrderStore } from '../server/orders.mjs';
import { YOU_STOPPED } from '../server/engines/user-text.mjs';
import { eventsIn, leads, unfinished } from '../scripts/recall.mjs';
import { interval, destination, redact } from '../public/attention.js';

const event = fields => ({ id: randomUUID(), at: Date.now(), kind: 'tap', ...fields });
const makeBatch = (...events) => ({ app: 'wand', platform: 'web', client: randomUUID(), events });
function tmp(t) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'use-'));
  t.after(() => fs.rmSync(stateDir, { force: true, recursive: true }));
  return stateDir;
}

test('lost acknowledgement, exact spaces, deleted text, restore versus edit, cleanup and bounded ingest', t => {
  const stateDir = tmp(t);
  let now = Date.now();
  const store = createAttentionStore({ stateDir, now: () => now });
  const batch = makeBatch(event({ kind: 'snapshot', text: '(and' }),
    event({ kind: 'edit', text: '    by\n(\n🪄' }), event({ kind: 'edit', text: '' }),
    event({ kind: 'tap', text: 'skip', detail: { accessToken: 'skip', x: 4, raw: { unknown: true } } }));
  assert.equal(store.append(batch).accepted, 4);
  store.close();
  const next = createAttentionStore({ stateDir, now: () => now });
  t.after(() => next.close());
  assert.equal(next.append(batch).accepted, 0);
  for (const invalid of [makeBatch(event(), event({ at: -1 })), makeBatch(...Array.from({length:65}, () => event())),
    makeBatch(event({ text: 'X'.repeat(250001), kind: 'edit' })), makeBatch(event({ id: 'short' })),
    { ...batch, client: null }]) assert.throws(() => next.append(invalid), { statusCode: 400 });
  assert.equal(fs.statSync(path.join(stateDir,'attention.sqlite')).mode & 0o777, 0o600);
  const events = eventsIn(stateDir, { since: 0 }).reverse();
  assert.deepEqual(events.map(e => e.text), ['(and','    by\n(\n🪄','',undefined]);
  assert.deepEqual(events.at(-1).detail, { x: 4 });
  now += 91 * 86400000;
  next.append(makeBatch(event({ at: now })));
  assert.equal(eventsIn(stateDir, { since: 0 }).length, 1);
});

test('store rotates early under byte pressure, keeps newest independent revisions', t => {
  const stateDir = tmp(t);
  const store = createAttentionStore({ stateDir, maxBytes: 120 * 1024 });
  t.after(() => store.close());
  for (let i = 0; i < 7; i++) store.append(makeBatch(...Array.from({ length: 50 }, () =>
    event({ kind: 'edit', text: randomBytes(250).toString('hex') }))));
  const remaining = eventsIn(stateDir, { since: 0, limit: 500 });
  assert.ok(remaining.length < 350 && remaining.length > 0);
  assert.equal(remaining[0].seq, 350);
});

test('remote history is write only, requires the right origin, app and bearer, with separate PoeticI authority', async t => {
  const rootDir = tmp(t), stateDir = path.join(rootDir, 'private');
  const app = createThinkServer({ stateDir, rootDir, engines: [], port: 0, publicUrl: 'https://example.org' });
  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  t.after(() => app.close());
  const url = 'http://127.0.0.1:' + app.server.address().port;
  const writer = 'pai_' + randomBytes(32).toString('base64url');
  fs.writeFileSync(path.join(stateDir, 'poetici-writer.sha256'), createHash('sha256').update(writer).digest('hex'));
  const incoming = { ...makeBatch(event({ kind: 'edit', text: 'unsent words' })), app: 'poetici', platform: 'ios' };
  const headers = { Origin: 'https://example.org', 'CF-Connecting-IP': '203.0.113.4', Authorization: 'Bearer ' + writer };
  const post = (body, opts = headers) => fetch(url + '/api/attention', { method: 'POST', headers: opts, body: JSON.stringify(body) });
  assert.equal((await post(incoming, { ...headers, Authorization: 'Bearer invalid' })).status, 401);
  assert.equal((await post(incoming, { ...headers, Origin: 'https://offsite.example' })).status, 403);
  assert.equal((await post(makeBatch(event()))).status, 403);
  assert.equal((await post(incoming)).status, 200);
  assert.equal((await fetch(url + '/api/bootstrap', { headers })).status, 401);
  assert.equal((await fetch(url + '/api/attention', { headers })).status, 401);
  assert.equal((await fetch(url + '/api/attention')).status, 404);
  const pair = app.auth.createPairingToken();
  const paired = app.auth.redeemPairingToken(pair.token);
  const phone = { ...headers, Authorization: 'Bearer ' + paired.deviceToken };
  assert.equal((await post(makeBatch(event()), phone)).status, 200);
  const info = await fetch(url + '/api/bootstrap', { headers: phone });
  assert.equal(info.status, 200);
  assert.doesNotMatch(await info.text(), /unsent words/);
  assert.equal((await post(makeBatch(event()), {})).status, 200);
  assert.equal(eventsIn(stateDir, { since: 0 }).length, 3);
});

test('sibling replies remain leads, transient quote id, later words and visible blocks are distinct', () => {
  const rows = [
    { role: 'user', text: 'What about the trees?', timestamp: '2026-01-02T00:00:00Z' },
    { role: 'assistant', text: 'I will look.', timestamp: '2026-01-02T00:00:10Z' },
    { role: 'assistant', text: 'Two cherries bloomed early.\n\nDid you want the pink ones?\n\nThe map of the orchard grew.\n\n[Map of the gardens](http://localhost:4777/dev/garden.html)', timestamp: '2026-01-02T00:01:00Z' },
    { role: 'user', text: 'Yes. The map of the orchard grew.', timestamp: '2026-01-02T00:02:00Z' },
  ].map((r, i) => ({...r, seq: i, session_key: 'claude:theRoom'}));
  const base = { at: Date.now(), engine: 'claude', session: 'theRoom' };
  const evidence = [
    { ...base, kind: 'quote', text: 'Did you want the pink ones?', message: 'stream-pending-xx' },
    { ...base, kind: 'quote', text: 'Two cherries bloomed early.', session: 'other' },
    { ...base, kind: 'visible', detail: { cue: 'Two cherries bloomed early.', top: 0, bottom: 25 } },
    { ...base, kind: 'open', target: '/api/local/dev/garden.html' },
  ];
  const list = leads(rows, evidence)[0];
  assert.equal(list.passages.length, 2);
  assert.equal(list.passages[0].hits[0].kind, 'link tapped');
  assert.equal(list.passages[1].hits[0].kind, 'block on screen');
  assert.equal(leads(rows, evidence, { find: 'cherries' })[0].seq, 2);
  assert.equal(leads(rows, evidence, { all: true })[0].passages[1].hits[0].kind, 'quoted words');
});

test('visible ranges exclude clipped and off-screen areas. URLs and draft cues omit credentials', () => {
  const rect = { top: 0, left: 12, bottom: 800, right: 420, height: 800 };
  assert.deepEqual(interval(rect, { top: 200, bottom: 400, left: 0, right: 430 }), { top: 25, bottom: 50 });
  assert.equal(interval(rect, { ...rect, top: 800 }), undefined);
  assert.equal(interval(rect, { ...rect, left: 500 }), undefined);
  const origin = 'https://example.org';
  assert.equal(destination('/api/local/dev/where.html?secret#anchor', origin), '/api/local/dev/where.html#anchor');
  assert.equal(destination('/api/local/dev/where.html#token=hidden', origin), '/api/local/dev/where.html');
  assert.equal(destination('/pair?token=hidden', origin), '');
  assert.equal(destination('https://example.net/private?token=secret', origin), 'https://example.net');
  assert.equal(redact('  🪄\n(\n  I'), '  🪄\n(\n  I');
  assert.doesNotMatch(redact('Bearer hidden https://me:hidden@example.net/?url=hidden password=hidden'), /hidden/);
});

test('an old quote, another reply, a clipped cue and a similarly named file cannot stand in for this passage', () => {
  const text = 'The orchard on the hill. [Map](http://localhost:4777/dev/garden.html)';
  const rows = [1,2].flatMap(n => [
    { role: 'user', text: 'Which?', timestamp: '2026-01-0' + n + 'T00:00:00Z' },
    { role: 'assistant', text, message: 'answer' + n, timestamp: '2026-01-0' + n + 'T00:01:00Z' },
  ]).map((r, i) => ({...r, seq:i, session_key:'claude:here'}));
  const base = { at: Date.now(), engine:'claude',session:'here' };
  const evidence = [
    { ...base, kind:'quote', at:Date.parse('2026-01-01T12:00:00Z'), text },
    { ...base, kind:'visible', detail:{ cue:text, top:80 } },
    { ...base, kind:'visible', detail:{ cue:text, top:0, hash:'different' } },
    { ...base, kind:'open', target:'/api/local/dev/garden.html.bak' },
  ];
  const remaining = leads(rows, evidence);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].seq, 3);
  assert.deepEqual(remaining[0].passages[0].hits, []);
  assert.equal(leads(rows, [{...base, kind:'quote', text}]).length, 2);
});

test('another section, another room and his own quoted text do not establish receipt', () => {
  const room = 'claude:here';
  const rows = [{ role: 'assistant', timestamp: '2026-01-02T00:00:00Z',session_key: room,
    text: 'See [the orchard](http://localhost:4777/dev/garden.html#orchard)\n\nSee [the stables](http://localhost:4777/dev/garden.html#stables)' }];
  const evidence = [
    { kind:'open', at:Date.now(), engine:'codex', session:'other', target:'/api/local/dev/garden.html#orchard' },
    { kind:'quote', at:Date.now(), engine:'claude', session:'here', detail:{role:'user'}, text:'See the stables' },
  ];
  const passages = leads(rows, evidence)[0].passages;
  assert.equal(passages.length, 2);
  assert.deepEqual(passages.find(p => p.passage.includes('stables')).hits, []);
  assert.equal(passages.find(p => p.passage.includes('orchard')).hits[0].kind, 'destination opened elsewhere');
  assert.equal(leads(rows,evidence,{active:[room]}).length, 0);
});

test('with no search term the limited list still shows the answer just above and below a quoted cluster', () => {
  const rows = Array.from({length: 40}, (_, i) => ({ session_key: 'claude:room' + i,
    role: 'assistant', seq: i, timestamp: new Date(1700000000000 + i * 1000).toISOString(),
    text: 'Another interesting item ' + i }));
  rows[0].text = Array.from({length:9}, (_, i) => '[Map ' + i + '](https://example.com/' + i + ')').join('\n\n') +
    '\n\nThe first tree has borne fruit.\n\n**Two questions**\n1. Do you need the pink one?\n2. Shall I bring it?\n\nThe last tree has a single bloom.';
  const quotes = ['Do you need the pink one?', 'Shall I bring it?'].map(text => ({
    kind:'quote', engine:'claude', session:'room0', at:Date.now(), text }));
  const out = leads(rows, quotes, { limit: 5 });
  assert.equal(out.length, 5);
  assert.deepEqual(out[0].passages.slice(0, 2).map(p => p.passage), ['The first tree has borne fruit.', 'The last tree has a single bloom.']);
  assert.equal(out[1].seq, 39);
});

test('orders with an error can have a room. A queued order without one is still in progress', () => {
  const runs = ['error','queued','done','running','interrupted'].map((status,i) => ({runId:String(i),status}));
  const casts = runs.map(({runId},i) => ({id:i,run:runId,created:1700000000000,engine:'codex',session:i===1?null:'a'}));
  assert.deepEqual(unfinished(casts,runs).map(c=>c.cast), [0,4]);
});

// Exercise the command against the real on-disk formats, after the run list
// has turned over. Do not depend on the owner's stores or daemon.
function recallFixture(t) {
  const stateDir = tmp(t), index = path.join(stateDir, 'index.db');
  const db = new DatabaseSync(index);
  db.exec(`CREATE TABLE sessions(session_key TEXT PRIMARY KEY,session_id TEXT,is_subagent INTEGER);
    CREATE TABLE turns(session_key TEXT,seq INTEGER,role TEXT,origin TEXT,timestamp TEXT,text TEXT);
    CREATE INDEX idx_turns_timestamp ON turns(timestamp);`);
  const store = createOrderStore({ stateDir, transcriptIndex: index });
  t.after(() => { db.close(); store.close(); });
  const time = Date.now(), iso = seq => new Date(time - 60000 + seq).toISOString();
  function say(room, seq, role, text, origin = role === 'user' ? 'human' : 'assistant') {
    const key = 'claude:' + room;
    db.prepare('INSERT OR IGNORE INTO sessions VALUES (?,?,0)').run(key, room);
    db.prepare('INSERT INTO turns VALUES (?,?,?,?,?,?)').run(key, seq, role, origin, iso(seq), text);
  }
  function cast(sessionId, prompt, extra = {}) {
    const run = { runId: randomUUID(), sessionId, engine: 'claude', startedAt: iso(0), finishedAtMs: time,
      status: 'error', events: [], prompt, metadata: { castID: randomUUID() }, ...extra };
    store.record(run, prompt, run.metadata);
    return run;
  }
  function runs(list) {
    fs.writeFileSync(path.join(stateDir, 'active-runs.json'), JSON.stringify({ runs: list }));
  }
  runs([]);
  function read(...args) {
    return JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/recall.mjs', import.meta.url)), '--json', ...args], {
      env: { ...process.env, NODE_NO_WARNINGS: '1', THINK_STATE_DIR: stateDir, THINK_TRANSCRIPT_INDEX: index },
    }));
  }
  return { read, cast, store, say, runs, stateDir };
}

test('a reply above a selection is not a reply below it, even outside the Wand', t => {
  const { read, say } = recallFixture(t);
  say('old', 619, 'user', 'Fix the title');
  say('old', 620, 'assistant', 'The title is fixed.');
  say('old', 621, 'user', '[Attached: sample.png]\n\nPlease fix ([[deeply]])\n\n(\n' + 'more '.repeat(35) + 'smudges', 'cli_input');
  say('old', 622, 'user', 'And on my phone too');
  say('old', 623, 'assistant', '::browser-complete{title="Checked the phone"}');
  say('other', 1, 'user', 'In another room');
  const before = read('--room', 'old', '--all');
  assert.deepEqual(before.incomplete.map(c => c.seq).sort(), [621,622]);
  assert.equal(before.candidates[0].seq, 620);
  const [found] = read('--find', 'smudges').incomplete;
  assert.equal(found.seq, 621);
  assert.match(found.prompt, /smudges/);
  assert.equal(found.attached, true);
  say('old', 624, 'assistant', 'The phone and desktop now agree.');
  const after = read('--room', 'old', '--find', 'smudges');
  assert.equal(after.incomplete.length, 0);
  assert.equal(after.candidates[0].seq, 624);
  assert.deepEqual(after.candidates[0].requests.map(q => q.seq), [621,622]);
});

test('recover rejected, interrupted and queued work when the live list has rotated. A repeat is a lead, not an answer', t => {
  const { read, say, store, cast } = recallFixture(t);
  const first = cast('open', 'One more thing');
  const pending = { id: 'q_waiting', castID: randomUUID(), prompt: 'And a third one', queuedAt: first.startedAt };
  store.finish(first, '', 'Did not start', [pending]);
  const again = cast('different', first.prompt, { status: 'done' });
  store.finish(again, 'I did it.');
  say('different', 1, 'user', first.prompt);
  say('different', 2, 'assistant', 'I did it.');
  const cut = cast('started', 'Check the garden', {events:[{ type:'delta' }]});
  say('started', 1, 'user', cut.prompt);
  say('started', 2, 'assistant', 'I will check it.');
  store.finish(cut, '', 'Connection lost', [{...pending,id:'q_other',prompt:'And the gate',castID:randomUUID()}]);
  const list = read().incomplete;
  assert.equal(list.length, 4);
  assert.deepEqual(list.find(c => c.cast === 1).sameText.map(c => c.cast), [2]);
  assert.equal(list.find(c => c.cast === 3).prompt, cut.prompt);
  assert.deepEqual(read('--find', 'gate').incomplete.map(c => c.queueId), ['q_other']);
  assert.deepEqual(read('--room','open').incomplete.map(c => c.prompt).sort(), ['And a third one',first.prompt]);
});

test('explicit stop, ongoing work, a plain interruption and a failed quote keep separate evidence', t => {
  const { read, say, store, cast, runs } = recallFixture(t);
  const stopped = cast('stop', 'Leave this alone', { status:'stopped', note:YOU_STOPPED });
  say('stop', 1, 'user', stopped.prompt);
  store.finish(stopped, '');
  const running = cast('active', 'Still working');
  say('active', 1, 'user', running.prompt);
  runs([{ runId:running.runId, engine:'claude', sessionId:'active', status:'running' }]);
  const interrupted = cast('break', 'Later please', { status:'stopped', note:'The Mac restarted before this finished.' });
  store.finish(interrupted, '');
  say('break', 1, 'user', interrupted.prompt);
  const quote = cast('quote', 'then y?', {metadata:{ quotes:[{ id:randomUUID(),excerpt:'what happened' }] },events:[{ type:'delta' }]});
  store.finish(quote, 'Looking.', 'Offline');
  const list = read('--all').incomplete;
  assert.deepEqual(list.map(c => c.cast).sort(), [3,4]);
  assert.equal(list.find(c => c.cast===4).status,'error');
  say('stop', 2, 'user', 'A new request');
  say('stop', 3, 'assistant', 'A new answer');
  assert.deepEqual(read('--room','stop').candidates[0].requests.map(q => q.seq), [2]);
});

test('a deliberate stop remains searchable history when a different room repeats only part of the order', t => {
  const { read, say, store, cast } = recallFixture(t);
  const first = cast('both', 'Check the phone and also the original wording', { status:'stopped', note:YOU_STOPPED });
  say('both', 1, 'user', first.prompt);
  store.finish(first, '', '', [{ id:'q', prompt:'Do not recover this as pending' }]);
  say('phone', 1, 'user', 'Check the phone');
  say('phone', 2, 'assistant', 'The install was verified.');
  const ordinary = read();
  assert.deepEqual(ordinary.incomplete, []);
  assert.equal(ordinary.stopped, undefined);
  for (const args of [['--all'], ['--room', 'both'], ['--find', 'original wording']]) {
    const { stopped, incomplete } = read(...args);
    assert.deepEqual(incomplete, []);
    assert.deepEqual(stopped.map(s => [s.cast, s.seq, s.status, s.prompt]), [[1,1,YOU_STOPPED,first.prompt]]);
  }
  assert.deepEqual(read('--find','nothing here').stopped, []);
  const failed = cast('different', first.prompt);
  store.finish(failed, '', 'Offline');
  assert.equal(read().incomplete[0].sameText, undefined);
});

test('a transcript ending can identify a single cast without inferring who stopped it', t => {
  const { read, say, cast } = recallFixture(t);
  const first = cast('old', 'The phone and the picture');
  say('old', 1, 'user', first.prompt);
  say('again', 1, 'user', 'The phone');
  say('again', 2, 'assistant', 'I checked the phone.');
  const lookup = () => read('--find', 'picture');
  const result = lookup();
  assert.deepEqual(result.stopped, []);
  assert.deepEqual(result.incomplete.map(c => [c.cast, c.seq, c.status]), [[1,1,'no later reply indexed']]);
  cast('old', first.prompt);
  assert.equal(lookup().incomplete[0].cast, undefined);
});

test('an old quote error survives without an ending. Two steers share a run but only one queue', t => {
  const { read, say, store, cast, stateDir } = recallFixture(t);
  const first = cast('old', 'For my brother', {
    metadata: { quotes: [{ id:randomUUID(), author:'Claude', excerpt:'Where?' }] }, events:[{ type:'delta' }],
  });
  store.record(first, 'For my sister too', { castID:randomUUID() });
  say('old', 1, 'user', first.prompt + '\n\nQuote 1 · "Claude"');
  say('old', 2, 'user', 'For my sister too');
  say('old', 3, 'assistant', 'I’ll look.');
  store.finish(first, '', 'Offline', [{ id:'q1', prompt:'And the map?', queuedAt:first.startedAt }]);
  assert.deepEqual(read().incomplete.map(i => i.prompt), [first.prompt,'And the map?', 'For my sister too']);
  const old = new DatabaseSync(path.join(stateDir, 'orders.sqlite'));
  old.exec('DROP TABLE ending_queues; DROP TABLE endings; DROP TABLE failed_starts');
  old.close();
  assert.deepEqual(read().incomplete.map(i => i.prompt), [first.prompt, 'For my sister too']);
});

test('through the local server, pending follow-ups outlive an engine error without a second send', async t => {
  const { stateDir, runs, read } = recallFixture(t);
  const turns = [];
  const engine = {
    id: 'claude', startTurn({ onEvent }) { turns.push(onEvent); return {}; },
    getStatus: async () => ({ id:'claude', ok:true, models:[] }),
  };
  const app = createThinkServer({ stateDir, rootDir:tmp(t), engines:[engine], port:0 });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  async function send(route, prompt) {
    const res = await fetch(origin + '/api/' + route, { method:'POST', headers:{ Origin: origin,'Content-Type':'application/json' },
      body: JSON.stringify({ engine:'claude', prompt, castID:randomUUID() }) });
    const json = await res.json();
    assert.ok(res.ok, JSON.stringify(json));
    return json;
  }
  const { runId } = await send('chat/send', 'Look at the first picture');
  turns[0]({ type:'init', sessionId:'photos' });
  turns[0]({ type:'delta', text:'I’ll look.' });
  await send('runs/' + runId + '/queue', 'Now compare both pictures');
  assert.deepEqual(read().incomplete, []);
  turns[0]({ type:'error', error:'Offline' });
  runs([]);
  const { incomplete } = read('--room', 'photos');
  assert.deepEqual(incomplete.map(c => c.prompt), ['Look at the first picture', 'Now compare both pictures']);
  assert.equal(turns.length, 1);
});
