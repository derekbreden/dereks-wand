import {
  SHORT_ENGINE_LABELS,
  clearLastOpenedSession,
  createDraftManager,
  createThinkApi,
  createVoiceController,
  dressPage,
  escapeHtml,
  folderColorIndex,
  folderName,
  formatBytesShort,
  formatDuration,
  formatRelativeTime,
  getModeLabel,
  installVisualViewportVars,
  newDraftFolderPath,
  pickDefaultEffort,
  readLastOpenedSession,
  readLastPlane,
  renderMarkdown,
  saveLastOpenedSession,
  saveLastPlane,
  shortAuthBadge,
  shortModelLabel,
} from './think-client.js';
import { installTaps } from './taps.js';
import { observeActivity } from './attention.js';
import { Wand, dictate, freshRoomHeading, liveOrder, previewWords, renderReply, renderUserText, sendEscape } from './wand.js';

const CLIENT_BUILD_HASH = document.querySelector('meta[name="think-build"]')?.getAttribute('content') || '';
const LAST_FOLDER_KEY = 'think:lastFolder';
const CARTRIP_DURATION_CHOICES = [2, 6, 12, 24];
const CARTRIP_FLOOR_CHOICES = [20, 25, 35];

/* ---------- Core State ---------- */

const state = {
  plane: 'desk', // 'desk' | 'room' (mobile switcher; desktop >=960px displays both)
  navigation: 0,
  bootstrapping: false,
  presets: {},
  folders: [],
  engines: [],
  auth: { isLocal: false, device: null },

  folder: null,
  mode: 'think',
  engineId: null,
  modelId: null,
  effort: null,
  rawOptions: { includeContext: false, parallel: false },
  prefs: {
    lastFolder: null,
    mode: 'think',
    engine: null,
    model: null,
    effort: null,
    rawOptions: { includeContext: false, parallel: false },
  },

  engineFilter: '',
  roomSearch: '',
  sessions: [],
  activeSessions: [],
  archivedCount: 0,
  archivedRooms: [],
  pendingArchiveKeys: new Set(),
  pendingRenameKeys: new Set(),
  renameTarget: null,
  lastArchived: null,
  undoToastTimer: null,
  openSwipeRow: null,
  openSwipeKey: null,
  suppressNextDeskClickUntil: 0,
  currentSession: null, // { id, engine, title, cwd, sourceApp, writable }
  messages: [],
  opening: null, // { id, engine, cwd, failed } until the Mac hands over a room's words
  castTrouble: null, // { key, words, retry } after an order whose answer never came

  activeRunId: null,
  runStart: null,
  stopping: null, // the run he asked to stop from this window
  escaping: new Set(),
  queuedItems: [],
  streamSource: null,
  lastEventId: 0,
  lastStreamEventAt: 0,
  streamReconnectTimer: null,
  deskRooms: 60, // how many rooms the Desk asks for
  forkingFromSession: null, // { id, engine, title } ONLY after he taps “Carry on in a copy”

  pendingAttachments: [],
  attachErrorTimer: null,
  activeDraftKey: null,
  openingDraft: null,
  draftVersion: null,

  voiceState: 'idle',
  pendingCast: null,
  castAfterVoice: null,
  receiptAfterVoice: null,
  voiceDraft: null,
  voiceEditor: null,
  voiceFollowScroll: true,
  programmaticComposerScroll: false,
  voiceErrorTimer: null,

  stopArmed: false,
  stopArmTimer: null,

  carTrip: {
    status: null,
    selectedHours: 12,
    selectedFloor: 25,
    sleepDisplayOnLidClose: true,
    busy: false,
    errorMsg: '',
    pollTimer: null,
  },

  offline: false,
  reconnectTimer: null,
  resumeInFlight: false,
  lastResumeAt: 0,
  backgroundedAt: 0,
  livePollTimer: null,
  pairCountdownTimer: null,
  pairExpiresAtMs: 0,
  folderPickerSource: 'desk',
};

/* ---------- DOM Handles ---------- */

const el = {
  lockedView: document.getElementById('lockedView'),
  lockedRetryBtn: document.getElementById('lockedRetryBtn'),
  studioShell: document.getElementById('studioShell'),

  // Plane A — Desk
  deskPlane: document.getElementById('deskPlane'),
  deskScroll: document.getElementById('deskScroll'),
  deskTitleLiveDot: document.getElementById('deskTitleLiveDot'),
  deskCarTripBtn: document.getElementById('deskCarTripBtn'),
  quickNewRoomBtn: document.getElementById('quickNewRoomBtn'),
  liveSection: document.getElementById('liveSection'),
  liveCountBadge: document.getElementById('liveCountBadge'),
  liveCardsList: document.getElementById('liveCardsList'),
  draftsSection: document.getElementById('draftsSection'),
  draftsCountBadge: document.getElementById('draftsCountBadge'),
  draftsCardsList: document.getElementById('draftsCardsList'),
  recentRoomsList: document.getElementById('recentRoomsList'),
  deskDevicesBtn: document.getElementById('deskDevicesBtn'),
  deskDevicesLabel: document.getElementById('deskDevicesLabel'),
  deskArchivedBtn: document.getElementById('deskArchivedBtn'),
  deskArchivedCount: document.getElementById('deskArchivedCount'),

  // Plane B — Focus Room
  backToDeskBtn: document.getElementById('backToDeskBtn'),
  deskLiveBadge: document.getElementById('deskLiveBadge'),
  desktopNewRoomBtn: document.getElementById('desktopNewRoomBtn'),
  roomInspectorBtn: document.getElementById('roomInspectorBtn'),
  roomPillTitleRow: document.getElementById('roomPillTitleRow'),
  roomPillLiveDot: document.getElementById('roomPillLiveDot'),
  roomPillTitle: document.getElementById('roomPillTitle'),
  roomPillEditIcon: document.getElementById('roomPillEditIcon'),
  roomPillDot: document.getElementById('roomPillDot'),
  roomPillText: document.getElementById('roomPillText'),
  rawControls: document.getElementById('rawControls'),
  rawIncludeContext: document.getElementById('rawIncludeContext'),
  rawParallel: document.getElementById('rawParallel'),
  offlineBanner: document.getElementById('offlineBanner'),
  offlineBannerText: document.getElementById('offlineBannerText'),
  offlineRetryBtn: document.getElementById('offlineRetryBtn'),
  messagesScroll: document.getElementById('messagesScroll'),
  messagesContainer: document.getElementById('messagesContainer'),

  // Composer & Read-Only Desktop Footer
  readOnlyFooter: document.getElementById('readOnlyFooter'),
  readOnlyDot: document.getElementById('readOnlyDot'),
  readOnlyTitle: document.getElementById('readOnlyTitle'),
  readOnlySub: document.getElementById('readOnlySub'),
  forkToThinkBtn: document.getElementById('forkToThinkBtn'),
  forkBanner: document.getElementById('forkBanner'),
  forkBannerLabel: document.getElementById('forkBannerLabel'),
  cancelForkBtn: document.getElementById('cancelForkBtn'),
  queueTray: document.getElementById('queueTray'),
  liveSpell: document.getElementById('liveSpell'),
  jumpToSpell: document.getElementById('jumpToSpell'),
  agentWork: document.getElementById('agentWork'),
  workingWords: document.getElementById('workingWords'),
  escapeSpell: document.getElementById('escapeSpell'),
  voiceBar: document.getElementById('voiceBar'),
  voiceBarText: document.getElementById('voiceBarText'),
  voiceMeterFill: document.getElementById('voiceMeterFill'),
  voiceCancelBtn: document.getElementById('voiceCancelBtn'),
  voiceDoneBtn: document.getElementById('voiceDoneBtn'),
  composerForm: document.getElementById('composerForm'),
  attachmentsStrip: document.getElementById('attachmentsStrip'),
  attachError: document.getElementById('attachError'),
  castTrouble: document.getElementById('castTrouble'),
  castTroubleText: document.getElementById('castTroubleText'),
  castRetryBtn: document.getElementById('castRetryBtn'),
  pictureDialog: document.getElementById('pictureDialog'),
  promptInput: document.getElementById('promptInput'),
  ramblingInput: document.getElementById('ramblingInput'),
  attachBtn: document.getElementById('attachBtn'),
  attachInput: document.getElementById('attachInput'),
  micBtn: document.getElementById('micBtn'),
  ramblingMicBtn: document.getElementById('ramblingMicBtn'),
  stopBtn: document.getElementById('stopBtn'),
  queueBtn: document.getElementById('queueBtn'),
  sendBtn: document.getElementById('sendBtn'),

  // Sheets
  inspectorSheet: document.getElementById('inspectorSheet'),
  inspectorChangeFolderBtn: document.getElementById('inspectorChangeFolderBtn'),
  inspectorFolderDot: document.getElementById('inspectorFolderDot'),
  inspectorFolderName: document.getElementById('inspectorFolderName'),
  inspectorModeBtns: Array.from(document.querySelectorAll('.mode-seg-btn')),
  inspectorEngineSection: document.getElementById('inspectorEngineSection'),
  inspectorEngineGrid: document.getElementById('inspectorEngineGrid'),
  inspectorModelList: document.getElementById('inspectorModelList'),
  inspectorEffortSection: document.getElementById('inspectorEffortSection'),
  inspectorEffortRow: document.getElementById('inspectorEffortRow'),
  inspectorRawSection: document.getElementById('inspectorRawSection'),
  inspectorRawToggleBtn: document.getElementById('inspectorRawToggleBtn'),
  inspectorRawToggleState: document.getElementById('inspectorRawToggleState'),
  inspectorCarTripBtn: document.getElementById('inspectorCarTripBtn'),
  inspectorCarTripDot: document.getElementById('inspectorCarTripDot'),
  inspectorCarTripTitle: document.getElementById('inspectorCarTripTitle'),
  inspectorCarTripSub: document.getElementById('inspectorCarTripSub'),
  inspectorPairBtn: document.getElementById('inspectorPairBtn'),
  inspectorPairLabel: document.getElementById('inspectorPairLabel'),

  folderSheet: document.getElementById('folderSheet'),
  folderSearchInput: document.getElementById('folderSearchInput'),
  folderOptionsList: document.getElementById('folderOptionsList'),

  carTripSheet: document.getElementById('carTripSheet'),
  carTripBody: document.getElementById('carTripBody'),

  pairSheet: document.getElementById('pairSheet'),
  pairQrStage: document.getElementById('pairQrStage'),
  pairCountdown: document.getElementById('pairCountdown'),
  refreshQrBtn: document.getElementById('refreshQrBtn'),
  pairNotice: document.getElementById('pairNotice'),
  devicesList: document.getElementById('devicesList'),

  archivedSheet: document.getElementById('archivedSheet'),
  archivedList: document.getElementById('archivedList'),

  renameSheet: document.getElementById('renameSheet'),
  renameForm: document.getElementById('renameForm'),
  renameInput: document.getElementById('renameInput'),
  renameClearBtn: document.getElementById('renameClearBtn'),
  renameMeta: document.getElementById('renameMeta'),
  renameSaveBtn: document.getElementById('renameSaveBtn'),
  renameArchiveBtn: document.getElementById('renameArchiveBtn'),

  stopSheet: document.getElementById('stopSheet'),
  stopKeepRunningBtn: document.getElementById('stopKeepRunningBtn'),
  stopConfirmActionBtn: document.getElementById('stopConfirmActionBtn'),

  undoToast: document.getElementById('undoToast'),
  undoToastText: document.getElementById('undoToastText'),
  undoToastBtn: document.getElementById('undoToastBtn'),
};

let activeSwipe = null;
let pendingDeskRerender = false;
const SWIPE_ACTION_WIDTH = 92;

const ARCHIVE_BOX_ICON_SVG =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="5" rx="1.5"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/></svg>';

const PENCIL_ICON_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>';

/* ---------- Client & Drafts ---------- */

const drafts = createDraftManager();
const historyOfUse = observeActivity('wand', () => ({
  screen: state.plane, session: state.currentSession?.id,
  engine: state.currentSession?.engine || state.engineId, messages: state.messages,
}), document.getElementById('activityToggle'), () => draftHistory(true));

let previousQuotes = new Set();
function draftHistory(restored = false) {
  const draft = state.activeDraftKey || getCurrentDraftKey();
  const kind = restored ? 'snapshot' : 'edit';
  for (const [index, editor] of wand.inputs.entries()) {
    historyOfUse.revision(index ? 'rambling' : 'spell', editor.text,
      { draft, via: editor.spans.at(-1)?.origin || 'tapped' }, undefined, kind);
  }
  const ids = new Set();
  for (const q of wand.quotes) {
    ids.add(q.id);
    if (!restored && !previousQuotes.has(q.id)) {
      historyOfUse.event('quote', { engine: q.sourceEngine, session: q.sourceSessionID,
        message: q.sourceMessageID, target: 'excerpt', text: q.excerpt, detail: { draft, id: q.id, role: q.sourceRole, intent: 'stage' } });
    }
    historyOfUse.revision('quote ' + q.id, q.replyText || '', { draft }, undefined, kind);
  }
  if (!restored) for (const id of previousQuotes) {
    if (!ids.has(id)) historyOfUse.event('dismiss', { target: 'quote ' + id, detail: { draft } });
  }
  previousQuotes = ids;
}
const draftSelections = new Map();
const uploads = new Map(); // local ID → file still on its way, bound to its original draft
let voiceController = null;

const api = createThinkApi({
  onAuthRequired: () => showLockedView(),
  onOnlineChange: (online) => {
    if (online && state.offline) setOffline(false);
  },
});

const wand = new Wand({
  api, state, el,
  onChange(immediate = false) {
    draftHistory();
    autoResizeTextarea();
    updateComposerState();
    saveCurrentDraft({ immediate });
  },
  onMic: toggleVoice,
  onFresh: routeQuotes,
  onSource: openRoom,
  readOnly: () => isReadOnlyDesktopRoom() && !isExplicitlyForking(),
  openRoomPlane: () => setPlane('room'),
});

function routeQuotes(engine, quotes, move) {
  const toMove = structuredClone(quotes);
  if (move && (state.currentSession || state.activeRunId)) {
    // Save the remaining words under their original room's key before binding
    // the deck to a new one. A fresh draft is always reviewed before casting.
    wand.quotes = [];
    wand.deckChanged();
  }
  if (!move || state.currentSession || state.activeRunId) {
    startFreshRoom(null, state.folder);
  } else {
    toMove.length = 0; // Already in a new room. Keep the original draft intact.
  }
  state.mode = engine === 'raw' ? 'raw' : 'think';
  syncEngineSelectionForMode(engine);
  setPlane('room');
  renderRoomBarAndTicker();
  renderMessages({ stickToBottom: true });
  for (const quote of toMove) wand.stage(quote);
  el.promptInput.focus();
}

/* ---------- Helpers ---------- */

function folderDisplayName(folder) {
  if (!folder) return 'All ~/Developer';
  return folder.isRoot ? 'All ~/Developer' : folder.name;
}

function folderShortNameFromPath(cwd) {
  if (!cwd) return 'Developer';
  const match = state.folders.find((f) => f.path === cwd);
  if (match) return match.isRoot ? 'Developer' : match.name;
  return folderName(cwd);
}

function shortEngineLabel(engineId) {
  if (!engineId) return '';
  return SHORT_ENGINE_LABELS[engineId] || state.engines.find((e) => e.id === engineId)?.label || engineId;
}

function getEnginesForMode(mode) {
  const preset = state.presets?.[mode];
  const allowed = Array.isArray(preset?.engines) ? preset.engines : null;
  if (allowed && allowed.length > 0) {
    const filtered = state.engines.filter((e) => allowed.includes(e.id));
    if (filtered.length > 0) return filtered;
  }
  if (mode === 'raw') {
    const rawOnly = state.engines.filter((e) => e.id === 'raw');
    return rawOnly.length > 0 ? rawOnly : state.engines;
  }
  const nonRaw = state.engines.filter((e) => e.id !== 'raw');
  return nonRaw.length > 0 ? nonRaw : state.engines;
}

function getSelectedEngine() {
  const candidates = getEnginesForMode(state.mode);
  return candidates.find((e) => e.id === state.engineId) || candidates.find((e) => e.ok) || candidates[0] || null;
}

function getSelectedModel(engine) {
  if (!engine || !Array.isArray(engine.models) || engine.models.length === 0) return null;
  return engine.models.find((m) => m.id === state.modelId) || engine.models[0];
}

function syncEngineSelectionForMode(preferredEngineId, preferredModelId, preferredEffort) {
  const prevModelId = state.modelId;
  const candidates = getEnginesForMode(state.mode);
  const presetDefault = state.presets?.[state.mode]?.defaultEngine;
  const chosenEngine =
    candidates.find((e) => e.id === preferredEngineId) ||
    candidates.find((e) => e.id === state.engineId) ||
    candidates.find((e) => e.id === presetDefault && e.ok) ||
    candidates.find((e) => e.ok) ||
    candidates.find((e) => e.id === presetDefault) ||
    candidates[0] ||
    null;

  state.engineId = chosenEngine?.id || null;
  const models = Array.isArray(chosenEngine?.models) ? chosenEngine.models : [];
  const chosenModel =
    models.find((m) => m.id === preferredModelId) ||
    models.find((m) => m.id === state.modelId) ||
    models.find((m) => m.default) ||
    models[0] ||
    null;

  state.modelId = chosenModel?.id || null;
  const efforts = Array.isArray(chosenModel?.efforts) ? chosenModel.efforts : [];
  if (efforts.length > 0) {
    const defaultEf = chosenModel?.defaultEffort || pickDefaultEffort(efforts, chosenModel?.id);
    const modelChanged = chosenModel?.id !== prevModelId;
    state.effort = efforts.includes(preferredEffort)
      ? preferredEffort
      : !modelChanged && efforts.includes(state.effort)
        ? state.effort
        : defaultEf;
  } else {
    state.effort = null;
  }
}

function isSameSession(a, b) {
  return Boolean(a && b && a.id === b.id && a.engine === b.engine);
}

function isDesktopMirrorSession(sess) {
  return Boolean(sess && sess.engine === 'antigravity' && sess.sourceApp === 'antigravity-desktop');
}

function isReadOnlyDesktopRoom() {
  return isDesktopMirrorSession(state.currentSession) && !state.activeRunId;
}

function isExplicitlyForking() {
  return Boolean(
    state.forkingFromSession &&
      state.currentSession &&
      state.forkingFromSession.id === state.currentSession.id &&
      state.forkingFromSession.engine === state.currentSession.engine,
  );
}

function getAllRunningSessions() {
  const byKey = new Map();
  for (const s of state.activeSessions || []) {
    byKey.set(`${s.engine}:${s.id}`, { ...s, running: true });
  }
  for (const s of state.sessions || []) {
    if (s.running) {
      const k = `${s.engine}:${s.id}`;
      if (!byKey.has(k)) byKey.set(k, { ...s, running: true });
    }
  }
  if (state.activeRunId && state.currentSession?.id && state.currentSession?.engine) {
    const k = `${state.currentSession.engine}:${state.currentSession.id}`;
    if (!byKey.has(k)) {
      byKey.set(k, {
        id: state.currentSession.id,
        engine: state.currentSession.engine,
        title: state.currentSession.title || 'Active room',
        cwd: state.currentSession.cwd || state.folder?.path || '',
        sourceApp: state.currentSession.sourceApp || null,
        updatedAt: new Date().toISOString(),
        running: true,
      });
    }
  }
  return Array.from(byKey.values()).sort((a, b) => (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0));
}

function getOtherRunningSessions() {
  const all = getAllRunningSessions();
  if (!state.currentSession) return all;
  return all.filter((s) => !isSameSession(s, state.currentSession));
}

/* ---------- Plane Navigation ---------- */

function setPlane(nextPlane) {
  state.navigation++;
  state.plane = nextPlane === 'room' ? 'room' : 'desk';
  el.studioShell.dataset.plane = state.plane;
  saveLastPlane(state.plane);
  if (state.plane === 'desk') {
    saveCurrentDraft({ immediate: true });
    renderDesk();
  }
}

/* ---------- Offline, Foreground Resume & Lock Screen ---------- */

function showLockedView() {
  historyOfUse.stop();
  closeStream();
  wand.dialog.close();
  wand.book = [];
  wand.tray = [];
  if (wand.speaking) window.speechSynthesis?.cancel();
  el.studioShell.classList.add('hidden');
  el.lockedView.classList.remove('hidden');
}

function setOffline(isOffline, message) {
  state.offline = isOffline;
  if (isOffline) {
    el.offlineBannerText.textContent = message || 'Mac is offline or asleep — reconnecting…';
    el.offlineBanner.classList.remove('hidden');
    scheduleReconnect();
  } else {
    el.offlineBanner.classList.add('hidden');
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }
  }
}

function scheduleReconnect() {
  if (state.reconnectTimer) return;
  state.reconnectTimer = setTimeout(async () => {
    state.reconnectTimer = null;
    await checkConnectionAndResume({ reason: 'reconnect_timer', forceReattach: true });
  }, 4000);
}

async function checkConnectionAndResume({ reason = 'manual', forceReattach = false } = {}) {
  if (state.resumeInFlight) return;
  const now = Date.now();
  const wasBackgrounded = state.backgroundedAt > 0;
  if (reason === 'focus' && !wasBackgrounded && !state.offline && now - state.lastResumeAt < 1500) {
    return;
  }

  state.resumeInFlight = true;
  state.lastResumeAt = now;
  state.backgroundedAt = 0;

  try {
    const health = await api.health();
    if (
      CLIENT_BUILD_HASH &&
      health?.buildHash &&
      health.buildHash !== CLIENT_BUILD_HASH &&
      !state.activeRunId &&
      state.voiceState === 'idle'
    ) {
      saveCurrentDraft({ immediate: true, useBeacon: true });
      window.location.reload();
      return;
    }

    setOffline(false);

    // If initial boot happened while Mac was asleep/offline, complete full bootstrap now
    if (!state.folders.length) {
      state.resumeInFlight = false;
      await bootstrap();
      return;
    }

    wand.refresh();
    takeDrafts();

    await refreshSessions({ silent: true, skipOpenLive: true });
    await reconcileOpenRoomOrRun({
      forceReattach: Boolean(forceReattach || wasBackgrounded || reason === 'visibility' || reason === 'pageshow' || reason === 'online'),
      landing: wasBackgrounded, // the answer came while he was away
    });
  } catch (err) {
    if (err?.status === 401) {
      showLockedView();
    } else {
      setOffline(true);
    }
  } finally {
    state.resumeInFlight = false;
  }
}

/* ---------- Drafts ---------- */

/** The Mac's copy of what he is writing, on this device or another. */
async function takeDrafts() {
  const d = await api.getDrafts().catch(() => null);
  if (!d?.drafts) return;
  if (mergeDrafts(d)) renderDesk();
}

function mergeDrafts(d) {
  // A recording still owns the editor. Never move its cached revision
  // ahead of the displayed words; the next idle poll will take the change.
  if (state.voiceState !== 'idle') return false;
  state.draftVersion = d.draftVersion;
  const changed = drafts.mergeServer(d.drafts, d.deletedDrafts);
  for (const [id, entry] of uploads) {
    if (changed.has(entry.draftKey) && !drafts.has(entry.draftKey)) {
      // A file still uploading was picked after Cast. The poll may see
      // our send before the receipt, even if we left the draft meanwhile.
      const sending = state.draftCasts?.get(entry.draftKey);
      if (sending && sending === d.deletedDrafts?.[entry.draftKey]) continue;
      uploads.delete(id);
      if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
    }
  }
  if (changed.has(state.activeDraftKey)) {
    state.castTrouble = null;
    loadDraftForCurrentRoom(state.activeDraftKey, true);
  }
  return changed.size > 0;
}

