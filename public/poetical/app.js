import { observeActivity } from '../attention.js';
import { draft, words, project, alternatives, reading, setGap, revise, insertTake, timedGaps, tapTempo } from './reading.js';

const el = id => document.getElementById(id);
const source = el('source'), panel = el('panel'), body = el('contents');
function tag(name, text, style) {
  const node = document.createElement(name);
  if (text != null) node.textContent = text;
  if (style) node.className = style;
  return node;
}
function button(label, action, style) {
  const node = tag('button', label, style);
  node.type = 'button';
  node.onclick = action;
  return node;
}
let noticeTimer;
function notice(message) {
  clearTimeout(noticeTimer);
  el('notice').textContent = message;
  el('notice').hidden = false;
  noticeTimer = setTimeout(() => { el('notice').hidden = true; }, 2800);
}

// The native Wand opens local links in a nonpersistent, authenticated view.
const inPreview = location.pathname === '/api/local/dev/think/public/poetical/index.html';
const storageKey = 'poetical.notebook.v1';
const fresh = text => ({ ...draft(text), id: crypto.randomUUID?.() ?? Date.now().toString() });
let notebook = [];
let writable = !inPreview;
try { if (writable) notebook = JSON.parse(localStorage.getItem(storageKey) || '[]'); }
catch { writable = false; }
const sampleText = 'I see you\nwith my real eyes.';
function sample() {
  return { ...fresh(sampleText), example: true, gaps: timedGaps(sampleText, [0, 830, 3400, 4230, 5060, 5890, 6720]) };
}
// Open a named example in its own draft. Never put link text into a saved draft.
const opening = new URLSearchParams(location.search).get('example');
const house = opening === 'card-house' ? 'Family Card House' : opening === 'cardhouse' ? 'Family Cardhouse' : '';
let current = house ? { ...fresh(house), example: true } : notebook[0] ?? sample();
let selected = 0;
let undo = [], beatTaps = [], selection;
const activity = observeActivity('poetici', () => ({ screen: 'Notebook', session: current.id }),
  el('activityToggle'), () => keepRevision('snapshot'));
