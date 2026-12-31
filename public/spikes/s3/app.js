import {
  SHORT_ENGINE_LABELS,
  clearLastOpenedSession,
  combineVoiceText,
  createDraftManager,
  createThinkApi,
  createVoiceController,
  escapeHtml,
  formatBytesShort,
  formatDuration,
  formatRelativeTime,
  getModeLabel,
  installVisualViewportVars,
  readLastOpenedSession,
  renderMarkdown,
  saveLastOpenedSession,
  shortAuthBadge,
  shortModelLabel,
} from '/spikes/think-client.js';

const LAST_FOLDER_KEY = 'think:lastFolder';
const CARTRIP_DURATION_CHOICES = [2, 6, 12, 24];
const CARTRIP_FLOOR_CHOICES = [20, 25, 35];

/* ---------- Core State ---------- */

const state = {
  plane: 'desk', // 'desk' | 'room' (mobile switcher; desktop >=960px displays both)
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

  engineFilter: '',
  roomSearch: '',
  sessions: [],
  activeSessions: [],
  currentSession: null, // { id, engine, title, cwd, sourceApp, writable }
  messages: [],

  activeRunId: null,
  queuedItems: [],
  streamSource: null,
  lastEventId: 0,
  forkingFromSession: null, // { id, engine, title } ONLY after explicit tap on Fork into Think

  pendingAttachments: [],
  attachErrorTimer: null,
  activeDraftKey: null,

  voiceState: 'idle',
  voicePrefix: '',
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
  deskTitleLiveDot: document.getElementById('deskTitleLiveDot'),
  deskCarTripBtn: document.getElementById('deskCarTripBtn'),
  quickChatBtn: document.getElementById('quickChatBtn'),
  quickCodeBtn: document.getElementById('quickCodeBtn'),
  deskFolderBtn: document.getElementById('deskFolderBtn'),
  deskFolderDot: document.getElementById('deskFolderDot'),
  deskFolderLabel: document.getElementById('deskFolderLabel'),
  liveSection: document.getElementById('liveSection'),
  liveCountBadge: document.getElementById('liveCountBadge'),
  liveCardsList: document.getElementById('liveCardsList'),
  draftsSection: document.getElementById('draftsSection'),
  draftsCountBadge: document.getElementById('draftsCountBadge'),
  draftsCardsList: document.getElementById('draftsCardsList'),
  recentScopeLabel: document.getElementById('recentScopeLabel'),
  deskSearchInput: document.getElementById('deskSearchInput'),
  engineFilterBar: document.getElementById('engineFilterBar'),
  recentRoomsList: document.getElementById('recentRoomsList'),
  deskDevicesBtn: document.getElementById('deskDevicesBtn'),
  deskDevicesLabel: document.getElementById('deskDevicesLabel'),

  // Plane B — Focus Room
  backToDeskBtn: document.getElementById('backToDeskBtn'),
  deskLiveBadge: document.getElementById('deskLiveBadge'),
  desktopNewRoomBtn: document.getElementById('desktopNewRoomBtn'),
  roomInspectorBtn: document.getElementById('roomInspectorBtn'),
  roomPillTitleRow: document.getElementById('roomPillTitleRow'),
  roomPillLiveDot: document.getElementById('roomPillLiveDot'),
  roomPillTitle: document.getElementById('roomPillTitle'),
  roomPillDot: document.getElementById('roomPillDot'),
  roomPillText: document.getElementById('roomPillText'),
  bgTicker: document.getElementById('bgTicker'),
  bgTickerText: document.getElementById('bgTickerText'),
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
  voiceBar: document.getElementById('voiceBar'),
  voiceBarText: document.getElementById('voiceBarText'),
  voiceMeterFill: document.getElementById('voiceMeterFill'),
  voiceCancelBtn: document.getElementById('voiceCancelBtn'),
  composerForm: document.getElementById('composerForm'),
  attachmentsStrip: document.getElementById('attachmentsStrip'),
  attachError: document.getElementById('attachError'),
  promptInput: document.getElementById('promptInput'),
  attachBtn: document.getElementById('attachBtn'),
  attachInput: document.getElementById('attachInput'),
  micBtn: document.getElementById('micBtn'),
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

  stopSheet: document.getElementById('stopSheet'),
  stopKeepRunningBtn: document.getElementById('stopKeepRunningBtn'),
  stopConfirmActionBtn: document.getElementById('stopConfirmActionBtn'),
};

/* ---------- Client & Drafts ---------- */

const drafts = createDraftManager();
let voiceController = null;

const api = createThinkApi({
  onAuthRequired: () => showLockedView(),
  onOnlineChange: (online) => {
    if (online && state.offline) setOffline(false);
  },
});

/* ---------- Helpers ---------- */

function folderDisplayName(folder) {
  if (!folder) return 'All ~/Developer';
  return folder.isRoot ? 'All ~/Developer' : folder.name;
}

function folderShortNameFromPath(cwd) {
  if (!cwd) return 'Developer';
  const match = state.folders.find((f) => f.path === cwd);
  if (match) return match.isRoot ? 'Developer' : match.name;
  const parts = String(cwd).split('/').filter(Boolean);
  return parts[parts.length - 1] || 'Developer';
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
    const modelIdLower = String(chosenModel?.id || '').toLowerCase();
    const inferredEffort =
      efforts.find((ef) => modelIdLower.endsWith(`-${ef}`)) ||
      (efforts.includes('high') ? 'high' : efforts.includes('medium') ? 'medium' : efforts[0]);
    state.effort = efforts.includes(preferredEffort)
      ? preferredEffort
      : efforts.includes(state.effort) && !preferredModelId
        ? state.effort
        : inferredEffort;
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
  state.plane = nextPlane === 'room' ? 'room' : 'desk';
  el.studioShell.dataset.plane = state.plane;
  if (state.plane === 'desk') {
    saveCurrentDraft({ immediate: true });
    renderDesk();
  }
}

/* ---------- Offline & Lock Screen ---------- */

function showLockedView() {
  closeStream();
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
    await checkConnectionAndResume();
  }, 4000);
}

async function checkConnectionAndResume() {
  try {
    await api.health();
    const wasOffline = state.offline;
    setOffline(false);
    api
      .getDrafts()
      .then((d) => {
        if (d?.drafts) {
          drafts.mergeServer(d.drafts);
          renderDesk();
        }
      })
      .catch(() => {});
    if (wasOffline) {
      if (state.activeRunId && !state.streamSource) {
        attachRunStream(state.activeRunId, state.lastEventId);
      } else {
        await refreshSessions({ silent: true });
      }
    }
  } catch {
    setOffline(true);
  }
}

/* ---------- Drafts ---------- */

function getCurrentDraftKey() {
  if (state.currentSession?.engine && state.currentSession?.id) {
    if (isExplicitlyForking()) {
      return drafts.forkKey(state.currentSession.engine, state.currentSession.id);
    }
    return drafts.sessionKey(state.currentSession.engine, state.currentSession.id);
  }
  return drafts.newKey(state.folder?.path || '');
}

function saveCurrentDraft({ immediate = false, useBeacon = false } = {}) {
  const key = state.activeDraftKey || getCurrentDraftKey();
  if (!key) return;
  const had = drafts.has(key);
  drafts.save(
    key,
    {
      text: el.promptInput ? el.promptInput.value : '',
      attachments: state.pendingAttachments,
    },
    { immediate, useBeacon },
  );
  const nowHas = drafts.has(key);
  if (had !== nowHas || nowHas) {
    renderDeskDraftsSection();
    if (had !== nowHas) renderDeskRecentRooms();
  }
}

