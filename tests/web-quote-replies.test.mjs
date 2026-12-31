import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { Wand, divideDraft, liveOrder, previewWords } from '../public/wand.js';

function editor(quoteID, part, text = '') {
  return {
    quoteID, part, text, input: { selectionStart: 0, selectionEnd: text.length },
    replace(start, end, value) { this.text = this.text.slice(0, start) + value + this.text.slice(end); },
  };
}

function deck() {
  return Object.assign(Object.create(Wand.prototype), {
    editor: editor(null, 'spell', 'General'),
    rambling: editor(null, 'rambling', 'General note'),
    quoteEditors: new Map([['a', editor('a', 'spell')], ['b', editor('b', 'spell', 'word.')]]),
    quoteRamblings: new Map([['a', editor('a', 'rambling', 'Earlier')], ['b', editor('b', 'rambling')]]),
    state: {},
  });
}

test('the main spell and each repeated quote have their own persistent warning above the tangent', () => {
  const wand = deck();
  wand.state.voiceState = 'idle';
  wand.quoteEditors.clear();
  wand.quoteRamblings.clear();
  wand.quotes = ['a', 'b'].map(id => ({ id, author: 'Derek', excerpt: 'Same words' }));
  wand.deck = { querySelector: () => ({ addEventListener() {} }), querySelectorAll: () => [] };
  wand.renderDeck();

  const main = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const cards = [...wand.deck.innerHTML.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/g)];
  assert.equal(cards.length, 2);
  const targets = new Set();
  for (const html of [main, ...cards.map(card => card[1])]) {
    const [above, below] = html.split('<div class="tangent"');
    const target = above.match(/<label [^>]*for="([^"]+)"[^>]*>SPELL CAREFULLY<\/label>/)?.[1];
    assert.ok(target);
    assert.equal(above.match(/<textarea [^>]*id="([^"]+)"/)?.[1], target);
    assert.doesNotMatch(below, /SPELL CAREFULLY/);
    targets.add(target);
  }
  assert.equal(targets.size, 3);
});

test('paste reaches both sides of the chosen quote only, keeping asides and indented examples', () => {
  const wand = deck();
  const top = wand.quoteEditors.get('a'), bottom = wand.quoteRamblings.get('a');
  assert.equal(wand.pasteTangent(top, 'Why?\r\n\r\n(\r\nL O L'), true);
  assert.equal(top.text, 'Why?');
  assert.equal(bottom.text, 'L O L\n\nEarlier');
  bottom.input.selectionEnd = bottom.text.length;
  assert.equal(wand.pasteTangent(bottom, 'One\n(\nTwo'), true);
  assert.equal(bottom.text, 'One\n\nTwo');
  for (const text of ['(aside)', '((persist))', '> (', 'a\n    (\nb', '~~~\n(\n~~~']) {
    assert.equal(wand.pasteTangent(top, text), false);
    assert.equal(divideDraft({ text }).tangent, false);
  }
  assert.equal(wand.editor.text, 'General');
  assert.equal(wand.rambling.text, 'General note');
  assert.equal(wand.quoteEditors.get('b').text, 'word.');
  assert.equal(wand.quoteRamblings.get('b').text, '');
});

test('the mic stays on the chosen side through a new quote and never falls back after removal', () => {
  const wand = deck();
  for (const fields of [wand.quoteEditors, wand.quoteRamblings]) {
    const original = fields.get('a');
    wand.state.voiceEditor = original;
    wand.focused = fields.get('b');
    assert.equal(wand.activeVoiceEditor, original);
    const replacement = editor('a', original.part);
    fields.set('a', replacement);
    assert.equal(wand.activeVoiceEditor, replacement);
    fields.delete('a');
    assert.equal(wand.activeVoiceEditor, undefined);
  }
});

test('the collapsed deck distinguishes a bare quote, either side, and both', () => {
  const wand = deck();
  const label = {};
  wand.deck = { querySelector: () => label };
  wand.collapsed = true;
  for (const [top, bottom, expected] of [
    ['', '', 'As quoted'], ['word.', '', 'Spell'], ['', 'L O L', 'Ramble'], ['word.', 'L O L', 'Spell + ramble'],
  ]) {
    wand.quoteEditors.get('b').text = top;
    wand.quoteRamblings.get('a').text = bottom;
    wand.showReplyKinds();
    assert.equal(label.textContent, expected);
  }
});

test('a ramble is visibly distinct in the tray and quote history without adding words to the reply', async () => {
  const wand = deck();
  const quote = { author: 'Codex', excerpt: 'The original', replyText: '(\nL O L & <why?>', createdAt: 1 };
  const list = {};
  const panel = { querySelector: selector => selector === 'ol' ? list : null };
  wand.panelFor = () => (wand.panel = panel);
  wand.fetchTray = async () => { wand.tray = [quote]; };
  wand.readOnly = () => false;
  wand.api = { apiFetch: async () => ({ history: [{ quote, createdAt: 1 }] }) };
  await wand.openTray();
  await wand.openOrigin(quote);
  for (const html of [panel.innerHTML, list.innerHTML]) {
    assert.match(html, /<span class="sent-tangent">\(<\/span><span class="sent-notes">L O L &amp; &lt;why\?&gt;<\/span>/);
    assert.doesNotMatch(html, /sent-spell|<why\?>/);
  }
});

test('the live heading follows the spell through a mid-turn ramble and never offers Escape on rambling alone', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const source = ['currentOrder', 'renderLiveSpell'].map(name =>
    app.match(new RegExp('^function ' + name + '\\([\\s\\S]*?^}', 'm'))[0]).join('\n');
  const state = { activeRunId: 'run', runStart: 0, escaping: new Set(), queuedItems: [] };
  const el = { liveSpell: {}, agentWork: {}, workingWords: {}, jumpToSpell: { dataset: {} }, escapeSpell: { dataset: {} } };
  const render = runInNewContext(source + '\nrenderLiveSpell', {
    el, state, liveOrder, previewWords, shortEngineLabel: () => 'Codex',
  });
  for (const [turns, status, escape] of [
    [['(\n> A line\n\nL O L'], 'Rambling', false],
    [['> A line\n\n('], 'Under spell', true],
    [['Read this\n\n(', '(\n> A line\n\nL O L'], 'Under spell', true],
    [['Read this\n\n(', '`'], 'As rambling', false],
    [['('], 'Working', false],
  ]) {
    state.messages = [...turns.map(text => ({ role: 'user', text })), { role: 'assistant', status: 'streaming' }];
    render();
    assert.equal(el.agentWork.textContent, 'Codex · ' + status);
    assert.equal(el.escapeSpell.hidden, !escape);
  }
});

test('the live preview uses his first actual reply, or the first quotation when cast bare', () => {
  const words = '🪄 L O L';
  for (const [prefix, suffix] of [
    [`(\n> ${words}\n\n`, ''],
    [`> A long quote\n>\n> ${words}\n\n`, '\n\n(\nA note'],
    [`> A\r\n\r\n> ${words}\r\n\r\n  `, '\r\n\r\n> Another\r\n\r\nMore\r\n\r\n('],
    ['> ', '\n> More\n\n('],
  ]) {
    const text = prefix + words + suffix;
    const live = liveOrder([{ role: 'user', text }], 0);
    assert.equal(live.words, words);
    assert.equal(live.start, prefix.length);
    assert.equal(previewWords({ text }, live.start, live.start + live.words.length), words);
  }
});
