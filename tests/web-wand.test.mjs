import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createDraftManager } from '../public/think-client.js';
import {
  splitSpell, spellToSpeech, dictate, composeOrder, editSpans, paintDraft,
  renderReply, renderUserText, renderWave,
} from '../public/wand.js';
import { cleanSpans, orderMetadata, textForEngine } from '../server/orders.mjs';

const spell = 'Wake with nothing to defend.\nRead through the letters to what is meant.\n\nWords are cheap here.';
const quote = {
  id: '75322c0a-0048-5cc0-9432-28f6efe26911', excerpt: spell, author: 'Claude',
  sourceRole: 'assistant', sourceEngine: 'claude', sourceSessionID: 'room-a',
  replyText: '', createdAt: 1_800_000_000_000, spans: [],
};

test('the bare opening line separates a spell from a trailing note, including no note', () => {
  assert.deepEqual(splitSpell(spell + '\n\n('), { spell, notes: '' });
  assert.deepEqual(splitSpell(spell + '\n\n(Notes (and a closed aside)'), { spell, notes: 'Notes (and a closed aside)' });
  assert.deepEqual(splitSpell(spell.replaceAll('\n','\r\n') + '\r\n(\r\n\r\nMore'), { spell, notes: 'More' });
  for (const text of ['(one aside)', 'Before\n(after)', 'Before\n((keep this', 'Before\n> (', 'Before\n```md\n(\n```', 'No marker']) {
    assert.equal(splitSpell(text), null);
  }
});

