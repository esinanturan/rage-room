import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeRecording } from '../src/game/recordings.js';

function recording(rate) {
  const samples = [-32768, -1, 0, 1, 32767];
  const bytes = Buffer.alloc(44 + samples.length * 2);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((sample, i) => bytes.writeInt16LE(sample, 44 + 2 * i));
  return bytes.buffer;
}

test('mono recordings keep every signed sample at source rate on a high-rate device', () => {
  const context = {
    sampleRate: 96000,
    createBuffer(channels, length, sampleRate) {
      const samples = new Float32Array(length);
      return { channels, sampleRate, getChannelData: () => samples };
    },
  };
  for (const rate of [24000, 32000]) {
    const buffer = decodeRecording(context, recording(rate));
    assert.equal(buffer.channels, 1);
    assert.equal(buffer.sampleRate, rate);
    assert.deepEqual([...buffer.getChannelData(0)], [-1, -1 / 32768, 0, 1 / 32768, 32767 / 32768]);
  }
});

test('unsupported or incomplete recordings go unchanged to the browser decoder', () => {
  const context = { decodeAudioData: bytes => bytes };
  const stereo = recording(24000);
  new DataView(stereo).setUint16(22, 2, true);
  for (const bytes of [stereo, recording(44100), recording(32000).slice(0, 48), new ArrayBuffer(4)])
    assert.equal(decodeRecording(context, bytes), bytes);
});