/** No agent got his words, so the Mac put them back. Show them in the box they came from. */
async function wordsBack(runId, navigation) {
  // A new room that never opened has only the Mac's name for it.
  const room = state.sessions.find((s) => s.id === runId && s.failedStart);
  if (room && state.navigation === navigation && !state.currentSession && !state.activeRunId && composerEmpty()) {
    state.currentSession = { id: room.id, engine: room.engine, title: room.title, cwd: room.cwd, sourceApp: room.sourceApp || null, writable: true };
    saveLastOpenedSession(state.currentSession);
    loadDraftForCurrentRoom();
    renderRoomBarAndTicker();
  }
  await takeDrafts();
}

function composerEmpty() {
  return state.voiceState === 'idle' && !wand.quotes.length && !state.pendingAttachments.length &&
    !wand.inputs.some(editor => editor.text.trim());
}

function getCurrentDraftKey() {
  if (state.currentSession?.engine && state.currentSession?.id) {
    if (isExplicitlyForking()) {
      return drafts.forkKey(state.currentSession.engine, state.currentSession.id);
    }
    return drafts.sessionKey(state.currentSession.engine, state.currentSession.id);
  }
  return state.activeDraftKey ??= drafts.newKey(state.folder?.path);
}

function saveCurrentDraft({ immediate = false, useBeacon = false } = {}) {
  const key = state.activeDraftKey || getCurrentDraftKey();
  if (!key) return;
  const had = drafts.has(key), before = drafts.get(key);
  drafts.save(
    key,
    {
      ...wand.snapshot(),
      attachments: state.pendingAttachments,
    },
    { immediate, useBeacon },
  );
  const nowHas = drafts.has(key);
  if (drafts.get(key) !== before) state.openingDraft = null;
  if (nowHas) {
    if (!had && !state.currentSession) saveLastOpenedSession({ draftKey: key });
    draftSelections.set(key, { revision: drafts.get(key).updatedAt,
      fields: wand.inputs.map(editor => editor.selection()), quotes: wand.quoteSelections() });
  } else {
    draftSelections.delete(key);
  }
  if (had !== nowHas || nowHas) {
    renderDeskDraftsSection();
    if (had !== nowHas) renderDeskRecentRooms();
  }
}

function clearPendingAttachmentsUi() {
  for (const att of state.pendingAttachments) {
    if (att.previewUrl && !att.uploading) {
      try {
        URL.revokeObjectURL(att.previewUrl);
      } catch {
        // Ignore
      }
    }
  }
  state.pendingAttachments = [];
  renderAttachmentsStrip();
}

function loadDraftForCurrentRoom(nextKey = getCurrentDraftKey(), refreshing = false) {
  // A poll can see our accepted deletion before the Cast response names the room.
  if (!refreshing) state.pendingCast = null;
  state.castAfterVoice = null;
  state.activeDraftKey = nextKey;
  clearPendingAttachmentsUi();
  const saved = drafts.get(nextKey);
  const prior = draftSelections.get(nextKey);
  const selections = prior?.revision === saved?.updatedAt ? prior : undefined;
  wand.load(saved, selections?.fields, selections?.quotes);
  draftHistory(true);
  state.pendingAttachments = Array.isArray(saved?.attachments)
    ? saved.attachments.map((a) => ({ ...a, localId: a.id, uploading: false }))
    : [];
  for (const entry of uploads.values()) {
    if (entry.draftKey === nextKey) state.pendingAttachments.push(entry);
  }
  renderAttachmentsStrip();
  updateComposerState();
  autoResizeTextarea();
  if (!selections) {
    for (const { input } of wand.allInputs) input.scrollTop = input.scrollHeight;
  }
}

function prepareForRoomSwitch() {
  state.opening = null;
  if (voiceController && voiceController.getState() !== 'idle') {
    saveCurrentDraft({ immediate: true });
    state.castAfterVoice = null;
    voiceController.cancel();
    updateVoiceUi('idle');
    return;
  }
  saveCurrentDraft({ immediate: true });
}

// The send response, stream or foreground check can be first to supply a
// room ID. Leave any subsequent edits under the key where they were made.
function bindRoom(room) {
  state.currentSession = room;
  saveLastOpenedSession(room);
  if (state.activeDraftKey !== getCurrentDraftKey()) {
    prepareForRoomSwitch();
    loadDraftForCurrentRoom();
  }
}

/* ---------- Rendering: Plane A (The Desk) ---------- */

function renderDeskHeaderAndControls() {
  const running = getAllRunningSessions();
  el.deskTitleLiveDot.classList.toggle('hidden', running.length === 0);

  const pairLabel = state.auth.isLocal ? 'Pair Phone' : 'Devices';
  el.deskDevicesLabel.textContent = pairLabel;
  el.inspectorPairLabel.textContent = state.auth.isLocal ? 'Pair Phone (QR) & Devices' : 'Paired Devices';

  const archCount = Number(state.archivedCount) || 0;
  el.deskArchivedBtn.classList.toggle('hidden', archCount <= 0);
  el.deskArchivedCount.textContent = String(archCount);
}

// Two rooms can begin with the same words. The title stays his. What tells them
// apart is lit in the line below it, and an exact time stands in for “6h”.
function roomFacts(room) {
  const rooms = new Map([...state.activeSessions, ...state.sessions].map((r) => [`${r.engine}:${r.id}`, r]));
  const twins = [...rooms.values()].filter((r) => r.title && r.title === room.title);
  const app = shortEngineLabel(room.engine) + (isDesktopMirrorSession(room) ? ' · Desktop' : '');
  let when = formatRelativeTime(room.updatedAt);
  if (when && twins.filter((r) => r.engine === room.engine).length > 1) {
    const then = new Date(room.updatedAt);
    const days = (Date.now() - then) / 86_400_000;
    const day = then.toDateString() === new Date().toDateString() ? {} : days < 6 ? { weekday: 'short' } : { month: 'short', day: 'numeric' };
    when = then.toLocaleString(undefined, { ...day, hour: 'numeric', minute: '2-digit' });
  }
  return { when, tag: `<span class="tag${twins.length > 1 ? ' tells' : ''}">${escapeHtml(app)}</span>` };
}

function renderFolderTagHtml(folderName) {
  const label = String(folderName || '').trim() || 'Developer';
  const idx = folderColorIndex(label);
  return `<span class="tag folder-tag" data-folder-color="${idx}"><span class="folder-dot"></span><span>${escapeHtml(label)}</span></span>`;
}

function wrapSwipeableRoomCard(s, cardClasses, innerHtml) {
  const key = `${s.engine}:${s.id}`;
  const isOpen = state.openSwipeKey === key;
  const openTransform = isOpen ? ` style="transform: translate3d(-${SWIPE_ACTION_WIDTH}px, 0, 0)"` : '';
  return `
    <div class="swipe-row${isOpen ? ' is-open' : ''}" data-swipe-row="1" data-session-id="${escapeHtml(s.id)}" data-session-engine="${escapeHtml(s.engine)}" data-session-cwd="${escapeHtml(s.cwd || '')}" data-session-title="${escapeHtml(s.title || 'Untitled room')}">
      <div class="swipe-tray" aria-hidden="${isOpen ? 'false' : 'true'}">
        <button class="swipe-archive-btn" type="button" data-archive-action="1" tabindex="${isOpen ? '0' : '-1'}">
          ${ARCHIVE_BOX_ICON_SVG}
          <span>Archive</span>
        </button>
      </div>
      <div class="room-card ${cardClasses}" role="button" tabindex="0" data-open-room="1" data-session-id="${escapeHtml(s.id)}" data-session-engine="${escapeHtml(s.engine)}" data-session-cwd="${escapeHtml(s.cwd || '')}"${openTransform}>
        <div class="room-quick-actions">
          <button class="room-quick-rename" type="button" data-quick-rename="1" aria-label="Rename room" title="Rename room">
            ${PENCIL_ICON_SVG}
          </button>
          <button class="room-quick-archive" type="button" data-quick-archive="1" aria-label="Archive room" title="Archive room">
            ${ARCHIVE_BOX_ICON_SVG}
          </button>
        </div>
        ${innerHtml}
      </div>
    </div>
  `;
}

function syncOpenSwipeRowRef() {
  if (!state.openSwipeKey) {
    state.openSwipeRow = null;
    return;
  }
  const openEl = el.deskScroll?.querySelector('.swipe-row.is-open') || null;
  state.openSwipeRow = openEl;
  if (!openEl) state.openSwipeKey = null;
}

function renderDeskLiveSection() {
  if (activeSwipe) {
    pendingDeskRerender = true;
    return;
  }
  const running = getAllRunningSessions();
  el.liveSection.classList.toggle('hidden', running.length === 0);
  el.liveCountBadge.textContent = String(running.length);
  if (running.length === 0) {
    el.liveCardsList.innerHTML = '';
    syncOpenSwipeRowRef();
    return;
  }

  el.liveCardsList.innerHTML = running
    .map((s) => {
      const repo = folderShortNameFromPath(s.cwd);
      const isViewing = isSameSession(s, state.currentSession);
      const { when, tag } = roomFacts(s);
      const inner = `
        <div class="room-card-top">
          <div class="room-card-title-wrap">
            <span class="live-dot"></span>
            <span class="room-card-title">${escapeHtml(s.title || 'Running session')}</span>
          </div>
          ${when ? `<span class="room-card-time">${escapeHtml(when)}</span>` : ''}
        </div>
        <div class="room-card-meta">
          ${renderFolderTagHtml(repo)}
          ${tag}
        </div>
      `;
      return wrapSwipeableRoomCard(s, `live-card${isViewing ? ' active' : ''}`, inner);
    })
    .join('');
  syncOpenSwipeRowRef();
}

function describeDraftEntry(key, rec) {
  const firstLine =
    String(rec?.text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(line => line && line !== '(') || '';
  const attCount = Array.isArray(rec?.attachments) ? rec.attachments.length : 0;
  const hasText = Boolean(firstLine);
  const snippet = firstLine || (rec?.quotes?.length ? `“${rec.quotes[0].excerpt.slice(0, 110)}”` : '') || (attCount > 0 ? `${attCount} attachment${attCount === 1 ? '' : 's'} ready` : '');
  const rel = formatRelativeTime(rec?.updatedAt ? new Date(rec.updatedAt).toISOString() : '');

  if (key.startsWith('session:') || key.startsWith('fork:')) {
    const isFork = key.startsWith('fork:');
    const rest = key.slice(isFork ? 5 : 8);
    const sep = rest.indexOf(':');
    const engine = sep > 0 ? rest.slice(0, sep) : '';
    const id = sep > 0 ? rest.slice(sep + 1) : rest;
    const match =
      state.sessions.find((s) => s.engine === engine && s.id === id) ||
      state.activeSessions.find((s) => s.engine === engine && s.id === id) ||
      (state.currentSession?.engine === engine && state.currentSession?.id === id ? state.currentSession : null);
    const repo = match?.cwd ? folderShortNameFromPath(match.cwd) : '';
    return {
      kind: isFork ? 'fork' : 'session',
      engine,
      id,
      cwd: match?.cwd || '',
      title: match?.title || `${shortEngineLabel(engine)} thread`,
      repo,
      snippet,
      hasText,
      attCount,
      rel,
    };
  }

  const folderPath = newDraftFolderPath(key);
  const matchedFolder = state.folders.find((f) => f.path === folderPath) || null;
  const repo = matchedFolder ? folderDisplayName(matchedFolder) : folderPath ? folderShortNameFromPath(folderPath) : 'All ~/Developer';
  return {
    kind: 'new',
    title: 'New room draft',
    repo,
    snippet,
    attCount,
    rel,
  };
}

function renderDeskDraftsSection() {
  const all = drafts.getAll() || {};
  const entries = Object.entries(all)
    .filter(([key]) => drafts.has(key))
    .sort((a, b) => (Number(b[1]?.updatedAt) || 0) - (Number(a[1]?.updatedAt) || 0));

  el.draftsSection.classList.toggle('hidden', entries.length === 0);
  el.draftsCountBadge.textContent = String(entries.length);
  if (entries.length === 0) {
    el.draftsCardsList.innerHTML = '';
    return;
  }

  el.draftsCardsList.innerHTML = entries
    .map(([key, rec]) => {
      const info = describeDraftEntry(key, rec);
      const attrs =
        info.kind === 'new'
          ? `data-open-draft-new="${escapeHtml(key)}"`
          : `data-open-room="${info.kind}" data-session-id="${escapeHtml(info.id)}" data-session-engine="${escapeHtml(info.engine)}" data-session-cwd="${escapeHtml(info.cwd)}"`;
      return `
        <button class="room-card draft-card" type="button" data-draft-key="${escapeHtml(key)}" data-revision="${Number(rec.updatedAt)}" ${attrs}>
          <div class="room-card-top">
            <div class="room-card-title-wrap">
              <span class="room-card-title">${escapeHtml(info.title)}</span>
            </div>
            ${info.rel ? `<span class="room-card-time">${escapeHtml(info.rel)}</span>` : ''}
          </div>
          ${info.snippet ? `<div class="draft-snippet">${escapeHtml(info.snippet)}</div>` : ''}
          <div class="room-card-meta">
            <span class="tag draft">${info.kind === 'fork' ? 'Draft for a copy' : 'Draft'}</span>
            ${info.repo ? renderFolderTagHtml(info.repo) : ''}
            ${info.engine ? `<span class="tag">${escapeHtml(shortEngineLabel(info.engine))}</span>` : ''}
            ${info.hasText && info.attCount > 0 ? `<span class="tag">${info.attCount} file${info.attCount === 1 ? '' : 's'}</span>` : ''}
          </div>
        </button>
      `;
    })
    .join('');
}

function renderDeskRecentRooms() {
  if (activeSwipe) {
    pendingDeskRerender = true;
    return;
  }
  const liveKeys = new Set(getAllRunningSessions().map((s) => `${s.engine}:${s.id}`));
  const filtered = state.sessions.filter((s) => !liveKeys.has(`${s.engine}:${s.id}`));

  if (!filtered.length) {
    el.recentRoomsList.innerHTML = `<div class="desk-empty">No rooms yet.</div>`;
    syncOpenSwipeRowRef();
    return;
  }

  el.recentRoomsList.innerHTML = filtered
    .map((s) => {
      const isViewing = isSameSession(s, state.currentSession);
      const hasDraft = drafts.has(drafts.sessionKey(s.engine, s.id)) || drafts.has(drafts.forkKey(s.engine, s.id));
      const { when, tag } = roomFacts(s);
      const repo = folderShortNameFromPath(s.cwd);
      const inner = `
        <div class="room-card-top">
          <div class="room-card-title-wrap">
            ${s.running ? '<span class="live-dot"></span>' : ''}
            <span class="room-card-title">${escapeHtml(s.title || 'Untitled room')}</span>
          </div>
          ${when ? `<span class="room-card-time">${escapeHtml(when)}</span>` : ''}
        </div>
        <div class="room-card-meta">
          ${renderFolderTagHtml(repo)}
          ${tag}
          ${s.running ? '<span class="tag live">Live</span>' : ''}
          ${s.failedStart ? '<span class="tag draft">Couldn’t start</span>' : ''}
          ${s.undelivered ? '<span class="tag draft">Not delivered</span>' : ''}
          ${s.unfinished ? '<span class="tag draft">Didn’t finish</span>' : ''}
          ${hasDraft ? '<span class="tag draft">Draft</span>' : ''}
        </div>
      `;
      return wrapSwipeableRoomCard(s, isViewing ? 'active' : '', inner);
    })
    .join('') + deskEndHtml();
  syncOpenSwipeRowRef();
}

// The Mac hands over the newest rooms. Where they stop, say so, and go on when he asks.
const DESK_ROOMS = [60, 200];
function deskEndHtml() {
  if (state.sessions.length + state.pendingArchiveKeys.size < state.deskRooms) return '';
  return state.deskRooms < DESK_ROOMS.at(-1)
    ? '<button class="btn-subtle desk-older" type="button" data-older-rooms>Older rooms</button>'
    : `<div class="desk-end">These are your newest ${state.sessions.length} rooms.</div>`;
}

function renderDesk() {
  renderDeskHeaderAndControls();
  renderDeskLiveSection();
  renderDeskDraftsSection();
  renderDeskRecentRooms();
}

/* ---------- Rendering: Plane B (Focus Room Bar, Ticker, Messages, Composer) ---------- */

function resolveCurrentRoomTitle() {
  if (!state.currentSession) return '';
  if (state.currentSession.title && state.currentSession.title.trim()) {
    return state.currentSession.title.trim();
  }
  const match =
    state.sessions.find((s) => isSameSession(s, state.currentSession)) ||
    state.activeSessions.find((s) => isSameSession(s, state.currentSession));
  if (match?.title && match.title.trim()) {
    state.currentSession.title = match.title.trim();
    return state.currentSession.title;
  }
  const firstUser = state.messages.find((m) => m.role === 'user' && m.text && m.text.trim());
  if (firstUser) {
    return firstUser.text.replace(/^@\[Quote\]\s*/g, '').trim().split(/\r?\n/)[0].slice(0, 80);
  }
  return 'Untitled room';
}

function resolveLastUserMessagePreview() {
  for (let i = state.messages.length - 1; i >= 0; i -= 1) {
    const m = state.messages[i];
    if (!m || m.role !== 'user') continue;
    if (m.text === '`') continue;
    // His own words, not a passage he quoted. The careful ones come before a bare `(`.
    const raw = String(m.text || '').replace(/^@\[Quote\]\s*/g, '');
    const own = raw.split('\n').filter((line) => !line.trimStart().startsWith('>')).join('\n');
    const [prose] = own.split(/^\([ \t]*$/m).map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (prose) return prose;
    const fallbackText = raw.replace(/^\([ \t]*$/gm, '').replace(/^>\s?/gm, '').replace(/\s+/g, ' ').trim();
    if (fallbackText) return `“${fallbackText}”`;
    const atts = Array.isArray(m.attachments) ? m.attachments : [];
    if (atts.length > 0) {
      const allImg = atts.every((a) => a.isImage);
      if (atts.length === 1) return allImg ? 'Sent a photo' : `Sent ${atts[0].name || 'a file'}`;
      return allImg ? `Sent ${atts.length} photos` : `Sent ${atts.length} attachments`;
    }
  }
  return '';
}

function renderRoomBarAndTicker() {
  document.body.dataset.mode = state.mode;

  // Live count badge on ‹ Desk pill: ONLY count OTHER running rooms
  const otherRunning = getOtherRunningSessions();
  el.deskLiveBadge.classList.toggle('hidden', otherRunning.length === 0);
  el.deskLiveBadge.textContent = String(otherRunning.length);

  // Unified Room Pill: 2 crisp lines when a session is open (Title + Context), 1 clean line when fresh
  const folderShort = folderShortNameFromPath(state.currentSession?.cwd || state.folder?.path);
  const eng = getSelectedEngine();
  const model = getSelectedModel(eng);
  const shortEng = eng ? shortEngineLabel(eng.id) : '';
  const shortMod = shortModelLabel(model);
  const contextParts =
    state.mode === 'raw'
      ? [folderShort, 'Raw', shortMod]
      : [folderShort, shortEng, shortMod && shortMod !== shortEng ? shortMod : ''];
  el.roomPillText.textContent = contextParts.filter(Boolean).join(' · ');
  el.roomPillDot.className = 'folder-dot';
  el.roomPillDot.dataset.folderColor = String(folderColorIndex(folderShort));

  const hasSession = Boolean(state.currentSession?.id);
  const hasStarted = hasSession || state.messages.length > 0 || Boolean(state.activeRunId);
  const thisRoomRunning =
    Boolean(state.activeRunId) ||
    (hasSession && getAllRunningSessions().some((s) => isSameSession(s, state.currentSession)));
  el.roomInspectorBtn.classList.toggle('has-title', hasStarted);
  el.roomPillTitleRow.classList.toggle('hidden', !hasStarted);
  el.roomPillEditIcon?.classList.toggle('hidden', !hasSession);
  if (hasStarted) {
    const lastMsg = resolveLastUserMessagePreview();
    const title = resolveCurrentRoomTitle();
    const opening = isSameSession(state.opening, state.currentSession) ? state.opening : null;
    const displayText = lastMsg || title || (opening ? (opening.failed ? 'Not opened' : 'Opening…') : 'No words yet');
    el.roomPillTitle.textContent = displayText;
    el.roomPillLiveDot.classList.toggle('hidden', !thisRoomRunning);
    el.roomInspectorBtn.title = hasSession ? `Rename room · ${title}` : displayText;
    el.roomInspectorBtn.setAttribute('aria-label', hasSession ? `Last message preview. Tap to rename room: ${title}` : displayText);
  } else {
    el.roomPillTitle.textContent = '';
    el.roomPillLiveDot.classList.add('hidden');
    el.roomInspectorBtn.title = `New room setup · ${el.roomPillText.textContent}`;
    el.roomInspectorBtn.setAttribute('aria-label', `New room setup: ${el.roomPillText.textContent}`);
  }

  // Raw API inline controls
  el.rawControls.classList.toggle('hidden', state.mode !== 'raw');
  el.rawIncludeContext.checked = Boolean(state.rawOptions.includeContext);
  el.rawParallel.checked = Boolean(state.rawOptions.parallel);
}

const nameOf = (step) => step.name || step.label || 'Tool';
const stepWords = (step) => [nameOf(step), step.detail].filter(Boolean).join(': ');
const hasWords = (msg) => Boolean(msg.text?.trim() || Object.values(msg.lanes || {}).some(Boolean));

// What is happening right now. It is said once: in the row above until the reply has words, then under them.
function doingNow(msg) {
  if (msg.statusText) return msg.statusText;
  const step = msg.tools?.at(-1);
  const words = hasWords(msg);
  if (step && (!words || !['done', 'error'].includes(step.state))) return stepWords(step);
  if (words) return 'Writing…';
  return msg.thinking?.trim() ? 'Thinking…' : 'Working…';
}

// Name what was done, so one row says more than the row above it.
function whatWasDone({ thinking = '', tools = [] }) {
  const times = new Map();
  for (const step of tools) times.set(nameOf(step), (times.get(nameOf(step)) || 0) + 1);
  const done = tools.length === 1 ? [stepWords(tools[0])] : [...times].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name));
  if (thinking.trim()) {
    // Codex heads each thought with a few bold words.
    const heading = thinking.split('\n').map((line) => line.trim()).filter((line) => /^\*\*[^*]{1,65}\*\*$/.test(line)).at(-1);
    if (!done.length && heading) done.push(heading.slice(2, -2));
    done.unshift('Thinking');
  }
  return done.join(' · ');
}

function renderActivityHtml(msg) {
  const hasThinking = Boolean(msg.thinking && msg.thinking.trim());
  const tools = Array.isArray(msg.tools) ? msg.tools : [];
  const isLive = msg.status === 'streaming' && !hasWords(msg);
  if (!hasThinking && tools.length === 0 && !isLive) return '';
  const summaryText = isLive ? doingNow(msg) : whatWasDone({ thinking: msg.thinking, tools });
  const dot = isLive ? '<span class="live-dot"></span>' : '';

  const toolsHtml = tools.length
    ? `<ul class="tool-lines">${tools
        .map((t) => `<li${t.state === 'error' ? ' class="failed"' : ''}><b>${escapeHtml(nameOf(t))}</b>${t.detail ? ` <span>${escapeHtml(t.detail)}</span>` : ''}${
          t.state === 'done' ? ' <i>✓</i>' : t.state === 'error' ? ' <i>failed</i>' : ''}</li>`)
        .join('')}</ul>`
    : '';

  const thinkingHtml = hasThinking ? `<div class="thinking-text">${renderMarkdown(msg.thinking, { live: isLive })}</div>` : '';
  if (!toolsHtml && !thinkingHtml) return `<div class="msg-assistant-head">${dot}<span>${escapeHtml(summaryText)}</span></div>`;
  // Opening this one would only say the same thing again.
  if (!hasThinking && tools.length === 1 && summaryText.length <= 48) {
    return `<div class="activity-details"><div class="activity-summary whole">${dot}<span class="activity-words">${escapeHtml(summaryText)}</span></div></div>`;
  }

  return `
    <details class="activity-details">
      <summary class="activity-summary">
        ${dot}
        <span class="activity-words">${escapeHtml(summaryText)}</span>
      </summary>
      <div class="activity-body">
        ${toolsHtml}
        ${thinkingHtml}
      </div>
    </details>
  `;
}

function renderMessageAttachmentsHtml(attachments) {
  if (!Array.isArray(attachments) || attachments.length === 0) return '';
  const items = attachments
    .map((att) => {
      const url = att.url || (att.id ? `/api/attachments/${encodeURIComponent(att.id)}` : '');
      if (!url) return '';
      if (att.isImage) {
        return `<a class="msg-att-img-link" href="${escapeHtml(url)}" data-picture="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"><img src="${escapeHtml(url)}" alt="${escapeHtml(att.name || 'Photo')}" loading="lazy"></a>`;
      }
      return `<a class="msg-att-file-pill" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"><span>${escapeHtml(att.name || 'File')}</span>${att.size ? `<span class="att-file-size">${escapeHtml(formatBytesShort(att.size))}</span>` : ''}</a>`;
    })
    .filter(Boolean);
  return items.length ? `<div class="msg-attachments">${items.join('')}</div>` : '';
}

/* ---------- The transcript ---------- */

function messageHtml(msg) {
  if (msg.role === 'user') {
    const words = String(msg.text || '');
    return (msg.badge ? `<div class="msg-user-badge">${escapeHtml(msg.badge)}</div>` : '') +
      renderMessageAttachmentsHtml(msg.attachments) +
      (words ? renderUserText(words, msg.spans, msg.quotes, msg.readings, msg.feedback) : '');
  }

  const live = msg.status === 'streaming' && doingNow(msg);
  const lanes = Object.entries(msg.lanes || {});
  let body = '';
  if (lanes.length) {
    body = `<div class="parallel-grid">${lanes.map(([name, words]) => `
      <div class="parallel-card">
        <div class="parallel-card-head">${escapeHtml(name)}</div>
        <div class="msg-assistant-body">${renderReply(words, name, live)}</div>
      </div>`).join('')}</div>`;
  } else if (msg.text) {
    body = `<div class="msg-assistant-body">${renderReply(msg.text, '', live, !msg.working)}</div>`;
  }
  return renderActivityHtml(msg) + body +
    (msg.note ? `<div class="msg-status-note">${escapeHtml(msg.note)}</div>` : '') +
    (msg.error ? `<div class="msg-error-banner" role="alert">${escapeHtml(msg.error)}</div>` : '');
}

// Only the message still arriving is read again for each new word.
const drawn = new WeakMap();
function htmlOf(msg) {
  const facts = [msg.text, msg.working, msg.thinking, msg.status, msg.error, msg.note, msg.badge, msg.tools?.length, msg.attachments, msg.quotes, msg.spans, msg.readings, msg.feedback];
  const known = drawn.get(msg);
  if (known && msg.status !== 'streaming' && known.facts.every((fact, i) => fact === facts[i])) return known.html;
  const html = messageHtml(msg);
  drawn.set(msg, { facts, html });
  return html;
}

// Change only what changed. A fold he opened, words he selected, a picture and
// a page he is using all stay as he left them while the rest is drawn again.
function redraw(parent, fresh) {
  const alike = (a, b) => a.nodeName === b.nodeName && (a.nodeType !== 1 || (a.classList[0] === b.classList[0] &&
    a.dataset.picture === b.dataset.picture && a.dataset.visual === b.dataset.visual));
  let old = parent.firstChild;
  const drop = () => { const gone = old; old = old.nextSibling; gone.remove(); };
  for (const next of [...fresh.childNodes]) {
    let match = old;
    while (match && !alike(match, next)) match = match.nextSibling;
    if (!match) {
      parent.insertBefore(next, old);
      continue;
    }
    while (old !== match) drop();
    old = old.nextSibling;
    if (match.nodeType !== 1) {
      if (match.data !== next.data) match.data = next.data;
    } else if (!match.dataset.picture && !match.dataset.visual && !match.isEqualNode(next)) {
      for (const { name, value } of next.attributes) if (name !== 'open' && match.getAttribute(name) !== value) match.setAttribute(name, value);
      for (const { name } of [...match.attributes]) if (name !== 'open' && !next.hasAttribute(name)) match.removeAttribute(name);
      redraw(match, next);
    }
  }
  while (old) drop();
}

function drawTurns() {
  const box = el.messagesContainer;
  if (!box.firstElementChild?.classList.contains('msg')) box.replaceChildren();
  const now = new Set(state.messages);
  const held = new Map([...box.children].map((turn) => [turn.message, turn]));
  state.messages.forEach((msg, index) => {
    const here = box.children[index];
    // A room read again from the Mac has the same turns in new objects.
    const turn = held.get(msg) || (here && here.classList.contains(msg.role) && !now.has(here.message) ? here : document.createElement('div'));
    if (turn !== here) box.insertBefore(turn, here || null);
    const html = htmlOf(msg);
    if (turn.html == null) {
      turn.className = `msg ${msg.role}`;
      turn.innerHTML = html;
    } else if (turn.html !== html) {
      const fresh = document.createElement('template');
      fresh.innerHTML = html;
      redraw(turn, fresh.content);
    }
    if (turn.html !== html) settle(turn);
    turn.classList.toggle('working', Boolean(msg.working));
    turn.html = html;
    turn.message = msg;
    turn.dataset.turn = index;
  });
  while (box.children.length > state.messages.length) box.lastElementChild.remove();
}

function openingHtml({ failed, slow }) {
  if (!failed) {
    return `<div class="opening" role="status"><p><span class="live-dot"></span>Opening…</p>${slow ? '<p>Your Mac is busy. A long room can take up to a minute.</p>' : ''}</div>`;
  }
  return `<div class="opening" role="alert"><p>Couldn’t open this room.</p><p>Your Mac may be busy or asleep. Nothing in the room is lost.</p>
    <button type="button" class="btn-primary" data-open-again>Try again</button></div>`;
}

// At the end of a room he stays at the end, whatever grows: the reply, the box he writes in, the
// keyboard or a page in the reply. Only his own scroll up, or opening something, lets go of it.
const fromEnd = () => el.messagesScroll.scrollHeight - el.messagesScroll.scrollTop - el.messagesScroll.clientHeight;
const toEnd = () => { el.messagesScroll.scrollTop = el.messagesScroll.scrollHeight; };
let atEnd = true;
let drawing = 0;

function followEnd() {
  const room = el.messagesScroll;
  let was = 0;
  room.addEventListener('scroll', () => {
    const left = fromEnd();
    if (left <= 2 || (left < 48 && room.scrollTop > was)) atEnd = true;
    else if (room.scrollTop < was) atEnd = false;
    was = room.scrollTop;
  }, { passive: true });
  room.addEventListener('click', () => requestAnimationFrame(() => { atEnd &&= fromEnd() < 48; }));
  new ResizeObserver(() => { if (atEnd) toEnd(); }).observe(room);
}

// A whole answer is read from its first words, so a room opens there when the answer
// is longer than the screen. One still being written opens at its newest.
function landOnAnswer() {
  const last = state.messages.at(-1);
  if (state.activeRunId || last?.role !== 'assistant' || last.status === 'streaming') return;
  const index = state.messages.findLastIndex((m) => m.role === 'user' || (hasWords(m) && !m.working));
  const turn = state.messages[index]?.role === 'assistant' && el.messagesContainer.children[index];
  if (!turn) return;
  const room = el.messagesScroll;
  room.scrollTop += turn.getBoundingClientRect().top - room.getBoundingClientRect().top - 14;
  atEnd = fromEnd() <= 2;
}

// Many words can arrive between two frames. Draw them once.
function drawSoon() {
  drawing ||= requestAnimationFrame(() => renderMessages());
}

function renderMessages({ stickToBottom = false } = {}) {
  cancelAnimationFrame(drawing);
  drawing = 0;
  renderLiveSpell();
  atEnd ||= stickToBottom;
  el.messagesScroll.parentElement.classList.toggle('new-spell', !state.messages.length && !state.currentSession);
  if (!state.messages.length) {
    const opening = isSameSession(state.opening, state.currentSession) ? state.opening : null;
    el.messagesContainer.innerHTML = opening ? openingHtml(opening)
      : state.currentSession ? '<div class="opening"><p>No words in this room yet.</p></div>' : freshRoomHeading();
    wand.renderPicks();
    return;
  }
  drawTurns();
  if (atEnd) toEnd();
}

/* ---------- Pictures and pages in a reply ---------- */

// A picture above his place finds its size, or a page does. Keep the words he is reading where they are.
const heights = new WeakMap();
const growth = new ResizeObserver((entries) => {
  const top = el.messagesScroll.getBoundingClientRect().top;
  for (const { target } of entries) {
    const before = heights.get(target);
    const after = target.offsetHeight;
    heights.set(target, after);
    if (before === undefined || before === after || !target.isConnected) continue;
    if (atEnd) toEnd();
    else if (target.getBoundingClientRect().top < top) el.messagesScroll.scrollTop += after - before;
  }
});

const pictureSizes = new Map(); // address → its width and height, so a room opened again keeps still
function sizePicture(box, [width, height]) {
  box.style.setProperty('--w', width);
  box.style.setProperty('--h', height);
  box.classList.add('sized');
}

function settle(turn) {
  for (const box of turn.querySelectorAll('[data-picture], [data-visual]')) {
    if (heights.has(box)) continue;
    const size = pictureSizes.get(box.dataset.picture);
    if (size) sizePicture(box, size);
    if (box.dataset.visual) {
      const { shown, wide = 0 } = pageFits.get(box.dataset.visual) || {};
      box.fit = { wide };
      if (shown) box.style.setProperty('--fit', shown);
      nearby.observe(box);
    }
    heights.set(box, box.offsetHeight);
    growth.observe(box);
  }
}

function pictureLoaded(img) {
  const box = img.closest('[data-picture]');
  if (!box) return;
  const size = [img.naturalWidth || 320, img.naturalHeight || 240];
  pictureSizes.set(box.dataset.picture, size);
  sizePicture(box, size);
}

function sayGone(box, words) {
  box.classList.add('gone');
  (box.querySelector('.md-picture, .md-visual-page') || box).insertAdjacentHTML('beforeend', `<span class="md-gone">${words}<b>Try again</b></span>`);
}

function openPicture(url, caption) {
  const dialog = el.pictureDialog;
  dialog.innerHTML = `<div class="picture-stage"><img src="${escapeHtml(url)}" alt="${escapeHtml(caption)}"></div>
    ${caption ? `<p>${escapeHtml(caption)}</p>` : ''}<button type="button" class="glass-close" aria-label="Close">×</button>`;
  dialog.showModal();
}

// Fit it to the screen. A tap on a spot brings that spot close, and another goes back.
function tapPicture(ev) {
  const img = ev.target.closest('img');
  if (!img) return el.pictureDialog.close();
  const stage = img.parentElement;
  const at = img.getBoundingClientRect();
  const [x, y] = [(ev.clientX - at.left) / at.width, (ev.clientY - at.top) / at.height];
  const close = stage.classList.toggle('close-up');
  img.style.width = close ? `${Math.max(at.width * 2, Math.min(img.naturalWidth, at.width * 4))}px` : '';
  stage.scrollTo(x * img.offsetWidth - ev.clientX, y * img.offsetHeight - ev.clientY);
}

// Runs inside a page drawn in a reply. The page is walled off from the app, so
// it says how tall it is and which words he selects.
function insidePage() {
  const say = (message) => parent.postMessage(message, '*');
  const root = document.documentElement;
  const px = (...sizes) => sizes.reduce((sum, size) => sum + (parseFloat(size) || 0), 0);
  // Where it ends, however tall its window is, and how far it runs past the side.
  const measure = () => {
    const body = document.body;
    if (!body) return;
    let end = 0;
    let over = Math.max(root.scrollWidth - root.clientWidth, body.scrollWidth - body.clientWidth);
    for (const part of body.children) {
      const box = part.getBoundingClientRect();
      const look = getComputedStyle(part);
      if (box.height && look.position !== 'fixed') end = Math.max(end, box.bottom + scrollY + px(look.marginBottom));
      if (!/auto|scroll/.test(look.overflowX) && look.textOverflow !== 'ellipsis') over = Math.max(over, part.scrollWidth - part.clientWidth);
    }
    const its = getComputedStyle(body);
    if (end) end += px(its.paddingBottom, its.marginBottom, getComputedStyle(root).paddingBottom);
    if (!end || root.scrollHeight > innerHeight) end = Math.max(end, root.scrollHeight);
    say({ height: Math.ceil(end), width: innerWidth, over, ready: document.readyState === 'complete' });
  };
  // In the reply a drag moves the room. Opened full, it moves the page.
  const hold = (full) => {
    root.style.overflow = full ? '' : 'hidden';
    if (!full) scrollTo(0, 0);
  };
  hold(false);
  addEventListener('DOMContentLoaded', () => {
    const sizes = new ResizeObserver(measure);
    for (const part of [root, document.body, ...document.body.children]) sizes.observe(part);
  });
  addEventListener('load', measure);
  addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !ev.defaultPrevented) say({ escape: true }); });
  document.addEventListener('selectionchange', () => {
    const selection = getSelection();
    const { left, top, bottom } = selection.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : root.getBoundingClientRect();
    say({ selected: selection.isCollapsed ? '' : String(selection), left, top, bottom });
  });
  addEventListener('message', ({ source, data }) => {
    if (source !== parent || !data) return;
    if (data.clear) getSelection().removeAllRanges();
    if ('full' in data) hold(data.full);
  });
  // Links open in their own tab, except a jump within the page.
  document.addEventListener('click', (ev) => {
    const link = ev.target.closest?.('a[href^="#"]');
    if (!link) return;
    ev.preventDefault();
    if (root.scrollHeight > innerHeight) say({ open: true });
    setTimeout(() => (document.getElementById(decodeURIComponent(link.hash.slice(1))) || root).scrollIntoView(), 80);
  });
  // It has no storage of its own. Remember for as long as it is open.
  for (const name of ['localStorage', 'sessionStorage']) {
    const kept = new Map();
    Object.defineProperty(window, name, { value: {
      getItem: (key) => kept.get(String(key)) ?? null,
      setItem: (key, value) => { kept.set(String(key), String(value)); },
      removeItem: (key) => { kept.delete(String(key)); },
      clear: () => kept.clear(),
      key: (i) => [...kept.keys()][i] ?? null,
      get length() { return kept.size; },
    } });
  }
}

