import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAttentionStore } from '../server/attention.mjs';
import { createOrderStore } from '../server/orders.mjs';
import { castRhythm, figure, replay, runsIn, strip, ticks } from '../scripts/rhythm.mjs';

const press = gaps => gaps.reduce((times, gap) => [...times, times.at(-1) + gap], [0]);
const six = [1200, 600, 150, 150, 130], seven = [1050, 970, 500, 130, 170, 190];

// One person at one keyboard. Every change is the whole box, as the apps send it.
function typist(start, platform = 'mac', client = randomUUID()) {
  const boxes = new Map(), events = [];
  let at = start;
  const send = (draft, target, text, wait, kind = 'edit') => {
    at += wait;
    boxes.set(draft + target, text);
    events.push({ id: randomUUID(), at, kind, target, detail: { draft }, text, client, platform });
  };
  const text = (draft, target) => boxes.get(draft + target) ?? '';
  return { events, client, platform, now: () => at, text,
    wait(ms) { at += ms; },
    cast(castID, draft, web = false) {
      at += 300;
      for (const key of boxes.keys()) if (key.startsWith(draft)) boxes.set(key, '');
      events.push({ id: randomUUID(), at, kind: 'cast', client, platform,
        ...(web ? { target: draft, message: castID } : { detail: { castID, draft } }) });
    },
    keys(draft, target, added, gaps = 100) {
      Array.from(new Intl.Segmenter().segment(added), part => part.segment)
        .forEach((ch, i) => send(draft, target, text(draft, target) + ch, Array.isArray(gaps) ? gaps[i] : gaps));
    },
    back(draft, target, count, wait = 100) {
      for (let i = 0; i < count; i++) send(draft, target, text(draft, target).slice(0, -1), wait);
    },
    set: send };
}

test('a figure names the slow beats, the half beat and the quick run', () => {
  assert.equal(figure(press(six)).text, '1·1·4');
  const one = figure(press(seven));
  assert.equal(one.text, '1·1·1·4');
  assert.deepEqual(one.kinds, ['slow', 'slow', 'half', 'quick', 'quick', 'quick']);
  assert.equal(one.beat, 1010);
  assert.equal(one.perMinute, 59);
  const twice = figure(press([...seven, 1040, ...seven]));
  assert.equal(twice.text, '(1·1·1·4) × 2');
  assert.deepEqual(twice.unit, [1, 1, 1, 4]);
  assert.equal(figure(press([140, 150, 130, 160, 150])).text, '6');
  const even = figure(press([1000, 980, 1010]));
  assert.equal(even.text, '1·1·1·1');
  assert.equal(even.perMinute, 60);
  assert.equal(figure(press([150, 140, 600, 160, 150, 580, 450, 520, 140])).text, '3·3·1·1·2');
  assert.equal(figure([5]).text, '1');
  const drawn = strip(press(seven), '(');
  assert.equal([...drawn.line].filter(ch => ch === '(').length, 7);
  assert.ok(drawn.line.indexOf('(', 1) > 20, 'a slow beat leaves room before the next mark');
});

