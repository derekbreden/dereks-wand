// Shared UI-agnostic Think API, streaming, drafts, voice, Car Trip, and Markdown client
// Used by blank-canvas mobile spikes (/s/1, /s/2, /s/3) so every spike runs live against real Mac state.

export { createVoiceController } from '/voice.js';

export const MODE_LABELS = {
  think: 'Chat',
  build: 'Code',
  raw: 'Raw',
};

export const SHORT_ENGINE_LABELS = {
  antigravity: 'Agy',
  claude: 'Claude',
  codex: 'Codex',
  raw: 'Raw',
};

const DRAFTS_STORAGE_KEY = 'think:drafts:v1';
const LAST_SESSION_STORAGE_KEY = 'think:lastSession:v1';

export function getModeLabel(mode, presets = {}) {
  return MODE_LABELS[mode] || presets?.[mode]?.label || mode || 'Chat';
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatRelativeTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  if (diffSec < 604800) return `${Math.floor(diffSec / 86400)}d`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatBytesShort(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
  return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
}

export function formatDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m left`;
  if (m > 0) return `${m}m left`;
  return `${s}s left`;
}

export function shortModelLabel(model) {
  if (!model) return '';
  const raw = String(model.label || model.id || '').trim();
  if (/neon/i.test(raw)) return 'Neon';
  if (/carbon/i.test(raw)) return 'Carbon';
  if (/hydrogen/i.test(raw)) return 'Hydrogen';
  if (/helium/i.test(raw)) return 'Helium';
  if (/orchestrator/i.test(raw)) return 'Orch';
  if (/opus/i.test(raw)) return 'Opus';
  if (/sonnet/i.test(raw)) return 'Sonnet';
  if (/haiku/i.test(raw)) return 'Haiku';
  if (/gpt-?5\.?4/i.test(raw)) return '5.4';
  return raw.replace(/\s*\([^)]*\)\s*/g, '').slice(0, 14);
}

export function shortAuthBadge(eng) {
  if (!eng?.ok) return 'Unavailable';
  if (eng.authMode === 'google-oauth') return 'Google OAuth';
  if (eng.authMode === 'chatgpt') return 'ChatGPT';
  if (eng.authMode === 'api-fallback') return 'API key';
  if (eng.authMode === 'oauth' || eng.authMode === 'claude-oauth') return 'Claude OAuth';
  if (eng.authMode === 'lockbox-api') return 'Lockbox API';
  return eng.authMode || 'Ready';
}

export function renderInlineMarkdown(escaped) {
  let out = escaped;
  const codeSpans = [];
  out = out.replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = codeSpans.push(`<code>${code}</code>`) - 1;
    return `\u0000CODE${idx}\u0000`;
  });

  out = out.replace(/!\[([^\]]*)\]\(((?:https?:\/\/|\/api\/attachments\/)[^\s)]+)\)/g, (_, alt, url) => {
    return `<img class="md-img" src="${url}" alt="${alt}" loading="lazy">`;
  });

  out = out.replace(/\[([^\]]+)\]\(((?:https?:\/\/|\/)[^\s)]+)\)/g, (_, label, url) => {
    const external = url.startsWith('http');
    return `<a href="${url}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${label}</a>`;
  });

  out = out.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (m, pre, url) => {
    return `${pre}<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
  });

  out = out.replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  out = out.replace(/\*\*([\s\S]+?)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  out = out.replace(/\\([\\`*_{}[\]()#+\-.!$])/g, '$1');
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeSpans[Number(i)] || '');
  return out;
}

