import * as T from 'three';
import { createRng } from '../util/rng.js';

// The phone and computer have no UVs. Recover the plane from a broad triangle,
// using the backing plate rather than the camera to choose the emitting side.
function panelFrame(p, batch) {
  const {
    attributes: { position },
    index,
  } = p.mesh.geometry;
  const a = new T.Vector3(),
    b = new T.Vector3(),
    c = new T.Vector3(),
    cross = new T.Vector3();
  const n = new T.Vector3(),
    u = new T.Vector3();
  let area = 0;
  for (let i = 0; i < index.count; i += 3) {
    a.fromBufferAttribute(position, index.getX(i));
    b.fromBufferAttribute(position, index.getX(i + 1)).sub(a);
    c.fromBufferAttribute(position, index.getX(i + 2)).sub(a);
    cross.crossVectors(b, c);
    if (cross.lengthSq() <= area) continue;
    area = cross.lengthSq();
    n.copy(cross).normalize();
    // A phone lying on its back has no meaningful world up. Its short edge is across the keys.
    u.copy(b.lengthSq() < c.lengthSq() ? b : c);
    b.sub(c);
    if (b.lengthSq() < u.lengthSq()) u.copy(b);
  }
  let gap = Infinity;
  for (const q of batch) {
    if (q === p || q.size.lengthSq() < p.size.lengthSq() * 0.7) continue;
    const d = n.dot(a.subVectors(p.center, q.center));
    if (Math.abs(d) < Math.abs(gap)) gap = d;
  }
  if (gap < 0) n.negate();
  if (Math.abs(n.y) < 0.98) u.set(n.z, 0, -n.x);
  u.normalize();
  const v = new T.Vector3().crossVectors(n, u);
  let left = Infinity,
    right = -Infinity,
    bottom = Infinity,
    top = -Infinity,
    front = -Infinity,
    back = Infinity;
  for (let i = 0; i < position.count; i++) {
    a.fromBufferAttribute(position, i);
    const x = u.dot(a),
      y = v.dot(a),
      z = n.dot(a);
    left = Math.min(left, x);
    right = Math.max(right, x);
    bottom = Math.min(bottom, y);
    top = Math.max(top, y);
    front = Math.max(front, z);
    back = Math.min(back, z);
  }
  const origin = u.clone().multiplyScalar(left).addScaledVector(v, bottom).addScaledVector(n, front);
  const width = right - left,
    height = top - bottom;
  const density = T.MathUtils.clamp(610 / Math.max(width, height), 1200, 3400);
  return { origin, u, v, n, width, height, thickness: front - back, density };
}

