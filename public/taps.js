// One short, dry contact. Nothing here knows about a tempo. The native
// apps bundle these same samples (node scripts/tap-sound.mjs).
export function tapSamples(rate) {
  const data = new Float32Array(Math.round(rate * 0.022));
  let seed = 37;
  for (let i = 0; i < data.length; ++i) {
    const t = i / rate;
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const grain = (seed / 2147483648 - 1) * Math.exp(-t / 0.0012);
    const knock = (hz, decay) => Math.sin(2 * Math.PI * hz * t) * Math.exp(-t / decay);
    const edge = Math.min(1, t / 0.0003, (data.length - i - 1) / (0.003 * rate));
    data[i] = edge * (0.16 * knock(690, 0.004) + 0.12 * knock(1487, 0.002)
      + 0.07 * knock(2642, 0.0015) + 0.045 * grain);
  }
  return data;
}

const segmenter = typeof Intl.Segmenter === 'function' && new Intl.Segmenter();

function typed(event) {
  if (event.isComposing) return false;
  switch (event.inputType) {
    case 'insertText': {
      const text = event.data;
      if (!text) return false;
      return segmenter ? segmenter.segment(text).containing(0).segment === text : [...text].length === 1;
    }
    case 'deleteContentBackward': case 'deleteContentForward':
    case 'insertLineBreak': case 'insertParagraph': return true;
    default: return false;
  }
}

const writing = 'textarea, input[type=text], input[type=search]';
const actions = 'button, [role=button], [data-feedback], summary, a[href], input[type=checkbox], .picture-stage img';

// Listen for accepted edits and controls, not changes to draft values.
// One short buffer, a fresh source per tap. No queue and no minimum interval.
export function installTaps(state, capturing, page = window) {
  const { document, navigator } = page;
  const Audio = page.AudioContext || page.webkitAudioContext;
  const prefix = 'wand.taps.';
  const enabled = { feel: true, hear: true, typing: true };
  for (const key of Object.keys(enabled)) {
    try { enabled[key] = page.localStorage.getItem(prefix + key) !== 'off'; } catch {}
  }

  let audio, buffer;
  // The browser can still be flushing audio at the start of finalizing.
  const quiet = () => document.hidden || state.voiceState === 'connecting' ||
    state.voiceState === 'recording' || capturing();

  function sound() {
    if (!Audio || !enabled.hear || quiet()) return;
    try {
      if (!audio || audio.state === 'closed') {
        audio = new Audio({ latencyHint: 'interactive' });
        const data = tapSamples(audio.sampleRate);
        buffer = audio.createBuffer(1, data.length, audio.sampleRate);
        buffer.copyToChannel(data, 0);
      }
      const play = () => {
        const source = audio.createBufferSource();
        source.buffer = buffer;
        source.connect(audio.destination);
        source.start();
      };
      if (audio.state === 'running') play();
      else {
        // Resuming is allowed inside a gesture. Never replay a missed tap
        // when the tab comes back or a delayed permission finally arrives.
        const now = performance.now();
        audio.resume().then(() => {
          if (performance.now() - now < 50 && !quiet() && enabled.hear) play();
        }).catch(() => {});
      }
    } catch { /* Sound is optional even when the browser advertises it. */ }
  }

  function tap(silent = false) {
    if (quiet()) return;
    if (enabled.feel) {
      try { navigator.vibrate?.(8); } catch {}
    }
    if (!silent) sound();
  }

  const switches = [];
  function sync() {
    for (const { button, key, value } of switches) {
      button.setAttribute('aria-pressed', String(enabled[key]));
      button.classList.toggle('selected', enabled[key]);
      value.textContent = enabled[key] ? 'On' : 'Off';
    }
  }
  for (const section of document.querySelectorAll('[data-tap-settings]')) {
    for (const [key, label] of [['feel', 'Feel taps'], ['hear', 'Hear taps'], ['typing', 'Include typing']]) {
      if ((key === 'feel' && !navigator.vibrate) || (key === 'hear' && !Audio)) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'inspector-row-btn';
      button.textContent = label;
      const value = document.createElement('span');
      value.className = 'pill-state';
      value.setAttribute('aria-hidden', 'true');
      button.append(value);
      section.append(button);
      switches.push({ button, key, value });
      button.addEventListener('click', event => {
        enabled[key] = !enabled[key];
        try { page.localStorage.setItem(prefix + key, enabled[key] ? 'on' : 'off'); } catch {}
        sync();
        if (event.isTrusted && enabled[key]) tap();
      });
    }
    if (!Audio && !navigator.vibrate) section.remove();
  }
  sync();
  page.addEventListener('storage', event => {
    for (const key of Object.keys(enabled)) {
      if (event.key === prefix + key || event.key === null) enabled[key] = event.newValue !== 'off';
    }
    sync();
  });

  const on = (type, handle) => document.addEventListener(type, event => {
    if (event.isTrusted && !quiet()) handle(event);
  }, { capture: true, passive: true });

  on('input', event => {
    if (enabled.typing && event.target.matches(writing) && !event.target.readOnly && typed(event)) tap();
  });
  on('click', event => {
    const target = event.target.closest?.(actions + ', ' + writing);
    if (!target || target.matches(':disabled,[aria-disabled=true],[readonly]') || target.closest('[data-tap-settings]')) return;
    if (target.matches('.room-card') && Date.now() < state.suppressNextDeskClickUntil) return;
    if (target.matches('.spell-line,[data-feedback]') && page.getSelection()?.isCollapsed === false) return;
    if (target.matches(writing) && target.selectionStart !== target.selectionEnd) return;
    tap(target.matches('.btn-mic'));
  });
  // These custom controls dispatch a synthetic click for keyboard access.
  on('keydown', event => {
    if (!event.repeat && ['Enter', ' '].includes(event.key) &&
        event.target.matches('.room-card[data-open-room]:not(button),.spell-line,[data-feedback]')) tap();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && audio?.state === 'running') audio.suspend().catch(() => {});
  });
  return tap;
}