function clearPendingAttachmentsUi() {
  for (const att of state.pendingAttachments) {
    if (att.previewUrl) {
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

function loadDraftForCurrentRoom() {
  const nextKey = getCurrentDraftKey();
  state.activeDraftKey = nextKey;
  clearPendingAttachmentsUi();
  const saved = drafts.get(nextKey);
  el.promptInput.value = saved?.text || '';
  state.pendingAttachments = Array.isArray(saved?.attachments)
    ? saved.attachments.map((a) => ({ ...a, localId: a.id, uploading: false }))
    : [];
  renderAttachmentsStrip();
  updateComposerState();
  autoResizeTextarea();
  if (el.promptInput.value) {
    scrollComposerToBottom();
  }
}

function prepareForRoomSwitch() {
  if (voiceController && voiceController.getState() !== 'idle') {
    saveCurrentDraft({ immediate: true });
    voiceController.cancel();
    updateVoiceUi('idle');
    return;
  }
  saveCurrentDraft({ immediate: true });
}

/* ---------- Rendering: Plane A (The Desk) ---------- */

function renderDeskHeaderAndControls() {
  const running = getAllRunningSessions();
  el.deskTitleLiveDot.classList.toggle('hidden', running.length === 0);

  const folder = state.folder;
  if (folder) {
    const label = folderDisplayName(folder);
    el.deskFolderLabel.textContent = label;
    el.deskFolderDot.className = `mode-dot ${state.mode}`;
    el.recentScopeLabel.textContent = label;
  }

  const pairLabel = state.auth.isLocal ? 'Pair Phone' : 'Devices';
  el.deskDevicesLabel.textContent = pairLabel;
  el.inspectorPairLabel.textContent = state.auth.isLocal ? 'Pair Phone (QR) & Devices' : 'Paired Devices';
}

function renderDeskLiveSection() {
  const running = getAllRunningSessions();
  el.liveSection.classList.toggle('hidden', running.length === 0);
  el.liveCountBadge.textContent = String(running.length);
  if (running.length === 0) {
    el.liveCardsList.innerHTML = '';
    return;
  }

  el.liveCardsList.innerHTML = running
    .map((s) => {
      const repo = folderShortNameFromPath(s.cwd);
      const isViewing = isSameSession(s, state.currentSession);
      const isDesktop = isDesktopMirrorSession(s);
      const rel = formatRelativeTime(s.updatedAt);
      return `
        <button class="room-card live-card ${isViewing ? 'active' : ''}" type="button" data-open-room="1" data-session-id="${escapeHtml(s.id)}" data-session-engine="${escapeHtml(s.engine)}" data-session-cwd="${escapeHtml(s.cwd || '')}">
          <div class="room-card-top">
            <div class="room-card-title-wrap">
              <span class="live-dot"></span>
              <span class="room-card-title">${escapeHtml(s.title || 'Running session')}</span>
            </div>
            ${rel ? `<span class="room-card-time">${escapeHtml(rel)}</span>` : ''}
          </div>
          <div class="room-card-meta">
            <span class="tag repo">${escapeHtml(repo)}</span>
            <span class="tag">${escapeHtml(shortEngineLabel(s.engine))}</span>
            ${isDesktop ? '<span class="tag desktop">Desktop · Read-only</span>' : ''}
            ${isViewing ? '<span class="tag viewing">Open</span>' : ''}
          </div>
        </button>
      `;
    })
    .join('');
}

function describeDraftEntry(key, rec) {
  const firstLine =
    String(rec?.text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) || '';
  const attCount = Array.isArray(rec?.attachments) ? rec.attachments.length : 0;
  const snippet = firstLine || (attCount > 0 ? `${attCount} attachment${attCount === 1 ? '' : 's'} ready` : '');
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
      attCount,
      rel,
    };
  }

  const folderPath = key.startsWith('new:') ? key.slice(4) : '';
  const matchedFolder = state.folders.find((f) => f.path === folderPath) || null;
  const repo = matchedFolder ? folderDisplayName(matchedFolder) : folderPath && folderPath !== 'default' ? folderShortNameFromPath(folderPath) : 'All ~/Developer';
  return {
    kind: 'new',
    folderPath: matchedFolder?.path || (folderPath !== 'default' ? folderPath : ''),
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
    .filter(([, rec]) => rec && ((rec.text && rec.text.trim()) || (Array.isArray(rec.attachments) && rec.attachments.length > 0)))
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
          ? `data-open-draft-new="1" data-folder-path="${escapeHtml(info.folderPath)}"`
          : `data-open-room="1" data-session-id="${escapeHtml(info.id)}" data-session-engine="${escapeHtml(info.engine)}" data-session-cwd="${escapeHtml(info.cwd)}"`;
      return `
        <button class="room-card draft-card" type="button" ${attrs}>
          <div class="room-card-top">
            <div class="room-card-title-wrap">
              <span class="room-card-title">${escapeHtml(info.title)}</span>
            </div>
            ${info.rel ? `<span class="room-card-time">${escapeHtml(info.rel)}</span>` : ''}
          </div>
          ${info.snippet ? `<div class="draft-snippet">${escapeHtml(info.snippet)}</div>` : ''}
          <div class="room-card-meta">
            <span class="tag draft">${info.kind === 'fork' ? 'Fork draft' : 'Draft'}</span>
            ${info.repo ? `<span class="tag repo">${escapeHtml(info.repo)}</span>` : ''}
            ${info.engine ? `<span class="tag">${escapeHtml(shortEngineLabel(info.engine))}</span>` : ''}
            ${info.attCount > 0 ? `<span class="tag">${info.attCount} file${info.attCount === 1 ? '' : 's'}</span>` : ''}
          </div>
        </button>
      `;
    })
    .join('');
}

function renderEngineFilterBar() {
  const chips = [
    `<button class="filter-chip ${state.engineFilter === '' ? 'active' : ''}" data-engine="" type="button">All</button>`,
    ...state.engines.map(
      (e) =>
        `<button class="filter-chip ${state.engineFilter === e.id ? 'active' : ''}" data-engine="${escapeHtml(e.id)}" type="button">${escapeHtml(SHORT_ENGINE_LABELS[e.id] || e.label || e.id)}</button>`,
    ),
  ];
  el.engineFilterBar.innerHTML = chips.join('');
}

