import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as client from '../public/think-client.js';

// Exercise the actual room actions against a private browser cache, fake
// requests and two plain editor fields. No UI startup or wall-clock sleeps.
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const { sentDraft, returnToDraft } = JSON.parse(readFileSync(new URL('./fixtures/glass.json', import.meta.url)));
const actions = [
  'bootstrap', 'initializeComposer', 'resolveRememberedFolder', 'openRoom', 'setPlane',
  'startFreshRoom', 'openUnsentDraft', 'pickStartingFolder', 'routeQuotes', 'bindRoom',
  'takeDrafts', 'mergeDrafts', 'wordsBack', 'composerEmpty', 'isSameSession', 'isExplicitlyForking',
  'resumeDraft', 'refreshSessions', 'updateVoiceUi', 'sendPrompt', 'currentCastTarget', 'stillHere',
  'loadDraftForCurrentRoom', 'saveCurrentDraft', 'getCurrentDraftKey', 'prepareForRoomSwitch',
  'describeDraftEntry', 'renderDeskDraftsSection', 'folderDisplayName', 'folderShortNameFromPath',
  'clearPendingAttachmentsUi', 'uploadAttachmentFiles', 'syncEngineSelectionForMode', 'getEnginesForMode',
];
const storage = ['createDraftManager', 'readLastPlane', 'saveLastPlane', 'readLastOpenedSession', 'saveLastOpenedSession'];
const root = { path: '/root', name: 'Root', isRoot: true };
const folder = { path: '/root/a:b', name: 'a:b' };
const old = { id: 'previous', engine: 'codex', cwd: root.path };
const initial = { drafts: {}, engines: [{ id: 'codex' }], folders: [root, folder] };
const noop = () => {};

function browser(cache = new Map()) {
  const api = { bootstrap: async () => initial, getSession: async () => old, getDrafts: async () => ({ drafts: {} }) };
  api.listSessions = async () => api.refresh?.() ?? {};
  const classList = { add: noop, remove: noop, toggle: noop };
  const el = { lockedView: { classList }, studioShell: { classList, dataset: {} }, promptInput: { focus: noop },
    voiceDoneBtn: {}, voiceBar: { classList }, voiceBarText: {},
    draftsSection: { classList }, draftsCountBadge: {}, draftsCardsList: {} };
  const editor = { input: {}, selection: noop, text: '' };
  const wand = {
    notice: noop, syncMicrophones: noop, readOnly: () => false, prepare: () => ({ prompt: editor.text }),
    inputs: [editor], allInputs: [editor], quotes: [], refresh: noop, quoteSelections: noop,
    load(d) { editor.text = d?.text || ''; this.quotes = structuredClone(d?.quotes || []); },
    snapshot() { return { text: editor.text, quotes: this.quotes }; },
    deckChanged() { ui.saveCurrentDraft({ immediate: true }); },
    stage(q) { this.quotes.push(q); this.deckChanged(); },
  };
  const ui = runInNewContext([
    app.match(/^const state = \{[\s\S]*?^};/m)[0],
    "const DRAFTS_STORAGE_KEY = 'drafts', LAST_SESSION_STORAGE_KEY = 'last', LAST_PLANE_STORAGE_KEY = 'plane';",
    ...storage.map(name => client[name].toString()),
    'const drafts = createDraftManager(), draftSelections = new Map(), uploads = new Map();',
    ...actions.map(name => app.match(new RegExp('^(?:async )?function ' + name + '\\([\\s\\S]*?^}', 'm'))[0]),
    '({state, drafts, ' + [...actions, ...storage].join(',') + '})',
  ].join('\n'), {
    ...client, api, el, wand, structuredClone, crypto, URL, Blob, location: { pathname: '/' },
    localStorage: { getItem: k => cache.get(k), setItem: (k, v) => cache.set(k, v) },
    fetch: async () => Response.json({ ok: true }), setTimeout: noop, clearTimeout: noop,
    historyOfUse: { start: noop, event: noop }, voiceController: null, readLocalLastFolder: noop, writeLocalLastFolder: noop,
    setOffline: () => assert.fail('unexpected offline state'), closeStream: noop, draftHistory: noop,
    getAllRunningSessions: () => [], renderDesktopReadOnlyFooter: noop, getSelectedEngine: () => initial.engines[0],
    ensureStreamingAssistantMessage: noop, attachRunStream: noop, turnOrigins: noop, isDesktopMirrorSession: () => false,
    refreshCarTrip: noop, startLivePolling: noop, startCarTripPolling: noop,
    renderDesk: noop, renderMessages: noop, renderDeskHeaderAndControls: noop, renderDeskRecentRooms: noop,
    renderRoomBarAndTicker: noop, renderFolderTagHtml: noop, shortEngineLabel: noop, renderAttachmentsStrip: noop,
    updateComposerState: noop, autoResizeTextarea: noop, persistGlobalPrefs: noop, applySessionDataWithActiveRun: noop,
    showAttachError: noop,
  });
  return { ...ui, api, wand, editor, el, write(text) { editor.text = text; ui.saveCurrentDraft({ immediate: true }); } };
}