// Store coverage rather than colour. A dark edge and a narrow reflective one
// survive mip filtering independently, even across a new cut of the parent mesh.
function star({ data, width, height }, x, y, size, rng) {
  function line(ax, ay, bx, by, weight) {
    const steps = Math.ceil(Math.hypot(bx - ax, by - ay)) || 1;
    const dx = (bx - ax) / steps,
      dy = (by - ay) / steps;
    const shine = weight * (0.34 + 0.66 * rng());
    for (let i = 0; i <= steps; i++, ax += dx, ay += dy) {
      const ix = Math.floor(ax),
        iy = Math.floor(ay);
      for (let j = iy - 1; j <= iy + 1; j++)
        for (let k = ix - 1; k <= ix + 1; k++) {
          if (k < 0 || k >= width || j < 0 || j >= height) continue;
          const t = 4 * (j * width + k),
            d = (k + 0.5 - ax) ** 2 + (j + 0.5 - ay) ** 2;
          data[t] = Math.max(data[t], weight * Math.max(0, 1 - d * 0.43));
          data[t + 1] = Math.max(data[t + 1], shine * Math.max(0, 1 - d * 0.94));
        }
    }
  }
  const count = 14 + Math.floor(6 * rng()),
    rotation = rng() * 6.28;
  const rings = [];
  for (let i = 0; i < count; i++) {
    let angle = rotation + ((i + 0.62 * rng()) * 2 * Math.PI) / count;
    const length = (i % 5 === 0 ? 4.2 + 2.6 * rng() : 0.95 + 2.4 * rng()) * size;
    let px = x,
      py = y;
    const ray = [];
    rings.push(ray);
    for (let j = 0; j < 30; j++) {
      const t = (j + 1) / 30,
        r = length * t * (0.28 + 0.72 * t);
      angle += (rng() - 0.5) * 0.084;
      const q = angle + (rng() - 0.5) * 0.049;
      const bx = x + Math.cos(q) * r,
        by = y + Math.sin(q) * r;
      line(px, py, bx, by, (1 - t * 0.91) * (i % 3 ? 232 : 176));
      if (j < 14) ray.push([bx, by]);
      if (bx < 0 || by < 0 || bx >= width || by >= height) break;
      px = bx;
      py = by;
      if (j < 5 || j > 20 || rng() > 0.105) continue;
      let sx = px,
        sy = py;
      const branch = q + (rng() < 0.5 ? 1 : -1) * (0.28 + 0.56 * rng());
      for (let f = 0; f < 9; f++) {
        const a = branch + 0.49 * (rng() - 0.5),
          l = size * (0.022 + 0.135 * rng());
        const ex = sx + l * Math.cos(a),
          ey = sy + l * Math.sin(a);
        line(sx, sy, ex, ey, 128 - 11 * f);
        sx = ex;
        sy = ey;
      }
    }
  }
  // Arrest lines run between actual points on neighbouring primary cracks.
  for (let i = 0; i < count; i++)
    for (let j = 0; j < 4; j++) {
      if (rng() < j * 0.19) continue;
      const k = 1 + 3 * j + Math.floor(2 * rng()),
        a = rings[i][k],
        b = rings[(i + 1) % count][k];
      if (!a || !b) continue;
      const mx = (a[0] + b[0]) * 0.5 + 0.087 * size * (rng() - 0.5),
        my = (a[1] + b[1]) * 0.5 + 0.087 * size * (rng() - 0.5);
      line(...a, mx, my, 163 - j * 17);
      line(mx, my, ...b, 147 - j * 16);
    }
  // Powdered facets scatter light even after the driver goes dark. Vary the
  // density and direction inside the contact rather than filling a disk.
  for (let i = 0; i < 92; i++) {
    const a = rng() * 2 * Math.PI,
      r = size * 0.46 * rng() ** 1.45;
    const ax = x + r * Math.cos(a),
      ay = y + r * Math.sin(a),
      l = size * (0.024 + 0.12 * rng());
    const turn = a + (rng() - 0.5) * 3.7;
    line(ax, ay, ax + l * Math.cos(turn), ay + l * Math.sin(turn), 154 + 101 * rng());
  }
}

// The polygon that opens the film in the shader is also the root of the little
// scales still bonded along its perimeter. Keep the guide and film masks separate.
function peel(frame, { data, width, height }, x, y, size, guide, rng) {
  const { origin, u, v, n, density, thickness } = frame;
  const channel = guide ? 3 : 2,
    count = 27,
    step = (2 * Math.PI) / count;
  const radius = Array.from({ length: count }, () => size * (0.57 + 0.58 * rng()));
  const points = [];
  function vertex(px, py, h) {
    const p = origin
      .clone()
      .addScaledVector(u, px / density)
      .addScaledVector(v, py / density)
      .addScaledVector(n, h);
    points.push(p.x, p.y, p.z);
  }
  for (let i = 0; i < count; i++) {
    const a = i * step,
      b = a + step,
      l = radius[i],
      r = radius[(i + 1) % count];
    const ax = Math.cos(a) * l,
      ay = Math.sin(a) * l,
      bx = Math.cos(b) * r,
      by = Math.sin(b) * r;
    const det = ax * by - ay * bx;
    const x0 = Math.max(0, Math.floor(x + Math.min(0, ax, bx))),
      x1 = Math.min(width, Math.ceil(x + Math.max(0, ax, bx)));
    const y0 = Math.max(0, Math.floor(y + Math.min(0, ay, by))),
      y1 = Math.min(height, Math.ceil(y + Math.max(0, ay, by)));
    for (let j = y0; j < y1; j++)
      for (let k = x0; k < x1; k++) {
        const dx = k + 0.5 - x,
          dy = j + 0.5 - y,
          s = dx * by - dy * bx,
          t = dy * ax - dx * ay;
        if (s >= 0 && t >= 0 && s + t <= det) {
          const at = 4 * (j * width + k);
          if (!guide || data[at + 2]) data[at + channel] = 255;
        }
      }
    if (guide || rng() < 0.33) continue;
    const tx = x + (ax + bx) * (0.62 + 0.43 * rng()),
      ty = y + (ay + by) * (0.62 + 0.43 * rng());
    if (
      Math.min(tx, x + ax, x + bx, ty, y + ay, y + by) < 2 ||
      Math.max(tx, x + ax, x + bx) > width - 2 ||
      Math.max(ty, y + ay, y + by) > height - 2
    )
      continue;
    const high = thickness * (0.35 + 1.12 * rng());
    vertex(x + ax, y + ay, high);
    vertex(x + bx, y + by, high * 0.29);
    vertex(tx, ty, 0.00012);
    vertex(x + ax, y + ay, high);
    vertex(x + bx, y + by, high * 0.29);
    vertex(x + ax, y + ay, 0);
  }
  if (!points.length) return;
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(points, 3));
  g.computeVertexNormals();
  return g;
}

