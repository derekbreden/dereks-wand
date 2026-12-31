// Blank-Canvas Mobile Spike 2 — "Thumb"
// Bottom-first one-handed voice & steering instrument backed by live Think APIs.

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

const CARTRIP_POLL_MS = 15_000;
const LIVE_POLL_MS = 4_000;
const DURATION_CHOICES = [2, 6, 12, 24];
const BATTERY_FLOOR_CHOICES = [20, 25, 35];

const state = {
  presets: {},
  folders: [],
  engines: [],
  activeRuns: [],
  publicUrl: null,
  auth: { isLocal: false, device: null },

  folder: null,
  mode: 'think',
  engineId: null,
  modelId: null,
  effort: null,
  rawOptions: { includeContext: false, parallel: false },

  engineFilter: '',
  sessionQuery: '',
  sessions: [],
  activeSessions: [],
  currentSession: null, // { id, engine, title, cwd, sourceApp, writable }
  messages: [],
  openActivityIndices: new Set(),

  activeRunId: null,
  queuedItems: [],
  streamSource: null,
  lastEventId: 0,
  forkingFromSession: null,

  pendingAttachments: [],
  activeDraftKey: null,
  attachErrorTimer: null,
  voiceErrorTimer: null,

  voiceState: 'idle',
  voicePrefix: '',
  voiceFollowScroll: true,
  programmaticComposerScroll: false,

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
  renderRaf: 0,
};

const el = {
  lockedView: document.getElementById('lockedView'),
  lockedRetryBtn: document.getElementById('lockedRetryBtn'),
  appShell: document.getElementById('appShell'),

  // Desktop Rail
  railNewChatBtn: document.getElementById('railNewChatBtn'),
  railSearchInput: document.getElementById('railSearchInput'),
  railEngineFilters: document.getElementById('railEngineFilters'),
  railSessionList: document.getElementById('railSessionList'),
  railPairBtn: document.getElementById('railPairBtn'),
  railPairLabel: document.getElementById('railPairLabel'),

  // Pure Quiet Top Header
  headerLiveDot: document.getElementById('headerLiveDot'),
  headerThreadTitle: document.getElementById('headerThreadTitle'),

  // Messages Canvas
  messagesScroll: document.getElementById('messagesScroll'),
  messagesContainer: document.getElementById('messagesContainer'),

  // Bottom Thumb Deck
  offlineBanner: document.getElementById('offlineBanner'),
  offlineBannerText: document.getElementById('offlineBannerText'),
  offlineRetryBtn: document.getElementById('offlineRetryBtn'),
  queueTray: document.getElementById('queueTray'),
  forkBanner: document.getElementById('forkBanner'),
  forkBannerLabel: document.getElementById('forkBannerLabel'),
  cancelForkBtn: document.getElementById('cancelForkBtn'),
  attachmentsStrip: document.getElementById('attachmentsStrip'),
  attachError: document.getElementById('attachError'),
  voiceError: document.getElementById('voiceError'),

  // 34px Context Rail
  threadsChip: document.getElementById('threadsChip'),
  threadsLiveDot: document.getElementById('threadsLiveDot'),
  folderChip: document.getElementById('folderChip'),
  folderChipLabel: document.getElementById('folderChipLabel'),
  modeChip: document.getElementById('modeChip'),
  modeChipDot: document.getElementById('modeChipDot'),
  modeChipLabel: document.getElementById('modeChipLabel'),
  modelChip: document.getElementById('modelChip'),
  modelChipDot: document.getElementById('modelChipDot'),
  modelChipLabel: document.getElementById('modelChipLabel'),
  carTripChip: document.getElementById('carTripChip'),
  carTripLabel: document.getElementById('carTripLabel'),

  // Read-only Antigravity Desktop Dock
  readOnlyDock: document.getElementById('readOnlyDock'),
  readOnlyDot: document.getElementById('readOnlyDot'),
  readOnlyTitle: document.getElementById('readOnlyTitle'),
  forkToThinkBtn: document.getElementById('forkToThinkBtn'),

  // Voice-Forward Composer Dock
  composerForm: document.getElementById('composerForm'),
  promptInput: document.getElementById('promptInput'),
  actionRowMain: document.getElementById('actionRowMain'),
  actionRowVoice: document.getElementById('actionRowVoice'),
  attachBtn: document.getElementById('attachBtn'),
  attachInput: document.getElementById('attachInput'),
  speakBtn: document.getElementById('speakBtn'),
  stopBtn: document.getElementById('stopBtn'),
  queueBtn: document.getElementById('queueBtn'),
  sendBtn: document.getElementById('sendBtn'),
  voiceRecDot: document.getElementById('voiceRecDot'),
  voiceStatusLabel: document.getElementById('voiceStatusLabel'),
  voiceMeterFill: document.getElementById('voiceMeterFill'),
  voiceCancelBtn: document.getElementById('voiceCancelBtn'),
  voiceDoneBtn: document.getElementById('voiceDoneBtn'),

  // Sheets
  sessionsSheet: document.getElementById('sessionsSheet'),
  sheetNewChatBtn: document.getElementById('sheetNewChatBtn'),
  sheetSessionSearch: document.getElementById('sheetSessionSearch'),
  sheetEngineFilters: document.getElementById('sheetEngineFilters'),
  sheetSessionList: document.getElementById('sheetSessionList'),
  sheetPairBtn: document.getElementById('sheetPairBtn'),
  sheetPairLabel: document.getElementById('sheetPairLabel'),

  folderSheet: document.getElementById('folderSheet'),
  folderSearchInput: document.getElementById('folderSearchInput'),
  folderOptions: document.getElementById('folderOptions'),

  engineSheet: document.getElementById('engineSheet'),
  engineChoicesSection: document.getElementById('engineChoicesSection'),
  engineChoices: document.getElementById('engineChoices'),
  modelChoices: document.getElementById('modelChoices'),
  effortChoicesSection: document.getElementById('effortChoicesSection'),
  effortChoices: document.getElementById('effortChoices'),
  rawEngineToggleBtn: document.getElementById('rawEngineToggleBtn'),
  rawEngineToggleState: document.getElementById('rawEngineToggleState'),
  rawOptionsPanel: document.getElementById('rawOptionsPanel'),
  rawIncludeContext: document.getElementById('rawIncludeContext'),
  rawParallel: document.getElementById('rawParallel'),

  carTripSheet: document.getElementById('carTripSheet'),
  carTripBody: document.getElementById('carTripBody'),

  stopSheet: document.getElementById('stopSheet'),
  stopKeepRunningBtn: document.getElementById('stopKeepRunningBtn'),
  stopConfirmActionBtn: document.getElementById('stopConfirmActionBtn'),

  pairSheet: document.getElementById('pairSheet'),
  pairSheetTitle: document.getElementById('pairSheetTitle'),
  pairQrSection: document.getElementById('pairQrSection'),
  pairQrStage: document.getElementById('pairQrStage'),
  pairCountdown: document.getElementById('pairCountdown'),
  refreshQrBtn: document.getElementById('refreshQrBtn'),
  pairNotice: document.getElementById('pairNotice'),
  devicesList: document.getElementById('devicesList'),
};

const drafts = createDraftManager();
const api = createThinkApi({
  onAuthRequired: () => showLockedView(),
  onOnlineChange: (online) => {
    if (online && state.offline) setOffline(false);
  },
});

let voiceController = null;

/* ---------- Helpers ---------- */

