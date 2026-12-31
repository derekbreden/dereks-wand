import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const RATE = 24000;
const MAX_CLIP_BYTES = 24 * 1024 * 1024;
const MIMES = new Set(['audio/mp4', 'audio/wav', 'audio/webm', 'audio/mpeg', 'audio/flac', 'audio/ogg']);

function pcmWav(pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

// 40 ms analysis windows. Estimate periodicity at 8 kHz, choosing the first
// strong peak near the best one to avoid calling a harmonic the fundamental.
// Unvoiced speech has energy but need not have an identifiable pitch.
export function measureProsody(pcm) {
  const samples = new Float64Array(320);
  const frames = [];
  const pauses = [];
  let pause = null;
  for (let pos = 0; pos + 1920 <= pcm.length; pos += 1920) {
    const ms = frames.length * 40;
    let energy = 0;
    for (let j = 0; j < samples.length; ++j) {
      const i = pos + j * 6;
      const x = (pcm.readInt16LE(i) + pcm.readInt16LE(i + 2) + pcm.readInt16LE(i + 4)) / (3 * 32768);
      samples[j] = x;
      energy += x * x;
    }
    const db = Math.round(10 * Math.log10(Math.max(1e-10, energy / samples.length)));
    let hz = null;
    if (db < -48) {
      pause ??= ms;
    } else {
      if (pause != null && ms - pause >= 160) pauses.push({ startMs: pause, endMs: ms });
      pause = null;
      const scores = new Float64Array(126);
      let best = 0;
      for (let lag = 15; lag < scores.length; ++lag) {
        let xy = 0, xx = 0, yy = 0;
        for (let j = lag; j < samples.length; ++j) {
          const x = samples[j], y = samples[j - lag];
          xy += x * y;
          xx += x * x;
          yy += y * y;
        }
        scores[lag] = xy / (Math.sqrt(xx * yy) || 1);
        best = Math.max(best, scores[lag]);
      }
      for (let lag = 16; lag < 125; ++lag) {
        if (scores[lag] >= Math.max(.6, best * .94) && scores[lag] > scores[lag - 1] && scores[lag] >= scores[lag + 1]) {
          hz = Math.round(8000 / lag);
          break;
        }
      }
    }
    frames.push({ ms, db, hz });
  }
  const durationMs = Math.round(pcm.length / (RATE * 2) * 1000);
  if (pause != null && durationMs - pause >= 160) pauses.push({ startMs: pause, endMs: durationMs });
  return { durationMs, frames, pauses };
}

function decodeAudio(file) {
  const tool = ['/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/bin/ffmpeg']
    .find(bin => fs.existsSync(bin));
  if (!tool) throw Object.assign(new Error('This recording needs ffmpeg for pitch analysis.'), { statusCode: 422 });
  return new Promise((resolve, reject) => {
    const job = spawn(tool, ['-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'pipe', '-i', 'pipe:0',
      '-vn', '-ar', String(RATE), '-ac', '1', '-f', 's16le', 'pipe:1'],
      { timeout: 15000, stdio: ['pipe', 'pipe', 'ignore'] });
    let size = 0;
    const chunks = [];
    job.on('error', reject);
    job.stdin.on('error', () => {});
    job.stdin.end(fs.readFileSync(file));
    job.stdout.on('data', data => {
      size += data.length;
      if (size > MAX_CLIP_BYTES) job.kill();
      else chunks.push(data);
    });
    job.on('close', status => {
      if (status === 0 && size) resolve(Buffer.concat(chunks));
      else reject(Object.assign(new Error('Could not measure this recording.'), { statusCode: 422 }));
    });
  });
}

export function createClipStore({ stateDir, limit = 64, maxBytes = 192 * 1024 * 1024 } = {}) {
  const dir = path.join(stateDir, 'voice-clips');
  const records = new Map();
  const validID = /^[0-9a-f-]{36}$/;
  if (fs.existsSync(dir)) {
    for (const file of fs.readdirSync(dir)) {
      const id = file.slice(0, -5);
      if (!file.endsWith('.json') || !validID.test(id)) continue;
      try {
        const { mime, createdAt, pcm } = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        const audio = path.join(dir, id);
        if (MIMES.has(mime)) records.set(id, { id, mime, createdAt, pcm, file: audio, size: fs.statSync(audio).size });
      } catch { /* Ignore an interrupted save. */ }
    }
  }

  function prune() {
    const clips = Array.from(records.values()).sort((a, b) => b.createdAt - a.createdAt);
    let total = 0;
    for (const [i, clip] of clips.entries()) {
      total += clip.size;
      if (i < limit && total <= maxBytes) continue;
      records.delete(clip.id);
      fs.rmSync(clip.file, { force: true });
      fs.rmSync(clip.file + '.json', { force: true });
    }
  }
  prune();

  function keep(bytes, mime, pcm = false) {
    if (!limit || !bytes.length || bytes.length > MAX_CLIP_BYTES || !MIMES.has(mime)) return {};
    const id = randomUUID();
    const file = path.join(dir, id);
    const createdAt = Date.now();
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
      fs.writeFileSync(file + '.json', JSON.stringify({ mime, createdAt, pcm }), { mode: 0o600, flag: 'wx' });
      records.set(id, { id, file, mime, createdAt, pcm, size: bytes.length });
      prune();
      return records.has(id) ? { audioClipId: id } : {};
    } catch {
      return {}; // A full disk never prevents completion of a transcription.
    }
  }

  function recorder() {
    const chunks = [];
    let count = 0;
    return {
      append(buffer) {
        count += buffer.length;
        if (count > MAX_CLIP_BYTES - 44) chunks.length = 0;
        else if (limit) chunks.push(buffer);
      },
      save() {
        if (!chunks.length) return {};
        const buffer = pcmWav(Buffer.concat(chunks));
        chunks.length = 0;
        return keep(buffer, 'audio/wav', true);
      },
    };
  }

  function serve({ size, file, mime }, req, res) {
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || end < start) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size });
      res.end();
      return;
    }
    if (range) res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
    res.writeHead(range ? 206 : 200, { 'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(file, { start, end });
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  return {
    keep, recorder, serve,
    get: id => records.get(id),
    async prosody(clip) {
      const pcm = clip.pcm ? fs.readFileSync(clip.file).subarray(44) : await decodeAudio(clip.file);
      return measureProsody(pcm);
    },
  };
}
