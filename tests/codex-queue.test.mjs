import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, mkdtempSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createRunManager, createThinkServer } from '../server/app.mjs';
import { createOrderStore } from '../server/orders.mjs';
import { hasOtherWriter, liveThreads, queueWithWriter } from '../server/engines/codex-queue.mjs';

function scratch(t) {
  const directory = mkdtempSync(path.join(tmpdir(), 'wand-writers-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('only a writer conflict for the exact room can initiate a handoff', () => {
  const id = randomUUID();
  const error = message => ({ code: -32600, message });
  assert.ok(hasOtherWriter(error('thread ' + id + ' already has an active writer'), id));
  assert.ok(!hasOtherWriter(error('thread other already has an active writer'), id));
  assert.ok(!hasOtherWriter(error('timeout on thread/resume'), id));
  assert.ok(!hasOtherWriter(error('no active turn'), id));
});

test('lost receipt is looked up by cast id across pages, never blindly retried', async t => {
  const threadId = randomUUID(), clientId = randomUUID();
  const input = [{ type: 'localImage', path: '/picture.png' }, { type: 'text', text: 'whole\n\n(\norder' }];
  let writes = 0;
  const client = {
    async request(method, params) {
      assert.equal(params.threadId, threadId);
      if (method === 'thread/queue/add') {
        writes++;
        assert.deepEqual(params, { threadId, input, clientUserMessageId: clientId });
        throw new Error('timeout');
      }
      if (method === 'thread/queue/list') {
        return params.cursor
          ? { data: [{ id: 'mine', clientUserMessageId: clientId, input }] }
          : { data: [{ id: 'other', clientUserMessageId: randomUUID(), input }], nextCursor: 'next' };
      }
      assert.equal(method, 'thread/queue/delete');
      assert.equal(params.queuedSubmissionId, 'mine');
      return { deleted: true };
    },
  };
  const result = await queueWithWriter({ client, threadId, input, clientId, history: scratch(t) + '/history' });
  assert.equal(writes, 1);
  assert.ok(await result.remove());
  result.close();
});

test('a failed queue leaves a plain explanation and an uncertain one is never submitted twice', async t => {
  for (const refused of [true, false]) {
    const methods = [];
    const detail = 'thread ' + randomUUID() + ' already has an active writer';
    const client = { request: async method => {
      methods.push(method);
      if (method.endsWith('/list')) return { data: [] };
      throw Object.assign(new Error(detail), { rpcError: refused });
    } };
    await assert.rejects(queueWithWriter({
      client, threadId: randomUUID(), input: [], clientId: randomUUID(), history: scratch(t) + '/none',
    }), err => {
      assert.doesNotMatch(err.message, /active writer/);
      assert.match(err.message, refused ? /couldn’t queue/ : /confirm delivery/);
      return true;
    });
    assert.equal(methods.filter(m => m.endsWith('/add')).length, 1);
  }
});

test('another app’s current turn, our queued turn and a later identical cast stay separate', async t => {
  const dir = scratch(t), history = path.join(dir, 'history.sqlite');
  const db = new DatabaseSync(history);
  t.after(() => db.close());
  const threadId = randomUUID(), clientId = randomUUID();
  db.exec(`CREATE TABLE thread_items(thread_id,turn_id,rollout_ordinal,item_type,item_json);
    CREATE TABLE thread_turns(thread_id,turn_id,rollout_ordinal,status,error_json);`);
  const item = db.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?)');
  const turn = db.prepare('INSERT INTO thread_turns VALUES(?,?,?,?,null)');
  function write(id, n, client, text, status) {
    turn.run(threadId, id, n, status);
    item.run(threadId, id, n, 'userMessage', JSON.stringify({ clientId: client, text: 'again' }));
    item.run(threadId, id, n + 1, 'agentMessage', JSON.stringify({ id, text }));
  }
  write('previous', 1, randomUUID(), 'previous reply', 'completed');
  write('mine', 3, clientId, 'my reply', 'completed');
  write('later', 5, randomUUID(), 'different reply', 'inProgress');
  assert.equal((await liveThreads(history, [threadId])).size, 0);
  mkdirSync(path.join(dir, 'thread-writer-locks'));
  const file = path.join(dir, 'thread-writer-locks', threadId + '.lock');
  writeFileSync(file, '');
  const exclusive = process.platform === 'darwin' ? 0x20 : 0; // Darwin O_EXLOCK
  const owner = openSync(file, constants.O_RDWR | constants.O_NONBLOCK | exclusive);
  try {
    assert.ok((await liveThreads(history, [threadId])).has(threadId));
  } finally {
    closeSync(owner);
  }
  if (process.platform === 'darwin') {
    // A killed writer leaves both its file and an unfinished turn.
    assert.equal((await liveThreads(history, [threadId])).size, 0);
  }
  const client = { request: async () => ({ queuedSubmission: { id: 'receipt', clientUserMessageId: clientId } }) };
  const result = await queueWithWriter({ client, history, threadId, input: [], clientId });
  const events = [];
  assert.deepEqual(await result.follow(event => events.push(event)), { stopped: false });
  assert.deepEqual(events.filter(e => e.type === 'delta').map(e => e.text), ['my reply']);
  result.close();
  db.exec("UPDATE thread_turns SET status='completed'");
  assert.equal((await liveThreads(history, [threadId])).size, 0);
});

