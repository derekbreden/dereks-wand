const TARGET_SAMPLE_RATE = 24000;
const CHUNK_SAMPLES = 2400; // 100ms at 24kHz = 4,800 bytes PCM16 LE

class Pcm24kWorkletProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._step = sampleRate / TARGET_SAMPLE_RATE;
    this._phase = 0;
    this._lastSample = 0;
    this._buffer = new Int16Array(CHUNK_SAMPLES);
    this._offset = 0;
    this._sumSq = 0;

    this.port.onmessage = (event) => {
      if (event.data === 'flush') {
        this._flushPartial();
      }
    };
  }

  _emitChunk(buf, count) {
    const rms = count > 0 ? Math.sqrt(this._sumSq / count) : 0;
    const level = Math.min(1, Math.max(0, rms));
    this.port.postMessage({ pcm: buf.buffer, level }, [buf.buffer]);
    this._sumSq = 0;
  }

  _flushPartial() {
    if (this._offset <= 0) return;
    const partial = this._buffer.slice(0, this._offset);
    const count = this._offset;
    this._offset = 0;
    this._emitChunk(partial, count);
  }

  process(inputs) {
    const input = inputs && inputs[0];
    if (!input || input.length === 0) return true;

    const ch0 = input[0];
    if (!ch0 || ch0.length === 0) return true;

    const len = ch0.length;
    let mono = ch0;
    if (input.length > 1 && input[1] && input[1].length === len) {
      mono = new Float32Array(len);
      const ch1 = input[1];
      for (let i = 0; i < len; i += 1) {
        mono[i] = (ch0[i] + ch1[i]) * 0.5;
      }
    }

    const step = this._step;
    let phase = this._phase;
    const lastSample = this._lastSample;
    const limit = len - 1;

    while (phase < limit) {
      const idx = Math.floor(phase);
      const frac = phase - idx;
      const s0 = idx < 0 ? lastSample : mono[idx];
      const s1 = mono[idx + 1];
      let sample = s0 + (s1 - s0) * frac;
      if (!Number.isFinite(sample)) sample = 0;
      else if (sample > 1) sample = 1;
      else if (sample < -1) sample = -1;

      this._sumSq += sample * sample;
      this._buffer[this._offset] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
      this._offset += 1;

      if (this._offset >= CHUNK_SAMPLES) {
        const out = this._buffer;
        this._buffer = new Int16Array(CHUNK_SAMPLES);
        this._offset = 0;
        this._emitChunk(out, CHUNK_SAMPLES);
      }

      phase += step;
    }

    this._lastSample = mono[len - 1];
    this._phase = phase - len;
    return true;
  }
}

registerProcessor('pcm24k-worklet-processor', Pcm24kWorkletProcessor);