if (!inPreview && location.pathname.startsWith('/poetical/')) activity.start();
else el('activityHistory').hidden = true;
function keepRevision(kind) {
  if (current.example || inPreview || !location.pathname.startsWith('/poetical/')) return;
  const revision = crypto.randomUUID();
  const detail = { bpm: current.bpm, at: selected };
  activity.revision('Original', current.text, detail, revision, kind);
  activity.revision('Reading', project(current).text, detail, revision, kind);
}
function save() {
  if (!current.example && (current.text || current.takes.length || notebook.some(d => d.id === current.id))) {
    notebook = [current, ...notebook.filter(d => d.id !== current.id)];
    if (writable) {
      try { localStorage.setItem(storageKey, JSON.stringify(notebook)); }
      catch { writable = false; }
    }
  }
  el('saved').textContent = inPreview ? 'Preview · copy before closing' : current.example ? 'Example' : !writable ? 'Unsaved · copy before closing' :
    notebook[0]?.id === current.id ? 'Saved in this browser' : 'New draft';
}
function change(next, history = true) {
  if (history) undo = [...undo.slice(-19), current];
  current = { ...next, example: false };
  keepRevision('edit');
  save();
  draw();
}
function openDraft(next, restored = false) {
  current = next;
  beatTaps = [];
  selected = next.example && next.text === sampleText ? next.text.indexOf('real') : 0;
  undo = [];
  if (!restored) activity.event('open', { target: current.example ? 'Example' : 'Draft' });
  keepRevision('snapshot');
  if (panel.open) closeDialog();
  source.value = current.text;
  source.setSelectionRange(current.text.length, current.text.length);
  save();
  draw();
  showTakes();
  if (!current.text) source.focus();
}
function showTakes() {
  el('takes').hidden = !current.takes.length;
  const list = el('takes').querySelector('div');
  list.replaceChildren();
  for (const take of current.takes) {
    list.append(tag('p', take.text));
    if (!/^[a-f0-9-]{36}$/.test(take.audioClipId)) continue;
    const player = tag('audio');
    player.controls = true;
    player.preload = 'none';
    player.src = '/api/voice/clips/' + take.audioClipId;
    player.onerror = () => player.replaceWith(tag('p', 'This recording is no longer available.'));
    list.append(player);
  }
}
function select(at) {
  selected = at;
  activity.event('selection', { target: 'Reading', detail: { start: at } });
  draw();
}
function draw() {
  if (source.value !== current.text) {
    source.value = current.text;
    showTakes();
  }
  source.style.height = 'auto';
  source.style.height = Math.ceil(source.scrollHeight + 1) + 'px';
  const { parts, prefix } = project(current);
  let index = parts.findIndex(w => selected <= w.end);
  if (index === -1) index = parts.length - 1;
  const word = parts[index];
  selected = word?.start ?? 0;
  selection = { word, parts, index };
  const out = document.createDocumentFragment();
  out.append(prefix);
  for (const w of parts) {
    const pick = button(w.value, () => select(w.start));
    pick.setAttribute('aria-pressed', String(w === word));
    out.append(pick, w.after);
  }
  el('reading').replaceChildren(out);
  el('prev').disabled = index <= 0;
  el('next').disabled = index >= parts.length - 1;
  el('copy').disabled = !current.text;
  el('undo').disabled = !undo.length;
  el('reset').disabled = !current.gaps.length && !current.changes.length;
  el('sample').hidden = Boolean(current.text && !current.example);
  el('sample').textContent = current.example ? 'Start fresh' : 'Try a line';
  el('alternative').hidden = true;
  el('help').textContent = word ? 'Tap a word to change its spelling or the space after it.' :
    'Write, use keyboard dictation or choose Speak.';
  el('refine').hidden = !word;
  if (word) {
    const choices = el('choices');
    choices.replaceChildren();
    for (const { value, end, original } of alternatives(current, parts, index)) {
      const option = button(value, () => change(reading(current, word.start, end, value)));
      option.setAttribute('aria-pressed', String(original ? word.value === word.raw : value === word.value));
      choices.append(option);
    }
    choices.append(button('Another…', () => {
      el('alternative').hidden = false;
      el('spelling').value = word.value;
      el('spelling').focus();
      el('spelling').select();
    }, 'quiet'));
    el('space').hidden = !word.canSpace;
    el('count').textContent = word.after.length ? String(word.after.length) : 'Meld';
    el('minus').disabled = !word.after.length;
    el('plus').disabled = word.after.length >= 64;
    el('follow').hidden = !word.mark;
    if (word.mark) el('follow').textContent = word.mark.ms == null ? 'Use original space' :
      Math.round(word.mark.ms) + ' ms · Use original space';
  }
  el('timing').disabled = words(current.text).length < 2;
  el('bpm').value = current.bpm;
  el('tempo').textContent = current.bpm;
  el('pace-note').textContent = current.gaps.some(g => g.ms != null)
    ? 'Timing suggests the spaces. Use − and + to set your own.'
    : 'Set the pace, then tap once per word to space your line.';
}
source.oninput = () => {
  selected = Math.max(0, source.selectionStart - 1);
  undo = [];
  change(revise(current, source.value), false);
};
source.onclick = () => select(source.selectionStart);
el('new').onclick = () => openDraft(fresh(''));
el('sample').onclick = () => openDraft(current.example ? fresh('') : sample());
el('prev').onclick = () => select(selection.parts[selection.index - 1].start);
el('next').onclick = () => select(selection.parts[selection.index + 1].start);
el('minus').onclick = () => change(setGap(current, selection.word, selection.word.after.length - 1));
el('plus').onclick = () => change(setGap(current, selection.word, selection.word.after.length + 1));
el('follow').onclick = () => change(setGap(current, selection.word, null));
el('alternative').onsubmit = event => {
  event.preventDefault();
  const value = el('spelling').value.trim();
  const { start, end } = selection.word;
  if (value) change(reading(current, start, end, value));
};
el('reset').onclick = () => change({ ...current, changes: [], gaps: [] });
el('undo').onclick = () => {
  const previous = undo.pop();
  if (previous) change(previous, false);
};
el('beat').onclick = () => {
  const { times, bpm } = tapTempo(beatTaps, performance.now());
  beatTaps = times;
  if (bpm) change({ ...current, bpm }, false);
  else el('pace-note').textContent = 'Tap again at the pace you feel.';
  el('beat').classList.remove('pulse');
  void el('beat').offsetWidth;
  el('beat').classList.add('pulse');
};
el('bpm').oninput = e => change({ ...current, bpm: Number(e.target.value) }, false);

