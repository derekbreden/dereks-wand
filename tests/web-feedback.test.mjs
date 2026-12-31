import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createThinkApi } from '../public/think-client.js';
import { Wand, composeOrder, paintDraft, previewWords, renderUserText } from '../public/wand.js';

const passage = (text, part, kind = 'implicit', note) => {
  const start = text.lastIndexOf(part);
  assert.ok(start >= 0);
  return { start, end: start + part.length, kind, note };
};
const books = 'Books have arrived please open up for purchases on short big words and polite\n\n(';
const more = 'for purchases on short big words and polite';
const reading = { tokens: [passage(books, more, 'implicit', 'The two shops were waiting.')], warnings: [] };

test('the same opening can explain the end of careful spelling and the closing aside', () => {
  const text = '🪄 Keep (for me)\n\n(\nWhat follows?) proceed';
  const boundary = passage(text, '(', 'boundary');
  const feedback = { tokens: [passage(text, '(\nWhat follows?)', 'aside'), boundary] };
  const html = renderUserText(text, [], [], [], feedback);
  assert.ok(html.includes('<span class="sent-tangent"><span class="word-ink aside boundary" data-feedback="' + boundary.start + '"'));
  const panels = [];
  Wand.prototype.openFeedback.call({panelFor: (...args) => panels.push(args)}, {text,feedback}, boundary.start);
  assert.match(panels[0][1], /careful spelling ends/);
  assert.match(panels[0][1], /for this request/);
  assert.ok(html.includes('proceed'));
});