test('only keys have a beat, and a passage keeps the time it was keyed or pasted', () => {
  const me = typist(1_000_000), A = 'new:A', B = 'session:claude:S';
  me.keys(A, 'rambling', 'Go on then. Wait ');
  me.keys(A, 'rambling', '((((((', [1000, ...six]);
  me.keys(A, 'rambling', 'nope');
  me.back(A, 'rambling', 4);
  me.set(A, 'rambling', me.text(A, 'rambling') + 'Go on then.', 3000);
  const pasted = me.now();
  me.keys(A, 'rambling', '(((((((', [2000, ...seven]);
  me.keys(A, 'rambling', 'now ');
  me.set(A, 'rambling', me.text(A, 'rambling') + '!!!!', 500);
  const whole = me.text(A, 'rambling');
  // The same words then cross to another draft, above the line and then below it.
  me.set(B, 'spell', whole, 20_000);
  me.set(B, 'spell', '', 800);
  me.set(B, 'rambling', whole, 1500);
  const boxes = replay(me.events), sent = boxes.find(box => box.draft === B && box.target === 'rambling');
  assert.equal(sent.marks.map(m => m.ch).join(''), whole);
  const [first, second, third] = runsIn(sent);
  assert.deepEqual([first.count, first.text, first.moved], [6, '1·1·4', true]);
  assert.deepEqual(first.gaps, six);
  assert.deepEqual([second.count, second.text], [7, '1·1·1·4']);
  assert.equal(second.takenOut, 0);
  assert.deepEqual([third.count, third.text, third.together], [4, undefined, 4]);
  const copy = sent.marks.filter(m => m.copied);
  assert.equal(copy.map(m => m.ch).join(''), 'Go on then.');
  assert.ok(copy.every(m => m.at === pasted && m.how === 'together'), 'a copy arrives when it is pasted, wherever it goes next');
  assert.equal(boxes.find(box => box.draft === A).removals.reduce((n, r) => n + r.count, 0), 4);

  // Cut a row of marks and put it back somewhere else: the keys keep their times.
  const cut = typist(2_000_000);
  cut.keys(A, 'spell', 'so ');
  cut.keys(A, 'spell', '....', [900, 150, 150, 700]);
  cut.set(A, 'spell', 'so ', 2000);
  cut.set(A, 'spell', '....so ', 2000);
  const [dots] = runsIn(replay(cut.events)[0]);
  assert.deepEqual([dots.count, dots.gaps, dots.moved], [4, [150, 150, 700], true]);
});

test('an order gives its figures and its stops, and never a word that was taken out', t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beat-'));
  t.after(() => fs.rmSync(stateDir, { force: true, recursive: true }));
  const castID = randomUUID().toUpperCase(), draft = 'session:claude:room-1', me = typist(Date.now() - 60_000);
  me.keys(draft, 'spell', 'Go');
  me.keys(draft, 'rambling', 'Wait ');
  me.keys(draft, 'rambling', 'nope');
  me.back(draft, 'rambling', 4);
  me.keys(draft, 'rambling', '(((((((', [4000, ...seven]);
  me.keys(draft, 'rambling', 'now', [2500, 100, 100]);
  const attention = createAttentionStore({ stateDir });
  const events = [...me.events, { id: randomUUID(), at: me.now() + 500, kind: 'cast', detail: { castID, draft } },
    { id: randomUUID(), at: me.now() + 600, kind: 'edit', target: 'rambling', detail: { draft }, text: '' }];
  for (let i = 0; i < events.length; i += 64) {
    attention.append({ app: 'wand', platform: 'mac', client: me.client, events: events.slice(i, i + 64) });
  }
  attention.close();
  const orders = createOrderStore({ stateDir });
  orders.record({ runId: 'run-1', engine: 'claude', sessionId: 'room-1' }, 'Go\n\n(\nWait (((((((now', { castID });

  const result = castRhythm(stateDir, { cast: castID });
  assert.deepEqual(result.boxes.map(box => box.target), ['spell', 'rambling']);
  assert.equal(result.runs.length, 1);
  assert.deepEqual([result.runs[0].text, result.runs[0].perMinute, result.runs[0].waitBefore], ['1·1·1·4', 59, 4800]);
  assert.equal(result.runs[0].waitAfter, 2500);
  const lines = result.bursts.map(line => line.text);
  assert.deepEqual(lines, ['Go', 'Wait ', '(((((((', 'now']);
  assert.equal(result.bursts[2].takenOut, 4, 'a word went in and came out between the stops');
  assert.ok(!JSON.stringify(result).includes('nope'));
  assert.deepEqual(castRhythm(stateDir, { session: 'room-1' }).runs[0].gaps, seven);
  assert.throws(() => castRhythm(stateDir, { cast: randomUUID() }), /No such order/);

  const wav = path.join(stateDir, 'wav');
  const out = execFileSync(process.execPath, ['--no-warnings', fileURLToPath(new URL('../scripts/rhythm.mjs', import.meta.url)),
    '--cast', '1', '--wav', wav], { env: { ...process.env, THINK_STATE_DIR: stateDir }, encoding: 'utf8' });
  assert.match(out, /7 × “\(” · rambling/);
  assert.match(out, /figure {2}1·1·1·4/);
  assert.match(out, /\(4 taken out before this\)/);
  assert.ok(!out.includes('nope'));
  const sound = fs.readFileSync(path.join(wav, 'order-1-run-1.wav'));
  assert.equal(sound.toString('latin1', 0, 4), 'RIFF');
  assert.deepEqual(sound, ticks(result.runs[0].times));
  assert.equal(sound.length, 44 + 2 * (7200 + Math.round(48000 * (3.01 + 0.35))));
});

