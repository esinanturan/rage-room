import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { preset, presets } from '../src/game/quality.js';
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