test('the explanation sits on the words, leaves the tangent alone and never joins the copy', () => {
  const html = renderUserText(books, [], [], [], reading);
  assert.match(html, /Books have arrived please open up <span class="word-ink implicit" data-feedback="34"[^>]*>for purchases on short big words and polite<\/span><\/span><span class="sent-tangent">\(<\/span>/);
  assert.match(html, /tabindex="0" role="button" aria-haspopup="dialog"/);
  assert.doesNotMatch(html, /two shops|<mark|<i>/);
  const preview = previewWords({ text: books, feedback: reading });
  assert.match(preview, /word-ink implicit/);
  assert.doesNotMatch(preview, /data-feedback/);
  const draft = paintDraft(books, [], reading.tokens, []);
  assert.match(draft, /<mark class="implicit">for purchases/);
  const sections = [];
  Wand.prototype.openFeedback.call({ panelFor: (...args) => sections.push(args) },
    { text: books, feedback: reading }, books.indexOf('short'));
  assert.match(sections[0][1], /The two shops were waiting\./);
});

test('the same words in a nested quote, a reply and below the tangent have separate ink', () => {
  const raw = '> 🪄 for purchases\n> > for purchases\n\nfor purchases\n\n(\n🪄 for purchases';
  for (const text of [raw, raw.replaceAll('\n', '\r\n'), raw.replace('(\n', '( ')]) {
    const token = passage(text, 'for purchases');
    const first = text.search(/for purchases\r?\n\r?\n\(/);
    const html = renderUserText(text, [], [], [], { tokens: [token, { start: first, end: first + 13, kind: 'keep' }] });
    const quoted = html.split('<span class="word-ink keep"')[0];
    assert.equal(quoted.match(/for purchases/g)?.length, 2);
    assert.doesNotMatch(quoted, /word-ink/);
    assert.match(html, new RegExp('class="word-ink keep" data-feedback="' + first + '"[^>]*>for purchases</span>'));
    assert.match(html, new RegExp('🪄 <span class="word-ink implicit" data-feedback="' + token.start + '"[^>]*>for purchases</span>'));
    assert.equal(html.match(/class="word-ink/g)?.length, 2);
  }
});

test('overlapping readings, warnings and edited dictation preserve the exact UTF-16 characters', () => {
  const text = '🪄 Keep (([[hi]])) * & <script>';
  const token = passage(text, '[[hi]]', 'charm');
  const feedback = {
    tokens: [passage(text, '(([[hi]]))', 'persistent'), token, passage(text, 'hi'), { start: 1, end: 2, kind: 'aside' },
      { start: 2, end: 4, kind: '"><img src=x onerror=alert(1)>' }, { start: 2, end: 99, kind: 'new' }],
    warnings: [{ ...token, message: '<code>' }],
  };
  const html = renderUserText(text, [{ ...token, origin: 'edited_transcript' }], [], [], feedback);
  assert.match(html, /"word-ink persistent edited charm warn implicit"[^>]*>hi</);
  assert.doesNotMatch(html, /<script>|<img|<code>|�|word-ink aside|word-ink new/);
  assert.equal(html.split('<div class="sent-origins">')[0].replace(/<[^>]+>/g, ''),
    text.replace('&','&amp;').replace('<','&lt;').replace('>','&gt;'));
});

test('tapping never executes text in a reason, and selecting his words credits him', () => {
  const note = '<img src=x onerror="no()">';
  const feedback = { tokens: [passage(books, more, 'implicit', note)] };
  let html;
  Wand.prototype.openFeedback.call({ panelFor: (_, content) => { html = content; } }, { text: books, feedback }, books.indexOf('purchases'));
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img/);
  feedback.tokens.push(passage(books, more, 'aside'));
  Wand.prototype.openFeedback.call({ panelFor: (_, content) => { html = content; } }, { text: books, feedback }, books.indexOf('purchases'));
  assert.equal(html.match(/<blockquote>/g).length, 1);
  const quote = Wand.prototype.quote.call({ state: { currentSession: { id: 'a', engine: 'codex' } } }, more, { role: 'user' });
  assert.equal(quote.author, 'You');
  assert.equal(quote.sourceRole, 'user');
  assert.equal(quote.excerpt, more);
});

test('existing editor feedback follows each quote reply and both fields until the Mac replies', () => {
  const text = '🪄 hello\n\n(\nhello again';
  const field = (text, kind) => ({ text, analysis: { tokens: [passage(text, 'hello', kind)] } });
  const quote = { id: 1, excerpt: 'hello', replyText: '   hello  ' };
  const editors = { quoteEditors: new Map([[1, field(quote.replyText, 'keep')]]),
    editor: field('🪄 hello', 'charm'), rambling: field('hello again', 'implicit') };
  const input = { text, quotes: [quote] };
  const { feedback, ...order } = composeOrder(input, editors);
  assert.deepEqual(order, composeOrder(input));
  assert.deepEqual(feedback.tokens.map(t => [t.kind, order.prompt.slice(t.start, t.end)]),
    [['keep','hello'], ['charm','hello'], ['implicit','hello']]);
  assert.equal(feedback.tokens[0].start, '> hello\n\n'.length);
});

// Use the room's actual functions without starting the network or DOM.
function room() {
  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const names = ['turnOrigins', 'mapServerMessages', 'messagesDiffer', 'showSteeredMessage', 'handleStreamEvent',
    'normalizePromptCompare', 'reconcileMessagesForActiveRun'];
  const code = names.map(name => source.match(new RegExp('^function ' + name + '\\([\\s\\S]*?^}', 'm'))[0]).join('\n');
  const noop = () => {};
  const state = { lastEventId: 0, messages: [], renders: 0 };
  const repaint = () => { state.renders++; };
  return runInNewContext(code + '\n({ state, ' + names.join(',') + ' })', {
    state, drawSoon: repaint, renderMessages: repaint, renderRoomBarAndTicker: noop,
    ensureStreamingAssistantMessage: noop, updateComposerState: noop, refreshSessions: noop,
  });
}

test('SSE updates only the matching cast, invalidates the bubble, and survives a late steer acknowledgement', t => {
  const old = globalThis.EventSource;
  t.after(() => { globalThis.EventSource = old; });
  globalThis.EventSource = class extends EventTarget {};
  const ui = room();
  const cast = { role: 'user', text: books, castID: 'A' };
  ui.state.messages = ui.mapServerMessages([cast, { ...cast, castID: 'B' }, { role: 'assistant', text: 'Done' }]);
  const second = ui.state.messages[1];
  assert.doesNotMatch(renderUserText(second.text, second.spans, second.quotes, second.readings, second.feedback), /word-ink/);
  const stream = createThinkApi().openRunStream('r', { onEvent: ui.handleStreamEvent });
  stream.dispatchEvent(new MessageEvent('feedback', { data: JSON.stringify({ castID: 'b', feedback: reading }), lastEventId: '9' }));
  assert.equal(ui.state.lastEventId, 9);
  assert.equal(ui.state.renders, 1);
  assert.equal(ui.state.messages.length, 3);
  assert.ok(!ui.state.messages[0].feedback);
  assert.match(renderUserText(second.text, second.spans, second.quotes, second.readings, second.feedback), /word-ink implicit/);
  ui.showSteeredMessage({ ...cast, castID: 'b', feedback: { tokens: [] } }, true);
  assert.deepEqual(second.feedback, reading);
  const next = ui.mapServerMessages([cast, { ...cast, castID: 'B' }, { role: 'assistant', text: 'Done' }]);
  assert.equal(ui.messagesDiffer(ui.state.messages, next), true);
});

test('reopen, pending and queued orders retain the same feedback as live messages', () => {
  const ui = room();
  const event = { castID: 'c', prompt: books, feedback: reading };
  const disk = ui.mapServerMessages([{ role: 'user', text: books, castID: 'c', feedback: reading }]);
  assert.equal(disk[0].feedback, reading);
  assert.equal(ui.reconcileMessagesForActiveRun([], event)[0].feedback, reading);
  ui.handleStreamEvent('queued_started', event, 1);
  assert.equal(ui.state.messages[0].feedback, reading);
  assert.equal(ui.state.messages[0].text, books);
});

test('quote credits and dictation follow delivery through replay and a late acknowledgement', () => {
  const ui = room();
  const text = '> Spelled\n\nword.\n\n(\n> Another\n\nL O L';
  const bare = { role: 'user', castID: 'delivery', text };
  const quotes = [{ id: 'b', excerpt: 'Spelled', replyText: 'word.' }, { id: 'a', excerpt: 'Another', replyText: '(\nL O L' }];
  const spans = [{ start: text.indexOf('L O L'), end: text.length, origin: 'transcribed' }];
  const live = { ...bare, prompt: text, quotes, spans };
  const stale = ui.mapServerMessages([{ ...bare, quotes: [...quotes].reverse(), spans }]);
  const disk = ui.mapServerMessages([live]);
  assert.equal(ui.messagesDiffer(stale, disk), true);
  const restored = ui.reconcileMessagesForActiveRun(stale, live)[0];
  assert.deepEqual(restored.quotes, quotes);
  assert.deepEqual(restored.spans, spans);
  ui.state.messages = [bare];
  ui.handleStreamEvent('steered', live, 1);
  ui.showSteeredMessage({ ...bare, quotes: [...quotes].reverse() }, true);
  ui.handleStreamEvent('queued_started', { ...live, castID: 'next' }, 2);
  assert.equal(ui.state.messages.length, 2);
  for (const msg of ui.state.messages) {
    assert.deepEqual(msg.quotes, quotes);
    assert.deepEqual(msg.spans, spans);
  }
});

test('the panel names the inner order when tapped, and the enclosing aside in between', () => {
  const text = 'dis(((RE))gard((FOR)))connect';
  const feedback = { tokens: [passage(text,'(((RE))gard((FOR)))','aside'),
    passage(text,'((RE))','persistent'),passage(text,'((FOR))','persistent')] };
  for (const piece of ['RE','gard','FOR']) {
    const panels = [];
    Wand.prototype.openFeedback.call({panelFor: (...args) => panels.push(args)}, {text,feedback}, text.indexOf(piece));
    assert.equal(panels[0][0], piece === 'gard' ? 'Aside' : 'Standing order');
    assert.match(panels[0][1], /for this request/);
    if (piece !== 'gard') assert.match(panels[0][1], /here and next time/);
  }
});