export function renderMarkdown(rawText) {
  const source = String(rawText || '').replace(/\r\n/g, '\n');
  if (!source.trim()) return '';

  const blocks = [];
  const withPlaceholders = source.replace(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const safeLang = escapeHtml(lang || 'code');
    const safeCode = escapeHtml(code.replace(/\n$/, ''));
    const html =
      `<div class="code-block">` +
      `<div class="code-block-head"><span>${safeLang}</span><button class="code-copy-btn" type="button" data-copy-code="1">Copy</button></div>` +
      `<pre><code>${safeCode}</code></pre>` +
      `</div>`;
    const idx = blocks.push(html) - 1;
    return `\n\u0000BLOCK${idx}\u0000\n`;
  });

  const withEmbeds = withPlaceholders.replace(
    /<agent-embed\s+src="([^"]+)"[^>]*>\s*<\/agent-embed>/gi,
    (_, src) => {
      const name = String(src).split('/').pop() || 'visual';
      const label = name.replace(/\.html$/i, '').replace(/[-_]+/g, ' ');
      const html = `<div class="embed-pill"><span class="embed-pill-dot"></span><span>Visual widget · ${escapeHtml(label)}</span></div>`;
      const idx = blocks.push(html) - 1;
      return `\n\u0000BLOCK${idx}\u0000\n`;
    },
  );

  const lines = withEmbeds.split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    const blockMatch = trimmed.match(/^\u0000BLOCK(\d+)\u0000$/);
    if (blockMatch) {
      out.push(blocks[Number(blockMatch[1])] || '');
      i += 1;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push('<hr>');
      i += 1;
      continue;
    }

    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      out.push(`<h${level}>${renderInlineMarkdown(escapeHtml(headingMatch[2].trim()))}</h${level}>`);
      i += 1;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote>${renderInlineMarkdown(escapeHtml(quoteLines.join('\n'))).replace(/\n/g, '<br>')}</blockquote>`);
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const text = lines[i].replace(/^\s*[-*+]\s+/, '');
        items.push(`<li>${renderInlineMarkdown(escapeHtml(text))}</li>`);
        i += 1;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const text = lines[i].replace(/^\s*\d+\.\s+/, '');
        items.push(`<li>${renderInlineMarkdown(escapeHtml(text))}</li>`);
        i += 1;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    const nextLine = i + 1 < lines.length ? lines[i + 1].trim() : '';
    if (trimmed.includes('|') && /^\|?[\s:-]+\|[\s|:-]*$/.test(nextLine)) {
      const splitCells = (rowStr) =>
        rowStr
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => renderInlineMarkdown(escapeHtml(c.trim())));
      const headers = splitCells(trimmed);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        bodyRows.push(splitCells(lines[i]));
        i += 1;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>`;
      const tbody = bodyRows.length
        ? `<tbody>${bodyRows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody>`
        : '';
      out.push(`<div class="md-table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\u0000BLOCK\d+\u0000$/.test(lines[i].trim()) &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !lines[i].trim().startsWith('>') &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim()) &&
      !(lines[i].includes('|') && i + 1 < lines.length && /^\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1].trim()))
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    out.push(`<p>${renderInlineMarkdown(escapeHtml(paraLines.join('\n'))).replace(/\n/g, '<br>')}</p>`);
  }

  return out.join('');
}

export function createThinkApi({ onAuthRequired, onOnlineChange } = {}) {
  async function apiFetch(url, options = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });

    if (res.status === 401) {
      onAuthRequired?.();
      const err = new Error('Authentication required');
      err.status = 401;
      throw err;
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }

    onOnlineChange?.(true);
    return data;
  }

  async function uploadAttachment(file) {
    const res = await fetch('/api/attachments', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-Attachment-Name': encodeURIComponent(file.name || 'attachment'),
      },
      body: file,
    });
    if (res.status === 401) {
      onAuthRequired?.();
      const err = new Error('Authentication required');
      err.status = 401;
      throw err;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok || !data?.attachment) {
      throw new Error(data?.error || `Upload failed (${res.status})`);
    }
    return data.attachment;
  }

  function openRunStream(runId, { afterEventId = 0, onEvent, onOpen, onError } = {}) {
    const qs = afterEventId > 0 ? `?lastEventId=${afterEventId}` : '';
    const source = new EventSource(`/api/runs/${encodeURIComponent(runId)}/stream${qs}`);
    const eventTypes = [
      'init', 'session', 'status', 'delta', 'thinking', 'tool',
      'steered', 'queue_updated', 'queued_started', 'done', 'error', 'message',
    ];
    for (const type of eventTypes) {
      source.addEventListener(type, (ev) => {
        // EventSource uses "error" for a lost connection too. Only a named
        // message has data and can end the turn. A lost connection can resume.
        if (type === 'error' && typeof ev.data !== 'string') {
          onError?.();
          return;
        }
        onOnlineChange?.(true);
        let data = {};
        try {
          data = JSON.parse(ev.data || '{}');
        } catch {
          data = { text: ev.data };
        }
        onEvent?.(type, data, Number(ev.lastEventId) || 0);
      });
    }
    source.onopen = () => {
      onOnlineChange?.(true);
      onOpen?.();
    };
    return source;
  }

  return {
    apiFetch,
    bootstrap: () => apiFetch('/api/bootstrap'),
    health: () => fetch('/api/health', { cache: 'no-store', credentials: 'same-origin' }).then((r) => r.json()),
    listSessions: ({ cwd, engine = '', limit = 50, includeActive = true } = {}) => {
      const qs = new URLSearchParams({ limit: String(limit) });
      if (cwd) qs.set('cwd', cwd);
      if (engine) qs.set('engine', engine);
      if (includeActive) qs.set('includeActive', '1');
      return apiFetch(`/api/sessions?${qs.toString()}`);
    },
    getSession: ({ engine, id, cwd } = {}) => {
      const qs = cwd ? `?cwd=${encodeURIComponent(cwd)}` : '';
      return apiFetch(`/api/sessions/${encodeURIComponent(engine)}/${encodeURIComponent(id)}${qs}`);
    },
    saveFolderPrefs: (folderName, prefs) =>
      apiFetch(`/api/folders/${encodeURIComponent(folderName)}/prefs`, {
        method: 'PUT',
        body: JSON.stringify(prefs),
      }),
    sendChat: (payload) => apiFetch('/api/chat/send', { method: 'POST', body: JSON.stringify(payload) }),
    steerRun: (runId, payload) =>
      apiFetch(`/api/runs/${encodeURIComponent(runId)}/steer`, { method: 'POST', body: JSON.stringify(payload) }),
    queueRun: (runId, payload) =>
      apiFetch(`/api/runs/${encodeURIComponent(runId)}/queue`, { method: 'POST', body: JSON.stringify(payload) }),
    promoteQueued: (runId, itemId) =>
      apiFetch(`/api/runs/${encodeURIComponent(runId)}/queue/${encodeURIComponent(itemId)}/steer`, { method: 'POST' }),
    removeQueued: (runId, itemId) =>
      apiFetch(`/api/runs/${encodeURIComponent(runId)}/queue/${encodeURIComponent(itemId)}`, { method: 'DELETE' }),
    stopRun: (runId) => apiFetch(`/api/runs/${encodeURIComponent(runId)}/stop`, { method: 'POST' }),
    uploadAttachment,
    openRunStream,
    getCarTrip: () => apiFetch('/api/cartrip'),
    enableCarTrip: (opts) => apiFetch('/api/cartrip/enable', { method: 'POST', body: JSON.stringify(opts) }),
    disableCarTrip: () => apiFetch('/api/cartrip/disable', { method: 'POST' }),
    sleepDisplay: () => apiFetch('/api/cartrip/sleep-display', { method: 'POST' }),
    getDrafts: () => apiFetch('/api/drafts'),
    getDevices: () => apiFetch('/api/devices'),
    revokeDevice: (id) => apiFetch(`/api/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    createPairQr: () => apiFetch('/api/pair/create', { method: 'POST' }),
  };
}

