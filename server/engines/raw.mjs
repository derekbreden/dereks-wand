import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {
  formatAttachmentPathsNote,
  readAttachmentInlineImage,
  readAttachmentTextPreview,
  toPublicAttachment,
} from '../attachments.mjs';
import { pickDefaultEffort, withDefaultEffort } from './effort.mjs';

const execFileAsync = promisify(execFile);

export const id = 'raw';
export const label = 'Raw API';

const HOME = os.homedir();
const DEFAULT_CWD = process.env.THINK_ROOT_DIR || path.join(HOME, 'Developer');
const DEV_ROOT = DEFAULT_CWD;
const LOCKBOX_BIN = path.join(HOME, '.local/bin/lockbox');
const TRANSCRIPT_INDEX_BIN = path.join(HOME, '.local/bin/transcript-index');
function getSessionsDir() {
  const base = process.env.THINK_STATE_DIR || path.join(HOME, '.local', 'state', 'think');
  return path.join(base, 'raw-sessions');
}

const TINKER_BASE_URL = 'https://tinker.thinkingmachines.dev/services/tinker-prod/anthropic/api/v1';
const INKLING_SIGNATURE_PLACEHOLDER = 'opencode-unsigned';
const MAX_TOOL_STEPS = 5;

const PROVIDERS = {
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic',
    lockboxKey: 'anthropic',
    models: [
      { id: 'anthropic/claude-opus-5-6', model: 'claude-opus-5-6', label: 'Claude Opus 5.6', efforts: ['low', 'medium', 'high', 'max'], default: true },
      { id: 'anthropic/claude-sonnet-5-6', model: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', efforts: ['low', 'medium', 'high', 'max'] },
      { id: 'anthropic/claude-fable-5-2', model: 'claude-fable-5-2', label: 'Claude Fable 5.2', efforts: ['low', 'medium', 'high', 'max'] },
      { id: 'anthropic/claude-haiku-5-5', model: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', efforts: ['low', 'medium', 'high'] },
      { id: 'anthropic/claude-opus-4-7', model: 'claude-opus-4-7', label: 'Claude Opus 4.7', efforts: ['low', 'medium', 'high', 'max'] },
      { id: 'anthropic/claude-sonnet-4-6', model: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', efforts: ['low', 'medium', 'high'] },
    ],
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    lockboxKey: 'openai',
    models: [
      { id: 'openai/gpt-6.3-astra', model: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { id: 'openai/gpt-6.2-sol', model: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { id: 'openai/gpt-6-luna', model: 'gpt-6-luna', label: 'GPT-6-Luna', efforts: ['low', 'medium', 'high'] },
    ],
  },
  gemini: {
    id: 'gemini',
    label: 'Gemini',
    lockboxKey: 'gemini',
    models: [
      { id: 'gemini/gemini-4-hydrogen', model: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', efforts: ['low', 'medium', 'high'] },
      { id: 'gemini/gemini-4-carbon', model: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'] },
      { id: 'gemini/gemini-3-flash-preview', model: 'gemini-3-flash-preview', label: 'Gemini 3 Flash', efforts: ['low', 'medium', 'high'] },
      { id: 'gemini/gemini-3.1-flash-lite', model: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite', efforts: ['low', 'medium', 'high'] },
    ],
  },
  tinker: {
    id: 'tinker',
    label: 'Thinking Machines',
    lockboxKey: 'tinker',
    models: [
      { id: 'tinker/thinkingmachines/Inkling-2-Mini', model: 'thinkingmachines/Inkling-2-Mini', label: 'Inkling 2 Mini', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    ],
  },
};

// Secrets live strictly in RAM, never logged, never returned to callers, never written to disk.
const secretCache = new Map();

async function lockboxHas(name) {
  if (!fs.existsSync(LOCKBOX_BIN)) return false;
  try {
    await execFileAsync(LOCKBOX_BIN, ['has', name], { timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

async function getSecretInMemory(lockboxName) {
  if (secretCache.has(lockboxName)) return secretCache.get(lockboxName);
  if (!fs.existsSync(LOCKBOX_BIN)) {
    throw new Error(`lockbox CLI not found; add ${lockboxName} key via lockbox`);
  }
  const { stdout } = await execFileAsync(LOCKBOX_BIN, ['get', lockboxName], {
    timeout: 5000,
    maxBuffer: 64 * 1024,
  });
  const val = stdout.trim();
  if (!val) throw new Error(`No key stored in lockbox for "${lockboxName}"`);
  secretCache.set(lockboxName, val);
  return val;
}

function resolveModelSpec(requestedId) {
  const rawId = requestedId || 'anthropic/claude-opus-5-6';
  for (const prov of Object.values(PROVIDERS)) {
    const exact = prov.models.find((m) => m.id === rawId || m.model === rawId);
    if (exact) {
      return {
        provider: prov.id,
        lockboxKey: prov.lockboxKey,
        model: exact.model,
        fullId: exact.id,
        efforts: exact.efforts || [],
      };
    }
  }
  if (rawId.includes('/')) {
    const slash = rawId.indexOf('/');
    const prefix = rawId.slice(0, slash);
    const rest = rawId.slice(slash + 1);
    if (PROVIDERS[prefix]) {
      return { provider: prefix, lockboxKey: PROVIDERS[prefix].lockboxKey, model: rest, fullId: rawId };
    }
    if (prefix === 'thinkingmachines') {
      return { provider: 'tinker', lockboxKey: 'tinker', model: rawId, fullId: `tinker/${rawId}` };
    }
  }
  if (rawId.startsWith('claude')) return { provider: 'anthropic', lockboxKey: 'anthropic', model: rawId, fullId: `anthropic/${rawId}` };
  if (rawId.startsWith('gpt-') || rawId.startsWith('o3') || rawId.startsWith('o4')) {
    return { provider: 'openai', lockboxKey: 'openai', model: rawId, fullId: `openai/${rawId}` };
  }
  if (rawId.startsWith('gemini')) return { provider: 'gemini', lockboxKey: 'gemini', model: rawId, fullId: `gemini/${rawId}` };
  return { provider: 'anthropic', lockboxKey: 'anthropic', model: 'claude-opus-5-6', fullId: 'anthropic/claude-opus-5-6' };
}

function normalizePath(p) {
  if (!p) return '';
  let out = String(p).trim();
  if (out.length > 1 && out.endsWith('/')) out = out.slice(0, -1);
  return out;
}

function ensureSessionsDir() {
  fs.mkdirSync(getSessionsDir(), { recursive: true });
}

function sessionFilePath(sessionId) {
  const safeId = String(sessionId).replace(/[^a-zA-Z0-9._-]/g, '');
  return path.join(getSessionsDir(), `${safeId}.json`);
}

function loadSession(sessionId) {
  if (!sessionId) return null;
  const p = sessionFilePath(sessionId);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

function saveSession(session) {
  ensureSessionsDir();
  const p = sessionFilePath(session.id);
  const tmp = `${p}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(session, null, 2), 'utf8');
  fs.renameSync(tmp, p);
}

export function deleteSession(sessionId) {
  const p = sessionFilePath(sessionId);
  try {
    if (fs.existsSync(p)) fs.unlinkSync(p);
    return true;
  } catch {
    return false;
  }
}

export async function setTitle(sessionId, title = '') {
  if (!sessionId) return { ok: false, error: 'Missing sessionId' };
  const session = loadSession(sessionId);
  if (!session) return { ok: false, error: 'Raw session not found' };
  const clean = String(title || '').trim();
  session.title = clean || 'Untitled Raw Session';
  saveSession(session);
  return { ok: true };
}

export async function getStatus() {
  const checks = await Promise.all(
    Object.values(PROVIDERS).map(async (prov) => ({
      prov,
      available: await lockboxHas(prov.lockboxKey),
    }))
  );

  const models = [];
  const availableNames = [];
  for (const { prov, available } of checks) {
    if (!available) continue;
    availableNames.push(prov.label);
    for (const m of prov.models) {
      models.push(withDefaultEffort({
        id: m.id,
        label: m.label,
        provider: prov.id,
        efforts: m.efforts,
        ...(m.default ? { default: true } : {}),
      }));
    }
  }

  return {
    id,
    label,
    ok: availableNames.length > 0,
    authMode: availableNames.length > 0 ? 'lockbox-api' : 'missing',
    detail: availableNames.length > 0
      ? `Direct API via lockbox (${availableNames.join(', ')})`
      : 'No API keys found in lockbox (anthropic, openai, gemini, tinker)',
    models,
  };
}

export async function listSessions({ cwd, limit = 25, all = false } = {}) {
  const normFilter = cwd ? normalizePath(cwd) : '';
  const safeLimit = Math.max(1, Math.min(Number(limit) || 25, 200));
  const sessionsDir = getSessionsDir();
  if (!fs.existsSync(sessionsDir)) return [];

  let files = [];
  try {
    files = fs.readdirSync(sessionsDir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }

  const sessions = [];
  for (const file of files) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(sessionsDir, file), 'utf8'));
      const sessionCwd = normalizePath(data.cwd || '');
      if (normFilter && sessionCwd !== normFilter) continue;
      sessions.push({
        id: data.id,
        engine: id,
        title: data.title || 'Untitled Raw Session',
        cwd: sessionCwd,
        updatedAt: data.updatedAt || data.createdAt || new Date(0).toISOString(),
        mode: 'raw',
      });
    } catch {
      // skip corrupt session json
    }
  }

  return sessions
    .sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : b.updatedAt < a.updatedAt ? -1 : 0))
    .slice(0, all ? Infinity : safeLimit);
}

export async function getSessionMessages({ id: sessionId } = {}) {
  const session = loadSession(sessionId);
  if (!session || !Array.isArray(session.messages)) return [];
  return session.messages.map((m) => ({
    role: m.role === 'user' ? 'user' : 'assistant',
    ...(m.role === 'user' && typeof m.clientId === 'string' ? { clientId: m.clientId } : {}),
    text: String(m.text || ''),
    thinking: String(m.thinking || ''),
    ...(Array.isArray(m.attachments) && m.attachments.length ? { attachments: m.attachments } : {}),
    ts: m.ts || '',
  }));
}

// --- Read-only Sandboxed Tools ---

function isLocalResident(filePath) {
  try {
    const ls = fs.lstatSync(filePath);
    if (ls.isSymbolicLink()) {
      const target = fs.readlinkSync(filePath);
      if (target.includes('Mobile Documents')) return false;
      const ts = fs.statSync(filePath);
      return ts.size === 0 || ts.blocks > 0;
    }
    return ls.size === 0 || ls.blocks > 0;
  } catch {
    return false;
  }
}

function resolveAllowedPath(inputPath, workDir) {
  const base = workDir || DEFAULT_CWD;
  const resolved = path.resolve(base, inputPath || '.');
  const allowedRoots = [normalizePath(base), normalizePath(DEV_ROOT)].filter(Boolean);
  const norm = normalizePath(resolved);
  const ok = allowedRoots.some((root) => norm === root || norm.startsWith(`${root}/`));
  if (!ok) {
    throw new Error(`Path outside allowed read-only folders (${base} or the workspace root)`);
  }
  return resolved;
}

const TOOL_SPECS = [
  {
    name: 'list_files',
    description: 'List files and folders inside the active folder or the workspace root (read-only).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative or absolute path within the active folder or the workspace root. Defaults to ".".' },
      },
      required: [],
    },
  },
  {
    name: 'read_file',
    description: 'Read a text file inside the active folder or the workspace root (read-only, capped at 400 lines).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative or absolute path to a file.' },
        startLine: { type: 'integer', description: 'Optional 1-based start line.' },
        endLine: { type: 'integer', description: 'Optional 1-based inclusive end line.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_transcripts',
    description: 'Search the user\'s past agent and chat transcripts locally via transcript-index (human messages only, zero iCloud downloads).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search words or FTS5 query.' },
        project: { type: 'string', description: 'Optional project name substring filter.' },
        limit: { type: 'integer', description: 'Max results (default 8, max 10).' },
      },
      required: ['query'],
    },
  },
];

async function executeReadOnlyTool(name, input, workDir, signal) {
  const args = input && typeof input === 'object' ? input : {};

  if (name === 'list_files') {
    const dirPath = resolveAllowedPath(args.path || '.', workDir);
    const entries = fs.readdirSync(dirPath, { withFileTypes: true })
      .filter((e) => !['.git', 'node_modules', '.DS_Store'].includes(e.name))
      .slice(0, 150)
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
    return JSON.stringify({ path: dirPath, entries });
  }

  if (name === 'read_file') {
    if (!args.path) throw new Error('read_file requires path');
    const filePath = resolveAllowedPath(args.path, workDir);
    if (!isLocalResident(filePath)) {
      throw new Error('File is not resident locally (skipped to avoid iCloud download)');
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new Error('Target path is not a regular file');
    if (stat.size > 2 * 1024 * 1024) {
      throw new Error(`File too large (${stat.size} bytes)`);
    }
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split('\n');
    const start = Math.max(1, Number(args.startLine) || 1);
    const maxEnd = Math.min(lines.length, start + 399);
    const end = args.endLine ? Math.min(maxEnd, Number(args.endLine)) : maxEnd;
    const slice = lines.slice(start - 1, end).join('\n').slice(0, 32 * 1024);
    return JSON.stringify({
      path: filePath,
      totalLines: lines.length,
      startLine: start,
      endLine: end,
      content: slice,
    });
  }

  if (name === 'search_transcripts') {
    const query = String(args.query || '').trim();
    if (!query) throw new Error('search_transcripts requires query');
    if (!fs.existsSync(TRANSCRIPT_INDEX_BIN)) {
      return JSON.stringify({ error: 'transcript-index CLI not installed' });
    }
    const lim = Math.max(1, Math.min(Number(args.limit) || 8, 10));
    const cliArgs = ['search', query, '--human-only', '--sort', 'newest', '--limit', String(lim), '--json'];
    if (args.project) cliArgs.push('--project', String(args.project));
    const { stdout } = await execFileAsync(TRANSCRIPT_INDEX_BIN, cliArgs, {
      timeout: 10_000,
      maxBuffer: 4 * 1024 * 1024,
      signal,
    });
    return stdout.trim().slice(0, 24 * 1024) || '[]';
  }

  throw new Error(`Unknown tool: ${name}`);
}

// --- SSE Stream Helper ---

async function* iterateSseEvents(responseBody) {
  const reader = responseBody.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let sepIdx;
      while ((sepIdx = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const rawBlock = buffer.slice(0, sepIdx);
        const matchLen = buffer.slice(sepIdx).startsWith('\r\n\r\n') ? 4 : 2;
        buffer = buffer.slice(sepIdx + matchLen);

        let eventName = 'message';
        const dataLines = [];
        for (const line of rawBlock.split(/\r?\n/)) {
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
        if (dataLines.length > 0) {
          yield { event: eventName, data: dataLines.join('\n') };
        }
      }
    }
    if (buffer.trim()) {
      const dataLines = buffer.split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart());
      if (dataLines.length > 0) {
        yield { event: 'message', data: dataLines.join('\n') };
      }
    }
  } finally {
    reader.releaseLock();
  }
}

// --- Provider Drivers ---

async function callAnthropicLike({
  baseUrl,
  apiKey,
  model,
  effort,
  systemPrompt,
  messages,
  toolsEnabled,
  isInkling,
  signal,
  onDelta,
  onThinking,
}) {
  const body = {
    model,
    max_tokens: 8192,
    stream: true,
    messages,
  };
  if (systemPrompt) body.system = systemPrompt;
  if (toolsEnabled) {
    body.tools = TOOL_SPECS.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
  }
  if (isInkling) {
    body.thinking = { type: 'adaptive', display: 'summarized' };
    if (effort) body.output_config = { effort };
  } else if (effort && ['low', 'medium', 'high', 'max'].includes(effort)) {
    body.output_config = { effort };
  }

  const res = await fetch(`${baseUrl}/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`API HTTP ${res.status}: ${errBody.slice(0, 300)}`);
  }

  const contentBlocks = [];
  const blockMap = new Map();
  let text = '';
  let thinking = '';
  let usage = null;

  for await (const frame of iterateSseEvents(res.body)) {
    if (frame.data === '[DONE]') break;
    let evt;
    try {
      evt = JSON.parse(frame.data);
    } catch {
      continue;
    }

    if (evt.type === 'message_start' && evt.message?.usage) {
      usage = { ...evt.message.usage };
    } else if (evt.type === 'message_delta' && evt.usage) {
      usage = { ...(usage || {}), ...evt.usage };
    } else if (evt.type === 'content_block_start') {
      const cb = evt.content_block || {};
      const entry = {
        type: cb.type,
        text: cb.text || '',
        thinking: cb.thinking || '',
        signature: cb.signature || '',
        id: cb.id,
        name: cb.name,
        inputJson: '',
      };
      blockMap.set(evt.index, entry);
      contentBlocks.push(entry);
    } else if (evt.type === 'content_block_delta') {
      const entry = blockMap.get(evt.index);
      const d = evt.delta || {};
      if (d.type === 'text_delta' && d.text) {
        if (entry) entry.text += d.text;
        text += d.text;
        onDelta(d.text);
      } else if (d.type === 'thinking_delta' && d.thinking) {
        if (entry) entry.thinking += d.thinking;
        thinking += d.thinking;
        onThinking(d.thinking);
      } else if (d.type === 'signature_delta' && d.signature) {
        if (entry) entry.signature += d.signature;
      } else if (d.type === 'input_json_delta' && d.partial_json) {
        if (entry) entry.inputJson += d.partial_json;
      }
    } else if (evt.type === 'error') {
      throw new Error(evt.error?.message || JSON.stringify(evt.error || evt));
    }
  }

  const assistantBlocks = [];
  const toolCalls = [];
  for (const b of contentBlocks) {
    if (b.type === 'thinking') {
      assistantBlocks.push({
        type: 'thinking',
        thinking: b.thinking,
        signature: b.signature || (isInkling ? INKLING_SIGNATURE_PLACEHOLDER : ''),
      });
    } else if (b.type === 'text') {
      assistantBlocks.push({ type: 'text', text: b.text });
    } else if (b.type === 'tool_use') {
      let parsedInput = {};
      try {
        parsedInput = b.inputJson ? JSON.parse(b.inputJson) : {};
      } catch {
        parsedInput = {};
      }
      assistantBlocks.push({ type: 'tool_use', id: b.id, name: b.name, input: parsedInput });
      toolCalls.push({ id: b.id, name: b.name, input: parsedInput });
    }
  }

  return { text, thinking, toolCalls, assistantBlocks, usage };
}

async function callOpenAiResponses({
  apiKey,
  model,
  effort,
  systemPrompt,
  inputItems,
  toolsEnabled,
  signal,
  onDelta,
  onThinking,
}) {
  const body = {
    model,
    input: inputItems,
    stream: true,
    max_output_tokens: 8192,
  };
  if (systemPrompt) body.instructions = systemPrompt;
  if (effort && ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
    body.reasoning = { effort, summary: 'auto' };
  }
  if (toolsEnabled) {
    body.tools = TOOL_SPECS.map((t) => ({
      type: 'function',
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));
  }

  const res = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`OpenAI API HTTP ${res.status}: ${errBody.slice(0, 300)}`);
  }

  let text = '';
  let thinking = '';
  let usage = null;
  const toolCalls = [];
  const rawOutputItems = [];

  for await (const frame of iterateSseEvents(res.body)) {
    if (frame.data === '[DONE]') break;
    let evt;
    try {
      evt = JSON.parse(frame.data);
    } catch {
      continue;
    }

    if (evt.type === 'response.output_text.delta' && evt.delta) {
      text += evt.delta;
      onDelta(evt.delta);
    } else if (
      (evt.type === 'response.reasoning_summary_text.delta' || evt.type === 'response.reasoning_text.delta')
      && evt.delta
    ) {
      thinking += evt.delta;
      onThinking(evt.delta);
    } else if (evt.type === 'response.output_item.done' && evt.item) {
      rawOutputItems.push(evt.item);
      if (evt.item.type === 'function_call') {
        let parsedInput = {};
        try {
          parsedInput = evt.item.arguments ? JSON.parse(evt.item.arguments) : {};
        } catch {
          parsedInput = {};
        }
        toolCalls.push({
          id: evt.item.call_id || evt.item.id,
          name: evt.item.name,
          input: parsedInput,
        });
      }
    } else if (evt.type === 'response.completed' && evt.response?.usage) {
      usage = evt.response.usage;
    } else if (evt.type === 'error') {
      throw new Error(evt.message || evt.error?.message || 'OpenAI streaming error');
    }
  }

  return { text, thinking, toolCalls, rawOutputItems, usage };
}

async function callGeminiStream({
  apiKey,
  model,
  effort,
  systemPrompt,
  contents,
  toolsEnabled,
  signal,
  onDelta,
  onThinking,
}) {
  const body = {
    contents,
    generationConfig: {
      maxOutputTokens: 8192,
    },
  };
  if (systemPrompt) {
    body.systemInstruction = { parts: [{ text: systemPrompt }] };
  }
  if (effort) {
    const budgetMap = { low: 1024, medium: 4096, high: 8192 };
    if (budgetMap[effort]) {
      body.generationConfig.thinkingConfig = {
        includeThoughts: true,
        thinkingBudget: budgetMap[effort],
      };
    }
  }
  if (toolsEnabled) {
    body.tools = [{
      functionDeclarations: TOOL_SPECS.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
    }];
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`Gemini API HTTP ${res.status}: ${errBody.slice(0, 300)}`);
  }

  let text = '';
  let thinking = '';
  let usage = null;
  const toolCalls = [];
  const modelParts = [];

  for await (const frame of iterateSseEvents(res.body)) {
    if (frame.data === '[DONE]') break;
    let evt;
    try {
      evt = JSON.parse(frame.data);
    } catch {
      continue;
    }

    if (evt.usageMetadata) usage = evt.usageMetadata;
    const parts = evt.candidates?.[0]?.content?.parts || [];
    for (const part of parts) {
      if (part.thought && part.text) {
        thinking += part.text;
        onThinking(part.text);
      } else if (typeof part.text === 'string' && part.text) {
        text += part.text;
        modelParts.push({ text: part.text });
        onDelta(part.text);
      } else if (part.functionCall) {
        const fc = part.functionCall;
        modelParts.push({ functionCall: fc });
        toolCalls.push({
          id: fc.id || crypto.randomUUID(),
          name: fc.name,
          input: fc.args || {},
        });
      }
    }
  }

  return { text, thinking, toolCalls, modelParts, usage };
}

function formatToolDetail(name, input) {
  if (!input || typeof input !== 'object') return '';
  if (name === 'list_files') return input.path || '.';
  if (name === 'read_file') return input.path || '';
  if (name === 'search_transcripts') return input.query || '';
  return '';
}

async function runSingleNoToolCall({ spec, apiKey, systemPrompt, userPrompt, signal, onDelta }) {
  let text = '';
  const noop = () => {};
  const forwardDelta = (d) => {
    text += d;
    if (onDelta) onDelta(d);
  };
  if (spec.provider === 'anthropic' || spec.provider === 'tinker') {
    const res = await callAnthropicLike({
      baseUrl: spec.provider === 'tinker' ? TINKER_BASE_URL : 'https://api.anthropic.com/v1',
      apiKey,
      model: spec.model,
      effort: 'low',
      systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
      toolsEnabled: false,
      isInkling: spec.provider === 'tinker',
      signal,
      onDelta: forwardDelta,
      onThinking: noop,
    });
    return res.text || text;
  }
  if (spec.provider === 'openai') {
    const res = await callOpenAiResponses({
      apiKey,
      model: spec.model,
      effort: 'low',
      systemPrompt,
      inputItems: [{ role: 'user', content: userPrompt }],
      toolsEnabled: false,
      signal,
      onDelta: forwardDelta,
      onThinking: noop,
    });
    return res.text || text;
  }
  const res = await callGeminiStream({
    apiKey,
    model: spec.model,
    effort: 'low',
    systemPrompt,
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    toolsEnabled: false,
    signal,
    onDelta: forwardDelta,
    onThinking: noop,
  });
  return res.text || text;
}

async function runMultiReading({ spec, apiKey, prompt, signal, emit, onThinking }) {
  emit({ type: 'thinking', text: 'Exploring 3 parallel readings (Direct, Structural, Contrarian)…\n' });
  const lenses = [
    {
      name: '1 · Direct',
      instruction: 'Read this prompt literally and pragmatically. In 2-4 crisp bullet points, state the most immediate need, what is already settled, and the simplest direct answer.',
    },
    {
      name: '2 · Structural',
      instruction: 'Look beneath the surface of this prompt. In 2-4 crisp bullet points, name the deeper tension, real-world constraint, or larger aim this prompt might really be pointing at.',
    },
    {
      name: '3 · Contrarian',
      instruction: 'Challenge the framing of this prompt constructively. In 2-4 crisp bullet points, identify one hidden assumption and propose a genuinely different angle or alternative in kind.',
    },
  ];

  const readings = await Promise.all(
    lenses.map(async (lens) => {
      const out = await runSingleNoToolCall({
        spec,
        apiKey,
        systemPrompt: lens.instruction,
        userPrompt: prompt,
        signal,
        onDelta: (chunk) => emit({ type: 'delta', lane: lens.name, text: chunk }),
      });
      const block = `\n### ${lens.name}\n${out.trim()}\n`;
      onThinking(block);
      return { name: lens.name, text: out.trim() };
    })
  );

  return readings
    .map((r) => `${r.name}:\n${r.text}`)
    .join('\n\n');
}

function buildRawTextWithFiles(baseText, attachments = []) {
  const parts = [];
  if (baseText && String(baseText).trim()) {
    parts.push(String(baseText));
  } else if (attachments.length > 0) {
    parts.push('Please inspect the attached file(s).');
  }
  const nonImageNotes = [];
  for (const att of attachments) {
    if (att.isImage) continue;
    const textBody = readAttachmentTextPreview(att);
    if (textBody !== null) {
      nonImageNotes.push(`[Attached file: ${att.name} (${att.mimeType})]\n\`\`\`\n${textBody}\n\`\`\``);
    } else {
      nonImageNotes.push(formatAttachmentPathsNote([att]));
    }
  }
  if (nonImageNotes.length > 0) parts.push(nonImageNotes.join('\n\n'));
  return parts.join('\n\n');
}

function buildAnthropicUserContent(text, attachments = []) {
  if (!attachments.length) return String(text ?? '');
  const blocks = [];
  for (const att of attachments) {
    const img = readAttachmentInlineImage(att);
    if (img) {
      blocks.push({
        type: 'image',
        source: { type: 'base64', media_type: img.mimeType, data: img.data },
      });
    }
  }
  blocks.push({ type: 'text', text: buildRawTextWithFiles(text, attachments) });
  return blocks;
}

function buildOpenAiUserContent(text, attachments = []) {
  if (!attachments.length) return String(text ?? '');
  const parts = [];
  for (const att of attachments) {
    const img = readAttachmentInlineImage(att);
    if (img) {
      parts.push({
        type: 'input_image',
        image_url: `data:${img.mimeType};base64,${img.data}`,
      });
    }
  }
  parts.push({ type: 'input_text', text: buildRawTextWithFiles(text, attachments) });
  return parts;
}

function buildGeminiUserParts(text, attachments = []) {
  const parts = [];
  for (const att of attachments) {
    const img = readAttachmentInlineImage(att);
    if (img) {
      parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
    }
  }
  parts.push({ text: buildRawTextWithFiles(text, attachments) });
  return parts;
}

export function startTurn({
  sessionId,
  castID,
  cwd,
  prompt,
  attachments = [],
  mode = 'raw',
  model,
  effort,
  options = {},
  onEvent,
} = {}) {
  const runId = crypto.randomUUID();
  const workDir = cwd || DEFAULT_CWD;
  const emit = typeof onEvent === 'function' ? onEvent : () => {};
  const controller = new AbortController();
  const resolvedAttachments = Array.isArray(attachments) ? attachments : [];
  const publicAttachments = resolvedAttachments.map(toPublicAttachment).filter(Boolean);

  const spec = resolveModelSpec(model);
  const resolvedEffort = effort || pickDefaultEffort(spec.efforts || [], spec.fullId);
  const toolsEnabled = options.tools !== undefined
    ? Boolean(options.tools)
    : options.includeContext !== undefined
      ? Boolean(options.includeContext)
      : options.readFolder !== undefined
        ? Boolean(options.readFolder)
        : true;
  const multiReading = Boolean(options.multiReading ?? options.parallel ?? options.threeWay ?? false);
  const ephemeral = Boolean(options.ephemeral);

  let session = sessionId ? loadSession(sessionId) : null;
  const isNew = !session;
  if (!session) {
    const newId = sessionId || crypto.randomUUID();
    const trimmedTitle = String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    session = {
      id: newId,
      engine: id,
      title: trimmedTitle || 'Raw Conversation',
      cwd: normalizePath(workDir),
      model: spec.fullId,
      mode: mode || 'raw',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [],
    };
  }

  let fullText = '';
  let fullThinking = '';
  let stopped = false;
  let settled = false;
  let usage = null;

  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });

  function finish(payload) {
    if (settled) return;
    settled = true;
    emit({ type: 'done', ...payload });
    resolveDone(payload);
  }

  const emitDelta = (chunk) => {
    fullText += chunk;
    emit(multiReading ? { type: 'delta', lane: 'Synthesis', text: chunk } : { type: 'delta', text: chunk });
  };

  const emitThinking = (chunk) => {
    fullThinking += chunk;
    emit({ type: 'thinking', text: chunk });
  };

  (async () => {
    try {
      emit({ type: 'init', sessionId: session.id, engine: id, isNew });

      const apiKey = await getSecretInMemory(spec.lockboxKey);
      const baseSystem = options.systemPrompt !== undefined
        ? String(options.systemPrompt)
        : '';

      let effectiveSystem = baseSystem;
      if (toolsEnabled) {
        effectiveSystem = `${baseSystem}\n\nActive working folder: ${workDir}`.trim();
      }

      let userTurnText = String(prompt ?? '');
      if (multiReading && !stopped) {
        const synthesisBrief = await runMultiReading({
          spec,
          apiKey,
          prompt: userTurnText,
          signal: controller.signal,
          emit,
          onThinking: emitThinking,
        });
        effectiveSystem = [
          effectiveSystem,
          'You also have three brief preliminary readings of the user\'s prompt below. Use them to sharpen your judgment, surface the strongest framing or distinct options in kind, and write one direct, natural response without mechanically listing "Reading 1/2/3".',
          synthesisBrief,
        ].filter(Boolean).join('\n\n');
      }

      const historyMessages = session.messages.map((m) => ({
        role: m.role === 'user' ? 'user' : 'assistant',
        text: m.text,
      }));

      // Run provider streaming + optional read-only tool loop (max 5 steps)
      if (spec.provider === 'anthropic' || spec.provider === 'tinker') {
        const conv = [
          ...historyMessages.map((m) => ({ role: m.role, content: m.text })),
          { role: 'user', content: buildAnthropicUserContent(userTurnText, resolvedAttachments) },
        ];
        const baseUrl = spec.provider === 'tinker' ? TINKER_BASE_URL : 'https://api.anthropic.com/v1';

        for (let step = 0; step <= MAX_TOOL_STEPS; step++) {
          const allowToolsThisStep = toolsEnabled && step < MAX_TOOL_STEPS;
          const res = await callAnthropicLike({
            baseUrl,
            apiKey,
            model: spec.model,
            effort: resolvedEffort,
            systemPrompt: effectiveSystem,
            messages: conv,
            toolsEnabled: allowToolsThisStep,
            isInkling: spec.provider === 'tinker',
            signal: controller.signal,
            onDelta: emitDelta,
            onThinking: emitThinking,
          });
          usage = res.usage || usage;
          if (!res.toolCalls.length || !allowToolsThisStep) break;

          conv.push({ role: 'assistant', content: res.assistantBlocks });
          const toolResults = [];
          for (const call of res.toolCalls) {
            emit({ type: 'tool', name: call.name, state: 'start', id: call.id, detail: formatToolDetail(call.name, call.input) });
            let out;
            let isError = false;
            try {
              out = await executeReadOnlyTool(call.name, call.input, workDir, controller.signal);
            } catch (err) {
              out = JSON.stringify({ error: err.message });
              isError = true;
            }
            toolResults.push({
              type: 'tool_result',
              tool_use_id: call.id,
              content: out,
              ...(isError ? { is_error: true } : {}),
            });
          }
          conv.push({ role: 'user', content: toolResults });
        }
      } else if (spec.provider === 'openai') {
        const inputItems = [
          ...historyMessages.map((m) => ({ role: m.role, content: m.text })),
          { role: 'user', content: buildOpenAiUserContent(userTurnText, resolvedAttachments) },
        ];

        for (let step = 0; step <= MAX_TOOL_STEPS; step++) {
          const allowToolsThisStep = toolsEnabled && step < MAX_TOOL_STEPS;
          const res = await callOpenAiResponses({
            apiKey,
            model: spec.model,
            effort: resolvedEffort,
            systemPrompt: effectiveSystem,
            inputItems,
            toolsEnabled: allowToolsThisStep,
            signal: controller.signal,
            onDelta: emitDelta,
            onThinking: emitThinking,
          });
          usage = res.usage || usage;
          if (!res.toolCalls.length || !allowToolsThisStep) break;

          for (const item of res.rawOutputItems) {
            inputItems.push(item);
          }
          for (const call of res.toolCalls) {
            emit({ type: 'tool', name: call.name, state: 'start', id: call.id, detail: formatToolDetail(call.name, call.input) });
            let out;
            let isError = false;
            try {
              out = await executeReadOnlyTool(call.name, call.input, workDir, controller.signal);
            } catch (err) {
              out = JSON.stringify({ error: err.message });
              isError = true;
            }
            inputItems.push({
              type: 'function_call_output',
              call_id: call.id,
              output: out,
            });
          }
        }
      } else {
        const contents = [
          ...historyMessages.map((m) => ({
            role: m.role === 'user' ? 'user' : 'model',
            parts: [{ text: m.text }],
          })),
          { role: 'user', parts: buildGeminiUserParts(userTurnText, resolvedAttachments) },
        ];

        for (let step = 0; step <= MAX_TOOL_STEPS; step++) {
          const allowToolsThisStep = toolsEnabled && step < MAX_TOOL_STEPS;
          const res = await callGeminiStream({
            apiKey,
            model: spec.model,
            effort: resolvedEffort,
            systemPrompt: effectiveSystem,
            contents,
            toolsEnabled: allowToolsThisStep,
            signal: controller.signal,
            onDelta: emitDelta,
            onThinking: emitThinking,
          });
          usage = res.usage || usage;
          if (!res.toolCalls.length || !allowToolsThisStep) break;

          contents.push({ role: 'model', parts: res.modelParts });
          const responseParts = [];
          for (const call of res.toolCalls) {
            emit({ type: 'tool', name: call.name, state: 'start', id: call.id, detail: formatToolDetail(call.name, call.input) });
            let out;
            let isError = false;
            try {
              out = await executeReadOnlyTool(call.name, call.input, workDir, controller.signal);
            } catch (err) {
              out = JSON.stringify({ error: err.message });
              isError = true;
            }
            let parsed = { result: out };
            try {
              parsed = JSON.parse(out);
            } catch {
              // keep wrapped
            }
            responseParts.push({
              functionResponse: {
                name: call.name,
                response: parsed,
              },
            });
          }
          contents.push({ role: 'user', parts: responseParts });
        }
      }

      const now = new Date().toISOString();
      session.messages.push({
        role: 'user',
        ...(castID ? { clientId: castID } : {}),
        text: String(prompt ?? ''),
        thinking: '',
        ...(publicAttachments.length ? { attachments: publicAttachments } : {}),
        ts: now,
      });
      session.messages.push({ role: 'assistant', text: fullText, thinking: fullThinking, ts: now });
      session.updatedAt = now;
      session.model = spec.fullId;
      if (!ephemeral) {
        saveSession(session);
      }

      finish({
        sessionId: session.id,
        text: fullText,
        thinking: fullThinking,
        stopped: false,
        usage: usage || undefined,
      });
    } catch (err) {
      if (stopped || err?.name === 'AbortError' || controller.signal.aborted) {
        if (!ephemeral && fullText) {
          const now = new Date().toISOString();
          session.messages.push({
            role: 'user',
            ...(castID ? { clientId: castID } : {}),
            text: String(prompt ?? ''),
            thinking: '',
            ...(publicAttachments.length ? { attachments: publicAttachments } : {}),
            ts: now,
          });
          session.messages.push({ role: 'assistant', text: fullText, thinking: fullThinking, ts: now });
          session.updatedAt = now;
          saveSession(session);
        }
        finish({
          sessionId: session.id,
          text: fullText,
          thinking: fullThinking,
          stopped: true,
        });
        return;
      }

      const safeMessage = String(err?.message || 'Raw API request failed');
      emit({ type: 'error', error: safeMessage, message: safeMessage });
      finish({
        sessionId: session.id,
        text: fullText,
        thinking: fullThinking,
        stopped: false,
        error: safeMessage,
      });
    }
  })();

  function stop() {
    if (settled || stopped) return;
    stopped = true;
    controller.abort();
  }

  return { runId, stop, done };
}
