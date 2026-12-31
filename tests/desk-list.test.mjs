import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createThinkServer } from '../server/app.mjs';

const sample = JSON.parse(fs.readFileSync(new URL('fixtures/glass.json', import.meta.url))).desk;

function temporaryHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wand-rooms-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

async function engineAt(home, engine) {
  const saved = { HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME };
  process.env.HOME = process.env.CODEX_HOME = home;
  try {
    return await import('../server/engines/' + engine + '.mjs?' + randomUUID());
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test('a cold Desk lists Codex without waiting for the app, even if activity cannot be read', async t => {
  const home = temporaryHome(t);
  const codex = await engineAt(home, 'codex');
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  t.after(() => db.close());
  db.exec(`CREATE TABLE threads(id TEXT, name TEXT, preview TEXT, cwd TEXT, updated_at_ms INTEGER,
    archived INTEGER, source TEXT, attached_thread_parent_id TEXT)`);
  const add = db.prepare('INSERT INTO threads VALUES (?,?,?,?,?,?,?,?)');
  const cwd = "/work/Derek's";
  let stamp = Date.now();
  const room = (changes = {}) => {
    const r = { id: randomUUID(), name: null, preview: sample.opening, cwd,
      stamp: stamp++, archived: 0, source: 'vscode', attached: null, ...changes };
    add.run(r.id, r.name, r.preview, r.cwd, r.stamp, r.archived, r.source, r.attached);
    return r.id;
  };
  const oldest = room({ name: 'My own name', source: 'cli' });
  const next = room();
  const newest = room({ cwd: '/work/elsewhere' });
  room({ attached: next });
  room({ archived: 1 });
  room({ preview: '' });
  room({ source: 'exec' });
  room({ source: '{"subagent":{}}' });
  room({ cwd: '/private/tmp/try' });
  let calls = 0;
  t.mock.method(codex.CodexAppServerClient.prototype, 'request', async () => {
    calls++;
    return { data: [] };
  });
  const list = await codex.listSessions({ limit: 2 });
  assert.deepEqual(list.map(r => r.id), [newest, next]);
  assert(list.every(r => !r.running && r.title === sample.title));
  const scoped = await codex.listSessions({ cwd: cwd + '/' });
  assert.deepEqual(scoped.map(r => r.id), [next, oldest]);
  assert.equal(scoped[1].title, 'My own name');
  assert.equal(calls, 0);
  for (let i = 0; i < 200; i++) room();
  assert.equal((await codex.listSessions({ limit: 500 })).length, 200);
  assert.equal((await codex.listSessions({ all: true })).at(-1).id, oldest);
  db.exec('DROP TABLE threads');
  assert.deepEqual(await codex.listSessions(), []);
  assert.equal(calls, 1, 'an unavailable index uses the app');
});

async function desk(t, rootDir, engines) {
  const app = createThinkServer({ rootDir, engines, stateDir: path.join(rootDir, 'state'), port: 0 });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  return async (route, body) => {
    const res = await fetch(origin + '/api/' + route, body ? {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : {});
    const data = await res.json();
    assert.ok(res.ok, JSON.stringify(data));
    return data;
  };
}

test('matching opening words survive a failed refresh, a live turn and a missed start in separate rooms', async t => {
  const rootDir = temporaryHome(t);
  const updatedAt = new Date().toISOString();
  const id = randomUUID();
  const rows = [{ id, updatedAt, title: sample.title }];
  let offline = false, emit;
  const api = await desk(t, rootDir, [
    { id: 'codex', listSessions: async () => {
      if (offline) throw new Error('timed out');
      return rows;
    } },
    { id: 'claude', listSessions: async () => [{ ...rows[0], id, title: sample.title, updatedAt, running: true }] },
    { id: 'antigravity', listSessions: async () => [], startTurn: options => { emit = options.onEvent; } },
  ]);
  const phone = () => api('sessions?limit=60&includeActive=1');
  for (let i = 0; i < 2; i++) {
    await api('chat/send', { engine: 'antigravity', prompt: sample.opening, castID: randomUUID() });
    emit({ type: 'error', error: 'agy acp RPC timeout: session/new' });
  }
  for (const fail of [false, true]) {
    offline = fail;
    const { sessions, activeSessions, warnings } = await phone();
    assert.deepEqual(sessions.map(r => r.engine).sort(), sample.rooms);
    assert(sessions.every(r => r.title === sample.title));
    assert.deepEqual(activeSessions.map(r => r.engine), ['claude']);
    const lost = sessions.find(r => r.failedStart);
    assert.equal(lost.engine, 'antigravity');
    const room = await api('sessions/antigravity/' + lost.id);
    assert.equal(room.messages[0].text, sample.opening);
    assert.equal(room.messages[1].missed, true);
    assert.equal(warnings.length, Number(fail));
  }
  assert.deepEqual((await api('sessions?engine=codex&cwd=' + encodeURIComponent(rootDir))).sessions, []);
  await api('sessions/codex/' + id + '/archive', {});
  assert(!(await phone()).sessions.some(r => r.engine === 'codex'));
  await api('sessions/codex/' + id + '/unarchive', {});
  assert((await phone()).sessions.some(r => r.engine === 'codex'));
  offline = false;
  rows.length = 0;
  assert(!(await phone()).sessions.some(r => r.engine === 'codex'));
  offline = true;
  assert(!(await phone()).sessions.some(r => r.engine === 'codex'));
});

test('Antigravity exiting cleanly during setup never counts as taking an order', async t => {
  const rootDir = temporaryHome(t);
  const bin = path.join(rootDir, '.local/bin');
  fs.mkdirSync(bin, { recursive: true });
  // The provider offers a room, then closes during configuration before the prompt.
  fs.writeFileSync(path.join(bin, 'agy'), `#!/bin/sh
read -r line
echo '{"id":1,"result":{}}'
read -r line
echo '{"id":2,"result":{"sessionId":"empty","modes":{"availableModes":[{"id":"auto"}]}}}'
read -r line
exit 0
`, { mode: 0o700 });
  const agy = await engineAt(rootDir, 'antigravity');
  const events = [];
  const turn = agy.startTurn({ cwd: rootDir, prompt: sample.opening, onEvent: e => events.push(e) });
  const result = await turn.done;
  assert.match(result.error, /closed before/);
  assert.equal(events[0].type, 'error');
  assert(!events.some(e => e.type === 'init'));
});

test('a card opens before the agent finishes starting, and follows its real room on init', async t => {
  const root = temporaryHome(t);
  let emit;
  const api = await desk(t, root, [{
    id: 'antigravity', listSessions: async () => [], startTurn: options => { emit = options.onEvent; },
    getSessionMessages: async ({ id }) => { assert.equal(id, 'real'); return []; },
  }]);
  const order = await api('chat/send', { engine: 'antigravity', prompt: sample.opening, castID: randomUUID() });
  const route = 'sessions/antigravity/' + order.runId;
  const opening = await api(route);
  assert.equal(opening.activeRun.prompt, sample.opening);
  assert.equal(opening.activeRun.runId, order.runId);
  assert.equal(opening.writable, true);
  assert.equal(opening.title, sample.title);
  assert.equal((await api('sessions')).activeSessions[0].id, order.runId);
  emit({ type: 'init', sessionId: 'real' });
  assert.equal((await api(route)).activeRun.sessionId, 'real');
  assert.equal((await api('sessions')).activeSessions[0].id, 'real');
  const saved = JSON.parse(fs.readFileSync(path.join(root,'state/active-runs.json')));
  assert.equal(saved.runs[0].sessionId, 'real');
  assert.equal(saved.runs[0].opening, undefined);
  emit({ type: 'done', text: 'Done' });
});

test('a restart before a room has an address keeps the full opening and queue without guessing delivery', async t => {
  const root = temporaryHome(t);
  const copy = temporaryHome(t);
  let count = 0;
  const agent = { id: 'claude', listSessions: async () => [], startTurn: () => { count++; } };
  const api = await desk(t, root, [agent]);
  const prompt = sample.opening + '\n' + 'The rest of the order. '.repeat(15).trim();
  const { runId } = await api('chat/send', { engine: agent.id, prompt, castID: randomUUID() });
  await api('runs/' + runId + '/queue', { prompt: 'After that', castID: randomUUID() });
  fs.cpSync(path.join(root, 'state'), path.join(copy, 'state'), { recursive: true });
  const after = await desk(t, copy, [agent]);
  const rows = (await after('sessions')).sessions;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, runId);
  assert.equal(rows[0].failedStart, true);
  const { messages } = await after('sessions/claude/' + runId);
  assert.equal(messages[0].text, prompt);
  assert.match(messages[1].error, /confirm delivery/);
  assert.doesNotMatch(messages[1].error, /didn’t reach/);
  assert.equal(messages[2].text, 'After that');
  assert.equal(count, 1);
});
