import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import test from 'node:test';
import { createThinkServer } from '../server/app.mjs';
import { createArchiveStore } from '../server/archives.mjs';

const now = Date.parse('2026-12-26T22:00:00Z');
const day = 86_400_000;
const iso = time => new Date(time).toISOString();
const room = (id, stamp = now - day) => ({ id, title: 'Room ' + id, updatedAt: iso(stamp), cwd: '/work' });

async function wand(t, engines, beforeStart) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wand-idle-'));
  const stateDir = path.join(rootDir, 'state');
  fs.mkdirSync(stateDir);
  beforeStart?.(stateDir);
  let app, origin;
  async function restart() {
    if (app) await app.close();
    app = createThinkServer({ engines, rootDir, stateDir, port: 0 });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    origin = 'http://127.0.0.1:' + app.server.address().port;
    await nextTurn();
  }
  t.after(async () => {
    await app?.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  });
  await restart();
  async function api(route, body, method = body ? 'POST' : 'GET') {
    const res = await fetch(origin + '/api/' + route, {
      method, headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const data = await res.json();
    assert.ok(res.ok, JSON.stringify(data));
    return data;
  }
  return { api, stateDir, restart };
}

test('without an open Desk the Mac archives every page at 24h, across restarts and beyond 2,000', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const rows = [room('just-under', now - day + 1), room('exact'), room('future', now + day),
    { ...room('live'), running: true }, { id: 'unknown' }, room('missing-time', 0),
    { id: 'invalid', updatedAt: 'invalid' }, ...Array.from({ length: 2001 }, (_, i) => room(i + '-old', now - day - i))];
  const native = [];
  let sweeps = 0;
  const engine = {
    id: 'claude',
    listSessions: async ({ all, limit }) => {
      if (all) sweeps++;
      return all ? rows : rows.slice(0, limit);
    },
    setArchived: async (...args) => native.push(args),
  };
  const { api, stateDir, restart } = await wand(t, [engine,
    { id: 'raw', listSessions: async () => [room('exact', now)] },
    { id: 'offline', listSessions: async () => { throw new Error('offline'); } },
  ], dir => fs.writeFileSync(path.join(dir, 'archived-sessions.json'), JSON.stringify({
    version: 1, archived: [{ ...room('by hand'), engine: 'claude', archivedAt: iso(now - 2 * day) }],
  })));
  const saved = () => createArchiveStore({ stateDir });
  assert.equal(sweeps, 1);
  assert.equal(saved().count(), 2003);
  assert.equal(saved().isArchived('claude', 'exact'), true);
  assert.equal(saved().isArchived('claude', 'just-under'), false);
  assert.equal(saved().isArchived('raw', 'exact'), false);
  t.mock.timers.tick(1);
  await nextTurn();
  assert.equal(sweeps, 2);
  assert.equal(saved().count(), 2004);
  const { archived } = await api('archives');
  assert.equal(archived.find(r => r.id === 'exact').archivedAt, iso(now));
  assert.equal(archived.at(-1).id, 'by hand');
  const route = 'sessions/claude/2000-old';
  await api(route + '/unarchive', {});
  await restart();
  const first = async () => (await api('sessions?engine=claude&limit=1')).sessions[0];
  assert.equal((await first()).title, 'Room 2000-old');
  assert.equal((await first()).cwd, '/work');
  t.mock.timers.setTime(now + day);
  await restart();
  assert.equal((await first()).id, '2000-old');
  t.mock.timers.tick(1);
  await nextTurn();
  assert.equal(saved().isArchived('claude', '2000-old'), true);
  assert.deepEqual(native, []);
});

test('an outside turn with a stale timestamp and a cleared draft start a full day on the Desk', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const busy = { ...room('still working'), running: true };
  const rows = [busy];
  const { api, restart } = await wand(t, [{ id: 'external', listSessions: async () => rows }]);
  t.mock.timers.tick(day);
  assert.equal((await api('sessions')).activeSessions.length, 1);
  busy.running = false;
  rows.push(room('draft'));
  const key = 'session:external:draft';
  await api('drafts', { key, text: 'A quote' });
  await api('drafts/' + encodeURIComponent(key), undefined, 'DELETE');
  assert.deepEqual((await api('sessions')).sessions.map(r => r.updatedAt), [iso(now + day), iso(now + day)]);
  await restart();
  t.mock.timers.tick(day - 1);
  assert.equal((await api('sessions')).sessions.length, 2);
  t.mock.timers.tick(1);
  assert.equal((await api('sessions')).archivedCount, 2);
});

