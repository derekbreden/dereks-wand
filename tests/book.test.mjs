import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createBook } from '../server/book.mjs';

const source = `# Charms

## sleep

**Do** · Look again at the
original and the first reading.

**In context** · Find the miss.

**Open** · How long?

**Evidence** · Sam, “Return to the beginning.”

## sleep on

**Working reading** · Check this particular thing.

## ... / …

**Do** · Read both sides of the pause.

## word.

**Do** · Take the quote as an order.

## my self

**Do** · Read in context.
`;

function fixture(t) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wand-book-'));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const stateDir = path.join(rootDir, 'state');
  fs.mkdirSync(stateDir);
  const profile = {
    author: 'Sam', id: 'sam', name: 'My Book',
    books: [{ path: 'words.md', name: 'Our Book', author: 'Taylor' }],
    lexicon: 'lexicon.json',
  };
  fs.writeFileSync(path.join(stateDir, 'language-book.json'), JSON.stringify(profile));
  const file = path.join(rootDir, 'words.md');
  fs.writeFileSync(file, source);
  fs.writeFileSync(path.join(rootDir, 'lexicon.json'), JSON.stringify({
    entries: [{ key: 'Im a', thought: 'I am a', heard_asr: ["I'm a", 'I’m a'] }],
  }));
  const open = () => createBook({ rootDir, stateDir });
  return { book: open(), open, file, stateDir, rootDir, profile };
}

test('Book reads live definitions and aliases without copying the source into private state', async t => {
  const { book, file, stateDir } = fixture(t);
  const { charms } = book.list();
  assert.deepEqual(charms.map(x => x.word), ['Im a', 'sleep', 'sleep on', '...', '…', 'word.', 'my self']);
  const sleep = charms.find(c => c.word === 'sleep');
  assert.equal(sleep.definition, 'Look again at the original and the first reading.');
  assert.equal(sleep.context, 'Find the miss.');
  assert.equal(sleep.open, 'How long?');
  assert.equal(sleep.author, 'Taylor');
  assert.deepEqual(book.define({ word: 'SLEEP' }), { charm: sleep });
  assert.deepEqual(fs.readdirSync(stateDir), ['language-book.json']);
  assert.equal((await book.why('sleep')).history[0].context, 'Sam, “Return to the beginning.”');
  assert.match(book.voicePrompt(), /I’m a/);
  assert.doesNotMatch(book.voicePrompt(), /Look again/);
  fs.appendFileSync(file, '\n## New phrase\n\n**Do** · Freshly added.');
  assert.equal(book.list().charms.at(-1).word, 'New phrase');
  assert.match(book.voicePrompt(), /New phrase/);
  assert.equal(book.analyze({ text: 'new phrase' }).tokens[0].word, 'New phrase');
});

test('A long registered name and its initials both work on their own and together', t => {
  const { book, file } = fixture(t);
  const short = 'pddb', long = 'please dig deeper and broader';
  fs.appendFileSync(file, '\n## ' + short + ' / ' + long + '\n\n**Do** · Follow the sources.\n');
  for (const word of [short, long]) {
    assert.deepEqual(book.analyze({ text: word }).tokens.map(item => item.word), [word]);
    assert.deepEqual(book.analyze({ text: '`' + word + '`' }).tokens, []);
  }
  const { tokens, warnings } = book.analyze({ text: '[[' + short + ']][[' + long + ']]' });
  assert.deepEqual(tokens.map(item => item.word), [short, long]);
  assert.deepEqual(warnings.map(item => item.code), ['W207', 'W207']);
});