export function createDraftManager() {
  let drafts = readLocal();
  const timers = new Map();

  function readLocal() {
    try {
      const raw = localStorage.getItem(DRAFTS_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeLocal() {
    try {
      localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(drafts));
    } catch {
      // Ignore quota errors
    }
  }

  function sanitizeAtts(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((a) => a && !a.uploading && a.id)
      .slice(0, 10)
      .map((a) => ({
        id: a.id,
        name: a.name || 'attachment',
        mimeType: a.mimeType || 'application/octet-stream',
        size: Number(a.size) || 0,
        isImage: Boolean(a.isImage),
        url: a.url || `/api/attachments/${encodeURIComponent(a.id)}`,
      }));
  }

  function pushServer(key, record, { useBeacon = false, keepalive = false } = {}) {
    const payload = JSON.stringify({
      key,
      text: record?.text || '',
      attachments: record?.attachments || [],
      updatedAt: record?.updatedAt || Date.now(),
    });
    if (useBeacon && typeof navigator?.sendBeacon === 'function') {
      try {
        if (navigator.sendBeacon('/api/drafts', new Blob([payload], { type: 'text/plain;charset=UTF-8' }))) return;
      } catch {
        // Fallback to fetch
      }
    }
    fetch('/api/drafts', {
      method: 'PUT',
      credentials: 'same-origin',
      keepalive: Boolean(keepalive || useBeacon),
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    }).catch(() => {});
  }

  function scheduleSync(key, { immediate = false, useBeacon = false } = {}) {
    if (!key) return;
    const prev = timers.get(key);
    if (prev) {
      clearTimeout(prev);
      timers.delete(key);
    }
    const rec = drafts[key] || { text: '', attachments: [], updatedAt: Date.now() };
    if (immediate || useBeacon) {
      pushServer(key, rec, { useBeacon, keepalive: immediate });
      return;
    }
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        pushServer(key, drafts[key] || { text: '', attachments: [], updatedAt: Date.now() });
      }, 350),
    );
  }

  return {
    getAll: () => drafts,
    get: (key) => drafts[key] || null,
    has: (key) => {
      const d = drafts[key];
      return Boolean(d && ((d.text && d.text.trim()) || (Array.isArray(d.attachments) && d.attachments.length > 0)));
    },
    save: (key, { text = '', attachments = [] }, opts = {}) => {
      if (!key) return;
      const cleanAtts = sanitizeAtts(attachments);
      if (!String(text).trim() && cleanAtts.length === 0) {
        if (key in drafts) {
          delete drafts[key];
          writeLocal();
          scheduleSync(key, opts);
        }
        return;
      }
      drafts[key] = { text: String(text), attachments: cleanAtts, updatedAt: Date.now() };
      writeLocal();
      scheduleSync(key, opts);
    },
    clear: (key) => {
      if (!key) return;
      const t = timers.get(key);
      if (t) {
        clearTimeout(t);
        timers.delete(key);
      }
      delete drafts[key];
      writeLocal();
      fetch(`/api/drafts/${encodeURIComponent(key)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
        keepalive: true,
      }).catch(() => {});
    },
    mergeServer: (serverDrafts) => {
      if (!serverDrafts || typeof serverDrafts !== 'object') return;
      let changed = false;
      for (const [key, remote] of Object.entries(serverDrafts)) {
        const local = drafts[key];
        const lTs = Number(local?.updatedAt) || 0;
        const rTs = Number(remote?.updatedAt) || 0;
        if (remote && (!local || rTs > lTs)) {
          drafts[key] = {
            text: String(remote.text || ''),
            attachments: sanitizeAtts(remote.attachments),
            updatedAt: rTs || Date.now(),
          };
          changed = true;
        }
      }
      if (changed) writeLocal();
    },
    sessionKey: (engine, id) => `session:${engine}:${id}`,
    forkKey: (engine, id) => `fork:${engine}:${id}`,
    newKey: (folderPath) => (folderPath ? `new:${folderPath}` : 'new:default'),
  };
}

export function readLastOpenedSession() {
  try {
    const raw = localStorage.getItem(LAST_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw);
    return p?.id && p?.engine ? p : null;
  } catch {
    return null;
  }
}

export function saveLastOpenedSession(sess) {
  if (!sess?.id || !sess?.engine) return;
  try {
    localStorage.setItem(LAST_SESSION_STORAGE_KEY, JSON.stringify({ id: sess.id, engine: sess.engine, cwd: sess.cwd || '' }));
  } catch {
    // Ignore
  }
}

export function clearLastOpenedSession() {
  try {
    localStorage.removeItem(LAST_SESSION_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function installVisualViewportVars(onKeyboardToggle) {
  const root = document.documentElement;
  let lastKb = false;
  const sync = () => {
    const vv = window.visualViewport;
    if (!vv) {
      root.style.setProperty('--vv-height', `${window.innerHeight}px`);
      root.style.setProperty('--vv-top', '0px');
      return;
    }
    const h = Math.max(240, Math.round(vv.height));
    const top = Math.max(0, Math.round(vv.offsetTop));
    const kbOpen = window.innerHeight - vv.height > 120;
    root.style.setProperty('--vv-height', `${h}px`);
    root.style.setProperty('--vv-top', `${top}px`);
    document.body.classList.toggle('kb-open', kbOpen);
    if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
    if (kbOpen !== lastKb) {
      lastKb = kbOpen;
      onKeyboardToggle?.(kbOpen);
    }
  };
  sync();
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', sync);
    window.visualViewport.addEventListener('scroll', sync);
  }
  window.addEventListener('resize', sync);
  window.addEventListener('orientationchange', () => setTimeout(sync, 120));
  return sync;
}

export function combineVoiceText(prefix, spoken) {
  const cleanSpoken = String(spoken || '').trimStart();
  if (!prefix) return cleanSpoken;
  if (!cleanSpoken) return prefix;
  return /\s$/.test(prefix) ? `${prefix}${cleanSpoken}` : `${prefix} ${cleanSpoken}`;
}
