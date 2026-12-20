import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { getEventListeners } from 'node:events';
import { readyWithin, roomAsset, roomDownloads } from '../src/game/apartment-load.js';
import { apartmentImages, linkPrograms, watchGraphics } from '../src/game/apartment-images.js';

function clock(t) {
  const page = new EventTarget();
  page.querySelector = () => null;
  globalThis.document = page;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  t.mock.method(performance, 'now', () => Date.now());
  t.after(() => {
    delete globalThis.document;
    assert.equal(getEventListeners(page, 'visibilitychange').length, 0);
  });
  return (ms, hidden) => {
    if (hidden !== undefined) {
      page.hidden = hidden;
      page.dispatchEvent(new Event('visibilitychange'));
    }
    t.mock.timers.tick(ms);
  };
}

const text = (response) => response.text();

test('a slow body keeps its bytes across a long tab switch and continued progress', async (t) => {
  const advance = clock(t);
  let body;
  const transfer = t.mock.method(globalThis, 'fetch', async (_, { signal }) => new Response(new ReadableStream({
    start(controller) {
      body = controller;
      signal.addEventListener('abort', () => controller.error(signal.reason));
    },
  })));
  const result = roomAsset('room', text);
  await flush();
  advance(14_000);
  advance(180_000, true);
  advance(14_000, false);
  for (const byte of [65, 66, 67]) {
    body.enqueue(Uint8Array.of(byte));
    await flush();
    advance(14_000);
  }
  body.close();
  assert.equal(await result, 'ABC');
  assert.equal(transfer.mock.callCount(), 1);
});

test('a body stalled after headers is discarded and only that asset is fetched again', async (t) => {
  const advance = clock(t);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, { signal, cache }) => {
    requests.push([url, cache]);
    if (requests.length > 1) return new Response('complete');
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Uint8Array.of(65));
        signal.addEventListener('abort', () => controller.error(signal.reason));
      },
    }));
  });
  let bytes = 0;
  const updates = [];
  const result = roomAsset('wood', text, null, (delta, retry) => {
    bytes += delta;
    updates.push([bytes, !!retry]);
  });
  await flush();
  advance(15_001);
  assert.equal(await result, 'complete');
  assert.deepEqual(updates, [[1, false], [0, true], [8, false]]);
  assert.deepEqual(requests, [['wood', 'default'], ['wood', 'reload']]);
});

test('permanent failures do not retry or leave queued downloads running', async (t) => {
  clock(t);
  const batch = new AbortController();
  const transfer = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  await assert.rejects(roomAsset('missing', text, batch.signal), /404/);
  batch.abort();
  await assert.rejects(roomAsset('queued', text, batch.signal), { name: 'AbortError' });
  assert.equal(transfer.mock.callCount(), 1);
});

test('a blocked module import eventually returns control, excluding time in the background', async (t) => {
  const advance = clock(t);
  const pending = readyWithin(new Promise(() => {}));
  advance(180_000, true);
  await flush();
  advance(120_001, false);
  await assert.rejects(pending, /timed out/);
});

test('only the newest graphics context can complete a launch or unlock play', async (t) => {
  const advance = clock(t);
  const canvas = new EventTarget(), draws = [];
  const handles = new Map(), buffers = new Set();
  const renderer = {
    domElement: canvas, getContext: () => ({ isContextLost: () => false }),
    properties: { dispose: () => handles.clear() },
  };
  let locked, failure;
  const pause = { recover(active) { locked = active; }, fail(message) { failure = message; } };
  const start = watchGraphics(renderer, pause, (signal, restoring) => {
    const draw = Promise.withResolvers();
    handles.set('paint', draw);
    buffers.add(draw);
    draws.push({ ...draw, signal, restoring });
    return draw.promise;
  }, () => buffers.clear());
  canvas.dispatchEvent(new Event('webglcontextlost'));
  assert.equal(handles.size + buffers.size, 0);
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  draws[0].resolve();
  await flush();
  assert.ok(draws[0].signal.aborted && locked && !draws[1].restoring);
  draws[1].resolve();
  await start;
  assert.equal(locked, false);
  canvas.dispatchEvent(new Event('webglcontextlost'));
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.ok(draws[2].restoring);
  canvas.dispatchEvent(new Event('webglcontextlost'));
  draws[2].reject(new Error('old context'));
  await flush();
  assert.ok(locked && !failure);
  advance(30_001);
  assert.match(failure, /Exit/);
  assert.equal(getEventListeners(canvas, 'webglcontextrestored').length, 0);
});

