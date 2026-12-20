import * as T from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { createRng } from '../util/rng.js';
import { lanes, width, height, radius } from './match.js';

const half = Math.PI / 2;

// Bake rigid hardware into one color mesh for each moving assembly.
export function assembly(parent, material = new T.MeshLambertMaterial({ vertexColors: true })) {
  const vertices = [], normals = [], colors = [], indices = [];
  const tint = new T.Color();
  function add(g, x, y, z, color, rx = 0, ry = 0, rz = 0) {
    const offset = vertices.length / 3;
    if (rx || ry || rz) g.rotateX(rx).rotateY(ry).rotateZ(rz);
    g.translate(x, y, z);
    const { position, normal } = g.attributes;
    tint.set(color);
    for (let i = 0; i < position.count; i++) {
      vertices.push(position.getX(i), position.getY(i), position.getZ(i));
      normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      colors.push(tint.r, tint.g, tint.b);
    }
    for (let i = 0; i < (g.index?.count ?? position.count); i++) indices.push(offset + (g.index?.getX(i) ?? i));
  }
  return {
    add,
    box: (x, y, z, w, h, d, c, ...rot) => add(new T.BoxGeometry(w, h, d), x, y, z, c, ...rot),
    round: (x, y, z, w, h, d, r, c, ...rot) => add(new RoundedBoxGeometry(w, h, d, 1, r), x, y, z, c, ...rot),
    tube: (x, y, z, r, h, c, ...rot) => add(new T.CylinderGeometry(r, r, h, 12), x, y, z, c, ...rot),
    finish() {
      const geometry = new T.BufferGeometry();
      for (const [key, array] of Object.entries({ position: vertices, normal: normals, color: colors }))
        geometry.setAttribute(key, new T.Float32BufferAttribute(array, 3));
      geometry.setIndex(indices);
      const mesh = new T.Mesh(geometry, material);
      parent.add(mesh);
      return mesh;
    },
  };
}

function grain(c, strength, rng) {
  const { width: w, height: h } = c.canvas;
  const image = c.getImageData(0, 0, w, h), data = image.data;
  for (let j = 0; j < data.length; j += 4) {
    const add = strength * (rng() - 0.5);
    for (let i = j; i < j + 3; i++) data[i] += add;
  }
  c.putImageData(image, 0, 0);
}

export function surface(w, h, paint) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  paint(canvas.getContext('2d'), createRng(612), w, h);
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 4;
  return new T.MeshBasicMaterial({ map });
}

export function print(parent, material, x, y, z, w, h, rx = 0, ry = 0) {
  const panel = new T.Mesh(new T.PlaneGeometry(w, h), material);
  panel.position.set(x, y, z);
  panel.rotation.set(rx, ry, 0);
  parent.add(panel);
  return panel;
}

function glow(c, x, y, rx, ry, color) {
  c.save();
  c.translate(x, y);
  c.scale(rx, ry);
  const gradient = c.createRadialGradient(0, 0, 0, 0, 0, 1);
  gradient.addColorStop(0, color);
  gradient.addColorStop(1, 'transparent');
  c.fillStyle = gradient;
  c.fillRect(-1, -1, 2, 2);
  c.restore();
}

function floor(c, rng, w, h) {
  c.fillStyle = '#293337';
  c.fillRect(0, 0, w, h);
  // The overhead strip lights project soft pools into the sealed concrete.
  for (let lane = 0; lane < 5; lane++) {
    const x = (lane + 0.5) * w / 5;
    for (let row = 1; row <= 5; row++) {
      const y = row * h / 6;
      glow(c, x, y, 145, 126, '#c8dfdf54');
      glow(c, x, y + 63, 27, 93, '#e3ffff3a');
    }
    c.fillStyle = '#dde5d466';
    c.fillRect(x - 81, 0, 2, h);
    c.fillRect(x + 79, 0, 2, h);
    for (let i = 1; i < 30; i++) c.fillRect(x - 77, i * h / 30, i % 5 ? 5 : 13, 1.7);
    c.font = '900 64px sans-serif';
    c.textAlign = 'center';
    c.fillStyle = '#e7e2cb96';
    c.fillText('0' + (lane + 1), x, h * 0.77);
    c.fillStyle = '#0a171c69';
    c.fillRect(x - w / 10, 0, 2, h);
    glow(c, x, (16 - lanes[lane][2]) * h / 16, 81, 32, '#030302b8');
  }
  for (const x of [0, w]) glow(c, x, h / 2, 85, h, '#f3923375');
  for (let i = 1; i < 8; i++) {
    c.fillStyle = '#0a171c6e';
    c.fillRect(0, i * h / 8, w, 1.7);
  }
  for (let i = 0; i < 2300; i++) {
    c.fillStyle = rng() > 0.5 ? '#0a0f1412' : '#cccfcf0d';
    c.fillRect(w * rng(), h * rng(), rng() * 24, rng() * 2);
  }
  grain(c, 20, rng);
}

