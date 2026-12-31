import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { orderMetadata, textForEngine } from '../server/orders.mjs';
import { locate } from '../server/feedback.mjs';

import {
  Wand, composeOrder, recoverQuoteDraft, dictate, divideDraft, editSpans, joinDraft, liveOrder,
  renderUserText, sendEscape,
} from '../public/wand.js';

const tapped = (text = '') => ({ text, spans: [] });
const spoken = (text, audioClipId) => dictate(tapped(), text, { audioClipId });
const words = ({ text, spans }) => spans.map(s => [s.audioClipId, text.slice(s.start, s.end)]);

test('the editable draft round trips, while every ordinary cast carries a tangent', () => {
  for (const [top, bottom, shared, sent] of [
    ['', '', '', '('], // file only
    ['See.', '', 'See.', 'See.\n\n('],
    ['', 'Just talking', '(\nJust talking', '(\nJust talking'],
    ['a  b', 'c', 'a  b\n\n(\nc', 'a  b\n\n(\nc'],
    ['a\n', '\n  b', 'a\n\n\n(\n\n  b', 'a\n\n\n(\n\n  b'],
  ]) {
    const spell = tapped(top), rambling = tapped(bottom);
    const draft = joinDraft(spell, rambling);
    assert.equal(draft.text, shared);
    const result = divideDraft(draft);
    assert.deepEqual(result.spell, spell);
    assert.deepEqual(result.rambling, rambling);
    assert.equal(composeOrder(draft).prompt, sent);
  }
  const quotes = [{ excerpt: 'Again.' }];
  assert.equal(composeOrder({ quotes }).prompt, '> Again.\n\n(');
  assert.equal(composeOrder({ quotes, text: '(\nA note' }).prompt, '> Again.\n\n(\nA note');
});

test('a pasted tangent is adopted once, with syntax left alone inside quoted words, code and asides', () => {
  assert.equal(composeOrder({ text: 'A\r\n(\r\nB' }).prompt, 'A\n\n(\nB');
  assert.equal(composeOrder({ text: 'A\n\n(' }).prompt, 'A\n\n(');
  assert.equal(composeOrder(joinDraft(tapped('A\n\n('), tapped('B'))).prompt, 'A\n\n(\nB');
  assert.equal(composeOrder(joinDraft(tapped('A'), tapped('(\nB'))).prompt, 'A\n\n(\nB');
  for (const text of ['(aside)', '((keep))', 'Hi\n(this)', 'X\n> (', '```\n(\n```', '~~~\n(\n~~~']) {
    assert.equal(divideDraft({ text }).tangent, false);
    assert.equal(composeOrder({ text }).prompt, text + '\n\n(');
  }
  const field = text => ({
    text, input: { selectionStart: 0, selectionEnd: text.length },
    replace(a, b, next) { this.text = this.text.slice(0, a) + next + this.text.slice(b); },
  });
  const room = { editor: field('Discard selection'), rambling: field('C') };
  assert.ok(Wand.prototype.pasteTangent.call(room, room.editor, 'A\n\n(\nFirst'));
  assert.equal(room.editor.text, 'A');
  assert.equal(room.rambling.text, 'First\n\nC');
  room.rambling.input.selectionEnd = room.rambling.text.length;
  assert.ok(Wand.prototype.pasteTangent.call(room, room.rambling, '(\nLast'));
  assert.equal(room.rambling.text, 'Last');
});

test('selection dictation inserts at the caret and keeps both sides of previous speech', () => {
  const draft = { ...spoken('🪄 old moon', 'earlier'), selectionStart: 3, selectionEnd: 6 };
  const interim = dictate(draft, 'b');
  assert.equal(interim.text, '🪄 b moon');
  const final = dictate(draft, 'blue', { audioClipId: 'new' });
  assert.equal(final.text, '🪄 blue moon');
  assert.equal(final.selectionEnd, 7);
  assert.deepEqual(words(final), [['earlier', '🪄 '], ['new', 'blue'], ['earlier', ' moon']]);
  assert.deepEqual(dictate(draft, ''), draft);
  assert.equal(dictate({ ...tapped('🪄'), selectionStart: 2 }, 'go').text, '🪄 go');
});

test('voice offsets remain local to each field and move with quote replies into a single cast', () => {
  const original = spoken("🪄 I'm a poet", 'spell');
  const corrected = '🪄 Im a poet';
  const spell = { text: corrected, spans: editSpans(original.text, corrected, original.spans) };
  const rambling = spoken('why 👁', 'rambling');
  const draft = joinDraft(spell, rambling);
  const restored = divideDraft(draft);
  assert.deepEqual(restored.spell, spell);
  assert.deepEqual(restored.rambling, rambling);
  assert.equal(joinDraft(tapped(), rambling).spans[0].start, 2);
  const reply = spoken('yes', 'quote');
  const quotes = [{ excerpt: 'Spell.', replyText: reply.text, spans: reply.spans }];
  const order = composeOrder({ ...draft, quotes });
  assert.equal(order.prompt, '> Spell.\n\nyes\n\n🪄 Im a poet\n\n(\nwhy 👁');
  assert.deepEqual(words({ text: order.prompt, spans: order.spans }),
    [['quote', 'yes'], ['spell', '🪄 Im a poet'], ['rambling', 'why 👁']]);
  assert.equal(order.spans[1].asrRaw, original.text);
  assert.equal(order.spans[1].origin, 'edited_transcript');
  assert.deepEqual(order.quotes, quotes);
  assert.match(renderUserText(order.prompt, order.spans, quotes), /sent-tangent/);
});

