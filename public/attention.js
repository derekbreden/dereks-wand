// Private, first-party interaction history. Only the paired apps start it.
// Input events are observed at the draft model, never by reading arbitrary fields.
const uid = () => crypto.randomUUID();
const clean = value => String(value || '').replace(/\s+/gu, ' ').trim().slice(0, 145);
const enc = new TextEncoder();

export function redact(s) {
  return s.replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^/\s]+@)/gi, '$1')
    .replace(/((?:\b[a-z][a-z0-9+.-]*:\/\/|\/api\/)[^\s?#)<>]*)[?#][^\s)<>]*/gi, '$1')
    .replace(/\b(bearer\s+|(?:api[_-]?key|access[_-]?token|token|password|think_device)\s*[:=]\s*)[^\s,;]+/gi, '$1[redacted]');
}

export function destination(raw, origin) {
  try {
    const url = new URL(raw, origin);
    if (!/^https?:$/.test(url.protocol) || /^\/(?:pair|api\/pair)(\/|$)/.test(url.pathname)) return '';
    // Retain the precise in-app resource. For external sites keep only the host.
    return url.origin === origin && /^\/(?:api\/(?:local|attachments)\/|room\/|poetical\/)/.test(url.pathname)
      ? (url.pathname + (/^#[a-zA-Z0-9._-]{1,64}$/.test(url.hash) ? url.hash : '')).slice(0, 1024)
      : url.origin;
  } catch { return ''; }
}

export function interval(rect, view) {
  const top = Math.max(view.top, rect.top), bottom = Math.min(view.bottom, rect.bottom);
  if (bottom <= top || !rect.height || rect.right <= view.left || rect.left >= view.right) return;
  return { top: Math.floor((top - rect.top) * 100 / rect.height),
    bottom: Math.ceil((bottom - rect.top) * 100 / rect.height) };
}

// Independent rows avoid replacing a second window's unsent edits. A duplicate
// delivery after a lost response is harmless on the Mac.
function database(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('pending', { autoIncrement: true });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function modify(db, action) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pending', 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    action(tx.objectStore('pending'));
  });
}

function outbox(app, client, status) {
  const store = database('private-activity-v1.' + app + '.' + client).catch(() => null);
  let timer, busy = false, dirty = false, delay = 800, count = 0, added = 0;
  function soon(ms = delay) {
    if (!timer) timer = setTimeout(() => { timer = null; flush(); }, ms);
  }
  async function flush() {
    const db = await store;
    if (!db) return;
    if (busy) { dirty = true; return; }
    busy = true;
    dirty = false;
    let more = false;
    try {
      const keys = [], events = [];
      let size = 0;
      await modify(db, queue => {
        queue.openCursor().onsuccess = ({ target: { result: cur } }) => {
          if (!cur) return;
          const { bytes, event } = cur.value;
          if (events.length >= 64 || size + bytes > 2_090_000) { more = true; return; }
          keys.push(cur.key); events.push(event); size += bytes;
          cur.continue();
        };
      });
      if (!keys.length) return;
      const response = await fetch('/api/attention', { method: 'POST', mode: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ app, platform: 'web', client, events }) });
      if (!response.ok || !(await response.json()).ok) throw new Error('Pending');
      await modify(db, queue => keys.forEach(key => queue.delete(key)));
      delay = 800;
      status('Saved on Mac');
    } catch {
      delay = Math.min(delay * 2, 60000);
      status('Waiting for Mac');
      soon();
    } finally {
      busy = false;
      if (more || dirty) soon(30);
    }
  }
  // Keep at most 4 MiB and 4096 events offline. Trim oldest first and leave
  // an explicit gap instead of looking like a period of inactivity.
  async function write(event) {
    try {
      const db = await store;
      if (!db) throw new Error('Storage unavailable');
      const bytes = enc.encode(JSON.stringify(event)).length + 2;
      await modify(db, q => {
        q.add({ event, bytes });
        // Amortize the scan when typing into a long draft while offline.
        // A reload also checks for a backlog on the first new event.
        added += bytes;
        if (count++ % 64 && added < 65536) return;
        added = 0;
        let rows = 0, used = 0, dropped = 0;
        q.openCursor(null, 'prev').onsuccess = ({ target: { result: c } }) => {
          if (c) {
            used += c.value.bytes;
            if (++rows > 4095 || used > 4_193_000) { c.delete(); dropped++; }
            c.continue();
          } else if (dropped) {
            q.add({ bytes: 200, event: { id: uid(), at: Date.now(), kind: 'gap', detail: { dropped } } });
          }
        };
      });
      soon();
    } catch { status('Browser storage unavailable'); }
  }
  window.addEventListener('online', flush);
  window.addEventListener('pageshow', flush);
  soon(50);
  return write;
}