// Walled off, a page can't show his sign-in to load the files beside it. Bring them in with it.
async function wholePage(url) {
  const at = new URL(url, location.href);
  const read = async (to) => {
    const response = await fetch(to);
    if (!response.ok) throw new Error(String(response.status));
    return response;
  };
  const beside = (link, from) => {
    const to = URL.canParse(link, from) ? new URL(link, from) : null;
    return to?.origin === location.origin ? to : null;
  };
  async function carry(to) {
    const response = await read(to);
    if (Number(response.headers.get('content-length')) > 1e7) throw new Error('Too much to carry');
    let file = await response.blob();
    if (file.type.startsWith('text/css')) file = new Blob([await carryStyles(await file.text(), to)], { type: file.type });
    return new Promise((done, fail) => {
      const reader = new FileReader();
      reader.onload = () => done(reader.result);
      reader.onerror = fail;
      reader.readAsDataURL(file);
    });
  }
  async function carryStyles(css, from) {
    const link = /url\(\s*(["']?)(?!data:|#)([^"')]+)\1\s*\)/g;
    const files = await Promise.all([...css.matchAll(link)].map(([, , name]) => {
      const to = beside(name, from);
      return to ? carry(to).catch(() => name) : name;
    }));
    return css.replace(link, () => `url("${files.shift()}")`);
  }

  const page = new DOMParser().parseFromString(dressPage(await (await read(at)).text()), 'text/html');
  const from = new URL(page.querySelector('base[href]')?.getAttribute('href') || '', at);
  await Promise.all([
    ...[...page.querySelectorAll('link[rel~="stylesheet"][href], script[src], img[src], source[src], image[href]')].map(async (node) => {
      const name = node.hasAttribute('src') ? 'src' : 'href';
      const to = beside(node.getAttribute(name), from);
      if (to) await carry(to).then((data) => node.setAttribute(name, data), () => {});
    }),
    ...[...page.querySelectorAll('style')].map(async (node) => { node.textContent = await carryStyles(node.textContent, from); }),
  ]);
  if (!page.querySelector('base')) page.head.prepend(Object.assign(page.createElement('base'), { href: at.href, target: '_blank' }));
  page.head.prepend(Object.assign(page.createElement('script'), { textContent: `(${insidePage})()` }));
  return `<!doctype html>${page.documentElement.outerHTML}`;
}

async function showPage(figure) {
  const place = figure.querySelector('.md-visual-page');
  const caption = figure.querySelector('figcaption').textContent;
  figure.classList.remove('gone');
  place.replaceChildren();
  try {
    const page = await wholePage(figure.dataset.visual);
    place.innerHTML = `<div class="md-visual-view"><div class="md-visual-bar"><span>${escapeHtml(caption)}</span>
      <a href="${escapeHtml(figure.dataset.visual)}" target="_blank" rel="noopener noreferrer">New tab ↗</a>
      <button type="button" class="glass-close" aria-label="Close">×</button></div>
      <div class="md-visual-frame"><iframe sandbox="allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox" title="${escapeHtml(caption)}"></iframe></div></div>`;
    const frame = place.querySelector('iframe');
    frame.srcdoc = page;
    // Even if it never says how tall it is.
    frame.addEventListener('load', () => setTimeout(() => figure.classList.add('fitted'), 800), { once: true });
    place.firstElementChild.addEventListener('toggle', ({ newState, currentTarget }) => {
      if (newState !== 'closed') return;
      currentTarget.removeAttribute('popover');
      document.body.append(document.getElementById('quoteSelection'));
      drawPage(figure);
      frame.contentWindow?.postMessage({ full: false }, '*');
    });
  } catch {
    sayGone(figure, 'Couldn’t load this page.');
  }
}

// A page has one window of its own, most of a screen tall, and the reply shows as much of it as
// the page fills. One made for a wider window gets that width and is drawn smaller, the way a
// phone draws a page made for a laptop, so nothing is cut off at the side.
const pageFits = new Map(); // address → how it was drawn, so a room opened again keeps still

function drawPage(figure) {
  const view = figure.querySelector('.md-visual-view');
  if (!view?.clientWidth) return;
  const full = view.matches('[popover]');
  const { wide, height } = figure.fit;
  const size = wide ? Math.min(1, Math.max(full ? 0.62 : 0.34, view.clientWidth / wide)) : 1;
  view.style.setProperty('--size', size);
  if (full || !height) return;
  const cut = height * size > view.clientHeight + 2;
  figure.style.setProperty('--fit', `${Math.max(40, Math.ceil(height * size))}px`);
  figure.classList.toggle('more', cut);
  figure.querySelector('.md-visual-open').textContent = cut ? 'See all of it' : 'Open full';
}

function fitPage(figure, { height, width, over, ready }) {
  const fit = figure.fit;
  if (!width || figure.querySelector('[popover]')) return; // folded away, or open full
  const still = fit.settled || over < 5;
  if (ready && !fit.settled && width !== fit.at) {
    if (over < 5) fit.settled = true;
    else if (fit.over && over > fit.over * 0.7) Object.assign(fit, { wide: 0, settled: true }); // more room doesn't help this one
    else {
      fit.wide = width + over * (fit.over ? 2 : 1); // what stands in the middle runs over both sides
      Object.assign(fit, { over, at: width }); // it may speak again before it has the room
      fit.settled = figure.clientWidth / fit.wide <= 0.34;
    }
  }
  fit.height = height;
  drawPage(figure);
  if (!still) return;
  figure.classList.add('fitted');
  pageFits.set(figure.dataset.visual, { wide: fit.wide, height, shown: figure.style.getPropertyValue('--fit') });
}

const nearby = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    nearby.unobserve(target);
    showPage(target);
  }
}, { root: el.messagesScroll, rootMargin: '500px 0px' });

// The same page fills the screen, so whatever he did in it is still there.
function openPage(figure) {
  const view = figure.querySelector('.md-visual-view');
  if (!view?.showPopover) return false;
  if (view.matches('[popover]')) return true;
  view.popover = 'auto';
  view.showPopover();
  view.append(document.getElementById('quoteSelection'));
  drawPage(figure);
  view.querySelector('iframe').contentWindow?.postMessage({ full: true }, '*');
  return true;
}

function wirePictures() {
  const box = el.messagesContainer;
  followEnd();
  box.addEventListener('load', (ev) => { if (ev.target.localName === 'img') pictureLoaded(ev.target); }, true);
  box.addEventListener('error', (ev) => {
    const picture = ev.target.localName === 'img' && ev.target.closest('[data-picture]');
    if (picture && !picture.classList.contains('gone')) sayGone(picture, 'Couldn’t load this picture.');
  }, true);
  box.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-open-again]') && state.opening) {
      const { engine, id, cwd } = state.opening;
      return openRoom(engine, id, { targetCwd: cwd });
    }
    if (ev.target.closest('.glass-close')) return ev.target.closest('[popover]')?.hidePopover();
    const name = ev.target.closest('summary');
    if (name?.parentElement.open) {
      // The name of an open fold follows him down. Closed there, it goes back to its own place.
      const past = name.getBoundingClientRect().top - name.parentElement.getBoundingClientRect().top;
      ev.preventDefault();
      name.parentElement.open = false;
      if (past > 2) el.messagesScroll.scrollTop -= past;
      return;
    }
    const figure = ev.target.closest('[data-picture], [data-visual]');
    if (figure && ev.target.closest('.md-gone')) {
      ev.preventDefault();
      if (figure.dataset.visual) return showPage(figure);
      figure.classList.remove('gone');
      figure.querySelector('.md-gone').remove();
      figure.querySelector('img').src = figure.dataset.picture;
      return;
    }
    const link = ev.target.closest('a');
    if (!link || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    if (link.dataset.room) {
      ev.preventDefault();
      const [engine, id] = link.dataset.room.split('/');
      openRoom(engine, id, { title: link.textContent });
    } else if (link.closest('[data-picture]')) {
      ev.preventDefault();
      openPicture(figure.dataset.picture, figure.querySelector('figcaption')?.textContent || '');
    } else if (link.matches('.md-visual-open') && openPage(figure)) {
      ev.preventDefault();
    }
  });
  let across = innerWidth;
  window.addEventListener('resize', () => {
    const turned = innerWidth !== across;
    across = innerWidth;
    for (const figure of box.querySelectorAll('.md-visual.fitted')) {
      if (turned) Object.assign(figure.fit, { settled: false, over: 0, at: 0 });
      drawPage(figure);
    }
  });
  el.pictureDialog.addEventListener('click', tapPicture);
  el.pictureDialog.addEventListener('close', () => { if (!el.pictureDialog.open) el.pictureDialog.innerHTML = ''; });
  window.addEventListener('message', ({ source, data }) => {
    if (!data || typeof data !== 'object') return;
    const frame = [...box.querySelectorAll('.md-visual iframe')].find((one) => one.contentWindow === source);
    const figure = frame?.closest('.md-visual');
    if (!figure) return;
    if (Number.isFinite(data.height)) fitPage(figure, data);
    if (data.open) openPage(figure);
    if (data.escape) figure.querySelector('[popover]')?.hidePopover();
    if (typeof data.selected === 'string') {
      const at = frame.getBoundingClientRect();
      const [left, top, bottom] = [data.left, data.top, data.bottom].map((edge) => (Number(edge) || 0) * at.width / (frame.offsetWidth || at.width));
      const rect = { left: at.left + left, top: at.top + top, bottom: at.top + bottom };
      wand.selectInPage(figure, data.selected, rect, () => source.postMessage({ clear: true }, '*'));
    }
  });
}