function keep(stateDir, ...people) {
  const attention = createAttentionStore({ stateDir });
  for (const { events, client, platform } of people) {
    for (let i = 0; i < events.length; i += 64) {
      attention.append({ app: 'wand', platform, client, events: events.slice(i, i + 64) });
    }
  }
  attention.close();
}

test('the beat is counted from one group to the next, and a row that lost a key says so', () => {
  const pairs = figure(press([300, 800, 300, 800, 300]));
  assert.deepEqual([pairs.text, pairs.beat, pairs.perMinute, pairs.beatFrom], ['2·2·2', 1100, 55, 2]);
  assert.equal(figure(press([500])).beat, undefined);
  assert.equal(figure(press(six)).beat, undefined);
  assert.equal(figure(press([...seven, 1040, ...seven])).beatFrom, 4);

  const me = typist(3_000_000), A = 'new:A';
  me.keys(A, 'spell', '....', [100, 1000, 100, 100]);
  me.back(A, 'spell', 1, 2000);
  me.keys(A, 'spell', ' 👍🏽👍🏽👍🏽', [500, 400, 150, 150]);
  me.set(A, 'spell', '“' + me.text(A, 'spell') + '”', 900);
  const [box] = replay(me.events), [dots, thumbs] = runsIn(box);
  assert.deepEqual([dots.count, dots.unsure, thumbs.unsure], [3, true, false]);
  assert.deepEqual([thumbs.count, thumbs.keyed, thumbs.gaps], [3, 3, [150, 150]], 'a thumb with a skin tone is one key');
  assert.equal(box.marks.filter(m => m.how === 'key').length, 7, 'marks put around a passage leave its keys as they were');

  // A word said three times has its beat in where each one starts.
  const said = typist(4_000_000);
  said.keys(A, 'rambling', 'Yes. Yes. Yes. ok ok', [100, 90, 90, 90, 100, 820, 90, 90, 90, 100, 800, 90, 90, 90, 100, 500, 90, 90, 500, 90]);
  const [thrice, none] = runsIn(replay(said.events)[0]);
  assert.deepEqual([thrice.ch, thrice.word, thrice.count, thrice.gaps, thrice.text, thrice.beat], ['Yes.', true, 3, [1190, 1170], '1·1·1', 1180]);
  assert.equal(none, undefined, 'twice is not yet a row');
  assert.deepEqual(box.marks.filter(m => m.how === 'together').map(m => m.ch), ['“', '”']);
});