function wall(c, rng, w, h) {
  c.fillStyle = '#404947';
  c.fillRect(0, 0, w, h);
  c.fillStyle = '#a8562b';
  c.fillRect(0, h * 0.5, w, h * 0.18);
  c.fillStyle = '#151e23';
  c.fillRect(0, h * 0.69, w, h * 0.31);
  for (let i = 0; i < 7; i++) {
    const x = (i + 0.5) * w / 7;
    glow(c, x, 105, 156, 351, '#ebffff9a');
    c.fillStyle = '#0c141cb0';
    c.fillRect(x - w / 14, 0, 2, h);
    c.fillRect(x, 0, 1, h);
    for (let n = -1; n <= 1; n += 2)
      for (const y of [72, 204, 370, 484]) {
        c.beginPath();
        c.arc(x + n * 53, y, 3, 0, Math.PI * 2);
        c.fill();
      }
    c.font = '900 43px sans-serif';
    c.textAlign = 'center';
    c.fillText('0' + (i + 1), x, 315);
  }
  const shade = c.createLinearGradient(0, 0, 0, h);
  shade.addColorStop(0, '#090c0ef9');
  shade.addColorStop(0.25, 'transparent');
  shade.addColorStop(0.68, 'transparent');
  shade.addColorStop(1, '#050a0ff5');
  c.fillStyle = shade;
  c.fillRect(0, 0, w, h);
  grain(c, 31, rng);
}

function bullseye(c, rng, w, h) {
  const unit = w / width;
  c.translate(w / 2, h / 2);
  const light = c.createLinearGradient(0, -h / 2, 0, h / 2);
  light.addColorStop(0, '#877f6f');
  light.addColorStop(0.05, '#fff9dc');
  light.addColorStop(0.7, '#ede6ce');
  light.addColorStop(1, '#c4bda8');
  c.fillStyle = light;
  c.fillRect(-w / 2, -h / 2, w, h);
  c.strokeStyle = '#716955';
  c.strokeRect(-w / 2 + 11, -h / 2 + 11, w - 22, h - 22);
  c.fillStyle = '#202326';
  c.font = '900 18px sans-serif';
  c.fillText('POLIGON', 26 - w / 2, 54 - h / 2);
  c.font = 'bold 13px monospace';
  c.fillText('SERIES  /  10', w / 2 - 135, 54 - h / 2);
  for (let i = 0; i < 10; i++) {
    const r = radius * unit * (1 - i / 10);
    c.beginPath();
    c.arc(0, 0, r, 0, 2 * Math.PI);
    if (i === 3 || i === 8) {
      c.fillStyle = i === 3 ? '#202426' : '#ef5325';
      c.fill();
    }
    c.lineWidth = i === 0 ? 3 : 1.65;
    c.strokeStyle = c.fillStyle = i < 3 ? '#202426' : '#fff8e4';
    c.stroke();
    if (i === 9) continue;
    c.font = 'bold 13px monospace';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (const side of [-1, 1]) c.fillText(String(i + 1), side * (r - radius * unit / 20), 0);
  }
  c.fillRect(-3, -3, 6, 6);
  for (let i = 0; i < 55; i++) {
    c.fillStyle = '#272720';
    c.fillRect(-213 + 2 * i, h / 2 - 55, rng() * 2, 24);
  }
  c.font = 'bold 14px monospace';
  c.fillText('RANGE   •   A', 147, h / 2 - 42);
  c.resetTransform();
  grain(c, 15, rng);
}