const declarations = `
  uniform sampler2D filmMask;
  uniform vec3 filmOrigin, filmAcross, filmUp;
  uniform vec4 filmPlane, filmSize, filmState;
  uniform vec2 filmTiming;
  uniform bool filmGuide;
  uniform vec4 filmHits[4];
`;
// Grease alters the reflection before the LCD fails, not its emitted
// picture. Keep each print on the original glass when a panel tilts.
const fingerprints = `
  #ifdef TOUCH_GLASS
    vec3 offset=restPoint-filmOrigin;
    vec2 hand=vec2(dot(offset,filmAcross),dot(offset,filmUp));
    vec2 size=1./(filmSize.xy*filmSize.z);
    vec2 centre=vec2(max(.5*size.x,size.x-.064),min(.5*size.y,.075));
    vec2 stamp=(hand-centre)/vec2(.086,.121)+.5;
    float oil=texture2D(contactRelief,clamp(stamp,.001,.999)).g;
    if(!filmGuide&&dot(offset,filmPlane.xyz)>-filmPlane.w){
      oil*=exterior*(1.-paintCover)*(1.-wear);
      roughnessFactor+=.295*oil;
      diffuseColor.rgb+=vec3(.021,.018,.014)*oil;
    }
  #endif
  #include <lights_physical_fragment>`;
