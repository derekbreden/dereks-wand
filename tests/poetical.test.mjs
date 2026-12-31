import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  draft, project, revise, insertTake, words, reading, alternatives,
  setGap, tapTempo, timedGaps, guessGaps,
} from '../public/poetical/reading.js';

function choices(d, n = 0) {
  return alternatives(d, project(d).parts, n);
}

test('the original survives punctuation, spaces, line breaks, emoji and a bare tangent', () => {
  for (const text of ['', '   ', '🪄 [[pft]]\n\n(\n  ...', '\tmy self   \n', 'x<y & z', 'a b']) {
    assert.equal(project(draft(text)).text, text);
  }
  assert.equal(words('🪄  I')[1].start, 4);
});

test('the choices include the unmodified taps and can join two words while retaining punctuation', () => {
  const d = draft('my real  eyes.  I see');
  assert.deepEqual(choices(d, 1).map(c => c.value), ['real  eyes.', 'realize.', 'realise.']);
  const choice = choices(d, 1)[1];
  const altered = reading(d, 3, choice.end, choice.value);
  assert.equal(project(altered).text, 'my realize.  I see');
  assert.equal(altered.text, d.text);
  assert.equal(project(reading(altered, 3, choice.end, d.text.slice(3, choice.end))).text, d.text);
  assert.ok(choices(draft('At tension')).some(c => c.value === 'Attention'));
  assert.ok(choices(draft('PoeticI')).some(c => c.value === 'poetic eye' || c.value === 'Poetic eye'));
  assert.ok(choices(draft('re fine')).some(c => c.value === 'refine'));
  assert.ok(choices(draft('tangent')).some(c => c.value === 'target'));
  assert.ok(choices(draft('Low key,')).some(c => c.value === 'Loki,'));
  assert.ok(choices(draft('real\neyes')).every(c => c.end === 4));
});

test('one occurrence can keep either spelling or both, even in the same line', () => {
  for (const [a, b] of [['Family Card House', 'Family Cardhouse'], ['Family Cardhouse', 'Family Card House']]) {
    const d = draft(`🃏 “${a}!”  ${b} familycardhouse.com`);
    const start = project(d).parts[1].start;
    const [original, other, both] = choices(d, 1);
    assert.deepEqual([original.value, other.value, both.value], [`“${a}!”`, `“${b}!”`, `“${a} and ${b}!”`]);
    const read = reading(d, start, both.end, both.value);
    assert.equal(project(read).text, `🃏 “${a} and ${b}!”  ${b} familycardhouse.com`);
    assert.equal(read.text, d.text);
    assert.equal(project(reading(read, start, original.end, original.value)).text, d.text);
    assert.equal(project(reading(d, start, other.end, other.value)).text, `🃏 “${b}!”  ${b} familycardhouse.com`);

    // Reopen the copied line as a new original. Each person can still pick their spelling.
    const copied = draft(`${a} and ${b}`);
    const [first, second] = project(copied).parts.filter(w => w.raw === 'Family');
    const right = reading(copied, second.start, copied.text.length, a);
    assert.equal(project(right).text, `${a} and ${a}`);
    const left = reading(right, first.start, choices(right)[1].end, b);
    assert.equal(project(left).text, `${b} and ${a}`);
    assert.equal(left.text, `${a} and ${b}`);
  }
  assert.equal(choices(draft('Family Cardhouse'), 1)[1].value, 'Card House');
  assert.equal(choices(draft('Family Card House'), 1)[1].value, 'Cardhouse');
  assert.equal(choices(draft('family cardhouse'))[1].value, 'family card house');
  assert.equal(choices(draft('FAMILY  CARD HOUSE'))[1].value, 'FAMILY CARDHOUSE');
  for (const text of ['Family Card\nHouse', 'Family\tCard House', 'Family Card, House', 'familycardhouse.com']) {
    assert.equal(choices(draft(text)).length, 1);
  }
  const edited = reading(draft('Family Card House'), 12, 17, 'Home');
  assert.equal(choices(edited).length, 1);
  assert.equal(project(edited).text, 'Family Card Home');
});

test('quiet spelling suggestions include one-edit neighbors and words elsewhere in the same draft', () => {
  assert.ok(choices(draft('I wrtie', 72), 1).some(c => c.value === 'write'));
  assert.ok(choices(draft('planets plnaets'), 1).some(c => c.value === 'planets'));
  assert.equal(choices(draft('correctly'))[0].value, 'correctly');
  assert.equal(choices(draft('hello'))[0].original, true);
});