test('Tap to teach retains first wording, each amendment and channel across restarts', async t => {
  const { book, open, stateDir, file } = fixture(t);
  const context = '  [[green]] means Show the last good proof.\n\n(\nDo it twice.  ';
  const stub = book.define({ word: 'green', context }).charm;
  assert.equal(stub.provisional, true);
  assert.equal(stub.version, 'v0.1');
  assert.equal(stub.definition, 'Show the last good proof.');
  assert.deepEqual(book.analyze({ text: 'green' }).readings, []);
  assert.doesNotMatch(book.voicePrompt(), /green/);
  assert.equal(book.define({ word: 'green' }).charm.id, stub.id);
  const edit = book.define({ word: 'green', definition: 'Use the last good proof.', origin: 'edited_transcript' }).charm;
  assert.equal(edit.provisional, false);
  assert.equal(edit.previousId, stub.id);
  assert.equal(edit.origin, 'edited_transcript');
  assert.equal(edit.version, 'v0.2');
  assert.match(book.voicePrompt(), /green/);
  assert.equal(book.define({ word: 'green', definition: edit.definition }).charm.id, edit.id);
  assert.deepEqual((await open().why('green')).history.map(h => [h.definition, h.context]), [
    [edit.definition, context], [stub.definition, context],
  ]);
  assert.equal(fs.statSync(path.join(stateDir, 'book/sam/revisions.jsonl')).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(file, 'utf8'), source);
  assert.doesNotMatch(book.voicePrompt(), /good proof/);
});

test('Layer order, isolated profiles and durable attribution for a borrowed word', async t => {
  const { stateDir, rootDir, profile } = fixture(t);
  const shared = path.join(rootDir, 'shared.md');
  fs.writeFileSync(shared, '## sleep\n\nSee it again.\n');
  profile.books.push({ name: 'Together', author: 'Lee', path: 'shared.md' });
  const a = createBook({ stateDir, rootDir, profile });
  assert.equal(a.define({ word: 'sleep' }).charm.definition, 'See it again.');
  a.define({ word: 'sleep', definition: 'Check an earlier version.' });
  fs.writeFileSync(shared, '');
  const b = createBook({ stateDir, rootDir, profile: { ...profile, id: 'second' } });
  assert.equal(b.define({ word: 'sleep' }).charm.author, 'Taylor');
  const { history } = await a.why('sleep');
  assert.deepEqual(history.map(c => c.author), ['Sam', 'Lee', 'Taylor']);
  assert.equal(history[1].definition, 'See it again.');
  assert.doesNotMatch(JSON.stringify(history), /shared\.md|words\.md/);
  assert.throws(() => a.define({ word: 'a\nb' }), { statusCode: 400 });
  assert.throws(() => a.define({ word: 'x', definition: {} }), { statusCode: 400 });
  assert.throws(() => a.define({ word: 'x', origin: 'unknown' }), { statusCode: 400 });
  assert.throws(() => a.analyze({ text: 4 }), { statusCode: 400 });
  assert.deepEqual((await a.why('../../elsewhere')).history, []);
});

test('Nested marks and bare words use original UTF-16 offsets, including emoji', t => {
  const { book } = fixture(t);
  const text = '🪄 My self ((sleep on [[the roof]])) (twice) !!check!!\nword.\n( notes';
  const { tokens, warnings } = book.analyze({ text });
  assert.deepEqual(warnings, []);
  assert.deepEqual(tokens.map(t => [t.kind, text.slice(t.start, t.end)]), [
    ['charm', 'My self'], ['persistent', '((sleep on [[the roof]]))'], ['charm', 'sleep on'],
    ['new', '[[the roof]]'], ['aside', '(twice)'], ['operator', '!!check!!'],
    ['charm', 'word.'], ['boundary', '('],
  ]);
  assert.equal(tokens[0].start, 3);
  assert.equal(tokens[0].word, 'my self');
  assert.deepEqual(book.analyze({ text: 'That is the right word.\nWord.\nsleepy, non-sleep, asleep' }).tokens,
    [{ start: 24, end: 29, word: 'word.', kind: 'charm' }]);
  assert.deepEqual(book.analyze({ text: '[[a+b]] a+b axb' }).tokens.map(t => t.word), ['a+b', 'a+b']);
  assert.deepEqual(book.analyze({ text: 'Paused… and again...' }).tokens.map(t => t.word), ['…', '...']);
});

