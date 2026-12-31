// His own words, separated from everything other apps put around them or send
// in his place, across Claude, Antigravity and Codex. See tests/fixtures/glass.json.

const SYSTEM_REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/gi;
const SYSTEM_UPDATE_RE = /<system-update>[\s\S]*?<\/system-update>/gi;
const AGY_WRAPPER_RE =
  /<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|EPHEMERAL_MESSAGE|CONTEXT_SUMMARY|SYSTEM_MESSAGE)>[\s\S]*?<\/(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|EPHEMERAL_MESSAGE|CONTEXT_SUMMARY|SYSTEM_MESSAGE)>/gi;
const COMMAND_NAME_RE = /<command-name>\s*([\s\S]*?)\s*<\/command-name>/i;
const COMMAND_ARGS_RE = /<command-args>\s*([\s\S]*?)\s*<\/command-args>/i;
const ATTACH_MARK_RE = /^<!--\s*attach\s*-->[ \t]*\n?/gm;
const ATTACHED_FILES_NOTE_RE =
  /\n*\[Attached files on Mac:\n[\s\S]*?\](?:\n*\(Use your Read tool on any attached image or file path above to inspect it directly\.\))?\s*$/i;
const CONTINUED_RE = /^\[Continued from \w+:[\w-]+\]\s*/;
const LEGACY_CHAT_MODE_RE =
  /^\[Chat Mode — Intellectual Partner\][\s\S]*?\n---\n+/;
const LEGACY_DESKTOP_HANDOFF_RE =
  /^\[Continuing Antigravity Desktop conversation [^\]]+\][\s\S]*?\n(?:Derek's new message:|New message from the user:)\s*\n+/;

/** What the glass says where he stopped a reply. */
export const YOU_STOPPED = 'You stopped this.';

const SYNTHETIC_PREFIXES = [
  '<task-notification>',
  '<local-command-stdout>',
  '<local-command-stderr>',
  '<local-command-caveat>',
  '<cross-session-message',
  '<agent-message',
  '<teammate-message',
  '<side-sessions-event>',
  '<heartbeat>',
  '<scheduled-task ',
  '<environment_context>',
  '<recommended_plugins>',
  '<skill>',
  '<user_instructions>',
  '<fork-boilerplate>',
  '<artifact-content-authored-by-others',
  '<context_summary>',
  '<system_message>',
  'this session is being continued from a previous conversation that ran out of context.',
  'continue the conversation from where it left off without asking the user any further questions.',
  'the following is a <system_message> not actually sent by the user.',
  '[cross-session delivery notice]',
  '[cross-session idle notice]',
  '[request interrupted by user]',
  '[request interrupted by user for tool use]',
  '[workflow harness — computed task]',
  'another claude session sent a message:',
  'agent message from ',
  '📬 relayed message',
  '<codex_delegation>',
];

/**
 * Returns true if a parsed JSONL transcript entry represents synthetic
 * harness/compaction metadata rather than a real human message.
 */
export function isSyntheticUserEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.isSidechain) return true;
  if (entry.isMeta) return true;
  if (entry.isCompactSummary) return true;
  if (entry.isVisibleInTranscriptOnly) return true;
  if (Object.prototype.hasOwnProperty.call(entry, 'toolUseResult') && entry.toolUseResult != null) return true;
  if (entry.source === 'SYSTEM') return true;
  // A helper's report or a finished task arrives where his words would.
  const from = entry.origin?.kind ?? entry.attachment?.origin?.kind;
  if (from && from !== 'human') return true;
  return false;
}

const REQUEST_RE = /^##[ \t]+My request(?: for Codex)?:[ \t]*(?:\n|$)/m;
// Codex puts its headings first. One further down is something he pasted.
const HEADED_RE = /^# (?:Response annotations|Files mentioned by the user|Files pasted by the user|Selected text|Browser comments|Diff comments|Failing PR checks|Suggested artifact action target|Page context|Applications mentioned by the user|Prior conversation with Codex|Referenced chats|Active file|Active selection|Open tabs|Context from my IDE setup|Chrome tabs|In app browser|MCP app context)\b[^\n]*:?[ \t]*$/m;
const FILE_LINE_RE = /^##[ \t]+(.+?):[ \t]+((?:\/|~\/)[^\n]+)$/gm;
const MANAGED_FILE_RE = /^- (.+) \(([^(),]+), [^()]*\): (\/[^\n]+?)\]?$/gm;
const UPLOADED_RE = /^- (\/[^\n]+\/\.user_uploaded\/[^\n]+)$/gm;

const quoted = (text) => `> ${String(text).trim().replace(/\n/g, '\n> ')}`;
const fileOf = (file, name = '') => ({ path: file.trim(), name: (name || file.split('/').pop()).trim() });

