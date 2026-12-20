// Reorder raw 32-bit words before DEFLATE. Never round a float, normalize
// a vector, or change the order of vertices and triangles.
function planes(out, start, count, i, word) {
  out[start + i] = word;
  out[start + count + i] = word >>> 8;
  out[start + 2 * count + i] = word >>> 16;
  out[start + 3 * count + i] = word >>> 24;
}

function delta(word, previous) {
  const d = (word - previous) | 0;
  return ((d << 1) ^ (d >> 31)) >>> 0;
}

// On drawn surfaces neighbouring coordinates have similar exponents.
// Splitting signed differences into byte planes leaves long runs of zeros.
export function encodeSurface(bytes, { vertices, indices }) {
  const src = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  const out = Buffer.allocUnsafe(bytes.length);
  for (let lane = 0; lane < 9; lane++) {
    const count = lane < 8 ? vertices : indices;
    let previous = 0;
    for (let i = 0; i < count; i++) {
      const word = src[lane < 8 ? lane + 8 * i : 8 * vertices + i];
      planes(out, 4 * lane * vertices, count, i, delta(word, previous));
      previous = word;
    }
  }
  return out;
}

// Fracture surfaces repeat the very same coordinates across hard edges.
// One byte per word: distance to the last equal value in this attribute,
// or a small signed index delta + 1. Zero selects a full 32-bit literal.
export function encodeBlock(bytes, pieces, first) {
  const src = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  const tags = Buffer.alloc(src.length), literals = new Uint32Array(src.length);
  let base = 0, cursor = 0, n = 0;
  const last = new Map();
  while (base < src.length) {
    const { vertices, indices } = pieces[first++];
    for (let lane = 0; lane < 8; lane++) {
      last.clear();
      for (let i = 0; i < vertices; i++) {
        const word = src[base + 8 * i + lane];
        const distance = i - last.get(word);
        if (distance <= 255) tags[cursor] = distance;
        else literals[n++] = word;
        last.set(word, i);
        cursor++;
      }
    }
    base += vertices * 8;
    let previous = 0;
    for (let i = 0; i < indices; i++) {
      const word = src[base++];
      const d = delta(word, previous);
      if (d < 255) tags[cursor] = d + 1;
      else literals[n++] = word;
      previous = word;
      cursor++;
    }
  }
  if (base !== src.length) throw Error('Invalid fracture block boundary');
  const out = Buffer.allocUnsafe(tags.length + n * 4);
  out.set(tags);
  for (let i = 0; i < n; i++) planes(out, tags.length, n, i, literals[i]);
  return out;
}
