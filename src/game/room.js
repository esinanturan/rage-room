import * as T from 'three';
import { yieldToBrowser } from './apartment-load.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { closeRoom, rearPlane } from '../render/envelope.js';
import { surfaceShader, fractureShader, surfaceNormal } from '../materials/surfaces.js';
import { glassReflection, glassUniforms } from '../physics/fragments.js';
import { createFray } from '../textiles/fray.js';
import { createDents } from '../physics/metal.js';
import { createPlaster } from '../physics/plaster.js';
import { chipMortar, resetMortar } from '../physics/floor.js';
import { createFurnishings } from '../physics/furnishings.js';
import { createDevices } from '../devices/devices.js';
import { createBrittleDetails } from '../physics/brittle.js';
import { createSplinters } from '../physics/splinters.js';
import { createTextiles } from '../textiles/textiles.js';
import { weaveShader } from '../textiles/weave.js';
import { bindInstrument } from '../physics/instruments.js';
import { keybed, keyTexture } from '../render/keyboard.js';
import { isAssembly, isAcrylic, isDown, lightSources, powered } from '../physics/joints.js';
import { edgeFill } from '../render/reveal.js';
import { scanNormals } from '../render/scan-normals.js';
import { finishBatches } from '../render/finish-batches.js';
import { isIdentity } from '../render/surface-bounds.js';
import { resealBrick, surfaceChannel } from './packed-geometry.js';

// Photo ID, surface class, piece ID and optical depth in depthStep units. A release removes its own
// pixels from the plate, not a screen-space rectangle around the collision.
const common = `
uniform sampler2D photograph, emptyRoom, skinAtlas, scars, activity, registration;
uniform float roomPower, lens, photoMode, depthStep;
uniform vec3 flash;
const vec2 resolution = vec2(1600.,1000.);
vec4 skin(vec2 uv){return floor(texture2D(skinAtlas,uv)*255.+.5);}
vec4 stateOf(float number){return texelFetch(activity,ivec2(int(number+.5),0),0);}
bool printBehind(float state){return state>.7&&state<.8;}
vec3 expose(vec3 color){return color*mix(vec3(.245,.316,.423),vec3(1.),roomPower);}`;

// Ray-box projection keeps a photographed window still in the room as the eye moves.
// Outside the photographed cone, use only broad irradiance, not a second sharp window.
const roomProbe = `
  uniform mat4 probeView;
  uniform vec3 roomMin,roomMax;
  vec3 probe(vec3 p,vec3 d,float lod){
    vec3 wall=mix(roomMin,roomMax,step(vec3(0.),d));
    vec3 t=abs(wall-clamp(p,roomMin,roomMax))/max(abs(d),vec3(.00001));
    vec3 at=(probeView*vec4(p+d*min(t.x,min(t.y,t.z)),1.)).xyz;
    vec2 uv=.5+at.xy*lens/(max(.01,-at.z)*resolution);
    vec2 edge=min(uv,1.-uv);
    float known=smoothstep(.0,.10,min(edge.x,edge.y))*step(.1,-at.z);
    vec3 ambient=textureLod(emptyRoom,.5+(mat3(probeView)*d).xy*.43,lod+2.4).rgb;
    vec3 reflection=textureLod(emptyRoom,clamp(uv,.0,1.),lod).rgb;
    return mix(ambient*.58,reflection,known)*(.24+.76*roomPower);
  }`;

// Estimate the broad key from the upper, unoccluded part of the photograph. A small bright
// source can shift the shadows; a single white object cannot colour the whole room.
function daylight(sun, lights, pose, photo, atlas) {
  const shadow = new T.Vector2(0.15, -0.11);
  if (!sun || !photo.image) return shadow;
  const tile = document.createElement('canvas');
  tile.width = 64;
  tile.height = 40;
  const c = tile.getContext('2d');
  c.drawImage(photo.image, 0, 0, 64, 40);
  const pixels = c.getImageData(0, 0, 64, 24).data;
  let x = 0,
    y = 0,
    r = 0,
    g = 0,
    b = 0,
    total = 0,
    hot = 0,
    windowX = 0;
  for (let i = 0; i < 64 * 24; i++) {
    const u = i % 64,
      v = Math.floor(i / 64);
    if (atlas[4 * ((25 * v + 12) * 1600 + 25 * u + 12)]) continue;
    const red = pixels[4 * i] / 255,
      green = pixels[4 * i + 1] / 255,
      blue = pixels[4 * i + 2] / 255;
    const value = red * 0.21 + green * 0.72 + blue * 0.07;
    const weight = Math.max(0, value - 0.48) ** 3,
      peak = Math.max(0, value - 0.74) ** 3;
    windowX += (u - 31.5) * peak;
    hot += peak;
    total += weight;
    x += (u - 31.5) * weight;
    y += (v + 0.5) * weight;
    r += red * weight;
    g += green * weight;
    b += blue * weight;
  }
  const dir = sun.position.clone().sub(sun.target.position),
    distance = dir.length();
  if (total > 0) {
    const weight = Math.min(0.87, total / (total + 1.5));
    // A white wall occupies many pixels but usually isn't the source. Prefer
    // the small window highlight only if several unoccluded samples agree.
    const side = T.MathUtils.lerp(x / total, windowX / Math.max(hot, 0.001), hot / (hot + 0.09));
    const key = new T.Vector3(
      side / 21,
      1.54 - y / total / 20,
      -0.57 + Math.abs(side) * 0.024,
    ).transformDirection(pose);
    dir.normalize().lerp(key, weight).normalize();
    sun.position.copy(sun.target.position).addScaledVector(dir, distance);
    const peak = Math.max(r, g, b);
    sun.color.lerp(new T.Color(r / peak, g / peak, b / peak), weight * 0.47);
  }
  for (const l of lights.children) {
    if (l.isHemisphereLight) l.intensity *= 0.84;
    if (l.isDirectionalLight) l.intensity *= l === sun ? 1.17 : 0.83;
  }
  return shadow.set(-dir.x / dir.y, -dir.z / dir.y);
}

function plateMaterial(
  shared,
  surfaces,
  id = 0,
  bounds = new T.Vector4(0, 0, 1, 1),
  projection = new T.Vector4(0, 0, 1, 0),
  support = -1,
) {
  return new T.ShaderMaterial({
    uniforms: {
      ...shared,
      layerId: { value: id },
      underId: { value: support },
      crop: { value: bounds },
      shift: { value: projection },
    },
    vertexShader: `varying vec2 screen;
      uniform vec4 crop,shift;
      void main(){
        screen=mix(crop.xy,crop.zw,vec2(uv.x,1.-uv.y));
        vec2 placed=screen*shift.z+shift.xy;
        gl_Position=vec4((placed-.5)*vec2(2.,-2.),0.,1.);
      }`,
    fragmentShader: `${common}${surfaces}
      varying vec2 screen;
      uniform float layerId,underId;
      uniform vec4 shift;
      void main(){
        vec4 px=skin(screen);
        if(layerId>.5&&px.r!=layerId)discard;
        float state=stateOf(px.b).r;
        bool missing=layerId<.5&&state>.1;
        vec2 coord=vec2(screen.x,1.-screen.y);
        vec3 original=texture2D(photograph,coord).rgb;
        vec3 clearPlate=texture2D(emptyRoom,coord).rgb;
        float depth=30.,height=0.,wear=0.;vec3 color=original;
        if(px.r>.5){
          if(missing&&printBehind(state)){
            // A fallen pane reveals the same print, minus its reflection.
            color=original*.94;depth=max(.1,px.a*depthStep+.012);
          }else if(missing)color=clearPlate;
          else{
            color=marked(original,screen,px,normalize(vec3(screen-.5,1.)),height,wear);
            depth=max(.1,px.a*depthStep+shift.w);
            if(layerId>.5){
              // Depth was estimated separately for each object. A thin item can measure
              // farther away than its own tabletop. Keep the known contact order.
              vec4 under=skin(vec2(gl_FragCoord.x/1600.,1.-gl_FragCoord.y/1000.));
              if(under.r==underId||under.r==layerId)
                depth=min(depth,max(.1,under.a*depthStep*(under.r==layerId?.9:.99)));
            }
            if(stateOf(px.r).b>.5)color*=.19+.81*roomPower;
          }
        }else{
          // The nearest furniture owns its baked contact shadow, not the bare floor.
          vec4 owner=stateOf(px.a);
          float fade=mod(floor(owner.b*255./4.+.01),2.)>.5?0.:owner.g;
          color=mix(original,clearPlate,fade);
        }
        vec2 slope=vec2(dFdx(height),dFdy(height));
        color*=clamp(1.+wear*dot(slope,vec2(.71,-.91)),.41,1.59);
        vec2 offset=(screen*shift.z+shift.xy-flash.xy)*vec2(1.6,1.);
        float halo=flash.z*exp(-dot(offset,offset)*93.);
        gl_FragColor=vec4(expose(color)+vec3(.69,.82,1.)*halo*(.19+color),1.);
        gl_FragDepth=clamp(30./(30.-.022)*(1.-.022/depth),0.,1.);
        #include <colorspace_fragment>
      }`,
  });
}

