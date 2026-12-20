import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { preset, presets, textureSize } from '../src/game/quality.js';
import { contactLighting } from '../src/render/contact.js';
import { apartmentLight } from '../src/render/daylight.js';

test('graphics presets resize all passes while preserving the camera and original High settings', () => {
  const camera = new T.PerspectiveCamera(65, 1.6, 0.022, 4000);
  const projection = camera.projectionMatrix.clone();
  const targets = [];
  const renderer = {
    capabilities: { maxSamples: 2 },
    setRenderTarget: (target) => targets.push(target && [target.width, target.height]),
    render({ material: { uniforms } }) {
      assert.equal(uniforms.focal.value, uniforms.resolution.value.y * 0.5 * projection.elements[5]);
    },
  };
  const initial = preset('High');
  assert.equal(initial.label, 'High');
  assert.deepEqual([initial.width, initial.height, initial.samples], [1600, 1000, 4]);
  const lighting = contactLighting(renderer, camera, initial, true);
  for (const mode of presets) {
    const { width, height } = mode;
    assert.equal(width / height, camera.aspect);
    targets.length = 0;
    lighting.resize(mode);
    assert.deepEqual([lighting.frame.width, lighting.frame.height], [width, height]);
    assert.equal(lighting.frame.samples, Math.min(2, mode.samples));
    lighting.finish(new T.Vector3());
    assert.deepEqual(targets, mode.contacts ? [[width / 8, height / 8], [width / 2, height / 2], null] : [null]);
    assert.ok(camera.projectionMatrix.equals(projection));
  }
});

test('burst smoothing keeps full resolution, uses fresh depth and restores MSAA and scissor bounds', () => {
  const camera = new T.PerspectiveCamera();
  const renderer = {
    capabilities: { maxSamples: 4 },
    setRenderTarget() {},
    setScissor() {},
    setScissorTest() {},
    render({ material: { uniforms } }) {
      assert.equal(uniforms.picture.value, lighting.frame.texture);
      assert.equal(uniforms.zBuffer.value, lighting.frame.depthTexture);
      assert.equal(uniforms.smoothEdges.value, lighting.frame.samples === 0);
    },
  };
  const lighting = contactLighting(renderer, camera, preset('High'), true);
  const full = lighting.frame;
  lighting.crop(800, 1000);
  assert.equal(lighting.selectFrame(true), true);
  const burst = lighting.frame;
  assert.deepEqual([burst.width, burst.height, burst.samples], [1600, 1000, 0]);
  lighting.prepareFrame(false);
  assert.deepEqual(burst.scissor.toArray(), [302, 0, 996, 1000]);
  lighting.finish(new T.Vector3());
  assert.equal(lighting.selectFrame(true), false);
  assert.equal(lighting.selectFrame(false), true);
  assert.equal(lighting.frame, full);
  lighting.crop(1600, 1000);
  lighting.prepareFrame(false);
  assert.equal(full.scissorTest, false);
  lighting.finish(new T.Vector3());
  lighting.selectFrame(true);
  assert.equal(lighting.frame, burst);
  lighting.resize(preset('Ultra High'));
  assert.equal(lighting.selectFrame(true), false);
  assert.equal(lighting.frame.samples, 4);
});

test('switching shadow quality resizes the existing target and restores full resolution', () => {
  const scene = new T.Scene();
  const light = apartmentLight(scene, [-2, 2, -4, 9, 3]);
  const shadow = scene.getObjectByProperty('isDirectionalLight', true).shadow;
  shadow.map = new T.WebGLRenderTarget(4096, 2048);
  assert.equal(light.resizeSun(preset('XLow').shadowWidth), true);
  assert.deepEqual([shadow.map.width, shadow.map.height], [1024, 512]);
  assert.equal(light.resizeSun(preset('High').shadowWidth), true);
  assert.deepEqual([shadow.map.width, shadow.map.height], [4096, 2048]);
  assert.equal(light.resizeSun(preset('Ultra High').shadowWidth), false);
});

test('only the chosen texture tier is requested at launch', () => {
  assert.equal(textureSize('Auto', 4), 512);
  assert.equal(textureSize('Auto', 8), 768);
  assert.equal(textureSize('Auto'), 768);
  assert.equal(textureSize('XLow'), 512);
  assert.equal(textureSize('Low'), 512);
  assert.equal(textureSize('Medium'), 768);
  assert.equal(textureSize('High', 4), null);
  assert.equal(textureSize('Ultra High'), null);
});