export function buildHall(scene) {
  scene.background = new T.Color(0x131d20);
  scene.fog = new T.FogExp2(0x263336, 0.024);
  const cool = new T.DirectionalLight(0xd7f5ff, 2.2);
  cool.position.set(3, 8, 2);
  scene.add(cool, new T.HemisphereLight(0xe3f4ff, 0xb4947c, 1.42));
  const hardware = assembly(scene), { box, tube } = hardware;
  const glowKit = assembly(scene, new T.MeshBasicMaterial({ vertexColors: true }));
  const beam = 0x3a464a, black = 0x14191b, orange = 0xe97832, zinc = 0x98a2a0;
  print(scene, surface(1024, 1536, floor), 0, 0, -8, 11, 16, -half);
  const sides = surface(1536, 512, wall);
  box(0, 4.22, -7.5, 11, 0.12, 18, black);
  box(0, 2, -15.7, 11, 4.5, 0.4, black);
  for (let i = 0; i < 24; i++)
    box(0, i * 0.18, -15.41, 11, 0.065, 0.32, beam, -0.66);
  for (const side of [-1, 1]) {
    print(scene, sides, side * 5.5, 2.12, -7.5, 17, 4.25, 0, -side * half);
    for (let i = 0; i < 6; i++) {
      const x = side * (5.32 - 0.22 * i);
      tube(x, 3.78, -7.9, i < 2 ? 0.08 : 0.055, 16, i === 1 ? orange : beam, half);
    }
    box(side * 5.41, 0.13, -8, 0.2, 0.25, 16, black);
    glowKit.box(side * 5.36, 0.285, -8, 0.08, 0.018, 16, 0xffad54);
    for (let i = 0; i < 7; i++) {
      const z = -i * 2.43;
      box(side * 5.4, 1.81, z, 0.21, 3.6, 0.12, beam);
      box(side * 5.27, 1.88, z, 0.08, 1.06, 0.13, black);
      glowKit.box(side * 5.22, 1.88, z, 0.04, 0.96, 0.075, 0xffab58);
      box(side * 5, 3.16, z, 1.44, 0.11, 0.12, beam, 0, 0, -side * 0.74);
    }
  }
  const halo = surface(128, 128, c => glow(c, 64, 64, 64, 64, '#c4ecff85'));
  halo.transparent = true;
  halo.depthWrite = false;
  halo.blending = T.AdditiveBlending;
  for (let i = 0; i < 6; i++) {
    const z = -1 - i * 2.65;
    box(0, 3.55, z, 11, 0.18, 0.14, beam);
    box(0, 3.63, z, 11, 0.032, 0.28, 0x535f60);
    for (const x of [-3.3, 0, 3.3]) {
      box(x, 3.42, z, 2.13, 0.12, 0.36, black);
      glowKit.box(x, 3.36, z, 1.97, 0.076, 0.29, 0xf1ffff);
      if (i > 0) print(scene, halo, x, 3.32, z + 0.21, 3.55, 0.79);
    }
  }
  const paper = surface(512, 646, bullseye);
  const targets = lanes.map(([x, y, distance], i) => {
    box(x, 3.22, -8, 0.09, 0.13, 16, beam);
    box(x, 3.15, -8, 0.18, 0.032, 16, zinc);
    const z = -distance;
    box(x, 3.04, z, 0.48, 0.16, 0.62, black);
    box(x, 3.05, z + 0.31, 0.43, 0.051, 0.03, orange);
    const upper = y + height / 2;
    box(x, upper + 0.08, z, 1.15, 0.054, 0.07, beam);
    box(x, upper + 0.077, z + 0.035, 1.08, 0.014, 0.006, zinc);
    for (const a of [-1, 1]) {
      tube(x + a * 0.17, 2.72, z, 0.022, 0.56, zinc);
      tube(x + a * 0.39, (upper + 0.08 + 2.93) / 2, z, 0.012, 2.93 - upper - 0.08, zinc);
    }
    box(x, 2.756, z + 0.06, 1.12, 0.37, 0.1, black);
    const sign = surface(384, 112, c => {
      c.fillStyle = '#192126';
      c.fillRect(0, 0, 384, 112);
      c.fillStyle = '#f4953c';
      c.fillRect(0, 0, 156, 112);
      c.fillStyle = '#171d21';
      c.font = '900 90px sans-serif';
      c.fillText('0' + (i + 1), 20, 88);
      c.fillStyle = '#d4ffb0';
      c.font = 'bold 56px monospace';
      c.textAlign = 'center';
      c.fillText(distance + ' M', 268, 76);
    });
    print(scene, sign, x, 2.756, z + 0.116, 1.07, 0.324);
    const pivot = new T.Group();
    pivot.position.set(x, upper, z);
    scene.add(pivot);
    const clamps = assembly(pivot);
    clamps.box(0, 0.04, 0, 0.05, 0.07, 0.05, zinc);
    clamps.box(0, 0.012, 0, 0.86, 0.026, 0.024, black);
    for (const side of [-1, 1]) {
      clamps.box(side * 0.39, -0.02, 0.01, 0.068, 0.078, 0.034, beam);
      clamps.box(side * 0.39, 0.028, 0.01, 0.073, 0.025, 0.04, orange);
    }
    clamps.finish();
    print(pivot, paper, 0, -height / 2, 0, width, height);
    return pivot;
  });
  // Rubber-faced shooting bench and protective baffles just inside the frame.
  box(0, 0.93, -1.14, 5, 0.16, 0.78, 0x272e2e);
  box(0, 0.91, -0.745, 5, 0.039, 0.025, orange);
  for (let i = 0; i < 30; i++) box(0, 1.01, -0.775 - i * 0.025, 4.85, 0.007, 0.008, beam);
  for (const side of [-1, 1]) {
    box(side * 1.46, 1.38, -0.68, 0.16, 2.8, 1.97, black);
    box(side * 1.37, 1.44, -1.54, 0.052, 2.66, 0.12, orange);
    for (let i = 0; i < 21; i++) box(side * 1.36, 1.44, -1.42 + i * 0.072, 0.067, 2.65, 0.058, beam);
  }
  hardware.finish();
  glowKit.finish();
  return targets;
}