function currentOrder() {
  const runId = state.activeRunId;
  if (!runId || state.messages.at(-1)?.status !== 'streaming') return null;
  const order = liveOrder(state.messages, state.runStart);
  if (!order) return null;
  return { ...order, runId, key: runId + '/' + (order.castID || order.index),
    queued: state.queuedItems.some(item => item.prompt === '`') };
}

// The link and Escape travel together above the next draft, even if the
// original spell has scrolled out of view behind pages of agent work.
function renderLiveSpell() {
  const order = currentOrder();
  el.liveSpell.hidden = !order;
  if (!order) return;
  const engine = shortEngineLabel(state.currentSession?.engine || state.engineId);
  const status = order.escaped ? 'As rambling' : order.cast ? 'Under spell' : order.rambling ? 'Rambling' : 'Working';
  el.agentWork.textContent = [engine, status].filter(Boolean).join(' · ');
  const message = state.messages[order.index];
  const line = el.workingWords;
  if (line.message !== message || line.feedback !== message.feedback || line.spans !== message.spans) {
    line.message = message;
    line.feedback = message.feedback;
    line.spans = message.spans;
    if (order.start === -1) line.textContent = order.words;
    else line.innerHTML = previewWords(message, order.start, order.start + Math.min(order.words.length, 200));
  }
  el.jumpToSpell.dataset.turn = String(order.index);
  el.escapeSpell.dataset.order = order.key;
  el.escapeSpell.hidden = !order.cast || order.escaped || order.queued;
  el.escapeSpell.disabled = state.escaping.has(order.key);
}

async function escapeSpell(key) {
  const order = currentOrder();
  if (order?.key !== key || !order?.cast || order.escaped || order.queued || state.escaping.has(key)) return;
  state.escaping.add(key);
  renderLiveSpell();
  try {
    // Escape has no connection to a draft, a recording, or the chat/send
    // fallback. A late response must never open a turn or update another run.
    const { response, payload } = await sendEscape(api, order.runId);
    if (state.activeRunId !== order.runId || currentOrder()?.key !== key) return;
    if (response.delivery === 'queued') {
      if (Array.isArray(response.queue)) state.queuedItems = response.queue;
      wand.notice('Escape queued for after this turn.');
      renderQueueTray();
    } else {
      showSteeredMessage({ ...payload, text: payload.prompt });
      renderMessages();
      wand.notice('Escape sent. The agent can keep working.');
    }
  } catch (error) {
    if (state.activeRunId !== order.runId || currentOrder()?.key !== key) return;
    if (error.status !== 401) wand.notice(error.data?.alreadyFinished || error.status === 404
      ? 'That turn ended. Escape wasn’t sent.'
      : error.data?.error || 'Couldn’t confirm Escape. Check the room before trying again.');
  } finally {
    state.escaping.delete(key);
    renderLiveSpell();
  }
}