test('an open Desk follows sends elsewhere and rechecks the exact revision on tap', async () => {
  const b = browser(), { key, onDesk, cast, after } = sentDraft;
  await b.bootstrap();
  b.startFreshRoom();
  const here = b.state.activeDraftKey;
  let reads = 0;
  let remote = { draftVersion: 'editing', drafts: { [key]: onDesk } };
  b.api.listSessions = async () => ({ draftVersion: remote.draftVersion });
  b.api.getDrafts = async () => { reads++; return remote; };
  await b.refreshSessions();
  assert.equal(b.drafts.get(key).text, onDesk.text);
  await b.refreshSessions();
  assert.equal(reads, 1);
  remote = { draftVersion: 'sent', drafts: {}, deletedDrafts: { [key]: cast.updatedAt } };
  await b.resumeDraft(key, onDesk.updatedAt);
  assert.equal(b.drafts.has(key), false);
  assert.equal(b.state.activeDraftKey, here);
  remote = { draftVersion: 'new', drafts: { [key]: after } };
  await b.resumeDraft(key, onDesk.updatedAt);
  assert.equal(b.state.activeDraftKey, here);
  await b.resumeDraft(key, after.updatedAt);
  assert.equal(b.editor.text, after.text);
  const check = Promise.withResolvers();
  b.api.getDrafts = () => check.promise;
  const opening = b.resumeDraft(key, after.updatedAt);
  b.startFreshRoom();
  b.write('Keep typing here');
  check.resolve(remote);
  await opening;
  assert.equal(b.editor.text, 'Keep typing here');

  const reading = Promise.withResolvers();
  b.api.getDrafts = () => reading.promise;
  const card = b.resumeDraft(key, after.updatedAt);
  b.write('Still typing here');
  reading.resolve(remote);
  await card;
  assert.equal(b.editor.text, 'Still typing here');

  for (const action of ['file', 'speech']) {
    const check = Promise.withResolvers(), file = Promise.withResolvers();
    b.api.getDrafts = () => check.promise;
    b.api.uploadAttachment = () => file.promise;
    const opening = b.resumeDraft(key, after.updatedAt);
    const upload = action === 'file' && b.uploadAttachmentFiles([{ name: 'later' }]);
    if (!upload) b.updateVoiceUi('recording');
    check.resolve(remote);
    await opening;
    assert.equal(b.editor.text, 'Still typing here', action);
    if (!upload) b.updateVoiceUi('idle');
    file.resolve({ id: 'later' });
    await upload;
    assert.equal(b.state.pendingAttachments[0].id, 'later');
  }

  // A poll changing the other card isn't a local keystroke.
  const writing = b.state.activeDraftKey;
  const elsewhere = { text: 'Changed elsewhere', updatedAt: b.drafts.get(writing).updatedAt + 1 };
  b.api.getDrafts = async () => ({ drafts: { [key]: after, [writing]: elsewhere } });
  await b.resumeDraft(key, after.updatedAt);
  assert.equal(b.editor.text, after.text);
  assert.equal(b.drafts.get(writing).text, elsewhere.text);
});

test('a poll during speech cannot put the displayed words on a different revision', async () => {
  const { key, onDesk, cast, after } = sentDraft;
  for (const remote of [
    { drafts: {}, deletedDrafts: { [key]: cast.updatedAt } },
    { drafts: { [key]: after } },
  ]) {
    const b = browser();
    await b.bootstrap();
    b.mergeDrafts({ drafts: { [key]: onDesk } });
    b.openUnsentDraft(key);
    b.api.listSessions = async () => ({ draftVersion: 'changed' });
    b.api.getDrafts = async () => ({ ...remote, draftVersion: 'changed' });
    b.state.voiceState = 'recording';
    await b.refreshSessions();
    assert.equal(b.drafts.get(key).updatedAt, onDesk.updatedAt);
    assert.equal(b.editor.text, onDesk.text);
    b.state.voiceState = 'idle';
    await b.refreshSessions();
    assert.equal(b.editor.text, remote.drafts[key]?.text ?? '');
    b.saveCurrentDraft({ immediate: true });
    assert.equal(b.drafts.get(key)?.text, remote.drafts[key]?.text);
  }
});