test('melds, multiple spaces, a return to original and a newline stay distinguishable', () => {
  const d = draft('re  fine\n  this');
  const { parts } = project(d);
  assert.equal(project(setGap(d, parts[0], 0)).text, 'refine\n  this');
  assert.equal(project(setGap(d, parts[0], 5)).text, 're     fine\n  this');
  assert.equal(project(setGap(setGap(d, parts[0], 3), parts[0], null)).text, d.text);
  assert.equal(setGap(d, parts[1], 0), d);
  assert.equal(setGap(d, parts[2], 2), d);
});

test('small edits keep the readings they leave alone, including after a Unicode insertion', () => {
  const d = reading(draft('I see teh view'), 6, 9, 'the');
  const spaced = setGap(d, project(d).parts[2], 3);
  const moved = revise(spaced, '🪄 I see teh view');
  assert.equal(project(moved).text, '🪄 I see the   view');
  assert.equal(project(revise(moved, '🪄 I see then view')).text, '🪄 I see then   view');
  assert.equal(project(revise(moved, '🪄 I see teh    view')).text, '🪄 I see the    view');
});

test('the user can set a beat and tap on each word, change pace, then fix one gap by hand', () => {
  const a = tapTempo([], 250);
  assert.equal(a.bpm, undefined);
  assert.equal(tapTempo(a.times, 750).bpm, 120);
  assert.equal(tapTempo([250, 750, 1250], 1860).bpm, 120);
  assert.deepEqual(tapTempo([250, 750], 800).times, [250, 750]);
  assert.deepEqual(tapTempo([250, 750], 3400).times, [3400]);
  const d = draft('one two three\nfour', 120);
  d.gaps = timedGaps(d.text, [10, 1010, 3030, 4200]);
  assert.equal(project(d).text, 'one  two    three\nfour');
  const fixed = setGap(d, project(d).parts[0], 3);
  assert.equal(project({ ...fixed, bpm: 60 }).text, 'one   two  three\nfour');
});

test('voice guesses fit interior pauses and leave leading and trailing silence outside the line', () => {
  const silent = { durationMs: 4200, frames: Array.from({ length: 105 }, (_, i) => ({ ms: i * 40, db: -67 })) };
  assert.deepEqual(guessGaps('one two', silent), []);
  const measured = { ...silent, frames: silent.frames.map(f =>
    (f.ms >= 400 && f.ms < 1000 || f.ms >= 2600 && f.ms < 3200) ? { ...f, db: -21, hz: 160 } : f) };
  assert.deepEqual(guessGaps('one two', measured), [{ start: 3, end: 4, ms: 1600, pause: true }]);
  assert.deepEqual(guessGaps('one\ntwo', measured), []);
  assert.deepEqual(guessGaps('one', measured), []);
  assert.deepEqual(guessGaps('one two', { durationMs: 2400, pauses: [
    {startMs: 0, endMs: 900}, {startMs: 1500, endMs: 2400},
  ] }), []);
});

test('a recording slips in at the cursor, timed spaces appear only in the reading and the take survives edits', () => {
  const d = draft('⟨ ⟩', 60);
  const withVoice = insertTake(d, 2, 'I see', 'a-clip', {
    durationMs: 3300, pauses: [{startMs: 600, endMs: 2600}],
  });
  assert.equal(withVoice.text, '⟨ I see ⟩');
  assert.equal(project(withVoice).text, '⟨ I   see ⟩');
  assert.deepEqual(revise(withVoice, 'I saw').takes, [{ text: 'I see', audioClipId: 'a-clip' }]);
  assert.equal(insertTake(d, 1, '  '), d);
  assert.equal(insertTake(draft('end'), 3, 'another').text, 'end another');
});

test('the independent home screen and preview use relative, local assets', () => {
  const base = new URL('../public/poetical/', import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL('manifest.webmanifest', base)));
  assert.equal(manifest.scope, './');
  assert.equal(manifest.name, 'Poetical');
  const page = readFileSync(new URL(manifest.start_url, base), 'utf8');
  for (const [, src] of page.matchAll(/(?:src|href)="([^"#]+)"/g)) {
    assert.match(src, /^\.\/[\w.-]+$/);
    assert.ok(readFileSync(new URL(src, base)).length);
  }
  for (const { src, sizes } of manifest.icons) {
    const png = readFileSync(new URL(src, base));
    assert.equal(png.readUInt32BE(16) + 'x' + png.readUInt32BE(20), sizes);
  }
});