test('an unavailable GPU at startup cannot trap the loading screen', async (t) => {
  const advance = clock(t);
  const renderer = {
    domElement: new EventTarget(), getContext: () => ({ isContextLost: () => true }),
    properties: { dispose() {} },
  };
  const start = watchGraphics(renderer, null, () => assert.fail('no context'), () => {});
  advance(30_001);
  await assert.rejects(start, /did not recover/);
});

test('a slow shader can finish but polling an unresponsive one cannot keep the room loading', async (t) => {
  const advance = clock(t);
  const shader = { isReady: () => true, getUniforms: () => advance(70_000) };
  const renderer = {
    domElement: new EventTarget(), getContext: () => ({ isContextLost: () => false }),
    info: { programs: [shader] },
  };
  const launch = () => watchGraphics(renderer, null, async (signal, restoring, progress) => {
    await linkPrograms(renderer, signal, progress);
    advance(70_000);
    signal.throwIfAborted();
  });
  await launch();
  shader.isReady = () => false;
  const stalled = launch();
  advance(65_000);
  await flush();
  advance(55_001);
  await assert.rejects(stalled, /Graphics setup timed out/);
});

test('slow texture uploads remain bounded and can finish again offline', async (t) => {
  const advance = clock(t);
  const textures = new Map(Array.from({ length: 17 }, (_, i) => [i, 'srgb']));
  const images = apartmentImages(textures, (n) => n);
  await images.fetch(async (n) => new Blob([String(n)]));
  let live = 0, peak = 0;
  globalThis.createImageBitmap = async (blob) => {
    peak = Math.max(++live, peak);
    return { id: Number(await blob.text()), close() { live--; } };
  };
  t.after(() => { delete globalThis.createImageBitmap; });
  for (let pass = 0; pass < 2; pass++) {
    const uploaded = new Set();
    const renderer = {
      domElement: new EventTarget(), getContext: () => ({ isContextLost: () => false }),
      initTexture(map) {
        advance(20_000);
        uploaded.add(map.image.id);
      },
    };
    await watchGraphics(renderer, null, (signal, restoring, progress) => images.upload(renderer, signal, progress));
    assert.deepEqual(uploaded, new Set(textures.keys()));
    assert.equal(live, 0);
    assert.ok([...textures.values()].every((map) => map.image === null));
  }
  assert.ok(peak <= 3);
});

test('the download meter advances with chunks before a large file finishes and stops after completion', async (t) => {
  const advance = clock(t);
  const step = {}, bar = {}, detail = {};
  document.querySelector = (q) => q.endsWith('progress') ? bar : q.endsWith('detail') ? detail : step;
  let body, tick, stopped = false;
  t.mock.method(globalThis, 'setInterval', (fn) => { tick = fn; return 123; });
  t.mock.method(globalThis, 'clearInterval', (id) => { stopped = id === 123; });
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) { body = controller; },
  })));
  const meter = roomDownloads(4_000_000, 1, new AbortController().signal);
  meter.preparingGraphics(true);
  const download = meter.download('pack', (response) => response.arrayBuffer());
  body.enqueue(new Uint8Array(1_000_000));
  await flush();
  advance(3000);
  tick();
  assert.equal(bar.value, 0.25);
  assert.match(step.textContent, /preparing graphics.*25%/);
  assert.match(detail.textContent, /1.0 .* 4.0 MB.*9s left/);
  meter.preparingGraphics(false);
  advance(4100);
  tick();
  assert.match(step.textContent, /Downloading apartment.*25%/);
  assert.match(detail.textContent, /Waiting/);
  body.enqueue(new Uint8Array(3_000_000));
  body.close();
  await download;
  meter.stop();
  assert.equal(bar.value, 1);
  assert.ok(stopped);
});

test('a browser with VideoFrame but no working pixel copy can still upload relief maps', async (t) => {
  clock(t);
  let closed = false;
  globalThis.VideoFrame = class {
    async copyTo() { throw new Error('Unsupported pixel format'); }
    close() { closed = true; }
  };
  globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
  t.after(() => { delete globalThis.VideoFrame; delete globalThis.createImageBitmap; });
  document.createElement = () => ({ getContext: () => ({
    drawImage() {}, getImageData: () => ({ data: Uint8Array.of(92, 107, 240, 255) }),
  }) });
  const images = apartmentImages(new Map([['relief', '']]), (name) => name, new Set(['relief']));
  await images.fetch(async () => new Blob());
  const channels = [];
  await images.upload({ initTexture(map) { channels.push(...map.image.data); } }, new AbortController().signal, () => {});
  assert.deepEqual(channels, [92, 107, 240]);
  assert.ok(closed);
});