function currentSheet() {
  return document.querySelector('dialog[open], .sheet-backdrop:not(.hidden)');
}

function locationOf(node, messages) {
  const row = node?.closest?.('[data-turn]');
  const value = row && (row.message || messages?.[Number(row.dataset.turn)]);
  return value ? String(value.id || value.ts || 'turn-' + row.dataset.turn) : '';
}

export function observeActivity(app, context, control, onResume) {
  let enabled = false, paused = false, status = '', write, baseline = false;
  const key = 'private-activity.' + app;
  const active = () => enabled && !paused && !document.hidden && document.hasFocus();
  const privateScreen = () => Boolean(document.querySelector('#pairSheet:not(.hidden), #lockedView:not(.hidden)'));
  function label() {
    if (!control) return;
    control.textContent = paused ? 'Resume history' : 'Pause history';
    control.setAttribute('aria-pressed', String(paused));
    control.title = 'Taps, screens and draft revisions on your paired Mac';
    const output = document.getElementById('activityStatus');
    if (output) output.textContent = paused ? 'Paused in this browser' : status;
  }
  function event(kind, fields = {}) {
    if (!enabled || paused || privateScreen()) return;
    const { engine, session, screen } = context();
    const sheet = currentSheet();
    const safe = { ...fields };
    for (const k of ['text','target']) if (typeof safe[k] === 'string') safe[k] = redact(safe[k]).slice(0, 250000);
    if (kind === 'open' && fields.detail?.destination) safe.target = fields.detail.destination;
    if (safe.detail) safe.detail = Object.fromEntries(Object.entries(safe.detail)
      .map(([key, v]) => [key, typeof v === 'string' ? redact(v) : v]));
    write({ id: uid(), at: Date.now(), kind, engine, session,
      screen: sheet?.id || screen, ...safe });
  }
  function start() {
    if (enabled) return;
    try {
      let id = localStorage.getItem(key);
      if (!/^[\w-]{8,80}$/.test(id)) localStorage.setItem(key, id = uid());
      paused = localStorage.getItem(key + '.paused') !== 'no';
      write ||= outbox(app, id, value => { status = value; label(); });
      enabled = true;
      status = 'On in this browser';
      label();
      schedule();
    } catch {
      if (control) { control.textContent = 'History unavailable'; control.disabled = true; }
    }
  }

  let previous = new Map(), lastScreen, frame;
  function reset() {
    gestures.clear();
    previous.clear();
    lastScreen = null;
    revisions.clear();
  }
  function pause(flag) {
    if (flag === paused) return;
    if (flag) event('gap', { target: 'paused' });
    paused = flag;
    reset(); label();
    if (!flag) {
      // Re-establish the comparison in memory only. The next change in
      // one field cannot turn a paused edit in another into a fresh edit.
      baseline = true;
      try { onResume?.(); } finally { baseline = false; }
      event('focus', { target: 'resumed' });
      schedule();
    }
  }
  control?.addEventListener('click', () => {
    localStorage.setItem(key + '.paused', paused ? 'no' : 'yes');
    pause(!paused);
  });
  window.addEventListener('storage', e => {
    if (e.key === key + '.paused') pause(e.newValue !== 'no');
  });

  const revisions = new Map();
  function revision(target, value, detail = {}, message, kind = 'edit') {
    if (!enabled || paused || privateScreen() || typeof value !== 'string') return;
    const { session } = context();
    const k = JSON.stringify([session, detail.draft, target]);
    if (revisions.get(k) === value) return;
    if (!revisions.has(k) && !value) { revisions.set(k, value); return; }
    if (revisions.size > 32) revisions.clear();
    revisions.set(k, value);
    if (baseline) return;
    if (value.length > 250000) { event('gap', { target, detail: { reason: 'long draft' } }); return; }
    event(kind, { target, text: value, detail, message });
  }

  function describe(node) {
    const control = node.closest('button,a,summary,textarea,[role="button"],[data-visual],[data-picture],[id]') || node;
    const card = node.closest('[data-open-room][data-session-id]');
    const opensRoom = card && !node.closest('[data-quick-archive],[data-archive-action],button:not([data-open-room])');
    const link = node.closest('a[href]');
    const url = link?.getAttribute('href') || link?.dataset.picture || link?.dataset.visual;
    const where = url && destination(url, location.origin);
    const caption = control.getAttribute('aria-label') || control.title ||
      (control.matches('button,summary,a,.spell-line') && !url ? control.textContent : '');
    return { target: where || control.id || clean(caption) || control.tagName,
      message: locationOf(node, context().messages),
      detail: { ...(opensRoom ? { room: card.dataset.sessionId, engine: card.dataset.sessionEngine } : {}),
        label: clean(caption), tag: control.tagName, ...(where ? { destination: where } : {}) } };
  }

  const gestures = new Map();
  const allow = e => active() && e.isTrusted && e.target?.closest && !privateScreen() &&
    !e.target.closest('input[type=password],#activityToggle,[autocomplete=one-time-code]');
  const on = (name, fn) => document.addEventListener(name, fn, { passive: true, capture: true });
  on('pointerdown', e => {
    if (!allow(e)) return;
    const { session, engine, screen } = context();
    gestures.set(e.pointerId, { ...describe(e.target), session, engine, screen: currentSheet()?.id || screen,
      x: e.clientX, y: e.clientY,
      t: performance.now(), type: e.pointerType });
  });
  function finish(e) {
    const g = gestures.get(e.pointerId);
    gestures.delete(e.pointerId);
    if (!g || !active()) return;
    const cancel = e.type === 'pointercancel';
    const x = Math.round(cancel ? g.lastX ?? g.x : e.clientX), y = Math.round(cancel ? g.lastY ?? g.y : e.clientY);
    const moved = Math.hypot(x - g.x, y - g.y) > 9;
    event(moved ? 'swipe' : cancel ? 'cancel' : 'tap', {
      engine: g.engine, session: g.session, screen: g.screen,
      target: g.target, message: g.message, detail: { ...g.detail, type: g.type, cancelled: cancel,
        x: Math.round(g.x), y: Math.round(g.y), endX: x, endY: y,
        width: innerWidth, height: innerHeight, ms: Math.round(performance.now() - g.t) },
    });
  }
  on('pointermove', e => {
    const g = gestures.get(e.pointerId);
    if (g) { g.lastX = e.clientX; g.lastY = e.clientY; }
  });
  on('pointerup', finish); on('pointercancel', finish);
  on('click', e => {
    if (!allow(e)) return;
    const record = describe(e.target);
    if (record.detail.destination || record.detail.room) event('open', record);
    else if (!e.detail || e.target.closest('button,summary,[role=button]')) event('action', record);
    schedule();
  });
  on('select', e => {
    if (!allow(e) || !e.target.matches('.spell-frame textarea, #source, #spelling')) return;
    event('selection', { target: e.target.id || 'quote reply',
      detail: { start: e.target.selectionStart, end: e.target.selectionEnd } });
  });

  // Bound each sample to the part of the reply inside both the scroll pane
  // and the visual viewport. An open sheet, hidden tab or covered row doesn't
  // count. A sample denotes pixels, never attention or comprehension.
  function sample() {
    frame = null;
    const sheet = currentSheet();
    const { session, engine, screen, messages } = context();
    const next = new Map();
    if (active() && !privateScreen()) {
      const name = [engine, session, sheet?.id || screen, sheet?.querySelector('h2')?.textContent].join('/');
      if (name !== lastScreen) {
        lastScreen = name;
        event('screen', { target: clean(sheet?.querySelector('h2')?.textContent || screen),
          detail: { width: innerWidth, height: innerHeight } });
      }
      const scroll = document.getElementById('messagesScroll');
      const v = window.visualViewport;
      const viewport = { top: v?.offsetTop || 0, left: v?.offsetLeft || 0,
        bottom: v ? v.offsetTop + v.height : innerHeight, right: v ? v.offsetLeft + v.width : innerWidth };
      if (app === 'poetici' && !sheet) {
        // Link the visible portion of each surface to its own draft, without
        // copying arbitrary form contents or implying a word was read.
        for (const id of ['source','reading','refine','pace']) {
          const part = document.getElementById(id);
          const range = part && interval(part.getBoundingClientRect(), viewport);
          if (!range) continue;
          const key = JSON.stringify([session, id, range]);
          const known = previous.get(key);
          const record = known || { session, screen, target: id, detail: { ...range, since: Date.now() } };
          if (!known) event('visible', record);
          next.set(key, record);
        }
      }
      if (scroll && !sheet) {
        const box = scroll.getBoundingClientRect();
        const view = { top: Math.max(box.top, viewport.top), left: Math.max(viewport.left, box.left),
          bottom: Math.min(box.bottom, viewport.bottom), right: Math.min(viewport.right, box.right) };
        for (const row of scroll.querySelectorAll('.msg.assistant[data-turn]')) {
          if (!interval(row.getBoundingClientRect(), view)) continue;
          const message = locationOf(row, messages);
          const parts = row.querySelectorAll('.spell-line,.spell-notes > *,[data-picture],[data-visual]');
          for (const [i, part] of parts.entries()) {
            const rect = part.getBoundingClientRect(), range = interval(rect, view);
            if (!range) continue;
            const point = document.elementFromPoint(
              (Math.max(view.left, rect.left) + Math.min(view.right, rect.right)) / 2,
              (Math.max(view.top, rect.top) + Math.min(view.bottom, rect.bottom)) / 2);
            if (!part.contains(point)) continue;
            const url = part.dataset.picture || part.dataset.visual;
            const cue = range.top === 0 ? clean(part.innerText) : '';
            const target = (url && destination(url, location.origin)) || (part.matches('.spell-line') ? 'spell' : 'reply');
            const key = JSON.stringify([engine, session, message, i, cue, target, range]);
            const known = previous.get(key);
            const record = known || { engine, session, screen, message, target, detail: { ...range, cue, index: i } };
            if (!known) { record.detail.since = Date.now(); event('visible', record); }
            next.set(key, record);
          }
        }
      }
    } else lastScreen = null;
    for (const [k, entry] of previous) {
      if (!next.has(k)) event('dismiss', { ...entry, detail: { ...entry.detail, ms: Date.now() - entry.detail.since } });
    }
    previous = next;
  }
  function schedule() {
    if (enabled && !paused && !frame) frame = setTimeout(sample, 160);
  }
  const scrolls = new Map();
  on('scroll', e => {
    if (!active() || privateScreen()) return;
    const node = e.target === document ? document.scrollingElement : e.target;
    if (!node) return;
    clearTimeout(scrolls.get(node));
    scrolls.set(node, setTimeout(() => {
      scrolls.delete(node);
      if (active() && node.isConnected) event('scroll', { target: node.id || clean(node.className),
        detail: { top: Math.round(node.scrollTop), left: Math.round(node.scrollLeft), height: node.scrollHeight } });
    }, 180));
    schedule();
  });
  for (const type of ['visibilitychange', 'focus', 'blur', 'resize', 'pageshow', 'pagehide']) {
    window.addEventListener(type, () => {
      if (!enabled) return;
      if (type === 'pagehide' || !active()) {
        gestures.clear();
        if (lastScreen) event('focus', { target: 'away' });
        sample();
      } else schedule();
    });
  }
  const observer = new MutationObserver(schedule);
  for (const root of document.querySelectorAll('#messagesContainer,dialog,.sheet-backdrop,#studioShell,#reading')) {
    observer.observe(root, { childList: true, subtree: root.id !== 'studioShell',
      attributes: true, attributeFilter: ['open','class','data-plane'] });
  }
  return { start, stop() { enabled = false; reset(); }, revision, event, schedule };
}