// Build a small masked mip pyramid. Dividing by coverage averages only the photographed
// desktop, not the removed prop, its contact shadow or the wall on the other side.
function deskSamples(photo, atlas, desk, item, x, y, w, h, rect) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(photo.image, -x, -y, 1600, 1000);
  const { data } = ctx.getImageData(0, 0, w, h);
  const at = (u, v) => atlas[((y + v) * 1600 + x + u) * 4];
  const distance = new Uint8Array(w * h).fill(255);
  for (let i = 0; i < distance.length; i++) {
    const u = i % w,
      v = (i - u) / w;
    if (at(u, v) === item) distance[i] = 0;
    else distance[i] = Math.min(255, u ? distance[i - 1] + 1 : 255, v ? distance[i - w] + 1 : 255);
  }
  for (let i = distance.length - 1; i >= 0; i--) {
    distance[i] = Math.min(
      distance[i],
      i % w < w - 1 ? distance[i + 1] + 1 : 255,
      i + w < distance.length ? distance[i + w] + 1 : 255,
    );
  }
  const [left, top, right, bottom] = rect;
  const edge = edgeFill(data, distance, w, at, desk, left - x, top - y, right - x, bottom - y);
  if (!edge) {
    let count = 0;
    for (let i = 0; i < distance.length; i++) {
      if (distance[i] < 8 || at(i % w, Math.floor(i / w)) !== desk) data.fill(0, i * 4, i * 4 + 4);
      else count++;
    }
    if (count < 64) return;
  }
  const map = new T.DataTexture(edge ?? new Uint8Array(data.buffer), w, h);
  map.colorSpace = T.SRGBColorSpace;
  if (!edge) {
    map.generateMipmaps = true;
    map.minFilter = T.LinearMipmapLinearFilter;
    map.magFilter = T.LinearFilter;
  }
  map.needsUpdate = true;
  return { map, layered: !!edge };
}

function tabletopPatch(plate, shared, atlas, id, parent, rect) {
  const [left, top, right, bottom] = rect;
  const x = Math.max(0, left - 48),
    y = Math.max(0, top - 48);
  const w = Math.min(right + 48, 1600) - x,
    h = Math.min(bottom + 48, 1000) - y;
  const bounds = new T.Vector4(x / 1600, y / 1000, w / 1600, h / 1000);
  const samples = deskSamples(shared.photograph.value, atlas, parent, id, x, y, w, h, rect);
  if (!samples) return;
  const material = new T.ShaderMaterial({
    depthWrite: false,
    depthTest: false,
    defines: samples.layered ? { LAYERED: 1 } : {},
    uniforms: {
      ...shared,
      bounds: { value: bounds },
      item: { value: id },
      desk: { value: parent },
      samples: { value: samples.map },
    },
    vertexShader: `uniform vec4 bounds;
      void main(){
        vec2 screen=bounds.xy+bounds.zw*vec2(uv.x,1.-uv.y);
        gl_Position=vec4((screen-.5)*vec2(2.,-2.),0.,1.);
      }`,
    fragmentShader: `${common}
      uniform float item,desk;
      uniform vec4 bounds;
      uniform sampler2D samples;
      void main(){
        vec2 uv=vec2(gl_FragCoord.x/1600.,1.-gl_FragCoord.y/1000.);
        vec2 local=(uv-bounds.xy)/bounds.zw;
        vec4 px=skin(uv);
        vec3 base=texture2D(photograph,vec2(uv.x,1.-uv.y)).rgb;
        #ifdef LAYERED
        vec4 fill=texture2D(samples,local);
        if(fill.a<.001)discard;
        if(px.r==item){
          if(stateOf(px.b).r<.1)discard;
        }else if(px.r>0.&&(px.r!=desk||stateOf(px.b).r>.1||texture2D(scars,uv).a>0.))discard;
        gl_FragColor=vec4(expose(mix(base,fill.rgb,fill.a)),1.);
        #else
        float blend=1.;
        if(px.r==0.){
          // A one-pixel seam between two masks belongs to the contact, not to the wall.
          if(px.a!=item&&px.a!=desk)discard;
          vec2 stepUV=1./resolution;
          if(skin(uv+vec2(stepUV.x,0.)).r!=item&&skin(uv-vec2(stepUV.x,0.)).r!=item&&
             skin(uv+vec2(0.,stepUV.y)).r!=item&&skin(uv-vec2(0.,stepUV.y)).r!=item)discard;
        }else if(px.r==desk){
          if(textureLod(samples,local,0.).a>.5||stateOf(px.b).r>.1||texture2D(scars,uv).a>.0)discard;
          blend=1.-smoothstep(.01,.85,textureLod(samples,local,2.).a);
          if(blend<=.0)discard;
        }else if(px.r!=item||stateOf(px.b).r<.1)discard;
        vec4 near=textureLod(samples,local,4.);
        vec4 wide=textureLod(samples,local,5.5);
        vec4 fill=near+.32*wide;
        if(fill.a<.001)discard;
        vec2 nearby=local+vec2(-7.,36.)/(bounds.zw*resolution);
        vec4 detail=textureLod(samples,nearby,0.),broad=textureLod(samples,nearby,2.);
        vec3 grain=min(detail.a,broad.a)>.99?clamp(detail.rgb-broad.rgb,-.024,.024):vec3(0.);
        gl_FragColor=vec4(expose(mix(base,fill.rgb/fill.a+grain*.65,blend)),1.);
        #endif
        #include <colorspace_fragment>
      }`,
  });
  const patch = new T.Mesh(plate.geometry, material);
  patch.frustumCulled = false;
  patch.renderOrder = -99;
  patch.visible = false;
  plate.add(patch);
  return patch;
}

// Store permanent compression separately from the scan: texture projection and subsequent
// picks stay in rest coordinates. Rebuild the same field on undo, including the unsplit scan.
function compressPadding(geometry, fit, hit, slot) {
  const pos = geometry.attributes.position;
  let shift = geometry.attributes.compression;
  if (!shift) {
    shift = new T.BufferAttribute(new Float32Array(pos.count * 3), 3).setUsage(T.DynamicDrawUsage);
    geometry.setAttribute('compression', shift);
  }
  // The seat may already be somewhere else when history is replayed.
  if (!hit[slot]) {
    const inverse = fit.clone().invert();
    hit[slot] = {
      origin: hit.point.clone().applyMatrix4(inverse),
      dir: hit.inward.clone().transformDirection(inverse),
    };
  }
  const { origin, dir } = hit[slot];
  const radius = 0.125 + 0.032 * Math.min(3, hit.stage),
    depth = 0.018 + 0.009 * Math.min(3, hit.stage);
  const v = new T.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const d = v.fromBufferAttribute(pos, i).distanceToSquared(origin) / (radius * radius);
    if (d >= 1) continue;
    v.fromBufferAttribute(shift, i)
      .addScaledVector(dir, depth * (1 - d) ** 2)
      .clampLength(0, 0.072);
    shift.setXYZ(i, v.x, v.y, v.z);
  }
  shift.needsUpdate = true;
  return shift;
}

// The concealed baffle is not in the photo. Its plane is the broad vertical cut on the
// back of the removable cloth, not the front of the object's axis-aligned bounding box.
const noBaffle = new T.Vector4(0, 0, 0, 0);
function speakerFrame(geometry) {
  const { position, outside } = geometry.attributes,
    indices = geometry.index.array;
  const a = new T.Vector3(),
    b = new T.Vector3(),
    c = new T.Vector3(),
    front = new T.Vector3();
  let biggest = 0,
    offset = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const j = indices[i],
      k = indices[i + 1],
      l = indices[i + 2];
    if (outside.getX(j) || outside.getX(k) || outside.getX(l)) continue;
    a.fromBufferAttribute(position, j);
    b.fromBufferAttribute(position, k).sub(a);
    c.fromBufferAttribute(position, l).sub(a).cross(b);
    const area = c.lengthSq();
    if (area <= biggest || c.y * c.y > 0.0025 * area) continue;
    biggest = area;
    front.set(c.x, 0, c.z).normalize();
    offset = front.dot(a);
  }
  if (!biggest) return;
  const across = new T.Vector3(front.z, 0, -front.x);
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity;
  for (let i = 0; i < indices.length; i += 3) {
    const j = indices[i],
      k = indices[i + 1],
      l = indices[i + 2];
    if (outside.getX(j) || outside.getX(k) || outside.getX(l)) continue;
    a.fromBufferAttribute(position, j);
    b.fromBufferAttribute(position, k);
    c.fromBufferAttribute(position, l);
    if (
      Math.max(
        Math.abs(front.dot(a) - offset),
        Math.abs(front.dot(b) - offset),
        Math.abs(front.dot(c) - offset),
      ) > 0.0004
    )
      continue;
    const u = across.dot(a),
      v = across.dot(b),
      w = across.dot(c);
    x0 = Math.min(x0, u, v, w);
    x1 = Math.max(x1, u, v, w);
    y0 = Math.min(y0, a.y, b.y, c.y);
    y1 = Math.max(y1, a.y, b.y, c.y);
  }
  if (Math.min(x1 - x0, y1 - y0) < 0.055) return;
  return {
    plane: new T.Vector4(front.x, front.z, offset, 1),
    bounds: new T.Vector4((x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2),
  };
}

// Derive a single coordinate frame across all key blocks before any can move.
// The pattern stays in bind space on detached pieces, including the two end blocks.
function pianoFrame(batch) {
  const first = batch[0].center,
    last = batch.at(-1).center;
  const axis = new T.Vector2(last.x - first.x, last.z - first.z);
  if (axis.length() < 0.35) return;
  axis.normalize();
  let left = Infinity,
    right = -Infinity,
    back = Infinity,
    front = -Infinity;
  for (const p of batch) {
    const { position } = p.mesh.geometry.attributes;
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i),
        z = position.getZ(i),
        u = x * axis.x + z * axis.y,
        v = z * axis.x - x * axis.y;
      left = Math.min(left, u);
      right = Math.max(right, u);
      back = Math.min(back, v);
      front = Math.max(front, v);
    }
  }
  if (front - back < 0.025) return;
  const count = [22, 29, 36, 45, 52].reduce((a, b) =>
    Math.abs(0.0235 * b - (right - left)) < Math.abs(0.0235 * a - (right - left)) ? b : a,
  );
  return {
    span: new T.Vector4(axis.x, axis.y, left, count / (right - left)),
    depth: new T.Vector4(back, 1 / (front - back), count, 0),
  };
}