test('a new run cannot inherit an older spell, even if its opening words are identical', () => {
  const message = (text, castID) => ({ role: 'user', text, castID });
  const history = [message('First\n\n(', 'old'), { role: 'assistant', text: 'Okay.' }];
  for (const text of ['(\nTalking', '(', 'legacy', '`', '`\n\n(']) {
    assert.ok(!liveOrder([...history, message(text, 'other')], 2)?.cast);
  }
  const turns = [...history, message('First\n\n(\nMore', 'new'), message('(\nAlso', 'also')];
  const target = liveOrder(turns, 2);
  assert.equal(target.words, 'First');
  assert.equal(target.castID, 'new');
  assert.equal(target.escaped, false);
  turns.push(message('`', 'escape'));
  assert.equal(liveOrder(turns, 2).escaped, true);
  turns.push(message('Second\n\n(', 'second'));
  assert.equal(liveOrder(turns, 2).castID, 'second');
  assert.equal(liveOrder(turns, 2).escaped, false);
  assert.equal(liveOrder(turns, null), null);
});

test('Escape sends only a backtick and new cast ID to the original run, once per gesture', async () => {
  const calls = [];
  const api = {
    async steerRun(id, payload) {
      calls.push([id, payload]);
      if (id === 'ended') throw Object.assign(new Error('ended'), { status: 409 });
      return { ok: true, delivery: id === 'slow' ? 'queued' : 'steer' };
    },
  };
  assert.equal((await sendEscape(api, 'direct')).response.delivery, 'steer');
  assert.equal((await sendEscape(api, 'slow')).response.delivery, 'queued');
  await assert.rejects(sendEscape(api, 'ended'), { status: 409 });
  assert.deepEqual(calls.map(([id]) => id), ['direct', 'slow', 'ended']);
  for (const [, payload] of calls) {
    assert.deepEqual(payload, { prompt: '`', castID: payload.castID });
    assert.match(payload.castID, /^[\da-f-]{36}$/);
  }
  assert.equal(new Set(calls.map(([, payload]) => payload.castID)).size, 3);
});

const replies = JSON.parse(readFileSync(new URL('./fixtures/quote-replies.json', import.meta.url)));
for (const sample of replies) {
  test('shared quote cast – ' + sample.name, () => {
    const said = new Map();
    const field = (text, id) => {
      said.set(id, text);
      return { ...spoken(text, id), analysis: { tokens: [{ kind: 'keep', start: 0, end: text.length, id }] } };
    };
    const editor = field(sample.general[0], 's'), rambling = field(sample.general[1], 'r');
    const quoteEditors = new Map(), quoteRamblings = new Map();
    const quotes = sample.cards.map(([excerpt, top, bottom], i) => {
      const id = crypto.randomUUID();
      quoteEditors.set(id, field(top, i + 's'));
      quoteRamblings.set(id, field(bottom, i + 'r'));
      const draft = joinDraft(quoteEditors.get(id), quoteRamblings.get(id));
      return { id, author: String(i), excerpt, replyText: draft.text, spans: draft.spans };
    });
    const order = composeOrder({ ...joinDraft(editor, rambling), quotes },
      { editor, rambling, quoteEditors, quoteRamblings });
    assert.equal(order.prompt, sample.sent);
    const meta = orderMetadata(order);
    assert.deepEqual(meta.quotes.map(q => q.id), sample.sources.map(i => quotes[i].id));
    assert.deepEqual(words({ text: order.prompt, spans: meta.spans }), sample.speech.map(id => [id, said.get(id)]));
    assert.deepEqual(order.feedback.tokens.map(t => [t.id, order.prompt.slice(t.start, t.end)]),
      sample.speech.map(id => [id, said.get(id)]));
    const retry = recoverQuoteDraft(order.prompt, meta);
    assert.equal(retry.text, joinDraft(editor, rambling).text);
    assert.deepEqual(retry.spans, joinDraft(editor, rambling).spans);
    const again = composeOrder(retry);
    assert.equal(again.prompt, order.prompt);
    assert.deepEqual(again.spans, order.spans);
    assert.deepEqual(again.quotes.map(q => q.id), order.quotes.map(q => q.id));
    const wire = textForEngine(order.prompt, meta);
    assert.ok(wire.startsWith(sample.sent + '\n\n' + sample.sources.map((source, i) =>
      'Quote ' + (i + 1) + ' · ' + JSON.stringify(String(source))).join('\n')));
    const sent = renderUserText(order.prompt, meta.spans, meta.quotes, [], order.feedback);
    assert.equal(sent.match(/class="sent-tangent"/g)?.length, 1);
    assert.equal(sent.match(/<blockquote/g)?.length, sample.cards.length);
    if (sample.sent.startsWith('(\n')) {
      assert.doesNotMatch(sent, /sent-spell/);
      const { start, end } = locate(order.prompt, sample.cards[0][2]);
      assert.equal(start, order.spans[0].start);
      assert.equal(end, order.spans[0].end);
      const original = { role: 'user', text: 'please fix\n\n(', castID: 'first' };
      const steer = { role: 'user', text: order.prompt, castID: 'second' };
      assert.equal(liveOrder([original, steer], 0).castID, 'first');
      assert.equal(liveOrder([steer], 0).cast, false);
    }
  });
}
