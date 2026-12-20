// Keep the original lists for object hits and short or heavily overlapping part lists.
// Limit the extra texture to 16 MiB, even if many parts are painted at once.
const MIN_MARKS = 8;
const MAX_TEXELS = 1 << 20;
const MAX_AXIS = 16;
const MAX_CELLS = 256;

function bounds(field, record, boxes, sphere) {
  const box = boxes?.get(record);
  if (box) return box;
  const i = 4 * record, radius = field[i + 3];
  for (let a = 0; a < 3; a++) {
    sphere[a] = field[i + a] - radius;
    sphere[a + 3] = field[i + a] + radius;
  }
  return sphere;
}

function partGrid(field, header, boxes, budget) {
  const count = field[header + 2], sphere = new Array(6);
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  const widths = [0, 0, 0];
  let visible = 0, record = field[header];
  for (let i = 0; i < count; i++, record = field[record * 4 + 8]) {
    const box = bounds(field, record, boxes, sphere);
    if (!box.length) continue;
    visible++;
    for (let a = 0; a < 3; a++) {
      low[a] = Math.min(low[a], box[a]);
      high[a] = Math.max(high[a], box[a + 3]);
      widths[a] += box[a + 3] - box[a];
    }
  }
  if (!visible) return { origin: [0, 0, 0], scale: [1, 1, 1], dims: [1, 1, 1], cells: [null], texels: 3 };

  // Split the longest useful axis first. A flat wall needs no bins through its thickness.
  const dims = [1, 1, 1];
  let volume = 1;
  while (volume < Math.min(MAX_CELLS, visible / 2)) {
    let axis = -1, longest = 0;
    for (let a = 0; a < 3; a++) {
      const side = (high[a] - low[a]) / dims[a];
      if (dims[a] < MAX_AXIS && side > longest && side > 1.5 * widths[a] / visible) {
        axis = a;
        longest = side;
      }
    }
    if (axis < 0) break;
    dims[axis] *= 2;
    volume *= 2;
  }

  // Scatter using the very same float32 transform that the shader reads. Pad both
  // the outer extent and individual records so a rounded cell boundary cannot cut a mark.
  const origin = [], scale = [], pad = [];
  for (let a = 0; a < 3; a++) {
    pad[a] = 2e-6 * Math.max(1, Math.abs(low[a]), Math.abs(high[a]));
    origin[a] = Math.fround(low[a] - 2 * pad[a]);
    scale[a] = Math.fround(dims[a] / (high[a] + 2 * pad[a] - origin[a]));
  }
  const cells = new Array(volume);
  // Two cells per directory texel; each list begins on a fresh texel for quad reads.
  let texels = 2 + Math.ceil(volume / 2), references = 0;
  // A fold can straddle many thin cells yet save almost the entire per-pixel
  // walk. Judge the average list length, not a fixed fan-out per stroke.
  // The global texel budget below still bounds the allocation.
  const limit = count * volume * 0.6;
  record = field[header];
  for (let i = 0; i < count; i++, record = field[record * 4 + 8]) {
    const box = bounds(field, record, boxes, sphere);
    if (!box.length) continue;
    for (let a = 0; a < 3; a++) {
      low[a] = Math.max(0, Math.floor((box[a] - pad[a] - origin[a]) * scale[a]));
      high[a] = Math.min(dims[a] - 1, Math.floor((box[a + 3] + pad[a] - origin[a]) * scale[a]));
    }
    references += (high[0] - low[0] + 1) * (high[1] - low[1] + 1) * (high[2] - low[2] + 1);
    if (references > limit) return null;
    for (let z = low[2]; z <= high[2]; z++) {
      for (let y = low[1]; y <= high[1]; y++) {
        const row = dims[0] * (y + dims[1] * z);
        for (let x = low[0]; x <= high[0]; x++) {
          const list = cells[row + x] ??= [];
          if (list.length % 4 === 0 && ++texels > budget) return null;
          list.push(record);
        }
      }
    }
  }
  return { origin, scale, dims, cells, texels };
}

export function buildGrid(field, slots, start, boxes) {
  const grids = [];
  // Every pointer (including the last packed texel) must be exact in RGBA32F.
  const budget = Math.min(MAX_TEXELS, 2 ** 24 - start);
  let size = 0;
  for (let slot = 1; slot < slots; slot++) {
    const h = slot * 4;
    field[h + 3] = 0;
    if (field[h + 2] < MIN_MARKS || budget - size < 3) continue;
    const grid = partGrid(field, h, boxes, budget - size);
    if (!grid) continue;
    field[h + 3] = start + size;
    size += grid.texels;
    grids.push(grid);
  }

  const data = new Float32Array(size * 4);
  let cursor = 0;
  for (const { origin, scale, dims, cells } of grids) {
    data.set(origin, 4 * cursor);
    data[4 * cursor + 3] = dims[0] + 32 * dims[1];
    data.set(scale, 4 * cursor + 4);
    data[4 * cursor + 7] = dims[2];
    const directory = 4 * (cursor + 2);
    cursor += 2 + Math.ceil(cells.length / 2);
    for (let i = 0; i < cells.length; i++) {
      const list = cells[i];
      if (!list) continue;
      data[directory + i * 2] = start + cursor;
      data[directory + i * 2 + 1] = list.length;
      data.set(list, cursor * 4);
      cursor += Math.ceil(list.length / 4);
    }
  }
  return { data, count: grids.length };
}

export const gridShader = `
ivec2 strikeRange(int base,vec3 point){
  vec4 origin=strikeTexel(base),scale=strikeTexel(base+1);
  ivec3 dims=ivec3(int(origin.w)%32,int(origin.w)/32,int(scale.w));
  vec3 q=(point-origin.xyz)*scale.xyz;
  if(any(lessThan(q,vec3(0.)))||any(greaterThanEqual(q,vec3(dims))))return ivec2(0);
  ivec3 cell=ivec3(q);
  int index=cell.x+dims.x*(cell.y+dims.y*cell.z);
  vec4 pair=strikeTexel(base+2+index/2);
  return ivec2(index%2==0?pair.xy:pair.zw);
}
`;

export const gridLoop = `  int strikeLane=slot/textureSize(localHits,0).x;
  int gridBase=strikeLane==0?int(header.w):0;
  ivec2 strikeList=ivec2(header.xz);
  if(gridBase!=0)strikeList=strikeRange(gridBase,restPoint);
  int next=strikeList.x;
  vec4 records=vec4(0.);
  for(int remaining=strikeList.y;remaining>0;remaining--){
    int record=next;
    if(gridBase!=0){
      int j=strikeList.y-remaining;
      if(j%4==0)records=strikeTexel(strikeList.x+j/4);
      record=int(records[j%4]);
    }
    vec4 mark=strikeTexel(record);
    vec4 links=strikeTexel(record+2);
    if(gridBase==0)next=int(links[strikeLane]);`;