// The black keys sit above the deck. One draw per instrument, with each key
// attached to the same breakable block as the white keys underneath.
function raisedKeys(actors, batch, { span, depth }) {
  const width = 1 / span.w,
    run = 1 / depth.y;
  if (run < 0.065) return;
  const geometry = new RoundedBoxGeometry(0.52 * width, 0.023, Math.min(0.12, 0.53 * run), 1, 0.0018);
  const mesh = new T.InstancedMesh(
    geometry,
    new T.MeshStandardMaterial({ color: 0x181718, roughness: 0.29 }),
    depth.z,
  );
  mesh.frustumCulled = false;
  mesh.castShadow = mesh.receiveShadow = true;
  const keys = [],
    matrix = new T.Matrix4();
  for (let i = 1; i < depth.z; i++) {
    const pitch = (i + (depth.z > 50 ? 0 : 2)) % 7;
    if (pitch === 2 || pitch === 5) continue;
    const u = span.z + i * width,
      v = depth.x + 0.36 * run;
    const part = batch[Math.floor((i * batch.length) / depth.z)];
    const rest = new T.Matrix4().makeRotationY(-Math.atan2(span.y, span.x));
    rest.setPosition(span.x * u - span.y * v, part.box.max.y + 0.001, span.y * u + span.x * v);
    keys.push({ part, rest, joint: i });
  }
  actors.add(mesh);
  let atRest = false;
  const instances = [];
  function draw(photo) {
    const still = keys.every(({ part }) => !part.moved && !part.loose);
    mesh.visible = !photo || !still;
    if (!mesh.visible || (still && atRest)) return;
    atRest = still;
    mesh.count = 0;
    for (const key of keys) {
      const { part, rest } = key;
      if (part.shards || (photo && !part.loose && !part.moved)) continue;
      instances[mesh.count] = key;
      mesh.setMatrixAt(mesh.count++, matrix.multiplyMatrices(part.mesh.matrix, rest));
    }
    mesh.boundingSphere = null;
    mesh.instanceMatrix.needsUpdate = true;
  }
  draw(false);
  return { draw, mesh, instances };
}