function renderQueueTray() {
  const items = Array.isArray(state.queuedItems) ? state.queuedItems : [];
  if (!items.length || !state.activeRunId) {
    el.queueTray.classList.add('hidden');
    el.queueTray.innerHTML = '';
    return;
  }
  el.queueTray.classList.remove('hidden');
  el.queueTray.innerHTML = items
    .map((item) => {
      const attCount = Array.isArray(item.attachments) ? item.attachments.length : 0;
      const attLabel = attCount > 0 ? `[${attCount} file${attCount === 1 ? '' : 's'}]` : '';
      const display = item.prompt === '`' ? 'Escape' : previewWords({ ...item, text: item.prompt || '' });
      return `
        <div class="queue-chip" data-queue-id="${escapeHtml(item.id)}">
          <div class="queue-chip-body">
            <div class="queue-chip-tag">Queued · after turn</div>
            <div class="queue-chip-text">${[display, attLabel].filter(Boolean).join(' ')}</div>
          </div>
          <div class="queue-chip-actions">
            ${item.prompt === '`' ? '' : `<button class="queue-promote-btn" type="button" data-promote-queue="${escapeHtml(item.id)}">Send now</button>`}
            <button class="queue-remove-btn" type="button" data-remove-queue="${escapeHtml(item.id)}" aria-label="Remove queued message">×</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderDesktopReadOnlyFooter() {
  const isDesktop = isReadOnlyDesktopRoom();
  const forking = isExplicitlyForking();
  const lockedReadOnly = isDesktop && !forking;

  el.readOnlyFooter.classList.toggle('hidden', !lockedReadOnly);
  if (lockedReadOnly) {
    const liveMatch = getAllRunningSessions().find((s) => isSameSession(s, state.currentSession));
    const running = Boolean(liveMatch);
    el.readOnlyDot.classList.toggle('live', running);
    el.readOnlyTitle.textContent = running
      ? 'Antigravity is working on this on your Mac.'
      : 'This room is in Antigravity on your Mac.';
    const hasForkDraft = drafts.has(drafts.forkKey(state.currentSession.engine, state.currentSession.id));
    el.readOnlySub.textContent = hasForkDraft
      ? 'You have a draft waiting for a copy of it.'
      : 'Reply there, or carry on here in a copy.';
  }

  el.forkBanner.classList.toggle('hidden', !forking);
  if (forking) {
    const title = state.forkingFromSession?.title;
    el.forkBannerLabel.textContent = `${title ? `A copy of “${title}”` : 'A copy of this room'}. Your next words start it.`;
  }

  el.composerForm.classList.toggle('hidden', lockedReadOnly);
  if (lockedReadOnly) {
    el.voiceBar.classList.add('hidden');
    el.queueTray.classList.add('hidden');
  }
}

function updateComposerState() {
  const running = Boolean(state.activeRunId);
  const hasText = wand.inputs.some(editor => editor.text.trim());
  const readyAtts = state.pendingAttachments.filter((a) => !a.uploading && a.id);
  const uploadingAtts = state.pendingAttachments.some((a) => a.uploading);
  const canSend = (hasText || wand.quotes.length > 0 || readyAtts.length > 0) && !uploadingAtts && !state.pendingCast;

  const trouble = state.castTrouble?.key === (state.activeDraftKey || getCurrentDraftKey()) ? state.castTrouble : null;
  el.castTrouble.hidden = !trouble;
  el.castTroubleText.textContent = trouble?.words || '';
  el.castRetryBtn.hidden = !canSend;

  el.promptInput.placeholder = wand.quotes.length ? 'Spell with these quotes' : 'Spell';

  // Fixed non-jumping 42px slots: Send stays anchored far right; Queue stays visible during entire run
  el.sendBtn.disabled = !canSend;
  el.sendBtn.querySelector('span').textContent = state.pendingCast ? '…' : running ? 'Steer' : 'Cast';
  el.sendBtn.setAttribute('aria-label', running ? 'Steer mid-turn' : 'Cast');
  el.sendBtn.title = uploadingAtts ? 'Uploading attachment…' : running ? 'Send at next breakpoint' : 'Cast';

  el.queueBtn.classList.toggle('hidden', !running);
  el.queueBtn.disabled = !canSend;
  el.stopBtn.classList.toggle('hidden', !running);

  if (el.stopSheet.dataset.runId !== state.activeRunId && !el.stopSheet.classList.contains('hidden')) {
    closeSheet(el.stopSheet);
  }

  renderDesktopReadOnlyFooter();
  renderLiveSpell();
  renderQueueTray();
}

/* ---------- Folder & Global Prefs Operations ---------- */

function readLocalLastFolder() {
  try {
    return localStorage.getItem(LAST_FOLDER_KEY) || null;
  } catch {
    return null;
  }
}

function writeLocalLastFolder(folderName) {
  if (!folderName) return;
  try {
    localStorage.setItem(LAST_FOLDER_KEY, folderName);
  } catch {
    // Ignore
  }
}

function resolveRememberedFolder() {
  const preferredName = state.prefs?.lastFolder || readLocalLastFolder();
  if (preferredName) {
    const match = state.folders.find((f) => f.name === preferredName);
    if (match) return match;
  }
  return state.folders.find((f) => f.isRoot) || state.folders[0] || null;
}

async function persistGlobalPrefs(patch = null) {
  const next = {
    lastFolder: patch?.lastFolder ?? state.prefs?.lastFolder ?? state.folder?.name ?? null,
    mode: patch?.mode ?? state.mode,
    engine: patch?.engine !== undefined ? patch.engine : state.engineId,
    model: patch?.model !== undefined ? patch.model : state.modelId,
    effort: patch?.effort !== undefined ? patch.effort : state.effort,
    rawOptions: patch?.rawOptions ?? {
      includeContext: Boolean(state.rawOptions?.includeContext),
      parallel: Boolean(state.rawOptions?.parallel),
    },
  };
  state.prefs = { ...state.prefs, ...next };
  if (next.lastFolder) writeLocalLastFolder(next.lastFolder);
  try {
    const res = await api.savePrefs(next);
    if (res?.prefs) {
      state.prefs = { ...state.prefs, ...res.prefs };
    }
  } catch (err) {
    if (err.status !== 401) setOffline(true);
  }
}

async function persistFolderPrefs() {
  await persistGlobalPrefs();
}

function initializeComposer() {
  state.folder ??= resolveRememberedFolder();
  if (!state.folder) return;
  const prefs = state.prefs || {};
  if (!state.navigation) {
    state.mode = prefs.mode === 'raw' ? 'raw' : 'think';
    state.rawOptions = { ...prefs.rawOptions };
    writeLocalLastFolder(state.folder.name);
  }
  syncEngineSelectionForMode(state.currentSession?.engine || state.engineId || prefs.engine,
    state.modelId || prefs.model, state.effort || prefs.effort);
  renderDeskHeaderAndControls();
  renderRoomBarAndTicker();
  if (!state.navigation && composerEmpty()) {
    renderMessages({ stickToBottom: true });
    loadDraftForCurrentRoom(drafts.newKey(state.folder.path));
  }
}

async function setMode(nextMode) {
  if (!['think', 'build', 'raw'].includes(nextMode)) return;
  state.mode = nextMode;
  syncEngineSelectionForMode(null, null, null);
  renderDeskHeaderAndControls();
  renderRoomBarAndTicker();
  renderInspectorSheet();
  if (!state.messages.length) renderMessages();
  await persistGlobalPrefs();
}

async function pickStartingFolder(folderObj) {
  if (!folderObj) return;
  if (state.folder?.path === folderObj.path) return;
  state.navigation++;
  prepareForRoomSwitch();
  // Changing the starting folder NEVER alters engine, model, effort, or mode (no per-folder settings memory).
  state.folder = folderObj;
  state.prefs.lastFolder = folderObj.name;
  writeLocalLastFolder(folderObj.name);
  renderRoomBarAndTicker();
  if (!state.currentSession && !state.activeRunId) {
    renderMessages({ stickToBottom: true });
    loadDraftForCurrentRoom(drafts.newKey(folderObj.path));
    saveLastOpenedSession({ draftKey: state.activeDraftKey });
  }
  await persistGlobalPrefs({ lastFolder: folderObj.name });
}

function openUnsentDraft(key) {
  const path = newDraftFolderPath(key);
  if (path == null || !drafts.has(key)) return;
  const folder = path ? state.folders.find(f => f.path === path) || { path, name: folderName(path) }
    : state.folders.find(f => f.isRoot);
  startFreshRoom(null, folder, key);
}

async function resumeDraft(key, revision) {
  const navigation = ++state.navigation;
  state.openingDraft = navigation;
  await takeDrafts();
  // Typing while the card was being checked is a newer choice too.
  if (navigation !== state.navigation || navigation !== state.openingDraft) return;
  state.openingDraft = null;
  if (state.voiceState !== 'idle') return;
  const record = drafts.get(key);
  if (record?.updatedAt !== revision) {
    wand.notice(record ? 'That draft changed. Check the updated card.' : 'That draft was sent or cleared.');
    return;
  }
  const info = describeDraftEntry(key, record);
  if (info.kind === 'new') openUnsentDraft(key);
  else await openRoom(info.engine, info.id, { targetCwd: info.cwd, fork: info.kind === 'fork' });
}

function startFreshRoom(modeOverride = null, startingFolder = null, savedKey = null) {
  prepareForRoomSwitch();
  closeStream();
  state.currentSession = null;
  state.forkingFromSession = null;
  state.messages = [];
  state.activeRunId = null;
  state.queuedItems = [];

  // Keep the last starting folder Derek selected instead of resetting to Developer
  const rememberedFolder = startingFolder || resolveRememberedFolder();
  if (rememberedFolder) state.folder = rememberedFolder;

  const targetMode = modeOverride && ['think', 'build'].includes(modeOverride) ? modeOverride : 'think';
  state.mode = targetMode;
  const globalPrefs = state.prefs || {};
  state.rawOptions = {
    includeContext: Boolean(globalPrefs.rawOptions?.includeContext),
    parallel: Boolean(globalPrefs.rawOptions?.parallel),
  };
  syncEngineSelectionForMode(
    globalPrefs.engine === 'raw' ? null : globalPrefs.engine,
    globalPrefs.engine === 'raw' ? null : globalPrefs.model,
    globalPrefs.engine === 'raw' ? null : globalPrefs.effort,
  );

  renderDesk();
  renderRoomBarAndTicker();
  renderMessages({ stickToBottom: true });
  const key = savedKey || drafts.newKey(state.folder?.path);
  loadDraftForCurrentRoom(key);
  saveLastOpenedSession({ draftKey: key });
  setPlane('room');
  setTimeout(() => {
    if (state.plane === 'room' && state.activeDraftKey === key && !el.composerForm.contains(document.activeElement)) wand.focused.input.focus();
  }, 60);
}

/* ---------- Sessions, Live Polling & Authoritative SSE Reconciliation ---------- */

function normalizePromptCompare(text) {
  return String(text || '')
    .replace(/^@\[Quote\]\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function turnOrigins({ castID, quotes, spans, readings, feedback } = {}, fallback = {}) {
  return {
    castID,
    quotes: quotes?.length ? quotes : fallback.quotes || [],
    spans: spans?.length ? spans : fallback.spans || [],
    readings: readings?.length ? readings : fallback.readings || [],
    feedback: feedback ?? fallback.feedback,
  };
}

function mapServerMessages(rawMessages) {
  return (Array.isArray(rawMessages) ? rawMessages : []).map((m) => ({
    role: m.role === 'user' ? 'user' : 'assistant',
    id: m.id,
    author: m.author,
    ...turnOrigins(m),
    text: m.text || '',
    thinking: m.thinking || '',
    tools: Array.isArray(m.tools) ? m.tools : [],
    attachments: Array.isArray(m.attachments) ? m.attachments : [],
    lanes: null,
    working: Boolean(m.working),
    status: m.error ? 'error' : 'done',
    statusText: '',
    badge: m.badge || '',
    error: m.error || null,
    note: m.note || '',
    ts: m.ts || null,
  }));
}

function reconcileMessagesForActiveRun(diskMsgs, activeRun) {
  const normPrompt = normalizePromptCompare(activeRun?.prompt || '');
  const runAttCount = Array.isArray(activeRun?.attachments) ? activeRun.attachments.length : 0;

  // Walk backwards to locate the user message that kicked off this exact in-flight run.
  // Keeping up through that user message lets SSE replay (from seq=0) rebuild thinking,
  // tools, deltas, and any mid-turn steered messages cleanly without duplicates.
  const searchStart = activeRun?.castID ? 0 : Math.max(0, diskMsgs.length - 10);
  for (let i = diskMsgs.length - 1; i >= searchStart; i -= 1) {
    const m = diskMsgs[i];
    if (m.role !== 'user') continue;
    if (activeRun?.castID) {
      if (m.castID?.toLowerCase() === activeRun.castID.toLowerCase()) {
        if (m.text === activeRun.prompt) {
          // The live run knows the delivery order of the quotes. A reading
          // already on disk may have arrived after that run began.
          Object.assign(m, turnOrigins(activeRun, m), { feedback: m.feedback ?? activeRun.feedback });
        }
        return diskMsgs.slice(0, i + 1);
      }
      continue;
    }
    const mNorm = normalizePromptCompare(m.text);
    const mAttCount = Array.isArray(m.attachments) ? m.attachments.length : 0;
    const textMatches = Boolean(normPrompt && mNorm === normPrompt);
    const attOnlyMatches = !normPrompt && runAttCount > 0 && !mNorm && mAttCount === runAttCount;
    if (textMatches || attOnlyMatches) {
      return diskMsgs.slice(0, i + 1);
    }
  }

  // Fallback: if the user prompt hasn't flushed to disk yet, append it before streaming assistant
  const base = [...diskMsgs];
  if (normPrompt || runAttCount > 0) {
    base.push({
      role: 'user',
      text: activeRun.prompt || '',
      ...turnOrigins(activeRun),
      attachments: Array.isArray(activeRun.attachments) ? activeRun.attachments : [],
      status: 'done',
      ts: activeRun.startedAt || new Date().toISOString(),
    });
  }
  return base;
}

function messagesDiffer(prevList, nextList) {
  const last = (list) => {
    const m = list[list.length - 1] || {};
    return JSON.stringify([m.role, m.text, m.thinking, m.status, m.statusText || '', m.error || '', m.note || '', m.badge || '', m.tools, m.attachments?.map((a) => a.url)]);
  };
  return prevList.length !== nextList.length || last(prevList) !== last(nextList)
    || nextList.some((m, i) => m.role === 'user' && (m.text !== prevList[i].text ||
      JSON.stringify(turnOrigins(m)) !== JSON.stringify(turnOrigins(prevList[i]))));
}

function applySessionDataWithActiveRun(data, { stickToBottom = false, forceReattach = false, forceRender = false, landing = false } = {}) {
  if (!state.currentSession || !data) return;
  if (data.id && state.currentSession.id !== data.id) return;
  if (data.engine && state.currentSession.engine !== data.engine) return;
  state.opening = null;

  const curKey = `${state.currentSession.engine}:${state.currentSession.id}`;
  if (data.title && String(data.title).trim() && !state.pendingRenameKeys.has(curKey)) {
    state.currentSession.title = String(data.title).trim();
  }
  if (data.cwd) state.currentSession.cwd = data.cwd;
  if (data.sourceApp) state.currentSession.sourceApp = data.sourceApp;
  if (typeof data.writable === 'boolean') state.currentSession.writable = data.writable;

  const diskMsgs = mapServerMessages(data.messages);
  const serverRun = data.activeRun && data.activeRun.status === 'running' ? data.activeRun : null;

  if (serverRun) {
    state.queuedItems = Array.isArray(serverRun.queue) ? serverRun.queue : [];

    // Fast path: already streaming this exact runId with valid incremental event cursor
    const canIncrementalCatchUp =
      state.activeRunId === serverRun.runId &&
      state.lastEventId > 0 &&
      state.messages.length > 0;

    if (canIncrementalCatchUp) {
      // A note on an earlier order can arrive without another reply token.
      // Preserve the stream and selection while replacing only its ink.
      const byCast = new Map(diskMsgs.filter(m => m.role === 'user' && m.castID && m.feedback)
        .map(m => [m.castID.toLowerCase(), m]));
      let redrawn = false;
      for (const m of state.messages) {
        const found = m.role === 'user' && m.castID && byCast.get(m.castID.toLowerCase());
        if (!found || found.text !== m.text ||
            JSON.stringify(m.feedback) === JSON.stringify(found.feedback)) continue;
        m.feedback = found.feedback;
        redrawn = true;
      }
      if (redrawn) renderMessages({ stickToBottom: false });
      const streamClosed = !state.streamSource || state.streamSource.readyState === EventSource.CLOSED;
      const behindServer = Number.isFinite(serverRun.lastSeq) && serverRun.lastSeq > state.lastEventId;
      if (forceReattach || streamClosed || behindServer) {
        attachRunStream(serverRun.runId, state.lastEventId);
      } else {
        updateComposerState();
        renderRoomBarAndTicker();
      }
      return;
    }

    // Full authoritative re-attach (opened mid-run, resumed after iOS kill, or discovered running turn)
    state.messages = reconcileMessagesForActiveRun(diskMsgs, serverRun);
    ensureStreamingAssistantMessage();
    attachRunStream(serverRun.runId, 0, state.messages.length - 2);
    renderMessages({ stickToBottom: true });
    updateComposerState();
    renderRoomBarAndTicker();
    renderDesk();
    return;
  }

  // No active Dereks Wand run on server — clean up any stale local run state
  const wasTrackingActiveRun = Boolean(state.activeRunId);
  if (wasTrackingActiveRun || state.streamSource) {
    closeStream();
    state.activeRunId = null;
    state.queuedItems = [];
  }

  // If the room is running externally on Mac (Antigravity Desktop / CLI outside Dereks Wand),
  // keep a live pulsing indicator instead of a dead collapsed Thinking block.
  const externallyRunning = getAllRunningSessions().some((s) => isSameSession(s, state.currentSession));
  const nextMsgs = diskMsgs;
  if (externallyRunning) {
    const last = nextMsgs[nextMsgs.length - 1];
    if (last && last.role === 'assistant') {
      last.status = 'streaming';
      if (!last.text) {
        last.statusText = last.thinking ? 'Thinking on Mac…' : 'Working on Mac…';
      }
    } else if (last && last.role === 'user') {
      nextMsgs.push({
        role: 'assistant',
        text: '',
        thinking: '',
        tools: [],
        attachments: [],
        lanes: null,
        status: 'streaming',
        statusText: 'Working on Mac…',
        error: null,
        ts: new Date().toISOString(),
      });
    }
  }

  const changed = forceRender || wasTrackingActiveRun || messagesDiffer(state.messages, nextMsgs);
  if (changed) {
    state.messages = nextMsgs;
    renderMessages({ stickToBottom });
    if (landing && atEnd) landOnAnswer();
  }
  updateComposerState();
  renderRoomBarAndTicker();
  if (wasTrackingActiveRun) renderDesk();
}

async function reconcileOpenRoomOrRun({ forceReattach = false, stickToBottom = false, landing = false } = {}) {
  if (state.currentSession) {
    const { engine, id, cwd } = state.currentSession;
    try {
      const data = await api.getSession({ engine, id, cwd: cwd || state.folder?.path || '' });
      applySessionDataWithActiveRun(data, { stickToBottom, forceReattach, landing });
    } catch (err) {
      if (err?.status === 401) {
        showLockedView();
      } else if (!err?.status) {
        setOffline(true);
      }
    }
    return;
  }

  // Edge case: brand-new room backgrounded before the first `session` SSE event bound sessionId
  if (state.activeRunId) {
    const originalRunId = state.activeRunId;
    const stillWaiting = () => !state.currentSession && state.activeRunId === originalRunId;
    let runIdToCheck = originalRunId;
    try {
      for (let hops = 0; hops < 4; hops += 1) {
        const res = await api.getRun(runIdToCheck);
        if (!stillWaiting()) return;
        const run = res?.run;
        if (!run) break;
        if (run.nextRunId && run.status !== 'running') {
          runIdToCheck = run.nextRunId;
          continue;
        }
        if (run.sessionId) {
          bindRoom({
            id: run.sessionId,
            engine: run.engine || state.engineId,
            title: run.promptPreview || '',
            cwd: run.cwd || state.folder?.path || '',
            sourceApp: (run.engine || state.engineId) === 'antigravity' ? 'antigravity-cli' : run.engine || state.engineId,
            writable: true,
          });
          const data = await api.getSession({
            engine: state.currentSession.engine,
            id: state.currentSession.id,
            cwd: state.currentSession.cwd,
          });
          if (state.activeRunId !== originalRunId) return;
          applySessionDataWithActiveRun(data, { stickToBottom: true, forceReattach: true });
          return;
        }
        if (run.status === 'running') {
          const sameRun = run.runId === state.activeRunId;
          const streamClosed = !state.streamSource || state.streamSource.readyState === EventSource.CLOSED;
          if (forceReattach || !sameRun || streamClosed || (Number.isFinite(run.lastSeq) && run.lastSeq > state.lastEventId)) {
            attachRunStream(run.runId, sameRun ? state.lastEventId : 0);
          }
          return;
        }
        // Finished without sessionId (e.g. error/stopped early) — replay remaining buffered frames cleanly
        attachRunStream(run.runId, run.runId === state.activeRunId ? state.lastEventId : 0);
        return;
      }
    } catch (err) {
      if (!stillWaiting()) return;
      if (err?.status === 404) {
        // Run expired (>15m) or server restarted cleanly
        closeStream();
        state.activeRunId = null;
        state.queuedItems = [];
        updateComposerState();
        renderRoomBarAndTicker();
        await refreshSessions({ silent: true, skipOpenLive: true });
      } else if (err?.status === 401) {
        showLockedView();
      } else if (!err?.status) {
        setOffline(true);
      }
    }
  }
}

async function refreshSessions({ silent = false, skipOpenLive = false } = {}) {
  try {
    const data = await api.listSessions({
      cwd: '',
      engine: '',
      limit: state.deskRooms,
      includeActive: true,
    });
    const rawSessions = Array.isArray(data.sessions) ? data.sessions : [];
    if (!data.draftVersion || state.draftVersion !== data.draftVersion) await takeDrafts();
    const rawActive = Array.isArray(data.activeSessions) ? data.activeSessions : [];
    state.sessions = rawSessions.filter((s) => !state.pendingArchiveKeys.has(`${s.engine}:${s.id}`));
    state.activeSessions = rawActive.filter((s) => !state.pendingArchiveKeys.has(`${s.engine}:${s.id}`));
    if (Number.isFinite(data.archivedCount) && state.pendingArchiveKeys.size === 0) {
      state.archivedCount = data.archivedCount;
    }
    if (state.currentSession) {
      const curKey = `${state.currentSession.engine}:${state.currentSession.id}`;
      if (!state.pendingRenameKeys.has(curKey)) {
        const fresh =
          state.sessions.find((s) => isSameSession(s, state.currentSession)) ||
          state.activeSessions.find((s) => isSameSession(s, state.currentSession));
        if (fresh?.title && String(fresh.title).trim()) {
          state.currentSession.title = String(fresh.title).trim();
        }
      }
    }
    renderDesk();
    renderRoomBarAndTicker();

    if (!skipOpenLive && state.currentSession) {
      const liveMatch = getAllRunningSessions().find((s) => isSameSession(s, state.currentSession));
      const lastMsg = state.messages[state.messages.length - 1];
      const showingExternalStream = !state.activeRunId && lastMsg?.role === 'assistant' && lastMsg?.status === 'streaming';
      const streamStalled =
        Boolean(state.activeRunId) &&
        (!state.streamSource ||
          state.streamSource.readyState === EventSource.CLOSED ||
          (liveMatch?.runId && liveMatch.runId !== state.activeRunId) ||
          (!liveMatch && Date.now() - state.lastStreamEventAt > 6000));

      if ((!state.activeRunId && (liveMatch || showingExternalStream)) || streamStalled) {
        await refreshOpenSessionLive();
      }
      renderDesktopReadOnlyFooter();
    }
  } catch (err) {
    if (!silent && err.status !== 401) setOffline(true);
  }
}

async function refreshOpenSessionLive() {
  if (!state.currentSession) return;
  try {
    const { engine, id, cwd } = state.currentSession;
    const data = await api.getSession({ engine, id, cwd: cwd || state.folder?.path || '' });
    applySessionDataWithActiveRun(data, { stickToBottom: false, forceReattach: false });
  } catch {
    // Non-fatal silent live poll
  }
}

function startLivePolling() {
  if (state.livePollTimer) return;
  state.livePollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && !state.offline && state.folder) {
      refreshSessions({ silent: true });
    }
  }, 4000);
}

async function openRoom(engineId, sessionId, { targetCwd = '', title = '', switchPlane = true, fork = false } = {}) {
  prepareForRoomSwitch();
  closeStream();
  state.forkingFromSession = null;

  const knownMeta =
    state.sessions.find((s) => s.id === sessionId && s.engine === engineId) ||
    state.activeSessions.find((s) => s.id === sessionId && s.engine === engineId) ||
    null;
  const resolvedCwd = targetCwd || knownMeta?.cwd || state.folder?.path || '';

  // Set room bar starting folder display without filtering Desk
  if (resolvedCwd) {
    const matchedFolder = state.folders.find((f) => f.path === resolvedCwd);
    if (matchedFolder) {
      state.folder = matchedFolder;
    }
  } else {
    const rootFolder = state.folders.find((f) => f.isRoot);
    if (rootFolder) state.folder = rootFolder;
  }

  state.currentSession = {
    id: sessionId,
    engine: engineId,
    title: knownMeta?.title || title,
    cwd: resolvedCwd,
    sourceApp: knownMeta?.sourceApp || null,
    writable: knownMeta?.writable !== false,
  };
  if (fork) state.forkingFromSession = { ...state.currentSession };
  saveLastOpenedSession(state.currentSession);
  state.activeRunId = null;
  state.queuedItems = [];

  if (engineId === 'raw' && state.mode !== 'raw') {
    state.mode = 'raw';
  } else if (engineId !== 'raw' && state.mode === 'raw') {
    state.mode = 'think';
  }
  const sameEngine = engineId === state.engineId;
  syncEngineSelectionForMode(engineId, sameEngine ? state.modelId : null, sameEngine ? state.effort : null);

  state.messages = [];
  const opening = state.opening = { engine: engineId, id: sessionId, cwd: resolvedCwd };
  setTimeout(() => {
    opening.slow = true;
    if (state.opening === opening) renderMessages();
  }, 6000);
  renderDesk();
  renderRoomBarAndTicker();
  renderMessages();
  loadDraftForCurrentRoom();
  if (switchPlane) setPlane('room');

  try {
    const data = await api.getSession({
      engine: engineId,
      id: sessionId,
      cwd: resolvedCwd || state.folder?.path || '',
    });
    if (!state.currentSession || state.currentSession.id !== sessionId || state.currentSession.engine !== engineId) {
      return false;
    }
    applySessionDataWithActiveRun(data, { stickToBottom: true, forceReattach: true, forceRender: true, landing: true });
    renderDesk();
    return true;
  } catch (err) {
    if (state.opening === opening) {
      opening.failed = true;
      renderRoomBarAndTicker();
      renderMessages();
    }
    if (!err.status) setOffline(true);
    return false;
  }
}

function closeStream({ resetLastEventId = true } = {}) {
  if (state.streamReconnectTimer) {
    clearTimeout(state.streamReconnectTimer);
    state.streamReconnectTimer = null;
  }
  if (state.streamSource) {
    state.streamSource.close();
    state.streamSource = null;
  }
  if (resetLastEventId) {
    state.lastEventId = 0;
  }
}

function ensureStreamingAssistantMessage() {
  const last = state.messages[state.messages.length - 1];
  if (last && last.role === 'assistant' && last.status === 'streaming') return last;
  const msg = {
    role: 'assistant',
    text: '',
    thinking: '',
    tools: [],
    lanes: null,
    status: 'streaming',
    error: null,
    ts: new Date().toISOString(),
  };
  state.messages.push(msg);
  return msg;
}

function formatToolDetail(raw) {
  if (!raw) return '';
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'object') {
    const pick = raw.path || raw.query || raw.command || raw.file || raw.pattern || raw.url;
    if (typeof pick === 'string') return pick;
    try {
      return JSON.stringify(raw);
    } catch {
      return '';
    }
  }
  return String(raw);
}

function showSteeredMessage(payload, acknowledged = false) {
  const { text: rawText, attachments: rawAtts, ts, castID } = payload;
  const previous = castID && state.messages.find(m => m.role === 'user' && m.castID?.toLowerCase() === castID.toLowerCase());
  if (previous) {
    // An aide can add a reading before the original HTTP acknowledgement arrives.
    if (previous.text === rawText?.trim()) {
      Object.assign(previous, acknowledged ? turnOrigins(previous, payload) : turnOrigins(payload, previous));
    }
    return false;
  }
  const steeredText = String(rawText || '').trim();
  const steeredAtts = Array.isArray(rawAtts) ? rawAtts : [];
  if (!steeredText && steeredAtts.length === 0) return false;

  const normSteered = steeredText.replace(/\s+/g, ' ');
  const incomingIds = new Set(steeredAtts.map((a) => a?.id).filter(Boolean));
  const startIdx = Math.max(0, state.messages.length - 4);
  for (let i = state.messages.length - 1; !castID && i >= startIdx; i -= 1) {
    const m = state.messages[i];
    if (!m || m.role !== 'user') continue;
    const existingNorm = String(m.text || '').trim().replace(/\s+/g, ' ');
    const existingAtts = Array.isArray(m.attachments) ? m.attachments : [];
    const textMatch = Boolean(normSteered) && existingNorm === normSteered;
    const attCompat = existingAtts.length === steeredAtts.length || existingAtts.length === 0 || steeredAtts.length === 0;
    const attOnlyMatch =
      !normSteered &&
      !existingNorm &&
      incomingIds.size > 0 &&
      existingAtts.length === incomingIds.size &&
      existingAtts.every((a) => incomingIds.has(a?.id));
    if ((textMatch && attCompat) || attOnlyMatch) {
      if (existingAtts.length === 0 && steeredAtts.length > 0) {
        m.attachments = steeredAtts;
        return true;
      }
      return false;
    }
  }

  const msg = {
    role: 'user',
    text: steeredText,
    ...turnOrigins(payload),
    attachments: steeredAtts,
    badge: 'Sent mid-turn',
    ts: ts || new Date().toISOString(),
  };
  const last = state.messages[state.messages.length - 1];
  if (last && last.role === 'assistant' && last.status === 'streaming' && (last.text || last.tools?.length)) {
    last.status = 'done';
    state.messages.push(msg);
    ensureStreamingAssistantMessage();
  } else {
    state.messages.splice(Math.max(0, state.messages.length - 1), 0, msg);
  }
  return true;
}

function handleStreamEvent(type, payload, eventId) {
  if (eventId && Number(eventId) > state.lastEventId) {
    state.lastEventId = Number(eventId);
  }
  if (type === 'feedback') {
    const id = payload?.castID?.toLowerCase();
    const turn = id && state.messages.findLast(m => m.role === 'user' && m.castID?.toLowerCase() === id);
    if (turn && payload.feedback) {
      turn.feedback = payload.feedback;
      drawSoon();
    }
    return;
  }
  const msg = ensureStreamingAssistantMessage();

  if (payload?.sessionId) {
    const isNewBinding = !state.currentSession || state.currentSession.id !== payload.sessionId;
    if (isNewBinding) {
      const nextEngine = payload.engine || state.engineId;
      bindRoom({
        id: payload.sessionId,
        engine: nextEngine,
        title: state.currentSession?.title || '',
        cwd: state.folder?.path || '',
        sourceApp: nextEngine === 'antigravity' ? 'antigravity-cli' : nextEngine,
        writable: true,
      });
      renderDesktopReadOnlyFooter();
      renderRoomBarAndTicker();
      renderDesk();
    }
  }

  if (type === 'steered') {
    showSteeredMessage(payload);
    renderRoomBarAndTicker();
    renderMessages({ stickToBottom: true });
    return;
  }

  if (type === 'queue_updated') {
    state.queuedItems = Array.isArray(payload?.queue) ? payload.queue : [];
    updateComposerState();
    return;
  }

  if (type === 'queued_started') {
    const prev = state.messages[state.messages.length - 1];
    if (prev && prev.role === 'assistant' && prev.status === 'streaming') {
      prev.status = 'done';
    }
    if (payload?.prompt || (Array.isArray(payload?.attachments) && payload.attachments.length > 0)) {
      state.messages.push({
        role: 'user',
        text: payload.prompt || '',
        ...turnOrigins(payload),
        attachments: Array.isArray(payload.attachments) ? payload.attachments : [],
        badge: 'From queue',
        ts: payload?.ts || new Date().toISOString(),
      });
    }
    state.queuedItems = Array.isArray(payload?.queue) ? payload.queue : [];
    ensureStreamingAssistantMessage();
    if (payload?.nextRunId) {
      attachRunStream(payload.nextRunId, 0, state.messages.length - 2);
    }
    renderMessages();
    updateComposerState();
    refreshSessions({ silent: true });
    return;
  }

  if (type === 'status') {
    msg.statusText = payload?.text || payload?.message || '';
  } else if (type === 'delta') {
    msg.statusText = '';
    const chunk = typeof payload?.text === 'string' ? payload.text : typeof payload?.delta === 'string' ? payload.delta : '';
    const lane = payload?.lane || payload?.provider || (payload?.parallel && payload?.model ? payload.model : null);
    if (lane) {
      if (!msg.lanes) msg.lanes = {};
      msg.lanes[lane] = (msg.lanes[lane] || '') + chunk;
    } else {
      msg.text += chunk;
    }
  } else if (type === 'thinking') {
    const chunk = typeof payload?.text === 'string' ? payload.text : typeof payload?.delta === 'string' ? payload.delta : '';
    msg.thinking += chunk;
  } else if (type === 'tool') {
    const toolId = payload?.id || null;
    const toolName = payload?.name || payload?.tool || 'tool';
    const toolDetail = formatToolDetail(payload?.detail || payload?.summary || payload?.input);
    const toolState = payload?.state || '';
    const existing = toolId
      ? msg.tools.find((t) => t.id === toolId)
      : toolState === 'done' || toolState === 'error'
        ? [...msg.tools].reverse().find((t) => t.name === toolName && t.state !== 'done')
        : null;
    if (existing) {
      if (toolDetail) existing.detail = toolDetail;
      if (toolState) existing.state = toolState;
    } else {
      msg.tools.push({ id: toolId, name: toolName, detail: toolDetail, state: toolState });
    }
  } else if (type === 'done') {
    msg.statusText = '';
    if (!msg.text && !msg.lanes && typeof payload?.text === 'string') {
      msg.text = payload.text;
    }
    if (payload?.error && !msg.error) {
      msg.error = String(payload.error);
    }
    msg.status = payload?.stopped ? 'stopped' : payload?.error ? 'error' : 'done';
    // The Mac says who stopped it. An older one doesn't.
    msg.note = payload?.note || (payload?.stopped ? (state.stopping === state.activeRunId ? 'You stopped this.' : 'Stopped.') : '');
    if (payload?.stopped || !state.queuedItems.length) {
      state.activeRunId = null;
      state.queuedItems = [];
      closeStream();
      updateComposerState();
      refreshSessions();
    }
  } else if (type === 'error') {
    msg.statusText = '';
    msg.status = 'error';
    msg.error = payload?.message || payload?.error || 'The agent stopped without saying why.';
    const failed = state.activeRunId;
    state.activeRunId = null;
    state.queuedItems = [];
    closeStream();
    updateComposerState();
    const navigation = state.navigation;
    refreshSessions().then(() => wordsBack(failed, navigation));
  }

  drawSoon();
}

function attachRunStream(runId, afterEventId = 0, first = null) {
  closeStream({ resetLastEventId: false });
  if (runId !== state.activeRunId || first != null) state.runStart = first;
  state.activeRunId = runId;
  state.lastEventId = Number.isFinite(afterEventId) && afterEventId > 0 ? afterEventId : 0;
  state.lastStreamEventAt = Date.now();
  updateComposerState();
  renderDesk();
  renderRoomBarAndTicker();

  const source = api.openRunStream(runId, {
    afterEventId: state.lastEventId,
    onEvent: (type, data, id) => {
      if (state.streamSource !== source) return;
      state.lastStreamEventAt = Date.now();
      handleStreamEvent(type, data, id);
    },
    onOpen: () => {
      if (state.streamSource !== source) return;
      state.lastStreamEventAt = Date.now();
      setOffline(false);
    },
    onError: () => {
      if (state.streamSource !== source) return;
      if (!state.activeRunId) {
        closeStream();
        return;
      }
      // Close broken socket while preserving lastEventId so foreground resume or probe can catch up cleanly
      closeStream({ resetLastEventId: false });
      if (document.visibilityState === 'hidden') return;
      if (!state.streamReconnectTimer) {
        state.streamReconnectTimer = setTimeout(() => {
          state.streamReconnectTimer = null;
          checkConnectionAndResume({ reason: 'stream_error', forceReattach: true });
        }, 900);
      }
    },
  });
  state.streamSource = source;
}

/* ---------- Sending, Steering, Queuing & 2-Step Stop ---------- */

function currentCastTarget() {
  return {
    key: state.activeDraftKey || getCurrentDraftKey(),
    engine: getSelectedEngine()?.id,
    sessionId: state.currentSession?.id,
    runId: state.activeRunId,
    cwd: state.currentSession?.cwd || state.folder?.path,
  };
}

function stillHere(target) {
  const now = currentCastTarget();
  return now.key === target.key && now.engine === target.engine &&
    now.sessionId === target.sessionId && (Boolean(now.sessionId) || now.cwd === target.cwd);
}

// The room an order went into, '' when the Mac never had it, null when it can't be known.
async function castArrived(castID, { engine, sessionId, runId, cwd }) {
  const isIt = (cast) => cast?.castID?.toLowerCase() === castID.toLowerCase();
  for (const pause of [300, 1500]) {
    await new Promise((resolve) => { setTimeout(resolve, pause); });
    if (sessionId) {
      const { activeRun, messages = [] } = await api.getSession({ engine, id: sessionId, cwd });
      if ([activeRun, ...(activeRun?.queue || []), ...messages].some(isIt)) return sessionId;
    } else {
      const { activeSessions = [] } = await api.listSessions();
      for (const active of activeSessions) if (active.runId && isIt((await api.getRun(active.runId)).run)) return active.id;
    }
  }
  return runId ? null : '';
}

async function sendPrompt({ delivery = 'default' } = {}) {
  if (state.pendingCast) return;
  state.castTrouble = null;
  const target = currentCastTarget();
  if (state.voiceState !== 'idle') {
    // Finish capture before sending. A cancelled/empty transcript, removed
    // quote or room switch cannot silently turn a spoken order into a bare one.
    if (state.voiceState === 'connecting') return;
    state.castAfterVoice = { target, delivery };
    if (state.voiceState !== 'finalizing') voiceController.stop();
    return;
  }

  const { prompt: text, feedback: draftFeedback, ...metadata } = structuredClone(wand.prepare());
  const ready = state.pendingAttachments.filter(a => !a.uploading && a.id);
  if ((text === '(' && !ready.length) || ready.length !== state.pendingAttachments.length ||
      !target.engine || !target.cwd || wand.readOnly()) return;

  const explicitFork = isDesktopMirrorSession(state.currentSession) && isExplicitlyForking();
  const attachments = ready.map(({ id, name, mimeType, size, isImage, url }) => ({
    id, name, mimeType, size, isImage: Boolean(isImage), url,
  }));
  const options = state.mode === 'raw'
    ? { tools: Boolean(state.rawOptions.includeContext), multiReading: Boolean(state.rawOptions.parallel) }
    : explicitFork ? { forkFromDesktop: true } : {};
  const payload = {
    prompt: text, ...metadata, castID: crypto.randomUUID(),
    attachmentIds: attachments.map(a => a.id),
    mode: state.mode, model: state.modelId, effort: state.effort, options,
  };
  const sessionId = state.currentSession?.engine === target.engine ? target.sessionId : undefined;
  // Every edit has already updated the local draft. Casting isn't itself an
  // edit and mustn't give a cached copy a fresh timestamp.
  const through = drafts.get(target.key)?.updatedAt;
  if (!through) return wand.notice('That draft is no longer here.');
  payload.draft = { key: target.key, updatedAt: through };
  const chat = { ...payload, cwd: target.cwd, engine: target.engine, sessionId };
  // pendingCast belongs to this visit. The revision travels with its
  // draft until the reply, even if he opens a different card and returns.
  const casting = state.draftCasts ??= new Map();
  if (casting.has(target.key)) return wand.notice('A cast of this draft is already in progress.');
  casting.set(target.key, through);
  state.pendingCast = target;
  updateComposerState();
  const bound = () => state.pendingCast === target && stillHere(target);
  async function accepted() {
    historyOfUse.event('cast', { target: target.key, message: payload.castID });
    // Wait for the last words or cancellation before comparing revisions.
    // A recording can begin on a second visit while the receipt is in flight.
    while (state.activeDraftKey === target.key && state.voiceState !== 'idle') {
      await new Promise(resolve => { state.receiptAfterVoice = resolve; });
    }
    const cleared = drafts.clear(target.key, through);
    renderDeskDraftsSection();
    // Retire the displayed revision independently of opening the room.
    // Otherwise the next blur saves the untouched editor as a new draft.
    if (cleared && state.activeDraftKey === target.key) {
      state.castTrouble = null;
      loadDraftForCurrentRoom(target.key, true);
    }
  }

  try {
    if (target.runId) {
      let response;
      try {
        response = delivery === 'queue'
          ? await api.queueRun(target.runId, payload)
          : await api.steerRun(target.runId, payload);
        if (response?.ok !== true) throw new Error(response?.error || 'Couldn’t confirm delivery. Check this room before casting again.');
      } catch (error) {
        if (error.status !== 409 || error.data?.alreadyFinished !== true) throw error;
        // A finished run can have a follow-up only in its original session.
        // Never redirect a late response into the room now under the cursor.
        if (!bound() || !sessionId || sessionId === target.runId ||
            (state.activeRunId && state.activeRunId !== target.runId)) {
          if (bound()) wand.notice('The turn has changed. Your draft is still here.');
          return;
        }
        state.activeRunId = null;
        state.queuedItems = [];
        closeStream();
      }
      if (response) {
        await accepted();
        if (!bound() || state.activeRunId !== target.runId) return;
        if (Array.isArray(response.queue)) state.queuedItems = response.queue;
        if (response.delivery === 'steer') {
          showSteeredMessage({ ...payload, text, attachments, feedback: response.feedback ?? draftFeedback, ts: new Date().toISOString() }, true);
          renderMessages({ stickToBottom: true });
        }
        return;
      }
    }

    const result = await api.sendChat(chat);
    if (!result.runId) throw new Error('Couldn’t confirm delivery. Check this room before casting again.');
    await accepted();
    if (!bound()) {
      refreshSessions({ silent: true, skipOpenLive: true });
      return;
    }
    state.messages.push({
      role: 'user', text, ...turnOrigins(payload), feedback: result.feedback ?? draftFeedback, attachments, ts: new Date().toISOString(),
      ...(explicitFork ? { badge: 'Carried on in a copy' } : {}),
    });
    ensureStreamingAssistantMessage();
    renderMessages({ stickToBottom: true });
    if (!sessionId) {
      state.prefs = {
        ...state.prefs, lastFolder: state.folder.name, mode: chat.mode, engine: target.engine,
        model: chat.model, effort: chat.effort, rawOptions: { ...state.rawOptions },
      };
      writeLocalLastFolder(state.folder.name);
    }

    state.forkingFromSession = null;
    if (result.sessionId) {
      bindRoom({
        id: result.sessionId, engine: target.engine, title: text.slice(0, 80), cwd: target.cwd,
        sourceApp: target.engine === 'antigravity' ? 'antigravity-cli' : target.engine,
        writable: true,
      });
    }
    attachRunStream(result.runId, 0, state.messages.length - 2);
    refreshSessions();
  } catch (error) {
    if (!bound() || error.status === 401) return;
    if (error.data?.draftConflict) {
      wand.notice(error.message);
      await takeDrafts();
      return;
    }
    const trouble = (words) => {
      state.castTrouble = { key: target.key, words, delivery };
      updateComposerState();
    };
    if (error.data?.error) return trouble(`${error.message.replace(/[^.!?…]$/, '$&.')} Your words are still here.`);
    // Only the answer may have been lost. Look before saying whether his words went.
    trouble('Checking whether your order reached the Mac…');
    const room = await castArrived(payload.castID, target).catch(() => null);
    if (!bound()) return;
    if (room) {
      state.castTrouble = null;
      await accepted();
      if (bound()) openRoom(target.engine, room, { targetCwd: target.cwd });
    } else if (room === '') trouble('Your order didn’t reach the Mac. Your words are still here.');
    else {
      trouble('Your order may not have reached the Mac. Your words are still here.');
      if (!error.status) setOffline(true);
    }
  } finally {
    casting.delete(target.key);
    if (state.pendingCast === target) {
      state.pendingCast = null;
      updateComposerState();
    }
  }
}


function resetStopConfirmState() {
  state.stopArmed = false;
  if (state.stopArmTimer) {
    clearTimeout(state.stopArmTimer);
    state.stopArmTimer = null;
  }
  el.stopConfirmActionBtn.classList.remove('armed');
  el.stopConfirmActionBtn.textContent = 'Stop Agent';
  el.stopConfirmActionBtn.disabled = false;
}

function openStopSheet() {
  if (!state.activeRunId) return;
  resetStopConfirmState();
  el.stopSheet.dataset.runId = state.activeRunId;
  openSheet(el.stopSheet);
}

async function handleStopConfirmClick() {
  if (!state.activeRunId || el.stopSheet.dataset.runId !== state.activeRunId) {
    closeSheet(el.stopSheet);
    return;
  }
  if (!state.stopArmed) {
    state.stopArmed = true;
    el.stopConfirmActionBtn.classList.add('armed');
    el.stopConfirmActionBtn.textContent = 'Tap again to confirm stop';
    if (state.stopArmTimer) clearTimeout(state.stopArmTimer);
    state.stopArmTimer = setTimeout(() => resetStopConfirmState(), 4000);
    return;
  }

  el.stopConfirmActionBtn.disabled = true;
  el.stopConfirmActionBtn.textContent = 'Stopping…';
  const runId = state.stopping = state.activeRunId;
  el.stopBtn.disabled = true;
  try {
    await api.stopRun(runId);
  } catch (err) {
    if (state.stopping === runId) state.stopping = null;
    if (err.data?.error) wand.notice(err.data.error);
    else if (err.status !== 401) setOffline(true);
  } finally {
    el.stopBtn.disabled = false;
    resetStopConfirmState();
    closeSheet(el.stopSheet);
  }
}

/* ---------- Attachments ---------- */

function showAttachError(message) {
  if (!message) {
    el.attachError.classList.add('hidden');
    el.attachError.textContent = '';
    return;
  }
  el.attachError.textContent = message;
  el.attachError.classList.remove('hidden');
  if (state.attachErrorTimer) clearTimeout(state.attachErrorTimer);
  state.attachErrorTimer = setTimeout(() => el.attachError.classList.add('hidden'), 5000);
}

function renderAttachmentsStrip() {
  if (!state.pendingAttachments.length) {
    el.attachmentsStrip.classList.add('hidden');
    el.attachmentsStrip.innerHTML = '';
    return;
  }
  el.attachmentsStrip.classList.remove('hidden');
  el.attachmentsStrip.innerHTML = state.pendingAttachments
    .map((att) => {
      const key = att.id || att.localId;
      const src = att.previewUrl || att.url || '';
      if (att.isImage && src) {
        return `
          <div class="att-thumb-card ${att.uploading ? 'uploading' : ''}">
            <img src="${escapeHtml(src)}" alt="" onerror="this.style.display='none'">
            ${att.uploading ? '<div class="att-uploading-badge">…</div>' : ''}
            <button class="att-remove-btn" type="button" data-remove-att="${escapeHtml(key)}" aria-label="Remove attachment">×</button>
          </div>
        `;
      }
      return `
        <div class="att-file-chip ${att.uploading ? 'uploading' : ''}">
          <span class="att-file-name" title="${escapeHtml(att.name)}">${escapeHtml(att.name)}</span>
          <span class="att-file-size">${escapeHtml(att.uploading ? 'Uploading…' : formatBytesShort(att.size))}</span>
          <button class="att-remove-btn" type="button" data-remove-att="${escapeHtml(key)}" aria-label="Remove attachment">×</button>
        </div>
      `;
    })
    .join('');
}

async function uploadAttachmentFiles(fileList) {
  const files = Array.from(fileList || []).filter(Boolean);
  if (!files.length) return;
  showAttachError('');

  const targetDraftKey = state.activeDraftKey || getCurrentDraftKey();
  const remaining = Math.max(0, 10 - state.pendingAttachments.length);
  if (remaining === 0) {
    showAttachError('Maximum 10 attachments per message.');
    return;
  }

  const batch = [];
  for (const file of files.slice(0, remaining)) {
    if (file.size > 25 * 1024 * 1024) {
      showAttachError(`"${file.name}" is larger than 25 MB.`);
      continue;
    }

    const localId = `tmp_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
    const isImage = Boolean(
      (file.type && file.type.startsWith('image/') && file.type !== 'image/svg+xml') ||
        /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name || ''),
    );
    const previewUrl = isImage && !/\.(heic|heif)$/i.test(file.name || '') ? URL.createObjectURL(file) : '';
    const entry = {
      draftKey: targetDraftKey,
      localId,
      id: null,
      name: file.name || (isImage ? 'photo.jpg' : 'attachment'),
      mimeType: file.type || 'application/octet-stream',
      size: file.size || 0,
      isImage,
      url: '',
      previewUrl,
      uploading: true,
    };

    state.openingDraft = null;
    uploads.set(localId, entry);
    batch.push({ file, entry });
    state.pendingAttachments.push(entry);
  }
  renderAttachmentsStrip();
  updateComposerState();

  for (const { file, entry } of batch) {
    const { localId, previewUrl } = entry;
    if (!uploads.has(localId)) continue;
    try {
      const uploaded = await api.uploadAttachment(file);
      if (!uploads.delete(localId)) continue; // Removed while the upload was in flight.
      if (state.activeDraftKey !== targetDraftKey) {
        const prev = drafts.get(targetDraftKey) || { text: '', attachments: [] };
        drafts.save(
          targetDraftKey,
          { ...prev, attachments: [...(prev.attachments || []), uploaded].slice(0, 10) },
          { immediate: true },
        );
        renderDeskDraftsSection();
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        continue;
      }

      const idx = state.pendingAttachments.findIndex((a) => a.localId === localId);
      if (idx >= 0) {
        const keepPreview = uploaded.isImage ? entry.previewUrl || '' : '';
        if (entry.previewUrl && !keepPreview) URL.revokeObjectURL(entry.previewUrl);
        state.pendingAttachments[idx] = { localId, ...uploaded, previewUrl: keepPreview, uploading: false };
        renderAttachmentsStrip();
        updateComposerState();
        saveCurrentDraft({ immediate: true });
      }
    } catch (err) {
      if (!uploads.delete(localId)) continue;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      if (state.activeDraftKey !== targetDraftKey) continue;
      const idx = state.pendingAttachments.findIndex((a) => a.localId === localId);
      if (idx >= 0) {
        state.pendingAttachments.splice(idx, 1);
      }
      renderAttachmentsStrip();
      updateComposerState();
      showAttachError(err?.message || `Could not upload ${entry.name}`);
    }
  }
}

/* ---------- Textarea Auto-Resize & Voice Auto-Scroll ---------- */

function autoResizeTextarea() {
  for (const editor of wand.inputs) {
    const ta = editor.input;
    const oldScroll = ta.scrollTop;
    ta.style.height = '';
    if (ta.value && ta.offsetParent) {
      ta.style.height = 'auto';
      ta.style.height = ta.scrollHeight + 'px';
      ta.scrollTop = oldScroll;
    }
    editor.syncScroll();
  }
}

function scrollComposerToBottom(ta) {
  state.programmaticComposerScroll = true;
  ta.scrollTop = ta.scrollHeight;
  requestAnimationFrame(() => {
    state.programmaticComposerScroll = false;
  });
}

function updateVoiceUi(nextState, errorMessage = '') {
  state.voiceState = nextState;
  if (nextState === 'idle') {
    state.receiptAfterVoice?.();
    state.receiptAfterVoice = null;
  }
  wand.syncMicrophones();
  el.voiceDoneBtn.hidden = nextState !== 'recording';
  el.voiceBar.classList.remove('error');

  if (errorMessage) {
    el.voiceBar.classList.remove('hidden');
    el.voiceBar.classList.add('error');
    el.voiceBarText.textContent = errorMessage;
    el.voiceMeterFill.style.width = '0%';
    if (state.voiceErrorTimer) clearTimeout(state.voiceErrorTimer);
    state.voiceErrorTimer = setTimeout(() => {
      if (state.voiceState === 'idle') {
        el.voiceBar.classList.add('hidden');
        el.voiceBar.classList.remove('error');
      }
    }, 5000);
    return;
  }

  if (nextState === 'idle') {
    el.voiceBar.classList.add('hidden');
    return;
  }

  el.voiceBar.classList.remove('hidden');
  if (nextState === 'connecting') {
    el.voiceBarText.textContent = 'Starting microphone…';
  } else if (nextState === 'recording') {
    el.voiceBarText.textContent = wand.activeVoiceEditor?.mic.title.replace(/^Dictate /, 'Dictating ') || 'Dictating';
  } else if (nextState === 'finalizing') {
    el.voiceBarText.textContent = 'Finishing transcript…';
  }
}

function applyVoice(data, final = false) {
  const editor = wand.activeVoiceEditor;
  if (!editor || !data) return;
  editor.set(data);
  editor.onChange(final);
  if (state.voiceFollowScroll && data.selectionEnd === data.text.length) scrollComposerToBottom(editor.input);
}

function toggleVoice(editor) {
  const vs = voiceController.getState();
  if (vs === 'idle') {
    state.openingDraft = null;
    state.voiceEditor = editor;
    state.castAfterVoice = null;
    state.voiceDraft = { ...editor.snapshot(), ...editor.selection() };
    state.voiceFollowScroll = true;
    voiceController.start();
  } else if (vs === 'recording' && editor === wand.activeVoiceEditor) {
    voiceController.stop();
  }
}

function initVoice() {
  voiceController = createVoiceController({
    onStateChange: s => updateVoiceUi(s),
    onPartial: text => applyVoice(dictate(state.voiceDraft, text)),
    onFinal: (text, clip) => {
      applyVoice(dictate(state.voiceDraft, text, clip), true);
      const pending = state.castAfterVoice;
      state.castAfterVoice = null;
      if (!pending || !stillHere(pending.target)) return;
      if (!text.trim() || !wand.activeVoiceEditor || state.activeRunId !== pending.target.runId) {
        wand.notice('Check your draft before casting.');
        return;
      }
      sendPrompt({ delivery: pending.delivery });
    },
    onLevel: (level) => {
      const clamped = Math.max(0, Math.min(1, Number(level) || 0));
      const pct = Math.round(10 + Math.min(1, clamped * 3.5) * 90);
      el.voiceMeterFill.style.width = `${pct}%`;
      wand.activeVoiceEditor?.mic.style.setProperty('--mic-ring', `${Math.round(clamped * 3)}px`);
    },
    onError: (msg) => {
      state.castAfterVoice = null;
      updateVoiceUi('idle', msg || 'Microphone unavailable.');
    },
  });

  const supported =
    typeof voiceController.isSupported === 'function'
      ? voiceController.isSupported()
      : Boolean(voiceController.isSupported);
  if (!supported) {
    for (const editor of wand.inputs) editor.mic.classList.add('hidden');
    return;
  }

  el.voiceDoneBtn.addEventListener('click', () => voiceController.stop());
  el.voiceCancelBtn.addEventListener('click', () => {
    state.castAfterVoice = null;
    voiceController.cancel();
    applyVoice(state.voiceDraft, true);
  });
}

/* ---------- Bottom Sheets ---------- */

function openSheet(sheetEl) {
  sheetEl.classList.remove('hidden');
}

function closeSheet(sheetEl) {
  sheetEl.classList.add('hidden');
  if (sheetEl === el.pairSheet && state.pairCountdownTimer) {
    clearInterval(state.pairCountdownTimer);
    state.pairCountdownTimer = null;
  }
  if (sheetEl === el.stopSheet) {
    resetStopConfirmState();
  }
  if (sheetEl === el.inspectorSheet || sheetEl === el.renameSheet) {
    el.roomInspectorBtn.setAttribute('aria-expanded', 'false');
  }
  if (sheetEl === el.renameSheet) {
    state.renameTarget = null;
  }
}

function closeAllSheets() {
  for (const s of [el.inspectorSheet, el.renameSheet, el.folderSheet, el.carTripSheet, el.pairSheet, el.archivedSheet, el.stopSheet]) {
    if (s && !s.classList.contains('hidden')) closeSheet(s);
  }
}

function syncRenameSheetButtons() {
  const val = String(el.renameInput.value || '').trim();
  el.renameSaveBtn.disabled = !val;
  el.renameClearBtn.classList.toggle('hidden', !el.renameInput.value);
}

function openRenameSheet({ engine, id, title = '', cwd = '', subtitle = '', isCurrentRoom = false } = {}) {
  if (!engine || !id) return;
  const resolvedTitle =
    String(title || '').trim() ||
    (isCurrentRoom ? resolveCurrentRoomTitle() : '') ||
    '';
  const resolvedSub =
    subtitle ||
    [cwd ? folderShortNameFromPath(cwd) : '', shortEngineLabel(engine)].filter(Boolean).join(' · ');

  state.renameTarget = { engine, id, title: resolvedTitle, cwd, isCurrentRoom };
  el.renameInput.value = resolvedTitle;
  el.renameMeta.textContent = resolvedSub;
  syncRenameSheetButtons();
  if (isCurrentRoom) el.roomInspectorBtn.setAttribute('aria-expanded', 'true');
  openSheet(el.renameSheet);
  setTimeout(() => {
    el.renameInput.focus();
    el.renameInput.select();
  }, 40);
}

async function submitRenameForm(ev) {
  ev?.preventDefault();
  const target = state.renameTarget;
  if (!target) return;
  const cleaned = String(el.renameInput.value || '')
    .replace(/ *[\r\n\t]+ */g, ' ')
    .trim();
  if (!cleaned) return;

  const { engine, id } = target;
  const key = `${engine}:${id}`;
  const prevCurrent =
    state.currentSession && state.currentSession.engine === engine && state.currentSession.id === id
      ? state.currentSession.title
      : null;
  const sessItem = state.sessions.find((s) => s.engine === engine && s.id === id);
  const prevSess = sessItem ? sessItem.title : null;
  const actItem = state.activeSessions.find((s) => s.engine === engine && s.id === id);
  const prevAct = actItem ? actItem.title : null;

  const applyLocal = (val) => {
    if (state.currentSession && state.currentSession.engine === engine && state.currentSession.id === id) {
      state.currentSession.title = val;
    }
    const s = state.sessions.find((x) => x.engine === engine && x.id === id);
    if (s) s.title = val;
    const a = state.activeSessions.find((x) => x.engine === engine && x.id === id);
    if (a) a.title = val;
    renderRoomBarAndTicker();
    renderDesk();
  };

  closeSheet(el.renameSheet);
  state.pendingRenameKeys.add(key);
  applyLocal(cleaned);

  try {
    const res = await api.renameSession(engine, id, cleaned);
    if (res?.title && res.title !== cleaned) {
      applyLocal(res.title);
    }
  } catch {
    if (state.currentSession && state.currentSession.engine === engine && state.currentSession.id === id) {
      state.currentSession.title = prevCurrent;
    }
    if (sessItem) sessItem.title = prevSess;
    if (actItem) actItem.title = prevAct;
    renderRoomBarAndTicker();
    renderDesk();
  } finally {
    state.pendingRenameKeys.delete(key);
  }
}

function renderInspectorSheet() {
  const folderShort = state.folder ? (state.folder.isRoot ? 'Developer' : state.folder.name) : 'Developer';
  el.inspectorFolderName.textContent = folderShort;
  el.inspectorFolderDot.className = 'folder-dot';
  el.inspectorFolderDot.dataset.folderColor = String(folderColorIndex(folderShort));

  for (const btn of el.inspectorModeBtns) {
    const active = btn.dataset.mode === state.mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', String(active));
  }

  const harnessEngines = state.engines.filter((e) => e.id !== 'raw');
  const rawEngine = state.engines.find((e) => e.id === 'raw');
  const currentEngine = getSelectedEngine();
  const currentModel = getSelectedModel(currentEngine);
  const isRaw = state.mode === 'raw';

  el.inspectorEngineSection.classList.toggle('hidden', harnessEngines.length === 0);
  el.inspectorEngineGrid.innerHTML = harnessEngines
    .map((eng) => {
      const selected = !isRaw && currentEngine && eng.id === currentEngine.id;
      const compactName = SHORT_ENGINE_LABELS[eng.id] || eng.label || eng.id;
      return `
        <button class="engine-choice ${selected ? 'selected' : ''}" type="button" data-pick-engine="${escapeHtml(eng.id)}" title="${escapeHtml(eng.label || eng.id)}">
          <div class="engine-choice-top">
            <span class="status-dot ${eng.ok ? '' : 'warn'}"></span>
            <span>${escapeHtml(compactName)}</span>
          </div>
          <div class="engine-choice-detail">${escapeHtml(shortAuthBadge(eng))}</div>
        </button>
      `;
    })
    .join('');

  el.inspectorRawSection.classList.toggle('hidden', !rawEngine);
  if (rawEngine) {
    el.inspectorRawToggleBtn.classList.toggle('selected', isRaw);
    el.inspectorRawToggleState.textContent = isRaw ? 'Active' : 'Off';
  }

  const models = Array.isArray(currentEngine?.models) ? currentEngine.models : [];
  el.inspectorModelList.innerHTML = models.length
    ? models
        .map((m) => {
          const selected = currentModel && m.id === currentModel.id;
          return `
            <button class="model-choice ${selected ? 'selected' : ''}" type="button" data-pick-model="${escapeHtml(m.id)}">
              <span>${escapeHtml(m.label || m.id)}</span>
              ${selected ? '<span>✓</span>' : ''}
            </button>
          `;
        })
        .join('')
    : `<div class="desk-empty">Default model</div>`;

  const efforts = Array.isArray(currentModel?.efforts) ? currentModel.efforts : [];
  el.inspectorEffortSection.classList.toggle('hidden', efforts.length === 0);
  el.inspectorEffortRow.innerHTML = efforts
    .map(
      (ef) =>
        `<button class="effort-chip ${state.effort === ef ? 'selected' : ''}" type="button" data-pick-effort="${escapeHtml(ef)}">${escapeHtml(ef)}</button>`,
    )
    .join('');

  renderCarTripSummaryUi();
}

function openInspectorSheet() {
  renderInspectorSheet();
  el.roomInspectorBtn.setAttribute('aria-expanded', 'true');
  openSheet(el.inspectorSheet);
  refreshCarTrip({ silent: true });
}

function renderFolderOptions(filterText = '') {
  const q = String(filterText || '').trim().toLowerCase();
  const matches = state.folders.filter((f) => {
    if (!q) return true;
    return f.name.toLowerCase().includes(q) || String(f.label || '').toLowerCase().includes(q);
  });
  el.folderOptionsList.innerHTML = matches
    .map((f) => {
      const shortName = f.isRoot ? 'Developer' : f.name;
      const colorIdx = folderColorIndex(shortName);
      const selected = state.folder && state.folder.name === f.name;
      return `
        <button class="folder-option ${selected ? 'selected' : ''}" type="button" data-folder-name="${escapeHtml(f.name)}">
          <span class="folder-option-left">
            <span class="folder-dot" data-folder-color="${colorIdx}"></span>
            <span class="folder-option-name">${escapeHtml(shortName)}</span>
          </span>
        </button>
      `;
    })
    .join('');
}

function openFolderSheet(source = 'desk') {
  state.folderPickerSource = source;
  el.folderSearchInput.value = '';
  renderFolderOptions('');
  openSheet(el.folderSheet);
  setTimeout(() => el.folderSearchInput.focus(), 50);
}

/* ---------- Car Trip Telemetry & Controls ---------- */

function renderCarTripSummaryUi() {
  const s = state.carTrip.status;
  if (!s || !s.telemetry) {
    el.deskCarTripBtn.className = 'mac-pill';
    el.deskCarTripBtn.innerHTML = `<span class="mac-pill-dot"></span><span class="mac-pill-text">Mac</span>`;
    el.inspectorCarTripDot.className = 'mac-pill-dot';
    el.inspectorCarTripTitle.textContent = 'Mac & Car Trip Mode';
    el.inspectorCarTripSub.textContent = 'Reading Mac telemetry…';
    return;
  }

  const t = s.telemetry;
  const pct = t.batteryPercent !== null && t.batteryPercent !== undefined ? `${t.batteryPercent}%` : 'Mac';
  const bolt = t.externalConnected ? '⚡' : '';
  const isHot = t.thermal?.level !== null && t.thermal.level >= 2;
  const isLow = t.externalConnected === false && t.batteryPercent !== null && t.batteryPercent <= s.batteryFloor;

  let pillCls = 'mac-pill';
  let dotCls = 'mac-pill-dot';
  if (isHot || isLow) {
    pillCls += ' warn';
    dotCls += ' warn';
  } else if (s.active) {
    pillCls += ' active';
    dotCls += ' active';
  }

  const compactText = s.active ? `${t.lidClosed ? 'Lid' : 'Car'} ${pct}${bolt}` : `${pct}${bolt}`;
  el.deskCarTripBtn.className = pillCls;
  el.deskCarTripBtn.innerHTML = `<span class="mac-pill-dot"></span><span class="mac-pill-text">${escapeHtml(compactText)}</span>`;
  el.deskCarTripBtn.title = s.active
    ? `Car Trip Mode ON (${formatDuration(s.remainingSec)}) — Mac ${pct}${bolt}`
    : `Mac ${pct}${bolt} — open Car Trip Mode`;

  el.inspectorCarTripDot.className = dotCls;
  el.inspectorCarTripTitle.textContent = s.active ? `Car Trip ON · ${formatDuration(s.remainingSec)}` : `Mac · ${pct}${bolt}`;
  const lidDesc = t.lidClosed === true ? 'Lid shut' : t.lidClosed === false ? 'Lid open' : 'Mac awake';
  const therm = t.thermal?.label || 'Cool';
  el.inspectorCarTripSub.textContent = `${pct}${bolt} · ${lidDesc} · ${therm}`;
}

function renderCarTripSheet() {
  const ct = state.carTrip;
  const s = ct.status;
  if (!s) {
    el.carTripBody.innerHTML = `<div class="desk-empty">Reading Mac status…</div>`;
    return;
  }

  const t = s.telemetry || {};
  const pct = t.batteryPercent !== null && t.batteryPercent !== undefined ? `${t.batteryPercent}%` : '—';
  const powerSource =
    t.externalConnected === true
      ? t.adapterWatts
        ? `${t.adapterWatts}W USB-C${t.isCharging ? ' · Charging' : ' · Holding'}`
        : 'Plugged in'
      : t.externalConnected === false
        ? 'On battery'
        : 'Unknown';

  const lidVal = t.lidClosed === true ? 'Shut' : t.lidClosed === false ? 'Open' : '—';
  const lidSub =
    t.lidClosed === true
      ? t.sleepDisabled
        ? 'Staying awake'
        : 'Sleep enabled'
      : t.sleepDisabled
        ? 'Ready to close lid'
        : 'Sleeps when shut';

  const thermalLabel = t.thermal?.label || 'Unknown';
  const thermalSeverity = t.thermal?.severity || '';
  const powerDraw = t.systemPowerWatts !== null && t.systemPowerWatts !== undefined ? `${t.systemPowerWatts}W draw` : 'Fanless Mac';
  const screenVal = t.displayAwake === false ? 'Off' : t.displayAwake === true ? 'Awake' : '—';
  const screenSub = t.displayAwake === false ? 'Backlight powered down' : 'Turns off on lid shut';

  const installHtml = !s.helperInstalled
    ? `
      <div class="cartrip-install-box">
        <div class="cartrip-install-title">One-time Mac setup needed</div>
        <p class="cartrip-install-desc">macOS requires a one-time admin helper so Dereks Wand can safely toggle lid-shut sleep without password prompts. Run once in Terminal:</p>
        <div class="cartrip-cmd-row">
          <code class="cartrip-cmd">${escapeHtml(s.installCommand || '')}</code>
          <button class="btn-subtle" type="button" data-ct-action="copy-install">Copy</button>
        </div>
        <div><button class="btn-subtle" type="button" data-ct-action="refresh">I ran it — Re-check</button></div>
      </div>
    `
    : '';

  const revertHtml = s.lastAutoRevert
    ? `<div class="cartrip-alert"><strong>Auto-reverted (${escapeHtml(formatRelativeTime(s.lastAutoRevert.at))}):</strong> ${escapeHtml(s.lastAutoRevert.reason)}</div>`
    : '';

  const errHtml = ct.errorMsg ? `<div class="cartrip-alert error">${escapeHtml(ct.errorMsg)}</div>` : '';

  const heroActions = s.active
    ? `
      <button class="cartrip-btn-main turn-off" type="button" data-ct-action="disable" ${ct.busy ? 'disabled' : ''}>
        ${ct.busy ? 'Updating…' : 'Turn Off (Restore Sleep)'}
      </button>
      <button class="cartrip-btn-secondary" type="button" data-ct-action="sleep-display" ${ct.busy ? 'disabled' : ''}>
        Sleep Screen
      </button>
    `
    : `
      <button class="cartrip-btn-main" type="button" data-ct-action="enable" ${ct.busy || !s.helperInstalled ? 'disabled' : ''}>
        ${ct.busy ? 'Enabling…' : 'Enable Car Trip Mode'}
      </button>
    `;

  el.carTripBody.innerHTML = `
    <div class="cartrip-hero ${s.active ? 'active' : ''}">
      <div class="cartrip-hero-top">
        <div class="cartrip-state-badge">
          ${s.active ? '<span class="live-dot"></span>' : ''}
          <span>${s.active ? 'Car Trip Mode ON' : 'Car Trip Mode OFF'}</span>
        </div>
        <span class="cartrip-countdown">${s.active ? escapeHtml(formatDuration(s.remainingSec)) : 'Normal sleep'}</span>
      </div>
      <p class="cartrip-hero-sub">
        ${
          s.active
            ? 'Your Mac stays awake with the lid shut. Sleep auto-restores if battery runs low, heat rises, or the timer ends.'
            : 'Keep your Mac reachable with the lid shut, with automatic screen-off plus battery, thermal, and timer fail-safes.'
        }
      </p>
      <div class="cartrip-hero-actions">${heroActions}</div>
    </div>

    ${errHtml}
    ${installHtml}
    ${revertHtml}

    <div class="cartrip-stats">
      <div class="cartrip-stat">
        <span class="cartrip-stat-label">Power</span>
        <span class="cartrip-stat-val ${t.externalConnected ? 'ok' : ''}">${escapeHtml(pct)}${t.externalConnected ? ' ⚡' : ''}</span>
        <span class="cartrip-stat-sub">${escapeHtml(powerSource)}</span>
      </div>
      <div class="cartrip-stat">
        <span class="cartrip-stat-label">Lid</span>
        <span class="cartrip-stat-val ${t.lidClosed && t.sleepDisabled ? 'ok' : ''}">${escapeHtml(lidVal)}</span>
        <span class="cartrip-stat-sub">${escapeHtml(lidSub)}</span>
      </div>
      <div class="cartrip-stat">
        <span class="cartrip-stat-label">Thermal</span>
        <span class="cartrip-stat-val ${escapeHtml(thermalSeverity)}">${escapeHtml(thermalLabel)}</span>
        <span class="cartrip-stat-sub">${escapeHtml(powerDraw)}</span>
      </div>
      <div class="cartrip-stat">
        <span class="cartrip-stat-label">Display</span>
        <span class="cartrip-stat-val">${escapeHtml(screenVal)}</span>
        <span class="cartrip-stat-sub">${escapeHtml(screenSub)}</span>
      </div>
    </div>

    <div class="cartrip-guards">
      <div class="cartrip-guard-row">
        <div>
          <div class="cartrip-guard-label">Auto-off timer</div>
          <div class="cartrip-guard-hint">Restores normal sleep automatically</div>
        </div>
        <div class="cartrip-chips">
          ${CARTRIP_DURATION_CHOICES.map(
            (h) => `<button class="cartrip-chip ${ct.selectedHours === h ? 'selected' : ''}" type="button" data-ct-hours="${h}">${h}h</button>`,
          ).join('')}
        </div>
      </div>

      <div class="cartrip-guard-row">
        <div>
          <div class="cartrip-guard-label">Unplugged battery floor</div>
          <div class="cartrip-guard-hint">Reverts sleep if unplugged &amp; low</div>
        </div>
        <div class="cartrip-chips">
          ${CARTRIP_FLOOR_CHOICES.map(
            (f) => `<button class="cartrip-chip ${ct.selectedFloor === f ? 'selected' : ''}" type="button" data-ct-floor="${f}">${f}%</button>`,
          ).join('')}
        </div>
      </div>

      <label class="cartrip-check">
        <input type="checkbox" id="carTripDisplayOffCheck" ${ct.sleepDisplayOnLidClose ? 'checked' : ''}>
        <span>Automatically power down internal screen when lid shuts</span>
      </label>
    </div>

    <div class="cartrip-note">Leave the Mac flat and uncovered (not zipped in a sleeve). Thermal guard automatically restores normal sleep if the Mac gets warm.</div>
  `;
}

async function refreshCarTrip({ silent = true } = {}) {
  try {
    const data = await api.getCarTrip();
    state.carTrip.status = data;
    if (Number.isFinite(data.durationHours)) state.carTrip.selectedHours = data.durationHours;
    if (Number.isFinite(data.batteryFloor)) state.carTrip.selectedFloor = data.batteryFloor;
    if (typeof data.sleepDisplayOnLidClose === 'boolean') {
      state.carTrip.sleepDisplayOnLidClose = data.sleepDisplayOnLidClose;
    }
    if (!silent) state.carTrip.errorMsg = '';
    renderCarTripSummaryUi();
    if (!el.carTripSheet.classList.contains('hidden')) renderCarTripSheet();
  } catch (err) {
    if (!silent && err.status !== 401) {
      state.carTrip.errorMsg = err.message || 'Could not reach Mac.';
      renderCarTripSheet();
    }
  }
}

async function handleCarTripAction(action, targetBtn) {
  if (action === 'copy-install') {
    const cmd = state.carTrip.status?.installCommand || '';
    if (cmd) {
      try {
        await navigator.clipboard.writeText(cmd);
        if (targetBtn) {
          targetBtn.textContent = 'Copied';
          setTimeout(() => {
            targetBtn.textContent = 'Copy';
          }, 1500);
        }
      } catch {
        // Ignore
      }
    }
    return;
  }

  if (action === 'refresh') {
    state.carTrip.errorMsg = '';
    await refreshCarTrip({ silent: false });
    return;
  }

  state.carTrip.busy = true;
  state.carTrip.errorMsg = '';
  renderCarTripSheet();
  try {
    if (action === 'enable') {
      state.carTrip.status = await api.enableCarTrip({
        durationHours: state.carTrip.selectedHours,
        batteryFloor: state.carTrip.selectedFloor,
        sleepDisplayOnLidClose: state.carTrip.sleepDisplayOnLidClose,
      });
    } else if (action === 'disable') {
      state.carTrip.status = await api.disableCarTrip();
    } else if (action === 'sleep-display') {
      await api.sleepDisplay();
      await refreshCarTrip({ silent: true });
    }
  } catch (err) {
    state.carTrip.errorMsg = err.message || 'Action failed.';
  } finally {
    state.carTrip.busy = false;
    renderCarTripSummaryUi();
    renderCarTripSheet();
  }
}

function openCarTripSheet() {
  state.carTrip.errorMsg = '';
  openSheet(el.carTripSheet);
  renderCarTripSheet();
  refreshCarTrip({ silent: false });
}

function startCarTripPolling() {
  if (state.carTrip.pollTimer) return;
  state.carTrip.pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && !state.offline) {
      refreshCarTrip({ silent: true });
    }
  }, 15000);
}

/* ---------- Devices & QR Pairing ---------- */

async function openPairSheet() {
  openSheet(el.pairSheet);
  await Promise.all([loadFreshQrCode(), loadDevicesList()]);
}

function updatePairCountdown() {
  const remainingSec = Math.max(0, Math.floor((state.pairExpiresAtMs - Date.now()) / 1000));
  if (remainingSec <= 0) {
    el.pairCountdown.textContent = 'Expired — tap Fresh QR';
    if (state.pairCountdownTimer) {
      clearInterval(state.pairCountdownTimer);
      state.pairCountdownTimer = null;
    }
    return;
  }
  const mins = Math.floor(remainingSec / 60);
  const secs = String(remainingSec % 60).padStart(2, '0');
  el.pairCountdown.textContent = `Expires in ${mins}:${secs}`;
}

async function loadFreshQrCode() {
  el.pairQrStage.innerHTML = '<div class="pair-loading">Generating one-time QR code…</div>';
  el.pairCountdown.textContent = '';
  el.pairNotice.classList.add('hidden');
  if (state.pairCountdownTimer) {
    clearInterval(state.pairCountdownTimer);
    state.pairCountdownTimer = null;
  }

  try {
    const data = await api.createPairQr();
    el.pairQrStage.innerHTML = data.svg;
    state.pairExpiresAtMs = Date.parse(data.expiresAt);
    updatePairCountdown();
    state.pairCountdownTimer = setInterval(updatePairCountdown, 1000);
    if (!data.hasPublicUrl) {
      el.pairNotice.textContent = 'Cloudflare Tunnel URL is not configured yet, so this QR points to localhost.';
      el.pairNotice.classList.remove('hidden');
    }
  } catch (err) {
    el.pairQrStage.innerHTML = `<div class="pair-loading">${escapeHtml(err.message || 'Could not create QR code')}</div>`;
  }
}

async function loadDevicesList() {
  try {
    const data = await api.getDevices();
    const devices = Array.isArray(data.devices) ? data.devices : [];
    if (!devices.length) {
      el.devicesList.innerHTML = '<div class="desk-empty">No paired devices yet.</div>';
      return;
    }
    el.devicesList.innerHTML = devices
      .map((d) => {
        const isCurrent = data.currentDeviceId && data.currentDeviceId === d.id;
        return `
          <div class="device-row">
            <div>
              <div class="device-name">${escapeHtml(d.name)}${isCurrent ? ' (this device)' : ''}</div>
              <div class="device-meta">Active ${escapeHtml(formatRelativeTime(d.lastSeenAt || d.createdAt) || 'recently')}</div>
            </div>
            <button class="btn-revoke" type="button" data-revoke-device="${escapeHtml(d.id)}">Revoke</button>
          </div>
        `;
      })
      .join('');
  } catch {
    el.devicesList.innerHTML = '<div class="desk-empty">Could not load devices.</div>';
  }
}

/* ---------- Swipe-Left-to-Archive, Undo Toast & Archived Rooms Sheet ---------- */

function closeOpenSwipeRow(exceptRow = null) {
  const rows = el.deskScroll ? Array.from(el.deskScroll.querySelectorAll('.swipe-row.is-open')) : [];
  for (const r of rows) {
    if (r === exceptRow) continue;
    r.classList.remove('is-open', 'commit-ready', 'swiping');
    const card = r.querySelector('.room-card');
    if (card) card.style.transform = '';
    const tray = r.querySelector('.swipe-tray');
    if (tray) tray.setAttribute('aria-hidden', 'true');
    const btn = r.querySelector('.swipe-archive-btn');
    if (btn) btn.setAttribute('tabindex', '-1');
  }
  if (!exceptRow) {
    state.openSwipeRow = null;
    state.openSwipeKey = null;
  }
}

function hideUndoToast() {
  if (state.undoToastTimer) {
    clearTimeout(state.undoToastTimer);
    state.undoToastTimer = null;
  }
  state.lastArchived = null;
  el.undoToast.classList.add('hidden');
}

function showUndoToast(entry, { errorMessage = '' } = {}) {
  if (state.undoToastTimer) {
    clearTimeout(state.undoToastTimer);
    state.undoToastTimer = null;
  }
  if (errorMessage) {
    state.lastArchived = null;
    el.undoToastText.textContent = errorMessage;
    el.undoToastBtn.classList.add('hidden');
    el.undoToast.classList.remove('hidden');
    state.undoToastTimer = setTimeout(() => hideUndoToast(), 4000);
    return;
  }
  state.lastArchived = entry;
  const cleanTitle = String(entry?.title || 'room').trim();
  const shortTitle = cleanTitle.length > 34 ? `${cleanTitle.slice(0, 33)}…` : cleanTitle;
  el.undoToastText.textContent = `Archived “${shortTitle}”`;
  el.undoToastBtn.classList.remove('hidden');
  el.undoToastBtn.disabled = false;
  el.undoToastBtn.textContent = 'Undo';
  el.undoToast.classList.remove('hidden');
  state.undoToastTimer = setTimeout(() => hideUndoToast(), 5500);
}

async function archiveRoom({ engine, id, title = '', cwd = '', rowEl = null } = {}) {
  if (!engine || !id) return;
  const key = `${engine}:${id}`;
  if (state.pendingArchiveKeys.has(key)) return;
  if (rowEl && (rowEl.classList.contains('archiving') || rowEl.classList.contains('archiving-out'))) return;

  state.pendingArchiveKeys.add(key);
  if (state.openSwipeKey === key) {
    state.openSwipeRow = null;
    state.openSwipeKey = null;
  }

  const sessionObj = state.sessions.find((s) => s.engine === engine && s.id === id) || null;
  const activeObj = state.activeSessions.find((s) => s.engine === engine && s.id === id) || null;
  const resolvedTitle = title || sessionObj?.title || activeObj?.title || 'Untitled room';
  const resolvedCwd = cwd || sessionObj?.cwd || activeObj?.cwd || '';

  // Smooth tactile slide-out + height collapse before DOM re-render
  if (rowEl) {
    const card = rowEl.querySelector('.room-card');
    rowEl.classList.remove('swiping', 'is-open', 'commit-ready');
    rowEl.classList.add('archiving');
    rowEl.style.maxHeight = `${rowEl.offsetHeight}px`;
    if (card) card.style.transform = 'translate3d(-100%, 0, 0)';
    requestAnimationFrame(() => {
      setTimeout(() => {
        rowEl.classList.add('archiving-out');
      }, 90);
    });
  }

  // Optimistically remove from Desk lists (non-destructive: never kills any active Mac process)
  state.sessions = state.sessions.filter((s) => !(s.engine === engine && s.id === id));
  state.activeSessions = state.activeSessions.filter((s) => !(s.engine === engine && s.id === id));
  state.archivedCount = Math.max(0, Number(state.archivedCount) || 0) + 1;
  renderDeskHeaderAndControls();

  if (isSameSession(state.currentSession, { engine, id })) {
    state.navigation++;
    prepareForRoomSwitch();
    clearLastOpenedSession();
    closeStream();
    state.currentSession = null;
    state.forkingFromSession = null;
    state.activeRunId = null;
    state.queuedItems = [];
    state.messages = [];
    renderRoomBarAndTicker();
    renderMessages({ stickToBottom: true });
    loadDraftForCurrentRoom(drafts.newKey(state.folder?.path));
  } else {
    renderRoomBarAndTicker();
  }

  showUndoToast({
    engine,
    id,
    title: resolvedTitle,
    cwd: resolvedCwd,
    sessionObj,
    activeObj,
  });

  setTimeout(() => {
    renderDesk();
  }, rowEl ? 260 : 0);

  try {
    const res = await api.archiveSession(engine, id, {
      title: resolvedTitle,
      cwd: resolvedCwd,
    });
    if (Number.isFinite(res?.archivedCount)) {
      state.archivedCount = res.archivedCount;
      renderDeskHeaderAndControls();
    }
  } catch (err) {
    // Rollback on failure
    if (sessionObj && !state.sessions.some((s) => s.engine === engine && s.id === id)) {
      state.sessions.unshift(sessionObj);
    }
    if (activeObj && !state.activeSessions.some((s) => s.engine === engine && s.id === id)) {
      state.activeSessions.unshift(activeObj);
    }
    state.archivedCount = Math.max(0, (Number(state.archivedCount) || 1) - 1);
    renderDesk();
    renderRoomBarAndTicker();
    if (err?.status !== 401) {
      showUndoToast(null, { errorMessage: 'Could not archive — Mac offline' });
    }
  } finally {
    state.pendingArchiveKeys.delete(key);
  }
}

async function restoreArchivedRoom(engine, id, { optimisticSession = null, optimisticActive = null } = {}) {
  if (!engine || !id) return;
  const key = `${engine}:${id}`;
  state.pendingArchiveKeys.delete(key);

  if (optimisticSession && !state.sessions.some((s) => s.engine === engine && s.id === id)) {
    state.sessions.unshift(optimisticSession);
  }
  if (optimisticActive && !state.activeSessions.some((s) => s.engine === engine && s.id === id)) {
    state.activeSessions.unshift(optimisticActive);
  }
  state.archivedRooms = state.archivedRooms.filter((r) => !(r.engine === engine && r.id === id));
  state.archivedCount = Math.max(0, (Number(state.archivedCount) || 1) - 1);
  renderDesk();
  renderRoomBarAndTicker();
  if (!el.archivedSheet.classList.contains('hidden')) renderArchivedSheet();

  try {
    const res = await api.unarchiveSession(engine, id);
    if (Number.isFinite(res?.archivedCount)) {
      state.archivedCount = res.archivedCount;
      renderDeskHeaderAndControls();
    }
    await refreshSessions({ silent: true });
    if (!el.archivedSheet.classList.contains('hidden')) {
      await loadArchivedRooms();
    }
  } catch (err) {
    if (err?.status !== 401) {
      showUndoToast(null, { errorMessage: 'Could not restore — Mac offline' });
      await refreshSessions({ silent: true });
    }
  }
}

async function undoLastArchive() {
  const item = state.lastArchived;
  if (!item) return;
  hideUndoToast();
  await restoreArchivedRoom(item.engine, item.id, {
    optimisticSession: item.sessionObj,
    optimisticActive: item.activeObj,
  });
}

function renderArchivedSheet() {
  const list = Array.isArray(state.archivedRooms) ? state.archivedRooms : [];
  if (!list.length) {
    el.archivedList.innerHTML = '<div class="desk-empty">No archived rooms.</div>';
    return;
  }
  el.archivedList.innerHTML = list
    .map((item) => {
      const repo = item.cwd ? folderShortNameFromPath(item.cwd) : '';
      const rel = formatRelativeTime(item.archivedAt);
      return `
        <div class="archived-row">
          <div class="archived-row-info">
            <div class="archived-row-title">${escapeHtml(item.title || `Session ${item.id.slice(0, 8)}`)}</div>
            <div class="archived-row-meta">
              <span class="tag">${escapeHtml(shortEngineLabel(item.engine))}</span>
              ${repo ? `<span class="tag repo">${escapeHtml(repo)}</span>` : ''}
              ${rel ? `<span>Archived ${escapeHtml(rel)}</span>` : ''}
            </div>
          </div>
          <button class="btn-restore" type="button" data-restore-engine="${escapeHtml(item.engine)}" data-restore-id="${escapeHtml(item.id)}">Restore</button>
        </div>
      `;
    })
    .join('');
}

async function loadArchivedRooms() {
  try {
    const data = await api.getArchives();
    state.archivedRooms = Array.isArray(data.archived) ? data.archived : [];
    state.archivedCount = Number.isFinite(data.count) ? data.count : state.archivedRooms.length;
    renderDeskHeaderAndControls();
    renderArchivedSheet();
  } catch {
    el.archivedList.innerHTML = '<div class="desk-empty">Could not load archived rooms.</div>';
  }
}

async function openArchivedSheet() {
  closeOpenSwipeRow();
  hideUndoToast();
  el.archivedList.innerHTML = '<div class="desk-empty">Loading archived rooms…</div>';
  openSheet(el.archivedSheet);
  await loadArchivedRooms();
}

function initDeskSwipeGestures() {
  const container = el.deskScroll;
  if (!container) return;

  container.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    if (ev.target.closest('[data-archive-action]') || ev.target.closest('[data-quick-archive]')) return;

    const row = ev.target.closest('.swipe-row');
    if (!row || row.classList.contains('archiving') || row.classList.contains('archiving-out')) {
      closeOpenSwipeRow();
      return;
    }

    // Never fight iOS Safari's left-edge swipe back gesture
    if (ev.clientX < 18) return;

    if (state.openSwipeRow && state.openSwipeRow !== row) {
      closeOpenSwipeRow(row);
    }

    const card = row.querySelector('.room-card');
    if (!card) return;
    const isOpen = row.classList.contains('is-open');

    activeSwipe = {
      pointerId: ev.pointerId,
      row,
      card,
      startX: ev.clientX,
      startY: ev.clientY,
      lastX: ev.clientX,
      lastTime: performance.now(),
      velocityX: 0,
      baseOffset: isOpen ? -SWIPE_ACTION_WIDTH : 0,
      offset: isOpen ? -SWIPE_ACTION_WIDTH : 0,
      cardWidth: Math.max(240, row.offsetWidth || 340),
      commitThreshold: Math.max(138, Math.min((row.offsetWidth || 340) * 0.45, 178)),
      locked: null,
    };
  });

  window.addEventListener('pointermove', (ev) => {
    if (!activeSwipe || ev.pointerId !== activeSwipe.pointerId) return;
    const dx = ev.clientX - activeSwipe.startX;
    const dy = ev.clientY - activeSwipe.startY;

    if (activeSwipe.locked === null) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        activeSwipe.locked = 'y';
        return;
      }
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        if (activeSwipe.baseOffset === 0 && dx > 0) {
          activeSwipe.locked = 'y';
          return;
        }
        activeSwipe.locked = 'x';
        closeOpenSwipeRow(activeSwipe.row);
        activeSwipe.row.classList.add('swiping');
      } else {
        return;
      }
    }

    if (activeSwipe.locked !== 'x') return;

    const now = performance.now();
    const dt = Math.max(1, now - activeSwipe.lastTime);
    const instantV = (ev.clientX - activeSwipe.lastX) / dt;
    activeSwipe.velocityX = activeSwipe.velocityX * 0.4 + instantV * 0.6;
    activeSwipe.lastX = ev.clientX;
    activeSwipe.lastTime = now;

    const nextOffset = Math.max(-activeSwipe.cardWidth, Math.min(0, activeSwipe.baseOffset + dx));
    activeSwipe.offset = nextOffset;
    activeSwipe.card.style.transform = `translate3d(${nextOffset}px, 0, 0)`;
    activeSwipe.row.classList.toggle('commit-ready', nextOffset <= -activeSwipe.commitThreshold);
  });

  // Prevent vertical scroll takeover on iOS Safari ONLY after horizontal drag lock wins
  container.addEventListener(
    'touchmove',
    (ev) => {
      if (activeSwipe && activeSwipe.locked === 'x') {
        ev.preventDefault();
      }
    },
    { passive: false },
  );

  function finishSwipe(ev, cancelled) {
    if (!activeSwipe || ev.pointerId !== activeSwipe.pointerId) return;
    const s = activeSwipe;
    activeSwipe = null;
    s.row.classList.remove('swiping');

    if (s.locked !== 'x') {
      if (pendingDeskRerender) {
        pendingDeskRerender = false;
        renderDesk();
      }
      return;
    }

    state.suppressNextDeskClickUntil = Date.now() + 360;

    if (cancelled) {
      s.row.classList.remove('commit-ready');
      if (s.baseOffset < 0) {
        s.row.classList.add('is-open');
        s.card.style.transform = `translate3d(-${SWIPE_ACTION_WIDTH}px, 0, 0)`;
        state.openSwipeRow = s.row;
        state.openSwipeKey = `${s.row.dataset.sessionEngine}:${s.row.dataset.sessionId}`;
      } else {
        s.row.classList.remove('is-open');
        s.card.style.transform = '';
      }
      if (pendingDeskRerender) {
        pendingDeskRerender = false;
        renderDesk();
      }
      return;
    }

    const shouldCommit =
      s.offset <= -s.commitThreshold || (s.velocityX < -0.75 && s.offset < -108);
    if (shouldCommit) {
      pendingDeskRerender = false;
      archiveRoom({
        engine: s.row.dataset.sessionEngine,
        id: s.row.dataset.sessionId,
        title: s.row.dataset.sessionTitle || '',
        cwd: s.row.dataset.sessionCwd || '',
        rowEl: s.row,
      });
      return;
    }

    const shouldOpen = s.offset <= -46 && s.velocityX < 0.35;
    s.row.classList.remove('commit-ready');
    const tray = s.row.querySelector('.swipe-tray');
    const btn = s.row.querySelector('.swipe-archive-btn');
    if (shouldOpen) {
      s.row.classList.add('is-open');
      s.card.style.transform = `translate3d(-${SWIPE_ACTION_WIDTH}px, 0, 0)`;
      if (tray) tray.setAttribute('aria-hidden', 'false');
      if (btn) btn.setAttribute('tabindex', '0');
      state.openSwipeRow = s.row;
      state.openSwipeKey = `${s.row.dataset.sessionEngine}:${s.row.dataset.sessionId}`;
    } else {
      s.row.classList.remove('is-open');
      s.card.style.transform = '';
      if (tray) tray.setAttribute('aria-hidden', 'true');
      if (btn) btn.setAttribute('tabindex', '-1');
      if (state.openSwipeRow === s.row) {
        state.openSwipeRow = null;
        state.openSwipeKey = null;
      }
    }

    if (pendingDeskRerender) {
      pendingDeskRerender = false;
      renderDesk();
    }
  }

  window.addEventListener('pointerup', (ev) => finishSwipe(ev, false));
  window.addEventListener('pointercancel', (ev) => finishSwipe(ev, true));
}

/* ---------- Bootstrap & Event Wiring ---------- */

async function bootstrap() {
  if (state.bootstrapping) return;
  state.bootstrapping = true;
  try {
    // Snapshot the room and plane together. A New spell tap while the Desk
    // is loading must never make an older room look like today's choice.
    const [, askedEngine, askedId] = /^\/room\/([a-z]+)\/([\w-]+)$/.exec(location.pathname) || [];
    const lastSession = askedId ? { engine: askedEngine, id: askedId } : readLastOpenedSession();
    const lastPlane = askedId ? 'room' : readLastPlane();
    const data = await api.bootstrap();
    el.lockedView.classList.add('hidden');
    el.studioShell.classList.remove('hidden');

    state.presets = data.presets || {};
    state.folders = Array.isArray(data.folders) ? data.folders : [];
    state.engines = Array.isArray(data.engines) ? data.engines : [];
    state.auth = data.auth || { isLocal: false, device: null };
    historyOfUse.start();
    if (Number.isFinite(data.archivedCount)) state.archivedCount = data.archivedCount;
    mergeDrafts(data);
    wand.refresh();

    const serverPrefs = data.prefs && typeof data.prefs === 'object' ? data.prefs : {};
    state.prefs = {
      lastFolder: serverPrefs.lastFolder || readLocalLastFolder() || null,
      mode: serverPrefs.mode || 'think',
      engine: serverPrefs.engine || null,
      model: serverPrefs.model || null,
      effort: serverPrefs.effort || null,
      rawOptions: {
        includeContext: Boolean(serverPrefs.rawOptions?.includeContext),
        parallel: Boolean(serverPrefs.rawOptions?.parallel),
      },
    };

    if (askedId) history.replaceState(null, '', '/');
    initializeComposer();
    await refreshSessions();
    if (!state.navigation && composerEmpty()) {
      if (lastPlane === 'room' && lastSession?.draftKey && drafts.has(lastSession.draftKey)) {
        openUnsentDraft(lastSession.draftKey);
      } else if (lastSession?.id && lastPlane !== 'desk' && (lastPlane === 'room' ||
        [...state.sessions, ...state.activeSessions].some(s => isSameSession(s, lastSession)) ||
        drafts.has(drafts.sessionKey(lastSession.engine, lastSession.id)))) {
        const restoring = openRoom(lastSession.engine, lastSession.id, { targetCwd: lastSession.cwd || '' });
        const navigation = state.navigation;
        if (!await restoring && state.navigation === navigation) setPlane('desk');
      } else {
        setPlane('desk');
      }
    }

    renderDesk();
    renderRoomBarAndTicker();
    refreshCarTrip({ silent: true });
    startLivePolling();
    startCarTripPolling();
  } catch (err) {
    if (err.status === 401) {
      showLockedView();
    } else {
      el.studioShell.classList.remove('hidden');
      setOffline(true, 'Waiting for your Mac to come online…');
    }
  } finally {
    state.bootstrapping = false;
  }
}

function wireEvents() {
  el.lockedRetryBtn.addEventListener('click', () => bootstrap());
  el.offlineRetryBtn.addEventListener('click', () => checkConnectionAndResume());

  // Desk header & controls
  el.deskCarTripBtn.addEventListener('click', openCarTripSheet);
  el.quickNewRoomBtn?.addEventListener('click', () => startFreshRoom('think'));
  el.deskDevicesBtn.addEventListener('click', openPairSheet);
  el.deskArchivedBtn.addEventListener('click', openArchivedSheet);
  el.undoToastBtn.addEventListener('click', undoLastArchive);

  el.archivedList.addEventListener('click', async (ev) => {
    const restoreBtn = ev.target.closest('[data-restore-id]');
    if (!restoreBtn) return;
    restoreBtn.disabled = true;
    restoreBtn.textContent = 'Restoring…';
    await restoreArchivedRoom(restoreBtn.dataset.restoreEngine, restoreBtn.dataset.restoreId);
  });

  initDeskSwipeGestures();

  // Delegated clicks & keyboard activation on Desk cards (Live Now, Unsent Drafts, Recent Rooms)
  el.deskScroll.addEventListener('click', async (ev) => {
    const renameQuickBtn = ev.target.closest('[data-quick-rename]');
    if (renameQuickBtn) {
      ev.stopPropagation();
      const row = renameQuickBtn.closest('.swipe-row');
      if (row) {
        openRenameSheet({
          engine: row.dataset.sessionEngine,
          id: row.dataset.sessionId,
          title: row.dataset.sessionTitle || '',
          cwd: row.dataset.sessionCwd || '',
          isCurrentRoom: Boolean(
            state.currentSession &&
              state.currentSession.engine === row.dataset.sessionEngine &&
              state.currentSession.id === row.dataset.sessionId,
          ),
        });
      }
      return;
    }

    const archiveActionBtn = ev.target.closest('[data-archive-action], [data-quick-archive]');
    if (archiveActionBtn) {
      ev.stopPropagation();
      const row = archiveActionBtn.closest('.swipe-row');
      if (row) {
        archiveRoom({
          engine: row.dataset.sessionEngine,
          id: row.dataset.sessionId,
          title: row.dataset.sessionTitle || '',
          cwd: row.dataset.sessionCwd || '',
          rowEl: row,
        });
      }
      return;
    }

    if (Date.now() < state.suppressNextDeskClickUntil) return;

    const older = ev.target.closest('[data-older-rooms]');
    if (older) {
      older.disabled = true;
      older.textContent = 'Getting older rooms…';
      state.deskRooms = DESK_ROOMS.at(-1);
      await refreshSessions({ skipOpenLive: true });
      return;
    }

    const draftCard = ev.target.closest('[data-draft-key]');
    if (draftCard) {
      closeOpenSwipeRow();
      await resumeDraft(draftCard.dataset.draftKey, Number(draftCard.dataset.revision));
      return;
    }

    const roomCard = ev.target.closest('[data-open-room]');
    if (roomCard) {
      const parentRow = roomCard.closest('.swipe-row');
      if (parentRow && parentRow.classList.contains('is-open')) {
        closeOpenSwipeRow();
        return;
      }
      closeOpenSwipeRow();
      openRoom(roomCard.dataset.sessionEngine, roomCard.dataset.sessionId, {
        targetCwd: roomCard.dataset.sessionCwd || '',
        fork: roomCard.dataset.openRoom === 'fork',
        switchPlane: true,
      });
    }
  });

  el.deskScroll.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const roomCard = ev.target.closest('.room-card[data-open-room]');
    if (!roomCard || ev.target !== roomCard) return;
    ev.preventDefault();
    roomCard.click();
  });

  // Room Bar & Quiet Background Ticker
  el.backToDeskBtn.addEventListener('click', () => {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    setPlane('desk');
  });

  el.desktopNewRoomBtn.addEventListener('click', () => startFreshRoom(null));
  el.roomInspectorBtn.addEventListener('click', () => {
    if (state.currentSession?.id) {
      openRenameSheet({
        engine: state.currentSession.engine,
        id: state.currentSession.id,
        title: resolveCurrentRoomTitle(),
        cwd: state.currentSession.cwd || state.folder?.path || '',
        subtitle: el.roomPillText.textContent || '',
        isCurrentRoom: true,
      });
    } else if (!state.messages.length && !state.activeRunId) {
      openInspectorSheet();
    }
  });

  el.renameInput.addEventListener('input', syncRenameSheetButtons);
  el.renameClearBtn.addEventListener('click', () => {
    el.renameInput.value = '';
    syncRenameSheetButtons();
    el.renameInput.focus();
  });
  el.renameForm.addEventListener('submit', submitRenameForm);
  el.renameArchiveBtn.addEventListener('click', () => {
    const target = state.renameTarget;
    if (!target) return;
    closeSheet(el.renameSheet);
    archiveRoom({
      engine: target.engine,
      id: target.id,
      title: target.title || '',
      cwd: target.cwd || '',
    });
    if (target.isCurrentRoom) {
      setPlane('desk');
    }
  });

  // Raw controls
  el.rawIncludeContext.addEventListener('change', () => {
    state.rawOptions.includeContext = el.rawIncludeContext.checked;
    persistFolderPrefs();
  });
  el.rawParallel.addEventListener('change', () => {
    state.rawOptions.parallel = el.rawParallel.checked;
    persistFolderPrefs();
  });

  wirePictures();

  // Code block Copy
  el.messagesContainer.addEventListener('click', async (ev) => {
    const copyBtn = ev.target.closest('[data-copy-code]');
    if (!copyBtn) return;
    const pre = copyBtn.closest('.code-block')?.querySelector('pre');
    if (!pre) return;
    try {
      await navigator.clipboard.writeText(pre.textContent || '');
      copyBtn.textContent = 'Copied';
      setTimeout(() => {
        copyBtn.textContent = 'Copy';
      }, 1500);
    } catch {
      // Ignore
    }
  });

  // Inspector Sheet events
  el.inspectorChangeFolderBtn.addEventListener('click', () => {
    closeSheet(el.inspectorSheet);
    openFolderSheet('inspector');
  });

  for (const btn of el.inspectorModeBtns) {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  }

  el.inspectorSheet.addEventListener('click', async (ev) => {
    const engBtn = ev.target.closest('[data-pick-engine]');
    if (engBtn) {
      const picked = engBtn.dataset.pickEngine;
      if (picked === 'raw') {
        state.mode = state.mode === 'raw' ? 'think' : 'raw';
        syncEngineSelectionForMode(state.mode === 'raw' ? 'raw' : null, null, null);
      } else {
        if (state.mode === 'raw') {
          state.mode = 'think';
        }
        syncEngineSelectionForMode(picked, null, null);
      }
      renderDeskHeaderAndControls();
      renderRoomBarAndTicker();
      renderInspectorSheet();
      if (!state.messages.length) renderMessages();
      await persistFolderPrefs();
      return;
    }

    const modBtn = ev.target.closest('[data-pick-model]');
    if (modBtn) {
      syncEngineSelectionForMode(state.engineId, modBtn.dataset.pickModel, null);
      renderRoomBarAndTicker();
      renderInspectorSheet();
      if (!state.messages.length) renderMessages();
      await persistGlobalPrefs();
      return;
    }

    const efBtn = ev.target.closest('[data-pick-effort]');
    if (efBtn) {
      state.effort = efBtn.dataset.pickEffort;
      renderInspectorSheet();
      await persistFolderPrefs();
    }
  });

  el.inspectorCarTripBtn.addEventListener('click', () => {
    closeSheet(el.inspectorSheet);
    openCarTripSheet();
  });

  el.inspectorPairBtn.addEventListener('click', () => {
    closeSheet(el.inspectorSheet);
    openPairSheet();
  });

  // Folder Sheet events
  el.folderSearchInput.addEventListener('input', () => renderFolderOptions(el.folderSearchInput.value));
  el.folderOptionsList.addEventListener('click', async (ev) => {
    const opt = ev.target.closest('.folder-option');
    if (!opt) return;
    const folder = state.folders.find((f) => f.name === opt.dataset.folderName);
    if (!folder) return;
    closeSheet(el.folderSheet);
    await pickStartingFolder(folder);
    renderDesk();
  });

  // Car Trip Sheet events
  el.carTripBody.addEventListener('click', (ev) => {
    const actionBtn = ev.target.closest('[data-ct-action]');
    if (actionBtn) {
      handleCarTripAction(actionBtn.dataset.ctAction, actionBtn);
      return;
    }
    const hoursBtn = ev.target.closest('[data-ct-hours]');
    if (hoursBtn) {
      state.carTrip.selectedHours = Number(hoursBtn.dataset.ctHours);
      renderCarTripSheet();
      return;
    }
    const floorBtn = ev.target.closest('[data-ct-floor]');
    if (floorBtn) {
      state.carTrip.selectedFloor = Number(floorBtn.dataset.ctFloor);
      renderCarTripSheet();
    }
  });

  el.carTripBody.addEventListener('change', (ev) => {
    if (ev.target && ev.target.id === 'carTripDisplayOffCheck') {
      state.carTrip.sleepDisplayOnLidClose = ev.target.checked;
    }
  });

  // Pair & Devices Sheet events
  el.refreshQrBtn.addEventListener('click', loadFreshQrCode);
  el.devicesList.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-revoke-device]');
    if (!btn) return;
    btn.disabled = true;
    try {
      await api.revokeDevice(btn.dataset.revokeDevice);
      await loadDevicesList();
    } catch {
      btn.disabled = false;
    }
  });

  // Stop 2-Step Confirmation Sheet events
  el.stopBtn.addEventListener('click', openStopSheet);
  el.jumpToSpell.addEventListener('click', () => {
    const { turn } = el.jumpToSpell.dataset;
    el.messagesContainer.querySelector('[data-turn="' + turn + '"]')?.scrollIntoView({ block: 'nearest' });
  });
  // Freeze the target at touch-down. The queue can start a different turn
  // between that press and release.
  let pressedOrder;
  el.escapeSpell.addEventListener('pointerdown', () => { pressedOrder = el.escapeSpell.dataset.order; });
  el.escapeSpell.addEventListener('click', event => {
    const key = event.detail && pressedOrder ? pressedOrder : el.escapeSpell.dataset.order;
    pressedOrder = null;
    escapeSpell(key);
  });
  el.stopKeepRunningBtn.addEventListener('click', () => closeSheet(el.stopSheet));
  el.stopConfirmActionBtn.addEventListener('click', handleStopConfirmClick);

  // Sheet backdrop & close buttons
  for (const sheet of [el.inspectorSheet, el.renameSheet, el.folderSheet, el.carTripSheet, el.pairSheet, el.archivedSheet, el.stopSheet]) {
    sheet.addEventListener('click', (ev) => {
      if (ev.target === sheet) closeSheet(sheet);
    });
  }
  document.querySelectorAll('[data-close-sheet]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.closeSheet);
      if (target) closeSheet(target);
    });
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || ev.defaultPrevented || ev.repeat || ev.isComposing) return;
    if (document.querySelector('dialog[open], [popover]')) return;
    if (document.querySelector('.sheet-backdrop:not(.hidden)')) return closeAllSheets();
    if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey || el.liveSpell.hidden || el.escapeSpell.hidden) return;
    if (el.studioShell.classList.contains('hidden') || state.plane !== 'room' && !window.matchMedia('(min-width: 960px)').matches) return;
    if (el.deskPlane.contains(ev.target) || document.fullscreenElement ||
      (!el.composerForm.contains(ev.target) && !document.getSelection().isCollapsed)) return;
    ev.preventDefault();
    escapeSpell(el.escapeSpell.dataset.order);
  });

  // Explicit Desktop Fork controls
  el.forkToThinkBtn.addEventListener('click', () => {
    if (!state.currentSession) return;
    const match =
      state.sessions.find((s) => isSameSession(s, state.currentSession)) ||
      state.activeSessions.find((s) => isSameSession(s, state.currentSession));
    state.forkingFromSession = {
      id: state.currentSession.id,
      engine: state.currentSession.engine,
      title: match?.title || state.currentSession.title || 'Antigravity Desktop',
    };
    loadDraftForCurrentRoom();
    el.promptInput.focus();
  });

  el.cancelForkBtn.addEventListener('click', () => {
    if (voiceController && voiceController.getState() !== 'idle') {
      saveCurrentDraft({ immediate: true });
      state.castAfterVoice = null;
      voiceController.cancel();
      updateVoiceUi('idle');
    } else {
      saveCurrentDraft({ immediate: true });
    }
    state.forkingFromSession = null;
    loadDraftForCurrentRoom();
  });

  // The two main fields and the two on each staged quote, including any
  // quotes added later while the keyboard or microphone is already open.
  el.composerForm.addEventListener('scroll', ({ target: input }) => {
    if (state.programmaticComposerScroll || state.voiceState === 'idle' || wand.activeVoiceEditor?.input !== input) return;
    const dist = input.scrollHeight - input.scrollTop - input.clientHeight;
    if (dist > 30) state.voiceFollowScroll = false;
    else if (dist <= 20) state.voiceFollowScroll = true;
  }, true);
  el.composerForm.addEventListener('paste', ev => {
    if (!ev.clipboardData) return;
    const editor = wand.allInputs.find(item => item.input === ev.target);
    if (!editor) return;
    const files = Array.from(ev.clipboardData.items).filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
    if (files.length > 0) {
      ev.preventDefault();
      uploadAttachmentFiles(files);
    } else if (wand.pasteTangent(editor, ev.clipboardData.getData('text/plain'))) {
      ev.preventDefault();
    }
  });
  el.composerForm.addEventListener('focusin', ev => {
    if (!ev.target.matches('.composer-input')) return;
    setTimeout(syncViewport, 50);
    setTimeout(syncViewport, 250);
  });
  el.composerForm.addEventListener('focusout', ev => {
    // Disposing the old room's deck can blur a field after the new room
    // has been selected. Only save fields that still belong to this draft.
    if (!wand.allInputs.some(editor => editor.input === ev.target)) return;
    saveCurrentDraft({ immediate: true });
    setTimeout(syncViewport, 80);
  });
  // Return still adds a line to a quote reply. Cast sends the entire deck.
  for (const { input } of wand.inputs) {
    input.addEventListener('keydown', ev => {
      const isMobile = window.matchMedia('(max-width: 959px)').matches;
      if (ev.key === 'Enter' && !ev.shiftKey && !isMobile && !ev.isComposing) {
        ev.preventDefault();
        if (ev.isTrusted && !ev.repeat && !el.sendBtn.disabled) tap();
        sendPrompt({ delivery: 'default' });
      }
    });
  }

  el.attachBtn.addEventListener('click', () => el.attachInput.click());
  el.attachInput.addEventListener('change', () => {
    const files = el.attachInput.files;
    if (files && files.length > 0) uploadAttachmentFiles(files);
    el.attachInput.value = '';
  });

  el.attachmentsStrip.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-remove-att]');
    if (!btn) return;
    const key = btn.dataset.removeAtt;
    const idx = state.pendingAttachments.findIndex((a) => a.id === key || a.localId === key);
    if (idx < 0) return;
    const [removed] = state.pendingAttachments.splice(idx, 1);
    uploads.delete(removed.localId);
    if (removed?.previewUrl) {
      try {
        URL.revokeObjectURL(removed.previewUrl);
      } catch {
        // Ignore
      }
    }
    renderAttachmentsStrip();
    updateComposerState();
    saveCurrentDraft({ immediate: true });
  });

  el.composerForm.addEventListener('dragover', (ev) => {
    if (ev.dataTransfer?.types && Array.from(ev.dataTransfer.types).includes('Files')) {
      ev.preventDefault();
      el.composerForm.classList.add('drag-over');
    }
  });
  el.composerForm.addEventListener('dragleave', (ev) => {
    if (!el.composerForm.contains(ev.relatedTarget)) el.composerForm.classList.remove('drag-over');
  });
  el.composerForm.addEventListener('drop', (ev) => {
    el.composerForm.classList.remove('drag-over');
    const files = ev.dataTransfer?.files;
    if (files && files.length > 0) {
      ev.preventDefault();
      uploadAttachmentFiles(files);
    }
  });

  el.composerForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    sendPrompt({ delivery: 'default' });
  });

  el.queueBtn.addEventListener('click', () => sendPrompt({ delivery: 'queue' }));
  el.castRetryBtn.addEventListener('click', () => sendPrompt({ delivery: state.castTrouble?.delivery }));

  el.queueTray.addEventListener('click', async (ev) => {
    const promoteBtn = ev.target.closest('[data-promote-queue]');
    if (promoteBtn && state.activeRunId) {
      promoteBtn.disabled = true;
      const runId = state.activeRunId;
      try {
        const res = await api.promoteQueued(runId, promoteBtn.dataset.promoteQueue);
        if (state.activeRunId !== runId) return;
        if (!res.ok) throw new Error(res.error || 'Couldn’t confirm delivery. Check this room before casting again.');
        if (Array.isArray(res.queue)) state.queuedItems = res.queue;
        updateComposerState();
      } catch (error) {
        if (state.activeRunId !== runId) return;
        promoteBtn.disabled = false;
        showAttachError(error.data?.error || 'Couldn’t confirm delivery. Check this room before casting again.');
      }
      return;
    }

    const removeBtn = ev.target.closest('[data-remove-queue]');
    if (removeBtn && state.activeRunId) {
      const runId = state.activeRunId;
      try {
        const res = await api.removeQueued(runId, removeBtn.dataset.removeQueue);
        if (state.activeRunId !== runId) return;
        if (Array.isArray(res.queue)) state.queuedItems = res.queue;
        updateComposerState();
      } catch {
        // Ignore
      }
    }
  });

  // Crash-proof draft flushes & iOS background/foreground lifecycle recovery
  function markBackgrounded() {
    state.backgroundedAt = Date.now();
    saveCurrentDraft({ immediate: true, useBeacon: true });
  }

  window.addEventListener('pagehide', markBackgrounded);
  window.addEventListener('beforeunload', markBackgrounded);
  window.addEventListener('pageshow', (ev) => {
    if (ev.persisted) {
      checkConnectionAndResume({ reason: 'pageshow', forceReattach: true });
      refreshCarTrip({ silent: true });
    }
  });
  window.addEventListener('focus', () => {
    checkConnectionAndResume({ reason: 'focus', forceReattach: state.backgroundedAt > 0 });
  });
  window.addEventListener('online', () => {
    checkConnectionAndResume({ reason: 'online', forceReattach: true });
  });
  window.addEventListener('offline', () => setOffline(true, 'No internet connection — waiting to reconnect…'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      markBackgrounded();
    } else if (document.visibilityState === 'visible') {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => {});
      }
      checkConnectionAndResume({ reason: 'visibility', forceReattach: true });
      refreshCarTrip({ silent: true });
    }
  });
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

/* ---------- Initialize ---------- */

const syncViewport = installVisualViewportVars();
const tap = installTaps(state, () => voiceController?.isCapturing());

initVoice();
wireEvents();
bootstrap();