test('a poll can retire a sent draft before the acknowledgement names its room', async () => {
  const b = browser(), { key, cast } = sentDraft;
  await b.bootstrap();
  b.mergeDrafts({ drafts: { [key]: cast } });
  b.openUnsentDraft(key);
  const ack = Promise.withResolvers();
  let sent;
  b.api.sendChat = payload => { sent = payload; return ack.promise; };
  const sending = b.sendPrompt();
  assert.deepEqual({ ...sent.draft }, { key, updatedAt: cast.updatedAt });
  b.mergeDrafts({ drafts: {}, deletedDrafts: { [key]: cast.updatedAt } });
  assert.equal(b.state.pendingCast?.key, key);
  ack.resolve({ runId: 'run', sessionId: 'arrived' });
  await sending;
  assert.equal(b.state.currentSession.id, 'arrived');
  assert.equal(b.editor.text, '');
  assert.equal(b.drafts.has(key), false);
});

test('a receipt retires the original revision even after a trip to another draft and back', async () => {
  const { sent, other, later } = returnToDraft;
  for (const delivery of ['cast', 'steer', 'queue']) {
    for (const change of ['untouched', 'edit', 'repeat', 'quote', 'upload', 'poll before upload', 'silent', 'dictate', 'stay away']) {
      const b = browser();
      await b.bootstrap();
      b.startFreshRoom();
      b.write(sent);
      const key = b.state.activeDraftKey;
      const revision = b.drafts.get(key).updatedAt;
      const ack = Promise.withResolvers();
      let calls = 0;
      b.api.sendChat = b.api.steerRun = b.api.queueRun = () => { calls++; return ack.promise; };
      if (delivery !== 'cast') b.state.activeRunId = 'running';
      const sending = b.sendPrompt({ delivery });
      assert.equal(calls, 1);
      b.startFreshRoom();
      b.write(other);
      const second = b.state.activeDraftKey;
      if (change !== 'stay away') await b.resumeDraft(key, revision);
      if (change === 'edit') b.write(later);
      if (change === 'repeat') { b.write(''); b.write(sent); }
      if (change === 'quote') b.wand.stage({ id: 'new', excerpt: 'Later' });
      const file = Promise.withResolvers();
      b.api.uploadAttachment = () => file.promise;
      const uploading = change.includes('upload') && b.uploadAttachmentFiles([{ name: 'later' }]);
      if (change === 'poll before upload') b.mergeDrafts({ drafts: {}, deletedDrafts: { [key]: revision } });
      const recording = ['silent', 'dictate'].includes(change);
      if (recording) b.updateVoiceUi('recording');
      ack.resolve({ ok: true, runId: 'run', sessionId: 'new', delivery });
      if (recording) {
        await new Promise(resolve => setImmediate(resolve));
        b.updateVoiceUi('idle');
        // Voice returns its final edit in the same event as the idle transition.
        b.write(change === 'dictate' ? later : sent);
      }
      await sending;
      file.resolve({ id: 'later' });
      await uploading;
      b.mergeDrafts({ drafts: {}, deletedDrafts: { [key]: revision } });
      const expected = ['edit', 'dictate'].includes(change) ? later : ['repeat', 'quote'].includes(change) ? sent : '';
      assert.equal(b.state.currentSession, null);
      assert.equal(b.state.activeDraftKey, change === 'stay away' ? second : key);
      assert.equal(b.editor.text, change === 'stay away' ? other : expected, delivery + ' ' + change);
      assert.equal(b.drafts.get(second).text, other);
      b.startFreshRoom();
      if (uploading) {
        assert.equal(b.drafts.get(key).attachments[0].id, 'later');
        assert.equal(b.drafts.get(key).text, '');
      } else if (expected) {
        assert.equal(b.drafts.get(key).text, expected);
        assert.ok(b.drafts.get(key).updatedAt > revision);
        if (change === 'quote') assert.equal(b.drafts.get(key).quotes[0].id, 'new');
      } else {
        assert.equal(b.drafts.has(key), false);
      }
    }
  }
});