test('a send empties its draft, a restore is never keyed and nothing unsent is shown', t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beat-'));
  t.after(() => fs.rmSync(stateDir, { force: true, recursive: true }));
  const orders = createOrderStore({ stateDir });
  const room = id => ({ runId: 'run-' + id, engine: 'claude', sessionId: id });
  const start = Date.now() - 3 * 3600_000;

  // Two orders from one room. The apps do not record the empty box between them.
  const me = typist(start), first = randomUUID(), second = randomUUID(), D = 'session:claude:two';
  me.keys(D, 'spell', '((((', [100, 1000, 1000, 1000]);
  me.cast(first, D);
  orders.record(room('two'), '((((', { castID: first });
  me.wait(3600_000);
  me.keys(D, 'spell', '((((', 200);
  me.cast(second, D);
  orders.record(room('two'), '((((', { castID: second });

  // A reply box that was closed without a change, and a web send of what was left.
  const web = typist(start, 'web'), third = randomUUID(), W = 'new:W';
  web.keys(W, 'quote:Q1', 'secret plan');
  web.keys(W, 'spell', 'Go ....', [100, 100, 100, 300, 900, 150, 150]);
  web.cast(third, W, true);
  orders.record(room('web'), 'Go ....', { castID: third });

  // Started on the phone, finished on the Mac, then the box emptied just before the send was recorded.
  const phone = typist(start, 'ios'), mac = typist(start + 5000), fourth = randomUUID(), S = 'session:claude:both';
  phone.keys(S, 'spell', 'Wait ');
  mac.set(S, 'spell', 'Wait ', 100, 'snapshot');
  mac.keys(S, 'spell', '!!!!', [800, 150, 150, 600]);
  phone.wait(20_000);
  phone.set(S, 'spell', 'Wait !!!!', 100, 'snapshot');
  phone.keys(S, 'spell', '?', 700);
  phone.set(S, 'spell', '', 400);
  phone.wait(-290);
  phone.cast(fourth, S);
  orders.record(room('both'), 'Wait !!!!?', { castID: fourth });

  // An order whose words cannot be confirmed shows none of what the boxes hold.
  const other = typist(start), fifth = randomUUID(), U = 'session:claude:unread';
  other.keys(U, 'spell', 'private !!!! words');
  other.cast(fifth, U);
  orders.record(room('unread'), 'Sent from somewhere else', { castID: fifth });
  keep(stateDir, me, web, phone, mac, other);

  const again = castRhythm(stateDir, { cast: second });
  assert.deepEqual([again.runs[0].gaps, again.runs[0].text, again.runs[0].takenOut], [[200, 200, 200], '4', 0]);
  assert.deepEqual(castRhythm(stateDir, { cast: first }).runs[0].gaps, [1000, 1000, 1000]);

  const fromWeb = castRhythm(stateDir, { cast: third });
  assert.deepEqual([fromWeb.found, fromWeb.leftOut, fromWeb.boxes.map(box => box.target)], [true, 1, ['spell']]);
  assert.equal(fromWeb.runs[0].text, '1·3');
  assert.ok(!JSON.stringify(fromWeb).includes('secret'));

  const both = castRhythm(stateDir, { cast: fourth });
  assert.deepEqual(both.boxes, [{ target: 'spell', platform: 'ios', keyed: 10, together: 0 }]);
  assert.deepEqual([both.runs[0].gaps, both.runs[0].moved], [[150, 150, 600], true]);

  const unread = castRhythm(stateDir, { cast: fifth });
  assert.deepEqual([unread.checked, unread.boxes, unread.runs, unread.bursts], [false, [], [], []]);
  const out = execFileSync(process.execPath, ['--no-warnings', fileURLToPath(new URL('../scripts/rhythm.mjs', import.meta.url)),
    '--cast', fifth], { env: { ...process.env, THINK_STATE_DIR: stateDir, THINK_PORT: '9' }, encoding: 'utf8' });
  assert.match(out, /none of it is shown/);
  assert.ok(!out.includes('private') && !out.includes('!!!!'));
});

