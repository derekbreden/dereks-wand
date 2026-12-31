const TARGET_SAMPLE_RATE = 24000;
const CHUNK_SAMPLES = 2400; // 100ms at 24kHz = 4,800 bytes PCM16 LE
const MAX_PENDING_WS_CHUNKS = 120; // ~12s pre-open buffer cap
const MAX_BACKUP_PCM_BYTES = 10 * 1024 * 1024; // 10 MiB safety backup cap
const WS_CONNECT_TIMEOUT_MS = 5000;
// Allow the Mac's readiness and commit timers to finish first.
const FINALIZE_TIMEOUT_MS = 32_000;
const NOT_HEARD = 'Couldn’t turn that into words. Try again.';

function isAppleWebKitBrowser() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  return /iPhone|iPad|iPod/i.test(ua) || /^((?!chrome|android).)*safari/i.test(ua);
}

function pickMediaRecorderMimeType() {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = isAppleWebKitBrowser()
    ? ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm']
    : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];

  if (typeof MediaRecorder.isTypeSupported !== 'function') {
    return candidates[0];
  }
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // Ignore unsupported probe
    }
  }
  return '';
}

function friendlyMicError(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone access was denied. Enable microphone permission in browser settings.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was found on this device.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Microphone is currently in use by another app.';
  }
  if (name === 'OverconstrainedError') {
    return 'Microphone does not support the requested audio settings.';
  }
  return err?.message || 'Could not access microphone.';
}

function createScriptResampler(inputRate, onChunk) {
  const step = inputRate / TARGET_SAMPLE_RATE;
  let phase = 0;
  let lastSample = 0;
  let buffer = new Int16Array(CHUNK_SAMPLES);
  let offset = 0;
  let sumSq = 0;

  function emit(buf, count) {
    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    const level = Math.min(1, Math.max(0, rms));
    sumSq = 0;
    onChunk(buf.buffer, level);
  }

  return {
    push(floatData) {
      if (!floatData || floatData.length === 0) return;
      const len = floatData.length;
      const limit = len - 1;

      while (phase < limit) {
        const idx = Math.floor(phase);
        const frac = phase - idx;
        const s0 = idx < 0 ? lastSample : floatData[idx];
        const s1 = floatData[idx + 1];
        let sample = s0 + (s1 - s0) * frac;
        if (!Number.isFinite(sample)) sample = 0;
        else if (sample > 1) sample = 1;
        else if (sample < -1) sample = -1;

        sumSq += sample * sample;
        buffer[offset] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
        offset += 1;

        if (offset >= CHUNK_SAMPLES) {
          const out = buffer;
          buffer = new Int16Array(CHUNK_SAMPLES);
          offset = 0;
          emit(out, CHUNK_SAMPLES);
        }

        phase += step;
      }

      lastSample = floatData[len - 1];
      phase -= len;
    },
    flush() {
      if (offset <= 0) return;
      const partial = buffer.slice(0, offset);
      const count = offset;
      offset = 0;
      emit(partial, count);
    },
  };
}

