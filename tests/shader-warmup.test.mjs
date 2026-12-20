import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, Texture } from 'three';
import { warmApartment } from '../src/game/shader-warmup.js';
import { studioMaterial } from '../src/render/studio.js';

function fixture() {
  const canvas = new EventTarget(), life = new AbortController(), batch = new AbortController();
  let released = 0, target = null, compiled = 0, draws = 0;
  const renderer = {
    domElement: canvas, capabilities: { maxSamples: 4 }, extensions: { has: () => true },
    getContext: () => ({ isContextLost: () => false }),
    info: { programs: [{ isReady: () => false }] },
    setRenderTarget(next) { target = next; },
    getRenderTarget() { return target; },
    render() { draws++; },
    compile(scene) {
      assert.equal(target.width, 1);
      for (const mesh of scene.children.filter(o => o.isMesh)) {
        compiled++;
        mesh.material.addEventListener('dispose', () => released++);
      }
    },
  };
  const begin = (cold = false) => warmApartment({
    cold,
    renderer, lifetime: life.signal, signal: batch.signal, source: [], colors: [], samples: 4,
    material: studioMaterial, rig: new Group(), light: { prepare() {} },
    textures: new Map([['normal', new Texture()]]), normals: new Set(['normal']),
  });
  return { begin, batch, life, canvas, renderer, counts: () => ({ compiled, released, draws }) };
}

test('first download limits concurrent shader links and cancels queued batches', async () => {
  const { begin, batch, life, renderer, counts } = fixture();
  const pending = begin(true);
  assert.equal(renderer.getRenderTarget(), null);
  const submitted = counts().compiled;
  batch.abort();
  await pending;
  life.abort();
  assert.ok(submitted > 0 && submitted <= 4);
  assert.equal(counts().compiled, submitted);
  assert.equal(counts().draws, 0);
});

test('downloads can complete before a link, retaining programs until real materials own them', async () => {
  const { begin, batch, life, renderer, counts } = fixture();
  const pending = begin();
  assert.ok(counts().compiled > 0);
  assert.equal(renderer.getRenderTarget(), null);
  batch.abort();
  await pending;
  assert.equal(counts().draws, 0);
  assert.equal(counts().released, 0);
  life.abort();
  assert.equal(counts().released, counts().compiled);
});

test('a lost context interrupts early draws and releases the samples once', async () => {
  const { begin, canvas, life, counts } = fixture();
  const pending = begin();
  canvas.dispatchEvent(new Event('webglcontextlost'));
  await pending;
  life.abort();
  assert.equal(counts().released, counts().compiled);
  assert.equal(counts().draws, 0);
});

test('slow downloads allow each program to draw once in both formats without changing the live target', async () => {
  const { begin, life, renderer, counts } = fixture();
  const calls = [];
  renderer.info.programs = [{ isReady: () => true, getUniforms() {} }];
  const gl = {
    isContextLost: () => false,
    fenceSync: () => ({}), flush() {}, clientWaitSync: () => 1, deleteSync() {},
  };
  renderer.getContext = () => gl;
  renderer.render = (scene) => {
    const target = renderer.getRenderTarget();
    calls.push({
      pass: target.isWebGLCubeRenderTarget ? 'probe' : 'eye',
      materials: scene.children.filter(o => o.isMesh && o.visible).map(o => o.material),
    });
  };
  await begin();
  assert.equal(renderer.getRenderTarget(), null);
  assert.ok(calls.every(c => c.materials.length > 0 && c.materials.length <= 4));
  for (const pass of ['probe', 'eye']) {
    const drawn = calls.filter(c => c.pass === pass).flatMap(c => c.materials);
    assert.equal(drawn.length, counts().compiled);
    assert.equal(new Set(drawn).size, 20);
  }
  life.abort();
  assert.equal(counts().released, 20);
});

test('drivers without parallel compile never wait for a synchronous link during downloads', async () => {
  const { begin, life, renderer, counts } = fixture();
  renderer.extensions.has = () => false;
  let queries = 0;
  renderer.info.programs = [{ isReady() { queries++; return true; }, getUniforms() {} }];
  await begin();
  assert.ok(counts().compiled > 0);
  assert.equal(queries, 0);
  assert.equal(counts().draws, 0);
  life.abort();
});
