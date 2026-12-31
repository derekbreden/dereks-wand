// Regenerate the native UI sound after changing the browser's tap.
import { writeFileSync } from 'node:fs';
import { tapSamples } from '../public/taps.js';

const rate = 48000;
const samples = tapSamples(rate);
const pcm = Buffer.alloc(2 * samples.length);
samples.forEach((sample, index) => pcm.writeInt16LE(Math.round(sample * 32767), index * 2));
const header = Buffer.alloc(44);
header.write('RIFF');
header.writeUInt32LE(36 + pcm.length, 4);
header.write('WAVEfmt ', 8);
header.writeUInt32LE(16, 16);
header.writeUInt16LE(1, 20);
header.writeUInt16LE(1, 22);
header.writeUInt32LE(rate, 24);
header.writeUInt32LE(rate * 2, 28);
header.writeUInt16LE(2, 32);
header.writeUInt16LE(16, 34);
header.write('data', 36);
header.writeUInt32LE(pcm.length, 40);
writeFileSync(new URL('../glass/Tap.wav', import.meta.url), Buffer.concat([header, pcm]));