test('Only active personal meanings travel. No code, quotes, mentions, withdrawn words or drafts', t => {
  const { book } = fixture(t);
  book.define({ word: 'lantern', definition: 'Show the source.' });
  book.define({ word: 'in progress', context: '[[in progress]]' });
  const readings = text => book.analyze({ text }).readings;
  assert.deepEqual(readings('sleep lantern lantern [[lantern]]'), [{ word: 'lantern', definition: 'Show the source.' }]);
  const spans = [{ start: 0, end: 45, origin: 'transcribed' }];
  assert.deepEqual(book.analyze({ text: 'lantern', spans }).readings, []);
  const edited = [{ start: 0, end: 45, origin: 'edited_transcript', asrRaw: 'A lantern by the dor' }];
  assert.deepEqual(book.analyze({ text: 'A lantern by the door', spans: edited }).readings, []);
  assert.equal(book.analyze({ text: 'A [[lantern]] by the door', spans: edited }).readings.length, 1);
  assert.equal(book.analyze({ text: 'Speak a spell. lantern. End spell.', spans }).readings.length, 1);
  for (const text of ['“lantern”', '"lantern"', '> lantern', '`lantern`', '```\nlantern\n```', '~~lantern~~',
    '~~[[lantern]]~~', 'about lantern', 'in progress', 'https://site/lantern', '~~lantern']) {
    assert.deepEqual(readings(text), [], text);
  }
});

test('An earlier use dates a request without sending the meaning again', t => {
  const { book } = fixture(t);
  book.define({ word: 'lantern', definition: 'Show the source.' });
  for (const text of ['Since my last true lantern on Tuesday',
    'Last true lantern in this case was the first lantern',
    'Speak a spell. Since my last true lantern. End spell.']) {
    const result = book.analyze({ text });
    assert.deepEqual(result.readings, []);
    assert.deepEqual(result.warnings, []);
    assert.ok(!result.tokens.some(token => token.word === 'lantern'));
  }
  for (const text of ['first lantern then sleep', 'lantern since my last true lantern']) {
    const result = book.analyze({ text });
    assert.equal(result.tokens.filter(token => token.word === 'lantern').length, 1);
    assert.deepEqual(result.readings, [{ word: 'lantern', definition: 'Show the source.' }]);
  }
});

test('Soft diagnostics stay on the precise mark, never treating open parentheses as errors', t => {
  const { book } = fixture(t);
  for (const text of ['Message\n\n(', 'One line\n(Notes after', '((open', 'One ...\n\n( two', 'Check (now)', 'Document [[]]',
    '(( )) is “I don’t want to say this again”', '[[ ]] is for every request after\n\nSo is (( )) they are both a command',
    'some magic words (`[[]]`) yet', 'see (https://example.com/a) first', 'fix with_default_hubs() next',
    'sounds like me :)', 'my games:\n   * Risk-like\n   * Scrabble-like',
    '"Forgotten which 65" Bravia sat upstairs" - what I had forgotten', 'a 65" screen']) {
    assert.deepEqual(book.analyze({ text }).warnings, [], text);
  }
  for (const text of ['!!must', '*emphasis', '~~withdrawn', '[[']) {
    assert.equal(book.analyze({ text }).warnings[0].code, 'E101', text);
  }
  for (const [code, text] of Object.entries({
    E101: '🪄(Run [[sleep', E102: '((check [[this))]]', E103: 'Check () now', E104: '!!~~rewrite this~~!!',
    E105: '<< tangent', E106: '[[first [[nested]]]]', E107: 'Work << main << tangent', E108: 'In there =',
    E109: 'I intend to', W201: '((space ))', W202: 'A charm is a way to drive an agent to submit to order for the wand to publish',
    W203: '[[please read the last three commits]]', W204: 'Tell me about sleep', W205: 'A thought …',
    W206: 'get remember why', W207: '[[sleep]]', W208: '() Dictation', W209: '() I could to do this',
  })) {
    const { warnings, blocking } = book.analyze({ text });
    assert.equal(blocking, false);
    assert.ok(warnings.some(w => w.code === code && w.end > w.start && w.end <= text.length && w.fix), text);
    if (code === 'E101') assert.equal(text.slice(warnings[0].start, warnings[0].end), '[[');
  }
});