function formatAgo(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

function showLockedView() {
  closeStream();
  el.appShell.classList.add('hidden');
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
    const health = await api.health();
    if (!health?.ok) throw new Error('Offline');
    const wasOffline = state.offline;
    setOffline(false);
    api
      .getDrafts()
      .then((d) => {
        if (d?.drafts) {
          drafts.mergeServer(d.drafts);
          renderSessionsLists();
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

/* ---------- Engine / Mode Selection ---------- */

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
    const idLower = String(chosenModel?.id || '').toLowerCase();
    const inferred =
      efforts.find((ef) => idLower.endsWith(`-${ef}`)) ||
      (efforts.includes('high') ? 'high' : efforts.includes('medium') ? 'medium' : efforts[0]);
    state.effort = efforts.includes(preferredEffort)
      ? preferredEffort
      : efforts.includes(state.effort) && !preferredModelId
        ? state.effort
        : inferred;
  } else {
    state.effort = null;
  }
}

/* ---------- Drafts ---------- */

function getCurrentDraftKey(session = state.currentSession, folder = state.folder) {
  if (session?.engine && session?.id) {
    if (
      state.forkingFromSession &&
      state.forkingFromSession.id === session.id &&
      state.forkingFromSession.engine === session.engine
    ) {
      return drafts.forkKey(session.engine, session.id);
    }
    return drafts.sessionKey(session.engine, session.id);
  }
  return drafts.newKey(folder?.path || '');
}

function saveCurrentDraft({ immediate = false, useBeacon = false } = {}) {
  const key = state.activeDraftKey || getCurrentDraftKey();
  if (!key) return;
  const had = drafts.has(key);
  drafts.save(
    key,
    {
      text: el.promptInput.value,
      attachments: state.pendingAttachments,
    },
    { immediate, useBeacon },
  );
  if (had !== drafts.has(key)) {
    renderSessionsLists();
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

function loadDraftForCurrentChat() {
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
  if (el.promptInput.value) scrollComposerToBottom();
}

function prepareForChatSwitch() {
  if (voiceController && voiceController.getState() !== 'idle') {
    saveCurrentDraft({ immediate: true });
    voiceController.cancel();
    updateVoiceUi('idle');
    return;
  }
  saveCurrentDraft({ immediate: true });
}

/* ---------- Top Reading Edge & Context Rail Rendering ---------- */

function computeThreadTitle() {
  if (state.currentSession) {
    const match =
      state.sessions.find((s) => s.id === state.currentSession.id && s.engine === state.currentSession.engine) ||
      state.activeSessions.find((s) => s.id === state.currentSession.id && s.engine === state.currentSession.engine);
    if (match?.title) return match.title;
    if (state.currentSession.title) return state.currentSession.title;
  }
  const firstUser = state.messages.find((m) => m.role === 'user' && m.text?.trim());
  if (firstUser) return firstUser.text.trim().replace(/\s+/g, ' ').slice(0, 80);
  return `New ${getModeLabel(state.mode, state.presets)}`;
}

function renderReadingHeader() {
  el.headerThreadTitle.textContent = computeThreadTitle();
  const runningCount = getRunningCount();
  const hasLive = runningCount > 0 || Boolean(state.activeRunId);
  el.headerLiveDot.classList.toggle('hidden', !hasLive);
  el.threadsLiveDot.classList.toggle('hidden', !hasLive);
}

function getRunningCount() {
  const globalRunning = Array.isArray(state.activeSessions) ? state.activeSessions : [];
  const localRunning = state.sessions.filter((s) => s.running).length;
  return Math.max(globalRunning.length, localRunning);
}

function renderContextRail() {
  document.body.dataset.mode = state.mode;

  // Folder chip
  if (state.folder) {
    const compact = state.folder.isRoot ? 'Developer' : state.folder.name;
    el.folderChipLabel.textContent = compact;
    el.folderChip.title = state.folder.isRoot ? 'All ~/Developer' : `~/Developer/${state.folder.name}`;
  }

  // 1-tap Mode pill
  el.modeChipDot.className = `mode-dot ${state.mode}`;
  el.modeChipLabel.textContent = getModeLabel(state.mode, state.presets);
  el.modeChip.title =
    state.mode === 'think'
      ? 'Chat mode — tap for Code'
      : state.mode === 'build'
        ? 'Code mode — tap for Chat'
        : 'Raw Direct API — tap for Chat';

  // Engine/Model chip (e.g. "Agy · Neon")
  const eng = getSelectedEngine();
  const model = getSelectedModel(eng);
  if (!eng) {
    el.modelChipLabel.textContent = 'Engine';
    el.modelChipDot.className = 'status-dot warn';
    el.modelChip.title = 'No engine available';
  } else {
    el.modelChipDot.className = eng.ok ? 'status-dot' : 'status-dot warn';
    const shortMod = shortModelLabel(model);
    const shortEng = state.mode === 'raw' ? 'Raw' : SHORT_ENGINE_LABELS[eng.id] || eng.label || eng.id;
    el.modelChipLabel.textContent = shortMod ? `${shortEng} · ${shortMod}` : shortEng;
    el.modelChip.title = `${eng.label || eng.id}${model ? ` · ${model.label || model.id}` : ''}${state.effort ? ` (${state.effort})` : ''}`;
  }

  renderReadingHeader();
}

function renderCarTripChip() {
  const s = state.carTrip.status;
  if (!s || !s.telemetry) {
    el.carTripChip.className = 'header-mac-btn';
    el.carTripLabel.textContent = 'Mac';
    el.carTripChip.title = 'Mac status & Car Trip mode';
    return;
  }

  const t = s.telemetry;
  const pct = t.batteryPercent !== null && t.batteryPercent !== undefined ? `${t.batteryPercent}%` : 'Mac';
  const bolt = t.externalConnected ? '⚡' : '';
  const isHot = t.thermal?.level !== null && t.thermal?.level >= 2;
  const isLow = t.externalConnected === false && t.batteryPercent !== null && t.batteryPercent <= s.batteryFloor;

  let cls = 'header-mac-btn';
  if (isHot || isLow) cls += ' warn';
  else if (s.active) cls += ' active';

  el.carTripChip.className = cls;
  el.carTripLabel.textContent = s.active ? `${t.lidClosed ? 'Lid' : 'Car'} ${pct}` : `${pct}${bolt}`;
  el.carTripChip.title = s.active
    ? `Car Trip ON (${formatDuration(s.remainingSec)}) · Mac ${pct}${t.externalConnected ? ' AC' : ' battery'}`
    : `Mac ${pct}${t.externalConnected ? ' on AC' : ' on battery'} · Tap for Car Trip`;
}

/* ---------- Sessions List Rendering (Desktop Rail + Mobile Bottom Sheet) ---------- */

function renderEngineFilterBars() {
  const chips = [
    `<button class="filter-chip ${state.engineFilter === '' ? 'active' : ''}" data-engine="" type="button">All</button>`,
    ...state.engines.map(
      (e) =>
        `<button class="filter-chip ${state.engineFilter === e.id ? 'active' : ''}" data-engine="${escapeHtml(e.id)}" type="button">${escapeHtml(SHORT_ENGINE_LABELS[e.id] || e.label || e.id)}</button>`,
    ),
  ].join('');
  el.railEngineFilters.innerHTML = chips;
  el.sheetEngineFilters.innerHTML = chips;
}

function renderSessionRowHtml(s, { showFolder = false } = {}) {
  const isActive =
    state.currentSession &&
    state.currentSession.id === s.id &&
    state.currentSession.engine === s.engine;
  const engLabel = SHORT_ENGINE_LABELS[s.engine] || state.engines.find((e) => e.id === s.engine)?.label || s.engine;
  const title = s.title || 'Untitled thread';
  const rel = formatRelativeTime(s.updatedAt);
  const folderName = s.cwd ? s.cwd.split('/').pop() : '';
  const hasDraft = drafts.has(drafts.sessionKey(s.engine, s.id));
  const isDesktop = s.engine === 'antigravity' && s.sourceApp === 'antigravity-desktop';

  const metaParts = [engLabel, showFolder && folderName ? folderName : '', rel].filter(Boolean);
  const metaText = metaParts.join(' · ');

  return `
    <button class="session-item ${isActive ? 'active' : ''}" type="button" data-session-id="${escapeHtml(s.id)}" data-session-engine="${escapeHtml(s.engine)}" data-session-cwd="${escapeHtml(s.cwd || '')}">
      <div class="session-title-row">
        ${s.running ? '<span class="live-dot tiny" aria-hidden="true"></span>' : ''}
        <span class="session-title">${escapeHtml(title)}</span>
      </div>
      <div class="session-meta">
        ${metaText ? `<span class="session-meta-text">${escapeHtml(metaText)}</span>` : ''}
        ${isDesktop ? '<span class="tag desktop">Desktop</span>' : ''}
        ${s.running ? '<span class="tag live">live</span>' : ''}
        ${hasDraft ? '<span class="tag draft">Draft</span>' : ''}
      </div>
    </button>
  `;
}

function renderSessionsLists() {
  renderReadingHeader();
  const q = state.sessionQuery.trim().toLowerCase();
  const matchesQuery = (s) => {
    if (!q) return true;
    const hay = `${s.title || ''} ${s.engine || ''} ${s.cwd || ''}`.toLowerCase();
    return hay.includes(q);
  };

  const localFiltered = state.sessions.filter(matchesQuery);
  const globalRunning = (Array.isArray(state.activeSessions) ? state.activeSessions : []).filter(matchesQuery);

  // Unify ALL running sessions (current folder OR elsewhere) under ACTIVE ON MAC with zero duplicates
  const runningMap = new Map();
  for (const s of localFiltered) {
    if (s.running) runningMap.set(`${s.engine}:${s.id}`, s);
  }
  for (const s of globalRunning) {
    const key = `${s.engine}:${s.id}`;
    if (!runningMap.has(key)) runningMap.set(key, { ...s, running: true });
  }
  const allRunning = Array.from(runningMap.values());
  const idleLocal = localFiltered.filter((s) => !runningMap.has(`${s.engine}:${s.id}`));

  let html = '';
  if (allRunning.length > 0) {
    html += `<div class="session-group-label"><span class="live-dot tiny"></span><span>Active on Mac</span></div>`;
    html += allRunning.map((s) => renderSessionRowHtml(s, { showFolder: true })).join('');
  }

  if (idleLocal.length > 0) {
    if (allRunning.length > 0) {
      html += `<div class="session-group-label"><span>${escapeHtml(state.folder?.isRoot ? 'All ~/Developer' : state.folder?.name || 'This folder')}</span></div>`;
    }
    const showFolder = Boolean(state.folder?.isRoot);
    html += idleLocal.map((s) => renderSessionRowHtml(s, { showFolder })).join('');
  }

  if (allRunning.length === 0 && idleLocal.length === 0) {
    html = `<div class="list-empty">${q ? 'No matching threads.' : 'No threads in this folder yet.'}</div>`;
  }

  el.railSessionList.innerHTML = html;
  el.sheetSessionList.innerHTML = html;
}

/* ---------- Messages Rendering ---------- */

function renderMessageAttachmentsHtml(attachments) {
  if (!Array.isArray(attachments) || attachments.length === 0) return '';
  const items = attachments
    .map((att) => {
      const url = att.url || (att.id ? `/api/attachments/${encodeURIComponent(att.id)}` : '');
      if (!url) return '';
      if (att.isImage) {
        return `<a class="msg-att-img-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(att.name || 'Photo')}"><img src="${escapeHtml(url)}" alt="" onerror="this.style.display='none'" loading="lazy"></a>`;
      }
      return `<a class="msg-att-file-pill" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"><span>${escapeHtml(att.name || 'File')}</span>${att.size ? `<span class="att-file-size">${escapeHtml(formatBytesShort(att.size))}</span>` : ''}</a>`;
    })
    .filter(Boolean);
  if (!items.length) return '';
  return `<div class="msg-attachments">${items.join('')}</div>`;
}

function renderActivityHtml(msg, idx) {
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
    return `<div class="msg-assistant-head"><span class="live-dot tiny"></span><span>${escapeHtml(summaryText)}</span></div>`;
  }

  const isOpen = state.openActivityIndices.has(idx);
  return `
    <details class="activity-details" data-activity-idx="${idx}"${isOpen ? ' open' : ''}>
      <summary class="activity-summary">
        ${isStreaming ? '<span class="live-dot tiny"></span>' : ''}
        <span>${escapeHtml(summaryText)}</span>
      </summary>
      <div class="activity-body">
        ${toolsHtml}
        ${thinkingHtml}
      </div>
    </details>
  `;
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
    const subtitle = eng
      ? `${eng.label || eng.id}${model ? ` · ${model.label || model.id}` : ''}`
      : 'Tap Speak or type below';

    el.messagesContainer.innerHTML = `
      <div class="empty-stage">
        <div class="empty-badge">
          <span class="mode-dot ${escapeHtml(state.mode)}"></span>
          <span>${escapeHtml(getModeLabel(state.mode, state.presets).toUpperCase())} · ${escapeHtml(folderLabel)}</span>
        </div>
        <h1>Ready when you are</h1>
        <p>${escapeHtml(subtitle)}</p>
      </div>
    `;
    renderReadingHeader();
    return;
  }

  el.messagesContainer.innerHTML = state.messages
    .map((msg, idx) => {
      if (msg.role === 'user') {
        const cleanText = String(msg.text || '').replace(/^@\[Quote\]\s*/g, '');
        const badgeHtml = msg.badge ? `<div class="msg-user-badge">${escapeHtml(msg.badge)}</div>` : '';
        const attsHtml = renderMessageAttachmentsHtml(msg.attachments);
        const bubbleHtml = cleanText ? `<div class="msg-user-bubble">${escapeHtml(cleanText)}</div>` : '';
        return `<div class="msg user">${badgeHtml}${attsHtml}${bubbleHtml}</div>`;
      }

      const activity = renderActivityHtml(msg, idx);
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

  renderReadingHeader();

  if (stickToBottom || nearBottom) {
    el.messagesScroll.scrollTop = el.messagesScroll.scrollHeight;
  }
}

function scheduleMessagesRender() {
  if (state.renderRaf) return;
  state.renderRaf = requestAnimationFrame(() => {
    state.renderRaf = 0;
    renderMessages();
  });
}

/* ---------- Queue Tray, Desktop Mirror & Composer State ---------- */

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
      const attLabel = attCount > 0 ? `[${attCount} attachment${attCount === 1 ? '' : 's'}]` : '';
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

function isReadOnlyDesktopSession() {
  return (
    Boolean(state.currentSession) &&
    state.currentSession.engine === 'antigravity' &&
    state.currentSession.sourceApp === 'antigravity-desktop' &&
    !state.activeRunId
  );
}

function renderDesktopMirrorDock() {
  const isDesktop = isReadOnlyDesktopSession();
  const isForking =
    Boolean(state.forkingFromSession) &&
    state.currentSession &&
    state.forkingFromSession.id === state.currentSession.id &&
    state.forkingFromSession.engine === state.currentSession.engine;
  const lockedReadOnly = isDesktop && !isForking;

  el.readOnlyDock.classList.toggle('hidden', !lockedReadOnly);
  if (lockedReadOnly) {
    const liveMatch =
      state.sessions.find((s) => s.id === state.currentSession.id && s.engine === state.currentSession.engine) ||
      state.activeSessions.find((s) => s.id === state.currentSession.id && s.engine === state.currentSession.engine);
    const isRunning = Boolean(liveMatch?.running);
    el.readOnlyDot.classList.toggle('live', isRunning);
    el.readOnlyTitle.textContent = isRunning
      ? 'Live · running in Antigravity Desktop'
      : 'Read-only live view · Antigravity Desktop';
  }

  el.forkBanner.classList.toggle('hidden', !isForking);
  if (isForking) {
    const title = state.forkingFromSession.title || 'Antigravity Desktop';
    el.forkBannerLabel.textContent = `Forking "${title}" · First message starts a Think chat`;
  }

  el.composerForm.classList.toggle('hidden', lockedReadOnly);
  if (lockedReadOnly) {
    el.queueTray.classList.add('hidden');
  }
}

function updateComposerState() {
  const running = Boolean(state.activeRunId);
  const hasText = Boolean(el.promptInput.value.trim());
  const readyAtts = state.pendingAttachments.filter((a) => !a.uploading && a.id);
  const uploadingAtts = state.pendingAttachments.some((a) => a.uploading);
  const canSend = (hasText || readyAtts.length > 0) && !uploadingAtts;

  el.composerForm.classList.toggle('is-running', running);
  el.promptInput.placeholder = running
    ? 'Steer mid-turn, or tap Queue…'
    : 'Tap Speak or type a thought…';

  // Permanent bottom-right Send; anchored Queue & Stop during active runs
  el.sendBtn.disabled = !canSend;
  el.sendBtn.title = uploadingAtts
    ? 'Uploading attachment…'
    : running
      ? 'Steer at next breakpoint'
      : 'Send message';
  el.sendBtn.setAttribute('aria-label', running ? 'Steer agent mid-turn' : 'Send message');

  el.queueBtn.classList.toggle('hidden', !running);
  el.queueBtn.disabled = !canSend;
  el.stopBtn.classList.toggle('hidden', !running);

  if (!running && !el.stopSheet.classList.contains('hidden')) {
    closeSheet(el.stopSheet);
  }

  renderDesktopMirrorDock();
  renderQueueTray();
  renderReadingHeader();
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
  state.attachErrorTimer = setTimeout(() => {
    el.attachError.classList.add('hidden');
  }, 5000);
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
          <div class="att-thumb-card ${att.uploading ? 'uploading' : ''}" data-att-key="${escapeHtml(key)}">
            <img src="${escapeHtml(src)}" alt="" onerror="this.style.display='none'">
            ${att.uploading ? '<div class="att-uploading-badge">…</div>' : ''}
            <button class="att-remove-btn" type="button" data-remove-att="${escapeHtml(key)}" aria-label="Remove attachment">×</button>
          </div>
        `;
      }
      return `
        <div class="att-file-chip ${att.uploading ? 'uploading' : ''}" data-att-key="${escapeHtml(key)}">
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
  const remainingSlots = Math.max(0, 10 - state.pendingAttachments.length);
  if (remainingSlots === 0) {
    showAttachError('Maximum 10 attachments per message.');
    return;
  }

  for (const file of files.slice(0, remainingSlots)) {
    if (file.size > 25 * 1024 * 1024) {
      showAttachError(`"${file.name}" exceeds 25 MB.`);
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
          { text: prev.text || '', attachments: [...(prev.attachments || []), uploaded] },
          { immediate: true },
        );
        renderSessionsLists();
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        continue;
      }

      const idx = state.pendingAttachments.findIndex((a) => a.localId === localId);
      if (idx >= 0) {
        const keepPreview = uploaded.isImage ? entry.previewUrl || '' : '';
        if (entry.previewUrl && !keepPreview) URL.revokeObjectURL(entry.previewUrl);
        state.pendingAttachments[idx] = {
          localId,
          ...uploaded,
          previewUrl: keepPreview,
          uploading: false,
        };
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

/* ---------- Voice Dictation (Inline Control Bar Morph) ---------- */

function showVoiceError(msg) {
  if (!msg) {
    el.voiceError.classList.add('hidden');
    el.voiceError.textContent = '';
    return;
  }
  el.voiceError.textContent = msg;
  el.voiceError.classList.remove('hidden');
  if (state.voiceErrorTimer) clearTimeout(state.voiceErrorTimer);
  state.voiceErrorTimer = setTimeout(() => {
    el.voiceError.classList.add('hidden');
  }, 5000);
}

function updateVoiceUi(nextState, errorMessage = '') {
  state.voiceState = nextState;

  if (errorMessage) {
    showVoiceError(errorMessage);
  }

  const active = nextState !== 'idle';
  el.actionRowMain.classList.toggle('hidden', active);
  el.actionRowVoice.classList.toggle('hidden', !active);

  if (!active) {
    el.voiceMeterFill.style.width = '8%';
    el.voiceDoneBtn.disabled = false;
    el.voiceDoneBtn.textContent = 'Done';
    return;
  }

  showVoiceError('');
  if (nextState === 'connecting') {
    el.voiceRecDot.classList.add('busy');
    el.voiceStatusLabel.textContent = 'Starting mic…';
    el.voiceDoneBtn.disabled = true;
    el.voiceDoneBtn.textContent = 'Done';
  } else if (nextState === 'recording') {
    el.voiceRecDot.classList.remove('busy');
    el.voiceStatusLabel.textContent = 'Listening';
    el.voiceDoneBtn.disabled = false;
    el.voiceDoneBtn.textContent = 'Done';
  } else if (nextState === 'finalizing') {
    el.voiceRecDot.classList.add('busy');
    el.voiceStatusLabel.textContent = 'Finishing…';
    el.voiceMeterFill.style.width = '18%';
    el.voiceDoneBtn.disabled = true;
    el.voiceDoneBtn.textContent = '…';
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
      const pct = Math.round(8 + Math.min(1, clamped * 3.8) * 92);
      el.voiceMeterFill.style.width = `${pct}%`;
    },
    onError: (msg) => {
      updateVoiceUi('idle', msg || 'Microphone unavailable.');
    },
  });

  const supported =
    typeof voiceController.isSupported === 'function'
      ? voiceController.isSupported()
      : Boolean(voiceController.isSupported);
  if (!supported) {
    el.speakBtn.classList.add('hidden');
    return;
  }

  el.speakBtn.addEventListener('click', () => {
    if (voiceController.getState() === 'idle') {
      state.voicePrefix = el.promptInput.value.trimEnd();
      state.voiceFollowScroll = true;
      scrollComposerToBottom();
      voiceController.start();
    }
  });

  el.voiceDoneBtn.addEventListener('click', () => {
    const s = voiceController.getState();
    if (s === 'recording') voiceController.stop();
    else if (s === 'connecting') voiceController.cancel();
  });

  el.voiceCancelBtn.addEventListener('click', () => {
    voiceController.cancel();
    el.promptInput.value = state.voicePrefix;
    autoResizeTextarea();
    updateComposerState();
    saveCurrentDraft({ immediate: true });
  });
}

/* ---------- Folder & Mode Actions ---------- */

async function selectFolder(folderObj, { loadSessions = true, preserveLastSession = false } = {}) {
  if (!folderObj) return;
  if (state.activeDraftKey) prepareForChatSwitch();
  closeStream();
  state.folder = folderObj;
  state.currentSession = null;
  state.forkingFromSession = null;
  state.messages = [];
  state.openActivityIndices.clear();
  state.activeRunId = null;
  state.queuedItems = [];
  if (!preserveLastSession) clearLastOpenedSession();

  const prefs = folderObj.prefs || {};
  state.mode = prefs.mode || folderObj.defaultMode || 'think';
  state.rawOptions = {
    includeContext: Boolean(prefs.rawOptions?.includeContext),
    parallel: Boolean(prefs.rawOptions?.parallel),
  };
  syncEngineSelectionForMode(prefs.engine, prefs.model, prefs.effort);

  renderContextRail();
  renderMessages({ stickToBottom: true });
  loadDraftForCurrentChat();

  if (loadSessions) await refreshSessions();
}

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

async function toggleChatCodeMode() {
  const nextMode = state.mode === 'build' ? 'think' : 'build';
  state.mode = nextMode;
  syncEngineSelectionForMode(null, null, null);
  renderContextRail();
  if (!state.messages.length) renderMessages();
  await persistFolderPrefs();
}

/* ---------- Sessions & Live Streaming ---------- */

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
    renderSessionsLists();

    if (state.currentSession && !state.activeRunId) {
      const match =
        state.sessions.find((s) => s.id === state.currentSession.id && s.engine === state.currentSession.engine) ||
        state.activeSessions.find((s) => s.id === state.currentSession.id && s.engine === state.currentSession.engine);
      if (match?.running) await refreshOpenSessionLive();
      renderDesktopMirrorDock();
    }
  } catch (err) {
    if (!silent && err.status !== 401) setOffline(true);
  }
}

async function refreshOpenSessionLive() {
  if (!state.currentSession || state.activeRunId) return;
  try {
    const matchedFolder = state.folders.find((f) => f.path === state.currentSession.cwd);
    const data = await api.getSession({
      engine: state.currentSession.engine,
      id: state.currentSession.id,
      cwd: matchedFolder ? matchedFolder.path : state.folder?.path,
    });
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
    // Silent poll
  }
}

function startLivePolling() {
  if (state.livePollTimer) return;
  state.livePollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && !state.offline && state.folder) {
      refreshSessions({ silent: true });
    }
  }, LIVE_POLL_MS);
}

