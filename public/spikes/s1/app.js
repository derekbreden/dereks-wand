import {
  createVoiceController,
  SHORT_ENGINE_LABELS,
  getModeLabel,
  escapeHtml,
  formatRelativeTime,
  formatBytesShort,
  formatDuration,
  shortModelLabel,
  shortAuthBadge,
  renderMarkdown,
  createThinkApi,
  createDraftManager,
  readLastOpenedSession,
  saveLastOpenedSession,
  clearLastOpenedSession,
  installVisualViewportVars,
  combineVoiceText,
} from '/spikes/think-client.js';

const DEFAULT_MODE_HINTS = {
  think: 'Full tools · unravel ideas & test multiple readings first',
  build: 'Full tools · execute & ship in this folder',
  raw: 'Zero hidden IDE prompt · direct API',
};

const CARTRIP_DURATION_CHOICES = [2, 6, 12, 24];
const CARTRIP_BATTERY_FLOORS = [20, 25, 35];

const state = {
  view: 'thread', // 'thread' | 'index'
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
  searchQuery: '',
  sessions: [],
  activeSessions: [],
  currentSession: null, // { id, engine, title, cwd, sourceApp, writable }
  messages: [],
  openActivities: new Set(),

  activeRunId: null,
  queuedItems: [],
  streamSource: null,
  lastEventId: 0,
  forkingFromSession: null, // { id, engine, title }

  pendingAttachments: [], // [{ localId, id, name, mimeType, size, isImage, url, previewUrl, uploading }]
  attachErrorTimer: null,
  activeDraftKey: null,

  voiceState: 'idle',
  voicePrefix: '',
  voiceFollowScroll: true,
  programmaticComposerScroll: false,
  voiceErrorTimer: null,

  stopArmed: false,
  stopArmTimer: null,

  folderPickerOpen: false,
  devicesDrawerOpen: false,
  pairCountdownTimer: null,
  pairExpiresAtMs: 0,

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
};

const el = {
  lockedView: document.getElementById('lockedView'),
  lockedRetryBtn: document.getElementById('lockedRetryBtn'),
  appShell: document.getElementById('appShell'),

  // Index View
  indexView: document.getElementById('indexView'),
  indexNewBtn: document.getElementById('indexNewBtn'),
  indexSearchInput: document.getElementById('indexSearchInput'),
  indexFolderChip: document.getElementById('indexFolderChip'),
  indexFolderDot: document.getElementById('indexFolderDot'),
  indexFolderLabel: document.getElementById('indexFolderLabel'),
  engineFilterBar: document.getElementById('engineFilterBar'),
  sessionList: document.getElementById('sessionList'),
  indexStatusBtn: document.getElementById('indexStatusBtn'),
  indexMacDot: document.getElementById('indexMacDot'),
  indexMacText: document.getElementById('indexMacText'),
  indexReturnBtn: document.getElementById('indexReturnBtn'),

  // Thread View & Topbar
  threadView: document.getElementById('threadView'),
  backToIndexBtn: document.getElementById('backToIndexBtn'),
  liveMacDot: document.getElementById('liveMacDot'),
  contextPillBtn: document.getElementById('contextPillBtn'),
  contextTitleRow: document.getElementById('contextTitleRow'),
  contextLiveDot: document.getElementById('contextLiveDot'),
  contextThreadTitle: document.getElementById('contextThreadTitle'),
  contextModeDot: document.getElementById('contextModeDot'),
  contextFolderText: document.getElementById('contextFolderText'),
  contextModeText: document.getElementById('contextModeText'),
  contextEngineSep: document.getElementById('contextEngineSep'),
  contextEngineText: document.getElementById('contextEngineText'),
  contextModelSep: document.getElementById('contextModelSep'),
  contextModelText: document.getElementById('contextModelText'),
  contextCarDot: document.getElementById('contextCarDot'),
  newPageBtn: document.getElementById('newPageBtn'),

  offlineBanner: document.getElementById('offlineBanner'),
  offlineBannerText: document.getElementById('offlineBannerText'),
  offlineRetryBtn: document.getElementById('offlineRetryBtn'),

  messagesScroll: document.getElementById('messagesScroll'),
  messagesContainer: document.getElementById('messagesContainer'),

  // Composer Dock
  readOnlyFooter: document.getElementById('readOnlyFooter'),
  readOnlyDot: document.getElementById('readOnlyDot'),
  readOnlyTitle: document.getElementById('readOnlyTitle'),
  forkToThinkBtn: document.getElementById('forkToThinkBtn'),
  forkBanner: document.getElementById('forkBanner'),
  forkBannerLabel: document.getElementById('forkBannerLabel'),
  cancelForkBtn: document.getElementById('cancelForkBtn'),
  queueTray: document.getElementById('queueTray'),
  voiceBar: document.getElementById('voiceBar'),
  voiceBarText: document.getElementById('voiceBarText'),
  voiceMeterFill: document.getElementById('voiceMeterFill'),
  voiceCancelBtn: document.getElementById('voiceCancelBtn'),
  attachError: document.getElementById('attachError'),
  composerForm: document.getElementById('composerForm'),
  attachmentsStrip: document.getElementById('attachmentsStrip'),
  promptInput: document.getElementById('promptInput'),
  attachBtn: document.getElementById('attachBtn'),
  micBtn: document.getElementById('micBtn'),
  stopBtn: document.getElementById('stopBtn'),
  queueBtn: document.getElementById('queueBtn'),
  sendBtn: document.getElementById('sendBtn'),
  attachInput: document.getElementById('attachInput'),

  // Unified Context Sheet
  contextSheet: document.getElementById('contextSheet'),
  closeContextSheetBtn: document.getElementById('closeContextSheetBtn'),
  modeSegBtns: Array.from(document.querySelectorAll('.mode-seg-btn')),
  sheetModeHint: document.getElementById('sheetModeHint'),
  toggleFolderPickerBtn: document.getElementById('toggleFolderPickerBtn'),
  currentFolderRow: document.getElementById('currentFolderRow'),
  sheetFolderDot: document.getElementById('sheetFolderDot'),
  sheetFolderName: document.getElementById('sheetFolderName'),
  sheetFolderChevron: document.getElementById('sheetFolderChevron'),
  folderPickerWrap: document.getElementById('folderPickerWrap'),
  folderSearchInput: document.getElementById('folderSearchInput'),
  folderOptions: document.getElementById('folderOptions'),
  engineChoices: document.getElementById('engineChoices'),
  modelChoices: document.getElementById('modelChoices'),
  effortSection: document.getElementById('effortSection'),
  effortChoices: document.getElementById('effortChoices'),
  rawRowWrap: document.getElementById('rawRowWrap'),
  rawToggleBtn: document.getElementById('rawToggleBtn'),
  rawToggleState: document.getElementById('rawToggleState'),
  rawOptionsWrap: document.getElementById('rawOptionsWrap'),
  rawIncludeContext: document.getElementById('rawIncludeContext'),
  rawParallel: document.getElementById('rawParallel'),
  carTripRefreshBtn: document.getElementById('carTripRefreshBtn'),
  carTripContainer: document.getElementById('carTripContainer'),
  toggleDevicesBtn: document.getElementById('toggleDevicesBtn'),
  devicesNavLabel: document.getElementById('devicesNavLabel'),
  devicesNavChevron: document.getElementById('devicesNavChevron'),
  devicesDrawer: document.getElementById('devicesDrawer'),
  pairQrStage: document.getElementById('pairQrStage'),
  pairCountdown: document.getElementById('pairCountdown'),
  refreshQrBtn: document.getElementById('refreshQrBtn'),
  pairNotice: document.getElementById('pairNotice'),
  devicesList: document.getElementById('devicesList'),

  // Stop Confirm Sheet
  stopConfirmSheet: document.getElementById('stopConfirmSheet'),
  stopKeepRunningBtn: document.getElementById('stopKeepRunningBtn'),
  stopConfirmActionBtn: document.getElementById('stopConfirmActionBtn'),
};

