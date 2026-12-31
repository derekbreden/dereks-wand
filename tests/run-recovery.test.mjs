import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createThinkApi } from '../public/think-client.js';

// Run just the room actions, without starting the app or making network requests.
function functions(path, names) {
  const script = readFileSync(new URL('../public/' + path, import.meta.url), 'utf8');
  return names.map(name => script.match(new RegExp('^(?:export )?((?:async )?function ' + name +
    '\\([\\s\\S]*?^})', 'm'))[1]).join('\n') + '\n({' + names.join(',') + '})';
}

test('a dropped stream reconnects, a named error ends the turn, neither fires twice', t => {
  const previous = globalThis.EventSource;
  t.after(() => { globalThis.EventSource = previous; });
  globalThis.EventSource = class extends EventTarget {
    set onerror(fn) { this.addEventListener('error', fn); }
  };
  const studio = runInNewContext(functions('spikes/think-client.js', ['createThinkApi']), { EventSource });
  for (const api of [createThinkApi(), studio.createThinkApi()]) {
    const seen = [];
    const source = api.openRunStream('one', {
      onEvent: (type, data, id) => seen.push([type, data.error, id]),
      onError: () => seen.push('reconnect'),
    });
    source.dispatchEvent(new Event('error'));
    assert.deepEqual(seen, ['reconnect']);
    source.dispatchEvent(new MessageEvent('error', { data: '{"error":"Busy"}', lastEventId: '5' }));
    assert.deepEqual(seen, ['reconnect', ['error', 'Busy', 5]]);
  }
});

function room(path = 'app.js') {
  const actions = ['sendPrompt', 'handleStopConfirmClick'];
  if (path === 'app.js') actions.push('currentCastTarget', 'stillHere', 'reconcileOpenRoomOrRun');
  const state = {
    activeRunId: 'one', currentSession: { id: 'room', engine: 'codex' }, queuedItems: ['next'],
    activeDraftKey: 'draft', folder: { path: '/example' }, voiceState: 'idle',
    pendingAttachments: [], messages: [], stopArmed: true,
  };
  const stopSheet = { dataset: { runId: 'one' } };
  const el = { promptInput: { value: 'one order' }, stopSheet, stopConfirmSheet: stopSheet,
    stopBtn: {}, stopConfirmActionBtn: {} };
  const noop = () => {};
  const sent = [], alerts = [];
  const notice = words => alerts.push(words);
  const api = { sendChat: async payload => { sent.push(payload); return { runId: 'two' }; } };
  const ui = runInNewContext(functions(path, actions), {
    state, el, api, structuredClone, crypto, getSelectedEngine: () => ({ id: 'codex' }),
    wand: { prepare: () => ({ prompt: 'one order' }), readOnly: () => false, notice },
    drafts: { get: () => ({ updatedAt: 1 }), clear: noop },
    historyOfUse: { event: noop }, draftHistory: noop,
    isDesktopMirrorSession: () => false, updateComposerState: noop, saveCurrentDraft: noop,
    closeStream: noop, renderDeskDraftsSection: noop, turnOrigins: noop, renderMessages: noop,
    ensureStreamingAssistantMessage: noop, refreshSessions: noop, attachRunStream: noop,
    saveLastOpenedSession: noop, renderRoomBarAndTicker: noop, voiceController: null,
    clearPendingAttachmentsUi: noop, autoResizeTextarea: noop, renderContextPill: noop,
    renderAttachmentsStrip: noop, resetStopConfirmState: noop, closeSheet: noop, closeStopSheet: noop,
    showAttachError: notice, setOffline: () => alerts.push('offline'),
  });
  return { state, el, api, sent, alerts, ...ui };
}

for (const path of ['app.js', 'spikes/s1/app.js', 'spikes/s2/app.js', 'spikes/s3/app.js']) {
  test(path + ' retries only an explicit finished conflict in the original room', async () => {
    for (const [alreadyFinished, change, expected] of [
      [true, {}, 1], [true, { activeRunId: null }, 1], [false, {}, 0], ['true', {}, 0], [undefined, {}, 0],
      [true, { currentSession: { id: 'other', engine: 'codex' } }, 0],
      [true, { activeRunId: 'successor' }, 0],
    ]) {
      for (const delivery of ['default', 'queue']) {
        const { state, api, sent, sendPrompt } = room(path);
        let id;
        api.steerRun = api.queueRun = async (run, payload) => {
          id = payload.castID;
          Object.assign(state, change);
          throw { status: 409, data: { alreadyFinished, error: 'Busy' }, message: 'Busy' };
        };
        await sendPrompt({ delivery });
        assert.equal(sent.length, expected);
        if (expected) {
          assert.equal(sent[0].sessionId, 'room');
          assert.ok(id);
          assert.equal(sent[0].castID, id);
        } else assert.deepEqual(state.queuedItems, ['next']);
      }
    }
  });

  test(path + ' never opens a new room from a steer before binding', async () => {
    for (const currentSession of [null, { id: 'one', engine: 'codex' }]) {
      const { state, api, sent, sendPrompt } = room(path);
      state.currentSession = currentSession;
      api.steerRun = async () => { throw { status: 409, data: { alreadyFinished: true } }; };
      await sendPrompt();
      assert.equal(sent.length, 0);
    }
  });

  test(path + ' shows where to stop an order that left the queue', async () => {
    const { state, api, alerts, handleStopConfirmClick } = room(path);
    const error = 'This order has left the queue. Stop it in Codex on the Mac.';
    api.stopRun = async () => { throw { status: 409, data: { error } }; };
    await handleStopConfirmClick();
    assert.deepEqual(alerts, [error]);
    assert.equal(state.activeRunId, 'one');
    assert.ok(!state.stopping);
  });
}

test('late run lookup, including 404, leaves a newly opened room alone', async () => {
  for (const missing of [true, false]) {
    const { api, state, reconcileOpenRoomOrRun } = room();
    state.currentSession = null;
    const lookup = Promise.withResolvers();
    api.getRun = () => lookup.promise;
    const pending = reconcileOpenRoomOrRun();
    state.currentSession = { id: 'other', engine: 'codex' };
    state.activeRunId = 'two';
    if (missing) lookup.reject({ status: 404 });
    else lookup.resolve({ run: { status: 'running', sessionId: 'old', engine: 'codex' } });
    await pending;
    assert.equal(state.currentSession.id, 'other');
    assert.equal(state.activeRunId, 'two');
    assert.deepEqual(state.queuedItems, ['next']);
  }
});
