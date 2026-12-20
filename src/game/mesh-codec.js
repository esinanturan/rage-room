// Inverse of scripts/mesh-codec.mjs. All operations are integer operations,
// including those on IEEE-754 positions, UVs and normals.
function word(bytes, start, count, i) {
  const j = start + i;
  return bytes[j] | (bytes[j + count] << 8) | (bytes[j + count * 2] << 16) | (bytes[j + count * 3] << 24);
}

function signed(delta) {
  return (delta >>> 1) ^ -(delta & 1);
}

// Write directly into the final vertex stream. The unlit skyline keeps
// only xyz and uv, so its three unused normal planes need no decoding.
export function decodeSurface(bytes, stream, faces) {
  const out = new Uint32Array(stream.array.buffer);
  const { count, stride } = stream;
  for (let lane = 0; lane < 9; lane++) {
    if (stride === 5 && lane >= 3 && lane < 6) continue;
    const target = lane === 8 ? faces : out;
    const size = lane === 8 ? faces.length : count;
    const step = lane === 8 ? 1 : stride;
    let dest = lane === 8 ? 0 : lane < 3 ? lane : stride - 8 + lane;
    let previous = 0;
    for (let i = 0; i < size; i++) {
      previous = (previous + signed(word(bytes, 4 * lane * count, size, i))) | 0;
      target[dest] = previous;
      dest += step;
    }
  }
}

export function decodeBlock(bytes, length, rows, first = 0) {
  const out = new Uint32Array(length / 4);
  const literals = (bytes.length - out.length) / 4;
  let base = 0, cursor = 0, n = 0;
  while (base < out.length) {
    const { vertices, indices } = rows[first++];
    for (let lane = 0; lane < 8; lane++) {
      for (let i = 0; i < vertices; i++) {
        const distance = bytes[cursor++];
        const at = base + 8 * i + lane;
        if (distance > i) throw Error('Invalid vertex reference');
        out[at] = distance ? out[at - distance * 8] : word(bytes, out.length, literals, n++);
      }
    }
    base += vertices * 8;
    let previous = 0;
    for (let i = 0; i < indices; i++) {
      const tag = bytes[cursor++];
      previous = tag ? previous + signed(tag - 1) : word(bytes, out.length, literals, n++);
      out[base++] = previous;
    }
  }
  if (n !== literals || cursor !== out.length) throw Error('Invalid fracture block length');
  return out.buffer;
}