let onClose;
function dialog(title, cleanup) {
  if (panel.open) closeDialog();
  el('dialog-title').textContent = title;
  body.replaceChildren();
  onClose = cleanup;
  panel.showModal();
}
function closeDialog() {
  onClose?.();
  onClose = undefined;
  panel.close();
}
el('close').onclick = closeDialog;
panel.oncancel = e => { e.preventDefault(); closeDialog(); };
window.addEventListener('pagehide', closeDialog);
async function copy(text, sender) {
  try {
    await navigator.clipboard.writeText(text);
    if (!panel.open) notice('Reading copied');
    else sender.textContent = 'Copied';
  } catch {
    dialog('Select and copy');
    const area = tag('textarea');
    area.value = text;
    area.rows = 5;
    area.readOnly = true;
    body.append(area);
    area.select();
  }
}
el('copy').onclick = () => copy(project(current).text);
el('drafts').onclick = () => {
  dialog('Drafts');
  body.append(tag('p', inPreview ? 'Preview only. Copy your words before closing.' :
    'Your notebook stays in this browser. When history is on, your paired Mac also keeps private revisions and gestures.'));
  for (const d of notebook) {
    const entry = button(d.text.trim().split('\n')[0] || 'Untitled', () => openDraft(d), 'doc');
    if (d.id === current.id) entry.setAttribute('aria-current', 'page');
    body.append(entry);
  }
  body.append(button('New draft', () => openDraft(fresh('')), 'doc'),
    button('Try a line', () => openDraft(sample()), 'doc'));
};
el('timing').onclick = () => {
  const tokens = words(current.text);
  const times = [];
  dialog('Read in time');
  const progress = tag('p');
  const instruction = tag('p', 'Tap each word as you say it. A longer pause leaves more room.');
  const pad = button('', () => {
    if (times.length >= tokens.length) return;
    times.push(performance.now());
    render();
  }, 'tap dark');
  const apply = button('Use this timing', () => {
    closeDialog();
    change({ ...current, gaps: timedGaps(current.text, times) });
  }, 'dark');
  function render() {
    const done = times.length === tokens.length;
    pad.disabled = done;
    pad.textContent = done ? 'Done' : tokens[times.length].raw;
    progress.textContent = times.length + ' of ' + tokens.length;
    instruction.textContent = done ? project({ ...current, gaps: timedGaps(current.text, times) }).text :
      'Tap each word as you say it. A longer pause leaves more room.';
    apply.hidden = !done;
  }
  body.append(instruction, pad, progress, apply, button('Start again', () => { times.length = 0; render(); }));
  render();
};
const orders = [
  ['It needs to be both', 'Family Card House and Family Cardhouse', 'December 27 · This is how we correct autocorrect', 'Tap Family in either name. Keep the spelling, try the other one, or put both in the reading. Each occurrence is yours.'],
  ['Poetic I ~ poetic eye', 'Find my poetic self.', 'Eieioo · December 25', 'The same sound can open more than one reading.'],
  ['With Taps', 'Let me see what I tapped *and* what else I might have meant.', 'Poetical · December 25–26', 'The original stays on top. A small local word list offers alternatives. You can supply your own.'],
  ['With Voice Spaces on your Heartbeat', 'Let me leave more than one space where I paused.', 'Stasis · December 25   /   Poetical', 'Tap your pace. A longer quiet stretch can leave more spaces. A beat here is the one you set by hand.'],
  ['the gaps to guess and re fine', 'Let me hear what you made of my voice and move the spaces.', 'Poetical · December 25–26', 'The first transcript stays with its take. Pauses give a rough placement, and every space is yours to change.'],
  ['the melds to guess and re fine', 'Let me see what two words become together.', 'Poetical · December 25–26', 'Some words offer a second reading together. Take the gap to zero to bring any two together.'],
  ["I can't help but feel like I'm forgetting something", 'Show me what came of my words, even when I used different words in the end.', 'December 26', 'On the paired page, history keeps the original and the reading as they change. Pause it below the notebook.'],
  ['get remember why', 'Give me the spell that ordered each increment.', 'Id like two apps · December 25–26', 'The short lines here are return spells you can copy into the Wand. The source of each one stays beside it.'],
];
el('why').onclick = () => {
  dialog('Why Poetical');
  body.append(tag('p', 'The words that led here, with a spell to take back to the Wand.'));
  for (const [from, spell, where, why] of orders) {
    const item = tag('section');
    item.append(tag('div', from, 'label'), tag('p', where, 'stamp'), tag('blockquote', spell), tag('p', why),
      button('Copy spell', e => copy(spell, e.currentTarget), 'outline'));
    body.append(item);
  }
};

