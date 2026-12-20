import { applyDelta, packPage, reverseDelta, unpackPage } from './paint-codec.js';
import { cell, pitch, pageBytes, paintCache } from './paint-cache.js';

export { cell, pitch };

const blank = packPage(new Uint8Array(pageBytes));

// The logical page list is append-only between rewinds. A change to an old
// page saves its original bytes once per gesture. New pages undo by truncation.
export function paintPages(send, relocate, copy) {
  const pages = [], tables = [], hot = new Set();
  const cache = paintCache(send, publish, copy);
  let current, scratch, walls = 0;

  function allocate(chart) {
    const page = { id: pages.length, chart, slot: -1, bytes: chart ? blank : new Uint8Array(pageBytes) };
    pages.push(page);
    return page;
  }
  function wall(chart) {
    if (!(walls % 256)) {
      const table = allocate(null);
      table.entries = [];
      tables.push(table);
    }
    const table = tables.at(-1);
    chart.table = table;
    chart.entry = walls++ % 256;
    chart.cells = new Array(16);
    table.entries.push(chart);
    return (table.slot < 0 ? table.id : table.slot) * 256 + chart.entry;
  }
  function wallPage(chart, x, y) {
    const cell = 4 * y + x;
    let page = chart.cells[cell];
    if (!page) {
      page = chart.cells[cell] = allocate(chart);
      page.cell = cell;
    }
    return page;
  }
  // Bind physical addresses in the existing strike texels. Wall charts share
  // one small resident directory; its entries need no second shader lookup.
  function publish({ chart, slot, cell, entries }) {
    if (entries) {
      for (const binding of entries) relocate(binding, slot * 256 + binding.entry);
    } else if (!chart.table) relocate(chart, slot);
    else {
      const table = chart.table, at = (16 * chart.entry + cell) * 4, value = slot + 1;
      table.bytes[at] = value;
      table.bytes[at + 1] = value >> 8;
      table.bytes[at + 2] = value >> 16;
      cache.queue(table);
    }
  }
  function cool(page) {
    hot.delete(page);
    page.bytes = packPage(page.bytes);
  }
  function write(page) {
    const remember = current && page.id < current.length && !current.changed.has(page);
    if (remember) current.changed.set(page, page.bytes);
    if (remember || page.bytes.length !== pageBytes) {
      const raw = new Uint8Array(pageBytes);
      unpackPage(page.bytes, raw);
      page.bytes = raw;
    }
    if (!hot.has(page)) {
      if (hot.size >= 32) cool(hot.values().next().value);
      hot.add(page);
    }
    cache.queue(page);
    return page.bytes;
  }
  function begin() {
    current = { length: pages.length, walls, bytes: 0, changed: new Map() };
    return current;
  }
  function finish() {
    if (!current) return;
    const state = current;
    current = undefined;
    for (const [page, original] of state.changed) {
      let before = original;
      if (original.length !== pageBytes) {
        scratch ??= new Uint8Array(pageBytes);
        unpackPage(original, scratch);
        before = scratch;
      }
      // A long pass can revisit a page already compacted during this gesture.
      const after = page.bytes.length === pageBytes ? page.bytes : new Uint8Array(pageBytes);
      if (after !== page.bytes) unpackPage(page.bytes, after);
      const delta = reverseDelta(before, after);
      if (!delta) state.changed.delete(page);
      else {
        // On a very sparse background the entire old page can be smaller
        // than the list of changes. Share it, never duplicate the backing.
        const full = original.length <= delta.length;
        const data = full ? original : delta;
        state.changed.set(page, { data, full });
        state.bytes += data.byteLength;
      }
    }
    for (const page of hot) cool(page);
  }
  function undo(state) {
    finish();
    while (pages.length > state.length) {
      const page = pages.pop();
      cache.remove(page);
      hot.delete(page);
      if (page.chart?.table) page.chart.cells[page.cell] = undefined;
    }
    walls = state.walls;
    tables.length = Math.ceil(walls / 256);
    if (walls % 256) tables.at(-1).entries.length = walls % 256;
    for (const [page, { data, full }] of state.changed) {
      if (full) page.bytes = data;
      else {
        let raw = page.bytes;
        if (raw.length !== pageBytes) {
          raw = new Uint8Array(pageBytes);
          unpackPage(page.bytes, raw);
        }
        applyDelta(raw, data);
        page.bytes = packPage(raw);
      }
      cache.queue(page);
    }
    if (!pages.length) cache.clear();
  }
  function clear() {
    current = scratch = undefined;
    hot.clear();
    tables.length = walls = pages.length = 0;
    cache.clear();
  }
  return {
    ink: cache.ink, allocate, wall, wallPage, write, begin, finish, undo, clear,
    prepare: (visible, probe) => cache.prepare(pages, visible, probe), restore: cache.restore,
    stats: () => ({ ...cache.stats(), pages: pages.length, rawBytes: pages.length * pageBytes, hot: hot.size }),
    get bytes() { let n = 0; for (const page of pages) n += page.bytes.byteLength; return n; },
    get layers() { return cache.layers; },
  };
}

export const paintLookup = `
ivec3 paintPage(int index){
  int columns=textureSize(sprayPaint,0).x/${pitch};
  int row=index/columns;
  return ivec3((index%columns)*${pitch},(row%columns)*${pitch},row/columns);
}
vec4 readPaint(int index,vec2 uv,bool wall){
  vec4 paint=vec4(0.);
  vec2 pixel=clamp(uv*64.,vec2(.5),vec2(63.5));
  if(wall){
    // Pick the page containing the lower texel of the bilinear footprint.
    vec2 lower=clamp(uv*256.-.5,vec2(0.),vec2(255.));
    ivec2 cell=ivec2(lower)/64;
    int at=(index%256)*16+cell.y*4+cell.x;
    ivec3 address=paintPage(index/256)+ivec3(at%${pitch},at/${pitch},0);
    ivec3 id=ivec3(texelFetch(sprayPaint,address,0).rgb*255.+.5);
    index=id.x+id.y*256+id.z*65536-1;
    pixel=lower-vec2(cell)*64.+.5;
  }
  if(index>=0){
    ivec3 page=paintPage(index);
    vec2 st=(vec2(page.xy)+pixel)/vec2(textureSize(sprayPaint,0).xy);
    paint=textureLod(sprayPaint,vec3(st,float(page.z)),0.);
  }
  return paint;
}
`;