test('a late completion cannot hide the queued successor or leave a stale session alias', async t => {
  const manager = createRunManager({ stateDir: scratch(t) });
  const handles = [];
  const engine = { id: 'codex', startTurn({ onEvent }) {
    const { promise: done, resolve } = Promise.withResolvers();
    handles.push({ onEvent, resolve });
    return { done };
  } };
  const start = prompt => manager.startRun({ engine, prompt, sessionId: 'first' });
  const first = start('one');
  await assert.rejects(start('collision'), { statusCode: 409 });
  assert.equal(handles.length, 1);
  manager.enqueueFollowup((await first).runId, { prompt: 'two' });
  handles[0].onEvent({ type: 'done' });
  handles[0].resolve({ sessionId: 'first' });
  await new Promise(resolve => setImmediate(resolve));
  const next = manager.getActiveRunForSession('codex', 'first');
  assert.equal(next.prompt, 'two');
  handles[1].onEvent({ type: 'init', sessionId: 'second' });
  assert.equal(manager.getActiveRunForSession('codex', 'first'), null);
  assert.equal(manager.getActiveRunForSession('codex', 'second'), next);
  handles[1].onEvent({ type: 'done' });
});

test('HTTP acceptance waits for Codex, retaining the draft on rejection, including its quotes', async t => {
  const rootDir = scratch(t), stateDir = path.join(rootDir, 'state');
  const subject = { prompt: 'an order', engine: 'codex', effort: 'max', sessionId: 'room', castID: randomUUID() };
  const gate = Promise.withResolvers(), initialized = Promise.withResolvers();
  const engine = { id: 'codex', startTurn({ onEvent, castID }) {
    assert.equal(castID, subject.castID);
    onEvent({ type: 'init', sessionId: 'room' });
    initialized.resolve();
    return { acceptance: gate.promise };
  } };
  const app = createThinkServer({ rootDir, stateDir, engines: [engine], port: 0 });
  t.after(() => app.close());
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const api = (route, body) => fetch(origin + '/api/' + route, {
    method: body ? 'POST' : 'GET', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const key = 'session:codex:room';
  const draft = { key, text: 'next', quotes: [{ id: randomUUID(), excerpt: 'keep' }] };
  assert.ok((await api('drafts', draft)).ok);
  let answered = false;
  const sending = api('chat/send', subject).then(res => { answered = true; return res; });
  await initialized.promise;
  const second = await api('chat/send', { ...subject, castID: randomUUID() });
  assert.equal(second.status, 409);
  assert.equal(answered, false);
  gate.resolve({ ok: false, error: 'Codex couldn’t queue this order.' });
  const response = await sending;
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /couldn’t queue/);
  const saved = (await (await api('drafts')).json()).drafts[key];
  assert.equal(saved.text, 'next');
  assert.equal(saved.quotes[0].excerpt, 'keep');
  assert.equal(app.runManager.listActiveRuns().length, 0);
  const db = new DatabaseSync(path.join(stateDir, 'orders.sqlite'), { readOnly: true });
  assert.equal(db.prepare('SELECT count(*) n FROM casts').get().n, 0);
  db.close();
});

test('replay restores distinct cast revisions by id, even across gaps in repeated words', t => {
  const orders = createOrderStore({ stateDir: scratch(t) });
  t.after(() => orders.close());
  const [first, second, cancelled] = [randomUUID(), randomUUID(), randomUUID()];
  for (const castID of [first, second, cancelled]) {
    orders.record({ engine: 'codex', sessionId: 'room', runId: castID }, 'again', { castID });
  }
  const messages = [first, randomUUID(), second].map(clientId => ({ role: 'user', text: 'again', clientId }));
  const restored = orders.restore('codex', 'room', messages);
  assert.deepEqual(restored.map(m => m.castID), [first, undefined, second]);
  assert.ok(restored.every(m => !m.clientId));
});

test('only the first matching receipt can be picked up when an external writer closes', async () => {
  const { pickUp } = await import('../server/engines/codex-queue.mjs');
  const me = { id: 'receipt', clientUserMessageId: randomUUID() };
  const other = { id: 'other', clientUserMessageId: randomUUID() };
  const threadId = randomUUID();
  for (const [type, pending, expected] of [
    ['active', [me], false], ['idle', [], false], ['idle', [other, me], false],
    ['idle', [{ ...me, clientUserMessageId: randomUUID() }], false], ['idle', [me, other], true],
  ]) {
    const starts = [];
    const client = { async request(method, params) {
      assert.equal(params.threadId, threadId);
      if (method === 'thread/resume') return { thread: { id: threadId, status: { type } } };
      if (method === 'thread/queue/list') return { data: pending };
      assert.equal(method, 'thread/queue/start');
      starts.push(params);
      return { turn: { id: 'adopted' } };
    } };
    const id = await pickUp(client, threadId, me, new AbortController().signal);
    assert.deepEqual(starts, expected ? [{ threadId, queuedSubmissionId: me.id }] : []);
    assert.equal(id, expected ? 'adopted' : undefined);
  }
});

test('Stop cannot end an unrelated turn after Codex claims a queued cast', async t => {
  const manager = createRunManager({ stateDir: scratch(t) });
  let emit;
  const engine = { id: 'codex', startTurn({ onEvent }) {
    emit = onEvent;
    return {
      acceptance: Promise.resolve({ ok: true, delivery: 'queued' }),
      stop: async () => ({ refused: 'Stop it in Codex on the Mac.' }),
    };
  } };
  const run = await manager.startRun({ engine, prompt: 'waiting', sessionId: 'desk' });
  await assert.rejects(manager.stopRun(run.runId, 'you'), { statusCode: 409 });
  assert.equal(manager.getActiveRunForSession('codex', 'desk').runId, run.runId);
  emit({ type: 'done', text: 'answer' });
  assert.equal(manager.getRun(run.runId).status, 'done');
});

test('if a queued follow-up cannot start, keep it and every remaining order on the Desk', async t => {
  const stateDir = scratch(t);
  const orders = createOrderStore({ stateDir });
  t.after(() => orders.close());
  const manager = createRunManager({ stateDir, orders });
  const attempted = [];
  let finish;
  const engine = { id: 'codex', startTurn({ prompt, onEvent }) {
    attempted.push(prompt);
    if (attempted.length === 1) {
      finish = () => onEvent({ type: 'done' });
      return { acceptance: Promise.resolve({ ok: true }) };
    }
    onEvent({ type: 'init', sessionId: 'room' });
    return { acceptance: Promise.resolve({ ok: false, error: 'Couldn’t queue this order.' }) };
  } };
  const { runId } = await manager.startRun({ engine, prompt: 'first', sessionId: 'room' });
  const ids = [randomUUID(), randomUUID()];
  manager.enqueueFollowup(runId, { prompt: 'second', metadata: { castID: ids[0] } });
  manager.enqueueFollowup(runId, { prompt: 'third', metadata: { castID: ids[1] } });
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(attempted, ['first', 'second']);
  const saved = orders.restore('codex', 'room', []);
  assert.deepEqual(saved.filter(m => m.role === 'user').map(m => [m.text, m.castID]),
    [['second', ids[0]], ['third', ids[1]]]);
  assert.match(saved[1].error, /Couldn’t queue/);
  assert.match(saved[3].text, /wasn’t sent/);
});
