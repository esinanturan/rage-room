import * as THREE from 'three';
import { createViewArm } from './view-arm.js';

const W = 1600,
  H = 1000;
const WIND = 0.065,
  HIT = 0.156,
  BOUNCE = 0.222,
  END = 0.412;
export const swingTiming = { contact: HIT, recovery: END };
const RADIUS = 43,
  HIT_WIDTH = 0.9,
  HIT_TILT = 0.74;

// Local Y runs along the grain. Y = 0 is the cylindrical part that touches
// the selected point, not the very end of the rounded crown.
function bat(light) {
  const profile = [
    [0, -706],
    [22, -706],
    [27, -702],
    [27, -690],
    [20, -686],
    [18, -674],
    [18, -399],
    [19, -394],
    [19, -386],
    [16, -384],
    [17, -367],
    [20, -319],
    [30, -214],
    [38, -124],
    [42, -56],
    [RADIUS, -24],
    [RADIUS, 71],
    [42.5, 78],
    [41, 82],
    [38, 85],
    [33, 87],
    [25, 88],
    [0, 88],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const material = new THREE.ShaderMaterial({
    uniforms: { light },
    vertexShader: `
      varying vec3 p, n;
      varying vec2 axis;
      varying vec3 tangent;
      void main() {
        p = position;
        n = normalMatrix * normal;
        axis = normalize(modelViewMatrix[1].xy);
        tangent = normalMatrix * vec3(normal.z, 0., -normal.x);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      uniform float light;
      varying vec3 p, n;
      varying vec2 axis;
      varying vec3 tangent;
      float hash(vec2 v) {
        vec3 q = fract(v.xyx * vec3(.1031, .1030, .0973));
        q += dot(q, q.yzx + 33.33);
        return fract((q.x + q.y) * q.z);
      }
      float noise(vec2 v) {
        vec2 i = floor(v), f = fract(v);
        f = f * f * (3. - 2. * f);
        return mix(mix(hash(i), hash(i + vec2(1,0)), f.x),
                   mix(hash(i + vec2(0,1)), hash(i + 1.), f.x), f.y);
      }
      void main() {
        // Eccentric growth rings intersect the taper, so the grain opens
        // into cathedrals and continues across the end of the wood.
        float y = p.y;
        float ring = length(p.xz + vec2(28. + 2.4 * sin(.022*y), 37. + .045*y));
        ring += .75 * noise(vec2(ring * .25, .05*y)) + 1.7 * noise(vec2(.13*p.x, .009*y));
        float fiber = noise(vec2(2.8*ring, .11*y));
        float pore = hash(floor(p.xy * 1.4));
        float line = smoothstep(.62, 1., sin(ring * 1.38 + .5 * fiber));
        float value = .74 + .2*noise(vec2(.35*ring, .01*y)) + .14*fiber - .14*line + .06*pore;
        vec3 color = vec3(.8, .345, .105) * value * value;
        float stripe = abs(y - 45.), aa = .5 * fwidth(y);
        vec3 band = mix(vec3(.46, .023, .012), vec3(.96, .73, .4), smoothstep(9.-aa,9.+aa,stripe));
        band *= .2 + .8 * smoothstep(1.-aa,1.+aa,abs(stripe-11.));
        color = mix(band * (.85 + .15*value), color, smoothstep(15.-aa,15.+aa,stripe));
        color = mix(vec3(.79, .52, .23), color, smoothstep(5.-aa,5.+aa,abs(y + 362.)));
        float shine = .86 + .16*fiber + .08*pore;
        if (y < -384. && y > -688.) {
          float turn = fract(y/21. + atan(p.z, p.x)/6.28318);
          float seam = min(turn, 1.-turn);
          float wear = noise(p.xy*.22) * pore;
          color = vec3(.026, .024, .024) * (.45 + 1.5*wear + .7*turn);
          color *= .28 + .72*smoothstep(0., .09, seam);
          color += vec3(.034, .025, .018) * (1.-smoothstep(.01, .06, abs(turn-.1)));
          shine = .09 + .25*wear;
        }
        vec3 N = normalize(n);
        float crosswise = dot(N.xy, vec2(axis.y, -axis.x));
        float key = max(0., dot(N, normalize(vec3(-.88, .22, .42))));
        vec3 diffuse = vec3(.21,.175,.13) + vec3(1.07,1.01,.97)*key + .16*N.z;
        // The long window reflection tracks the curved surface as it rolls.
        float window = crosswise + .42 + .23*N.y;
        float rim = pow(1.-max(0., N.z), 4.);
        vec3 spec = vec3(1.,.94,.85) * (.12*exp(-16.*window*window) + .31*exp(-325.*window*window))
                  + vec3(.23,.27,.34) * rim;
        vec3 surface = color * diffuse + shine * spec;
        // Round silver nail-head ornaments. The relief, bevel and contact
        // shadows live entirely in the finish, preserving the silhouette.
        if (y > -90. && y < 25.) {
          float row = floor((25.-y)/38.);
          float around = atan(p.x,p.z) * (7./6.28318) + .5*row;
          vec2 q = vec2((fract(around+.5)-.5)*38., y-6.+38.*row);
          float variant = hash(vec2(mod(floor(around+.5),7.), row));
          float d = length(q), radius = 10. + variant;
          float edge = clamp(fwidth(d)*.55, .35, 2.);
          float shade = length(q - vec2(1.3,-2.));
          surface *= .26 + .74*smoothstep(radius-1., radius+4., shade);
          float bevel = smoothstep(radius-3.4, radius-.4, d);
          vec3 T = normalize(tangent), B = cross(N,T);
          vec3 dome = normalize(N + (T*q.x+B*q.y)*(.032+.108*bevel));
          vec3 reflection = reflect(vec3(0.,0.,-1.), dome);
          float sky = smoothstep(-.22, .09, reflection.y + .13*reflection.x);
          vec3 silver = mix(vec3(.105,.085,.074), vec3(.68,.78,.91), sky);
          float spot = max(0., dot(dome, normalize(vec3(-.53+.28*variant,.54,1.))));
          silver *= (.7+.21*variant+.13*pore) * (1.-.48*bevel);
          silver += vec3(1.,.97,.91) * (1.6*pow(spot,36.) + .46*bevel*key);
          silver += .13 * (1.-smoothstep(.2,1.7,abs(d-radius+2.7)));
          surface = mix(silver, surface, smoothstep(radius-edge,radius+edge,d));
        }
        gl_FragColor = vec4(surface * light, 1.);
        #include <colorspace_fragment>
      }`,
  });
  return new THREE.Mesh(new THREE.LatheGeometry(profile, 48), material);
}

// Sweep padded leather sections and their piping into a single glove mesh.
// Each cross section is [x, y, z, half-width, thickness] in grip space.
function glove(light) {
  const positions = [],
    colors = [],
    indices = [],
    wrist = [];
  let sleeve = true;
  const sides = 16;
  function pad(tint, sections) {
    const color = new THREE.Color(tint);
    for (let i = 0; i < sections.length; i++) {
      const [x, y, z, r, depth = r] = sections[i];
      const prev = sections[Math.max(0, i - 1)],
        next = sections[Math.min(i + 1, sections.length - 1)];
      const angle = Math.atan2(next[1] - prev[1], next[0] - prev[0]);
      const start = positions.length / 3;
      for (let j = 0; j < sides; j++) {
        const theta = (j * 2 * Math.PI) / sides,
          d = Math.cos(theta) * r;
        positions.push(x - Math.sin(angle) * d, y + Math.cos(angle) * d, z + Math.sin(theta) * depth);
        colors.push(color.r, color.g, color.b);
        wrist.push(Number(sleeve));
        if (!i) continue;
        const a = start + j,
          b = start + ((j + 1) % sides);
        indices.push(a - sides, b - sides, a, a, b - sides, b);
      }
    }
  }

  const leather = 0x342e2a,
    suede = 0x50423a,
    trim = 0x201d1b;
  // Sleeve, ribbed wrist closure and the palm behind the curled fingers.
  pad(0x303b42, [
    [24, -20, -10, 39],
    [45, -67, -8, 42],
    [49, -78, -8, 49],
    [53, -86, -8, 51],
    [60, -98, -8, 46],
    [62, -107, -7, 52],
    [68, -116, -7, 54],
    [74, -133, -7, 50],
    [80, -144, -8, 57],
    [89, -161, -8, 53],
    [156, -326, -8, 65],
  ]);
  pad(trim, [
    [24, -21, 0, 40],
    [34, -41, 0, 47],
    [43, -63, 0, 47],
    [49, -73, 0, 42],
  ]);
  pad(0x954329, [
    [40, -54, 0, 47],
    [41, -57, 0, 48],
    [42, -60, 0, 47],
  ]);
  pad(0x544943, [
    [44, -65, 0, 46],
    [45, -66, 0, 47],
    [46, -68, 0, 46],
  ]);
  sleeve = false;
  pad(leather, [
    [7, 58, 0, 4],
    [9, 49, 0, 31, 16],
    [15, 35, 0, 43, 22],
    [16, 19, 0, 50, 25],
    [17, 1, 0, 52, 28],
    [18, -27, 0, 49, 25],
    [24, -45, 0, 39, 22],
    [27, -53, 0, 26, 17],
  ]);
  for (let i = 0; i < 4; i++) {
    const y = 43 - i * 27,
      x = i * i * 0.85,
      r = i === 3 ? 12 : 14;
    pad(leather, [
      [x - 40, y + 3, 4, 0],
      [x - 39, y + 3, 8, r * 0.45],
      [x - 36, y + 3, 15, r * 0.79],
      [x - 30, y + 2, 21, r * 0.96],
      [x - 22, y + 2, 25, r],
      [x - 12, y + 1, 27, r + 1],
      [x - 1, y, 26, r - 1],
      [x + 10, y - 1, 24, r],
      [x + 30, y - 2, 8, r],
      [x + 37, y - 5, 0, 0],
    ]);
    pad(suede, [
      [x - 35, y + 4, 21, 1],
      [x - 29, y + 3, 30, r * 0.61, 3],
      [x - 16, y + 2, 38, r * 0.7, 4],
      [x - 10, y + 1, 39, r * 0.63, 3],
      [x - 7, y, 36, 1],
    ]);
  }
  // Opposed thumb, inner pad and raised seam.
  pad(leather, [
    [-21, 15, 41, 0],
    [-19, 22, 45, 11],
    [-10, 32, 48, 15],
    [6, 39, 50, 16],
    [20, 36, 47, 17],
    [32, 25, 39, 20],
    [41, 5, 30, 24],
    [39, -17, 27, 23],
    [34, -38, 16, 12],
  ]);
  pad(suede, [
    [-19, 22, 53, 1],
    [-12, 30, 60, 10, 4],
    [4, 38, 62, 11, 5],
    [13, 37, 61, 8, 3],
    [17, 36, 59, 1],
  ]);
  pad(trim, [
    [12, 23, 56, 1.4],
    [19, 23, 60, 1.5],
    [29, 29, 57, 1.5],
    [32, 37, 51, 1.3],
  ]);
  pad(0x9a3022, [
    [33, 37, 51, 1],
    [39, 28, 53, 2],
    [48, 11, 51, 2],
    [53, -6, 48, 2],
    [52, -23, 43, 1],
  ]);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('wrist', new THREE.Uint8BufferAttribute(wrist, 1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return new THREE.Mesh(
    geometry,
    new THREE.ShaderMaterial({
      uniforms: { light, bend: { value: 0 }, squeeze: { value: 0 } },
      vertexColors: true,
      vertexShader: `
      varying vec3 p, n, tint;
      attribute float wrist;
      uniform float bend, squeeze;
      void main() {
        p = position;
        vec3 q = p;
        n = normal;
        if (wrist > .5) {
          vec2 pivot = vec2(24., -20.);
          float angle = bend * smoothstep(0., 68., length(q.xy-pivot));
          mat2 joint = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
          q.xy = pivot + joint * (q.xy - pivot);
          n.xy = joint * n.xy;
        } else {
          // Close the fingertips before the thumb. Keep the palm planted.
          float thumb = smoothstep(38., 53., p.z);
          float curl = smoothstep(4., 37., -p.x);
          q.x += squeeze * (3.6*curl - 2.4*thumb);
          q.y -= squeeze * (1.5*curl + 3.5*thumb);
          q.z -= squeeze * (2.3*curl + 1.3*thumb);
        }
        n = normalMatrix * n;
        tint = color;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(q, 1.);
      }`,
      fragmentShader: `
      uniform float light;
      varying vec3 p, n, tint;
      void main() {
        vec3 N = normalize(n);
        float key = max(0., dot(N, normalize(vec3(-.55,.85,.66))));
        float grain = fract(52.982 * fract(dot(floor(p.xy*1.6), vec2(.06711,.00584))));
        float cuff = 1.-smoothstep(-74.,-68.,p.y);
        float rib = .5+.5*sin(p.x*1.72+.74*p.y+.16*p.z);
        float gloss = pow(max(0., dot(N, normalize(vec3(-.41,.5,1.)))), 11.+9.*grain);
        float rim = pow(1.-clamp(N.z,0.,1.), 3.);
        vec3 rgb = tint*(.38 + 1.14*key) + vec3(.071,.064,.056)*gloss*(1.-.7*cuff);
        rgb += vec3(.032,.039,.052)*rim;
        rgb *= mix(.83+.31*grain,.76+.22*rib+.19*grain,cuff);
        gl_FragColor = vec4(rgb * light, 1.);
        #include <colorspace_fragment>
      }`,
    }),
  );
}

// A single soft sweep between recent poses instead of ghost copies of the bat.
function trail() {
  const geometry = new THREE.PlaneGeometry(1, 1, 3, 1);
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    uniforms: { strength: { value: 0 } },
    vertexShader: `
      varying vec2 v;
      void main() {
        v = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      varying vec2 v;
      uniform float strength;
      void main() {
        float a = v.x*v.x * v.y * smoothstep(0., .15, 1.-v.y);
        gl_FragColor = vec4(1., .72, .42, strength*a);
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

function createBat() {
  const camera = new THREE.OrthographicCamera(0, W, H, 0, -4000, 4000);
  const scene = new THREE.Scene(),
    light = { value: 1 };
  const prop = bat(light),
    hand = glove(light),
    sweep = trail();
  scene.add(sweep, prop, hand);
  prop.matrixAutoUpdate = false;

  // Screen-space barrel centre, roll from upright, tilt away from the camera.
  const rest = new THREE.Vector4();
  const wind = new THREE.Vector4(),
    hit = new THREE.Vector4(),
    follow = new THREE.Vector4();
  const pose = new THREE.Vector4();
  // Four arcs share the same contact frame. The two offsets bend the incoming curve,
  // the last two the return, without shifting either endpoint.
  const arcs = [
    { wind: [1530, 485, 0.13, 0.16], roll: 0.06, bend: [35, -98], exit: [-34, 86], return: [-15, 181] },
    { wind: [1035, 823, 0.84, 0.49], roll: 0.38, bend: [-94, 91], exit: [96, -43], return: [113, 64] },
    { wind: [1060, 121, 0.04, 0.23], roll: -0.47, bend: [-44, -63], exit: [-10, 126], return: [211, 119] },
    { wind: [1570, 718, 0.46, 0.32], roll: 0.22, bend: [109, 84], exit: [-119, 5], return: [-75, -134] },
  ];
  let arc = arcs[0],
    side = 1;
  function start(u, v, index) {
    const x = u * W,
      y = v * H;
    // Approach the rightmost targets from inside the picture.
    arc = arcs[index];
    side = x > 1310 ? -1 : 1;
    const base = Math.atan2(((side > 0 ? 1510 : 1100) - x) * 0.84, 1170 - y);
    const roll = THREE.MathUtils.clamp(base + arc.roll * side, -1.09, 1.17);
    wind.fromArray(arc.wind);
    if (side < 0) {
      wind.x = 2240 - wind.x;
      wind.z *= -1;
    }
    const offset = side * RADIUS * HIT_WIDTH;
    hit.set(x + Math.cos(roll) * offset, y - Math.sin(roll) * offset, roll, HIT_TILT);
    follow.set(hit.x + side * arc.exit[0], hit.y + arc.exit[1], roll - side * arc.exit[0] * 0.0013, 0.91);
  }

  function place(t, resistance) {
    if (t >= END) pose.copy(rest);
    else if (t < WIND) pose.lerpVectors(rest, wind, THREE.MathUtils.smootherstep(t, 0, WIND));
    else if (t <= HIT) {
      const k = (t - WIND) / (HIT - WIND);
      pose.lerpVectors(wind, hit, k * k * (2 - k));
      const bow = 6.75 * k * k * (1 - k);
      pose.x += side * arc.bend[0] * bow;
      pose.y += arc.bend[1] * bow;
    } else if (t < BOUNCE) {
      const k = (t - HIT) / (BOUNCE - HIT);
      pose.lerpVectors(hit, follow, (1 - (1 - k) ** 3) * (1 - 0.8 * resistance));
      pose.y -= resistance * 35 * k * k;
      pose.z += side * resistance * 0.085 * k * k;
    } else {
      const k = (t - BOUNCE) / (END - BOUNCE);
      pose.lerpVectors(hit, follow, 1 - 0.8 * resistance);
      pose.y -= resistance * 35;
      pose.z += side * resistance * 0.085;
      pose.lerp(rest, THREE.MathUtils.smoothstep(k, 0, 1));
      const curve = 16 * k * k * (1 - k) ** 2;
      pose.x += side * arc.return[0] * curve;
      pose.y += arc.return[1] * curve;
      pose.z -= side * 0.13 * curve;
    }
    const { x, y, z: roll, w: tilt } = pose;
    const width = 1 + ((tilt - rest.w) * (HIT_WIDTH - 1)) / (HIT_TILT - rest.w);
    // Foreshorten on the return. Keep a fixed hand anchor on the moving mesh.
    const reach = Math.max(340, (1015 - y) / Math.max(0.55, Math.cos(roll)));
    prop.position.set(x, H - y, 0);
    prop.rotation.set(-tilt, 0.37 - tilt, roll, 'ZXY');
    prop.scale.set(width, reach / (700 * Math.cos(tilt)), width);
    prop.updateMatrix();
  }

  function update(age, brightness, gait, resistance) {
    light.value = brightness;
    // Moving the rest pose only leaves the contact point fixed even during a stride.
    const sway = Math.sin(gait.phase) * gait.weight;
    rest.set(
      1302 + 19 * sway - 34 * gait.lean - 325 * gait.turn,
      511 + 15 * Math.sin(gait.phase * 2 - 0.45) * gait.weight,
      0.37 + 0.032 * sway + 0.41 * gait.turn,
      0.27,
    );
    sweep.visible = age > WIND && age < BOUNCE;
    if (sweep.visible) {
      const points = sweep.geometry.attributes.position;
      for (let i = 0; i < 4; i++) {
        place(age - (3 - i) * 0.009, resistance);
        const m = prop.matrix.elements;
        points.setXYZ(i, m[12] + 82 * m[4], m[13] + 82 * m[5], -1800);
        points.setXYZ(i + 4, m[12] - 395 * m[4], m[13] - 395 * m[5], -1800);
      }
      points.needsUpdate = true;
      sweep.material.uniforms.strength.value =
        0.46 * brightness * (1 - THREE.MathUtils.smoothstep(age, HIT, BOUNCE));
    } else place(age, resistance);
    const m = prop.matrix.elements;
    const grip = 493;
    hand.position.set(m[12] - m[4] * grip, m[13] - m[5] * grip, 3400);
    const load = THREE.MathUtils.smoothstep(age, 0.015, HIT);
    const release = 1 - THREE.MathUtils.smootherstep(age, HIT + 0.038, END);
    const windup = Math.sin(Math.PI * THREE.MathUtils.smoothstep(age, 0, HIT));
    const lag = Math.sin(Math.PI * THREE.MathUtils.smoothstep(age, HIT, END));
    const recoil = Math.sin(Math.PI * THREE.MathUtils.smoothstep(age, HIT, BOUNCE + 0.05)) * resistance;
    hand.rotation.set(
      -0.12 - 0.23 * load * release,
      0.08 + side * (0.27 * windup - 0.18 * lag),
      pose.z,
      'ZXY',
    );
    hand.material.uniforms.bend.value =
      0.1 - pose.z * 0.83 + side * (0.32 * windup - 0.21 * lag + 0.22 * recoil) + 0.42 * gait.turn;
    hand.material.uniforms.squeeze.value = load * release;
    hand.scale.setScalar(1.23 * prop.scale.x);
  }
  return { scene, camera, start, update };
}

// The two view models share the gameplay clock, sound variants and depth pass.
export function createSwing(view, stage) {
  const rig = view?.length ? createViewArm(view, W / H, HIT, END) : createBat();
  let index = -1,
    resistance = 0;
  function start(u, v) {
    index = (index + 1) % 4;
    resistance = 0;
    rig.start(u, v, index);
    return index;
  }
  function impact(hit) {
    resistance =
      hit.kind === 'fabric' || hit.kind === 'paper'
        ? 0.15
        : hit.broken
          ? 0.32
          : hit.kind === 'metal' || hit.kind === 'ceramic'
            ? 1
            : 0.72;
  }
  let sun, eye;
  function pose(age, brightness, gait, camera, clock, reduced) {
    if (rig.receiveSun) {
      sun ??= stage.getObjectByProperty('isDirectionalLight', true);
      eye = camera;
    }
    if (view && stage.environment) {
      rig.scene.environment = stage.environment;
      rig.scene.environmentIntensity = stage.environmentIntensity;
      rig.scene.environmentRotation.setFromQuaternion(camera.quaternion, 'YXZ');
      const rotation = rig.scene.environmentRotation;
      rotation.set(-rotation.x, -rotation.y, -rotation.z, rotation.order);
    }
    return rig.update(age, brightness, gait, resistance, camera, clock, reduced);
  }
  // Roll around the centre ray only. Culling, reflections and contact lighting
  // see the same eye, but never feed a rotated pose back to controls or picks.
  const aim = new THREE.Quaternion();
  function withVibration(camera, render) {
    if (!rig.roll) return render();
    aim.copy(camera.quaternion);
    camera.rotateZ(rig.roll);
    camera.updateMatrixWorld();
    try {
      render();
    } finally {
      camera.quaternion.copy(aim);
      camera.updateMatrixWorld();
    }
  }
  function draw(renderer) {
    if (sun?.shadow.map) rig.receiveSun(sun, eye);
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    try {
      renderer.clearDepth();
      renderer.render(rig.scene, rig.camera);
    } finally {
      renderer.autoClear = autoClear;
    }
  }

  return {
    start,
    impact,
    pose,
    draw,
    withVibration,
    contact: HIT,
    recovery: END,
    setTool(id, clock) {
      rig.setTool?.(id, clock);
    },
    setActive(value) {
      rig.setActive?.(value);
    },
    setSpray(choice) {
      rig.setSpray(choice);
    },
    shake(now) {
      rig.shake(now);
    },
    contactLoad(value, through = false, normal) {
      rig.contact?.(value, through, normal);
    },
    reset() {
      index = -1;
      resistance = 0;
      rig.reset?.();
    },
  };
}