const drafts = createDraftManager();
let voiceController = null;

const api = createThinkApi({
  onAuthRequired: () => showLockedView(),
  onOnlineChange: (online) => {
    if (online && state.offline) setOffline(false);
  },
});

/* ---------- Navigation View Stack ---------- */

function setView(nextView) {
  state.view = nextView === 'index' ? 'index' : 'thread';
  el.appShell.dataset.view = state.view;
  if (state.view === 'index') {
    el.promptInput?.blur();
    updateIndexReturnButton();
  }
}

function updateIndexReturnButton() {
  if (!el.indexReturnBtn) return;
  const hasCurrent = Boolean(state.currentSession || state.messages.length > 0 || el.promptInput?.value.trim());
  el.indexReturnBtn.classList.toggle('hidden', !hasCurrent);
}

/* ---------- Offline / Reconnect ---------- */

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
    if (!health || health.error) throw new Error('Health check failed');
    const wasOffline = state.offline;
    setOffline(false);
    api
      .getDrafts()
      .then((d) => {
        if (d?.drafts) {
          drafts.mergeServer(d.drafts);
          renderSessionsList();
        }
      })
      .catch(() => {});
    if (wasOffline) {
      if (state.activeRunId && !state.streamSource) {
        attachRunStream(state.activeRunId, state.lastEventId);
      } else {
        await refreshSessions();
      }
      refreshCarTrip({ silent: true });
    }
  } catch {
    setOffline(true);
  }
}

/* ---------- Engine / Preset Selection ---------- */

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

/* ---------- Topbar Context Pill & Mode Rendering ---------- */

function resolveCurrentThreadMeta() {
  const sess = state.currentSession;
  const matched = sess
    ? state.sessions.find((s) => s.id === sess.id && s.engine === sess.engine) ||
      state.activeSessions.find((s) => s.id === sess.id && s.engine === sess.engine) ||
      null
    : null;
  const hasThread = Boolean(sess || state.messages.length > 0);
  let title = matched?.title || sess?.title || '';
  if (!title && state.messages.length > 0) {
    const firstUser = state.messages.find((m) => m.role === 'user' && m.text && m.text.trim());
    if (firstUser) {
      title = firstUser.text.replace(/^@\[Quote\]\s*/g, '').split('\n')[0].trim().slice(0, 72);
    }
  }
  if (!title && hasThread) title = 'Untitled page';
  const isRunning = Boolean(state.activeRunId || matched?.running);
  return { hasThread, title, isRunning };
}

function renderContextPill() {
  document.body.dataset.mode = state.mode;
  const folder = state.folder;
  const compactFolder = folder ? (folder.isRoot ? 'Developer' : folder.name) : 'Developer';
  const fullFolder = folder ? (folder.isRoot ? 'All ~/Developer' : `~/Developer/${folder.name}`) : '~/Developer';
  const modeLabel = getModeLabel(state.mode, state.presets);
  const eng = getSelectedEngine();
  const model = getSelectedModel(eng);
  const shortEng = eng ? SHORT_ENGINE_LABELS[eng.id] || eng.label || eng.id : '';
  const shortMod = shortModelLabel(model);

  // Avoid stuttering "Raw · Raw" when mode === 'raw'
  const showEng = Boolean(shortEng && shortEng.toLowerCase() !== modeLabel.toLowerCase());
  const showMod = Boolean(shortMod && shortMod.toLowerCase() !== shortEng.toLowerCase());

  const { hasThread, title, isRunning } = resolveCurrentThreadMeta();
  el.contextPillBtn.classList.toggle('has-thread', hasThread);
  el.contextTitleRow.classList.toggle('hidden', !hasThread);
  el.contextThreadTitle.textContent = title;
  el.contextLiveDot.classList.toggle('hidden', !(hasThread && isRunning));
  el.newPageBtn.classList.toggle('hidden', !hasThread);

  el.contextModeDot.className = `mode-dot ${state.mode}`;
  el.contextFolderText.textContent = compactFolder;
  el.contextModeText.textContent = modeLabel;

  el.contextEngineText.textContent = shortEng;
  el.contextEngineSep.classList.toggle('hidden', !showEng);
  el.contextEngineText.classList.toggle('hidden', !showEng);

  el.contextModelText.textContent = shortMod;
  el.contextModelSep.classList.toggle('hidden', !showMod);
  el.contextModelText.classList.toggle('hidden', !showMod);

  el.indexFolderDot.className = `mode-dot ${state.mode}`;
  el.indexFolderLabel.textContent = compactFolder;
  el.sheetFolderDot.className = `mode-dot ${state.mode}`;
  el.sheetFolderName.textContent = fullFolder;

  renderCarTripDot();
}

function renderCarTripDot() {
  const s = state.carTrip.status;
  const t = s?.telemetry;
  let dotClass = 'ctx-car-dot hidden';
  let indexDotClass = 'mac-status-dot';
  let indexLabel = 'Mac & Context';

  if (s && t) {
    const pct = t.batteryPercent !== null && t.batteryPercent !== undefined ? `${t.batteryPercent}%` : '';
    const bolt = t.externalConnected ? '⚡' : '';
    const isHot = t.thermal?.level !== null && t.thermal?.level >= 2;
    const isLow = t.externalConnected === false && t.batteryPercent !== null && t.batteryPercent <= (s.batteryFloor || 25);

    if (isHot || isLow) {
      dotClass = 'ctx-car-dot warn';
      indexDotClass = 'mac-status-dot warn';
    } else if (s.active) {
      dotClass = 'ctx-car-dot active';
      indexDotClass = 'mac-status-dot active';
    }

    if (s.active) {
      indexLabel = `Car Trip · ${pct}${bolt}`;
    } else if (pct) {
      indexLabel = `Mac ${pct}${bolt}`;
    }
  }

  el.contextCarDot.className = dotClass;
  el.indexMacDot.className = indexDotClass;
  el.indexMacText.textContent = indexLabel;
}

/* ---------- Index View Rendering ---------- */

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

function matchesSearch(s, q) {
  if (!q) return true;
  const hay = `${s.title || ''} ${s.cwd || ''} ${s.engine || ''}`.toLowerCase();
  return hay.includes(q);
}