const laminate = `
  vec3 filmPoint=restPoint-filmOrigin;
  if(filmState.x<.5){
    if(filmState.y<1.)outgoingLight=mix(totalSpecular+.018*totalDiffuse,outgoingLight,filmState.y);
  }else if(exterior>.5&&dot(filmPoint,filmPlane.xyz)>-filmPlane.w){
    vec2 at=vec2(dot(filmPoint,filmAcross),dot(filmPoint,filmUp));
    vec2 tex=at*filmSize.xy;
    vec4 damage=texture2D(filmMask,tex);
    vec3 glass=totalSpecular+.018*totalDiffuse;
    outgoingLight=mix(glass,outgoingLight,filmState.y);
    // After the brief driver pulse the great majority of a TV only needs
    // its reflection. Don't evaluate the ink field over the whole screen.
    bool localDamage=filmGuide||filmState.z>0.||damage.r>0.||damage.b>0.;
    for(int i=0;i<4;i++){
      if(localDamage||float(i)>=filmState.x)break;
      vec2 delta=(at-filmHits[i].xy)*filmSize.w;
      localDamage=dot(delta,delta)<5.;
    }
    if(localDamage){
      // Failed row/column drivers, on the panel lattice, not the view's pixels.
      vec2 cell=floor(at*filmSize.z);
      float row=grit(vec2(11.,cell.y)),col=grit(vec2(cell.x,37.));
      vec3 signal=vec3(0.);
      float ink=0.,crush=0.;
      float wobble=pulp(at*filmSize.w*4.2)+.28*pulp(at*filmSize.w*17.);
      for(int i=0;i<4;i++){
        if(float(i)>=filmState.x)break;
        vec4 spot=filmHits[i];
        vec2 q=(at-spot.xy)*filmSize.w;
        float spread=smoothstep(.045,1.14*filmTiming.x,spot.z);
        float echo=filmTiming.y>0.?smoothstep(filmTiming.y,filmTiming.y+.38,spot.z):spread;
        // Asymmetric liquid crystal bruise grows to one side of the strike.
        float leak=length(vec2(q.x*.91,q.y+.16*q.x))+.43*wobble;
        float lobe=length((q-vec2(-.74,.18)*echo)*vec2(.95,1.54))+.37*wobble;
        float radius=(.26+.77*spread+.18*echo)*spot.w;
        ink=max(ink,1.-smoothstep(radius-.045,radius+.024,min(leak,lobe+.22)));
        crush=max(crush,1.-smoothstep(.09,.78,length(q)));
        // Only a few broken conductors light up. The discharge decays even
        // when the first dent hasn't ruptured the supply to the entire set.
        if(filmState.z>0.){
          float column=step(.85,col)*(1.-smoothstep(.08,.57,abs(q.x)));
          float band=step(.94,row)*(1.-smoothstep(.04,.33,abs(q.y)));
          vec3 rgb=col>.94?vec3(.72,.28,.27):vec3(.19,.48,.62);
          vec3 lines=rgb*column*(q.y>0.?.85:.18)+vec3(.37,.49,.59)*band*.31;
          float flicker=grit(vec2(floor(cell.y/9.),floor(spot.z*27.)));
          signal=max(signal,lines*(.21+.63*flicker)*(1.-smoothstep(.035,.32,spot.z)));
        }
      }
      // Keep the window on the front surface when the picture dies. The
      // guide behind a physical hole is bruised, not a second live display.
      outgoingLight+=filmState.z*signal;
      outgoingLight=mix(outgoingLight,vec3(.0009,.0011,.0012)+.86*totalSpecular,ink);
      vec3 backing=vec3(.046,.051,.049)*(.34+.52*wobble+.17*row)+.12*totalSpecular;
      backing=mix(backing,vec3(.008,.009,.01)*(.36+col+.57*row),damage.a);
      outgoingLight=mix(outgoingLight,backing,filmGuide?1.:damage.b);
      float lip=damage.g*(.13+.43*grazing+.11*col+crush*(.53+.58*row));
      outgoingLight=outgoingLight*(1.-.92*damage.r)+vec3(.91,.96,1.)*lip;
    }
  }
`;

export function shadeDisplay(s) {
  s.fragmentShader =
    declarations +
    s.fragmentShader
      .replace('#include <lights_physical_fragment>', fingerprints)
      .replace('#include <opaque_fragment>', laminate + '\n#include <opaque_fragment>');
}