test('a Cast conflict loads the replacement without sending it or offering to retry', async () => {
  const b = browser(), { key, onDesk, after } = sentDraft;
  await b.bootstrap();
  b.mergeDrafts({ drafts: { [key]: onDesk } });
  b.openUnsentDraft(key);
  let calls = 0;
  b.api.getDrafts = async () => ({ drafts: { [key]: after } });
  b.api.sendChat = async () => {
    calls++;
    throw { status: 409, message: 'Changed', data: { draftConflict: true, error: 'Changed' } };
  };
  await b.sendPrompt();
  assert.equal(calls, 1);
  assert.equal(b.state.castTrouble, null);
  assert.equal(b.editor.text, after.text);
  assert.equal(b.state.messages.length, 0);
});

test('New spell stays new when the previous room returns after focus but before the first letter', async () => {
  for (const waitFor of ['bootstrap', 'refresh', 'getSession']) {
    for (const choice of ['new', 'desk', 'other']) {
      const b = browser();
      b.saveLastOpenedSession(old);
      b.saveLastPlane(waitFor === 'refresh' ? 'desk' : 'room');
      const started = Promise.withResolvers(), resume = Promise.withResolvers();
      b.api[waitFor] = args => {
        if (args?.id === 'other') return { ...old, id: 'other' };
        started.resolve();
        return resume.promise;
      };
      const boot = b.bootstrap();
      await started.promise;
      if (choice === 'new') b.startFreshRoom();
      if (choice === 'desk') b.setPlane('desk');
      if (choice === 'other') await b.openRoom('codex', 'other');
      const key = b.state.activeDraftKey;
      if (waitFor === 'getSession') resume.reject({ status: 404 });
      else resume.resolve(initial);
      await boot;
      assert.equal(b.state.plane, choice === 'desk' ? 'desk' : 'room');
      if (choice === 'desk') continue;
      assert.equal(b.state.activeDraftKey, key);
      b.write('First letter');
      assert.equal(b.drafts.get(key).text, 'First letter');
      assert.equal(b.drafts.has('session:codex:previous'), false);
      assert.equal(b.state.currentSession?.id, choice === 'other' ? 'other' : undefined);
    }
  }
});

test('two unsent drafts in one folder, an iPhone draft and legacy keys each open by their own card', async () => {
  const cache = new Map(), b = browser(cache);
  await b.bootstrap();
  const phone = 'new:1A48FA7D-C4E7-5F0B-9C55-1E00E3AC13E4:/root/a:b';
  for (const key of [phone, 'new:/root/a:b', 'new:default']) {
    b.drafts.mergeServer({ [key]: { text: key, updatedAt: 1 } });
    b.openUnsentDraft(key);
    assert.equal(b.state.activeDraftKey, key);
    assert.equal(b.editor.text, key);
    assert.equal(b.state.folder.path, key === 'new:default' ? root.path : folder.path);
  }
  b.startFreshRoom(null, folder);
  const first = b.state.activeDraftKey;
  assert.match(first, /^new:[0-9a-f-]{36}:\/root\/a:b$/i);
  b.write('First');
  b.wand.stage({ id: 'quote', excerpt: 'From a reply' });
  b.startFreshRoom(null, folder);
  const second = b.state.activeDraftKey;
  assert.notEqual(first, second);
  assert.equal(b.editor.text, '');
  assert.equal(b.wand.quotes.length, 0);
  b.write('Second');
  for (const key of [first, second, phone, 'new:/root/a:b', 'new:default']) {
    assert.ok(b.el.draftsCardsList.innerHTML.includes('data-open-draft-new="' + key + '"'));
  }
  await b.pickStartingFolder(root);
  assert.equal(b.editor.text, '');
  b.openUnsentDraft(first);
  const restored = browser(cache);
  await restored.bootstrap();
  assert.equal(restored.state.activeDraftKey, first);
  assert.equal(restored.editor.text, 'First');
  assert.equal(restored.wand.quotes[0].id, 'quote');
  assert.equal(restored.drafts.get(second).text, 'Second');
});

test('an unsent copy and the original room keep separate drafts', async () => {
  const b = browser();
  await b.bootstrap();
  await b.openRoom(old.engine, old.id);
  b.write('Reply');
  await b.openRoom(old.engine, old.id, { fork: true });
  assert.equal(b.editor.text, '');
  b.write('Copy');
  assert.match(b.el.draftsCardsList.innerHTML, /data-open-room="fork"/);
  await b.openRoom(old.engine, old.id);
  assert.equal(b.editor.text, 'Reply');
  await b.openRoom(old.engine, old.id, { fork: true });
  assert.equal(b.editor.text, 'Copy');
});