test('a box is shown only where it stands in the order, whole and once', t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beat-'));
  t.after(() => fs.rmSync(stateDir, { force: true, recursive: true }));
  const orders = createOrderStore({ stateDir });
  const room = id => ({ runId: 'run-' + id, engine: 'claude', sessionId: id });
  const start = Date.now() - 3600_000;

  // A reply box that was never sent and happens to sit inside a sent word, or inside a sent thumb.
  const me = typist(start), first = randomUUID(), A = 'new:A';
  me.keys(A, 'quote:Q1', 'art');
  me.keys(A, 'quote:Q2', '👍');
  me.keys(A, 'spell', 'start now 👍🏽');
  me.cast(first, A);
  orders.record(room('a'), 'start now 👍🏽', { castID: first });

  // Two boxes emptied a millisecond apart just before the send was recorded.
  const two = typist(start), second = randomUUID(), B = 'new:B';
  two.keys(B, 'spell', 'Go ');
  two.keys(B, 'rambling', 'wait !!!', [100, 100, 100, 100, 100, 900, 150, 150]);
  two.set(B, 'rambling', '', 400);
  two.set(B, 'spell', '', 1);
  two.wait(-290);
  two.cast(second, B);
  orders.record(room('b'), 'Go \n\n(\nwait !!!', { castID: second });

  // Sent from a device with no keys on record, while two others hold the same words.
  const left = typist(start, 'ios'), right = typist(start + 50, 'mac'), third = randomUUID(), C = 'session:claude:c';
  left.keys(C, 'spell', 'Go!!!');
  right.keys(C, 'spell', 'Go!!!');
  orders.record(room('c'), 'Go!!!', { castID: third });
  keep(stateDir, me, two, left, right);

  const whole = castRhythm(stateDir, { cast: first });
  assert.deepEqual([whole.boxes.map(box => box.target), whole.leftOut], [['spell'], 2]);
  assert.deepEqual(whole.bursts.map(line => line.text), ['start now 👍🏽']);

  const apart = castRhythm(stateDir, { cast: second });
  assert.deepEqual(apart.boxes.map(box => [box.target, box.keyed]), [['spell', 2], ['rambling', 8]]);
  assert.deepEqual([apart.runs[0].text, apart.runs[0].gaps], ['3', [150, 150]]);

  const once = castRhythm(stateDir, { cast: third });
  assert.deepEqual([once.boxes.length, once.runs.length, once.leftOut], [1, 1, 1]);
});

test('what the keys did is kept apart from what the record cannot tell', () => {
  const A = 'new:A';
  // Marks set around a row of marks, in one change.
  const wrap = typist(5_000_000);
  wrap.keys(A, 'spell', '((((', [100, 900, 150, 150]);
  wrap.set(A, 'spell', '“((((”', 800);
  assert.deepEqual(runsIn(replay(wrap.events)[0])[0].gaps, [900, 150, 150]);

  // Words crossing the line are recorded below it before they leave the box above.
  const move = typist(6_000_000);
  move.keys(A, 'spell', 'hello !!!!', [100, 100, 100, 100, 100, 100, 700, 150, 150, 150]);
  move.set(A, 'rambling', 'hello !!!!', 2000);
  move.set(A, 'spell', '', 1);
  const below = replay(move.events).find(box => box.target === 'rambling');
  assert.deepEqual([runsIn(below)[0].gaps, runsIn(below)[0].moved, below.marks.some(m => m.copied)], [[150, 150, 150], true, false]);

  // Two rows that read the same, and one of them taken out.
  const rows = typist(7_000_000);
  rows.keys(A, 'spell', '... ... ', [100, 1000, 1000, 500, 500, 100, 100, 500]);
  rows.set(A, 'spell', '... ', 2000);
  assert.equal(runsIn(replay(rows.events)[0])[0].unsure, true);

  // Another device sends. This one still shows its words, and a key is taken out of them.
  const here = typist(8_000_000, 'ios'), there = typist(8_000_000, 'mac'), S = 'session:claude:s';
  here.keys(S, 'spell', 'ab');
  there.wait(5000);
  there.cast(randomUUID(), S);
  here.back(S, 'spell', 1, 9000);
  const kept = replay([...here.events, ...there.events]).find(box => box.client === here.client);
  assert.deepEqual(kept.marks.map(m => [m.ch, m.at]), [['a', 8_000_100]]);
  assert.equal(kept.removals.length, 1);

  // A slow gap never joins two presses, however much slower the other gaps are.
  assert.equal(figure(press([1000, 600, 1000, 600, 1000, 600])).text, '1·1·1·1·1·1·1');
  assert.equal(figure([0, NaN, 100]).presses, 2);
  assert.equal(strip([], '.').line, '');
});
