import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createThinkServer } from '../server/app.mjs';
import { openingFiles, openingWords } from '../server/desk.mjs';
import { createOrderStore } from '../server/orders.mjs';
import { PRESETS } from '../server/presets.mjs';

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wand-desk-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function fixture(t, engineId = 'claude') {
  const rootDir = directory(t);
  const stateDir = path.join(rootDir, 'state');
  const turns = [], messages = [], summaries = [], calls = [];
  const engine = {
    id: engineId,
    getStatus: async () => ({ id: engineId, ok: true, models: [] }),
    listSessions: async () => summaries,
    async getSessionMessages({ id }) {
      calls.push(['read', id]);
      if (messages.unavailable) throw new Error('Provider is offline');
      return messages;
    },
    async setTitle(id) { calls.push(['rename', id]); },
    async setArchived(id) { calls.push(['archive', id]); },
    startTurn({ onEvent, sessionId, prompt }) {
      turns.push({ emit: onEvent, sessionId, prompt });
      return { steer: async () => ({ ok: true }) };
    },
  };
  let app, url;
  async function restart() {
    if (app) await app.close();
    app = createThinkServer({ engines: [engine], rootDir, stateDir, port: 0, presets: PRESETS });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    url = 'http://127.0.0.1:' + app.server.address().port;
  }
  await restart();
  t.after(() => app.close());
  async function api(route, body, method = body ? 'POST' : 'GET') {
    const res = await fetch(url + '/api/' + route, {
      method, headers: { Origin: url, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const json = await res.json();
    assert.ok(res.ok, JSON.stringify(json));
    return json;
  }
  const upload = async (name, body) => (await fetch(url + '/api/attachments', { method: 'POST', body,
    headers: { Origin: url, 'Content-Type': 'image/png', 'X-Attachment-Name': name } })).json();
  const send = (prompt, sessionId, extras = {}) => api('chat/send',
    { engine: engineId, prompt, sessionId, effort: 'max', castID: randomUUID(), ...extras });
  return { turns, messages, summaries, calls, restart, api, upload, send, rootDir, stateDir };
}

test('room names preserve spelling, punctuation, a chosen space and grapheme boundaries', () => {
  for (const words of ['Permyate more', 'permute more', 'tokeninzation', 'token in zation',
    'I know ( as you do ) my self', 'a  kin', '[[ni]] *rich* ((why))', '`spell`', '01234567']) {
    assert.equal(openingWords(words + '\n\n(\n\nlater'), words);
  }
  assert.equal(openingWords('> Permute more\n\nPermyate more'), 'Permyate more');
  assert.equal(openingWords('(\n\nPlease put PoeticI on my phone'), 'Please put PoeticI on my phone');
  assert.equal(openingWords('a'.repeat(98) + '👩🏽‍🚀🚀'), 'a'.repeat(98) + '…');
});

for (const engine of ['antigravity', 'codex', 'claude', 'raw']) {
  test(engine + ' keeps the opening order through generated summaries, renames, archive and restart', async t => {
    const e = await fixture(t, engine);
    const extras = engine === 'raw' ? { mode: 'raw' } : {};
    const first = 'Permyate more\n\n(';
    const id = randomUUID();
    const route = 'sessions/' + engine + '/' + id;
    const sent = await e.send(first, undefined, extras);
    assert.equal(e.turns[0].prompt, first);
    assert.equal((await e.api('sessions')).sessions[0].title, 'Permyate more');
    e.turns[0].emit({ type: 'init', sessionId: id });
    e.summaries.push({ id, title: 'Permute more', cwd: e.rootDir, updatedAt: new Date().toISOString() });
    const desk = await e.api('sessions?cwd=' + encodeURIComponent(e.rootDir) + '&includeActive=1');
    assert.equal(desk.sessions[0].title, 'Permyate more');
    assert.equal(desk.activeSessions[0].title, 'Permyate more');
    assert.equal(desk.sessions[0].runId, sent.runId);
    e.turns[0].emit({ type: 'done', text: 'Done' });
    await e.restart();
    assert.equal((await e.api(route)).title, 'Permyate more');
    assert.equal((await e.api('sessions')).sessions[0].title, 'Permyate more');
    await e.api(route + '/title', { title: 'my  self' });
    assert.equal((await e.api('sessions')).sessions[0].title, 'my  self');
    await e.api(route + '/archive', { title: 'Permute more', cwd: e.rootDir });
    assert.equal((await e.api('archives')).archived[0].title, 'my  self');
    await e.api(route + '/title', { title: '' });
    assert.equal((await e.api('archives')).archived[0].title, 'Permyate more');
    await e.api(route + '/unarchive', {});
    assert.equal((await e.api(route)).title, 'Permyate more');
  });
}

test('a failed reply stays recent and separate from identical delivered words across a restart', async t => {
  const e = await fixture(t);
  const session = 'phone';
  const route = 'sessions/claude/' + session;
  const first = 'Please put PoeticI on my phone\n\n(';
  const second = 'cord connected\n\n(';
  await e.send(first);
  e.turns[0].emit({ type: 'init', sessionId: session });
  e.turns[0].emit({ type: 'done' });
  const delivered = await e.send(second, session);
  e.turns[1].emit({ type: 'done' });
  e.messages.push({ role: 'user', text: first }, { role: 'user', text: second }, { role: 'assistant', text: 'Done' });
  e.summaries.push({ id: session, title: 'Install PoeticI on phone', updatedAt: '2020-01-01' },
    { id: 'other', title: 'Other room', updatedAt: '2020-01-02' });
  const failed = await e.send(second, session);
  e.turns[2].emit({ type: 'error', message: 'Could not start.' });
  await e.restart();
  const { sessions, activeSessions } = await e.api('sessions');
  assert.equal(sessions[0].title, 'Please put PoeticI on my phone');
  // The room started long ago. Only its last order never arrived.
  assert.equal(sessions[0].failedStart, undefined);
  assert.equal(sessions[0].undelivered, true);
  assert.equal(sessions[0].running, false);
  assert.equal(activeSessions.length, 0);
  const room = await e.api(route);
  assert.equal(room.messages[1].castID, delivered.castID);
  assert.equal(room.messages[3].castID, failed.castID);
  assert.equal(room.messages[3].text, second);
  assert.equal(room.messages[4].text, '');
  assert.equal(room.messages[4].error, 'This didn’t reach Claude. Could not start. Your words went back in the box.');
  assert.equal(room.activeRun, null);
  assert.equal(e.turns.length, 3);
  e.messages.unavailable = true;
  const offline = await e.api(route);
  assert.match(offline.messages[0].text, /load the rest/);
  assert.equal(offline.messages[1].text, second);
  e.messages.unavailable = false;
  await e.api(route + '/archive', {});
  assert.ok(!(await e.api('sessions')).sessions.some(s => s.id === session));
  await e.api(route + '/unarchive', {});
  e.summaries.length = 0;
  assert.equal((await e.api('sessions')).sessions[0].id, session);
  await e.send('Try again', session);
  assert.equal((await e.api('sessions')).activeSessions[0].title, 'Please put PoeticI on my phone');
  e.turns[3].emit({ type: 'done' });
  const later = new Date(Date.now() + 60000).toISOString();
  e.summaries.push({ id: session, updatedAt: later });
  e.messages.push({ role: 'user', text: 'Try again', ts: later });
  assert.equal((await e.api('sessions')).sessions[0].undelivered, undefined);
  assert.equal((await e.api(route)).messages.at(-1).text, 'Try again');
});

test('a room whose last order broke off says so until something newer is there', async t => {
  const e = await fixture(t);
  const id = 'broke-off';
  const row = async () => (await e.api('sessions')).sessions.find(s => s.id === id);
  await e.send('Permyate more');
  e.turns[0].emit({ type: 'init', sessionId: id });
  e.turns[0].emit({ type: 'delta', text: 'Reading.' });
  e.summaries.push({ id, updatedAt: new Date().toISOString() });
  assert.equal((await row()).unfinished, undefined);
  e.turns[0].emit({ type: 'error', message: "You've hit your Fable limit · resets Dec 30 at 4am" });
  await e.restart();
  assert.equal((await row()).unfinished, true);
  assert.equal((await row()).undelivered, undefined);
  // Someone went on in that room from the Mac.
  e.summaries[0].updatedAt = new Date(Date.now() + 3_600_000).toISOString();
  assert.equal((await row()).unfinished, undefined);
  e.summaries[0].updatedAt = new Date().toISOString();
  await e.send('Go on', id);
  assert.equal((await row()).unfinished, undefined);
  e.turns[1].emit({ type: 'done', text: 'Done.' });
  assert.equal((await row()).unfinished, undefined);
  // He stopped this one himself, so it isn't news.
  const stopped = await e.send('Once more', id);
  e.turns[2].emit({ type: 'delta', text: 'So' });
  await e.api('runs/' + stopped.runId + '/stop', {});
  e.turns[2].emit({ type: 'done', stopped: true });
  assert.equal((await row()).unfinished, undefined);
});

test('new room startup failure has a local address and can only be sent afresh by the writer', async t => {
  const e = await fixture(t, 'antigravity');
  const sent = await e.send('[[ni]] again');
  e.turns[0].emit({ type: 'error', error: 'Could not start.' });
  await e.restart();
  const [room] = (await e.api('sessions')).sessions;
  assert.equal(room.title, '[[ni]] again');
  assert.equal(room.id, sent.runId);
  const key = 'antigravity/' + room.id;
  assert.equal((await e.api('sessions/' + key)).messages[0].text, '[[ni]] again');
  await e.api('sessions/' + key + '/title', { title: 'my name' });
  await e.api('sessions/' + key + '/archive', {});
  await e.api('archives/' + key, undefined, 'DELETE');
  assert.deepEqual(e.calls, []);
  assert.equal(e.turns.length, 1);
  await e.send('[[ni]] again', room.id);
  assert.equal(e.turns[1].sessionId, undefined);
  e.turns[1].emit({ type: 'done' });
});

test('words no agent got go back in the box, once, and never over newer ones', async t => {
  const e = await fixture(t, 'antigravity');
  const quotes = [{ id: randomUUID(), excerpt: 'an axiom', replyText: 'word.' }];
  const sent = await e.send('Please spell me your axioms\n\n(', undefined, { quotes });
  e.turns[0].emit({ type: 'error', error: 'agy acp RPC timeout: session/new' });
  const key = 'session:antigravity:' + sent.runId;
  const boxes = async () => (await e.api('drafts')).drafts;
  const back = (await boxes())[key];
  assert.equal(back.text, 'Please spell me your axioms\n\n(');
  assert.equal(back.quotes[0].excerpt, 'an axiom');
  const route = 'sessions/antigravity/' + sent.runId;
  assert.match((await e.api(route)).messages.at(-1).error, /back in the box\.$/);
  // He sends them again from that room. The attempt that failed leaves the Desk.
  await e.api('drafts/' + encodeURIComponent(key), undefined, 'DELETE');
  assert.doesNotMatch((await e.api(route)).messages.at(-1).error, /back in the box/);
  assert.equal((await e.api('sessions')).sessions[0].failedStart, true);
  await e.send('Please spell me your axioms\n\n(', sent.runId, { quotes });
  assert.ok(!(await e.api('sessions')).sessions.some(s => s.id === sent.runId));
  e.turns[1].emit({ type: 'done' });
  // Already on the next words: those stay, and the room keeps the ones that failed.
  const next = await e.send('First');
  await e.api('drafts', { key: 'session:antigravity:' + next.runId, text: 'Second' });
  e.turns[2].emit({ type: 'error', error: 'It broke.' });
  assert.equal((await boxes())['session:antigravity:' + next.runId].text, 'Second');
  const [order, answer] = (await e.api('sessions/antigravity/' + next.runId)).messages;
  assert.equal(order.text, 'First');
  assert.equal(answer.error, 'This didn’t reach Antigravity. It broke.');
});

test('an order queued before startup fails stays readable without being run', async t => {
  const e = await fixture(t);
  const first = await e.send('Permyate more\n\n(');
  const next = randomUUID();
  await e.api('runs/' + first.runId + '/queue', { prompt: 'my  self', castID: next });
  e.turns[0].emit({ type: 'error', error: 'Could not start.' });
  await e.restart();
  const { messages } = await e.api('sessions/claude/' + first.runId);
  assert.equal(messages[0].text, 'Permyate more\n\n(');
  assert.equal(messages[2].text, 'my  self');
  assert.equal(messages[2].castID, next);
  assert.match(messages[3].text, /stayed in the queue/);
  assert.equal(e.turns.length, 1);
});

test('a room opened with only a picture and ( takes its name from the next words he says there', async t => {
  assert.equal(openingFiles([]), '');
  assert.equal(openingFiles([{ mimeType: 'image/jpeg' }, { mimeType: 'image/png' }]), '2 pictures');
  assert.equal(openingFiles([{ mimeType: 'application/pdf' }]), '1 file');
  assert.equal(openingFiles([{ mimeType: 'application/pdf' }, { mimeType: 'image/png' }]), '2 attachments');
  const e = await fixture(t, 'codex');
  const { attachment } = await e.upload('photo.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  const sent = await e.send('(', undefined, { attachments: [attachment] });
  const name = async () => (await e.api('sessions')).sessions[0].title;
  assert.equal(await name(), '1 picture');
  e.turns[0].emit({ type: 'init', sessionId: 'books' });
  await e.api('runs/' + sent.runId + '/steer', { prompt: '`', castID: randomUUID() });
  await e.api('runs/' + sent.runId + '/steer', { prompt: '(\nWhen I described highlighting', castID: randomUUID() });
  assert.equal(await name(), 'When I described highlighting');
  e.turns[0].emit({ type: 'done', text: 'Done' });
  e.summaries.push({ id: 'books', title: 'Generated', cwd: e.rootDir, updatedAt: new Date().toISOString() });
  await e.send('Something else', 'books');
  e.turns[1].emit({ type: 'done', text: 'Done' });
  await e.restart();
  assert.equal(await name(), 'When I described highlighting');
});

test('a wordless opening waits for words through a restart, and a room from elsewhere keeps its name', async t => {
  const e = await fixture(t);
  await e.send('(');
  e.turns[0].emit({ type: 'init', sessionId: 'bare' });
  e.turns[0].emit({ type: 'done', text: 'What would you like?' });
  e.summaries.push({ id: 'bare', title: 'Generated name', updatedAt: '2026-01-02' }, { id: 'desk', title: 'Made at the Mac', updatedAt: '2026-01-01' });
  const names = async () => Object.fromEntries((await e.api('sessions')).sessions.map(s => [s.id, s.title]));
  assert.equal((await names()).bare, 'Generated name');
  await e.restart();
  await e.send('Permyate more\n\n(', 'bare');
  e.turns[1].emit({ type: 'done', text: 'Done' });
  await e.send('Permute more', 'desk');
  e.turns[2].emit({ type: 'done', text: 'Done' });
  assert.deepEqual(await names(), { bare: 'Permyate more', desk: 'Made at the Mac' });
});

test('the old index can recover a verified opening, never a later order or a generated title', t => {
  const stateDir = directory(t);
  const transcriptIndex = path.join(stateDir, 'index.db');
  const index = new DatabaseSync(transcriptIndex);
  index.exec('CREATE TABLE turns(session_key TEXT, seq INTEGER, role TEXT, origin TEXT, text TEXT)');
  const put = index.prepare("INSERT INTO turns VALUES (?,?,'user','cli_input',?)");
  put.run('antigravity:one', 1, 'Permyate more\n\n(');
  put.run('antigravity:two', 1, 'A different opening');
  put.run('antigravity:two', 2, 'Permyate more\n\n(');
  put.run('antigravity:three', 1, '[Attached: picture.png]\nPermyate more\n\n(');
  put.run('codex:four', 1, '[Attached: picture.png]\n(');
  put.run('codex:four', 2, '`');
  put.run('codex:four', 3, '(\nWhen I described highlighting');
  put.run('codex:four', 4, 'Something else');
  index.close();
  let store = createOrderStore({ stateDir, transcriptIndex });
  for (const id of ['one', 'two', 'three']) {
    store.record({ engine: 'antigravity', sessionId: id, runId: 'run_' + id },
      'Permyate more\n\n(', { castID: randomUUID() });
  }
  store.record({ engine: 'codex', sessionId: 'four', runId: 'run_four' }, '(', { castID: randomUUID() });
  store.close();
  store = createOrderStore({ stateDir, transcriptIndex });
  assert.equal(store.desk.title('antigravity', 'one'), 'Permyate more');
  assert.equal(store.desk.title('antigravity', 'two'), '');
  assert.equal(store.desk.title('antigravity', 'three'), 'Permyate more');
  assert.equal(store.desk.title('codex', 'four'), 'When I described highlighting');
  store.close();
});

test('a missed ramble on a quote comes back in its card once, with a clean general box', async t => {
  const e = await fixture(t);
  const q = { id: randomUUID(), excerpt: 'My words', replyText: '(\nWhy?', author: 'Codex',
    spans: [{ start: 2, end: 6, origin: 'transcribed', audioClipId: 'clip' }] };
  const prompt = '(\n> My words\n\nWhy?';
  const sent = await e.send(prompt, undefined, { quotes: [q],
    spans: [{ ...q.spans[0], start: prompt.length - 4, end: prompt.length }] });
  e.turns[0].emit({ type: 'error', error: 'Could not start.' });
  const key = 'session:claude:' + sent.runId;
  const draft = (await e.api('drafts')).drafts[key];
  assert.equal(draft.text, '');
  assert.deepEqual(draft.spans, []);
  assert.equal(draft.quotes.length, 1);
  assert.equal(draft.quotes[0].replyText, q.replyText);
  assert.deepEqual(draft.quotes[0].spans, q.spans);
  assert.match((await e.api('sessions/claude/' + sent.runId)).messages.at(-1).error, /back in the box/);
});

test('a fresh quote of the same line survives a failure of the first one', async t => {
  const e = await fixture(t);
  const first = { id: randomUUID(), excerpt: 'My words', replyText: '(\nWhy?' };
  const next = { ...first, id: randomUUID() };
  const sent = await e.send('(\n> My words\n\nWhy?', undefined, { quotes: [first] });
  const key = 'session:claude:' + sent.runId;
  await e.api('drafts', { key, text: '', quotes: [next] });
  e.turns[0].emit({ type: 'error', error: 'Could not start.' });
  assert.equal((await e.api('drafts')).drafts[key].quotes[0].id, next.id);
  assert.doesNotMatch((await e.api('sessions/claude/' + sent.runId)).messages.at(-1).error, /back in the box/);
});