test('a failed start cannot claim a new blank editor, and a late room ID cannot move a later draft', async () => {
  const b = browser();
  await b.bootstrap();
  b.startFreshRoom();
  const failed = b.state.navigation;
  b.state.sessions = [{ ...old, failedStart: true }];
  b.startFreshRoom();
  const key = b.state.activeDraftKey;
  await b.wordsBack(old.id, failed);
  assert.equal(b.state.activeDraftKey, key);
  assert.equal(b.state.currentSession, null);
  b.write('Next thought');
  b.bindRoom(old);
  assert.equal(b.state.activeDraftKey, 'session:codex:previous');
  assert.equal(b.editor.text, '');
  assert.equal(b.drafts.get(key).text, 'Next thought');
});

test('Fresh start carries just the quote and its reply, leaving the room and its files intact', async () => {
  const b = browser();
  await b.bootstrap();
  await b.openRoom(old.engine, old.id);
  const key = b.state.activeDraftKey;
  b.state.pendingAttachments = [{ id: 'photo' }];
  b.write('Keep here');
  b.wand.stage({ id: 'passage', excerpt: 'Quote', replyText: 'Reply' });
  b.routeQuotes('codex', b.wand.quotes, true);
  assert.equal(b.drafts.get(key).text, 'Keep here');
  assert.equal(b.drafts.get(key).attachments[0].id, 'photo');
  assert.equal(b.drafts.get(key).quotes.length, 0);
  assert.equal(b.editor.text, '');
  assert.equal(b.state.pendingAttachments.length, 0);
  assert.equal(b.wand.quotes[0].replyText, 'Reply');
  const fresh = b.state.activeDraftKey;
  b.routeQuotes('codex', [{ id: 'tray', excerpt: 'Held' }], false);
  assert.notEqual(b.state.activeDraftKey, fresh);
  assert.equal(b.drafts.get(fresh).quotes[0].id, 'passage');
  assert.equal(b.wand.quotes[0].id, 'tray');
});

test('a file batch stays in its starting draft through a switch away and back', async () => {
  const b = browser();
  await b.bootstrap();
  b.startFreshRoom();
  b.write('With two files');
  const key = b.state.activeDraftKey;
  const one = Promise.withResolvers(), two = Promise.withResolvers(), next = Promise.withResolvers();
  b.api.uploadAttachment = file => file.name === 'one' ? one.promise : (next.resolve(), two.promise);
  const uploading = b.uploadAttachmentFiles([{ name: 'one' }, { name: 'two' }]);
  b.startFreshRoom();
  one.resolve({ id: 'one' });
  await next.promise;
  assert.equal(b.state.pendingAttachments.length, 0);
  b.openUnsentDraft(key);
  two.resolve({ id: 'two' });
  await uploading;
  assert.deepEqual(Array.from(b.drafts.get(key).attachments, item => item.id), ['one', 'two']);
  assert.equal(b.editor.text, 'With two files');
});

test('a remote removal also retires uploads that would otherwise recreate the draft', async () => {
  const b = browser();
  await b.bootstrap();
  b.startFreshRoom();
  b.write('Going away');
  const key = b.state.activeDraftKey;
  const file = Promise.withResolvers();
  b.api.uploadAttachment = () => file.promise;
  const uploading = b.uploadAttachmentFiles([{ name: 'one' }, { name: 'two' }]);
  b.startFreshRoom();
  b.mergeDrafts({ drafts: {}, deletedDrafts: { [key]: b.drafts.get(key).updatedAt } });
  file.resolve({ id: 'one' });
  await uploading;
  assert.equal(b.drafts.has(key), false);
  assert.equal(b.state.pendingAttachments.length, 0);
});

test('out-of-order reads cannot restore deletions after a remote or acknowledged local clear', async () => {
  for (const local of [true, false]) {
    const { drafts } = browser();
    const key = 'session:codex:one';
    const late = { [key]: { text: 'old', updatedAt: 25 } };
    drafts.mergeServer(late);
    if (local) drafts.clear(key);
    else drafts.mergeServer({}, { [key]: 25 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(drafts.clear(key, 20), false);
    drafts.mergeServer(late);
    assert.equal(drafts.has(key), false);
    drafts.mergeServer({ [key]: { text: 'new', updatedAt: 26 } });
    assert.equal(drafts.get(key).text, 'new');
  }
});