// Only the paired app and its authenticated preview have the upload route.
function keyboard() {
  closeDialog();
  if (current.example) openDraft(fresh(''));
  source.focus();
}
function voiceDialog() {
  const here = (inPreview || location.pathname.startsWith('/poetical/')) && isSecureContext;
  let recorder, stream, timer, preview, cancelled = false;
  const controller = new AbortController();
  function release() {
    clearInterval(timer);
    stream?.getTracks().forEach(track => track.stop());
  }
  dialog('Speak', () => {
    cancelled = true;
    controller.abort();
    if (recorder?.state === 'recording') recorder.stop();
    release();
    if (preview) URL.revokeObjectURL(preview);
  });
  const type = button('Use keyboard dictation', keyboard, 'outline');
  const info = tag('p');
  if (!here || !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    info.textContent = 'Choose the microphone on your keyboard, then tap through the words to put the pauses back. Recording with automatic spacing is available in the paired Wand.';
    body.append(info, type);
    return;
  }
  const caret = current.example ? 0 : source.selectionStart;
  info.textContent = 'Record up to two minutes. Listen before you decide whether to send this take for transcription through the Wand. The Mac can keep a recent copy.';
  const start = button('Record', record, 'dark');
  body.append(info, start, type);
  async function record() {
    start.disabled = true;
    let chunks = [];
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (cancelled) return release();
      const mimeType = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find(m => MediaRecorder.isTypeSupported(m));
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
      recorder.ondataavailable = e => { if (e.data?.size) chunks.push(e.data); };
      recorder.onerror = () => {
        recorder.onstop = null;
        release();
        info.textContent = 'Recording stopped. You can use keyboard dictation.';
        body.replaceChildren(info, type);
      };
      recorder.onstop = () => {
        release();
        if (cancelled) return;
        const blob = new Blob(chunks, { type: recorder.mimeType || chunks[0]?.type || 'audio/mp4' });
        chunks = [];
        if (!blob.size || blob.size > 12 * 1024 * 1024) {
          info.textContent = 'Try a shorter recording or use keyboard dictation.';
          body.replaceChildren(info, type);
          return;
        }
        const audio = tag('audio');
        audio.controls = true;
        preview = audio.src = URL.createObjectURL(blob);
        info.textContent = 'Transcribe sends this take to the Wand’s transcription service. History can save text revisions on your Mac.';
        const send = button('Transcribe', async () => {
          send.disabled = true;
          audio.pause();
          info.textContent = 'Listening for words and pauses…';
          const options = { signal: controller.signal, credentials: 'same-origin', redirect: 'error' };
          try {
            const response = await fetch('/api/voice/transcribe', { ...options, method: 'POST',
              headers: { 'Content-Type': blob.type }, body: blob });
            const data = await response.json();
            if (!response.ok || !data.ok || !data.text?.trim()) throw new Error('No words');
            const id = /^[a-f0-9-]{36}$/.test(data.audioClipId) ? data.audioClipId : null;
            let prosody;
            if (id) {
              const measured = await fetch('/api/voice/clips/' + id + '/prosody', options).catch(() => null);
              if (measured?.ok) prosody = await measured.json().catch(() => undefined);
            }
            if (cancelled) return;
            const d = current.example ? fresh('') : current;
            const next = insertTake(d, caret, data.text, id, prosody);
            closeDialog();
            selected = caret + 1;
            change(next);
            const after = caret + data.text.length + (caret && /\S/.test(d.text[caret - 1]) ? 1 : 0);
            source.setSelectionRange(after, after);
            if (!prosody) notice('Words added. Tap through to add the pauses.');
          } catch {
            if (cancelled) return;
            send.disabled = false;
            info.textContent = 'No transcript came back. Try again in the paired Wand or use keyboard dictation.';
          }
        }, 'dark');
        body.replaceChildren(audio, info, send, type);
      };
      recorder.start();
      const then = performance.now();
      info.textContent = 'Recording…';
      body.replaceChildren(info, button('Stop', () => {
        if (recorder.state === 'recording') recorder.stop();
      }, 'dark'));
      timer = setInterval(() => {
        const seconds = Math.floor((performance.now() - then) / 1000);
        info.textContent = 'Recording · ' + seconds + ' s';
        if (seconds >= 120 && recorder.state === 'recording') recorder.stop();
      }, 250);
    } catch {
      release();
      info.textContent = 'The microphone is unavailable. You can dictate with the keyboard.';
      body.replaceChildren(info, type);
    }
  }
}
el('speak').onclick = voiceDialog;
openDraft(current, true);