test('card offers every line and the whole spell, with plain selectable notes', () => {
  const html = renderReply(spell + '\n\n(\n\nThat is **enough**.');
  assert.equal([...html.matchAll(/data-line="/g)].length, 3);
  assert.match(html, /data-quote-spell/);
  assert.match(html, /data-hold-spell/);
  assert.match(html, /spell-notes.*<strong>enough/);
  assert.doesNotMatch(renderReply('Ordinary **reply**'), /data-quote-spell/);
  assert.match(renderReply('Ordinary **reply**'), /data-pick-line/);
  assert.doesNotMatch(renderReply('Said on the way to an answer.', '', '', false), /data-pick-line/);
  assert.doesNotMatch(renderReply('<script>alert(1)</script>\n('), /<script>/);
  assert.match(renderUserText('A\n(\nB'), /sent-spell">A.*sent-notes">B/);
});

test('speech keeps the tapped original, supports the two readings and skips markup', () => {
  const tapped = 'Im a [[poet]]';
  assert.equal(spellToSpeech(tapped), "I'm a poet");
  assert.equal(spellToSpeech(tapped, true), 'I am a poet');
  assert.equal(spellToSpeech('[[Im a]] [poet](https://example.org)'), "I'm a poet");
  for (const expanded of [true, false]) {
    assert.equal(spellToSpeech('sharp((er)) and sharp((est)).', expanded), 'sharper and sharpest.');
    assert.equal(spellToSpeech('soft((est))', expanded), 'softest');
    assert.equal(spellToSpeech('sharp ((est))', expanded), 'sharp , est,');
    assert.equal(spellToSpeech('sharp((always))', expanded), 'sharp, always,');
  }
});

test('dictation edits stay tied to the original clip through Unicode, insertions and removals', () => {
  const tapped = { text: '🪄\n(', spans: [] };
  const { text, spans } = dictate(tapped, 'I’m a poet', { audioClipId: 'clip1' });
  assert.equal(text.slice(spans[0].start), 'I’m a poet');
  const changed = text.replace('I’m', 'Im');
  const edited = editSpans(text, changed, spans);
  assert.deepEqual(edited, [{ ...spans[0], end: text.length - 1, origin: 'edited_transcript', asrRaw: 'I’m a poet' }]);
  const more = 'abc' + changed;
  const moved = editSpans(changed, more, edited);
  assert.equal(moved[0].start, edited[0].start + 3);
  assert.deepEqual(editSpans(more, more + ' — typed', moved), moved);
  assert.deepEqual(editSpans(more, '', moved), []);
  const multiple = dictate({ text: changed, spans: edited }, 'I am a painter', { audioClipId: 'clip2' });
  const revised = multiple.text.replace('poet I am', 'poet and I am');
  const both = editSpans(multiple.text, revised, multiple.spans);
  assert.equal(both.length, 2);
  assert.equal(revised.slice(both[1].start, both[1].end), 'I am a painter');
  assert.deepEqual(cleanSpans(revised, both), both);
});

test('bare and repeated quotes remain separate orders with voice edits relative to the composed prompt', () => {
  const reply = dictate({ text: '', spans: [] }, "I'm a poet", { audioClipId: 'clip1' });
  const amended = reply.text.replace("'", '');
  const second = { ...quote, id: crypto.randomUUID(), replyText: amended, spans: editSpans(reply.text, amended, reply.spans) };
  const general = dictate({ text: '🪄', spans: [] }, 'More');
  const order = composeOrder({ ...general, quotes: [quote, second] });
  const wire = textForEngine(order.prompt, orderMetadata(order));
  assert.equal(order.quotes[0].excerpt, spell);
  assert.equal(order.prompt.split('> Wake with').length - 1, 2);
  assert.deepEqual(order.spans.map(s => order.prompt.slice(s.start, s.end)), ['Im a poet', 'More']);
  assert.match(wire, /Quote 1 · "Claude"\nQuote 2 · "Claude"/);
  assert.doesNotMatch(wire, /I'm a poet|clip1/);
  assert.ok(composeOrder({ text:'', quotes:[quote] }).prompt.startsWith('> Wake with'));
  const html = renderUserText(order.prompt, order.spans, order.quotes, [{ word:'mine', definition:'Remember' }]);
  assert.match(html, /data-review-readings/);
  assert.match(html, /data-review-voice/);
  assert.match(html, /data-review-order="1"/);
});

test('nested highlights retain glyphs and escape all text while overlaying a soft warning', () => {
  const value = '((🪄 [[<hello>]]))';
  const html = paintDraft(value,
    [{ start: 2, end: 4, origin: 'transcribed' }],
    [{ start: 0, end: value.length, kind: 'persistent' }, { start: 5, end: 16, kind: 'new' }],
    [{ start: 5, end: 7, code: 'E101' }]);
  assert.match(html, /persistent new warn/);
  assert.match(html, /persistent dictated/);
  assert.doesNotMatch(html, /<hello>/);
  assert.equal(html.replace(/<[^>]+>/g, ''), value.replace('<', '&lt;').replace('>', '&gt;'));
  assert.equal(paintDraft('text', [], [{ start: 1, end: 42, kind:'new' }], []), 'text');
});

test('waveform uses recorded levels and duration, with no placeholder if none are available', () => {
  assert.equal(renderWave({ frames: [] }), '');
  const html = renderWave({ durationMs: 61200, frames: [{ db:-100 }, { db:-6 }] });
  assert.match(html, /1:01/);
  assert.match(html, /v0.5M.*v32.5/);
});

test('a quote-only draft syncs, ignores stale rows and respects deletion on another device', async t => {
  const writes = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    writes.push({url, body:JSON.parse(opts.body)});
    return Response.json({ok:true});
  });
  const store = createDraftManager();
  const key = store.sessionKey('codex', 'a');
  store.save(key, { quotes:[quote] }, { immediate:true });
  assert.equal(store.has(key), true);
  assert.deepEqual(writes.at(-1).body.quotes, [quote]);
  const { updatedAt } = store.get(key);
  const spoken = dictate({ text:'', spans:[] }, 'I am a painter');
  const remote = { [key]: { ...spoken, quotes:[quote], updatedAt:updatedAt+300 } };
  assert.equal(store.mergeServer(remote).has(key), true);
  assert.deepEqual(store.get(key).spans, spoken.spans);
  assert.equal(store.mergeServer({ [key]:{ text:'old', updatedAt } }).size, 0);
  assert.equal(store.mergeServer({}, { [key]:updatedAt+10 }).size, 0);
  assert.equal(store.mergeServer({}, { [key]:updatedAt+300 }).has(key), true);
  assert.equal(store.has(key), false);
});


test('offline changes and guarded clears survive a reload until confirmed, without masking newer edits', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const cache = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable:true, value:{ getItem: k => cache.get(k), setItem:(k,v) => cache.set(k,v) },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  const requests = [];
  let online = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options });
    if (!online) throw new Error('offline');
    return Response.json({ ok: true });
  });
  const settled = () => new Promise(resolve => setImmediate(resolve));
  const key = 'session:codex:one';
  let store = createDraftManager();
  store.save(key, { quotes: [quote] }, { immediate:true });
  const through = store.get(key).updatedAt;
  await settled();
  online = true;
  store = createDraftManager();
  store.mergeServer({});
  await settled();
  assert.equal(requests.length,2);
  assert.deepEqual(JSON.parse(requests[1].options.body).quotes, [quote]);
  store.save(key, {text:'new'}, {immediate:true});
  assert.equal(store.clear(key,through),false);
  assert.equal(store.get(key).text,'new');
  const later = store.get(key).updatedAt;
  await settled();
  online = false;
  assert.ok(store.clear(key,later));
  await settled();
  online = true;
  store = createDraftManager();
  store.mergeServer({[key]:{text:'new',updatedAt:later}});
  await settled();
  assert.equal(store.has(key),false);
  assert.equal(requests.at(-1).options.method, 'DELETE');
  assert.equal(requests.at(-1).url, '/api/drafts/session%3Acodex%3Aone?through='+later);
  const count = requests.length;
  store.mergeServer({}, {[key]:later});
  assert.equal(requests.length,count);
});