function renderDeskRecentRooms() {
  const showRepoTag = Boolean(state.folder?.isRoot);
  const query = String(state.roomSearch || '').trim().toLowerCase();
  const filtered = query
    ? state.sessions.filter((s) => {
        const title = String(s.title || '').toLowerCase();
        const repo = folderShortNameFromPath(s.cwd).toLowerCase();
        const eng = shortEngineLabel(s.engine).toLowerCase();
        const rawEng = String(s.engine || '').toLowerCase();
        return title.includes(query) || repo.includes(query) || eng.includes(query) || rawEng.includes(query);
      })
    : state.sessions;

  if (!filtered.length) {
    el.recentRoomsList.innerHTML = query
      ? `<div class="desk-empty">No rooms matching “${escapeHtml(state.roomSearch.trim())}”.</div>`
      : `<div class="desk-empty">No rooms in ${escapeHtml(folderDisplayName(state.folder))} yet.</div>`;
    return;
  }

  el.recentRoomsList.innerHTML = filtered
    .map((s) => {
      const isViewing = isSameSession(s, state.currentSession);
      const isDesktop = isDesktopMirrorSession(s);
      const hasDraft = drafts.has(drafts.sessionKey(s.engine, s.id)) || drafts.has(drafts.forkKey(s.engine, s.id));
      const rel = formatRelativeTime(s.updatedAt);
      const repo = s.cwd ? folderShortNameFromPath(s.cwd) : '';
      return `
        <button class="room-card ${isViewing ? 'active' : ''}" type="button" data-open-room="1" data-session-id="${escapeHtml(s.id)}" data-session-engine="${escapeHtml(s.engine)}" data-session-cwd="${escapeHtml(s.cwd || '')}">
          <div class="room-card-top">
            <div class="room-card-title-wrap">
              ${s.running ? '<span class="live-dot"></span>' : ''}
              <span class="room-card-title">${escapeHtml(s.title || 'Untitled room')}</span>
            </div>
            ${rel ? `<span class="room-card-time">${escapeHtml(rel)}</span>` : ''}
          </div>
          <div class="room-card-meta">
            <span class="tag">${escapeHtml(shortEngineLabel(s.engine))}</span>
            ${showRepoTag && repo ? `<span class="tag repo">${escapeHtml(repo)}</span>` : ''}
            ${isDesktop ? '<span class="tag desktop">Desktop</span>' : ''}
            ${s.running ? '<span class="tag live">Live</span>' : ''}
            ${hasDraft ? '<span class="tag draft">Draft</span>' : ''}
          </div>
        </button>
      `;
    })
    .join('');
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

function renderRoomBarAndTicker() {
  document.body.dataset.mode = state.mode;

  // Live count badge on ‹ Desk pill: ONLY count OTHER running rooms
  const otherRunning = getOtherRunningSessions();
  el.deskLiveBadge.classList.toggle('hidden', otherRunning.length === 0);
  el.deskLiveBadge.textContent = String(otherRunning.length);

  // Unified Room Pill: 2 crisp lines when a session is open (Title + Context), 1 clean line when fresh
  const folderShort = state.folder ? (state.folder.isRoot ? 'Developer' : state.folder.name) : 'Developer';
  const eng = getSelectedEngine();
  const model = getSelectedModel(eng);
  const modeLabel = getModeLabel(state.mode, state.presets);
  const shortEng = eng ? shortEngineLabel(eng.id) : '';
  const shortMod = shortModelLabel(model);
  const contextParts =
    state.mode === 'raw'
      ? [folderShort, 'Raw', shortMod]
      : [folderShort, modeLabel, shortEng, shortMod && shortMod !== shortEng ? shortMod : ''];
  el.roomPillText.textContent = contextParts.filter(Boolean).join(' · ');
  el.roomPillDot.className = `mode-dot ${eng && !eng.ok ? 'warn' : state.mode}`;

  const hasSession = Boolean(state.currentSession?.id);
  const thisRoomRunning =
    Boolean(state.activeRunId) ||
    (hasSession && getAllRunningSessions().some((s) => isSameSession(s, state.currentSession)));
  el.roomInspectorBtn.classList.toggle('has-title', hasSession);
  el.roomPillTitleRow.classList.toggle('hidden', !hasSession);
  if (hasSession) {
    const title = resolveCurrentRoomTitle();
    el.roomPillTitle.textContent = title;
    el.roomPillLiveDot.classList.toggle('hidden', !thisRoomRunning);
    el.roomInspectorBtn.title = `${title} · ${el.roomPillText.textContent}`;
  } else {
    el.roomPillTitle.textContent = '';
    el.roomPillLiveDot.classList.add('hidden');
    el.roomInspectorBtn.title = el.roomPillText.textContent;
  }

  // Quiet 32px Background Ticker: unmistakable when a DIFFERENT room is running
  if (otherRunning.length > 0) {
    const top = otherRunning[0];
    const repo = folderShortNameFromPath(top.cwd);
    const extra = otherRunning.length > 1 ? ` (+${otherRunning.length - 1})` : '';
    el.bgTickerText.textContent = `Other room · Running in ${repo}${extra}`;
    el.bgTicker.dataset.sessionId = top.id;
    el.bgTicker.dataset.sessionEngine = top.engine;
    el.bgTicker.dataset.sessionCwd = top.cwd || '';
    el.bgTicker.classList.remove('hidden');
  } else {
    el.bgTicker.classList.add('hidden');
  }

  // Raw API inline controls
  el.rawControls.classList.toggle('hidden', state.mode !== 'raw');
  el.rawIncludeContext.checked = Boolean(state.rawOptions.includeContext);
  el.rawParallel.checked = Boolean(state.rawOptions.parallel);
}

function renderActivityHtml(msg) {
  const hasThinking = Boolean(msg.thinking && msg.thinking.trim());
  const tools = Array.isArray(msg.tools) ? msg.tools : [];
  const isStreaming = msg.status === 'streaming';
  if (!hasThinking && tools.length === 0 && !isStreaming) return '';

  let summaryText = '';
  if (isStreaming) {
    const lastTool = tools[tools.length - 1];
    if (msg.statusText) summaryText = msg.statusText;
    else if (lastTool) summaryText = `Working · ${lastTool.name || lastTool.label || 'tool'}`;
    else if (hasThinking) summaryText = 'Thinking…';
    else summaryText = 'Responding…';
  } else {
    const parts = [];
    if (hasThinking) parts.push('Thinking');
    if (tools.length > 0) parts.push(`${tools.length} tool${tools.length === 1 ? '' : 's'}`);
    summaryText = parts.join(' · ');
  }

  const toolsHtml =
    tools.length > 0
      ? `<div class="tool-pills">${tools
          .map((t) => {
            const suffix = t.state === 'done' ? ' ✓' : t.state === 'error' ? ' !' : '';
            const detail = t.detail ? `: ${escapeHtml(String(t.detail).slice(0, 60))}` : '';
            return `<span class="tool-pill">${escapeHtml(t.name || t.label || 'tool')}${detail}${suffix}</span>`;
          })
          .join('')}</div>`
      : '';

  const thinkingHtml = hasThinking ? `<div class="thinking-text">${escapeHtml(msg.thinking)}</div>` : '';
  if (!toolsHtml && !thinkingHtml) {
    return `<div class="msg-assistant-head"><span class="live-dot"></span><span>${escapeHtml(summaryText)}</span></div>`;
  }

  return `
    <details class="activity-details">
      <summary class="activity-summary">
        ${isStreaming ? '<span class="live-dot"></span>' : ''}
        <span>${escapeHtml(summaryText)}</span>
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
        return `<a class="msg-att-img-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"><img src="${escapeHtml(url)}" alt="${escapeHtml(att.name || 'Photo')}" loading="lazy"></a>`;
      }
      return `<a class="msg-att-file-pill" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"><span>${escapeHtml(att.name || 'File')}</span>${att.size ? `<span class="att-file-size">${escapeHtml(formatBytesShort(att.size))}</span>` : ''}</a>`;
    })
    .filter(Boolean);
  return items.length ? `<div class="msg-attachments">${items.join('')}</div>` : '';
}

