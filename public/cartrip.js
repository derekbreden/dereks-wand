const POLL_MS = 15_000;
const DURATION_CHOICES = [2, 6, 12, 24];
const BATTERY_FLOOR_CHOICES = [20, 25, 35];

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m left`;
  if (m > 0) return `${m}m left`;
  return `${s}s left`;
}

function formatAgo(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

async function carTripFetch(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function createModalDom() {
  const backdrop = document.createElement('div');
  backdrop.id = 'carTripModal';
  backdrop.className = 'popover-backdrop hidden';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', 'Car Trip Mode');
  backdrop.innerHTML = `
    <div class="popover-panel cartrip-panel">
      <div class="popover-head">
        <h2>Car Trip Mode</h2>
        <button class="icon-btn" id="closeCarTripBtn" type="button" aria-label="Close">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
        </button>
      </div>
      <div id="carTripBody" class="cartrip-body">
        <div class="devices-empty">Reading Mac status…</div>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);
  return backdrop;
}

function initCarTrip() {
  const pillBtn = document.getElementById('carTripPillBtn');
  if (!pillBtn) return;

  const modal = createModalDom();
  const bodyEl = modal.querySelector('#carTripBody');
  const closeBtn = modal.querySelector('#closeCarTripBtn');

  const ui = {
    status: null,
    selectedHours: 12,
    selectedFloor: 25,
    sleepDisplayOnLidClose: true,
    busy: false,
    errorMsg: '',
    pollTimer: null,
  };

  function renderPill() {
    const s = ui.status;
    if (!s || !s.telemetry) {
      pillBtn.className = 'cartrip-pill';
      pillBtn.innerHTML = `<span class="cartrip-pill-dot"></span><span class="cartrip-label-full">Mac</span><span class="cartrip-label-short">Mac</span>`;
      return;
    }

    const t = s.telemetry;
    const pct = t.batteryPercent !== null ? `${t.batteryPercent}%` : 'Mac';
    const bolt = t.externalConnected ? '⚡' : '';
    const isHot = t.thermal?.level !== null && t.thermal.level >= 2;
    const isLow = t.externalConnected === false && t.batteryPercent !== null && t.batteryPercent <= s.batteryFloor;

    let cls = 'cartrip-pill';
    if (isHot || isLow) cls += ' warn';
    else if (s.active) cls += ' active';

    let fullText;
    let shortText;
    if (s.active) {
      const lidText = t.lidClosed ? 'Lid shut' : 'Car Trip';
      fullText = `${lidText} · ${pct}${bolt}`;
      shortText = `${t.lidClosed ? 'Lid' : 'Car'} ${pct}`;
    } else {
      fullText = `${pct}${bolt} · Car Trip`;
      shortText = `${pct}${bolt}`;
    }

    pillBtn.className = cls;
    pillBtn.innerHTML = `<span class="cartrip-pill-dot"></span><span class="cartrip-label-full">${escapeHtml(fullText)}</span><span class="cartrip-label-short">${escapeHtml(shortText)}</span>`;
    pillBtn.title = s.active
      ? `Car Trip Mode ON (${formatDuration(s.remainingSec)}) — Mac ${pct}${t.externalConnected ? ' on AC' : ' on battery'}, ${t.thermal?.label || 'Cool'}`
      : `Mac ${pct}${t.externalConnected ? ' on AC' : ' on battery'} — tap for Car Trip (lid-shut) Mode`;
  }

  function renderModal() {
    const s = ui.status;
    if (!s) {
      bodyEl.innerHTML = `<div class="devices-empty">Reading Mac status…</div>`;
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
    const powerDraw = t.systemPowerWatts !== null && t.systemPowerWatts !== undefined ? `${t.systemPowerWatts}W draw` : 'Power draw unknown';

    const screenVal = t.displayAwake === false ? 'Off' : t.displayAwake === true ? 'Awake' : '—';
    const screenSub =
      t.displayAwake === false ? 'Backlight powered down' : 'Will turn off on lid shut';

    const installHtml = !s.helperInstalled
      ? `
        <div class="cartrip-install-box">
          <div class="cartrip-install-title">One-time Mac setup needed</div>
          <p class="cartrip-install-desc">
            macOS requires a one-time admin helper so Dereks Wand can safely toggle lid-shut sleep without password prompts (plus a boot-time reset guard). Run once in Terminal:
          </p>
          <div class="cartrip-cmd-row">
            <code class="cartrip-cmd" id="carTripInstallCmd">${escapeHtml(s.installCommand)}</code>
            <button class="btn-subtle" type="button" data-ct-action="copy-install">Copy</button>
          </div>
          <div>
            <button class="btn-subtle" type="button" data-ct-action="refresh">I ran it — Re-check</button>
          </div>
        </div>
      `
      : '';

    const revertHtml = s.lastAutoRevert
      ? `
        <div class="cartrip-alert">
          <strong>Auto-reverted (${escapeHtml(formatAgo(s.lastAutoRevert.at))}):</strong>
          ${escapeHtml(s.lastAutoRevert.reason)}
        </div>
      `
      : '';

    const errHtml = ui.errorMsg ? `<div class="cartrip-alert error">${escapeHtml(ui.errorMsg)}</div>` : '';

    const heroActions = s.active
      ? `
        <button class="cartrip-btn-main turn-off" type="button" data-ct-action="disable" ${ui.busy ? 'disabled' : ''}>
          ${ui.busy ? 'Updating…' : 'Turn Off (Restore Normal Sleep)'}
        </button>
        <button class="cartrip-btn-secondary" type="button" data-ct-action="sleep-display" ${ui.busy ? 'disabled' : ''}>
          Sleep Screen
        </button>
      `
      : `
        <button class="cartrip-btn-main" type="button" data-ct-action="enable" ${ui.busy || !s.helperInstalled ? 'disabled' : ''}>
          ${ui.busy ? 'Enabling…' : 'Enable Car Trip Mode'}
        </button>
      `;

    bodyEl.innerHTML = `
      <div class="cartrip-hero ${s.active ? 'active' : ''}">
        <div class="cartrip-hero-top">
          <div class="cartrip-state-badge">
            ${s.active ? '<span class="live-dot"></span>' : ''}
            <span>${s.active ? 'Car Trip Mode ON' : 'Car Trip Mode OFF'}</span>
          </div>
          <span class="cartrip-countdown">${s.active ? escapeHtml(formatDuration(s.remainingSec)) : 'Normal Mac sleep'}</span>
        </div>
        <p class="cartrip-hero-sub">
          ${
            s.active
              ? 'Your MacBook stays awake with the lid shut. Screen turns off automatically when closed, and sleep auto-restores if battery runs low, heat rises, or the timer ends.'
              : 'Keeps your MacBook reachable with the lid shut, with automatic screen-off and battery, heat, and timer fail-safes.'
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
            ${DURATION_CHOICES.map(
              (h) =>
                `<button class="cartrip-chip ${ui.selectedHours === h ? 'selected' : ''}" type="button" data-ct-hours="${h}">${h}h</button>`,
            ).join('')}
          </div>
        </div>

        <div class="cartrip-guard-row">
          <div>
            <div class="cartrip-guard-label">Unplugged battery floor</div>
            <div class="cartrip-guard-hint">Reverts sleep if unplugged &amp; low</div>
          </div>
          <div class="cartrip-chips">
            ${BATTERY_FLOOR_CHOICES.map(
              (f) =>
                `<button class="cartrip-chip ${ui.selectedFloor === f ? 'selected' : ''}" type="button" data-ct-floor="${f}">${f}%</button>`,
            ).join('')}
          </div>
        </div>

        <label class="cartrip-check">
          <input type="checkbox" id="carTripDisplayOffCheck" ${ui.sleepDisplayOnLidClose ? 'checked' : ''}>
          <span>Automatically power down internal screen when the lid shuts</span>
        </label>
      </div>

      <div class="cartrip-note">
        <strong>Ventilation</strong> Leave the Mac flat and uncovered (not inside a zipped sleeve or under a blanket). Thermal guard automatically restores normal sleep if the Mac gets hot, and rebooting always resets sleep to normal.
      </div>
    `;
  }

  async function refreshStatus({ silent = true } = {}) {
    try {
      const data = await carTripFetch('/api/cartrip');
      ui.status = data;
      if (Number.isFinite(data.durationHours)) ui.selectedHours = data.durationHours;
      if (Number.isFinite(data.batteryFloor)) ui.selectedFloor = data.batteryFloor;
      if (typeof data.sleepDisplayOnLidClose === 'boolean') ui.sleepDisplayOnLidClose = data.sleepDisplayOnLidClose;
      if (!silent) ui.errorMsg = '';
      renderPill();
      if (!modal.classList.contains('hidden')) renderModal();
    } catch (err) {
      if (!silent && err.status !== 401) {
        ui.errorMsg = err.message || 'Could not reach Mac.';
        renderModal();
      }
    }
  }

  async function handleAction(action, targetBtn) {
    if (action === 'copy-install') {
      const cmd = ui.status?.installCommand || '';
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
          // Ignore clipboard errors
        }
      }
      return;
    }

    if (action === 'refresh') {
      ui.errorMsg = '';
      await refreshStatus({ silent: false });
      return;
    }

    ui.busy = true;
    ui.errorMsg = '';
    renderModal();
    try {
      if (action === 'enable') {
        ui.status = await carTripFetch('/api/cartrip/enable', {
          method: 'POST',
          body: JSON.stringify({
            durationHours: ui.selectedHours,
            batteryFloor: ui.selectedFloor,
            sleepDisplayOnLidClose: ui.sleepDisplayOnLidClose,
          }),
        });
      } else if (action === 'disable') {
        ui.status = await carTripFetch('/api/cartrip/disable', { method: 'POST', body: '{}' });
      } else if (action === 'sleep-display') {
        await carTripFetch('/api/cartrip/sleep-display', { method: 'POST', body: '{}' });
        await refreshStatus({ silent: true });
      }
    } catch (err) {
      ui.errorMsg = err.message || 'Action failed.';
    } finally {
      ui.busy = false;
      renderPill();
      renderModal();
    }
  }

  function openModal() {
    ui.errorMsg = '';
    modal.classList.remove('hidden');
    renderModal();
    refreshStatus({ silent: false });
  }

  function closeModal() {
    modal.classList.add('hidden');
  }

  pillBtn.addEventListener('click', openModal);
  closeBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', (ev) => {
    if (ev.target === modal) closeModal();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !modal.classList.contains('hidden')) closeModal();
  });

  bodyEl.addEventListener('click', (ev) => {
    const actionBtn = ev.target.closest('[data-ct-action]');
    if (actionBtn) {
      handleAction(actionBtn.dataset.ctAction, actionBtn);
      return;
    }
    const hoursBtn = ev.target.closest('[data-ct-hours]');
    if (hoursBtn) {
      ui.selectedHours = Number(hoursBtn.dataset.ctHours);
      renderModal();
      return;
    }
    const floorBtn = ev.target.closest('[data-ct-floor]');
    if (floorBtn) {
      ui.selectedFloor = Number(floorBtn.dataset.ctFloor);
      renderModal();
    }
  });

  bodyEl.addEventListener('change', (ev) => {
    if (ev.target && ev.target.id === 'carTripDisplayOffCheck') {
      ui.sleepDisplayOnLidClose = ev.target.checked;
    }
  });

  function startPolling() {
    if (ui.pollTimer) return;
    ui.pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshStatus({ silent: true });
      }
    }, POLL_MS);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refreshStatus({ silent: true });
    }
  });

  refreshStatus({ silent: true });
  startPolling();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initCarTrip);
} else {
  initCarTrip();
}
