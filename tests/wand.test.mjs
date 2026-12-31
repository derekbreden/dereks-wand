import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createThinkServer } from '../server/app.mjs';
import { createClipStore, measureProsody } from '../server/clips.mjs';
import { cleanSpans, orderMetadata, textForEngine } from '../server/orders.mjs';
import { PRESETS } from '../server/presets.mjs';

async function fixture(t, acceptance) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wand-test-'));
  const stateDir = path.join(rootDir, 'state');
  fs.mkdirSync(stateDir, { mode: 0o700 });
  const messages = [], active = [];
  const engine = {
    id: 'codex',
    label: 'Codex',
    getStatus: async () => ({ id: 'codex', ok: true, models: [] }),
    getSessionMessages: async () => messages,
    startTurn({ prompt, onEvent }) {
      messages.push({ role: 'user', text: prompt });
      const sessionId = 'new-room';
      const turn = {
        sessionId,
        steer(text) {
          messages.push({ role: 'user', text });
          onEvent({ type: 'steered', text });
          return { ok: true };
        },
        finish(text) {
          messages.push({ role: 'assistant', text });
          onEvent({ type: 'done', text });
        },
        stop() { onEvent({ type: 'done', stopped: true }); },
      };
      active.push(turn);
      if (acceptance) turn.acceptance = acceptance();
      return turn;
    },
  };
  let app, url;
  async function start() {
    if (app) await app.close();
    app = createThinkServer({ engines: [engine], rootDir, stateDir, port: 0, presets: PRESETS });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    url = 'http://127.0.0.1:' + app.server.address().port;
  }
  t.after(async () => {
    if (app) await app.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  });
  await start();
  async function api(route, body, method = body ? 'POST' : 'GET', expectedStatus) {
    const res = await fetch(url + '/api/' + route, {
      method, headers: { 'Content-Type': 'application/json', Origin: url },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    if (expectedStatus) assert.equal(res.status, expectedStatus, JSON.stringify(json));
    else assert.ok(res.ok, JSON.stringify(json));
    return json;
  }
  return { api, restart: start, active, messages, stateDir, get url() { return url; }, get app() { return app; } };
}

const { sentDraft } = JSON.parse(fs.readFileSync(new URL('./fixtures/glass.json', import.meta.url)));

test('Cast retires the sent revision before answering, including steer and queue, with no client DELETE', async t => {
  const { api, messages } = await fixture(t);
  const { key, onDesk, cast, after } = sentDraft;
  const order = (key, row) => ({ prompt: row.text, engine: 'codex', effort: 'max', castID: randomUUID(),
    draft: { key, updatedAt: row.updatedAt } });
  const original = (await api('sessions')).draftVersion;
  await api('drafts', { key, ...cast });
  const saved = (await api('drafts')).draftVersion;
  assert.ok(saved && original !== saved);
  assert.equal((await api('sessions')).draftVersion, saved);
  const { runId } = await api('chat/send', order(key, cast));
  const sent = await api('drafts');
  assert.notEqual(sent.draftVersion, saved);
  assert.equal(sent.drafts[key], undefined);
  assert.equal(sent.deletedDrafts[key], cast.updatedAt);
  assert.equal((await api('drafts', { key, ...cast })).ignoredStale, true);
  for (const action of ['steer', 'queue']) {
    const route = 'runs/' + runId + '/' + action;
    assert.equal((await api(route, order(key, cast), 'POST', 409)).draftConflict, true);
    const shared = 'session:codex:new-room';
    const row = { ...cast, updatedAt: cast.updatedAt + (action === 'queue' ? 2 : 1) };
    // A legitimate repeat of the same words can beat the autosave.
    assert.ok((await api(route, order(shared, row))).ok);
    assert.equal((await api('drafts')).deletedDrafts[shared], row.updatedAt);
    assert.equal((await api('drafts', { key: shared, ...row })).ignoredStale, true);
  }
  await api('drafts', { key, ...after });
  const conflict = await api('chat/send', order(key, onDesk), 'POST', 409);
  assert.equal(conflict.draftConflict, true);
  assert.equal(conflict.alreadyFinished, undefined);
  assert.equal((await api('drafts')).drafts[key].text, after.text);
  assert.equal(messages.length, 2); // first turn and one steer
});

test('two devices cannot start a new room from one draft while acceptance is pending', async t => {
  const entered = Promise.withResolvers(), receipt = Promise.withResolvers();
  const { api, active } = await fixture(t, () => { entered.resolve(); return receipt.promise; });
  const { key, cast, after } = sentDraft;
  const order = { prompt: cast.text, engine: 'codex', effort: 'max', draft: { key, updatedAt: cast.updatedAt } };
  await api('drafts', { key, ...cast });
  const first = api('chat/send', { ...order, castID: randomUUID() });
  await entered.promise;
  const other = await api('chat/send', { ...order, castID: randomUUID() }, 'POST', 409);
  assert.equal(other.draftConflict, true);
  assert.equal(active.length, 1);
  assert.equal((await api('drafts')).drafts[key].updatedAt, cast.updatedAt);
  await api('drafts', { key, ...after });
  receipt.resolve({ ok: true });
  await first;
  assert.equal((await api('drafts')).drafts[key].text, after.text);
});

test('a rejected delivery releases the reservation and leaves the same revision available', async t => {
  let ok = false;
  const { api } = await fixture(t, () => Promise.resolve({ ok, error: 'Unavailable' }));
  const { key, cast } = sentDraft;
  const order = { engine: 'codex', prompt: cast.text, effort: 'max', draft: { key, updatedAt: cast.updatedAt } };
  await api('drafts', { key, ...cast });
  await api('chat/send', order, 'POST', 502);
  assert.equal((await api('drafts')).drafts[key].text, cast.text);
  ok = true;
  await api('chat/send', order);
  assert.equal((await api('drafts')).drafts[key], undefined);
});

function quote(replyText = '') {
  return {
    id: randomUUID(), excerpt: 'Read through the letters.\n\nGive only what holds.',
    author: 'Claude', sourceEngine: 'claude', sourceSessionID: 'other-room',
    sourceMessageID: '7', sourceRole: 'assistant', createdAt: Date.now(), replyText, spans: [],
  };
}

test('old drafts, quote-only orders, repeated lines and held spells survive a client and daemon change', async t => {
  const { api, restart, stateDir } = await fixture(t);
  const key = 'session:claude:one';
  fs.writeFileSync(path.join(stateDir, 'drafts.json'), JSON.stringify({
    version: 1, drafts: { [key]: { text: 'A draft from Think', updatedAt: 100 } },
  }));
  await restart();
  assert.equal((await api('drafts')).drafts[key].text, 'A draft from Think');
  const held = quote('Im a poet');
  held.spans.push({ start: 0, end: 9, origin: 'edited_transcript', asrRaw: "I'm a poet", audioClipId: 'clip' });
  const twice = [held, quote()];
  await api('drafts', { key, text: '', quotes: twice, updatedAt: 200 });
  await api('tray', { quote: held });
  await api('tray', { quote: held });
  await restart();
  assert.deepEqual((await api('bootstrap')).drafts[key].quotes, twice);
  assert.deepEqual((await api('tray')).quotes, [held]);
  assert.deepEqual((await api('drafts', { key, text: 'older client', updatedAt: 300 })).draft.quotes, twice);
  await api('drafts/' + encodeURIComponent(key), null, 'DELETE');
  await restart();
  assert.equal((await api('drafts', { key, quotes: twice, updatedAt: 250 })).ignoredStale, true);
  assert.ok((await api('drafts')).deletedDrafts[key] > 250);
  assert.deepEqual((await api('tray/' + held.id.toUpperCase(), null, 'DELETE')).quotes, []);
});

test('personal meanings are provisional on cast and travel only when shown by the client', async t => {
  const { api, active, messages, restart } = await fixture(t);
  const draft = '[[still]] means let me hear the room.\n\n(\n\nAs you see fit';
  const analysis = await api('charms/analyze', { text: draft });
  assert.deepEqual(analysis.tokens.map(x => x.kind), ['new', 'boundary']);
  assert.equal(analysis.warnings.length, 0);
  assert.equal((await api('charms')).charms.length, 0);
  await api('chat/send', { prompt: draft, engine: 'codex', effort: 'max' });
  assert.equal(messages[0].text, draft);
  active[0].finish('I hear you.\n\n(');
  const [stub] = (await api('charms')).charms;
  assert.equal(stub.context, draft);
  assert.ok(stub.provisional);
  const word = 'still', definition = 'Let me hear the room.';
  await api('remember', { word, definition });
  await restart();
  const { history } = await api('why?word=still');
  assert.equal(history.length, 2);
  assert.equal(history[1].context, draft);
  const { readings } = await api('charms/analyze', { text: word });
  assert.deepEqual(readings, [{ word, definition }]);
  await api('chat/send', { prompt: word, engine: 'codex', effort: 'max' });
  assert.equal(messages.at(-1).text, word);
  active[1].finish('Done');
  await api('chat/send', { prompt: word, engine: 'codex', effort: 'max', readings });
  assert.ok(messages.at(-1).text.includes(definition));
  assert.ok(!messages.at(-1).text.includes('As you see fit'));
  active[2].finish('Done');
});

test('send, steer, queue, history and transcript replay keep provenance without doubling the user turn', async t => {
  const e = await fixture(t);
  const q = quote('word.');
  const prompt = '> Read through the letters.\n>\n> Give only what holds.\n\nword.\n\nIm a poet';
  const span = { start: prompt.indexOf('Im a'), end: prompt.length,
    origin: 'edited_transcript', audioClipId: 'my-clip', asrRaw: "I'm a poet" };
  const payload = { engine: 'codex', prompt, quotes: [q], spans: [span], effort: 'max', castID: randomUUID() };
  const { runId, castID } = await e.api('chat/send', payload);
  assert.equal(castID, payload.castID);
  assert.equal(e.messages.length, 1);
  assert.ok(e.messages[0].text.startsWith(prompt));
  assert.match(e.messages[0].text, /Claude/);
  assert.doesNotMatch(e.messages[0].text, /my-clip|I'm a poet|other-room/);
  const run = e.app.runManager.getRun(runId);
  assert.deepEqual((await e.api('runs/' + runId)).run.spans, [span]);
  const extra = { ...payload, castID: randomUUID(), spans: [{ ...span, audioClipId: 'second' }] };
  await e.api('runs/' + runId + '/steer', extra);
  const steered = run.events.filter(ev => ev.type === 'steered');
  assert.equal(steered.length, 1);
  assert.equal(steered[0].data.text, prompt);
  assert.equal(steered[0].data.castID, extra.castID);
  assert.deepEqual(steered[0].data.spans, extra.spans);
  const queuedID = randomUUID();
  const queue = await e.api('runs/' + runId + '/queue', { ...payload, castID: queuedID });
  assert.equal(queue.item.castID, queuedID);
  assert.deepEqual(queue.item.quotes, [q]);
  e.active[0].finish('First answer');
  await new Promise(resolve => setImmediate(resolve));
  e.active[1].finish('Second answer');
  await e.restart();
  const { messages } = await e.api('sessions/codex/new-room');
  const human = messages.filter(m => m.role === 'user');
  assert.deepEqual(human.map(m => m.text), [prompt, prompt, prompt]);
  assert.deepEqual(human.map(m => m.castID), [castID, extra.castID, queuedID]);
  assert.deepEqual(human.map(m => m.spans[0].audioClipId), ['my-clip', 'second', 'my-clip']);
  assert.ok(human.every(m => m.quotes[0].sourceSessionID === q.sourceSessionID));
  const { history } = await e.api('why?quoteID=' + q.id.toUpperCase());
  assert.deepEqual(history.map(h => h.result), ['Second answer', 'First answer', 'First answer']);
  assert.ok(history.every(h => h.sessionId === 'new-room' && h.status === 'done'));
  assert.equal((await e.api('sessions/codex/unrelated')).messages[0].spans, undefined);
});

test('Escape steers the live agent once without sending the draft or stopping work', async t => {
  const e = await fixture(t);
  const { runId } = await e.api('chat/send', { engine: 'codex', prompt: 'Read this\n\n(\nplease' });
  const route = 'runs/' + runId + '/steer';
  const castID = randomUUID();
  const result = await e.api(route, { prompt: '`', castID });
  assert.equal(result.delivery, 'steer');
  assert.equal(result.castID, castID);
  assert.deepEqual(e.messages.map(m => m.text), ['Read this\n\n(\nplease', '`']);
  const run = e.app.runManager.getRun(runId);
  assert.equal(run.status, 'running');
  assert.equal(run.events.filter(f => f.type === 'steered').length, 1);
  e.active[0].finish('I see it now.');
  await assert.rejects(e.api(route, { prompt: '`' }), /That turn has ended\./);
  assert.equal(e.active.length, 1);
});

test('an engine that cannot steer receives Escape in that room before any later spell', async t => {
  const e = await fixture(t);
  const { runId } = await e.api('chat/send', { engine: 'codex', prompt: 'First\n\n(' });
  const run = e.app.runManager.getRun(runId);
  const path = 'runs/' + runId;
  await e.api(path + '/queue', { prompt: 'Second\n\n(' });
  const steer = run.steerFn;
  run.steerFn = () => ({ ok: false, fallbackQueue: true });
  const result = await e.api(path + '/steer', { prompt: '`', castID: randomUUID() });
  assert.equal(result.delivery, 'queued');
  assert.deepEqual(result.queue.map(q => q.prompt), ['`', 'Second\n\n(']);
  run.steerFn = steer;
  await assert.rejects(e.api(path + '/steer', { prompt: '`' }), /already queued/);
  const next = await e.api(path + '/steer', { prompt: 'Third\n\n(' });
  assert.equal(next.delivery, 'queued');
  e.active[0].finish('First answer');
  await new Promise(resolve => setImmediate(resolve));
  const second = e.app.runManager.getRun(run.nextRunId);
  assert.equal(second.sessionId, run.sessionId);
  assert.equal(second.prompt, '`');
  assert.deepEqual(second.queue.map(q => q.prompt), ['Second\n\n(', 'Third\n\n(']);
});

test('UTF-16 spans reject split surrogate pairs and overlaps and follow trimmed text', () => {
  const prompt = '  ✨🪄 Read this  ';
  const voice = { start: 3, end: 5, origin: 'transcribed' };
  assert.deepEqual(cleanSpans(prompt, [{ ...voice, end: 4 }, voice, voice,
    { ...voice, start: 7, end: 100 }]), [voice]);
  const meta = orderMetadata({ prompt, spans: [voice] });
  assert.deepEqual(meta.spans, [{ ...voice, start: 1, end: 3 }]);
  assert.equal(textForEngine(prompt), prompt);
});

test('recent clips replay as WAV, support seeking, retain timing, and expire across restarts', async t => {
  const env = await fixture(t);
  const { stateDir, restart } = env;
  const store = createClipStore({ stateDir, limit: 1 });
  const pcm = Buffer.alloc(48000);
  for (let i = 0; i < 14400; i++) pcm.writeInt16LE(Math.round(Math.sin(2 * Math.PI * i * 200 / 24000) * 6000), 2 * i);
  const { frames, pauses } = measureProsody(pcm);
  assert.equal(frames[5].hz, 200);
  assert.equal(frames[17].hz, null);
  assert.deepEqual(pauses, [{ startMs: 600, endMs: 1000 }]);
  const first = store.recorder();
  first.append(pcm);
  const old = first.save().audioClipId;
  await new Promise(resolve => setTimeout(resolve, 5));
  const recording = store.recorder();
  recording.append(pcm);
  const id = recording.save().audioClipId;
  assert.equal(store.get(old), undefined);
  assert.equal(store.get('../drafts.json'), undefined);
  assert.equal(fs.statSync(store.get(id).file).mode & 0o777, 0o600);
  await restart();
  const clipUrl = env.url + '/api/voice/clips/' + id;
  const response = await fetch(clipUrl, { headers: { Range: 'bytes=0-43' } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-type'), 'audio/wav');
  assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0, 4).toString(), 'RIFF');
  assert.deepEqual((await (await fetch(clipUrl + '/prosody')).json()).pauses, pauses);
});

test('only the shell is public, with a matching Book editor and service-worker cache', async t => {
  const { url } = await fixture(t);
  const html = await (await fetch(url)).text();
  const js = await (await fetch(url + '/app.js')).text();
  const worker = await (await fetch(url + '/sw.js')).text();
  assert.match(html, /<title>Dereks Wand<\/title>/);
  assert.ok(worker.includes(html.match(/\/wand\.css\?v=\w+/)[0]));
  assert.ok(worker.includes(js.match(/\/wand\.js\?v=\w+/)[0]));
  for (const route of ['charms', 'tray', 'why?word=my', 'voice/clips/no-id', 'drafts']) {
    const res = await fetch(url + '/api/' + route, { headers: { 'CF-Connecting-IP': '203.0.113.20' } });
    assert.equal(res.status, 401);
  }
});

test('a late acknowledgement cannot clear a newer draft and two UUID spellings stay distinct in a deck', async t => {
  const { api } = await fixture(t);
  const key = 'session:codex:repeated';
  const q = quote();
  const quotes = [q, { ...q, id: q.id.toUpperCase() }];
  const { draft } = await api('drafts', { key, quotes, updatedAt: 5002 });
  assert.equal(draft.quotes.length, 2);
  assert.notEqual(draft.quotes[0].id.toLowerCase(), draft.quotes[1].id.toLowerCase());
  const route = 'drafts/' + encodeURIComponent(key) + '?through=';
  assert.equal((await api(route + '5001', null, 'DELETE')).deleted, false);
  assert.equal((await api('drafts')).drafts[key].quotes.length, 2);
  assert.equal((await api(route + '5002', null, 'DELETE')).deleted, true);
  assert.equal((await api('drafts', { key, quotes, updatedAt: 5002 })).ignoredStale, true);
  assert.equal((await api('drafts', { key, quotes, updatedAt: 5003 })).draft.quotes.length, 2);
});

test('uncertain mid-turn delivery is never silently sent a second time', async t => {
  const { api, app, active } = await fixture(t);
  const { runId } = await api('chat/send', { engine: 'codex', prompt: 'Begin', effort: 'max' });
  const run = app.runManager.getRun(runId);
  let attempts = 0;
  run.steerFn = async () => { attempts++; throw new Error('Lost acknowledgement'); };
  await assert.rejects(app.runManager.steerRun(runId, { prompt: 'Do it' }), { statusCode: 502 });
  assert.equal(attempts, 1);
  assert.equal(run.queue.length, 0);
  const pending = app.runManager.enqueueFollowup(runId, { prompt: 'Review this' });
  await assert.rejects(app.runManager.promoteQueued(runId, pending.item.id), { statusCode: 502 });
  assert.equal(attempts, 2);
  assert.equal(run.queue.length, 0);
  const [saved] = (await api('tray')).quotes;
  assert.equal(saved.excerpt, 'Review this');
  assert.equal(saved.author, 'Unconfirmed order');
  run.steerFn = async () => ({ ok: false, fallbackQueue: true });
  const result = await app.runManager.steerRun(runId, { prompt: 'Another' });
  assert.equal(result.delivery, 'queued');
  assert.equal(run.queue.length, 1);
  active[0].finish('Done');
  active[1].finish('Done');
});

test('the same feedback on Cast, steer, queued order, last live frame and reopening', async t => {
  const e = await fixture(t);
  const { noteWriter } = await import('../server/feedback.mjs');
  const writer = noteWriter(e.stateDir);
  t.after(() => writer.close());
  const prompt = 'Books have arrived please open up for purchases on short big words and polite\n\n(';
  const castID = randomUUID();
  const injected = { tokens: [{ kind: 'implicit', start:0, end:18 }], warnings: [] };
  const sent = await e.api('chat/send',{engine:'codex',prompt,castID,feedback:injected});
  const run = e.app.runManager.getRun(sent.runId);
  assert.deepEqual(sent.feedback.tokens.map(t=>t.kind),['boundary']);
  assert.equal(e.messages[0].text, prompt);
  const second = await e.api('runs/' + sent.runId + '/steer',{prompt:'Keep (just this)\n\n(', castID:randomUUID()});
  assert.deepEqual(second.feedback.tokens.map(t=>t.kind),['aside','boundary']);
  assert.deepEqual(run.events.find(f=>f.type==='steered').data.feedback,second.feedback);
  const queue = await e.api('runs/' + sent.runId + '/queue',{prompt:'!!This!!\n\n(',castID:randomUUID()});
  assert.equal(queue.queue[0].feedback.tokens[0].kind,'operator');
  const phrase = 'for purchases on short big words and polite';
  const note = 'We had both shops waiting for the books.';
  writer.mark(writer.find({castID}),prompt,{kind:'implicit',phrase,note});
  e.active[0].finish('Done');
  const last = run.events.filter(f=>f.type==='feedback').at(-1).data;
  assert.equal(last.castID,castID);
  assert.equal(last.feedback.tokens[0].note,note);
  assert.equal(prompt.slice(last.feedback.tokens[0].start,last.feedback.tokens[0].end),phrase);
  assert.equal(e.messages[0].text,prompt);
  e.active[1].finish('Done');
  await e.restart();
  const {messages} = await e.api('sessions/codex/new-room');
  assert.equal(messages[0].text,prompt);
  assert.deepEqual(messages[0].feedback,last.feedback);
  assert.deepEqual(messages[1].feedback,second.feedback);
  assert.deepEqual(messages.find(m => m.text === '!!This!!\n\n(').feedback,queue.queue[0].feedback);
});