function renderMessages({ stickToBottom = false } = {}) {
  const nearBottom =
    el.messagesScroll.scrollHeight - el.messagesScroll.scrollTop - el.messagesScroll.clientHeight < 120;

  if (!state.messages.length) {
    const folderLabel = state.folder
      ? state.folder.isRoot
        ? 'All ~/Developer'
        : `~/Developer/${state.folder.name}`
      : '~/Developer';
    const eng = getSelectedEngine();
    const model = getSelectedModel(eng);
    const heading =
      state.mode === 'build'
        ? `Build in ${state.folder?.isRoot ? 'Developer' : state.folder?.name || 'folder'}`
        : state.mode === 'raw'
          ? 'Direct Raw API'
          : 'Ready to think';
    el.messagesContainer.innerHTML = `
      <div class="empty-stage">
        <div class="empty-badge">
          <span class="mode-dot ${escapeHtml(state.mode)}"></span>
          <span>${escapeHtml(getModeLabel(state.mode, state.presets).toUpperCase())} · ${escapeHtml(folderLabel)}</span>
        </div>
        <h1>${escapeHtml(heading)}</h1>
        <p>${eng ? `${escapeHtml(eng.label || eng.id)}${model ? ` · ${escapeHtml(model.label || model.id)}` : ''}` : ''}</p>
      </div>
    `;
    return;
  }

  el.messagesContainer.innerHTML = state.messages
    .map((msg) => {
      if (msg.role === 'user') {
        const cleanText = String(msg.text || '').replace(/^@\[Quote\]\s*/g, '');
        const badgeHtml = msg.badge ? `<div class="msg-user-badge">${escapeHtml(msg.badge)}</div>` : '';
        const attsHtml = renderMessageAttachmentsHtml(msg.attachments);
        const bubbleHtml = cleanText ? `<div class="msg-user-bubble">${escapeHtml(cleanText)}</div>` : '';
        return `<div class="msg user">${badgeHtml}${attsHtml}${bubbleHtml}</div>`;
      }

      const activity = renderActivityHtml(msg);
      const isStreaming = msg.status === 'streaming';
      const lanes = msg.lanes && Object.keys(msg.lanes).length > 0 ? msg.lanes : null;

      let bodyHtml = '';
      if (lanes) {
        bodyHtml = `<div class="parallel-grid">${Object.entries(lanes)
          .map(
            ([laneName, laneText]) => `
            <div class="parallel-card">
              <div class="parallel-card-head">${escapeHtml(laneName)}</div>
              <div class="msg-assistant-body">${renderMarkdown(laneText)}${isStreaming ? '<span class="streaming-cursor"></span>' : ''}</div>
            </div>`,
          )
          .join('')}</div>`;
      } else if (msg.text) {
        bodyHtml = `<div class="msg-assistant-body">${renderMarkdown(msg.text)}${isStreaming ? '<span class="streaming-cursor"></span>' : ''}</div>`;
      } else if (isStreaming) {
        bodyHtml = `<div class="msg-assistant-body"><span class="streaming-cursor"></span></div>`;
      }

      const stoppedHtml = msg.status === 'stopped' ? `<div class="msg-status-note">Stopped.</div>` : '';
      const errorHtml = msg.error ? `<div class="msg-error-banner">${escapeHtml(msg.error)}</div>` : '';

      return `<div class="msg assistant">${activity}${bodyHtml}${stoppedHtml}${errorHtml}</div>`;
    })
    .join('');

  if (stickToBottom || nearBottom) {
    el.messagesScroll.scrollTop = el.messagesScroll.scrollHeight;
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
      const display = [item.prompt, attLabel].filter(Boolean).join(' ');
      return `
        <div class="queue-chip" data-queue-id="${escapeHtml(item.id)}">
          <div class="queue-chip-body">
            <div class="queue-chip-tag">Queued · after turn</div>
            <div class="queue-chip-text">${escapeHtml(display)}</div>
          </div>
          <div class="queue-chip-actions">
            <button class="queue-promote-btn" type="button" data-promote-queue="${escapeHtml(item.id)}">Send now</button>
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
      ? 'Live · running in Antigravity Desktop'
      : 'Read-only live view · Antigravity Desktop';
    const hasForkDraft = drafts.has(drafts.forkKey(state.currentSession.engine, state.currentSession.id));
    el.readOnlySub.textContent = hasForkDraft
      ? 'Saved fork draft ready — tap Fork into Think to branch.'
      : 'Reply inside Antigravity on your Mac, or fork a branch into Think.';
  }

  el.forkBanner.classList.toggle('hidden', !forking);
  if (forking) {
    const title = state.forkingFromSession?.title || 'Antigravity Desktop';
    el.forkBannerLabel.textContent = `Forking "${title}" · First message starts a new Think room`;
  }

  el.composerForm.classList.toggle('hidden', lockedReadOnly);
  if (lockedReadOnly) {
    el.voiceBar.classList.add('hidden');
    el.queueTray.classList.add('hidden');
  }
}

function updateComposerState() {
  const running = Boolean(state.activeRunId);
  const hasText = Boolean(el.promptInput.value.trim());
  const readyAtts = state.pendingAttachments.filter((a) => !a.uploading && a.id);
  const uploadingAtts = state.pendingAttachments.some((a) => a.uploading);
  const canSend = (hasText || readyAtts.length > 0) && !uploadingAtts;

  el.promptInput.placeholder = running ? 'Steer mid-turn, or tap Queue…' : 'Ask or think through anything…';

  // Fixed non-jumping 42px slots: Send stays anchored far right; Queue stays visible during entire run
  el.sendBtn.disabled = !canSend;
  el.sendBtn.setAttribute('aria-label', running ? 'Send mid-turn' : 'Send message');
  el.sendBtn.title = uploadingAtts ? 'Uploading attachment…' : running ? 'Send at next breakpoint' : 'Send message';

  el.queueBtn.classList.toggle('hidden', !running);
  el.queueBtn.disabled = !canSend;
  el.stopBtn.classList.toggle('hidden', !running);

  if (!running && !el.stopSheet.classList.contains('hidden')) {
    closeSheet(el.stopSheet);
  }

  renderDesktopReadOnlyFooter();
  renderQueueTray();
}

/* ---------- Folder & Mode Operations ---------- */

async function persistFolderPrefs() {
  if (!state.folder) return;
  try {
    const res = await api.saveFolderPrefs(state.folder.name, {
      mode: state.mode,
      engine: state.engineId,
      model: state.modelId,
      effort: state.effort,
      rawOptions: state.rawOptions,
    });
    if (res.folder) {
      const idx = state.folders.findIndex((f) => f.name === res.folder.name);
      if (idx >= 0) state.folders[idx] = res.folder;
      state.folder = res.folder;
    }
  } catch (err) {
    if (err.status !== 401) setOffline(true);
  }
}

async function selectFolder(folderObj, { loadSessions = true, resetRoom = true, preserveLastSession = false } = {}) {
  if (!folderObj) return;
  if (resetRoom) {
    if (state.activeDraftKey) prepareForRoomSwitch();
    closeStream();
    state.currentSession = null;
    state.forkingFromSession = null;
    state.messages = [];
    state.activeRunId = null;
    state.queuedItems = [];
    if (!preserveLastSession) clearLastOpenedSession();
  }

  state.folder = folderObj;
  try {
    localStorage.setItem(LAST_FOLDER_KEY, folderObj.name);
  } catch {
    // Ignore
  }

  const prefs = folderObj.prefs || {};
  state.mode = prefs.mode || folderObj.defaultMode || 'think';
  state.rawOptions = {
    includeContext: Boolean(prefs.rawOptions?.includeContext),
    parallel: Boolean(prefs.rawOptions?.parallel),
  };
  syncEngineSelectionForMode(prefs.engine, prefs.model, prefs.effort);

  renderDeskHeaderAndControls();
  renderRoomBarAndTicker();
  if (resetRoom) {
    renderMessages({ stickToBottom: true });
    loadDraftForCurrentRoom();
  }

  if (loadSessions) {
    await refreshSessions();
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
  await persistFolderPrefs();
}

async function startFreshRoom(modeOverride = null) {
  prepareForRoomSwitch();
  closeStream();
  state.currentSession = null;
  state.forkingFromSession = null;
  clearLastOpenedSession();
  state.messages = [];
  state.activeRunId = null;
  state.queuedItems = [];

  if (modeOverride && ['think', 'build'].includes(modeOverride) && state.mode !== modeOverride) {
    state.mode = modeOverride;
    syncEngineSelectionForMode(null, null, null);
    persistFolderPrefs();
  }

  renderDesk();
  renderRoomBarAndTicker();
  renderMessages({ stickToBottom: true });
  loadDraftForCurrentRoom();
  setPlane('room');
  setTimeout(() => el.promptInput?.focus(), 60);
}

/* ---------- Sessions, Live Polling & SSE Streaming ---------- */

async function refreshSessions({ silent = false } = {}) {
  if (!state.folder) return;
  try {
    const data = await api.listSessions({
      cwd: state.folder.path,
      engine: state.engineFilter,
      limit: 50,
      includeActive: true,
    });
    state.sessions = Array.isArray(data.sessions) ? data.sessions : [];
    state.activeSessions = Array.isArray(data.activeSessions) ? data.activeSessions : [];
    renderDesk();
    renderRoomBarAndTicker();

    // If viewing an externally-running Mac session (Desktop or CLI), live-refresh its transcript
    if (state.currentSession && !state.activeRunId) {
      const liveMatch = getAllRunningSessions().find((s) => isSameSession(s, state.currentSession));
      if (liveMatch) {
        await refreshOpenSessionLive();
      }
      renderDesktopReadOnlyFooter();
    }
  } catch (err) {
    if (!silent && err.status !== 401) setOffline(true);
  }
}

async function refreshOpenSessionLive() {
  if (!state.currentSession || state.activeRunId) return;
  try {
    const { engine, id, cwd } = state.currentSession;
    const data = await api.getSession({ engine, id, cwd });
    const nextMsgs = (data.messages || []).map((m) => ({
      role: m.role === 'user' ? 'user' : 'assistant',
      text: m.text || '',
      thinking: m.thinking || '',
      tools: Array.isArray(m.tools) ? m.tools : [],
      attachments: Array.isArray(m.attachments) ? m.attachments : [],
      status: 'done',
      ts: m.ts || null,
    }));
    const prevLast = state.messages[state.messages.length - 1];
    const nextLast = nextMsgs[nextMsgs.length - 1];
    const changed =
      nextMsgs.length !== state.messages.length ||
      (prevLast?.text || '') !== (nextLast?.text || '') ||
      (prevLast?.thinking || '') !== (nextLast?.thinking || '');
    if (changed) {
      state.messages = nextMsgs;
      renderMessages({ stickToBottom: false });
    }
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

async function openRoom(engineId, sessionId, { targetCwd = '', switchPlane = true } = {}) {
  prepareForRoomSwitch();
  closeStream();
  state.forkingFromSession = null;

  const knownMeta =
    state.sessions.find((s) => s.id === sessionId && s.engine === engineId) ||
    state.activeSessions.find((s) => s.id === sessionId && s.engine === engineId) ||
    null;
  const resolvedCwd = targetCwd || knownMeta?.cwd || state.folder?.path || '';

  // Switch active folder silently if jumping into a live room or draft from another repo
  if (resolvedCwd && state.folder && resolvedCwd !== state.folder.path) {
    const matchedFolder = state.folders.find((f) => f.path === resolvedCwd);
    if (matchedFolder) {
      state.folder = matchedFolder;
      try {
        localStorage.setItem(LAST_FOLDER_KEY, matchedFolder.name);
      } catch {
        // Ignore
      }
      refreshSessions({ silent: true });
    }
  }

  state.currentSession = {
    id: sessionId,
    engine: engineId,
    title: knownMeta?.title || '',
    cwd: resolvedCwd,
    sourceApp: knownMeta?.sourceApp || null,
    writable: knownMeta?.writable !== false,
  };
  saveLastOpenedSession(state.currentSession);
  state.activeRunId = null;
  state.queuedItems = [];

  if (engineId === 'raw' && state.mode !== 'raw') {
    state.mode = 'raw';
  } else if (engineId !== 'raw' && state.mode === 'raw') {
    state.mode = state.folder?.defaultMode === 'build' ? 'build' : 'think';
  }
  syncEngineSelectionForMode(engineId, state.modelId, state.effort);

  renderDesk();
  renderRoomBarAndTicker();
  loadDraftForCurrentRoom();
  if (switchPlane) setPlane('room');

  try {
    const data = await api.getSession({
      engine: engineId,
      id: sessionId,
      cwd: resolvedCwd || state.folder?.path || '',
    });
    if (!state.currentSession || state.currentSession.id !== sessionId || state.currentSession.engine !== engineId) {
      return;
    }
    if (data.title && !state.currentSession.title) state.currentSession.title = data.title;
    if (data.sourceApp) state.currentSession.sourceApp = data.sourceApp;
    if (typeof data.writable === 'boolean') state.currentSession.writable = data.writable;

    state.messages = (data.messages || []).map((m) => ({
      role: m.role === 'user' ? 'user' : 'assistant',
      text: m.text || '',
      thinking: m.thinking || '',
      tools: Array.isArray(m.tools) ? m.tools : [],
      attachments: Array.isArray(m.attachments) ? m.attachments : [],
      status: 'done',
      ts: m.ts || null,
    }));

    if (data.activeRun && data.activeRun.status === 'running') {
      ensureStreamingAssistantMessage();
      state.activeRunId = data.activeRun.runId;
      state.queuedItems = Array.isArray(data.activeRun.queue) ? data.activeRun.queue : [];
      attachRunStream(data.activeRun.runId, 0);
    } else {
      state.queuedItems = [];
    }

    renderMessages({ stickToBottom: true });
    updateComposerState();
    renderRoomBarAndTicker();
    renderDesk();
  } catch (err) {
    if (err.status !== 401) setOffline(true);
  }
}

function closeStream() {
  if (state.streamSource) {
    state.streamSource.close();
    state.streamSource = null;
  }
  state.lastEventId = 0;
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

function handleStreamEvent(type, payload, eventId) {
  if (eventId && Number(eventId) > state.lastEventId) {
    state.lastEventId = Number(eventId);
  }
  const msg = ensureStreamingAssistantMessage();

  if (payload?.sessionId) {
    const prevKey = state.activeDraftKey;
    const isNewBinding = !state.currentSession || state.currentSession.id !== payload.sessionId;
    if (isNewBinding) {
      const nextEngine = payload.engine || state.engineId;
      state.currentSession = {
        id: payload.sessionId,
        engine: nextEngine,
        title: state.currentSession?.title || '',
        cwd: state.folder?.path || '',
        sourceApp: nextEngine === 'antigravity' ? 'antigravity-cli' : nextEngine,
        writable: true,
      };
      saveLastOpenedSession(state.currentSession);
      const nextKey = getCurrentDraftKey();
      if (prevKey && prevKey !== nextKey && (el.promptInput.value.trim() || state.pendingAttachments.length)) {
        const carried = drafts.get(prevKey);
        if (carried) {
          drafts.save(nextKey, carried, { immediate: true });
          drafts.clear(prevKey);
        }
      }
      state.activeDraftKey = nextKey;
      renderDesktopReadOnlyFooter();
      renderRoomBarAndTicker();
      renderDesk();
    }
  }

  if (type === 'steered') {
    const steeredText = String(payload?.text || '').trim();
    const steeredAtts = Array.isArray(payload?.attachments) ? payload.attachments : [];
    if (steeredText || steeredAtts.length > 0) {
      const alreadyShown = state.messages
        .slice(-3)
        .some((m) => m.role === 'user' && m.text === steeredText && (m.attachments?.length || 0) === steeredAtts.length);
      if (!alreadyShown) {
        const last = state.messages[state.messages.length - 1];
        if (last && last.role === 'assistant' && last.status === 'streaming' && (last.text || last.tools?.length)) {
          last.status = 'done';
          state.messages.push({
            role: 'user',
            text: steeredText,
            attachments: steeredAtts,
            badge: 'Sent mid-turn',
            ts: payload?.ts || new Date().toISOString(),
          });
          ensureStreamingAssistantMessage();
        } else {
          state.messages.splice(Math.max(0, state.messages.length - 1), 0, {
            role: 'user',
            text: steeredText,
            attachments: steeredAtts,
            badge: 'Sent mid-turn',
            ts: payload?.ts || new Date().toISOString(),
          });
        }
      }
    }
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
        attachments: Array.isArray(payload.attachments) ? payload.attachments : [],
        badge: 'From queue',
        ts: payload?.ts || new Date().toISOString(),
      });
    }
    state.queuedItems = Array.isArray(payload?.queue) ? payload.queue : [];
    ensureStreamingAssistantMessage();
    renderMessages({ stickToBottom: true });
    if (payload?.nextRunId) {
      attachRunStream(payload.nextRunId, 0);
    }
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
    msg.error = payload?.message || payload?.error || 'Turn failed.';
    state.activeRunId = null;
    state.queuedItems = [];
    closeStream();
    updateComposerState();
    refreshSessions();
  }

  renderMessages();
}

function attachRunStream(runId, afterEventId = 0) {
  closeStream();
  state.activeRunId = runId;
  state.lastEventId = afterEventId;
  updateComposerState();
  renderDesk();
  renderRoomBarAndTicker();

  state.streamSource = api.openRunStream(runId, {
    afterEventId,
    onEvent: (type, data, id) => handleStreamEvent(type, data, id),
    onOpen: () => setOffline(false),
    onError: () => {
      if (!state.activeRunId) {
        closeStream();
        return;
      }
      if (state.streamSource) {
        state.streamSource.close();
        state.streamSource = null;
      }
      setOffline(true, 'Connection interrupted — reconnecting to your Mac…');
    },
  });
}

/* ---------- Sending, Steering, Queuing & 2-Step Stop ---------- */

async function sendPrompt({ delivery = 'default' } = {}) {
  const text = el.promptInput.value.trim();
  const readyAtts = state.pendingAttachments.filter((a) => !a.uploading && a.id);
  const uploadingAtts = state.pendingAttachments.some((a) => a.uploading);
  if ((!text && readyAtts.length === 0) || uploadingAtts || !state.folder) return;

  if (voiceController && voiceController.getState() === 'recording') {
    voiceController.cancel();
    updateVoiceUi('idle');
  }

  const draftKey = state.activeDraftKey || getCurrentDraftKey();
  const castID = crypto.randomUUID();
  const room = state.currentSession;
  const sameRoom = () => draftKey === (state.activeDraftKey || getCurrentDraftKey()) &&
    room?.id === state.currentSession?.id && room?.engine === state.currentSession?.engine;
  const snapshotText = el.promptInput.value;
  const snapshotAtts = readyAtts.map((a) => ({
    id: a.id,
    name: a.name,
    mimeType: a.mimeType,
    size: a.size,
    isImage: Boolean(a.isImage),
    url: a.url,
  }));
  const attachmentIds = snapshotAtts.map((a) => a.id);

  function restoreUnsentComposer() {
    if (!sameRoom() || el.promptInput.value || state.pendingAttachments.length) return;
    el.promptInput.value = snapshotText;
    state.pendingAttachments = snapshotAtts.map((a) => ({ ...a, localId: a.id, uploading: false }));
    autoResizeTextarea();
    renderAttachmentsStrip();
    updateComposerState();
    saveCurrentDraft({ immediate: true });
  }

  function clearComposerUiOnly() {
    el.promptInput.value = '';
    clearPendingAttachmentsUi();
    autoResizeTextarea();
    updateComposerState();
  }

  // Mid-turn steer or queue
  if (state.activeRunId) {
    const runId = state.activeRunId;
    clearComposerUiOnly();
    const options =
      state.mode === 'raw'
        ? { tools: Boolean(state.rawOptions.includeContext), multiReading: Boolean(state.rawOptions.parallel) }
        : {};
    const payload = {
      castID,
      prompt: text,
      attachmentIds,
      mode: state.mode,
      model: state.modelId,
      effort: state.effort,
      options,
    };

    try {
      const res = delivery === 'queue' ? await api.queueRun(runId, payload) : await api.steerRun(runId, payload);
      if (!sameRoom() || state.activeRunId !== runId) return;
      drafts.clear(draftKey);
      renderDeskDraftsSection();
      if (Array.isArray(res.queue)) state.queuedItems = res.queue;
      if (res.delivery === 'steer') {
        const alreadyShown = state.messages
          .slice(-3)
          .some((m) => m.role === 'user' && m.text === text && (m.attachments?.length || 0) === snapshotAtts.length);
        if (!alreadyShown) {
          const last = state.messages[state.messages.length - 1];
          if (last && last.role === 'assistant' && last.status === 'streaming' && (last.text || last.tools?.length)) {
            last.status = 'done';
            state.messages.push({
              role: 'user',
              text,
              attachments: snapshotAtts,
              badge: 'Sent mid-turn',
              ts: new Date().toISOString(),
            });
            ensureStreamingAssistantMessage();
          } else {
            state.messages.splice(Math.max(0, state.messages.length - 1), 0, {
              role: 'user',
              text,
              attachments: snapshotAtts,
              badge: 'Sent mid-turn',
              ts: new Date().toISOString(),
            });
          }
          renderMessages({ stickToBottom: true });
        }
      }
      updateComposerState();
      return;
    } catch (err) {
      if (!sameRoom() || el.promptInput.value || state.pendingAttachments.length) return;
      if (err.status === 409 && err.data?.alreadyFinished === true &&
          room?.id && room.id !== runId && room.engine === getSelectedEngine()?.id &&
          (!state.activeRunId || state.activeRunId === runId)) {
        state.activeRunId = null;
        state.queuedItems = [];
        closeStream();
        restoreUnsentComposer();
        // Fall through to start fresh turn immediately
      } else {
        restoreUnsentComposer();
        if (err.data?.error) showAttachError(err.data.error);
        else if (!err.status) setOffline(true);
        return;
      }
    }
  }

  const eng = getSelectedEngine();
  if (!eng) return;

  // Strict guard: never silently fork a read-only Antigravity Desktop session
  const isDesktopMirror = isDesktopMirrorSession(state.currentSession);
  const explicitFork = isDesktopMirror && isExplicitlyForking();
  if (isDesktopMirror && !explicitFork) {
    renderDesktopReadOnlyFooter();
    return;
  }

  clearComposerUiOnly();

  state.messages.push({
    role: 'user',
    text,
    attachments: snapshotAtts,
    ...(explicitFork ? { badge: 'Forked into Think' } : {}),
    ts: new Date().toISOString(),
  });
  ensureStreamingAssistantMessage();
  renderMessages({ stickToBottom: true });

  const options =
    state.mode === 'raw'
      ? { tools: Boolean(state.rawOptions.includeContext), multiReading: Boolean(state.rawOptions.parallel) }
      : explicitFork
        ? { forkFromDesktop: true }
        : {};

  try {
    const res = await api.sendChat({
      castID,
      cwd: state.folder.path,
      mode: state.mode,
      engine: eng.id,
      model: state.modelId,
      effort: state.effort,
      sessionId: state.currentSession?.engine === eng.id ? state.currentSession.id : undefined,
      prompt: text,
      attachmentIds,
      options,
    });

    if (!sameRoom()) return;
    drafts.clear(draftKey);
    state.forkingFromSession = null;
    if (res.sessionId) {
      state.currentSession = {
        id: res.sessionId,
        engine: eng.id,
        title: text.slice(0, 80),
        cwd: state.folder.path,
        sourceApp: eng.id === 'antigravity' ? 'antigravity-cli' : eng.id,
        writable: true,
      };
      saveLastOpenedSession(state.currentSession);
      state.activeDraftKey = getCurrentDraftKey();
    }
    attachRunStream(res.runId, 0);
    refreshSessions();
  } catch (err) {
    if (!sameRoom()) return;
    const last = state.messages[state.messages.length - 1];
    if (last && last.role === 'assistant') {
      last.status = 'error';
      last.error = err.message || 'Could not reach your Mac.';
    }
    state.activeRunId = null;
    restoreUnsentComposer();
    renderMessages({ stickToBottom: true });
    if (err.status !== 401 && !err.status) setOffline(true);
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
  el.stopSheet.dataset.runId = state.activeRunId;
  resetStopConfirmState();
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
  const runId = state.activeRunId;
  el.stopBtn.disabled = true;
  try {
    await api.stopRun(runId);
  } catch (err) {
    if (err.data?.error) showAttachError(err.data.error);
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

    state.pendingAttachments.push(entry);
    renderAttachmentsStrip();
    updateComposerState();

    try {
      const uploaded = await api.uploadAttachment(file);
      if ((state.activeDraftKey || getCurrentDraftKey()) !== targetDraftKey) {
        const prev = drafts.get(targetDraftKey) || { text: '', attachments: [] };
        drafts.save(
          targetDraftKey,
          { text: prev.text || '', attachments: [...(prev.attachments || []), uploaded].slice(0, 10) },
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
      const idx = state.pendingAttachments.findIndex((a) => a.localId === localId);
      if (idx >= 0) {
        if (state.pendingAttachments[idx].previewUrl) URL.revokeObjectURL(state.pendingAttachments[idx].previewUrl);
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
  if (!el.promptInput) return;
  if (!el.promptInput.value || el.promptInput.offsetParent === null) {
    el.promptInput.style.height = '';
    el.promptInput.style.overflowY = 'hidden';
    return;
  }
  el.promptInput.style.height = 'auto';
  const nextHeight = Math.min(el.promptInput.scrollHeight, 168);
  el.promptInput.style.height = nextHeight > 0 ? `${nextHeight}px` : '';
  el.promptInput.style.overflowY = el.promptInput.scrollHeight > 168 ? 'auto' : 'hidden';
}

function scrollComposerToBottom() {
  const ta = el.promptInput;
  if (!ta) return;
  state.programmaticComposerScroll = true;
  ta.scrollTop = ta.scrollHeight;
  requestAnimationFrame(() => {
    ta.scrollTop = ta.scrollHeight;
    if (document.activeElement === ta) {
      try {
        const end = ta.value.length;
        ta.setSelectionRange(end, end);
      } catch {
        // Ignore
      }
    }
    requestAnimationFrame(() => {
      state.programmaticComposerScroll = false;
    });
  });
}

function updateVoiceUi(nextState, errorMessage = '') {
  state.voiceState = nextState;
  const micSvg = el.micBtn.querySelector('.mic-icon');
  const stopSq = el.micBtn.querySelector('.mic-stop-icon');

  el.micBtn.classList.remove('recording', 'connecting', 'finalizing');
  el.voiceBar.classList.remove('error');

  if (errorMessage) {
    el.voiceBar.classList.remove('hidden');
    el.voiceBar.classList.add('error');
    el.voiceBarText.textContent = errorMessage;
    el.voiceMeterFill.style.width = '0%';
    if (micSvg) micSvg.classList.remove('hidden');
    if (stopSq) stopSq.classList.add('hidden');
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
    el.micBtn.style.setProperty('--mic-ring', '0px');
    el.micBtn.setAttribute('aria-label', 'Dictate with microphone');
    if (micSvg) micSvg.classList.remove('hidden');
    if (stopSq) stopSq.classList.add('hidden');
    return;
  }

  el.micBtn.classList.add(nextState);
  el.voiceBar.classList.remove('hidden');
  if (nextState === 'connecting') {
    el.voiceBarText.textContent = 'Starting microphone…';
    if (micSvg) micSvg.classList.remove('hidden');
    if (stopSq) stopSq.classList.add('hidden');
  } else if (nextState === 'recording') {
    el.voiceBarText.textContent = 'Listening… tap mic when done';
    el.micBtn.setAttribute('aria-label', 'Finish dictation');
    if (micSvg) micSvg.classList.add('hidden');
    if (stopSq) stopSq.classList.remove('hidden');
  } else if (nextState === 'finalizing') {
    el.voiceBarText.textContent = 'Finishing transcript…';
    el.micBtn.style.setProperty('--mic-ring', '0px');
    if (micSvg) micSvg.classList.remove('hidden');
    if (stopSq) stopSq.classList.add('hidden');
  }
}

function initVoice() {
  voiceController = createVoiceController({
    onStateChange: (s) => updateVoiceUi(s),
    onPartial: (text) => {
      el.promptInput.value = combineVoiceText(state.voicePrefix, text);
      autoResizeTextarea();
      if (state.voiceFollowScroll) scrollComposerToBottom();
      updateComposerState();
      saveCurrentDraft();
    },
    onFinal: (text) => {
      el.promptInput.value = combineVoiceText(state.voicePrefix, text);
      autoResizeTextarea();
      if (state.voiceFollowScroll) scrollComposerToBottom();
      updateComposerState();
      saveCurrentDraft({ immediate: true });
    },
    onLevel: (level) => {
      const clamped = Math.max(0, Math.min(1, Number(level) || 0));
      const pct = Math.round(10 + Math.min(1, clamped * 3.5) * 90);
      el.voiceMeterFill.style.width = `${pct}%`;
      el.micBtn.style.setProperty('--mic-ring', `${Math.round(clamped * 3)}px`);
    },
    onError: (msg) => updateVoiceUi('idle', msg || 'Microphone unavailable.'),
  });

  const supported =
    typeof voiceController.isSupported === 'function'
      ? voiceController.isSupported()
      : Boolean(voiceController.isSupported);
  if (!supported) {
    el.micBtn.classList.add('hidden');
    return;
  }

  el.micBtn.addEventListener('click', () => {
    const vs = voiceController.getState();
    if (vs === 'idle') {
      state.voicePrefix = el.promptInput.value.trimEnd();
      state.voiceFollowScroll = true;
      scrollComposerToBottom();
      voiceController.start();
    } else if (vs === 'recording') {
      voiceController.stop();
    } else {
      voiceController.cancel();
    }
  });

  el.voiceCancelBtn.addEventListener('click', () => {
    voiceController.cancel();
    el.promptInput.value = state.voicePrefix;
    autoResizeTextarea();
    updateComposerState();
    saveCurrentDraft({ immediate: true });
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
  if (sheetEl === el.inspectorSheet) {
    el.roomInspectorBtn.setAttribute('aria-expanded', 'false');
  }
}

function closeAllSheets() {
  for (const s of [el.inspectorSheet, el.folderSheet, el.carTripSheet, el.pairSheet, el.stopSheet]) {
    if (s && !s.classList.contains('hidden')) closeSheet(s);
  }
}

function renderInspectorSheet() {
  el.inspectorFolderName.textContent = state.folder
    ? state.folder.isRoot
      ? 'All ~/Developer'
      : `~/Developer/${state.folder.name}`
    : 'All ~/Developer';
  el.inspectorFolderDot.className = `mode-dot ${state.mode}`;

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
      const mode = f.prefs?.mode || f.defaultMode || 'think';
      const selected = state.folder && state.folder.name === f.name;
      return `
        <button class="folder-option ${selected ? 'selected' : ''}" type="button" data-folder-name="${escapeHtml(f.name)}">
          <span class="folder-option-left">
            <span class="mode-dot ${escapeHtml(mode)}"></span>
            <span class="folder-option-name">${escapeHtml(f.isRoot ? 'All ~/Developer' : f.name)}</span>
          </span>
          <span class="mode-pill-mini ${escapeHtml(mode)}">${escapeHtml(getModeLabel(mode, state.presets))}</span>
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
        <p class="cartrip-install-desc">macOS requires a one-time admin helper so Think can safely toggle lid-shut sleep without password prompts. Run once in Terminal:</p>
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

/* ---------- Bootstrap & Event Wiring ---------- */

async function bootstrap() {
  try {
    const data = await api.bootstrap();
    el.lockedView.classList.add('hidden');
    el.studioShell.classList.remove('hidden');

    state.presets = data.presets || {};
    state.folders = Array.isArray(data.folders) ? data.folders : [];
    state.engines = Array.isArray(data.engines) ? data.engines : [];
    state.auth = data.auth || { isLocal: false, device: null };
    drafts.mergeServer(data.drafts);

    renderEngineFilterBar();

    let savedFolderName = null;
    try {
      savedFolderName = localStorage.getItem(LAST_FOLDER_KEY);
    } catch {
      // Ignore
    }
    const lastSession = readLastOpenedSession();
    const initialFolder =
      state.folders.find((f) => f.name === savedFolderName) ||
      (lastSession?.cwd ? state.folders.find((f) => f.path === lastSession.cwd) : null) ||
      state.folders.find((f) => f.isRoot) ||
      state.folders[0];

    await selectFolder(initialFolder, { loadSessions: true, resetRoom: true, preserveLastSession: true });

    let restoredRoom = false;
    if (lastSession?.id && lastSession?.engine) {
      const exists =
        state.sessions.some((s) => s.id === lastSession.id && s.engine === lastSession.engine) ||
        state.activeSessions.some((s) => s.id === lastSession.id && s.engine === lastSession.engine) ||
        drafts.has(drafts.sessionKey(lastSession.engine, lastSession.id));
      if (exists) {
        await openRoom(lastSession.engine, lastSession.id, { targetCwd: lastSession.cwd || '', switchPlane: true });
        restoredRoom = true;
      }
    }

    if (!restoredRoom) {
      setPlane('desk');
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
  }
}

function wireEvents() {
  el.lockedRetryBtn.addEventListener('click', () => bootstrap());
  el.offlineRetryBtn.addEventListener('click', () => checkConnectionAndResume());

  // Desk header & controls
  el.deskCarTripBtn.addEventListener('click', openCarTripSheet);
  el.deskFolderBtn.addEventListener('click', () => openFolderSheet('desk'));
  el.quickChatBtn.addEventListener('click', () => startFreshRoom('think'));
  el.quickCodeBtn.addEventListener('click', () => startFreshRoom('build'));
  el.deskDevicesBtn.addEventListener('click', openPairSheet);

  el.deskSearchInput.addEventListener('input', () => {
    state.roomSearch = el.deskSearchInput.value;
    renderDeskRecentRooms();
  });

  el.engineFilterBar.addEventListener('click', (ev) => {
    const chip = ev.target.closest('.filter-chip');
    if (!chip) return;
    state.engineFilter = chip.dataset.engine || '';
    renderEngineFilterBar();
    refreshSessions();
  });

  // Delegated clicks on Desk cards (Live Now, Unsent Drafts, Recent Rooms)
  document.getElementById('deskScroll').addEventListener('click', async (ev) => {
    const newDraftCard = ev.target.closest('[data-open-draft-new]');
    if (newDraftCard) {
      const targetPath = newDraftCard.dataset.folderPath || '';
      const matched = targetPath ? state.folders.find((f) => f.path === targetPath) : state.folders.find((f) => f.isRoot);
      if (matched && state.folder?.path !== matched.path) {
        await selectFolder(matched, { loadSessions: true, resetRoom: true });
      }
      await startFreshRoom(null);
      return;
    }

    const roomCard = ev.target.closest('[data-open-room]');
    if (roomCard) {
      openRoom(roomCard.dataset.sessionEngine, roomCard.dataset.sessionId, {
        targetCwd: roomCard.dataset.sessionCwd || '',
        switchPlane: true,
      });
    }
  });

  // Room Bar & Quiet Background Ticker
  el.backToDeskBtn.addEventListener('click', () => {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    setPlane('desk');
  });

  el.desktopNewRoomBtn.addEventListener('click', () => startFreshRoom(null));
  el.roomInspectorBtn.addEventListener('click', openInspectorSheet);

  el.bgTicker.addEventListener('click', () => {
    const id = el.bgTicker.dataset.sessionId;
    const engine = el.bgTicker.dataset.sessionEngine;
    const cwd = el.bgTicker.dataset.sessionCwd || '';
    if (id && engine) {
      openRoom(engine, id, { targetCwd: cwd, switchPlane: true });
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
        state.mode = state.mode === 'raw' ? state.folder?.defaultMode || 'think' : 'raw';
        syncEngineSelectionForMode(state.mode === 'raw' ? 'raw' : null, null, null);
      } else {
        if (state.mode === 'raw') {
          state.mode = state.folder?.defaultMode || 'think';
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
      syncEngineSelectionForMode(state.engineId, modBtn.dataset.pickModel, state.effort);
      renderRoomBarAndTicker();
      renderInspectorSheet();
      if (!state.messages.length) renderMessages();
      await persistFolderPrefs();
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
    const shouldResetRoom =
      state.folderPickerSource === 'inspector' || (!state.currentSession && !state.activeRunId);
    await selectFolder(folder, { loadSessions: true, resetRoom: shouldResetRoom });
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
  el.stopKeepRunningBtn.addEventListener('click', () => closeSheet(el.stopSheet));
  el.stopConfirmActionBtn.addEventListener('click', handleStopConfirmClick);

  // Sheet backdrop & close buttons
  for (const sheet of [el.inspectorSheet, el.folderSheet, el.carTripSheet, el.pairSheet, el.stopSheet]) {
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
    if (ev.key === 'Escape') closeAllSheets();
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
      voiceController.cancel();
      updateVoiceUi('idle');
    } else {
      saveCurrentDraft({ immediate: true });
    }
    state.forkingFromSession = null;
    loadDraftForCurrentRoom();
  });

  // Composer input, paste, drag/drop, attach, submit, queue
  el.promptInput.addEventListener('input', () => {
    autoResizeTextarea();
    updateComposerState();
    saveCurrentDraft();
  });

  el.promptInput.addEventListener('scroll', () => {
    if (state.programmaticComposerScroll || state.voiceState === 'idle') return;
    const dist = el.promptInput.scrollHeight - el.promptInput.scrollTop - el.promptInput.clientHeight;
    if (dist > 30) state.voiceFollowScroll = false;
    else if (dist <= 20) state.voiceFollowScroll = true;
  });

  el.promptInput.addEventListener('paste', (ev) => {
    const files = [];
    const items = ev.clipboardData?.items ? Array.from(ev.clipboardData.items) : [];
    for (const item of items) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      ev.preventDefault();
      uploadAttachmentFiles(files);
    }
  });

  el.promptInput.addEventListener('keydown', (ev) => {
    const isMobile = window.matchMedia('(max-width: 959px)').matches;
    if (ev.key === 'Enter' && !ev.shiftKey && !isMobile) {
      ev.preventDefault();
      sendPrompt({ delivery: 'default' });
    }
  });

  el.promptInput.addEventListener('blur', () => saveCurrentDraft({ immediate: true }));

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

  el.queueTray.addEventListener('click', async (ev) => {
    const promoteBtn = ev.target.closest('[data-promote-queue]');
    if (promoteBtn && state.activeRunId) {
      promoteBtn.disabled = true;
      try {
        const res = await api.promoteQueued(state.activeRunId, promoteBtn.dataset.promoteQueue);
        if (Array.isArray(res.queue)) state.queuedItems = res.queue;
        updateComposerState();
      } catch {
        promoteBtn.disabled = false;
      }
      return;
    }

    const removeBtn = ev.target.closest('[data-remove-queue]');
    if (removeBtn && state.activeRunId) {
      try {
        const res = await api.removeQueued(state.activeRunId, removeBtn.dataset.removeQueue);
        if (Array.isArray(res.queue)) state.queuedItems = res.queue;
        updateComposerState();
      } catch {
        // Ignore
      }
    }
  });

  // Crash-proof draft flushes & network/visibility recovery
  window.addEventListener('pagehide', () => saveCurrentDraft({ immediate: true, useBeacon: true }));
  window.addEventListener('beforeunload', () => saveCurrentDraft({ immediate: true, useBeacon: true }));
  window.addEventListener('online', () => checkConnectionAndResume());
  window.addEventListener('offline', () => setOffline(true, 'No internet connection — waiting to reconnect…'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      saveCurrentDraft({ immediate: true, useBeacon: true });
    } else if (document.visibilityState === 'visible') {
      checkConnectionAndResume();
      refreshCarTrip({ silent: true });
    }
  });
}

/* ---------- Initialize ---------- */

const syncViewport = installVisualViewportVars((kbOpen) => {
  if (kbOpen && el.messagesScroll) {
    requestAnimationFrame(() => {
      el.messagesScroll.scrollTop = el.messagesScroll.scrollHeight;
    });
  }
});

el.promptInput.addEventListener('focus', () => {
  setTimeout(syncViewport, 50);
  setTimeout(syncViewport, 250);
});
el.promptInput.addEventListener('blur', () => {
  setTimeout(syncViewport, 80);
});

initVoice();
wireEvents();
bootstrap();