test('Readings can work together and warnings follow only the live words', t => {
  const { book } = fixture(t);
  const chain = 'Here is a way to drive an agent to submit to order for people';
  const three = chain.replace('for people', 'with people');
  const sample = chain + ' get remember why';
  const warnings = (text, spans = []) => book.analyze({ text, spans }).warnings
    .filter(w => ['W202', 'W206'].includes(w.code));
  assert.deepEqual(warnings(three), []);
  assert.deepEqual(warnings('  ' + chain.slice(5)), []);
  assert.deepEqual(warnings('[[...]]').map(w => w.code), ['W206']);
  for (const [open, close] of [['"', '"'], ['“', '”'], ["'", "'"], ['‘', '’'], ['`', '`'], ['~~', '~~']]) {
    assert.deepEqual(warnings(open + sample + close), [], open);
    assert.deepEqual(warnings(open + '[[...]]' + close), [], open);
    assert.deepEqual(warnings(open + 'to point to apples' + close + ' ' + three), [], open);
    assert.deepEqual(warnings(open + 'get remember why' + close + ' ' + chain.slice(5)), [], open);
    const text = 'Title\n🪄 ' + open + '(to point to apples) get remember why' + close + ' ' + sample;
    const found = warnings(text);
    assert.deepEqual(found.map(w => [w.code, w.start, text.slice(w.start, w.end)]), [
      ['W202', text.indexOf('to drive'), 'to drive'],
      ['W206', text.lastIndexOf('get remember why'), 'get remember why'],
    ]);
    assert.match(found[0].fix, /together/);
    assert.doesNotMatch(found[0].fix, /line break|\(\(/);
  }
  const dictated = ' (to point to apples) get remember why';
  const spans = [{ start: chain.length, end: chain.length + dictated.length, origin: 'transcribed' }];
  assert.deepEqual(warnings(chain + dictated, spans).map(w => w.code), ['W202']);
  const mixed = three + ' to drive get remember why';
  assert.deepEqual(warnings(mixed, [{ start: three.length, end: mixed.length, origin: 'transcribed' }]), []);
  assert.deepEqual(warnings('get remember why', [{ start: 4, end: 12, origin: 'transcribed' }]), []);
  assert.deepEqual(book.analyze({ text: 'sharp((est))' }).tokens, [{ start: 5, end: 12, kind: 'persistent' }]);
});

test('Raw voice keeps spelling quiet, structural warnings and explicitly spoken spells still work', t => {
  const { book } = fixture(t);
  const text = 'get remember why. I’m a poet. get remember why. Speak a spell. get remember why. End spell. [[oops';
  const spans = [{ origin: 'transcribed', start: 18, end: text.length }];
  const { tokens, warnings } = book.analyze({ text, spans });
  assert.deepEqual(warnings.map(w => w.code), ['W206', 'W206', 'E101']);
  assert.equal(tokens[0].word, 'Im a');
  assert.equal(text.slice(tokens[0].start, tokens[0].end), 'I’m a');
  assert.deepEqual(book.analyze({ text: 'I’m a poet' }).tokens, []);
  assert.equal(book.analyze({ text: 'Im a poet' }).tokens[0].word, 'Im a');
  assert.equal(book.analyze({ text: 'get remember why', spans: [{ origin: 'edited_transcript', start: 0, end: 16 }] }).warnings[0].code, 'W206');
});

test('A bare-language profile can start without a default Book or punctuation rules', t => {
  const { stateDir, rootDir } = fixture(t);
  const book = createBook({ stateDir, rootDir, profile: { id: 'plain', syntax: 'plain' } });
  assert.deepEqual(book.list().charms, []);
  book.define({ word: 'say hello', definition: 'Greet the room.' });
  const { tokens, warnings } = book.analyze({ text: 'say hello !!unclosed' });
  assert.deepEqual(warnings, []);
  assert.deepEqual(tokens.map(t => t.word), ['say hello']);
});

test('Casting creates private drafts for new declarations, never for code, quoted, withdrawn or incidental forms', async t => {
  const { book, open } = fixture(t);
  const text = [
    '> [[a reply]]', '“[[a mention]]”', 'Document [[syntax]]', '`[[example]]`', '~~[[withdrawn]]~~',
    '[[green]] means Bring up the last proof.', '[[Green]]', '[[sleep]]', '[[outer [[inner]]]]',
    '[[edited]]', '[[voice]] Speak a spell. [[intentional]] End spell.',
  ].join('\n');
  const spans = [
    { start: text.indexOf('[[edited]]'), end: text.indexOf('[[voice]]'), origin: 'edited_transcript' },
    { start: text.indexOf('[[voice]]'), end: text.length, origin: 'transcribed' },
  ];
  book.analyze({ text, spans });
  assert.deepEqual((await book.why('green')).history, []);
  const { charms } = book.rememberDeclarations({ text, spans });
  assert.deepEqual(charms.map(c => [c.word, c.origin, c.provisional]), [
    ['green', 'tapped', true], ['edited', 'edited_transcript', true], ['intentional', 'transcribed', true],
  ]);
  assert.equal(charms[0].definition, 'Bring up the last proof.');
  assert.equal(charms[0].context, text);
  assert.deepEqual(open().rememberDeclarations({ text, spans }), { charms: [] });
});

test('Large casts cap token, warning and provenance growth', t => {
  const { book } = fixture(t);
  const text = '🪄'.repeat(10_000) + Array.from({ length: 10_000 }, (_, i) => '[[item ' + i + ']] ').join('');
  const { charms } = book.rememberDeclarations({ text });
  assert.equal(charms.length, 16);
  for (const c of charms) {
    assert.ok(c.context.length <= 4096 && c.context.isWellFormed());
    assert.ok(c.context.includes('[[' + c.word + ']]'));
  }
  const { warnings, tokens } = book.analyze({ text: '(([[['.repeat(50_000) });
  assert.ok(warnings.length <= 100);
  assert.ok(tokens.length <= 4096);
});

test('An interrupted append cannot swallow the next revision', async t => {
  const { book, open, stateDir } = fixture(t);
  book.define({ word: 'sundial', definition: 'Where is the sun?' });
  fs.appendFileSync(path.join(stateDir, 'book/sam/revisions.jsonl'), '{"word":"partial');
  open().define({ word: 'sundial', definition: 'Look for the shadow.' });
  assert.deepEqual((await open().why('sundial')).history.map(c => c.definition),
    ['Look for the shadow.', 'Where is the sun?']);
});

test('A name can be mentioned and then used, with just one meaning sent', t => {
  const { book } = fixture(t);
  book.define({ word: 'lantern', definition: 'Show the source.' });
  const text = 'The lantern command is meant to show the source. 🪄 Lantern more\n\n(';
  const results = book.analyze({ text });
  assert.deepEqual(results.tokens.map(t => [t.kind, t.start, text.slice(t.start, t.end)]),
    [['charm', text.indexOf('Lantern'), 'Lantern'], ['boundary', text.length - 1, '(']]);
  assert.deepEqual(results.readings, [{ word: 'lantern', definition: 'Show the source.' }]);
  for (const line of ['The command lantern', 'What does lantern mean?', 'What is the lantern command?',
    'What does lantern do?', 'What is lantern?', 'The lantern charm on Tuesday', 'Please set ‘lantern’ in italics',
    "The word 'lantern' is in this sentence", '‘I’m saying lantern’', "'I don't mean lantern'",
    'Speak a spell. The lantern command. End spell.', 'The command [[lantern]]']) {
    const result = book.analyze({ text: line });
    assert.deepEqual(result.readings, [], line);
    if (!line.includes('[[')) assert.deepEqual(result.tokens.filter(t => t.word), [], line);
  }
  for (const line of ["I don't mind. Lantern more", 'I’d like you to lantern', 'Lantern on the proof',
    'Lantern more\n\n(', 'Lantern since my last true lantern',
    "‘lantern’ isn't an order. Lantern", "Don't forget 'lantern'. Lantern", '‘lantern’\nlantern']) {
    const result = book.analyze({ text: line });
    assert.equal(result.tokens.filter(t => t.word === 'lantern').length, 1, line);
    assert.equal(result.readings.length, 1, line);
  }
  for (const line of ["'[[teach]]'", '‘[[teach]]’', 'The command [[teach]]']) {
    assert.deepEqual(book.rememberDeclarations({ text: line }).charms, [], line);
  }
});

test('pointing one name at another leaves both as names and a later order intact', t => {
  const { book, file } = fixture(t);
  fs.appendFileSync(file, '\n## fbd / fix / fdb\n\n**Do** · Fix broadly and deeply.\n');
  const names = text => book.analyze({ text }).tokens.filter(t => t.kind === 'charm').map(t => t.word);
  for (const text of ['fix', 'Fix this', 'Please fix', 'Just fix this one']) {
    assert.deepEqual(names(text), ['fix'], text);
  }
  const words = book.list().charms.filter(c => ['fix', 'fbd', 'fdb'].includes(c.word));
  assert.deepEqual(words.map(c => c.definition), Array(3).fill('Fix broadly and deeply.'));
  assert.deepEqual(names('Fdb or fbd are the combination. Fdb here.'), ['fdb']);
  assert.deepEqual(names('fdb and fbd on these'), ['fdb', 'fbd']);
  for (const text of ['fdb === fbd', 'fdb or fbd are the combination', 'sleep and fix mean the same',
    'And point fix at fbd\n\n(', 'Point sleep at fix', 'Did you fix it?', 'The fix worked.',
    'Don’t fix it, just tell me yes or no.', 'What does fix mean?', 'I fixed it.', '“fix”']) {
    assert.deepEqual(names(text), [], text);
  }
  assert.deepEqual(names('Point fix at fbd and fix this.'), ['fix']);
  assert.deepEqual(names('Point me at sleep'), ['sleep']);
  book.define({ word: 'lamp', definition: 'Look here.' });
  assert.deepEqual(book.analyze({ text: 'Point lamp at sleep.' }).readings, []);
  assert.deepEqual(names('Point lamp at sleep. Lamp.'), ['lamp']);
});

test('a remembered sentence survives smart apostrophes, beats a word inside it, and stays out of quotes', t => {
  const { book } = fixture(t);
  const word = "I can't help but feel like I'm forgetting something";
  book.define({ word: 'help', definition: 'A different order.' });
  book.define({ word, definition: 'Find what I asked for.' });
  for (const text of [word, word.replaceAll("'", "’"), word.replace("'", "’")]) {
    const parsed = book.analyze({ text });
    assert.deepEqual(parsed.readings.map(r => r.word), [word]);
    assert.deepEqual(parsed.tokens.map(t => [t.start, t.end, t.word]), [[0, text.length, word]]);
    const voice = book.analyze({ text, spans: [{ start: 0, end: text.length, origin: 'transcribed' }] });
    assert.equal(voice.tokens[0].word, word);
    assert.deepEqual(voice.readings, []); // retain the normal voice rule
    for (const quoted of ['“' + text + '”', '> ' + text, '‘' + text + '’', 'What does ' + text + ' mean?']) {
      assert.deepEqual(book.analyze({ text: quoted }).readings, []);
    }
  }
  assert.deepEqual(book.analyze({text:'maybe I forgot one?'}).readings, []);
});

test('asking what context the reader has for a word leaves the next use alone', t=>{
  const {book}=fixture(t);
  book.define({word:'lantern',definition:'Read this room.'});
  for (const question of ['You have no context for lantern whatsover?', 'Do you have context for lantern?',
    'Do you have any context for lantern whatsoever?', 'What does lantern mean?']) {
    assert.deepEqual(book.analyze({text:question}).readings,[],question);
    const next=book.analyze({text:question+' Lantern'});
    assert.deepEqual(next.tokens.filter(t=>t.word==='lantern').map(t=>t.start),[question.length+1]);
    assert.equal(next.readings.length,1);
  }
  assert.equal(book.analyze({text:'Lantern for context?'}).readings.length,1);
});

test('touching opens can put an order inside an aside or an aside inside an order', t => {
  const { book } = fixture(t);
  for (const [text, expected] of [
    ['🪄 dis(((RE))gard((FOR)))connect\n\n(\nSo try.', [
      ['aside', '(((RE))gard((FOR)))'], ['persistent', '((RE))'], ['persistent', '((FOR))'], ['boundary', '(']]],
    ['(((A))B)', [['aside', '(((A))B)'], ['persistent', '((A))']]],
    ['(((A)B((C))))', [['persistent', '(((A)B((C))))'], ['aside', '(A)'], ['persistent', '((C))']]],
    ['(((same)))', [['persistent', '(((same)))'], ['aside', '(same)']]],
    ['“(((A))B)” `(((A))B)`', []],
  ]) {
    const result = book.analyze({text});
    assert.deepEqual(result.warnings, [], text);
    assert.deepEqual(result.tokens.map(t => [t.kind, text.slice(t.start,t.end)]), expected, text);
  }
});
