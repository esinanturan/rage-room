import test from 'node:test';
import assert from 'node:assert/strict';
import { Group, MeshStandardMaterial, ShaderLib } from 'three';
import { apartmentLight } from '../src/render/daylight.js';
import { studioMaterial } from '../src/render/studio.js';
import { weaveShader } from '../src/textiles/weave.js';
import { fractureShader } from '../src/materials/surfaces.js';

function compile(...flags) {
  const source = new MeshStandardMaterial();
  source.defines.APARTMENT = 1;
  for (const flag of flags) source.defines[flag] = 1;
  const material = studioMaterial(source, {}, weaveShader + fractureShader);
  const shader = { ...ShaderLib.standard, uniforms: {} };
  material.onBeforeCompile(shader);
  for (const flag of flags) assert.equal(source.defines[flag], 1);
  return { key: [material.customProgramCacheKey(), material.defines], ...shader };
}

test('apartment D3D shaders use fixed sun taps and single-exit paint and core helpers', () => {
  const shader = compile('SOFT_WEAVE');
  apartmentLight(new Group(), [-2, 2, -4, 9, 3]).shade(shader);
  const source = shader.fragmentShader;
  assert.match(source, /textureLod\(directionalShadowMap\[0\],/);
  assert.doesNotMatch(source, /dayShadow\(sampler|texture2DCompare\(directionalShadowMap/);
  for (const name of ['readPaint', 'coreFace']) {
    const first = source.indexOf(' ' + name + '(');
    assert.ok(first >= 0);
    const body = source.slice(first, source.indexOf('\n}', first));
    assert.equal(body.match(/\breturn\b/g)?.length, 1, name);
  }
});

test('studio shaders reuse a layout while keeping distinct finish values per draw', () => {
  const groups = [
    ['PLANTER', 'TERRAZZO', 'CELADON'],
    ['POTTING_SOIL', 'BARK', 'CAST_IRON', 'TURNED_RING'],
    ['PLY_EDGE', 'FIRED_GLAZE', 'SOLDER_MASK', 'OFFSET_INK'],
    ['WATER_SCALE', 'RUBBED_PULL'],
  ];
  for (const flags of groups) {
    const first = compile(flags[0]);
    for (const flag of flags) {
      const other = compile(flag);
      assert.deepEqual(first.key, other.key);
      assert.equal(first.fragmentShader, other.fragmentShader);
      assert.equal(other.uniforms['use_' + flag].value, true);
      assert.equal(first.uniforms['use_' + flag].value, flags[0] === flag);
    }
  }
  assert.notDeepEqual(compile('WALL_MIRROR').key, compile('CELADON').key);
  assert.notDeepEqual(compile('CLEAR_GLASS').key, compile().key);
});

test('textiles share a program across folds, terry loops and different fillings', () => {
  const rug = compile('SOFT_WEAVE', 'LOOP_PILE', 'RUG_PILE');
  const duvet = compile('SOFT_WEAVE', 'QUILT_GRID', 'DOWN_FILL');
  const sheet = compile('SOFT_WEAVE', 'THIN_WEAVE');
  assert.deepEqual(rug.key, duvet.key);
  assert.deepEqual(sheet.key, rug.key);
  assert.equal(rug.uniforms.use_LOOP_PILE.value, true);
  assert.equal(duvet.uniforms.use_QUILT_GRID.value, true);
  assert.equal(sheet.uniforms.use_DOWN_FILL.value, false);
  assert.notDeepEqual(sheet.key, compile().key);
});