test('fresh work revives automatic entries only. Cached rows are never evidence of idleness', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const rows = [room('external'), room('manual', now), room('fresh', now), room('restore'), room('cast')];
  let offline = false;
  const calls = [];
  const { api } = await wand(t, [{
    id: 'codex', listSessions: async () => {
      if (offline) throw new Error('busy');
      return rows;
    },
    async setArchived(...args) { calls.push(args); return { ok: true }; },
    startTurn: ({ onEvent }) => { onEvent({ type: 'done', text: 'Here.' }); },
  }]);
  assert.equal((await api('bootstrap')).archivedCount, 3);
  await api('sessions/codex/manual/archive', { title: 'My choice' });
  await api('archives/codex/restore', undefined, 'DELETE');
  await api('sessions/codex/restore/unarchive', {});
  await api('chat/send', { engine: 'codex', sessionId: 'cast', prompt: 'Back', castID: randomUUID() });
  rows[0].updatedAt = iso(now);
  rows[1].running = true;
  const desk = await api('sessions');
  assert.deepEqual(desk.sessions.map(r => r.id).sort(), ['cast', 'external', 'fresh', 'restore']);
  assert.deepEqual((await api('archives')).archived.map(r => r.id), ['manual']);
  assert.deepEqual(calls, [['manual', true]]);
  offline = true;
  t.mock.timers.setTime(now + day);
  const fallback = await api('sessions');
  assert.equal(fallback.warnings.length, 1);
  assert.equal(fallback.archivedCount, 1);
  assert.equal(fallback.sessions.length, 4);
});

test('a live or queued turn, its finish, a draft and an undelivered order each keep their own clock', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  let emit;
  const rows = [];
  const { api, restart } = await wand(t, [{
    id: 'claude', listSessions: async () => rows, startTurn: options => { emit = options.onEvent; },
  }]);
  const cast = (prompt, sessionId) => api('chat/send', { engine: 'claude', sessionId, prompt, castID: randomUUID() });
  const { runId } = await cast('A long job', 'old');
  await api('runs/' + runId + '/queue', { prompt: 'One more', castID: randomUUID() });
  rows.push(room('old'));
  t.mock.timers.setTime(now + 2 * day);
  assert.equal((await api('sessions')).activeSessions[0].id, 'old');
  emit({ type: 'done' });
  await nextTurn();
  assert.equal((await api('sessions')).activeSessions[0].id, 'old');
  emit({ type: 'done' });
  await cast('No reply', 'missed');
  emit({ type: 'error', error: 'Unable to start' });
  const failed = await cast('A new room');
  emit({ type: 'error', error: 'Unable to start' });
  rows.push(room('draft'), room('missed'));
  await api('drafts', { key: 'session:claude:draft', text: 'Unsent' });
  t.mock.timers.setTime(now + 3 * day - 1);
  await restart();
  const recent = await api('sessions');
  assert.equal(recent.sessions.length, 4);
  assert.equal(recent.archivedCount, 0);
  t.mock.timers.tick(1);
  assert.equal((await api('sessions')).sessions.length, 0);
  assert.equal((await api('archives')).count, 4);
  assert.equal((await api('drafts')).drafts['session:claude:draft'].text, 'Unsent');
  await api('sessions/claude/' + failed.runId + '/unarchive', {});
  assert.equal((await api('sessions')).sessions[0].failedStart, true);
  assert.equal((await api('sessions/claude/' + failed.runId)).messages[0].text, 'A new room');
});

test('a slow sweep rechecks the room after a cast and never runs over a restored room', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const pending = Promise.withResolvers();
  const rows = [room('open'), room('restored')];
  let emit;
  const { api, stateDir } = await wand(t, [{
    id: 'claude', listSessions: async ({ all }) => all ? pending.promise : rows,
    startTurn: options => { emit = options.onEvent; },
  }], dir => createArchiveStore({ stateDir: dir }).archive({ engine: 'claude', id: 'restored' }));
  await api('chat/send', { engine: 'claude', sessionId: 'open', prompt: 'Back', castID: randomUUID() });
  await api('sessions/claude/restored/unarchive', {});
  pending.resolve(rows);
  await nextTurn();
  assert.equal(createArchiveStore({ stateDir }).count(), 0);
  emit({ type: 'done' });
  assert.equal((await api('sessions')).sessions.length, 2);
});

test('an unreadable archive is preserved and a room can still be opened', async t => {
  const file = 'archived-sessions.json';
  const { api, stateDir } = await wand(t, [{
    id: 'claude', listSessions: async () => [room('old', 1000)], getSessionMessages: async () => [],
  }], dir => fs.writeFileSync(path.join(dir, file), '{'));
  assert.equal((await api('sessions')).sessions.length, 1);
  assert.equal((await api('sessions/claude/old')).id, 'old');
  assert.equal(fs.readFileSync(path.join(stateDir, file), 'utf8'), '{');
});
