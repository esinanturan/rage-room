// Free4Talk routes JSON, so split the compressed bytes before base64 encoding.
// Bound both the wire size and inflated output before parsing an owner's data.
const chunk = 4500, maxParts = 128, maxBytes = 4 * 1024 * 1024;

export async function encodeRoom(state) {
  const data = new TextEncoder().encode(JSON.stringify(state));
  if (data.length > maxBytes) throw Error('Large room');
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  if (bytes.length > chunk * maxParts) throw Error('Large transfer');
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunk)
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + chunk))));
  return parts;
}

export function validPart({ i, n, data }) {
  return Number.isInteger(n) && n > 0 && n <= maxParts && Number.isInteger(i) && i >= 0 && i < n &&
    typeof data === 'string' && data.length > 0 && data.length <= chunk * 4 / 3;
}

export async function decodeRoom(parts) {
  const stream = new Blob(parts.map(s => Uint8Array.from(atob(s), c => c.charCodeAt(0))))
    .stream().pipeThrough(new DecompressionStream('gzip'));
  let size = 0;
  const data = [];
  for await (const block of stream) {
    if ((size += block.length) > maxBytes) throw Error('Large room');
    data.push(block);
  }
  return JSON.parse(await new Blob(data).text());
}