async function openSession(engineId, sessionId) {
  prepareForChatSwitch();
  closeStream();
  closeSheet(el.sessionsSheet);
  state.forkingFromSession = null;
  state.openActivityIndices.clear();

  const knownMeta =
    state.sessions.find((s) => s.id === sessionId && s.engine === engineId) ||
    state.activeSessions.find((s) => s.id === sessionId && s.engine === engineId) ||
    null;

  state.currentSession = {
    id: sessionId,
    engine: engineId,
    title: knownMeta?.title || '',
    cwd: knownMeta?.cwd || state.folder?.path || '',
    sourceApp: knownMeta?.sourceApp || null,
    writable: knownMeta?.writable !== false,
  };
  saveLastOpenedSession(state.currentSession);
  state.activeRunId = null;

  if (engineId === 'raw' && state.mode !== 'raw') {
    state.mode = 'raw';
  } else if (engineId !== 'raw' && state.mode === 'raw') {
    state.mode = state.folder?.defaultMode === 'build' ? 'build' : 'think';
  }
  syncEngineSelectionForMode(engineId, state.modelId, state.effort);
  renderContextRail();
  renderSessionsLists();
  loadDraftForCurrentChat();

  try {
    const data = await api.getSession({
      engine: engineId,
      id: sessionId,
      cwd: state.folder?.path,
    });
    if (!state.currentSession || state.currentSession.id !== sessionId || state.currentSession.engine !== engineId) {
      return;
    }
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
  } catch (err) {
    if (err.status !== 401) setOffline(true);
  }
}