function renderSessionRow(s, { showFolder = false } = {}) {
  const isActive =
    state.currentSession &&
    state.currentSession.id === s.id &&
    state.currentSession.engine === s.engine;
  const engineLabel = SHORT_ENGINE_LABELS[s.engine] || state.engines.find((e) => e.id === s.engine)?.label || s.engine;
  const title = s.title || 'Untitled page';
  const rel = formatRelativeTime(s.updatedAt);
  const folderName = s.cwd ? s.cwd.split('/').pop() : '';
  const hasDraft = drafts.has(drafts.sessionKey(s.engine, s.id)) || drafts.has(drafts.forkKey(s.engine, s.id));
  const isDesktopMirror = s.engine === 'antigravity' && s.sourceApp === 'antigravity-desktop';

  return `
    <button class="session-item ${isActive ? 'active' : ''}" type="button" data-session-id="${escapeHtml(s.id)}" data-session-engine="${escapeHtml(s.engine)}" data-session-cwd="${escapeHtml(s.cwd || '')}">
      <div class="session-title-row">
        ${s.running ? '<span class="live-dot" title="Running now"></span>' : ''}
        <span class="session-title">${escapeHtml(title)}</span>
        ${rel ? `<span class="session-time">${escapeHtml(rel)}</span>` : ''}
      </div>
      <div class="session-meta">
        <span>${escapeHtml(engineLabel)}</span>
        ${showFolder && folderName ? `<span>&middot; ${escapeHtml(folderName)}</span>` : ''}
        ${isDesktopMirror ? '<span class="session-tag session-tag-desktop">Desktop</span>' : ''}
        ${s.running ? '<span class="session-tag session-tag-live">live</span>' : ''}
        ${hasDraft ? '<span class="session-tag session-tag-draft">Draft</span>' : ''}
      </div>
    </button>
  `;
}

function renderSessionsList() {
  const q = state.searchQuery.trim().toLowerCase();
  const activeMap = new Map();

  for (const s of state.activeSessions || []) {
    activeMap.set(`${s.engine}:${s.id}`, s);
  }
  for (const s of state.sessions || []) {
    if (s.running) activeMap.set(`${s.engine}:${s.id}`, s);
  }

  const allLive = Array.from(activeMap.values());
  el.liveMacDot.classList.toggle('hidden', allLive.length === 0);

  const filteredLive = allLive.filter((s) => matchesSearch(s, q));
  const liveKeys = new Set(filteredLive.map((s) => `${s.engine}:${s.id}`));

  const folderThreads = (state.sessions || []).filter(
    (s) => !liveKeys.has(`${s.engine}:${s.id}`) && matchesSearch(s, q),
  );

  const chunks = [];
  if (filteredLive.length > 0) {
    chunks.push(`<div class="session-group-label"><span class="live-dot"></span><span>Live on Mac</span></div>`);
    chunks.push(...filteredLive.map((s) => renderSessionRow(s, { showFolder: true })));
  }

  if (folderThreads.length > 0) {
    const label = state.folder?.isRoot ? 'All ~/Developer' : state.folder?.name || 'Threads';
    chunks.push(`<div class="session-group-label"><span>${escapeHtml(label)}</span></div>`);
    chunks.push(...folderThreads.map((s) => renderSessionRow(s, { showFolder: Boolean(state.folder?.isRoot) })));
  }

  if (!chunks.length) {
    el.sessionList.innerHTML = `<div class="session-empty">${q ? 'No matching threads.' : 'No conversations in this folder yet.'}</div>`;
    return;
  }

  el.sessionList.innerHTML = chunks.join('');
}

/* ---------- Reading Room Rendering ---------- */