// Geometry vertices, not the camera, carry the bind pose. A crack therefore stays on a rotating shard.
function scannedMaterial(original, shared, id, source, { profile, field, enhanced }, surfaces, glass) {
  const mat = glass
    ? new T.MeshStandardMaterial({
        transparent: true,
        depthWrite: false,
        side: T.DoubleSide,
        flatShading: true,
        roughness: 0.14,
        forceSinglePass: true,
      })
    : original.clone();
  if (!glass) {
    mat.roughness = 0.8;
    mat.metalness = 0.02;
    mat.flatShading = false;
  }
  const soft = profile === 'chair' || profile === 'sofa' || profile === 'pillow' || profile === 'bed';
  if (soft) mat.defaultAttributeValues = { compression: [0, 0, 0] };
  mat.onBeforeCompile = (s) => {
    if (glass) Object.assign(s.uniforms, glass);
    Object.assign(s.uniforms, shared, {
      objectId: { value: id },
      bindCamera: { value: source },
      intactCode: { value: mat.userData.intactCode ?? 0 },
      clothHeight: { value: mat.userData.clothHeight ?? 0 },
      printPart: { value: mat.userData.printPart ?? -1 },
      spines: { value: mat.userData.spines ?? noBaffle },
      spineCenter: { value: mat.userData.spineCenter ?? 0 },
      keySpan: { value: mat.userData.piano?.span ?? noBaffle },
      keyDepth: { value: mat.userData.piano?.depth ?? noBaffle },
      bafflePlane: { value: mat.userData.speaker?.plane ?? noBaffle },
      baffleBounds: { value: mat.userData.speaker?.bounds ?? noBaffle },
      warpField: { value: field },
      isCabinet: { value: profile === 'cabinet' },
      isDesk: { value: profile === 'table' },
      detailModel: { value: !!enhanced },
      isBed: { value: profile === 'bed' },
      isScreen: { value: profile === 'tv' || profile === 'monitor' },
      isShelf: { value: profile === 'shelf' },
      isLamp: { value: profile === 'lamp' },
    });
    s.vertexShader = `attribute float outside, partId;uniform mat4 bindCamera;
      ${soft ? 'attribute vec3 compression;uniform float photoMode;' : ''}
      varying vec3 inPhoto,restPoint;varying float exterior,partNumber,facingSource;
      ${s.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        restPoint=position;inPhoto=(bindCamera*vec4(position,1.)).xyz;exterior=outside;partNumber=partId;
        facingSource=dot(normalize(mat3(bindCamera)*normal),normalize(-inPhoto));
        ${soft ? 'transformed+=compression*(1.-photoMode);' : ''}`,
      )}`;
    s.fragmentShader = `${common}${surfaces}${fractureShader}${roomProbe}
      ${glass ? glassUniforms : ''}
      const bool isShard=${!!glass};
      varying vec3 inPhoto;varying float exterior,partNumber,facingSource;uniform float objectId,warpField,intactCode;
      uniform bool isScreen,isShelf,isLamp,isCabinet,isDesk,isBed,detailModel;
      uniform float clothHeight,printPart;
      uniform mat4 bindCamera;
      uniform vec4 keySpan,keyDepth,spines;
      uniform float spineCenter;
      vec3 keyFinish(vec3 color){
        float u=(dot(restPoint.xz,keySpan.xy)-keySpan.z)*keySpan.w;
        float v=(dot(restPoint.xz,vec2(-keySpan.y,keySpan.x))-keyDepth.x)*keyDepth.y;
        float edge=abs(fract(u+.5)-.5),aa=clamp(.52*fwidth(u),.009,.24);
        float groove=1.-smoothstep(.016-aa,.038+aa,edge);
        float ridge=1.-smoothstep(.02,.11+aa,edge);
        float joint=floor(u+.5),pitch=mod(joint+(keyDepth.z>50.?0.:2.),7.);
        float accidental=(pitch==2.||pitch==5.||joint<1.||joint>=keyDepth.z)?0.:1.;
        float black=accidental*(1.-smoothstep(.248-aa,.278+aa,edge))*(1.-smoothstep(.61,.68,v));
        float shade=clamp(.77+.28*luminanceOf(color),.76,1.09);
        vec3 cap=vec3(.69,.66,.59)*shade*(.64+.36*smoothstep(.0,.7,v))*(1.-.68*groove-.16*ridge);
        return mix(color,cap*(1.-.84*black),.96-.42*smoothstep(.35,.95,fwidth(u)));
      }
      // Behind a removed prop the scan often contains its baked outline. Continue
      // only the immediately adjacent work surface, never another object's colour.
      vec4 exposedFinish(vec2 uv){
        vec4 fill=vec4(0.);
        for(int i=0;i<4;i++){
          vec2 axis=i==0?vec2(0,1):i==1?vec2(0,-1):i==2?vec2(1,0):vec2(-1,0);
          for(float r=9.;r<78.;r*=2.){
            vec2 sampleAt=uv+axis*r/resolution;
            vec4 neighbour=skin(sampleAt);
            if(neighbour.r!=objectId||stateOf(neighbour.b).r>.1)continue;
            fill+=vec4(textureLod(photograph,vec2(sampleAt.x,1.-sampleAt.y),1.6).rgb,1.)/r;
            break;
          }
        }
        return vec4(fill.rgb/max(.0001,fill.a),smoothstep(.01,.052,fill.a));
      }
      ${s.fragmentShader
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
        vec4 partState=stateOf(partNumber);
        bool loose=partState.r>.5;
        float flags=floor(stateOf(objectId).b*255.+.5);
        bool moved=mod(floor(flags/64.),2.)>.5, freeBody=mod(floor(flags/32.),2.)>.5;
        float code=partNumber<.5?intactCode:floor(partState.a*255.+.5),surface=mod(code,16.);
        float cutHeight=0.,wear=0.,edgeChip=0.,photoRelief=0.;
        // At the source viewpoint keep photographic colour. Up close, one room pixel spans
        // several display pixels: let the higher-resolution object texture resolve the grain.
        float texel=lens*max(length(dFdx(inPhoto)),length(dFdy(inPhoto)))/max(.01,-inPhoto.z);
        vec3 faceAtRest=cross(dFdx(restPoint),dFdy(restPoint));
        bool cloth=clothHeight>0.&&abs(restPoint.y-clothHeight)<.014&&abs(faceAtRest.y)>.85*length(faceAtRest);
        if(photoMode>.5&&mod(floor(flags/16.),2.)>.5)discard;
        if(photoMode>.5 && !loose && !moved){
          vec4 at=skin(vec2(gl_FragCoord.x/1600.,1.-gl_FragCoord.y/1000.));
          // Only reveal stationary surfaces behind a removed foreground layer, never a second silhouette.
          float state=stateOf(at.b).r;
          // Bedding layers and overlapping lamp shades share an object ID.
          // After a release, draw the next physical surface, not a hole through every layer.
          if(state<.1||printBehind(state)||(at.r==objectId&&exterior>.5&&!isBed&&!isLamp))discard;
          float patchBits=floor(stateOf(at.r).b*255.+.5);
          if(mod(floor(patchBits/4.),2.)>.5||(isDesk&&mod(floor(patchBits/8.),2.)>.5))discard;
        }
        if(isShard)diffuseColor.rgb=vec3(.16,.23,.25);
        if(exterior>1.5){
          // Inferred fittings have no photographed surface. Never sample the housing's UVs.
          if(surface==MAT_CERAMIC){
            float grain=grit(floor(restPoint.xz*800.+restPoint.y*310.));
            float band=pulp(vec2(restPoint.y*243.,restPoint.x*36.));
            diffuseColor.rgb=faceAtRest.y>.99*length(faceAtRest)?
              vec3(.065,.031,.015)*(.46+grain):vec3(.39,.138,.069)*(.79+.12*grain+.23*band);
          }else diffuseColor.rgb=isLamp?vec3(.23,.135,.054):vec3(.044,.041,.039);
        }else if(exterior<.5){
          if(!isShard){
            vec3 core=coreFace(restPoint,surface,grainAxis(code),code>=64.,cutHeight);
            if(isBed&&surface==MAT_FABRIC&&grainAxis(code)!=3.&&faceAtRest.y>.93*length(faceAtRest)){
              // Quilted ticking on the hidden top. Broken vertical edges expose foam.
              vec2 quilt=vec2(restPoint.x+restPoint.z,restPoint.x-restPoint.z)*6.;
              vec2 f=abs(fract(quilt+.5)-.5);
              float seam=1.-smoothstep(.004,.026+length(fwidth(quilt)),min(f.x,f.y));
              float loft=smoothstep(.01,.37,min(f.x,f.y));
              float yarn=pulp(restPoint.xz*vec2(152.,611.));
              core=vec3(.89,.84,.75)*(.63+.17*yarn+.22*loft-.35*seam);
              cutHeight=.52*loft-.58*seam+.09*yarn;
            }
            if(isCabinet)core*=loose?.81:.36;
            diffuseColor.rgb=core;wear=1.;
            // The photo belongs to the sheet behind the glazing, not to its shards.
            if(abs(partNumber-printPart)<.5){
              vec2 paper=.5+inPhoto.xy*vec2(1.,-1.)*lens/(-inPhoto.z*resolution);
              if(skin(paper).r==objectId){
                diffuseColor.rgb=texture2D(photograph,vec2(paper.x,1.-paper.y)).rgb;
                wear=0.;cutHeight=0.;
              }
            }
          }
        }else{
          // Do not project the silhouettes and shadows of tabletop objects
          // onto the cloth. The contact and the surface texture move independently.
          if(cloth){
            surface=MAT_FABRIC;
            diffuseColor.rgb*=.953+.094*pulp(restPoint.xz*46.);
          }
          // The whole row keeps its measured plane even if only one slim volume
          // remains. The seam spans both the printed edge and the top of the stack.
          if(spines.w>0.){
            float depth=dot(restPoint.xz,spines.xy)-spines.z;
            vec3 n=faceAtRest/max(1.e-9,length(faceAtRest));
            float front=(1.-smoothstep(.08,.24,depth/spines.w))*smoothstep(.33,.82,abs(dot(n.xz,spines.xy)));
            float u=dot(restPoint.xz,vec2(-spines.y,spines.x));
            float book=u*112.+.28*sin(u*68.)+.085*sin(u*243.);
            float aa=clamp(.48*fwidth(book),.008,.42);
            float crease=1.-smoothstep(.02-aa,.06+aa,abs(fract(book+.5)-.5));
            // The top and the nearest cover are already visible in the photo.
            // Sample the printed run in its own plane, not through those edges a second time.
            vec3 point=restPoint;
            point.xz-=spines.xy*depth;
            point.y=mix(spineCenter,point.y,.41*front);
            vec3 flatPoint=(bindCamera*vec4(point,1.)).xyz;
            vec2 spineUV=.5+flatPoint.xy*vec2(1.,-1.)*lens/(-flatPoint.z*resolution);
            if(skin(spineUV).r==objectId){
              vec3 dye=texture2D(photograph,vec2(spineUV.x,1.-spineUV.y)).rgb;
              vec3 edge=mix(diffuseColor.rgb,dye,.39+.42*abs(n.y));
              diffuseColor.rgb=mix(edge,dye,front);
            }
            diffuseColor.rgb*=.86+.25*grit(vec2(floor(book),objectId))-.54*crease;
          }
          vec2 src=vec2(.5)+inPhoto.xy*vec2(1.,-1.)*lens/(-inPhoto.z*resolution);
          vec2 shift=vec2(0.);
          if(warpField>=0.){
            vec4 field=floor(texture2D(registration,src)*255.+.5)-128.;
            shift=warpField==0.?field.rg:field.ba;
          }
          vec2 uv0=src+shift/resolution;
          vec4 px=skin(uv0);
          float depthError=abs(px.a*depthStep+inPhoto.z)/max(.036,depthStep*.65);
          if(all(greaterThanEqual(uv0,vec2(0.)))&&all(lessThan(uv0,vec2(1.)))&&px.r==objectId&&
             depthError<1. && (partNumber<.5 || abs(px.b-partNumber)<.5)){
            vec3 color=texture2D(photograph,vec2(uv0.x,1.-uv0.y)).rgb;
            // The painted shelves are pale, with a different arrangement of internal uprights in
            // the scan. Do not print a second set of edges across the modeled boards.
            float photoWeight=isShelf?.07:isLamp?.38:isCabinet&&px.g==1.?.39:(loose?.77:.73);
            surface=px.g;code=floor(stateOf(px.b).a*255.+.5);
            if(isShard){
              // On a released pane only the actual fissures move, not a copy of the cupboard.
              vec2 d=1./resolution;
              vec4 neighbours=vec4(skin(uv0+d.xy*vec2(1,0)).b,skin(uv0-d.xy*vec2(1,0)).b,
                skin(uv0+d.xy*vec2(0,1)).b,skin(uv0-d.xy*vec2(0,1)).b);
              edgeChip=any(notEqual(neighbours,vec4(px.b)))?1.:0.;
            }else{
              if(surface==MAT_FABRIC||surface==MAT_WOOD){
                // As the view leaves the original frustum, fade into the model's own albedo.
                // A bright fold projected onto a dark flank must not look like a pre-existing tear.
                vec2 border=min(uv0,1.-uv0)*resolution;
                float confidence=smoothstep(.06,.54,facingSource)*smoothstep(0.,52.,min(border.x,border.y))
                                 *(1.-smoothstep(.37,1.,depthError));
                float baked=luminanceOf(color)+.008,scanned=luminanceOf(diffuseColor.rgb)+.008;
                float agreement=min(baked,scanned)/max(baked,scanned);
                float weight=surface==MAT_FABRIC?agreement*agreement:sqrt(agreement);
                vec3 dye=color/baked-diffuseColor.rgb/scanned;
                confidence*=1.-smoothstep(.32,.98,max(abs(dye.r),max(abs(dye.g),abs(dye.b))));
                photoWeight*=confidence*weight;
                // Recover relief from the actual yarn and grain, not a copy of the
                // photographed highlights. Reject colour boundaries, shadows and silhouettes.
                if(detailModel&&!cloth){
                  float low=.008+luminanceOf(textureLod(photograph,vec2(uv0.x,1.-uv0.y),3.).rgb);
                  float residual=(baked-low)/low;
                  float fine=confidence*weight*(1.-smoothstep(.24,.63,abs(residual)))
                             *(1.-smoothstep(.7,1.7,texel));
                  photoRelief=fine*residual;
                  diffuseColor.rgb*=1.+.76*photoRelief;
                }
              }
              if(spines.w>0.)photoWeight=0.;
              else if(detailModel)photoWeight*=.13+.87*smoothstep(.26,1.05,texel);
              if(cloth)surface=MAT_FABRIC;
              else diffuseColor.rgb=mix(diffuseColor.rgb,color,photoWeight);
              if(isLamp&&!loose&&!freeBody&&mod(flags,2.)>.5){
                float glow=smoothstep(.27,.86,min(color.r,color.g));
                totalEmissiveRadiance+=vec3(1.,.77,.45)*glow*1.38;
              }
            }
            if(keySpan.w>0.&&surface==MAT_PLASTIC)diffuseColor.rgb=keyFinish(diffuseColor.rgb);
            diffuseColor.rgb=marked(diffuseColor.rgb,uv0,px,normalize(vViewPosition),cutHeight,wear);
          }
          // A detached panel has no power, including when only its support was struck.
          if((loose||freeBody)&&isScreen){
            float reflection=dot(diffuseColor.rgb,vec3(.2126,.7152,.0722));
            diffuseColor.rgb=vec3(.005,.007,.012)+reflection*vec3(.155,.177,.205);
          }
        }
        if(sideDamage){
          int slot=partNumber<.5?textureSize(localHits,0).x+int(objectId+.5):int(partNumber+.5);
          diffuseColor.rgb=sideScars(diffuseColor.rgb,slot,code,cutHeight,wear,surface);
        }`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          ${surfaceNormal}`,
        )}`;
    if (!glass)
      s.fragmentShader = s.fragmentShader.replace(
        '#include <opaque_fragment>',
        `
      vec3 worldAt=cameraPosition+(vec4(-vViewPosition,0.)*viewMatrix).xyz;
      vec3 viewDir=normalize(vViewPosition);
      float rim=pow(1.-clamp(abs(dot(viewDir,normal)),0.,1.),3.);
      if(exterior>.5&&surface==MAT_FABRIC){
        outgoingLight+=rim*(.085+.055*wear)*(.24+.76*roomPower)*sqrt(max(diffuseColor.rgb,vec3(0.)));
      }else if(exterior>.5&&(surface==MAT_METAL||surface==MAT_WOOD||surface==MAT_PLASTIC||
                             surface==MAT_GLASS||surface==MAT_SCREEN||surface==MAT_CERAMIC)){
        vec3 bounce=(vec4(reflect(-viewDir,normal),0.)*viewMatrix).xyz;
        vec3 env=probe(worldAt,bounce,1.2+roughnessFactor*7.);
        float coat=surface==MAT_METAL?.36:surface==MAT_WOOD?.085:surface==MAT_PLASTIC?.075:
                   surface==MAT_GLASS?.29:surface==MAT_CERAMIC?.14:.11;
        float fresnel=coat*(.27+1.98*rim)*(1.-.88*wear);
        // The original texture already contains broad light. Replace just the glossy
        // fraction, with almost none left on torn varnish and broken screen coatings.
        outgoingLight=mix(outgoingLight,env,min(fresnel,.68));
        if(surface==MAT_GLASS)outgoingLight+=rim*vec3(.045,.065,.07)*roomPower;
      }else if(exterior<.5){
        outgoingLight*=.86;
        if(surface==MAT_FABRIC)outgoingLight/=(1.+.65*luminanceOf(outgoingLight));
      }
      outgoingLight*=.79+.21*smoothstep(.0,.105,worldAt.y);
      if(photoMode>.5&&!moved&&!loose&&exterior>.5&&(isDesk||isShelf)){
        vec4 fill=exposedFinish(vec2(gl_FragCoord.x/1600.,1.-gl_FragCoord.y/1000.));
        outgoingLight=mix(outgoingLight,expose(fill.rgb),fill.a*.93*(1.-wear));
      }
      #include <opaque_fragment>`,
      );
    if (glass)
      s.fragmentShader = s.fragmentShader.replace(
        '#include <opaque_fragment>',
        `
      ${glassReflection}
      vec3 cutNormal=normalize(cross(dFdx(inPhoto),dFdy(inPhoto)));
      float bevel=1.-smoothstep(.19,.73,abs(dot(cutNormal,normalize(inPhoto))));
      float enamel=max(edgeChip,bevel);
      float grain=grit(floor(restPoint.xy*1260.));
      outgoingLight+=vec3(.22,.58,.64)*enamel*(.38+grain*.72)*power;
      outgoingLight=mix(outgoingLight,diffuseColor.rgb*(.68+power*.72),wear);
      diffuseColor.a=max(diffuseColor.a,max(enamel*.65,wear*.96));
      #include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => (glass ? 'loose-glass' : soft ? 'padded-part' : 'scanned-part');
  return mat;
}

// Find a square of photographed floor, never furniture or its contact shadow. Use the largest
// clear patch, in metres, so the texture scale remains constant when walking out of the photo.
function floorSample(atlas, pose, view, lens, [left, right, back, front]) {
  const ray = new T.Vector3(),
    eye = new T.Vector3().setFromMatrixPosition(pose),
    p = new T.Vector3();
  for (const r of [0.38, 0.25, 0.16]) {
    for (const y of [865, 915, 805, 745]) {
      for (let i = 0; i < 17; i++) {
        const dx = Math.ceil(i / 2) * (i % 2 ? 78 : -78);
        ray.set(dx, 500 - y, -lens).transformDirection(pose);
        if (ray.y >= -0.05) continue;
        const x = eye.x - (eye.y * ray.x) / ray.y,
          z = eye.z - (eye.y * ray.z) / ray.y;
        if (x - r < left || x + r > right || z - r < back || z + r > front) continue;
        let clear = true;
        for (let a = -4; clear && a <= 4; a++)
          for (let b = -4; b <= 4; b++) {
            p.set(x + (a * r) / 4, 0, z + (b * r) / 4).applyMatrix4(view);
            const u = Math.floor(800 - (lens * p.x) / p.z),
              v = Math.floor(500 + (lens * p.y) / p.z);
            const k = (v * 1600 + u) * 4;
            if (p.z >= -0.1 || u < 10 || v < 10 || u >= 1590 || v >= 990 || atlas[k] || atlas[k + 3]) {
              clear = false;
              break;
            }
          }
        if (clear) return new T.Vector3(x, z, r);
      }
    }
  }
  return null;
}

// Being inside the photo doesn't mean the floor was visible. Average occupancy, never IDs;
// bilinear filtering feathers the transition through the silhouette of a removed object.
function floorOcclusion(atlas) {
  const pixels = new Uint8Array(200 * 125);
  for (let y = 1; y < 1000; y += 2) {
    const row = (y >> 3) * 200;
    for (let x = 1; x < 1600; x += 2) {
      if (atlas[(y * 1600 + x) * 4]) pixels[row + (x >> 3)] += 15;
    }
  }
  const map = new T.DataTexture(pixels, 200, 125, T.RedFormat);
  map.minFilter = map.magFilter = T.LinearFilter;
  map.needsUpdate = true;
  return map;
}

// Keep the broad light of the reconstructed floor. Take only the contrast of the donor;
// its blur radius must be fixed in the source photo even when the camera is very close.
const floorDetail = `
  vec2 folds=abs(fract(groundXZ/(4.*floorPatch.z))*2.-1.);
  vec2 at=floorPatch.xy+(folds*2.-1.)*floorPatch.z;
  vec3 source=(originalView*vec4(at.x,0.,at.y,1.)).xyz;
  vec2 groundUV=.5+source.xy*lens/(-source.z*resolution);
  vec3 sharp=texture2D(emptyRoom,groundUV).rgb;
  vec3 soft=textureLod(emptyRoom,groundUV,4.25).rgb;
  vec3 weights=vec3(.2126,.7152,.0722);
  float textureGain=dot(sharp-soft,weights)/max(.06,dot(soft,weights));
  float visible=cover;
  #ifdef PARTIAL_FLOOR
    visible*=1.-smoothstep(.04,.90,texture2D(floorMask,vec2(p.x,1.-p.y)).r);
  #endif
  diffuseColor.rgb*=1.+clamp(textureGain,-.34,.34)*(.9-.88*visible);
`;

function shellMaterial(material, shared, originalView, patch) {
  const mat = material.clone();
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared, { originalView: { value: originalView } });
    if (patch) {
      s.uniforms.floorPatch = { value: patch.center };
      if (patch.mask) s.uniforms.floorMask = { value: patch.mask };
    }
    s.vertexShader = `uniform mat4 originalView;varying vec3 wallPoint;varying vec2 groundXZ;
      ${s.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
      vec4 where=modelMatrix*vec4(position,1.);
      wallPoint=(originalView*where).xyz;groundXZ=where.xz;`,
      )}`;
    s.fragmentShader = `${common}${roomProbe}
      varying vec3 wallPoint;varying vec2 groundXZ;uniform mat4 originalView;
      uniform vec3 floorPatch;uniform sampler2D floorMask;
      ${s.fragmentShader
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
      float cover=0.;
      vec2 p=vec2(.5)+wallPoint.xy*lens/(max(.1,-wallPoint.z)*resolution);
      if(wallPoint.z<-.1){
        float edge=min(min(p.x,1.-p.x),min(p.y,1.-p.y));
        cover=.96*smoothstep(0.,.07,edge);
        diffuseColor.rgb=mix(diffuseColor.rgb,texture2D(emptyRoom,p).rgb,cover);
      }
      ${patch ? floorDetail : ''}`,
        )
        .replace(
          '#include <opaque_fragment>',
          `
      vec3 worldAt=cameraPosition+(vec4(-vViewPosition,0.)*viewMatrix).xyz;
      vec3 planeNormal=(vec4(normal,0.)*viewMatrix).xyz;
      // The two walls of a corner attenuate indirect light even when one is off screen.
      vec3 gap=min(worldAt-roomMin,roomMax-worldAt)+abs(planeNormal);
      outgoingLight*=.88+.12*smoothstep(.0,.18,min(gap.x,min(gap.y,gap.z)));
      // The plate carries daylight already. Remove the broad diffuse gain
      // on horizontal receivers but retain dynamic shadows and reflected light.
      if(planeNormal.y>.99){
        outgoingLight*=mix(1.,.67,cover);
        vec3 viewDir=normalize(vViewPosition);
        vec3 reflected=(vec4(reflect(-viewDir,normal),0.)*viewMatrix).xyz;
        vec3 windowLight=probe(worldAt,reflected,5.8);
        float edge=pow(1.-clamp(dot(viewDir,normal),0.,1.),3.);
        outgoingLight+=windowLight*(.007+.037*edge)*(.4+sqrt(max(diffuseColor.rgb,vec3(0.))));
      }else if(abs(planeNormal.y)<.1){
        outgoingLight=mix(outgoingLight,expose(diffuseColor.rgb),.45*cover);
      }
      #include <opaque_fragment>`,
        )}`;
  };
  if (patch?.mask) mat.defines = { ...mat.defines, PARTIAL_FLOOR: 1 };
  mat.customProgramCacheKey = () => (patch ? 'ground-detail' : 'clean-room');
  return mat;
}

function fragment(buffer, [offset, n, indices]) {
  const g = new T.BufferGeometry();
  const data = new T.InterleavedBuffer(new Float32Array(buffer, offset, n * 9), 9);
  for (const [name, count, at] of [
    ['position', 3, 0],
    ['uv', 2, 3],
    ['outside', 1, 5],
    ['normal', 3, 6],
  ])
    g.setAttribute(name, new T.InterleavedBufferAttribute(data, count, at));
  g.setIndex(new T.BufferAttribute(new Uint32Array(buffer, offset + n * 36, indices), 1));
  return g;
}

// A covered seat and its legs need not share a core. The atlas already excludes unconfirmed
// secondary materials. Pool matching parts so an occluded foot inherits the other feet's evidence.
function chairCores({ parts, colors }, atlas) {
  const groups = new Map(),
    votes = [];
  for (const [i, p] of parts.entries()) {
    if (p.profile !== 'chair') continue;
    const key = p.id + ':' + p.role;
    if (!groups.has(key)) groups.set(key, new Uint32Array(colors.length));
    votes[i + 1] = groups.get(key);
  }
  if (!groups.size) return [];
  for (let k = 2; k < atlas.length; k += 4) {
    const counts = votes[atlas[k]];
    if (counts) counts[atlas[k - 1]]++;
  }
  return votes.map((counts) => {
    const n = counts.reduce((a, b) => a + b),
      best = counts.indexOf(Math.max(...counts));
    if (n >= 64 && counts[best] > 0.62 * n) return colors[best];
  });
}

export function apartmentShader(surfaces) {
  return common + surfaces + weaveShader + fractureShader;
}

export async function buildRoom({
  scene,
  room,
  canonical,
  recipe,
  buffer,
  photo,
  empty,
  atlas,
  offsets,
  marks,
  regions,
  progress,
}) {
  const { model, layout, studio } = room;
  const bindPose = new T.Matrix4().makeRotationFromQuaternion(new T.Quaternion().fromArray(layout.rotation));
  bindPose.setPosition(...layout.camera);
  const originalView = bindPose.clone().invert(),
    power = { value: 1 },
    flash = new T.Vector3();
  const slots = Math.max(256, recipe.parts.length + 1);
  const state = new Uint8Array(slots * 4),
    flags = new T.DataTexture(state, slots, 1, T.RGBAFormat);
  const skin = atlas ? new T.DataTexture(atlas, 1600, 1000, T.RGBAFormat) : null;
  if (skin) skin.needsUpdate = true;
  const registration = offsets ? new T.DataTexture(offsets, 1600, 1000, T.RGBAFormat) : null;
  if (registration) registration.needsUpdate = true;
  photo.colorSpace = empty.colorSpace = T.SRGBColorSpace;
  photo.anisotropy = empty.anisotropy = 4;
  const depthStep = recipe.depthStep ?? 1 / 32;
  const surfaces = surfaceShader(recipe.colors),
    impact = new T.Vector4(0, 10, 0, 0);
  const optics = {
    reflectionMap: { value: empty },
    bindView: { value: originalView },
    power,
    clock: { value: 0 },
  };
  const [left, right, back, near, ceiling] = layout.box;
  const shared = {
    depthStep: { value: depthStep },
    photograph: { value: photo },
    emptyRoom: { value: empty },
    skinAtlas: { value: skin },
    scars: { value: marks.texture },
    probeView: { value: originalView },
    roomMin: { value: new T.Vector3(left, 0, back) },
    roomMax: { value: new T.Vector3(right, ceiling, near) },
    registration: { value: registration },
    activity: { value: flags },
    roomPower: power,
    impact: { value: impact },
    localHits: marks.localHits,
    sideDamage: marks.sideDamage,
    sprayPaint: marks.spray.ink,
    photoMode: { value: 1 },
    lens: { value: canonical.focal },
    flash: { value: flash },
  };
  const plate = new T.Mesh(new T.PlaneGeometry(2, 2), plateMaterial(shared, surfaces));
  plate.frustumCulled = false;
  plate.renderOrder = -100;
  // Keep a single light in the shader program. No light-count change or shader compile on contact.
  const arc = new T.PointLight(0xc7e3ff, 0, 1.85, 2);
  scene.add(arc);
  let contactTime = -10,
    marked = false;
  function pulse(hit, now) {
    arc.intensity = flash.z = 0;
    contactTime = hit ? now : -10;
    if (!hit) {
      impact.set(0, 10, 0, 0);
      return;
    }
    impact.set(hit.id, 0, hit.kind === 'screen' ? hit.stage : 0, hit.electric ? (hit.faultScale ?? 1) : 0);
    flash.set(hit.u, hit.v, 0);
    arc.position.copy(hit.point);
    arc.position.x += 0.17 * hit.nx;
    arc.position.z += 0.17 * hit.nz;
  }
  const keyRows = [];
  function tick(now) {
    fringe.draw(!plate.visible);
    for (const row of keyRows) row.draw(plate.visible);
    plaster?.flush();
    furnishings?.tick(now);
    devices?.tick(now);
    brittle?.tick(now);
    // Marks can remesh a wall or dent a fitting after the joint refresh.
    if (marked) {
      collectFinishes?.();
      marked = false;
    }
    optics.clock.value = now;
    const age = (impact.y = now - contactTime);
    if (!impact.w || age > 0.28) {
      arc.intensity = flash.z = 0;
      return;
    }
    const flare = impact.w * (Math.exp(-age * 32) + 0.54 * Math.exp(-Math.abs(age - 0.093) * 74));
    flash.z = 1.9 * flare;
    arc.intensity = 1.6 * flare;
  }
  const shell = new T.Group(),
    actors = new T.Group(),
    lights = new T.Group();
  scene.add(shell, actors, lights, plate);
  // These roots stay at identity. Updating an unchanged parent in Three
  // otherwise forces a world matrix multiply on every descendant each frame.
  if (studio?.continuous)
    scene.matrixAutoUpdate =
      shell.matrixAutoUpdate =
      actors.matrixAutoUpdate =
      model.matrixAutoUpdate =
        false;
  const sun = model.children.find((o) => o.isDirectionalLight && o.castShadow);
  const sources = new Map(),
    shadows = new Map(),
    materials = new Map(),
    intact = new Map(),
    selected = [],
    fallen = [];
  const glazing = new Map();
  const cores = studio ? [] : chairCores(recipe, atlas);
  const center = !studio && floorSample(atlas, bindPose, originalView, canonical.focal, layout.box);
  const patch = center && { center, mask: layout.cleanPlate ? null : floorOcclusion(atlas) };
  model.traverse((o) => {
    if (!o.isMesh) return;
    if (o.name.startsWith('shade-src-')) shadows.set(Number(o.name.slice(10)), o);
    else if (o.name.startsWith('shell-'))
      o.material = shellMaterial(o.material, shared, originalView, o.name === 'shell-floor' ? patch : null);
    else if (/^src-\d+$/.test(o.name) || o.name.startsWith('extra-')) sources.set(o.name, o);
    else if (o.name.startsWith('src-')) o.visible = false;
  });
  for (const child of [...model.children]) {
    if (child.isLight || child === sun?.target) lights.add(child);
  }
  for (const source of sources.values()) source.removeFromParent();
  shell.add(model);
  const { rear, finish, sills } = studio
    ? { rear: studio.continuous ? null : rearPlane(layout.box, bindPose), sills: [] }
    : closeRoom(shell, layout, bindPose);
  const shadowDirection = studio
    ? new T.Vector2(
        sun.target.position.x - sun.position.x,
        sun.target.position.z - sun.position.z,
      ).divideScalar(sun.position.y - sun.target.position.y)
    : daylight(sun, lights, bindPose, photo, atlas);
  const localShader = studio && apartmentShader(surfaces);
  const lamps = lights.children.filter((l) => l.isLight).map((l) => [l, l.intensity]);
  const fixtures = new Map(),
    bulbs = [];
  const byId = new Map(),
    parts = [null];
  let slice = performance.now();
  for (const spec of recipe.parts) {
    const done = parts.length - 1;
    if (done % 32 === 0 && performance.now() - slice >= 10) {
      progress(done, recipe.parts.length);
      await yieldToBrowser();
      slice = performance.now();
    }
    const { id } = spec,
      key = spec.extra ?? `src-${String(id).padStart(2, '0')}`;
    const index = parts.length,
      o = studio ? studio.pieces.get(index) : sources.get(key);
    if (!o) {
      parts.push(null);
      continue;
    } // an estimated contour can be absent in the manually staged variant
    const region = regions[id - 1],
      placement = layout.placed[key];
    const attachment = {
      profile: spec.profile ?? region.profile ?? 'prop',
      parent: layout.placed[placement?.parent]?.idx ?? null,
      field: -1,
      enhanced: placement?.enhanced,
    };
    // A scan without watertight cuts still has the mass and mobility of the detected object.
    if (
      attachment.profile === 'prop' &&
      (['chair', 'table', 'sofa', 'bed', 'pillow', 'tv', 'monitor'].includes(region.profile) ||
        region.profile === 'pc')
    )
      attachment.profile = region.profile;
    const assembly = isAssembly(attachment),
      keycaps = !assembly && /tastatur|keyboard/i.test(region.label);
    const fromRoom =
      !studio && layout.placed[key]?.toSource
        ? new T.Matrix4().set(...layout.placed[key].toSource)
        : originalView;
    const fromModel =
      spec.buffer && layout !== canonical ? new T.Matrix4().set(...canonical.placed[key].toSource) : fromRoom;
    const fit = new T.Matrix4();
    if (fromRoom !== fromModel) fit.copy(fromRoom).invert().multiply(fromModel);
    if (layout === canonical && attachment.shift) fit.makeTranslation(...attachment.shift);
    const bed =
      keycaps &&
      !spec.buffer &&
      layout.placed[key]?.approximate &&
      o.material.map &&
      keybed(o.geometry, fromModel, sources.get(layout.placed[key].parent)?.geometry);
    const geometry = spec.buffer ? fragment(buffer, spec.buffer) : (bed?.geometry ?? o.geometry);
    // The loader keeps flatShading on a source whose GLB omitted NORMAL.
    // Fragments store their own seam-split normals, even for such a source.
    if (o.material.flatShading && spec.buffer) scanNormals(geometry);
    const n = geometry.attributes.position.count;
    const sealed = spec.role === 'brick' && geometry.boundingBox && isIdentity(fit);
    if (!spec.buffer) geometry.setAttribute('outside', surfaceChannel(Uint8Array, n, 1, sealed));
    const IdArray = slots > 256 ? Uint16Array : Uint8Array;
    geometry.setAttribute('partId', surfaceChannel(IdArray, n, index, sealed));
    if (studio) {
      if (!materials.has(o.material))
        materials.set(o.material, studio.material(o.material, shared, localShader));
    } else if (!materials.has(id)) {
      if (!o.geometry.attributes.normal && !bed && !assembly) scanNormals(o.geometry);
      const material = scannedMaterial(
        o.material,
        shared,
        id,
        fromModel,
        bed ? { ...attachment, enhanced: true } : attachment,
        surfaces,
      );
      if (bed) material.map = keyTexture(bed.cols, o.material.map.image);
      const spines = layout.placed[key]?.spines;
      if (spines) {
        material.userData.spines = new T.Vector4(...spines);
        o.geometry.computeBoundingBox();
        material.userData.spineCenter = o.geometry.boundingBox.getCenter(new T.Vector3()).y;
      }
      materials.set(id, material);
    }
    if (!studio) {
      const detail = materials.get(id).userData;
      if (spec.role === 'grille') detail.speaker = speakerFrame(geometry);
      if (spec.role === 'print') detail.printPart = index;
      if (spec.clothHeight) detail.clothHeight = spec.clothHeight;
    }
    const acrylic = isAcrylic(spec);
    const clear =
      acrylic ||
      (spec.kind === 'glass' && (assembly || spec.role === 'pane' || attachment.profile === 'prop'));
    if (!studio && clear && !glazing.has(id)) {
      glazing.set(id, scannedMaterial(o.material, shared, id, fromModel, attachment, surfaces, optics));
    }
    // Draw the original uncut scan while all its joints hold. The split faces would otherwise
    // introduce hairline seams under MSAA. Picking and physics always use the same per-part geometry.
    // Mixed shells must retain the part ID even on hidden faces before the first detachment.
    const fitting = spec.role === 'pedestal' || spec.role === 'hanger' || spec.role === 'planter';
    if (spec.buffer && !assembly && !fitting && !intact.has(id)) {
      const g = o.geometry,
        n = g.attributes.position.count;
      g.setAttribute('outside', new T.BufferAttribute(new Uint8Array(n).fill(1), 1));
      g.setAttribute('partId', new T.BufferAttribute(new Uint8Array(n), 1));
      const whole = new T.Mesh(
        g,
        layout === canonical
          ? materials.get(id)
          : scannedMaterial(o.material, shared, id, fromRoom, attachment, surfaces),
      );
      whole.matrixAutoUpdate = false;
      if (layout === canonical) whole.matrix.copy(fit);
      whole.castShadow = whole.receiveShadow = true;
      intact.set(id, whole);
      actors.add(whole);
    }
    const base = materials.get(studio ? o.material : id);
    const mesh = new T.Mesh(geometry, base);
    mesh.name = key + '-' + spec.role + '-' + index;
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.visible = !spec.buffer || fitting;
    mesh.matrix.copy(fit);
    mesh.matrixWorldNeedsUpdate = true;
    actors.add(mesh);
    // The sealed courses carry exact build-time extents. A transformed
    // mesh still needs the tight world-space test against its vertices.
    if (!sealed) geometry.computeBoundingBox();
    const box = new T.Box3().setFromObject(mesh, !sealed),
      center = box.getCenter(new T.Vector3()),
      size = box.getSize(new T.Vector3());
    const local = fit.clone().premultiply(new T.Matrix4().makeTranslation(-center.x, -center.y, -center.z));
    // Alpha is not used for joint state. Store each piece's own substrate and grain axis here,
    // not the first material of an entire chair, sofa or computer.
    const axis = size.y >= Math.max(size.x, size.z) ? 1 : size.z > size.x ? 2 : 0;
    const kind = keycaps && spec.kind === 'unknown' ? 'plastic' : (cores[index] ?? spec.kind);
    const materialId = Math.max(0, recipe.colors.indexOf(kind));
    if (keycaps || assembly) {
      // Historical PC plates can still say metal on a plastic fascia. Correct
      // the shared atlas so picking, masked stamps and both shaders agree.
      const [x0, y0, x1, y1] = region.rect;
      for (let y = y0; y < y1; y++)
        for (let k = (y * 1600 + x0) * 4; k < (y * 1600 + x1) * 4; k += 4)
          if (atlas[k + 2] === index && (assembly || !atlas[k + 1])) atlas[k + 1] = materialId;
    }
    // Four palette bits, two grain bits (3 = loose batting), assembly and clear acrylic.
    const grain = kind === 'fabric' && isDown(spec) ? 3 : axis;
    state[index * 4 + 3] = materialId + grain * 16 + (assembly ? 64 : 0) + (acrylic ? 128 : 0);
    const part = {
      ...spec,
      ...attachment,
      kind,
      axis,
      index,
      mesh,
      center,
      size,
      box,
      local,
      fit,
      fromModel,
      keycaps,
      fitting,
      foot: bed?.foot,
      mount: layout.placed[key]?.parent,
      base,
      glazing: clear ? glazing.get(id) : null,
      authored: !!studio,
      toRoom: fit.clone().multiply(fromModel.clone().invert()),
      label: region.label,
    };
    if (studio?.fragments.bind) studio.fragments.bind(part);
    else part.cuts = studio?.fragments.get(index);
    marks.bindPart(part, geometry);
    mesh.userData.part = part;
    parts.push(part);
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(part);
  }
  // An unsplit scan has no part ID. Preserve the same finish on the unseen side before and
  // after separation only where all parts agree. Mixed furniture uses its photographed skin.
  for (const [id, whole] of intact) {
    const batch = byId.get(id);
    if (batch.every((p) => p.kind === batch[0].kind)) {
      const largest = batch.reduce((a, b) => (a.size.lengthSq() >= b.size.lengthSq() ? a : b));
      whole.material.userData.intactCode = state[largest.index * 4 + 3];
    }
  }
  for (const source of sources.values()) source.material.dispose();
  const patches = new Map();
  for (const [id, batch] of byId) {
    if (batch[0].profile === 'lamp') {
      const fixture = new T.Group(),
        circuits = lightSources(batch);
      fixtures.set(id, fixture);
      lights.add(fixture);
      // Split the original flux between the measured heads. Keep the lights in
      // the shader program when switched off so a hit never forces a recompile.
      for (const parts of circuits) {
        const wallLamp = studio?.continuous && parts.some((p) => p.role === 'pendant');
        const intensity = studio?.continuous ? (wallLamp ? 0.24 : 0.41) : 1.3 / circuits.length;
        const lamp = new T.PointLight(0xffdda2, intensity, 4.2, studio?.continuous ? 2 : 1.65),
          shade = new T.Box3();
        if (studio?.continuous) lamp.color.setRGB(1, 0.65, 0.36);
        for (const p of parts) if (p.role === 'shade' || p.role === 'pendant') shade.union(p.box);
        if (shade.isEmpty()) shade.copy(parts[0].box);
        shade.getCenter(lamp.position);
        if (wallLamp) lamp.position.z -= 0.1;
        else lamp.position.y = shade.min.y - (studio?.continuous ? 0.03 : 0.065);
        const glow = studio?.continuous
          ? batch.filter((p) => p.bay === parts[0].bay && p.base.emissive.getHex() !== 0)
          : [];
        fixture.add(lamp);
        bulbs.push({ id, lamp, parts, intensity, glow });
      }
    }
    if (!studio && batch[0].role === 'keys') {
      const blocks = batch.filter((p) => p.role === 'keys');
      const frame = pianoFrame(blocks);
      if (frame) {
        materials.get(id).userData.piano = frame;
        const row = raisedKeys(actors, blocks, frame);
        if (row) keyRows.push(row);
      }
    }
    bindInstrument(batch);
    if (studio) continue;
    const rect = regions[id - 1].rect;
    if (rect[3] - rect[1] > 85) continue;
    const parent = Number(batch[0].mount?.match(/^src-(\d+)$/)?.[1]);
    const support = byId.get(parent)?.[0];
    if (!support) continue;
    // A glass may be on a book which itself rests on the table.
    const desk = support.profile === 'table' ? parent : Number(support.mount?.match(/^src-(\d+)$/)?.[1]);
    if (byId.get(desk)?.[0].profile !== 'table') continue;
    const patch = tabletopPatch(plate, shared, atlas, id, desk, rect);
    if (patch) patches.set(id, { patch, parent });
  }
  const compressed = new Set(),
    fringe = createFray(scene, byId),
    dents = createDents();
  if (studio?.continuous) await yieldToBrowser();
  const textiles = studio?.continuous ? await createTextiles(parts, yieldToBrowser) : null;
  if (studio?.continuous) await yieldToBrowser();
  const plaster = studio?.continuous ? createPlaster(parts, marks) : null;
  const furnishings = studio?.continuous ? createFurnishings(parts) : null;
  const devices = studio?.continuous ? createDevices(parts) : null;
  const brittle = studio?.continuous ? createBrittleDetails(parts) : null;
  // The 37 courses behind the lime coat need neither a draw nor a second
  // shadow while sealed. Keep their real meshes in picking and simulation.
  const courses = parts.filter((p) => p?.role === 'brick');
  const exposed = new Set();
  function reveal(point) {
    for (const brick of courses)
      if (!brick.shards && brick.box.distanceToPoint(point) < 0.53) {
        brick.mesh.visible = true;
        exposed.add(brick);
      }
  }
  const splinters = studio?.continuous ? createSplinters() : null;
  const windows = studio?.continuous ? parts.filter((p) => p?.role === 'window') : [];
  const chippedBeds = new Set();
  function mark(hit, now) {
    marked = true;
    if (hit.role === 'brick') reveal(hit.point);
    const detailed = brittle?.mark(hit, now);
    // Each cell keeps its original plate coordinates. Mark the surviving
    // glass, not a transparent quad spanning the hole or the next pane.
    if (
      hit.pane &&
      hit.broken &&
      !hit.rehit &&
      !hit.cut &&
      hit.shard === undefined &&
      (hit.role === 'window' || hit.role === 'showerScreen')
    )
      marks.add(hit);
    if (detailed || hit.pane) {
      if (hit.cut) marks.add(hit);
      return;
    }
    if (hit.shard === -1) {
      const bed = parts[hit.piece].backing;
      chippedBeds.add(bed);
      chipMortar(bed, hit.localPoint, hit.tool);
      return;
    }
    if (hit.plaster) {
      plaster.mark(hit);
      if (hit.plaster.open) reveal(hit.point);
      return;
    }
    if (!hit.scoring && devices?.mark(hit, now)) {
      if (hit.cut) marks.add(hit);
      return;
    }
    if ((hit.role === 'back' || hit.role === 'seat') && hit.profile === 'chair')
      textiles?.shake(hit.id, now, hit);
    if (hit.cut) {
      marks.add(hit);
      return;
    }
    furnishings?.mark(hit, now);
    if (hit.kind === 'wood' && !(hit.profile === 'chair' && hit.role === 'back'))
      splinters?.mark(parts[hit.piece], hit);
    marks.add(hit);
    if (hit.seam) {
      textiles.hit(parts[hit.piece], hit, now);
      return;
    }
    if (!hit.inward) return;
    const part = parts[hit.piece],
      whole = intact.get(hit.id);
    if (hit.kind === 'metal') {
      dents.hit(part, hit);
      if (whole) {
        const strike = { ...hit, dent: hit.wholeDent };
        dents.hit({ mesh: whole, fit: whole.matrix }, strike);
        hit.wholeDent = strike.dent;
      }
      return;
    }
    if (whole && !whole.visible) fringe.invalidate();
    if (whole) compressed.add(compressPadding(whole.geometry, whole.matrix, hit, 'wholeIndent'));
    compressed.add(compressPadding(part.mesh.geometry, part.fit, hit, 'indent'));
  }
  function clearMarks(restart = false) {
    marked = true;
    marks.clear();
    dents.clear();
    textiles?.clear();
    plaster?.clear();
    splinters?.clear();
    furnishings?.clear();
    devices?.clear();
    brittle?.clear();
    for (const brick of exposed) brick.mesh.visible = false;
    exposed.clear();
    if (restart) for (const brick of courses) resealBrick(brick.mesh.geometry);
    for (const bed of chippedBeds) if (bed.parent) resetMortar(bed);
    chippedBeds.clear();
    for (const attr of compressed) {
      attr.array.fill(0);
      attr.needsUpdate = true;
    }
    compressed.clear();
  }
  function setLight(fraction) {
    // Each fixture switches independently in refresh. Breaking a lamp cannot dim the sun.
    if (studio?.continuous) return;
    power.value = fraction;
    for (const [l, base] of lamps) {
      l.intensity = base * (l.isHemisphereLight ? 0.42 + 0.58 * fraction : 0.19 + 0.81 * fraction);
      if (l.isHemisphereLight)
        l.color.setRGB(0.56 + 0.44 * fraction, 0.71 + 0.25 * fraction, 1 - 0.075 * fraction);
    }
  }
  const restMatrices = new WeakMap();
  // While a whole object slides, the fixed photo camera can keep its actual silhouette,
  // grain and scars. The same projected displacement drives picking. Once it tips, breaks
  // or is seen from a different viewpoint only the moving 3D geometry is used.
  const layers = new Map(),
    projected = new Map(),
    cameraDelta = new T.Matrix3().setFromMatrix4(originalView);
  const delta = new T.Vector3();
  function movePhoto(id, pose) {
    const batch = byId.get(id);
    if (!batch[0].moved || batch.some((p) => p.free || p.loose)) return;
    let layer = layers.get(id);
    if (!layer) {
      const [x, y, right, bottom] = regions[id - 1].rect;
      const crop = new T.Vector4(x / 1600, y / 1000, right / 1600, bottom / 1000);
      const shift = new T.Vector4(0, 0, 1, 0);
      const box = new T.Box3();
      for (const p of batch) box.union(p.rest.box);
      const depth = -box.getCenter(delta).applyMatrix4(originalView).z;
      const support = batch[0].parent ?? -1;
      const mesh = new T.Mesh(plate.geometry, plateMaterial(shared, surfaces, id, crop, shift, support));
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.renderOrder = -98;
      plate.add(mesh);
      layer = { mesh, shift, depth, support };
      layers.set(id, layer);
    }
    delta.setFromMatrixPosition(pose).applyMatrix3(cameraDelta);
    const z = Math.max(0.1, layer.depth - delta.z),
      scale = layer.depth / z;
    layer.shift.set(
      (1 - scale) * 0.5 + (delta.x * canonical.focal) / (1600 * z),
      (1 - scale) * 0.5 - (delta.y * canonical.focal) / (1000 * z),
      scale,
      -delta.z,
    );
  }
  function transform(id, pose) {
    if (!studio) movePhoto(id, pose);
    for (const node of [intact.get(id), shadows.get(id), fixtures.get(id)]) {
      if (!node) continue;
      if (!restMatrices.has(node)) {
        if (node.matrixAutoUpdate) node.updateMatrix();
        node.matrixAutoUpdate = false;
        restMatrices.set(node, node.matrix.clone());
      }
      node.matrix.multiplyMatrices(pose, restMatrices.get(node));
      node.matrixWorldNeedsUpdate = true;
    }
  }
  const collectFinishes = studio?.continuous ? finishBatches(parts, actors) : null;
  function refresh() {
    fringe.invalidate();
    selected.length = fallen.length = 0;
    for (const [id, batch] of byId) {
      let dropped = 0;
      const moved = batch.some((p) => p.moved),
        free = batch.some((p) => p.free);
      const mountedPrint = !moved && batch.some((p) => p.role === 'print' && !p.loose);
      for (const p of batch) {
        // R: 64 vacated, 192 loose over a mounted print, 255 loose over empty space.
        state[p.index * 4] = p.loose ? (mountedPrint && p.role === 'pane' ? 192 : 255) : p.moved ? 64 : 0;
        if (p.loose) dropped++;
        if (p.shards) {
          for (const child of p.shards) {
            selected.push(child.mesh);
            fallen.push(child.mesh);
          }
          if (p.backing) selected.push(p.backing);
        } else {
          selected.push(p.mesh);
          if (p.loose || p.moved) fallen.push(p.mesh);
        }
      }
      const layer = layers.get(id),
        sliding = layer && moved && !free && !dropped;
      if (layer) {
        layer.mesh.visible = sliding;
        if (sliding) projected.set(id, layer);
        else projected.delete(id);
      }
      state[id * 4 + 1] = moved ? 255 : Math.round((dropped / batch.length) * 255);
      state[id * 4 + 2] =
        (fixtures.has(id) ? 128 : 0) + (moved ? 64 : 0) + (free ? 32 : 0) + (sliding ? 16 : 0);
      const whole = intact.get(id);
      if (whole) whole.visible = !dropped && !batch.some((p) => p.bored);
      for (const p of batch) {
        p.mesh.visible =
          !p.shards &&
          (p.fitting || !whole || !whole.visible) &&
          (p.role !== 'brick' || p.loose || exposed.has(p));
        p.mesh.castShadow = p.apartment
          ? !p.base.transparent && (!p.loose || p.size.lengthSq() > 0.0004)
          : !p.loose;
        p.mesh.material = p.loose && p.glazing ? p.glazing : p.base;
      }
      const shade = shadows.get(id);
      if (shade) shade.visible = !free && dropped < batch.length * 0.5;
    }
    for (const { id, lamp, parts, intensity, glow } of bulbs) {
      const on = powered(parts);
      lamp.intensity = on ? intensity : 0;
      for (const p of glow) p.base.emissiveIntensity = on && !p.loose ? 1 : 0;
      if (lamp.intensity) state[id * 4 + 2] |= 1;
    }
    for (const [id, { patch, parent }] of patches) {
      const desk = patch.material.uniforms.desk.value;
      patch.visible = !!state[id * 4 + 1] && !state[desk * 4 + 1] && !state[parent * 4 + 1];
      if (patch.visible) state[id * 4 + 2] |= patch.material.defines.LAYERED ? 4 : 8;
    }
    collectFinishes?.();
    flags.needsUpdate = true;
  }
  setLight(1);
  refresh();
  function setMode(mode) {
    shell.visible = mode === 'room' || mode === 'walk';
    if (finish) finish.visible = mode === 'walk';
    plate.visible = mode === 'photo';
    shared.photoMode.value = Number(plate.visible);
    for (const p of parts) {
      if (!p || p.loose) continue;
      p.mesh.matrix.copy(p.fit);
      p.mesh.matrixWorldNeedsUpdate = true;
    }
    scene.updateMatrixWorld(true);
  }
  return {
    parts,
    byId,
    selected,
    fallen,
    projected,
    bindPose,
    originalView,
    shell,
    optics,
    pulse,
    tick,
    refresh,
    transform,
    setLight,
    setMode,
    power,
    atlas,
    offsets,
    mark,
    clearMarks,
    keyRows,
    textiles,
    devices,
    windows,
    cutCache: studio?.fragments.bind ? studio.fragments : null,
    scenery: studio?.scenery,
    rear,
    sills,
    shadowDirection,
    depthStep,
    lens: canonical.focal,
    colors: recipe.colors,
    box: layout.box,
  };
}