function startNewChat() {
  prepareForChatSwitch();
  closeStream();
  closeSheet(el.sessionsSheet);
  state.currentSession = null;
  state.forkingFromSession = null;
  clearLastOpenedSession();
  state.messages = [];
  state.openActivityIndices.clear();
  state.activeRunId = null;
  state.queuedItems = [];
  renderSessionsLists();
  renderMessages({ stickToBottom: true });
  loadDraftForCurrentChat();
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
        title: computeThreadTitle(),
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
      renderDesktopMirrorDock();
      renderSessionsLists();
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
          state.messages.push({ role: 'user', text: steeredText, attachments: steeredAtts, badge: 'Steered', ts: payload?.ts || new Date().toISOString() });
          ensureStreamingAssistantMessage();
        } else {
          state.messages.splice(Math.max(0, state.messages.length - 1), 0, {
            role: 'user',
            text: steeredText,
            attachments: steeredAtts,
            badge: 'Steered',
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
    if (prev && prev.role === 'assistant' && prev.status === 'streaming') prev.status = 'done';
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
    if (payload?.nextRunId) attachRunStream(payload.nextRunId, 0);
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
    if (!msg.text && !msg.lanes && typeof payload?.text === 'string') msg.text = payload.text;
    if (payload?.error && !msg.error) msg.error = String(payload.error);
    msg.status = payload?.stopped ? 'stopped' : payload?.error ? 'error' : 'done';
    if (payload?.stopped || !state.queuedItems.length) {
      state.activeRunId = null;
      state.queuedItems = [];
      closeStream();
      updateComposerState();
      refreshSessions({ silent: true });
    }
    renderMessages();
    return;
  } else if (type === 'error') {
    msg.statusText = '';
    msg.status = 'error';
    msg.error = payload?.message || payload?.error || 'Turn failed.';
    state.activeRunId = null;
    state.queuedItems = [];
    closeStream();
    updateComposerState();
    refreshSessions({ silent: true });
    renderMessages();
    return;
  }

  scheduleMessagesRender();
}

function attachRunStream(runId, afterEventId = 0) {
  closeStream();
  state.activeRunId = runId;
  state.lastEventId = afterEventId;
  updateComposerState();

  state.streamSource = api.openRunStream(runId, {
    afterEventId,
    onEvent: (type, data, lastId) => handleStreamEvent(type, data, lastId),
    onOpen: () => setOffline(false),
    onError: () => {
      if (!state.activeRunId) {
        closeStream();
        return;
      }
      state.streamSource?.close();
      state.streamSource = null;
      setOffline(true, 'Connection interrupted — reconnecting…');
    },
  });
}

async function sendPrompt({ delivery = 'default' } = {}) {
  const text = el.promptInput.value.trim();
  const readyAtts = state.pendingAttachments.filter((a) => !a.uploading && a.id);
  const uploadingAtts = state.pendingAttachments.some((a) => a.uploading);
  if ((!text && readyAtts.length === 0) || uploadingAtts || !state.folder) return;

  if (voiceController && voiceController.getState() !== 'idle') {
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

  function restoreUnsent() {
    if (!sameRoom() || el.promptInput.value || state.pendingAttachments.length) return;
    el.promptInput.value = snapshotText;
    state.pendingAttachments = snapshotAtts.map((a) => ({ ...a, localId: a.id, uploading: false }));
    autoResizeTextarea();
    renderAttachmentsStrip();
    updateComposerState();
    saveCurrentDraft({ immediate: true });
  }

  function clearComposerUi() {
    el.promptInput.value = '';
    clearPendingAttachmentsUi();
    autoResizeTextarea();
    updateComposerState();
  }

  // Active run: steer mid-turn or queue after turn
  if (state.activeRunId) {
    const runId = state.activeRunId;
    clearComposerUi();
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
      renderSessionsLists();
      if (Array.isArray(res.queue)) state.queuedItems = res.queue;
      if (res.delivery === 'steer') {
        const alreadyShown = state.messages
          .slice(-3)
          .some((m) => m.role === 'user' && m.text === text && (m.attachments?.length || 0) === snapshotAtts.length);
        if (!alreadyShown) {
          const last = state.messages[state.messages.length - 1];
          if (last && last.role === 'assistant' && last.status === 'streaming' && (last.text || last.tools?.length)) {
            last.status = 'done';
            state.messages.push({ role: 'user', text, attachments: snapshotAtts, badge: 'Steered', ts: new Date().toISOString() });
            ensureStreamingAssistantMessage();
          } else {
            state.messages.splice(Math.max(0, state.messages.length - 1), 0, {
              role: 'user',
              text,
              attachments: snapshotAtts,
              badge: 'Steered',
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
        restoreUnsent();
        // Fall through to send fresh turn immediately
      } else {
        restoreUnsent();
        if (err.data?.error) showAttachError(err.data.error);
        else if (!err.status) setOffline(true);
        return;
      }
    }
  }

  const eng = getSelectedEngine();
  if (!eng) return;

  const isDesktopMirror =
    state.currentSession?.engine === 'antigravity' &&
    state.currentSession?.sourceApp === 'antigravity-desktop';
  const explicitFork =
    isDesktopMirror &&
    Boolean(state.forkingFromSession) &&
    state.forkingFromSession.id === state.currentSession.id;

  // Strict guard: NEVER silently fork an Antigravity Desktop session
  if (isDesktopMirror && !explicitFork) {
    renderDesktopMirrorDock();
    return;
  }

  clearComposerUi();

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
        title: computeThreadTitle(),
        cwd: state.folder.path,
        sourceApp: eng.id === 'antigravity' ? 'antigravity-cli' : eng.id,
        writable: true,
      };
      saveLastOpenedSession(state.currentSession);
      state.activeDraftKey = getCurrentDraftKey();
    }
    attachRunStream(res.runId, 0);
    refreshSessions({ silent: true });
  } catch (err) {
    if (!sameRoom()) return;
    const last = state.messages[state.messages.length - 1];
    if (last && last.role === 'assistant') {
      last.status = 'error';
      last.error = err.message || 'Could not reach your Mac.';
    }
    state.activeRunId = null;
    restoreUnsent();
    renderMessages({ stickToBottom: true });
    if (err.status !== 401 && !err.status) setOffline(true);
  }
}

/* ---------- Deliberate 2-Step Stop Confirmation ---------- */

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
  el.stopBtn.disabled = true;
  try {
    await api.stopRun(state.activeRunId);
  } catch (err) {
    if (err.data?.error) showAttachError(err.data.error);
    else if (err.status !== 401) setOffline(true);
  } finally {
    el.stopBtn.disabled = false;
    resetStopConfirmState();
    closeSheet(el.stopSheet);
  }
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
}

function closeAllSheets() {
  for (const s of [el.sessionsSheet, el.folderSheet, el.engineSheet, el.carTripSheet, el.stopSheet, el.pairSheet]) {
    closeSheet(s);
  }
}

function renderFolderOptions(filterText = '') {
  const q = String(filterText).trim().toLowerCase();
  const matches = state.folders.filter((f) => {
    if (!q) return true;
    return f.name.toLowerCase().includes(q) || (f.label || '').toLowerCase().includes(q);
  });

  el.folderOptions.innerHTML = matches.length
    ? matches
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
        .join('')
    : `<div class="list-empty">No matching folders.</div>`;
}

function renderEngineSheetContent() {
  const harnessEngines = state.engines.filter((e) => e.id !== 'raw');
  const currentEngine = getSelectedEngine();
  const currentModel = getSelectedModel(currentEngine);
  const isRaw = state.mode === 'raw';

  el.engineChoicesSection.classList.toggle('hidden', harnessEngines.length === 0);
  el.engineChoices.innerHTML = harnessEngines
    .map((eng) => {
      const selected = !isRaw && currentEngine && eng.id === currentEngine.id;
      return `
        <button class="engine-choice ${selected ? 'selected' : ''}" type="button" data-pick-engine="${escapeHtml(eng.id)}" title="${escapeHtml(eng.detail || '')}">
          <div class="engine-choice-top">
            <span class="status-dot ${eng.ok ? '' : 'warn'}"></span>
            <span>${escapeHtml(SHORT_ENGINE_LABELS[eng.id] || eng.label || eng.id)}</span>
          </div>
          <div class="engine-choice-detail">${escapeHtml(shortAuthBadge(eng))}</div>
        </button>
      `;
    })
    .join('');

  el.rawEngineToggleBtn.classList.toggle('selected', isRaw);
  el.rawEngineToggleState.textContent = isRaw ? 'Active' : 'Off';
  el.rawOptionsPanel.classList.toggle('hidden', !isRaw);
  el.rawIncludeContext.checked = Boolean(state.rawOptions.includeContext);
  el.rawParallel.checked = Boolean(state.rawOptions.parallel);

  const models = Array.isArray(currentEngine?.models) ? currentEngine.models : [];
  el.modelChoices.innerHTML = models.length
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
    : `<div class="list-empty">Default model</div>`;

  const efforts = Array.isArray(currentModel?.efforts) ? currentModel.efforts : [];
  el.effortChoicesSection.classList.toggle('hidden', efforts.length === 0);
  el.effortChoices.innerHTML = efforts
    .map(
      (ef) =>
        `<button class="effort-chip ${state.effort === ef ? 'selected' : ''}" type="button" data-pick-effort="${escapeHtml(ef)}">${escapeHtml(ef)}</button>`,
    )
    .join('');
}

/* ---------- Car Trip Sheet & Live Polling ---------- */

function renderCarTripSheet() {
  const ct = state.carTrip;
  const s = ct.status;
  if (!s) {
    el.carTripBody.innerHTML = `<div class="list-empty">Reading Mac status…</div>`;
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
  const powerDraw =
    t.systemPowerWatts !== null && t.systemPowerWatts !== undefined ? `${t.systemPowerWatts}W draw` : 'Fanless Mac';

  const screenVal = t.displayAwake === false ? 'Off' : t.displayAwake === true ? 'Awake' : '—';
  const screenSub = t.displayAwake === false ? 'Backlight off' : 'Turns off on lid shut';

  const installHtml = !s.helperInstalled
    ? `
      <div class="ct-install-box">
        <strong>One-time Mac setup needed</strong>
        <div>Run once in Terminal so Think can toggle lid-shut sleep without password prompts:</div>
        <div class="ct-cmd-row">
          <code class="ct-cmd">${escapeHtml(s.installCommand || '')}</code>
          <button class="btn-subtle" type="button" data-ct-action="copy-install">Copy</button>
        </div>
        <div><button class="btn-subtle" type="button" data-ct-action="refresh">I ran it — Re-check</button></div>
      </div>
    `
    : '';

  const revertHtml = s.lastAutoRevert
    ? `<div class="inline-notice warn"><span><strong>Auto-reverted (${escapeHtml(formatAgo(s.lastAutoRevert.at))}):</strong> ${escapeHtml(s.lastAutoRevert.reason)}</span></div>`
    : '';

  const errHtml = ct.errorMsg ? `<div class="inline-notice danger"><span>${escapeHtml(ct.errorMsg)}</span></div>` : '';

  const heroActions = s.active
    ? `
      <button class="ct-btn-main turn-off" type="button" data-ct-action="disable" ${ct.busy ? 'disabled' : ''}>
        ${ct.busy ? 'Updating…' : 'Turn Off Car Trip'}
      </button>
      <button class="ct-btn-sec" type="button" data-ct-action="sleep-display" ${ct.busy ? 'disabled' : ''}>
        Sleep Screen
      </button>
    `
    : `
      <button class="ct-btn-main" type="button" data-ct-action="enable" ${ct.busy || !s.helperInstalled ? 'disabled' : ''}>
        ${ct.busy ? 'Enabling…' : 'Enable Car Trip Mode'}
      </button>
    `;

  el.carTripBody.innerHTML = `
    <div class="ct-hero ${s.active ? 'active' : ''}">
      <div class="ct-hero-top">
        <div class="ct-badge">
          ${s.active ? '<span class="live-dot tiny"></span>' : ''}
          <span>${s.active ? 'Car Trip Mode ON' : 'Car Trip Mode OFF'}</span>
        </div>
        <span class="ct-countdown">${s.active ? escapeHtml(formatDuration(s.remainingSec)) : 'Normal Mac sleep'}</span>
      </div>
      <p class="ct-hero-sub">
        ${
          s.active
            ? 'MacBook stays awake with lid shut. Sleep auto-restores if battery runs low, heat rises, or timer ends.'
            : 'Keeps your MacBook reachable with the lid shut in the car, protected by battery, thermal, and timer fail-safes.'
        }
      </p>
      <div class="ct-actions">${heroActions}</div>
    </div>

    ${errHtml}
    ${installHtml}
    ${revertHtml}

    <div class="ct-stats">
      <div class="ct-stat">
        <span class="ct-stat-label">Power</span>
        <span class="ct-stat-val ${t.externalConnected ? 'ok' : ''}">${escapeHtml(pct)}${t.externalConnected ? ' ⚡' : ''}</span>
        <span class="ct-stat-sub">${escapeHtml(powerSource)}</span>
      </div>
      <div class="ct-stat">
        <span class="ct-stat-label">Lid</span>
        <span class="ct-stat-val ${t.lidClosed && t.sleepDisabled ? 'ok' : ''}">${escapeHtml(lidVal)}</span>
        <span class="ct-stat-sub">${escapeHtml(lidSub)}</span>
      </div>
      <div class="ct-stat">
        <span class="ct-stat-label">Thermal</span>
        <span class="ct-stat-val ${escapeHtml(thermalSeverity)}">${escapeHtml(thermalLabel)}</span>
        <span class="ct-stat-sub">${escapeHtml(powerDraw)}</span>
      </div>
      <div class="ct-stat">
        <span class="ct-stat-label">Display</span>
        <span class="ct-stat-val">${escapeHtml(screenVal)}</span>
        <span class="ct-stat-sub">${escapeHtml(screenSub)}</span>
      </div>
    </div>

    <div class="ct-guards">
      <div class="ct-guard-row">
        <div>
          <div class="ct-guard-label">Auto-off timer</div>
          <div class="ct-guard-hint">Restores normal sleep automatically</div>
        </div>
        <div class="chip-row">
          ${DURATION_CHOICES.map((h) => `<button class="ct-chip ${ct.selectedHours === h ? 'selected' : ''}" type="button" data-ct-hours="${h}">${h}h</button>`).join('')}
        </div>
      </div>

      <div class="ct-guard-row">
        <div>
          <div class="ct-guard-label">Unplugged battery floor</div>
          <div class="ct-guard-hint">Reverts sleep if unplugged &amp; low</div>
        </div>
        <div class="chip-row">
          ${BATTERY_FLOOR_CHOICES.map((f) => `<button class="ct-chip ${ct.selectedFloor === f ? 'selected' : ''}" type="button" data-ct-floor="${f}">${f}%</button>`).join('')}
        </div>
      </div>

      <label class="check-row">
        <input id="carTripDisplayOffCheck" type="checkbox" ${ct.sleepDisplayOnLidClose ? 'checked' : ''}>
        <span>Power down internal screen when lid shuts</span>
      </label>
    </div>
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
    renderCarTripChip();
    if (!el.carTripSheet.classList.contains('hidden')) renderCarTripSheet();
  } catch (err) {
    if (!silent && err.status !== 401) {
      state.carTrip.errorMsg = err.message || 'Could not reach Mac.';
      renderCarTripSheet();
    }
  }
}

async function handleCarTripAction(action, targetBtn) {
  const ct = state.carTrip;
  if (action === 'copy-install') {
    const cmd = ct.status?.installCommand || '';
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
    ct.errorMsg = '';
    await refreshCarTrip({ silent: false });
    return;
  }

  ct.busy = true;
  ct.errorMsg = '';
  renderCarTripSheet();
  try {
    if (action === 'enable') {
      ct.status = await api.enableCarTrip({
        durationHours: ct.selectedHours,
        batteryFloor: ct.selectedFloor,
        sleepDisplayOnLidClose: ct.sleepDisplayOnLidClose,
      });
    } else if (action === 'disable') {
      ct.status = await api.disableCarTrip();
    } else if (action === 'sleep-display') {
      await api.sleepDisplay();
      await refreshCarTrip({ silent: true });
    }
  } catch (err) {
    ct.errorMsg = err.message || 'Action failed.';
  } finally {
    ct.busy = false;
    renderCarTripChip();
    renderCarTripSheet();
  }
}

function startCarTripPolling() {
  if (state.carTrip.pollTimer) return;
  state.carTrip.pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && !state.offline) {
      refreshCarTrip({ silent: true });
    }
  }, CARTRIP_POLL_MS);
}

/* ---------- Pair / Devices Sheet ---------- */

async function openPairSheet() {
  closeSheet(el.sessionsSheet);
  el.pairSheetTitle.textContent = state.auth.isLocal ? 'Pair Phone' : 'Paired Devices';
  el.pairQrSection.classList.toggle('hidden', !state.auth.isLocal);
  openSheet(el.pairSheet);
  const jobs = [loadDevicesList()];
  if (state.auth.isLocal) jobs.push(loadFreshQrCode());
  await Promise.all(jobs);
}

async function loadFreshQrCode() {
  el.pairQrStage.innerHTML = '<div class="list-empty">Generating QR…</div>';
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
      el.pairNotice.textContent = 'Tunnel URL not configured — QR points to localhost.';
      el.pairNotice.classList.remove('hidden');
    }
  } catch (err) {
    el.pairQrStage.innerHTML = `<div class="list-empty">${escapeHtml(err.message || 'Could not create QR')}</div>`;
  }
}

function updatePairCountdown() {
  const rem = Math.max(0, Math.floor((state.pairExpiresAtMs - Date.now()) / 1000));
  if (rem <= 0) {
    el.pairCountdown.textContent = 'Expired — tap Fresh QR';
    clearInterval(state.pairCountdownTimer);
    state.pairCountdownTimer = null;
    return;
  }
  el.pairCountdown.textContent = `Expires in ${Math.floor(rem / 60)}:${String(rem % 60).padStart(2, '0')}`;
}

async function loadDevicesList() {
  try {
    const data = await api.getDevices();
    const devices = Array.isArray(data.devices) ? data.devices : [];
    if (!devices.length) {
      el.devicesList.innerHTML = '<div class="list-empty">No paired devices yet.</div>';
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
    el.devicesList.innerHTML = '<div class="list-empty">Could not load devices.</div>';
  }
}

/* ---------- Textarea Auto-Resize & Scroll ---------- */

function autoResizeTextarea() {
  if (!el.promptInput.value || el.promptInput.offsetParent === null) {
    el.promptInput.style.height = '';
    el.promptInput.style.overflowY = 'hidden';
    return;
  }
  el.promptInput.style.height = 'auto';
  const next = Math.min(el.promptInput.scrollHeight, 156);
  el.promptInput.style.height = next > 0 ? `${next}px` : '';
  el.promptInput.style.overflowY = el.promptInput.scrollHeight > 156 ? 'auto' : 'hidden';
}

function scrollComposerToBottom() {
  const ta = el.promptInput;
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

/* ---------- Event Wiring ---------- */

function handleSessionListClick(ev) {
  const item = ev.target.closest('.session-item');
  if (!item) return;
  const targetCwd = item.dataset.sessionCwd || '';
  if (targetCwd && state.folder && targetCwd !== state.folder.path) {
    const matched = state.folders.find((f) => f.path === targetCwd);
    if (matched) {
      state.folder = matched;
      localStorage.setItem('think:lastFolder', matched.name);
      renderContextRail();
      refreshSessions({ silent: true });
    }
  }
  openSession(item.dataset.sessionEngine, item.dataset.sessionId);
}

function handleFilterBarClick(ev) {
  const btn = ev.target.closest('.filter-chip');
  if (!btn) return;
  state.engineFilter = btn.dataset.engine || '';
  renderEngineFilterBars();
  refreshSessions();
}

function wireEvents() {
  el.lockedRetryBtn.addEventListener('click', () => bootstrap());
  el.offlineRetryBtn.addEventListener('click', () => checkConnectionAndResume());

  // Context Rail Chips (all bottom thumb zone!)
  el.threadsChip.addEventListener('click', () => {
    el.sheetSessionSearch.value = state.sessionQuery;
    renderSessionsLists();
    openSheet(el.sessionsSheet);
    refreshSessions({ silent: true });
  });

  el.folderChip.addEventListener('click', () => {
    el.folderSearchInput.value = '';
    renderFolderOptions('');
    openSheet(el.folderSheet);
  });

  el.modeChip.addEventListener('click', () => {
    toggleChatCodeMode();
  });

  el.modelChip.addEventListener('click', () => {
    renderEngineSheetContent();
    openSheet(el.engineSheet);
  });

  el.carTripChip.addEventListener('click', () => {
    state.carTrip.errorMsg = '';
    renderCarTripSheet();
    openSheet(el.carTripSheet);
    refreshCarTrip({ silent: false });
  });

  // Desktop Rail & Sessions Sheet
  el.railNewChatBtn.addEventListener('click', startNewChat);
  el.sheetNewChatBtn.addEventListener('click', startNewChat);
  el.railPairBtn.addEventListener('click', openPairSheet);
  el.sheetPairBtn.addEventListener('click', openPairSheet);
  el.refreshQrBtn.addEventListener('click', loadFreshQrCode);

  const syncSearch = (val) => {
    state.sessionQuery = val;
    if (el.railSearchInput.value !== val) el.railSearchInput.value = val;
    if (el.sheetSessionSearch.value !== val) el.sheetSessionSearch.value = val;
    renderSessionsLists();
  };
  el.railSearchInput.addEventListener('input', () => syncSearch(el.railSearchInput.value));
  el.sheetSessionSearch.addEventListener('input', () => syncSearch(el.sheetSessionSearch.value));

  el.railEngineFilters.addEventListener('click', handleFilterBarClick);
  el.sheetEngineFilters.addEventListener('click', handleFilterBarClick);
  el.railSessionList.addEventListener('click', handleSessionListClick);
  el.sheetSessionList.addEventListener('click', handleSessionListClick);

  // Folder Sheet
  el.folderSearchInput.addEventListener('input', () => renderFolderOptions(el.folderSearchInput.value));
  el.folderOptions.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('.folder-option');
    if (!btn) return;
    const folder = state.folders.find((f) => f.name === btn.dataset.folderName);
    if (!folder) return;
    localStorage.setItem('think:lastFolder', folder.name);
    closeSheet(el.folderSheet);
    await selectFolder(folder, { loadSessions: true });
  });

  // Engine / Model / Effort Sheet
  el.engineSheet.addEventListener('click', async (ev) => {
    const engBtn = ev.target.closest('[data-pick-engine]');
    if (engBtn) {
      const picked = engBtn.dataset.pickEngine;
      if (picked === 'raw') {
        state.mode = state.mode === 'raw' ? (state.folder?.defaultMode || 'think') : 'raw';
        syncEngineSelectionForMode(state.mode === 'raw' ? 'raw' : null, null, null);
      } else {
        if (state.mode === 'raw') state.mode = state.folder?.defaultMode || 'think';
        syncEngineSelectionForMode(picked, null, null);
      }
      renderEngineSheetContent();
      renderContextRail();
      if (!state.messages.length) renderMessages();
      await persistFolderPrefs();
      return;
    }

    const modBtn = ev.target.closest('[data-pick-model]');
    if (modBtn) {
      syncEngineSelectionForMode(state.engineId, modBtn.dataset.pickModel, state.effort);
      renderEngineSheetContent();
      renderContextRail();
      if (!state.messages.length) renderMessages();
      await persistFolderPrefs();
      return;
    }

    const efBtn = ev.target.closest('[data-pick-effort]');
    if (efBtn) {
      state.effort = efBtn.dataset.pickEffort;
      renderEngineSheetContent();
      renderContextRail();
      await persistFolderPrefs();
    }
  });

  el.rawIncludeContext.addEventListener('change', () => {
    state.rawOptions.includeContext = el.rawIncludeContext.checked;
    persistFolderPrefs();
  });

  el.rawParallel.addEventListener('change', () => {
    state.rawOptions.parallel = el.rawParallel.checked;
    persistFolderPrefs();
  });

  // Car Trip Sheet
  el.carTripBody.addEventListener('click', (ev) => {
    const actionBtn = ev.target.closest('[data-ct-action]');
    if (actionBtn) {
      handleCarTripAction(actionBtn.dataset.ctAction, actionBtn);
      return;
    }
    const hBtn = ev.target.closest('[data-ct-hours]');
    if (hBtn) {
      state.carTrip.selectedHours = Number(hBtn.dataset.ctHours);
      renderCarTripSheet();
      return;
    }
    const fBtn = ev.target.closest('[data-ct-floor]');
    if (fBtn) {
      state.carTrip.selectedFloor = Number(fBtn.dataset.ctFloor);
      renderCarTripSheet();
    }
  });

  el.carTripBody.addEventListener('change', (ev) => {
    if (ev.target && ev.target.id === 'carTripDisplayOffCheck') {
      state.carTrip.sleepDisplayOnLidClose = ev.target.checked;
    }
  });

  // Devices Revoke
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

  // Messages Copy Code + Activity Disclosure Memory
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

  el.messagesContainer.addEventListener(
    'toggle',
    (ev) => {
      const det = ev.target;
      if (det && det.matches && det.matches('details.activity-details')) {
        const idx = Number(det.dataset.activityIdx);
        if (Number.isFinite(idx)) {
          if (det.open) state.openActivityIndices.add(idx);
          else state.openActivityIndices.delete(idx);
        }
      }
    },
    true,
  );

  // Sheet Dismissals
  for (const backdrop of [el.sessionsSheet, el.folderSheet, el.engineSheet, el.carTripSheet, el.stopSheet, el.pairSheet]) {
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) closeSheet(backdrop);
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

  // Composer Input, Paste, Attachments & Drag-Drop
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

  el.attachBtn.addEventListener('click', () => el.attachInput.click());
  el.attachInput.addEventListener('change', () => {
    if (el.attachInput.files?.length) uploadAttachmentFiles(el.attachInput.files);
    el.attachInput.value = '';
  });

  el.attachmentsStrip.addEventListener('click', (ev) => {
    const removeBtn = ev.target.closest('[data-remove-att]');
    if (!removeBtn) return;
    const key = removeBtn.dataset.removeAtt;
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
    if (ev.dataTransfer?.files?.length) {
      ev.preventDefault();
      uploadAttachmentFiles(ev.dataTransfer.files);
    }
  });

  // Send, Queue, Stop & Desktop Fork
  el.promptInput.addEventListener('keydown', (ev) => {
    const isMobile = window.matchMedia('(max-width: 899px)').matches;
    if (ev.key === 'Enter' && !ev.shiftKey && !isMobile) {
      ev.preventDefault();
      sendPrompt({ delivery: 'default' });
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

  el.stopBtn.addEventListener('click', openStopSheet);
  el.stopKeepRunningBtn.addEventListener('click', () => closeSheet(el.stopSheet));
  el.stopConfirmActionBtn.addEventListener('click', handleStopConfirmClick);

  el.forkToThinkBtn.addEventListener('click', () => {
    if (!state.currentSession) return;
    const match =
      state.sessions.find((s) => s.id === state.currentSession.id && s.engine === state.currentSession.engine) ||
      state.activeSessions.find((s) => s.id === state.currentSession.id && s.engine === state.currentSession.engine);
    state.forkingFromSession = {
      id: state.currentSession.id,
      engine: state.currentSession.engine,
      title: match?.title || state.currentSession.title || 'Antigravity Desktop',
    };
    loadDraftForCurrentChat();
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
    loadDraftForCurrentChat();
  });

  // Crash-Proof Draft Persistence & Online/Visibility Sync
  window.addEventListener('pagehide', () => saveCurrentDraft({ immediate: true, useBeacon: true }));
  window.addEventListener('beforeunload', () => saveCurrentDraft({ immediate: true, useBeacon: true }));
  el.promptInput.addEventListener('blur', () => saveCurrentDraft({ immediate: true }));

  window.addEventListener('online', () => checkConnectionAndResume());
  window.addEventListener('offline', () => setOffline(true, 'No internet — waiting to reconnect…'));

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      saveCurrentDraft({ immediate: true, useBeacon: true });
    } else if (document.visibilityState === 'visible') {
      checkConnectionAndResume();
      refreshCarTrip({ silent: true });
    }
  });
}

/* ---------- Bootstrap ---------- */

async function bootstrap() {
  try {
    const data = await api.bootstrap();
    el.lockedView.classList.add('hidden');
    el.appShell.classList.remove('hidden');

    state.presets = data.presets || {};
    state.folders = Array.isArray(data.folders) ? data.folders : [];
    state.engines = Array.isArray(data.engines) ? data.engines : [];
    state.activeRuns = Array.isArray(data.activeRuns) ? data.activeRuns : [];
    state.publicUrl = data.publicUrl || null;
    state.auth = data.auth || { isLocal: false, device: null };
    drafts.mergeServer(data.drafts);

    const pairLabel = state.auth.isLocal ? 'Pair Phone' : 'Devices';
    el.railPairLabel.textContent = pairLabel;
    el.sheetPairLabel.textContent = pairLabel;

    renderEngineFilterBars();

    const savedFolderName = localStorage.getItem('think:lastFolder');
    const lastSession = readLastOpenedSession();
    const initialFolder =
      state.folders.find((f) => f.name === savedFolderName) ||
      (lastSession?.cwd ? state.folders.find((f) => f.path === lastSession.cwd) : null) ||
      state.folders.find((f) => f.isRoot) ||
      state.folders[0];

    await selectFolder(initialFolder, { loadSessions: true, preserveLastSession: true });

    if (lastSession?.id && lastSession?.engine) {
      const exists =
        state.sessions.some((s) => s.id === lastSession.id && s.engine === lastSession.engine) ||
        state.activeSessions.some((s) => s.id === lastSession.id && s.engine === lastSession.engine) ||
        drafts.has(drafts.sessionKey(lastSession.engine, lastSession.id));
      if (exists) {
        await openSession(lastSession.engine, lastSession.id);
      }
    }

    refreshCarTrip({ silent: true });
    startLivePolling();
    startCarTripPolling();
  } catch (err) {
    if (err.status === 401) {
      showLockedView();
    } else {
      el.appShell.classList.remove('hidden');
      setOffline(true, 'Waiting for your Mac to come online…');
    }
  }
}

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