// Codex sends the passages he marked, and what he said about each, as one record.
function readAnnotations(text) {
  if (!text.startsWith('# Response annotations:')) return null;
  const start = text.indexOf('\n<response-annotations>');
  const end = text.indexOf('</response-annotations>', start);
  if (start < 0 || end < 0) return null;
  try {
    const items = JSON.parse(text.slice(start + '\n<response-annotations>'.length, end));
    if (!Array.isArray(items) || !items.length || items.some((i) => typeof i?.text !== 'string')) return null;
    const said = items.map((i) => [quoted(i.text), typeof i.annotation === 'string' && i.annotation.trim()].filter(Boolean).join('\n\n'));
    return { said, rest: text.slice(end + '</response-annotations>'.length).trim() };
  } catch {
    return null;
  }
}

/** Take Codex's own headings off his message, and keep what he attached. */
function readCodexRequest(text) {
  const marked = readAnnotations(text);
  const files = [];
  let rest = marked ? marked.rest : text;
  if (HEADED_RE.exec(rest)?.index === 0 || (marked && REQUEST_RE.test(rest))) {
    const request = REQUEST_RE.exec(rest);
    if (request || /^# Files mentioned by the user:/m.test(rest)) {
      const head = request ? rest.slice(0, request.index) : rest;
      for (const [, name, file] of head.matchAll(FILE_LINE_RE)) files.push(fileOf(file, name));
      // Anything else he was pointing at stays, as a passage he quoted.
      const pointed = head.split(/^(?=# )/m).filter((part) => part.trim()
        && !/^# (?:Files mentioned by the user|Files pasted by the user|Active file|Open tabs|Chrome tabs|Context from my IDE setup|Applications mentioned by the user)\b/.test(part)
        && /^# /.test(part)).map(quoted);
      rest = [...pointed, request ? rest.slice(request.index + request[0].length).trim() : ''].filter(Boolean).join('\n\n');
    }
  }
  if (!marked && !files.length && rest === text) return null;
  return { text: [...(marked?.said || []), rest].filter((part) => part.trim()).join('\n\n'), files };
}

function readAnswers(text) {
  const m = /^<send_user_message_question_reply>\s*(\[[\s\S]*?\])\s*(?:<\/send_user_message_question_reply>|$)/.exec(text);
  if (!m) return null;
  try {
    return [...JSON.parse(m[1]).map((a) => `${quoted(a.question || '')}\n\n${String(a.answer ?? '').trim()}`),
      text.slice(m[0].length).trim()].filter(Boolean).join('\n\n');
  } catch {
    return null;
  }
}

function readTerminal(text) {
  const command = /^<bash-input>([\s\S]*?)<\/bash-input>\s*(?:<bash-(?:stdout|stderr)>[\s\S]*)?$/.exec(text);
  if (command) return `! ${command[1].trim()}`;
  return /^<bash-(?:stdout|stderr)>/.test(text) ? '' : null;
}

// Antigravity keeps the passages he quoted beside his message, in order.
function fillQuotes(request, metadata) {
  if (!request.includes('@[Quote]')) return request;
  const blocks = [...metadata.matchAll(/^@\[Quote\] is a \[Text Block\]:\n([\s\S]*?)(?=^@\[[^\n]*?\] is |^The user has uploaded |(?![\s\S]))/gm)]
    .map((m) => m[1].trim()).filter(Boolean);
  const parts = request.split('@[Quote]');
  if (blocks.length !== parts.length - 1) return parts.map((p) => p.trim()).filter(Boolean).join('\n\n');
  return parts.flatMap((part, i) => (i ? [quoted(blocks[i - 1]), part.trim()] : [part.trim()])).filter(Boolean).join('\n\n');
}

const SETTINGS = {
  model: ['Model', 'Model changed'], effort: ['Effort', 'Effort changed'], fast: ['Fast mode', 'Fast mode changed'],
  advisor: ['Advisor', 'Advisor changed'], compact: ['', 'Conversation shortened'], clear: ['', 'Conversation cleared'],
  autocompact: ['', 'Shortening changed'], config: ['', 'Settings opened'], context: ['', 'Context checked'],
  cost: ['', 'Cost checked'], usage: ['', 'Usage checked'], status: ['', 'Status checked'], login: ['', 'Signed in'],
  logout: ['', 'Signed out'], permissions: ['', 'Permissions opened'], mcp: ['', 'Connections opened'],
  rename: ['Renamed', 'Renamed'], exit: ['', 'Closed'], resume: ['', 'Resumed'], theme: ['Theme', 'Theme changed'],
};

/** A setting he changed is something he did, not something he said. Words after it are his. */
function readSetting(text) {
  const [, name = '', value = ''] = /^\/([a-z][a-z-]*)(?:[ \t]+(\S[^\n]{0,79}))?$/.exec(text) || [];
  const [label, plain] = Object.hasOwn(SETTINGS, name) ? SETTINGS[name] : [];
  if (!plain) return '';
  if (!value || (!label && /^(?:auto|on|off|[\da-f-]+)\s*$/i.test(value))) return plain;
  if (!label || (name !== 'rename' && /\s/.test(value.trim()))) return '';
  // "claude-opus-5-5[1m]" is Opus 5.5
  const shown = value.trim().replace(/^claude-/, '').replace(/\[.*$/, '').replace(/-(\d+)-(\d+).*$/, ' $1.$2');
  return `${label}: ${shown[0].toUpperCase()}${shown.slice(1)}`;
}

function extractPlainTextInput(raw) {
  if (raw == null) return '';
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    const parts = [];
    for (const item of raw) {
      if (typeof item === 'string') {
        parts.push(item);
      } else if (item && typeof item === 'object' && typeof item.text === 'string' && (!item.type || item.type === 'text')) {
        parts.push(item.text);
      }
    }
    return parts.join('\n');
  }
  if (typeof raw === 'object') {
    if (typeof raw.text === 'string') return raw.text;
    if (raw.content !== undefined) return extractPlainTextInput(raw.content);
    return '';
  }
  return String(raw);
}

/**
 * Read one message from any app's transcript.
 *
 * text   his words, or '' when there are none
 * files  [{ path, name }] what he attached
 * badge  what he did, when the message only changed a setting
 */
export function readUserMessage(raw, entry = null) {
  const nothing = { text: '', files: [], badge: '' };
  if (raw == null || (entry && isSyntheticUserEntry(entry))) return nothing;

  let text = extractPlainTextInput(raw).replace(/\r\n?/g, '\n').trim();
  if (!text) return nothing;
  const files = [];

  // Unwrap Antigravity <USER_REQUEST> envelope when present
  const request = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  if (request) {
    const metadata = text.slice(request.index + request[0].length);
    const managed = /\[Attached files on Mac:\n/.test(request[1]);
    if (!managed) for (const [, file] of metadata.matchAll(UPLOADED_RE)) files.push(fileOf(file));
    text = fillQuotes(request[1].trim(), metadata);
  } else {
    text = text.replace(AGY_WRAPPER_RE, '').trim();
    text = text.replace(/^<USER_REQUEST>\s*/i, '').replace(/\s*<\/USER_REQUEST>$/i, '').trim();
  }

  // Strip spliced inline reminder/update envelopes
  text = text.replace(SYSTEM_REMINDER_RE, '').replace(SYSTEM_UPDATE_RE, '').trim();
  if (!text) return { ...nothing, files };

  // Drop whole-message synthetic harness notifications, compaction summaries, etc.
  if (/^\[Request interrupted by user(?: for tool use)?\]$/i.test(text)) return { ...nothing, badge: YOU_STOPPED };
  const isSynthetic = (t) => { const low = t.toLowerCase(); return SYNTHETIC_PREFIXES.some((prefix) => low.startsWith(prefix)); };
  if (isSynthetic(text)) return nothing;

  // Convert Claude slash-command envelope to the literal command typed by the user
  const cmdName = text.match(COMMAND_NAME_RE);
  if (cmdName) {
    const cmdArgs = text.match(COMMAND_ARGS_RE);
    text = `${cmdName[1].trim()} ${cmdArgs ? cmdArgs[1].trim() : ''}`.trim();
  } else {
    const terminal = readTerminal(text);
    if (terminal != null) return { ...nothing, text: terminal };

    // Strip legacy Think wrappers & plumbing notes appended by Think itself
    text = text.replace(LEGACY_DESKTOP_HANDOFF_RE, '').replace(CONTINUED_RE, '');
    text = text.replace(LEGACY_CHAT_MODE_RE, '');
    text = text.replace(ATTACH_MARK_RE, '');
    const note = ATTACHED_FILES_NOTE_RE.exec(text);
    if (note) {
      for (const [, name, , file] of note[0].matchAll(MANAGED_FILE_RE)) files.push(fileOf(file, name));
      text = text.slice(0, note.index);
    }
    text = text.replace(/<pasted_content(?:\s[^>]*)?>\n?([\s\S]*?)\n?<\/pasted_content(?:\s[^>]*)?>/g, '$1');
    const listed = /^\[Attached: ([^\]\n]+)\]\s*/.exec(text);
    if (listed) {
      for (const name of listed[1].split(', ')) files.push({ path: '', name: name.trim() });
      text = text.slice(listed[0].length);
    }
    const codex = readCodexRequest(text.trim());
    if (codex) { text = codex.text; files.push(...codex.files); }
    text = readAnswers(text.trim()) ?? text;
  }

  text = text.trim();
  if (isSynthetic(text)) return nothing;
  const badge = readSetting(text);
  return badge ? { text: '', files, badge } : { text, files, badge: '' };
}

/** His words alone. */
export function sanitizeHumanUserText(raw, entry = null) {
  return readUserMessage(raw, entry).text;
}