function encodePcm16Wav(chunks, sampleRate = TARGET_SAMPLE_RATE) {
  let dataBytes = 0;
  for (const ab of chunks) dataBytes += ab.byteLength;
  const wav = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(wav);
  const writeAscii = (off, str) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(off + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // ByteRate
  view.setUint16(32, 2, true); // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  const out = new Uint8Array(wav, 44);
  let pos = 0;
  for (const ab of chunks) {
    out.set(new Uint8Array(ab), pos);
    pos += ab.byteLength;
  }
  return new Blob([wav], { type: 'audio/wav' });
}

export function createVoiceController({
  onStateChange,
  onPartial,
  onFinal,
  onLevel,
  onError,
} = {}) {
  let state = 'idle'; // 'idle' | 'connecting' | 'recording' | 'finalizing'
  let sessionSeq = 0;

  let audioCtx = null;
  let mediaStream = null;
  let sourceNode = null;
  let processorNode = null;
  let zeroGainNode = null;
  let scriptResampler = null;
  let isWorkletNode = false;

  let ws = null;
  let wsOpen = false;
  let wsFailed = false;
  let wsConnectTimer = null;
  let finalizeTimer = null;

  let usingFallback = false;
  let preferFullWavOnStop = false;
  let mediaRecorder = null;
  let recorderMime = '';
  let recorderChunks = [];
  let recorderStopPromise = null;
  let httpAbortController = null;

  let pendingWsChunks = [];
  let backupPcmChunks = [];
  let backupPcmBytes = 0;

  let committedTranscript = '';
  let rawTranscript = '';
  let preservedPrefix = '';
  let interruptionArmed = false;

  function setState(next) {
    if (state === next) return;
    state = next;
    try {
      onStateChange?.(next);
    } catch {
      // Ignore consumer callback error
    }
  }

  function emitPartial(text) {
    try {
      onPartial?.(text);
    } catch {
      // Ignore
    }
  }

  function emitFinal(text, audioClipId) {
    try {
      onFinal?.(text, { audioClipId });
    } catch {
      // Ignore
    }
  }

  function emitLevel(level) {
    try {
      onLevel?.(level);
    } catch {
      // Ignore
    }
  }

  function emitError(message) {
    try {
      onError?.(message);
    } catch {
      // Ignore
    }
  }

  function isSupported() {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
    const hasMic = typeof navigator.mediaDevices?.getUserMedia === 'function';
    const hasAudio = Boolean(window.AudioContext || window.webkitAudioContext || window.MediaRecorder);
    return hasMic && hasAudio;
  }

  function clearTimers() {
    if (wsConnectTimer) {
      clearTimeout(wsConnectTimer);
      wsConnectTimer = null;
    }
    if (finalizeTimer) {
      clearTimeout(finalizeTimer);
      finalizeTimer = null;
    }
  }

  function onVisibilityChange() {
    if (document.visibilityState === 'hidden' && (state === 'recording' || state === 'connecting')) {
      stop();
    }
  }

  function attachGlobalListeners() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
  }

  function detachGlobalListeners() {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  }

  function teardownAudioCapture() {
    interruptionArmed = false;
    if (processorNode) {
      try {
        if (isWorkletNode && processorNode.port) {
          processorNode.port.onmessage = null;
        } else {
          processorNode.onaudioprocess = null;
        }
        processorNode.disconnect();
      } catch {
        // Ignore
      }
      processorNode = null;
      isWorkletNode = false;
    }
    scriptResampler = null;

    if (sourceNode) {
      try {
        sourceNode.disconnect();
      } catch {
        // Ignore
      }
      sourceNode = null;
    }

    if (zeroGainNode) {
      try {
        zeroGainNode.disconnect();
      } catch {
        // Ignore
      }
      zeroGainNode = null;
    }

    if (audioCtx) {
      const ctx = audioCtx;
      audioCtx = null;
      ctx.onstatechange = null;
      try {
        if (ctx.state !== 'closed') {
          ctx.close().catch(() => {});
        }
      } catch {
        // Ignore
      }
    }

    if (mediaStream) {
      const stream = mediaStream;
      mediaStream = null;
      for (const track of stream.getTracks()) {
        track.onended = null;
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
    }

    emitLevel(0);
  }

  function closeWs(sendCancel = false) {
    if (!ws) return;
    const ref = ws;
    ws = null;
    wsOpen = false;
    ref.onopen = null;
    ref.onmessage = null;
    ref.onerror = null;
    ref.onclose = null;
    try {
      if (sendCancel && ref.readyState === WebSocket.OPEN) {
        ref.send(JSON.stringify({ type: 'cancel' }));
      }
      if (ref.readyState === WebSocket.CONNECTING || ref.readyState === WebSocket.OPEN) {
        ref.close(1000);
      }
    } catch {
      // Ignore
    }
  }

  function stopMediaRecorderQuietly() {
    if (!mediaRecorder) return;
    const rec = mediaRecorder;
    mediaRecorder = null;
    rec.ondataavailable = null;
    rec.onerror = null;
    rec.onstop = null;
    try {
      if (rec.state !== 'inactive') {
        rec.stop();
      }
    } catch {
      // Ignore
    }
  }

  function fullCleanup({ sendCancel = false } = {}) {
    clearTimers();
    detachGlobalListeners();
    if (httpAbortController) {
      try {
        httpAbortController.abort();
      } catch {
        // Ignore
      }
      httpAbortController = null;
    }
    stopMediaRecorderQuietly();
    closeWs(sendCancel);
    teardownAudioCapture();

    wsFailed = false;
    usingFallback = false;
    preferFullWavOnStop = false;
    recorderMime = '';
    recorderChunks = [];
    recorderStopPromise = null;
    pendingWsChunks = [];
    backupPcmChunks = [];
    backupPcmBytes = 0;
    committedTranscript = '';
    rawTranscript = '';
    preservedPrefix = '';
  }

  function currentLiveText() {
    return [committedTranscript, rawTranscript.trimStart()].filter(Boolean).join(' ');
  }

  function recordBackupPcm(arrayBuffer) {
    if (!arrayBuffer || arrayBuffer.byteLength === 0) return;
    if (backupPcmBytes + arrayBuffer.byteLength > MAX_BACKUP_PCM_BYTES) return;
    backupPcmChunks.push(arrayBuffer.slice(0));
    backupPcmBytes += arrayBuffer.byteLength;
  }

  function handlePcmChunk(pcmBuffer) {
    if (state !== 'recording' && state !== 'connecting' && state !== 'finalizing') return;
    recordBackupPcm(pcmBuffer);

    if (usingFallback) return;

    if (ws && wsOpen && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(pcmBuffer);
      } catch {
        // onclose/onerror will handle fallback
      }
    } else if (!wsFailed && pendingWsChunks.length < MAX_PENDING_WS_CHUNKS) {
      pendingWsChunks.push(pcmBuffer);
    }
  }

  function startMediaRecorderFallback(seq) {
    if (seq !== sessionSeq || usingFallback) return;
    usingFallback = true;
    wsFailed = true;
    if (wsConnectTimer) {
      clearTimeout(wsConnectTimer);
      wsConnectTimer = null;
    }
    closeWs(false);
    pendingWsChunks = [];

    // Preserve any live partial transcript already received before the drop.
    // If WS dropped mid-recording after capturing >=0.5s of audio before any delta arrived,
    // use the full captured PCM16 WAV on stop() so the opening words are never lost.
    const existing = currentLiveText().trim();
    if (existing) {
      preservedPrefix = existing;
    } else if (backupPcmBytes >= TARGET_SAMPLE_RATE) {
      preferFullWavOnStop = true;
    }

    if (!mediaStream || typeof MediaRecorder === 'undefined') {
      // No MediaRecorder available — WAV backup via backupPcmChunks will handle upload on stop()
      return;
    }

    const mime = pickMediaRecorderMimeType();
    recorderMime = mime;
    recorderChunks = [];

    try {
      mediaRecorder = mime
        ? new MediaRecorder(mediaStream, { mimeType: mime })
        : new MediaRecorder(mediaStream);
      recorderMime = mediaRecorder.mimeType || mime || 'audio/mp4';

      mediaRecorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recorderChunks.push(ev.data);
        }
      };

      mediaRecorder.onerror = () => {
        // Keep WAV backup as safety net if MediaRecorder fails mid-flight
      };

      recorderStopPromise = new Promise((resolve) => {
        mediaRecorder.onstop = () => resolve();
      });

      mediaRecorder.start(250);
    } catch {
      mediaRecorder = null;
      recorderStopPromise = null;
    }
  }

  async function uploadAudioForTranscription(blob, contentType, seq) {
    if (!blob || blob.size === 0) return '';
    httpAbortController = new AbortController();
    const res = await fetch('/api/voice/transcribe', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': contentType || blob.type || 'audio/webm',
      },
      body: blob,
      signal: httpAbortController.signal,
    });

    if (seq !== sessionSeq) return '';
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(NOT_HEARD);
    }
    return { text: typeof data.text === 'string' ? data.text.trim() : '', audioClipId: data.audioClipId };
  }

  async function finishFallbackUpload(seq, { forceWav = false } = {}) {
    try {
      let blob = null;
      let mime = recorderMime || 'audio/webm';

      if (!forceWav && !preferFullWavOnStop && mediaRecorder) {
        const stopWait = recorderStopPromise;
        try {
          if (mediaRecorder.state !== 'inactive') {
            mediaRecorder.stop();
          }
        } catch {
          // Ignore
        }
        if (stopWait) {
          await Promise.race([
            stopWait,
            new Promise((r) => setTimeout(r, 1500)),
          ]);
        }
        if (seq !== sessionSeq) return;
        if (recorderChunks.length > 0) {
          blob = new Blob(recorderChunks, { type: mime });
        }
      }

      // Stop mic tracks now that recorder has flushed
      teardownAudioCapture();

      // If MediaRecorder produced nothing (or wasn't available), use captured 24kHz PCM WAV backup
      if ((!blob || blob.size === 0) && backupPcmChunks.length > 0) {
        blob = encodePcm16Wav(backupPcmChunks, TARGET_SAMPLE_RATE);
        mime = 'audio/wav';
      }

      if (!blob || blob.size === 0) {
        const finalText = preservedPrefix.trim();
        fullCleanup();
        setState('idle');
        if (finalText) emitError('Dictation interrupted. Check your draft.');
        emitFinal(finalText);
        return;
      }

      const { text: uploadedText, audioClipId } = await uploadAudioForTranscription(blob, mime, seq);
      if (seq !== sessionSeq) return;

      const combined = [preservedPrefix, uploadedText].filter(Boolean).join(' ').trim();
      fullCleanup();
      setState('idle');
      emitFinal(combined, audioClipId);
    } catch (err) {
      if (seq !== sessionSeq) return;
      const fallbackExisting = preservedPrefix || currentLiveText().trim();
      fullCleanup();
      setState('idle');
      if (fallbackExisting) {
        emitError('Dictation interrupted. Check your draft.');
        emitFinal(fallbackExisting);
      } else {
        emitError(NOT_HEARD);
      }
    }
  }

  function finishWsSessionWithText(seq, transcript, audioClipId, partial = true) {
    if (seq !== sessionSeq) return;
    const finalPiece = (typeof transcript === 'string' ? transcript : '').trim() || rawTranscript.trim();
    const combined = [committedTranscript, finalPiece].filter(Boolean).join(' ').trim();
    fullCleanup();
    setState('idle');
    // Clear a pending Cast before returning unconfirmed words to the draft.
    if (partial) emitError('Dictation interrupted. Check your draft.');
    emitFinal(combined, audioClipId);
  }

  function openWebSocket(seq) {
    if (typeof WebSocket === 'undefined') {
      wsFailed = true;
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/api/voice/stream`;

    let socket;
    try {
      socket = new WebSocket(url);
      socket.binaryType = 'arraybuffer';
    } catch {
      wsFailed = true;
      return;
    }

    ws = socket;

    wsConnectTimer = setTimeout(() => {
      if (seq !== sessionSeq || wsOpen || usingFallback) return;
      wsFailed = true;
      closeWs(false);
      if (mediaStream && state === 'recording') {
        startMediaRecorderFallback(seq);
      }
    }, WS_CONNECT_TIMEOUT_MS);

    socket.onopen = () => {
      if (seq !== sessionSeq || socket !== ws) return;
      wsOpen = true;
      if (wsConnectTimer) {
        clearTimeout(wsConnectTimer);
        wsConnectTimer = null;
      }
      // Flush any PCM frames captured while WS handshake was completing
      while (pendingWsChunks.length > 0 && socket.readyState === WebSocket.OPEN) {
        const chunk = pendingWsChunks.shift();
        try {
          socket.send(chunk);
        } catch {
          break;
        }
      }
    };

    socket.onmessage = (event) => {
      if (seq !== sessionSeq || socket !== ws) return;
      if (typeof event.data !== 'string') return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ready') {
        return;
      }

      if (msg.type === 'delta' && typeof msg.delta === 'string') {
        rawTranscript += msg.delta;
        emitPartial(currentLiveText());
        return;
      }

      if (msg.type === 'completed') {
        const completedText = typeof msg.transcript === 'string' ? msg.transcript : '';
        if (state === 'finalizing') {
          finishWsSessionWithText(seq, completedText, msg.audioClipId, msg.partial === true);
        } else {
          // Mid-recording auto-completed segment (e.g. very long utterance)
          const piece = completedText.trim() || rawTranscript.trim();
          if (piece) {
            committedTranscript = [committedTranscript, piece].filter(Boolean).join(' ');
          }
          rawTranscript = '';
          emitPartial(committedTranscript);
        }
        return;
      }

      if (msg.type === 'error') {
        if (state === 'recording') {
          startMediaRecorderFallback(seq);
        } else if (state === 'connecting') {
          wsFailed = true;
          closeWs(false);
          if (mediaStream) startMediaRecorderFallback(seq);
        } else if (state === 'finalizing') {
          const existing = currentLiveText().trim();
          if (existing) {
            finishWsSessionWithText(seq, rawTranscript);
          } else if (backupPcmChunks.length > 0) {
            preservedPrefix = '';
            finishFallbackUpload(seq, { forceWav: true });
          } else {
            fullCleanup();
            setState('idle');
            emitError(NOT_HEARD);
          }
        }
      }
    };

    socket.onerror = () => {
      // onclose immediately follows; handled there
    };

    socket.onclose = () => {
      if (seq !== sessionSeq || socket !== ws) return;
      ws = null;
      wsOpen = false;

      if (usingFallback) return;

      if (state === 'connecting') {
        wsFailed = true;
        if (mediaStream) {
          startMediaRecorderFallback(seq);
        }
        return;
      }

      if (state === 'recording') {
        // Unexpected drop mid-recording -> seamlessly switch to MediaRecorder fallback!
        startMediaRecorderFallback(seq);
        return;
      }

      if (state === 'finalizing') {
        const existing = currentLiveText().trim();
        if (existing) {
          finishWsSessionWithText(seq, rawTranscript);
        } else if (backupPcmChunks.length > 0) {
          preservedPrefix = '';
          finishFallbackUpload(seq, { forceWav: true });
        } else {
          fullCleanup();
          setState('idle');
          emitFinal('');
        }
      }
    };
  }

  async function setupAudioPipeline(ctx, stream, seq) {
    sourceNode = ctx.createMediaStreamSource(stream);
    zeroGainNode = ctx.createGain();
    zeroGainNode.gain.value = 0;
    zeroGainNode.connect(ctx.destination);

    const canWorklet = Boolean(ctx.audioWorklet && typeof ctx.audioWorklet.addModule === 'function' && typeof AudioWorkletNode !== 'undefined');
    if (canWorklet) {
      try {
        await ctx.audioWorklet.addModule('/voice-worklet.js');
        if (seq !== sessionSeq) return;
        const worklet = new AudioWorkletNode(ctx, 'pcm24k-worklet-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
        });
        worklet.port.onmessage = (ev) => {
          if (seq !== sessionSeq) return;
          const { pcm, level } = ev.data || {};
          if (typeof level === 'number') emitLevel(level);
          if (pcm instanceof ArrayBuffer && pcm.byteLength > 0) {
            handlePcmChunk(pcm);
          }
        };
        processorNode = worklet;
        isWorkletNode = true;
        sourceNode.connect(worklet);
        worklet.connect(zeroGainNode);
        return;
      } catch {
        if (seq !== sessionSeq) return;
        // Fall through to ScriptProcessorNode fallback
      }
    }

    if (typeof ctx.createScriptProcessor === 'function') {
      const scriptNode = ctx.createScriptProcessor(4096, 1, 1);
      scriptResampler = createScriptResampler(ctx.sampleRate || 48000, (pcmBuffer, level) => {
        if (seq !== sessionSeq) return;
        emitLevel(level);
        handlePcmChunk(pcmBuffer);
      });
      scriptNode.onaudioprocess = (ev) => {
        if (seq !== sessionSeq) return;
        const input = ev.inputBuffer.getChannelData(0);
        if (input && input.length > 0) {
          scriptResampler.push(input);
        }
      };
      processorNode = scriptNode;
      isWorkletNode = false;
      sourceNode.connect(scriptNode);
      scriptNode.connect(zeroGainNode);
    }
  }

  async function start() {
    if (state !== 'idle') return;
    if (!isSupported()) {
      emitError('Voice dictation is not supported in this browser.');
      return;
    }

    const seq = ++sessionSeq;
    wsFailed = false;
    usingFallback = false;
    preferFullWavOnStop = false;
    pendingWsChunks = [];
    backupPcmChunks = [];
    backupPcmBytes = 0;
    committedTranscript = '';
    rawTranscript = '';
    preservedPrefix = '';
    interruptionArmed = false;

    // 1. iOS Safari requirement: synchronously construct & resume AudioContext
    //    inside the click/tap user gesture BEFORE any await!
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    let resumePromise = Promise.resolve();
    if (AudioCtx) {
      try {
        audioCtx = new AudioCtx();
        const maybePromise = audioCtx.resume();
        if (maybePromise && typeof maybePromise.then === 'function') {
          resumePromise = maybePromise.catch(() => {});
        }
      } catch {
        audioCtx = null;
      }
    }

    setState('connecting');
    attachGlobalListeners();

    // 2. Simultaneously open WebSocket AND request microphone access
    openWebSocket(seq);

    const micPromise = navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    let stream;
    try {
      stream = await micPromise;
    } catch (err) {
      if (seq !== sessionSeq) return;
      fullCleanup({ sendCancel: true });
      setState('idle');
      emitError(friendlyMicError(err));
      return;
    }

    if (seq !== sessionSeq) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
      return;
    }

    mediaStream = stream;

    // Handle iOS/OS mic track interruptions (phone call, Siri, AirPods disconnect)
    for (const track of stream.getTracks()) {
      track.onended = () => {
        if (seq !== sessionSeq) return;
        if (state === 'recording' || state === 'connecting') {
          stop();
        }
      };
    }

    await resumePromise;
    if (seq !== sessionSeq) return;

    if (audioCtx) {
      try {
        await setupAudioPipeline(audioCtx, stream, seq);
      } catch {
        // If Web Audio graph fails, fall back cleanly to MediaRecorder
        wsFailed = true;
      }
      if (seq !== sessionSeq) return;

      // Arm iOS AudioContext interruption listener after initial resume succeeds
      if (audioCtx) {
        interruptionArmed = true;
        audioCtx.onstatechange = () => {
          if (seq !== sessionSeq || !interruptionArmed) return;
          const ctxState = audioCtx?.state;
          if (state === 'recording' && (ctxState === 'interrupted' || ctxState === 'suspended')) {
            stop();
          }
        };
      }
    } else {
      // No AudioContext -> use MediaRecorder fallback directly
      wsFailed = true;
    }

    if (seq !== sessionSeq) return;

    setState('recording');

    // If WS already failed before mic became ready (or no AudioContext), start MediaRecorder now
    if (wsFailed && !usingFallback) {
      startMediaRecorderFallback(seq);
    }
  }

  async function stop() {
    if (state === 'idle' || state === 'finalizing') return;
    const seq = sessionSeq;

    if (state === 'connecting') {
      // Stopped before microphone/audio capture even began
      cancel();
      return;
    }

    setState('finalizing');
    interruptionArmed = false;

    // Flush any remaining partial samples (<100ms tail) before tearing down audio graph
    if (isWorkletNode && processorNode?.port) {
      try {
        processorNode.port.postMessage('flush');
      } catch {
        // Ignore
      }
      await new Promise((r) => setTimeout(r, 35));
      if (seq !== sessionSeq) return;
    } else if (scriptResampler) {
      try {
        scriptResampler.flush();
      } catch {
        // Ignore
      }
    }

    if (usingFallback) {
      await finishFallbackUpload(seq);
      return;
    }

    // Teardown microphone capture immediately so iOS red mic indicator clears right away
    teardownAudioCapture();

    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'commit' }));
      } catch {
        // Fall through to safety recovery
      }

      finalizeTimer = setTimeout(() => {
        if (seq !== sessionSeq || state !== 'finalizing') return;
        const existing = currentLiveText().trim();
        if (existing) {
          finishWsSessionWithText(seq, rawTranscript);
        } else if (backupPcmChunks.length > 0) {
          preservedPrefix = '';
          finishFallbackUpload(seq, { forceWav: true });
        } else {
          finishWsSessionWithText(seq, '');
        }
      }, FINALIZE_TIMEOUT_MS);
      return;
    }

    // WS was not open when user tapped Stop — recover via existing partial or WAV backup
    const existing = currentLiveText().trim();
    if (existing) {
      finishWsSessionWithText(seq, rawTranscript);
    } else if (backupPcmChunks.length > 0) {
      preservedPrefix = '';
      await finishFallbackUpload(seq, { forceWav: true });
    } else {
      fullCleanup();
      setState('idle');
      emitFinal('');
    }
  }

  function cancel() {
    if (state === 'idle') return;
    sessionSeq += 1;
    fullCleanup({ sendCancel: true });
    setState('idle');
  }

  function toggle() {
    if (state === 'idle') {
      return start();
    }
    if (state === 'recording') {
      return stop();
    }
    if (state === 'connecting') {
      cancel();
    }
    return undefined;
  }

  function getState() {
    return state;
  }

  return {
    start,
    stop,
    cancel,
    toggle,
    getState,
    isCapturing: () => Boolean(mediaStream),
    isSupported,
  };
}