export function displayFilm(p, batch) {
  const frame = panelFrame(p, batch),
    { origin, u, v, n, width, height, density, thickness } = frame;
  const w = Math.ceil(width * density),
    h = Math.ceil(height * density),
    radius = Math.min(0.03, Math.min(width, height) * 0.145);
  const state = new T.Vector4(0, 1, 0, 0),
    spots = Array.from({ length: 4 }, () => new T.Vector4());
  const mask = { value: null },
    starts = [],
    flakes = [];
  const guide = batch.find((q) => q.role === 'lightGuide');
  function bind(layer) {
    const base = layer.base,
      mat = base.clone();
    const plane = origin.clone();
    if (layer !== p) {
      const { position } = layer.mesh.geometry.attributes;
      let front = -Infinity;
      for (let i = 0; i < position.count; i++)
        front = Math.max(front, n.dot(plane.fromBufferAttribute(position, i)));
      plane.copy(origin).addScaledVector(n, front - n.dot(origin));
    }
    Object.assign(mat.defines, base.defines);
    mat.defaultAttributeValues = base.defaultAttributeValues;
    mat.customProgramCacheKey = () => base.customProgramCacheKey() + '-laminate';
    mat.onBeforeCompile = (s) => {
      base.onBeforeCompile(s);
      Object.assign(s.uniforms, {
        filmMask: mask,
        filmOrigin: { value: plane },
        filmAcross: { value: u },
        filmUp: { value: v },
        filmSize: { value: new T.Vector4(density / w, density / h, density, 1 / radius) },
        filmPlane: { value: new T.Vector4(...n, thickness * 0.21) },
        filmTiming: { value: new T.Vector2(p.motion?.tail ?? 1, p.motion?.echo ?? 0) },
        filmGuide: { value: layer !== p },
        filmHits: { value: spots },
        filmState: { value: state },
      });
      shadeDisplay(s);
    };
    layer.mesh.material = layer.base = mat;
    // Loose scales inherit the original finish, not the active driver fault.
    return base;
  }
  const glassBase = bind(p),
    guideBase = guide && bind(guide);
  let looseGlass;
  const delta = new T.Vector3();
  let chips, short;
  function contact(hit, project = false) {
    delta.subVectors(hit.localPoint, origin);
    if (!project && delta.dot(n) < -thickness * 0.58) return;
    const x = T.MathUtils.clamp(delta.dot(u) * density, 0, w - 1),
      y = T.MathUtils.clamp(delta.dot(v) * density, 0, h - 1);
    const i = 4 * (Math.floor(y) * w + Math.floor(x));
    const guide = mask.value?.image.data[i + 2] === 255;
    hit.film = { x, y, guide };
    hit.scatter = guide ? 4 : state.x ? 11 : 0;
    hit.effect = guide
      ? 'Light guide fractured'
      : state.x
        ? 'Front glass flaked off'
        : 'Display cracked · pixels bleeding';
  }
  function mark(hit, now) {
    if (hit.electric) short = now ?? -10;
    if (!hit.film) return;
    if (!mask.value) {
      const texture = (mask.value = new T.DataTexture(new Uint8Array(4 * w * h), w, h));
      texture.generateMipmaps = true;
      texture.minFilter = T.LinearMipmapLinearFilter;
      texture.magFilter = T.LinearFilter;
    }
    const { x, y, guide } = hit.film,
      rng = createRng(hit.seed),
      size = radius * density;
    const image = mask.value.image;
    star(image, x, y, size * (state.x ? 0.73 : 1), rng);
    if (state.x && !hit.film.physical) {
      const g = peel(frame, image, x, y, size * (guide ? 0.58 : 0.92), guide, rng);
      if (g) {
        chips ??= new T.MeshStandardMaterial({
          color: 0x9bb6c1,
          roughness: 0.17,
          metalness: 0.43,
          side: T.DoubleSide,
        });
        const mesh = new T.Mesh(g, chips);
        p.mesh.add(mesh);
        flakes.push(mesh);
      }
    }
    if (state.x === spots.length) {
      spots.push(spots.shift());
      starts.shift();
      state.x--;
    }
    spots[state.x].set(x / density, y / density, now === undefined ? 2 : 0, 0.88 + 0.25 * rng());
    starts[state.x++] = now ?? -10;
    mask.value.needsUpdate = true;
  }
  function tick(now) {
    for (let i = 0; i < state.x; i++) spots[i].z = Math.min(2, now - starts[i]);
    const age = now - short;
    state.y =
      p.free || (p.loose && !p.shards)
        ? 0
        : short === undefined
          ? 1
          : age >= 0.32
            ? 0
            : (1 - T.MathUtils.smoothstep(age, 0.015, 0.32)) * (0.43 + 0.57 * Math.cos(age * 42) ** 2);
    state.z = state.x && spots[state.x - 1].z < 0.32 ? state.y : 0;
  }
  function sync() {
    if (p.shards && !looseGlass) {
      // A separated polarizer can't carry its piece of the standby picture.
      looseGlass = glassBase.clone();
      looseGlass.map = null;
      looseGlass.color.setHex(0x131618);
      looseGlass.emissiveIntensity = 0;
      Object.assign(looseGlass.defines, glassBase.defines);
      // Only the live laminate samples fingerprints. Its unused flag would
      // force a new GPU program instead of reusing the untextured room finish.
      delete looseGlass.defines.TOUCH_GLASS;
      looseGlass.defaultAttributeValues = glassBase.defaultAttributeValues;
      looseGlass.onBeforeCompile = glassBase.onBeforeCompile;
      looseGlass.customProgramCacheKey = glassBase.customProgramCacheKey;
    }
    for (const q of p.shards ?? []) q.mesh.material = q.loose ? looseGlass : p.base;
    for (const q of guide?.shards ?? []) q.mesh.material = q.loose ? guideBase : guide.base;
  }
  function clear() {
    if (state.x) {
      mask.value.image.data.fill(0);
      mask.value.needsUpdate = true;
    }
    for (const mesh of flakes) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
    }
    flakes.length = 0;
    short = undefined;
    state.set(0, 1, 0, 0);
  }
  return { contact, mark, tick, clear, sync, axis: u, frame };
}
