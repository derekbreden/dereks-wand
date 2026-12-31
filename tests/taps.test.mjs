import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installTaps, tapSamples } from '../public/taps.js';

function browser({ prefs = new Map(), unsupported = false } = {}) {
  const heard = [], felt = [], events = {}, state = { voiceState: 'idle' };
  let at = 0, recording = false;
  const buttons = [];
  const document = {
    addEventListener: (name, handler) => events[name] = handler,
    querySelectorAll: () => [{ append: node => buttons.push(node), remove() {} }],
    createElement: () => ({
      classList: { toggle() {} }, setAttribute() {}, append() {},
      addEventListener(name, handler) { this[name] = handler; },
    }),
  };
  const page = {
    document, getSelection: () => null, navigator: unsupported ? {} : { vibrate: ms => felt.push([at, ms]) },
    localStorage: { getItem: k => prefs.get(k), setItem: (k, v) => prefs.set(k, v) },
    addEventListener: (name, handler) => events[name] = handler,
    AudioContext: unsupported ? undefined : class {
      sampleRate = 44100;
      state = 'running';
      createBuffer() { return { copyToChannel() {} }; }
      createBufferSource() {
        return { connect() {}, start() { heard.push(at); } };
      }
    },
  };
  const tap = installTaps(state, () => recording, page);
  const target = selector => ({
    matches: query => query.split(/,\s*/).includes(selector),
    closest(query) { return this.matches(query) ? this : null; },
  });
  return {
    tap, state, document, heard, felt,
    setTime(t) { at = t; },
    capturing(value) { recording = value; },
    action(selector, info = {}) {
      events.click({ target: target(selector), isTrusted: true, ...info });
    },
    write(data, info = {}) {
      events.input({ target: target('textarea'), isTrusted: true, data, inputType: 'insertText', ...info });
    },
    toggle(label) { buttons.find(b => b.textContent === label).click({ isTrusted: true }); },
  };
}

test('the four edits in “beat” and two fast triples have ten independent onsets in both channels', () => {
  const b = browser();
  const times = [0, 95, 317, 360, 800, 843, 886, 1200, 1243, 1286];
  times.forEach((time, i) => { b.setTime(time); b.write('beat333333'[i]); });
  assert.deepEqual(b.heard, times);
  assert.deepEqual(b.felt, times.map(time => [time, 8]));
});

test('the native resource and browser play the same short transient', () => {
  const wav = readFileSync(new URL('../glass/Tap.wav', import.meta.url));
  const rate = wav.readUInt32LE(24);
  const samples = tapSamples(rate);
  assert.ok(samples.length / rate < 0.03);
  assert.ok(Math.max(...samples) > 0.1 && Math.max(...samples.map(Math.abs)) < 0.5);
  assert.equal(wav.length, 44 + samples.length * 2);
  samples.forEach((v, i) => assert.equal(wav.readInt16LE(44 + 2 * i), Math.round(v * 32767) || 0));
});

test('only manual edits and enabled actions count, including after the mic closes', () => {
  const b = browser();
  b.action('div');
  b.action('button', { isTrusted: false });
  b.write('x', { isTrusted: false });
  b.write('x', { isComposing: true });
  b.write('x', { inputType: 'insertFromPaste' });
  b.write('transcription');
  b.write('x', { inputType: 'historyUndo' });
  b.state.suppressNextDeskClickUntil = Infinity;
  b.action('.room-card');
  b.state.voiceState = 'connecting';
  b.write('x');
  b.state.voiceState = 'recording';
  b.action('button');
  b.state.voiceState = 'finalizing';
  b.capturing(true);
  b.write('x');
  assert.deepEqual([b.felt, b.heard], [[], []]);
  b.capturing(false);
  b.write('👩🏾‍💻');
  b.state.voiceState = 'idle';
  b.write(null, { inputType: 'insertLineBreak' });
  b.write(null, { inputType: 'deleteContentBackward' });
  b.action('button');
  b.action('[data-feedback]');
  b.document.hidden = true;
  b.write('x');
  assert.equal(b.felt.length, 5);
  assert.equal(b.heard.length, 5);
});

test('sound, touch and keyboard choices survive a new page, independent of private history', () => {
  const prefs = new Map();
  const b = browser({ prefs });
  b.toggle('Hear taps');
  b.write('a');
  assert.equal(b.felt.length, 1);
  assert.equal(b.heard.length, 0);
  b.toggle('Include typing');
  const second = browser({ prefs });
  second.write('b');
  second.action('button');
  assert.equal(second.felt.length, 1);
  assert.equal(second.heard.length, 0);
  second.toggle('Feel taps');
  second.toggle('Hear taps');
  second.action('button');
  assert.equal(second.felt.length, 1);
  assert.equal(second.heard.length, 2);
  assert.doesNotThrow(() => browser({ unsupported: true }).write('x'));
});
