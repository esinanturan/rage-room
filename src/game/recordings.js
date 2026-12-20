// decodeAudioData resamples the complete file to the output device rate.
// Keep the shipped mono PCM16 recordings at source rate. Web Audio resamples
// the voices that are actually playing, including variable-pitch impacts.
export function decodeRecording(context, bytes) {
  const header = new DataView(bytes);
  if (bytes.byteLength >= 46 &&
      header.getUint32(0) === 0x52494646 && // RIFF
      header.getUint32(8) === 0x57415645 && // WAVE
      header.getUint32(12) === 0x666d7420 && // fmt
      header.getUint32(16, true) === 16 &&
      header.getUint16(20, true) === 1 && header.getUint16(22, true) === 1 &&
      header.getUint16(32, true) === 2 && header.getUint16(34, true) === 16 &&
      header.getUint32(36) === 0x64617461 && // data
      header.getUint32(40, true) === bytes.byteLength - 44 && bytes.byteLength % 2 === 0) {
    const rate = header.getUint32(24, true);
    if (rate === 24000 || rate === 32000) {
      const count = (bytes.byteLength - 44) / 2;
      const buffer = context.createBuffer(1, count, rate);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < count; i++) samples[i] = header.getInt16(44 + i * 2, true) / 32768;
      return buffer;
    }
  }
  return context.decodeAudioData(bytes);
}