function renderMessageAttachmentsHtml(attachments) {
  if (!Array.isArray(attachments) || attachments.length === 0) return '';
  const items = attachments
    .map((att) => {
      const url = att.url || (att.id ? `/api/attachments/${encodeURIComponent(att.id)}` : '');
      if (!url) return '';
      if (att.isImage) {
        return `<a class="msg-att-img-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(att.name || 'Photo')}"><img src="${escapeHtml(url)}" alt="${escapeHtml(att.name || 'Photo')}" loading="lazy" onerror="this.style.display='none'" /></a>`;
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
    if (msg.statusText) {
      summaryText = msg.statusText;
    } else if (lastTool) {
      summaryText = `Working · ${lastTool.name || lastTool.label || 'tool'}`;
    } else if (hasThinking) {
      summaryText = 'Thinking…';
    } else {
      summaryText = 'Responding…';
    }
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
            return `<span class="tool-pill">${escapeHtml(t.name || t.label || 'tool')}${t.detail ? `: ${escapeHtml(String(t.detail).slice(0, 60))}` : ''}${suffix}</span>`;
          })
          .join('')}</div>`
      : '';

  const thinkingHtml = hasThinking ? `<div class="thinking-text">${escapeHtml(msg.thinking)}</div>` : '';
  const hasDetails = Boolean(toolsHtml || thinkingHtml);

  if (!hasDetails) {
    return `<div class="msg-assistant-head"><span class="live-dot"></span><span>${escapeHtml(summaryText)}</span></div>`;
  }

  const isOpen = state.openActivities.has(idx);
  return `
    <details class="activity-details" data-msg-idx="${idx}" ${isOpen ? 'open' : ''}>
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

function renderMessages({ stickToBottom = false } = {}) {
  const nearBottom =
    el.messagesScroll.scrollHeight - el.messagesScroll.scrollTop - el.messagesScroll.clientHeight < 120;

  if (!state.messages.length) {
    const folderLabel = state.folder ? (state.folder.isRoot ? 'All ~/Developer' : `~/Developer/${state.folder.name}`) : '~/Developer';
    const eng = getSelectedEngine();
    const model = getSelectedModel(eng);
    const heading =
      state.mode === 'build'
        ? 'Ready to build'
        : state.mode === 'raw'
          ? 'Direct API'
          : 'What’s on your mind?';
    const engineLine = eng ? `${eng.label || eng.id}${model ? ` · ${model.label || model.id}` : ''}` : '';

    el.messagesContainer.innerHTML = `
      <div class="empty-stage">
        <div class="empty-eyebrow">
          <span class="mode-dot ${escapeHtml(state.mode)}"></span>
          <span>${escapeHtml(getModeLabel(state.mode, state.presets))} &middot; ${escapeHtml(folderLabel)}</span>
        </div>
        <h1 class="empty-heading">${escapeHtml(heading)}</h1>
        ${engineLine ? `<button class="empty-ctx-btn" type="button" data-open-context="1">${escapeHtml(engineLine)}</button>` : ''}
      </div>
    `;
    return;
  }

  el.messagesContainer.innerHTML = state.messages
    .map((msg, idx) => {
      if (msg.role === 'user') {
        const cleanUserText = String(msg.text || '').replace(/^@\[Quote\]\s*/g, '');
        const badgeHtml = msg.badge ? `<div class="msg-user-badge">${escapeHtml(msg.badge)}</div>` : '';
        const attsHtml = renderMessageAttachmentsHtml(msg.attachments);
        const bubbleHtml = cleanUserText
          ? `<div class="msg-user-bubble">${escapeHtml(cleanUserText)}</div>`
          : '';
        return `
          <div class="msg user">
            ${badgeHtml}
            ${attsHtml}
            ${bubbleHtml}
          </div>
        `;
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

      return `
        <div class="msg assistant">
          ${activity}
          ${bodyHtml}
          ${stoppedHtml}
          ${errorHtml}
        </div>
      `;
    })
    .join('');

  if (stickToBottom || nearBottom) {
    el.messagesScroll.scrollTop = el.messagesScroll.scrollHeight;
  }
}

/* ---------- Composer State, Desktop Read-Only Mirror, & Queue ---------- */

function isReadOnlyDesktopSession() {
  return (
    Boolean(state.currentSession) &&
    state.currentSession.engine === 'antigravity' &&
    state.currentSession.sourceApp === 'antigravity-desktop' &&
    !state.activeRunId
  );
}

function renderDesktopMirrorBar() {
  const isDesktop = isReadOnlyDesktopSession();
  const isForking =
    Boolean(state.forkingFromSession) &&
    state.currentSession &&
    state.forkingFromSession.id === state.currentSession.id &&
    state.forkingFromSession.engine === state.currentSession.engine;
  const lockedReadOnly = isDesktop && !isForking;

  el.readOnlyFooter.classList.toggle('hidden', !lockedReadOnly);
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
    el.forkBannerLabel.textContent = `Forking "${title}" · First message starts a new Think chat`;
  }

  el.composerForm.classList.toggle('hidden', lockedReadOnly);
  if (lockedReadOnly) {
    el.voiceBar.classList.add('hidden');
    el.queueTray.classList.add('hidden');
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
            <button class="queue-remove-btn" type="button" data-remove-queue="${escapeHtml(item.id)}" aria-label="Remove queued message">&times;</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function updateComposerState() {
  const running = Boolean(state.activeRunId);
  const hasText = Boolean(el.promptInput.value.trim());
  const readyAtts = state.pendingAttachments.filter((a) => !a.uploading && a.id);
  const uploadingAtts = state.pendingAttachments.some((a) => a.uploading);
  const canSend = (hasText || readyAtts.length > 0) && !uploadingAtts;

  el.promptInput.placeholder = running
    ? 'Steer mid-turn, or Queue for next…'
    : 'Write or dictate a thought…';

  // Fixed slots: Attach + Mic (+ Stop when running) on left; (Queue when running) + Send on right.
  // Never jumps per keystroke!
  el.sendBtn.disabled = !canSend;
  el.sendBtn.title = uploadingAtts
    ? 'Uploading attachment…'
    : running
      ? 'Send at next thinking/tool breakpoint'
      : 'Send message';
  el.sendBtn.setAttribute('aria-label', running ? 'Send at next breakpoint' : 'Send message');

  el.queueBtn.classList.toggle('hidden', !running);
  el.queueBtn.disabled = !canSend;
  el.stopBtn.classList.toggle('hidden', !running);

  if (!running && !el.stopConfirmSheet.classList.contains('hidden')) {
    closeStopSheet();
  }

  renderDesktopMirrorBar();
  renderQueueTray();
  updateIndexReturnButton();
}

/* ---------- Drafts & Attachments ---------- */

function getDraftKey(session = state.currentSession, folder = state.folder) {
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
  const key = state.activeDraftKey || getDraftKey();
  if (!key) return;
  const hadDraft = drafts.has(key);
  drafts.save(
    key,
    { text: el.promptInput.value, attachments: state.pendingAttachments },
    { immediate, useBeacon },
  );
  if (hadDraft !== drafts.has(key)) {
    renderSessionsList();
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
  const nextKey = getDraftKey();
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
            <img src="${escapeHtml(src)}" alt="" onerror="this.style.display='none'" />
            ${att.uploading ? '<div class="att-uploading-badge">…</div>' : ''}
            <button class="att-remove-btn" type="button" data-remove-att="${escapeHtml(key)}" aria-label="Remove attachment">&times;</button>
          </div>
        `;
      }
      return `
        <div class="att-file-chip ${att.uploading ? 'uploading' : ''}" data-att-key="${escapeHtml(key)}">
          <span class="att-file-name" title="${escapeHtml(att.name)}">${escapeHtml(att.name)}</span>
          <span class="att-file-size">${escapeHtml(att.uploading ? 'Uploading…' : formatBytesShort(att.size))}</span>
          <button class="att-remove-btn" type="button" data-remove-att="${escapeHtml(key)}" aria-label="Remove attachment">&times;</button>
        </div>
      `;
    })
    .join('');
}

async function uploadAttachmentFiles(fileList) {
  const files = Array.from(fileList || []).filter(Boolean);
  if (!files.length) return;
  showAttachError('');

  const targetDraftKey = state.activeDraftKey || getDraftKey();
  const remainingSlots = Math.max(0, 10 - state.pendingAttachments.length);
  if (remainingSlots === 0) {
    showAttachError('Maximum 10 attachments per message.');
    return;
  }

  for (const file of files.slice(0, remainingSlots)) {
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
      if ((state.activeDraftKey || getDraftKey()) !== targetDraftKey) {
        const prev = drafts.get(targetDraftKey) || { text: '', attachments: [] };
        drafts.save(
          targetDraftKey,
          { text: prev.text || '', attachments: [...(prev.attachments || []), uploaded].slice(0, 10) },
          { immediate: true },
        );
        renderSessionsList();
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

/* ---------- Folder, Mode, & Sessions ---------- */

async function selectFolder(folderObj, { loadSessions = true, preserveLastSession = false } = {}) {
  if (!folderObj) return;
  if (state.activeDraftKey) prepareForChatSwitch();
  closeStream();
  state.folder = folderObj;
  state.currentSession = null;
  state.forkingFromSession = null;
  state.messages = [];
  state.openActivities.clear();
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

  renderContextPill();
  renderContextSheetContent();
  renderMessages({ stickToBottom: true });
  loadDraftForCurrentChat();

  if (loadSessions) {
    await refreshSessions();
  }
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

async function setMode(nextMode) {
  if (!['think', 'build', 'raw'].includes(nextMode)) return;
  state.mode = nextMode;
  syncEngineSelectionForMode(null, null, null);
  renderContextPill();
  renderContextSheetContent();
  if (!state.messages.length) renderMessages();
  await persistFolderPrefs();
}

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
    renderSessionsList();

    if (state.currentSession) {
      const match =
        state.sessions.find((s) => s.id === state.currentSession.id && s.engine === state.currentSession.engine) ||
        state.activeSessions.find((s) => s.id === state.currentSession.id && s.engine === state.currentSession.engine);
      if (match?.title) state.currentSession.title = match.title;
      if (!state.activeRunId && match?.running) {
        await refreshOpenSessionLive();
      }
      renderDesktopMirrorBar();
      renderContextPill();
    }
  } catch (err) {
    if (!silent && err.status !== 401) setOffline(true);
  }
}

async function refreshOpenSessionLive() {
  if (!state.currentSession || state.activeRunId) return;
  try {
    const data = await api.getSession(state.currentSession);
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
    // Non-fatal silent live refresh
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

async function openSession(engineId, sessionId, { switchView = true } = {}) {
  const alreadyOpen =
    state.currentSession &&
    state.currentSession.id === sessionId &&
    state.currentSession.engine === engineId &&
    state.messages.length > 0;
  if (alreadyOpen && switchView) {
    setView('thread');
    if (!state.activeRunId) refreshOpenSessionLive();
    return;
  }

  prepareForChatSwitch();
  closeStream();
  state.forkingFromSession = null;
  state.openActivities.clear();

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
  renderContextPill();
  renderSessionsList();
  loadDraftForCurrentChat();
  if (switchView) setView('thread');

  try {
    const data = await api.getSession({
      engine: engineId,
      id: sessionId,
      cwd: state.currentSession.cwd || state.folder?.path,
    });
    if (!state.currentSession || state.currentSession.id !== sessionId || state.currentSession.engine !== engineId) {
      return;
    }
    if (data.title) state.currentSession.title = data.title;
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
    renderContextPill();
    updateComposerState();
  } catch (err) {
    if (err.status !== 401) setOffline(true);
  }
}

function startNewPage({ focus = true } = {}) {
  prepareForChatSwitch();
  closeStream();
  state.currentSession = null;
  state.forkingFromSession = null;
  clearLastOpenedSession();
  state.messages = [];
  state.openActivities.clear();
  state.activeRunId = null;
  state.queuedItems = [];
  renderContextPill();
  renderSessionsList();
  renderMessages({ stickToBottom: true });
  loadDraftForCurrentChat();
  setView('thread');
  if (focus) {
    setTimeout(() => el.promptInput?.focus(), 60);
  }
}

/* ---------- Streaming SSE & Sending ---------- */

function closeStream() {
  if (state.streamSource) {
    state.streamSource.close();
    state.streamSource = null;
  }
  state.lastEventId = 0;
}

function ensureStreamingAssistantMessage() {
  const last = state.messages[state.messages.length - 1];
  if (last && last.role === 'assistant' && last.status === 'streaming') {
    return last;
  }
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
        cwd: state.folder?.path || '',
        sourceApp: nextEngine === 'antigravity' ? 'antigravity-cli' : nextEngine,
        writable: true,
      };
      saveLastOpenedSession(state.currentSession);
      const nextKey = getDraftKey();
      if (prevKey && prevKey !== nextKey && (el.promptInput.value.trim() || state.pendingAttachments.length)) {
        const carried = drafts.get(prevKey);
        if (carried) {
          drafts.save(nextKey, carried, { immediate: true });
          drafts.clear(prevKey);
        }
      }
      state.activeDraftKey = nextKey;
      renderDesktopMirrorBar();
      renderContextPill();
      renderSessionsList();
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
    const chunk =
      typeof payload?.text === 'string'
        ? payload.text
        : typeof payload?.delta === 'string'
          ? payload.delta
          : '';
    const lane = payload?.lane || payload?.provider || (payload?.parallel && payload?.model ? payload.model : null);
    if (lane) {
      if (!msg.lanes) msg.lanes = {};
      msg.lanes[lane] = (msg.lanes[lane] || '') + chunk;
    } else {
      msg.text += chunk;
    }
  } else if (type === 'thinking') {
    const chunk =
      typeof payload?.text === 'string'
        ? payload.text
        : typeof payload?.delta === 'string'
          ? payload.delta
          : '';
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
      renderContextPill();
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
    renderContextPill();
    updateComposerState();
    refreshSessions();
  }

  renderMessages();
}

function attachRunStream(runId, afterEventId = 0) {
  closeStream();
  state.activeRunId = runId;
  state.lastEventId = afterEventId;
  renderContextPill();
  updateComposerState();

  state.streamSource = api.openRunStream(runId, {
    afterEventId,
    onEvent: (type, data, evId) => {
      setOffline(false);
      handleStreamEvent(type, data, evId);
    },
    onOpen: () => setOffline(false),
    onError: () => {
      if (!state.activeRunId) {
        closeStream();
        return;
      }
      state.streamSource?.close();
      state.streamSource = null;
      setOffline(true, 'Connection interrupted — reconnecting to your Mac…');
    },
  });
}

async function sendPrompt({ delivery = 'default' } = {}) {
  const text = el.promptInput.value.trim();
  const readyAtts = state.pendingAttachments.filter((a) => !a.uploading && a.id);
  const uploadingAtts = state.pendingAttachments.some((a) => a.uploading);
  if ((!text && readyAtts.length === 0) || uploadingAtts || !state.folder) return;

  if (voiceController && voiceController.getState() === 'recording') {
    voiceController.cancel();
  }

  const draftKey = state.activeDraftKey || getDraftKey();
  const castID = crypto.randomUUID();
  const room = state.currentSession;
  const sameRoom = () => draftKey === (state.activeDraftKey || getDraftKey()) &&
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

  // Active run: steer mid-turn or queue after turn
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
      renderSessionsList();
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
        // Fall through to send as fresh turn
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

  const isDesktopMirror =
    state.currentSession?.engine === 'antigravity' &&
    state.currentSession?.sourceApp === 'antigravity-desktop';
  const explicitFork =
    isDesktopMirror &&
    Boolean(state.forkingFromSession) &&
    state.forkingFromSession.id === state.currentSession.id;

  // Strict guard: never silently fork a read-only Antigravity Desktop session
  if (isDesktopMirror && !explicitFork) {
    renderDesktopMirrorBar();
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
  renderContextPill();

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
        cwd: state.folder.path,
        sourceApp: eng.id === 'antigravity' ? 'antigravity-cli' : eng.id,
        writable: true,
      };
      saveLastOpenedSession(state.currentSession);
      state.activeDraftKey = getDraftKey();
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

/* ---------- 2-Step Stop Confirmation Bottom Sheet ---------- */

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
  el.stopConfirmSheet.dataset.runId = state.activeRunId;
  resetStopConfirmState();
  el.stopConfirmSheet.classList.remove('hidden');
}

function closeStopSheet() {
  el.stopConfirmSheet.classList.add('hidden');
  resetStopConfirmState();
}

async function handleStopConfirmClick() {
  if (!state.activeRunId || el.stopConfirmSheet.dataset.runId !== state.activeRunId) {
    closeStopSheet();
    return;
  }
  if (!state.stopArmed) {
    state.stopArmed = true;
    el.stopConfirmActionBtn.classList.add('armed');
    el.stopConfirmActionBtn.textContent = 'Tap again to confirm stop';
    if (state.stopArmTimer) clearTimeout(state.stopArmTimer);
    state.stopArmTimer = setTimeout(resetStopConfirmState, 4000);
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
    closeStopSheet();
  }
}

/* ---------- Unified Context Bottom Sheet ---------- */

function openContextSheet({ openFolders = false, scrollToSection = null } = {}) {
  state.folderPickerOpen = openFolders;
  renderContextSheetContent();
  el.contextSheet.classList.remove('hidden');
  el.contextPillBtn.setAttribute('aria-expanded', 'true');
  refreshCarTrip({ silent: false });

  if (openFolders) {
    el.folderSearchInput.value = '';
    renderFolderOptions('');
    setTimeout(() => el.folderSearchInput?.focus(), 60);
  }
  if (scrollToSection) {
    const target = document.getElementById(scrollToSection);
    if (target) setTimeout(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  }
}

function closeContextSheet() {
  el.contextSheet.classList.add('hidden');
  el.contextPillBtn.setAttribute('aria-expanded', 'false');
  state.folderPickerOpen = false;
  if (state.pairCountdownTimer) {
    clearInterval(state.pairCountdownTimer);
    state.pairCountdownTimer = null;
  }
}

function renderContextSheetContent() {
  // 1. Mode
  for (const btn of el.modeSegBtns) {
    const active = btn.dataset.mode === state.mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', String(active));
  }
  if (el.sheetModeHint) {
    const preset = state.presets?.[state.mode];
    el.sheetModeHint.textContent = preset?.hint || DEFAULT_MODE_HINTS[state.mode] || preset?.summary || '';
  }

  // 2. Folder
  el.folderPickerWrap.classList.toggle('hidden', !state.folderPickerOpen);
  if (el.toggleFolderPickerBtn) {
    el.toggleFolderPickerBtn.textContent = state.folderPickerOpen ? 'Hide' : 'Change';
  }
  if (el.sheetFolderChevron) {
    el.sheetFolderChevron.textContent = state.folderPickerOpen ? 'Hide' : 'Change ›';
  }
  if (state.folderPickerOpen) {
    renderFolderOptions(el.folderSearchInput.value);
  }

  // 3. Engine, Model & Effort
  const harnessEngines = state.engines.filter((e) => e.id !== 'raw');
  const rawEngine = state.engines.find((e) => e.id === 'raw');
  const currentEngine = getSelectedEngine();
  const currentModel = getSelectedModel(currentEngine);
  const isRaw = state.mode === 'raw';

  el.engineChoices.innerHTML = harnessEngines
    .map((eng) => {
      const selected = !isRaw && currentEngine && eng.id === currentEngine.id;
      return `
        <button class="engine-card ${selected ? 'selected' : ''}" type="button" data-pick-engine="${escapeHtml(eng.id)}" title="${escapeHtml(eng.detail || '')}">
          <div class="engine-card-top">
            <span class="engine-health-dot ${eng.ok ? '' : 'warn'}"></span>
            <span>${escapeHtml(SHORT_ENGINE_LABELS[eng.id] || eng.label || eng.id)}</span>
          </div>
          <div class="engine-card-sub">${escapeHtml(shortAuthBadge(eng))}</div>
        </button>
      `;
    })
    .join('');

  const models = Array.isArray(currentEngine?.models) ? currentEngine.models : [];
  el.modelChoices.innerHTML = models.length
    ? models
        .map((m) => {
          const selected = currentModel && m.id === currentModel.id;
          return `
            <button class="model-row ${selected ? 'selected' : ''}" type="button" data-pick-model="${escapeHtml(m.id)}">
              <span>${escapeHtml(m.label || m.id)}</span>
              ${selected ? '<span>✓</span>' : ''}
            </button>
          `;
        })
        .join('')
    : `<div class="sheet-muted" style="padding:10px 13px;">Default model</div>`;

  const efforts = Array.isArray(currentModel?.efforts) ? currentModel.efforts : [];
  el.effortSection.classList.toggle('hidden', efforts.length === 0);
  el.effortChoices.innerHTML = efforts
    .map(
      (ef) =>
        `<button class="effort-chip ${state.effort === ef ? 'selected' : ''}" type="button" data-pick-effort="${escapeHtml(ef)}">${escapeHtml(ef)}</button>`,
    )
    .join('');

  el.rawRowWrap.classList.toggle('hidden', !rawEngine);
  if (rawEngine) {
    el.rawToggleBtn.classList.toggle('selected', isRaw);
    el.rawToggleState.textContent = isRaw ? 'Active' : 'Off';
    el.rawOptionsWrap.classList.toggle('hidden', !isRaw);
    el.rawIncludeContext.checked = Boolean(state.rawOptions.includeContext);
    el.rawParallel.checked = Boolean(state.rawOptions.parallel);
  }

  // 4. Car Trip
  renderCarTripSection();

  // 5. Devices
  el.devicesNavLabel.textContent = state.auth.isLocal ? 'Pair Phone & Devices' : 'Paired Devices';
  el.devicesNavChevron.textContent = state.devicesDrawerOpen ? 'Hide' : 'Open';
  el.devicesDrawer.classList.toggle('hidden', !state.devicesDrawerOpen);
}

function renderFolderOptions(filterText) {
  const q = String(filterText || '').trim().toLowerCase();
  const matches = state.folders.filter((f) => {
    if (!q) return true;
    return f.name.toLowerCase().includes(q) || (f.label || '').toLowerCase().includes(q);
  });

  if (!matches.length) {
    el.folderOptions.innerHTML = `<div class="sheet-muted" style="padding:12px;">No matching folders.</div>`;
    return;
  }

  el.folderOptions.innerHTML = matches
    .map((f) => {
      const mode = f.prefs?.mode || f.defaultMode || 'think';
      const selected = state.folder && state.folder.name === f.name;
      return `
        <button class="folder-option ${selected ? 'selected' : ''}" type="button" data-folder-name="${escapeHtml(f.name)}">
          <span class="folder-option-left">
            <span class="mode-dot ${escapeHtml(mode)}"></span>
            <span class="folder-option-name">${escapeHtml(f.isRoot ? 'All ~/Developer' : f.name)}</span>
          </span>
          <span class="folder-option-mode">${escapeHtml(getModeLabel(mode, state.presets))}</span>
        </button>
      `;
    })
    .join('');
}

/* ---------- Car Trip Telemetry & Controls ---------- */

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
    renderCarTripDot();
    if (!el.contextSheet.classList.contains('hidden')) renderCarTripSection();
  } catch (err) {
    if (!silent && err.status !== 401) {
      state.carTrip.errorMsg = err.message || 'Could not reach Mac.';
      renderCarTripSection();
    }
  }
}

function renderCarTripSection() {
  const ct = state.carTrip;
  const s = ct.status;
  if (!s) {
    el.carTripContainer.innerHTML = ct.errorMsg
      ? `<div class="ct-alert error">${escapeHtml(ct.errorMsg)}</div>`
      : `<div class="sheet-muted">Reading Mac status…</div>`;
    return;
  }

  const t = s.telemetry || {};
  const pct = t.batteryPercent !== null && t.batteryPercent !== undefined ? `${t.batteryPercent}%` : '—';
  const bolt = t.externalConnected ? ' ⚡' : '';
  const lidVal = t.lidClosed === true ? 'Shut' : t.lidClosed === false ? 'Open' : '—';
  const thermalLabel = t.thermal?.label || '—';
  const thermalClass = t.thermal?.severity || '';
  const screenVal = t.displayAwake === false ? 'Off' : t.displayAwake === true ? 'On' : '—';

  const actionsHtml = s.active
    ? `
      <button class="ct-btn-primary turn-off" type="button" data-ct-action="disable" ${ct.busy ? 'disabled' : ''}>
        ${ct.busy ? 'Updating…' : 'Turn Off Car Trip'}
      </button>
      <button class="ct-btn-secondary" type="button" data-ct-action="sleep-display" ${ct.busy ? 'disabled' : ''}>
        Sleep Screen
      </button>
    `
    : `
      <button class="ct-btn-primary" type="button" data-ct-action="enable" ${ct.busy || !s.helperInstalled ? 'disabled' : ''}>
        ${ct.busy ? 'Enabling…' : 'Enable Car Trip Mode'}
      </button>
    `;

  const installHtml = !s.helperInstalled
    ? `
      <div class="ct-install">
        <div><strong>One-time Mac setup needed</strong> — run once in Terminal so lid-shut sleep toggles without password prompts:</div>
        <div class="ct-cmd-row">
          <code class="ct-cmd">${escapeHtml(s.installCommand || '')}</code>
          <button class="btn-subtle-sm" type="button" data-ct-action="copy-install">Copy</button>
        </div>
        <div><button class="btn-subtle-sm" type="button" data-ct-action="refresh">I ran it — Re-check</button></div>
      </div>
    `
    : '';

  const revertHtml = s.lastAutoRevert
    ? `<div class="ct-alert"><strong>Auto-reverted (${escapeHtml(formatRelativeTime(s.lastAutoRevert.at) || 'recently')}):</strong> ${escapeHtml(s.lastAutoRevert.reason)}</div>`
    : '';

  const errHtml = ct.errorMsg ? `<div class="ct-alert error">${escapeHtml(ct.errorMsg)}</div>` : '';

  el.carTripContainer.innerHTML = `
    <div class="ct-hero ${s.active ? 'active' : ''}">
      <div class="ct-hero-top">
        <span class="ct-badge">
          ${s.active ? '<span class="live-dot"></span>' : ''}
          <span>${s.active ? 'Car Trip ON' : 'Normal Mac sleep'}</span>
        </span>
        <span class="ct-countdown">${s.active ? escapeHtml(formatDuration(s.remainingSec)) : 'Lid-shut safe'}</span>
      </div>
      <div class="ct-stats">
        <div class="ct-stat">
          <span class="ct-stat-k">Power</span>
          <span class="ct-stat-v ${t.externalConnected ? 'ok' : ''}">${escapeHtml(pct + bolt)}</span>
        </div>
        <div class="ct-stat">
          <span class="ct-stat-k">Lid</span>
          <span class="ct-stat-v ${t.lidClosed && t.sleepDisabled ? 'ok' : ''}">${escapeHtml(lidVal)}</span>
        </div>
        <div class="ct-stat">
          <span class="ct-stat-k">Heat</span>
          <span class="ct-stat-v ${escapeHtml(thermalClass)}">${escapeHtml(thermalLabel)}</span>
        </div>
        <div class="ct-stat">
          <span class="ct-stat-k">Screen</span>
          <span class="ct-stat-v">${escapeHtml(screenVal)}</span>
        </div>
      </div>
      <div class="ct-actions">${actionsHtml}</div>
    </div>
    ${errHtml}
    ${installHtml}
    ${revertHtml}
    <div class="ct-guards">
      <div class="ct-guard-row">
        <span class="ct-guard-label">Auto-off timer</span>
        <div class="ct-chips">
          ${CARTRIP_DURATION_CHOICES.map((h) => `<button class="ct-chip ${ct.selectedHours === h ? 'selected' : ''}" type="button" data-ct-hours="${h}">${h}h</button>`).join('')}
        </div>
      </div>
      <div class="ct-guard-row">
        <span class="ct-guard-label">Battery floor</span>
        <div class="ct-chips">
          ${CARTRIP_BATTERY_FLOORS.map((f) => `<button class="ct-chip ${ct.selectedFloor === f ? 'selected' : ''}" type="button" data-ct-floor="${f}">${f}%</button>`).join('')}
        </div>
      </div>
      <label class="sheet-check">
        <input type="checkbox" id="carTripDisplayOffCheck" ${ct.sleepDisplayOnLidClose ? 'checked' : ''}>
        <span>Power down internal screen when lid shuts</span>
      </label>
    </div>
  `;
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
        // Ignore clipboard failure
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
  renderCarTripSection();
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
    renderCarTripDot();
    renderCarTripSection();
  }
}

function startCarTripPolling() {
  if (state.carTrip.pollTimer) return;
  state.carTrip.pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && !state.offline) {
      refreshCarTrip({ silent: true });
    }
  }, 15000);
}

/* ---------- Devices & Pairing ---------- */

async function loadFreshQrCode() {
  el.pairQrStage.innerHTML = '<div class="sheet-muted">Generating one-time QR…</div>';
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
    el.pairQrStage.innerHTML = `<div class="sheet-muted">${escapeHtml(err.message || 'Could not create QR')}</div>`;
  }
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

async function loadDevicesList() {
  try {
    const data = await api.getDevices();
    const devices = Array.isArray(data.devices) ? data.devices : [];
    if (!devices.length) {
      el.devicesList.innerHTML = '<div class="sheet-muted">No paired devices yet.</div>';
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
    el.devicesList.innerHTML = '<div class="sheet-muted">Could not load devices.</div>';
  }
}

/* ---------- Voice Dictation & Textarea Autosize ---------- */

function autoResizeTextarea() {
  if (!el.promptInput.value || el.promptInput.offsetParent === null) {
    el.promptInput.style.height = '';
    el.promptInput.style.overflowY = 'hidden';
    return;
  }
  el.promptInput.style.height = 'auto';
  const nextHeight = Math.min(el.promptInput.scrollHeight, 180);
  el.promptInput.style.height = nextHeight > 0 ? `${nextHeight}px` : '';
  el.promptInput.style.overflowY = el.promptInput.scrollHeight > 180 ? 'auto' : 'hidden';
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
    micSvg?.classList.remove('hidden');
    stopSq?.classList.add('hidden');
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
    el.micBtn.title = 'Tap to speak';
    micSvg?.classList.remove('hidden');
    stopSq?.classList.add('hidden');
    return;
  }

  el.micBtn.classList.add(nextState);
  el.voiceBar.classList.remove('hidden');
  if (nextState === 'connecting') {
    el.voiceBarText.textContent = 'Starting microphone…';
    micSvg?.classList.remove('hidden');
    stopSq?.classList.add('hidden');
  } else if (nextState === 'recording') {
    el.voiceBarText.textContent = 'Listening… tap mic when done';
    el.micBtn.setAttribute('aria-label', 'Finish dictation');
    el.micBtn.title = 'Tap to finish speaking';
    micSvg?.classList.add('hidden');
    stopSq?.classList.remove('hidden');
  } else if (nextState === 'finalizing') {
    el.voiceBarText.textContent = 'Finishing transcript…';
    el.micBtn.style.setProperty('--mic-ring', '0px');
    micSvg?.classList.remove('hidden');
    stopSq?.classList.add('hidden');
  }
}

function initVoiceUi() {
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
      // Strictly capped <= 2px so recording ring NEVER overflows neighboring buttons
      el.micBtn.style.setProperty('--mic-ring', `${Math.min(2, Math.round(clamped * 2))}px`);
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
    if (voiceController.getState() === 'idle') {
      state.voicePrefix = el.promptInput.value.trimEnd();
      state.voiceFollowScroll = true;
      scrollComposerToBottom();
      voiceController.start();
    } else if (voiceController.getState() === 'recording') {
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

/* ---------- Event Wiring ---------- */

function wireEvents() {
  el.lockedRetryBtn.addEventListener('click', () => bootstrap());
  el.offlineRetryBtn.addEventListener('click', () => checkConnectionAndResume());

  // Navigation between Thread and Index
  el.backToIndexBtn.addEventListener('click', () => setView('index'));
  el.indexReturnBtn.addEventListener('click', () => setView('thread'));
  el.newPageBtn.addEventListener('click', () => startNewPage({ focus: true }));
  el.indexNewBtn.addEventListener('click', () => startNewPage({ focus: true }));
  el.contextPillBtn.addEventListener('click', () => openContextSheet());
  el.indexFolderChip.addEventListener('click', () => openContextSheet({ openFolders: true }));
  el.indexStatusBtn.addEventListener('click', () => openContextSheet({ scrollToSection: 'sheetCarTripSection' }));

  // Index Search & Engine Filter
  el.indexSearchInput.addEventListener('input', () => {
    state.searchQuery = el.indexSearchInput.value;
    renderSessionsList();
  });

  el.engineFilterBar.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.filter-chip');
    if (!btn) return;
    state.engineFilter = btn.dataset.engine || '';
    renderEngineFilterBar();
    refreshSessions();
  });

  el.sessionList.addEventListener('click', (ev) => {
    const item = ev.target.closest('.session-item');
    if (!item) return;
    const targetCwd = item.dataset.sessionCwd || '';
    if (targetCwd && state.folder && targetCwd !== state.folder.path) {
      const matchedFolder = state.folders.find((f) => f.path === targetCwd);
      if (matchedFolder) {
        state.folder = matchedFolder;
        localStorage.setItem('think:lastFolder', matchedFolder.name);
        renderContextPill();
        refreshSessions({ silent: true });
      }
    }
    openSession(item.dataset.sessionEngine, item.dataset.sessionId, { switchView: true });
  });

  // Reading Room delegated events (Copy code, open Context from empty stage, preserve <details> toggle)
  el.messagesContainer.addEventListener('click', async (ev) => {
    const openCtx = ev.target.closest('[data-open-context]');
    if (openCtx) {
      openContextSheet();
      return;
    }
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
      // Ignore clipboard failure
    }
  });

  el.messagesContainer.addEventListener(
    'toggle',
    (ev) => {
      const details = ev.target;
      if (!details || !details.matches?.('.activity-details')) return;
      const idx = Number(details.dataset.msgIdx);
      if (!Number.isFinite(idx)) return;
      if (details.open) state.openActivities.add(idx);
      else state.openActivities.delete(idx);
    },
    true,
  );

  // Composer Input, Paste, Drag & Drop, Attachments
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
    const isDesktop = window.matchMedia('(min-width: 900px)').matches;
    if (ev.key === 'Enter' && !ev.shiftKey && isDesktop) {
      ev.preventDefault();
      sendPrompt({ delivery: 'default' });
    }
  });

  el.promptInput.addEventListener('blur', () => {
    saveCurrentDraft({ immediate: true });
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

  // Deliberate 2-step Stop Sheet
  el.stopBtn.addEventListener('click', openStopSheet);
  el.stopKeepRunningBtn.addEventListener('click', closeStopSheet);
  el.stopConfirmActionBtn.addEventListener('click', handleStopConfirmClick);
  el.stopConfirmSheet.addEventListener('click', (ev) => {
    if (ev.target === el.stopConfirmSheet) closeStopSheet();
  });

  // Strict Antigravity Desktop Fork & Cancel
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

  // Unified Context Sheet interactions
  el.closeContextSheetBtn.addEventListener('click', closeContextSheet);
  el.contextSheet.addEventListener('click', (ev) => {
    if (ev.target === el.contextSheet) closeContextSheet();
  });

  for (const btn of el.modeSegBtns) {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  }

  const toggleFolders = () => {
    state.folderPickerOpen = !state.folderPickerOpen;
    renderContextSheetContent();
    if (state.folderPickerOpen) {
      el.folderSearchInput.value = '';
      renderFolderOptions('');
      setTimeout(() => el.folderSearchInput?.focus(), 40);
    }
  };
  el.toggleFolderPickerBtn.addEventListener('click', toggleFolders);
  el.currentFolderRow.addEventListener('click', toggleFolders);

  el.folderSearchInput.addEventListener('input', () => {
    renderFolderOptions(el.folderSearchInput.value);
  });

  el.folderOptions.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('.folder-option');
    if (!btn) return;
    const folder = state.folders.find((f) => f.name === btn.dataset.folderName);
    if (!folder) return;
    localStorage.setItem('think:lastFolder', folder.name);
    state.folderPickerOpen = false;
    await selectFolder(folder, { loadSessions: true });
  });

  el.engineChoices.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-pick-engine]');
    if (!btn) return;
    if (state.mode === 'raw') {
      state.mode = state.folder?.defaultMode || 'think';
    }
    syncEngineSelectionForMode(btn.dataset.pickEngine, null, null);
    renderContextPill();
    renderContextSheetContent();
    if (!state.messages.length) renderMessages();
    await persistFolderPrefs();
  });

  el.modelChoices.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-pick-model]');
    if (!btn) return;
    syncEngineSelectionForMode(state.engineId, btn.dataset.pickModel, state.effort);
    renderContextPill();
    renderContextSheetContent();
    if (!state.messages.length) renderMessages();
    await persistFolderPrefs();
  });

  el.effortChoices.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-pick-effort]');
    if (!btn) return;
    state.effort = btn.dataset.pickEffort;
    renderContextSheetContent();
    await persistFolderPrefs();
  });

  el.rawToggleBtn.addEventListener('click', async () => {
    state.mode = state.mode === 'raw' ? state.folder?.defaultMode || 'think' : 'raw';
    syncEngineSelectionForMode(state.mode === 'raw' ? 'raw' : null, null, null);
    renderContextPill();
    renderContextSheetContent();
    if (!state.messages.length) renderMessages();
    await persistFolderPrefs();
  });

  el.rawIncludeContext.addEventListener('change', () => {
    state.rawOptions.includeContext = el.rawIncludeContext.checked;
    persistFolderPrefs();
  });

  el.rawParallel.addEventListener('change', () => {
    state.rawOptions.parallel = el.rawParallel.checked;
    persistFolderPrefs();
  });

  // Car Trip interactions inside Context Sheet
  el.carTripRefreshBtn.addEventListener('click', () => refreshCarTrip({ silent: false }));

  el.carTripContainer.addEventListener('click', (ev) => {
    const actionBtn = ev.target.closest('[data-ct-action]');
    if (actionBtn) {
      handleCarTripAction(actionBtn.dataset.ctAction, actionBtn);
      return;
    }
    const hoursBtn = ev.target.closest('[data-ct-hours]');
    if (hoursBtn) {
      state.carTrip.selectedHours = Number(hoursBtn.dataset.ctHours);
      renderCarTripSection();
      return;
    }
    const floorBtn = ev.target.closest('[data-ct-floor]');
    if (floorBtn) {
      state.carTrip.selectedFloor = Number(floorBtn.dataset.ctFloor);
      renderCarTripSection();
    }
  });

  el.carTripContainer.addEventListener('change', (ev) => {
    if (ev.target && ev.target.id === 'carTripDisplayOffCheck') {
      state.carTrip.sleepDisplayOnLidClose = ev.target.checked;
    }
  });

  // Devices & Pairing inside Context Sheet
  el.toggleDevicesBtn.addEventListener('click', async () => {
    state.devicesDrawerOpen = !state.devicesDrawerOpen;
    renderContextSheetContent();
    if (state.devicesDrawerOpen) {
      await Promise.all([loadFreshQrCode(), loadDevicesList()]);
    } else if (state.pairCountdownTimer) {
      clearInterval(state.pairCountdownTimer);
      state.pairCountdownTimer = null;
    }
  });

  el.refreshQrBtn.addEventListener('click', () => loadFreshQrCode());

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

  // Global keyboard shortcuts & crash-proof draft lifecycle
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      closeContextSheet();
      closeStopSheet();
    }
  });

  window.addEventListener('pagehide', () => {
    saveCurrentDraft({ immediate: true, useBeacon: true });
  });
  window.addEventListener('beforeunload', () => {
    saveCurrentDraft({ immediate: true, useBeacon: true });
  });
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

    renderEngineFilterBar();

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
        drafts.has(drafts.sessionKey(lastSession.engine, lastSession.id)) ||
        drafts.has(drafts.forkKey(lastSession.engine, lastSession.id));
      if (exists) {
        await openSession(lastSession.engine, lastSession.id, { switchView: true });
      }
    }

    setView('thread');
    startLivePolling();
    refreshCarTrip({ silent: true });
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

initVoiceUi();
wireEvents();
bootstrap();
