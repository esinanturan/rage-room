import * as T from 'three';
import { assembly, print, surface } from './hall.js';

const half = Math.PI / 2;
const graphite = 0x2a3036, polymer = 0x171d23, black = 0x0a0c0f, nickel = 0x8f979f,
  alloy = 0x445260, accent = 0xf38632, leather = 0x453e36, suede = 0x847364;

function gloves(parent) {
  const { round, tube, add, finish } = assembly(parent);
  function pad(x, y, z, w, h, d, c, rx, ry, rz) {
    add(new T.SphereGeometry(1, 14, 10).scale(w / 2, h / 2, d / 2), x, y, z, c, rx, ry, rz);
  }
  // Sport gloves and ribbed cuffs flank the grip, with thumbs at different heights.
  for (const side of [-1, 1]) {
    const x = side * 0.042;
    const z = side < 0 ? -0.023 : 0.043;
    const y = side < 0 ? -0.092 : -0.079;
    const pitch = -0.99, bank = side * 0.63;
    pad(x * 0.87, y, z, 0.064, 0.118, 0.089, leather, 0.14, 0.3 * side, 0.3 * side);
    pad(x * 1.31, y, z + 0.013, 0.048, 0.089, 0.073, suede, 0.2, side * 0.48, side * 0.4);
    for (let i = 0; i < 4; i++) {
      const v = i * 0.016;
      pad(side * (0.061 + i * 0.002), y - 0.013 + v, z + 0.038 - i * 0.006,
        0.033, 0.016, 0.032, graphite, 0.3, -side * 0.4, side * 0.1);
    }
    for (let i = 0; i < 7; i++) {
      const step = i * 0.005;
      tube(x + side * (0.02 + step * 0.5), y - 0.046 - step * 0.52, z + 0.055 + step * 0.76,
        0.041 + step * 0.16, 0.005, i === 4 ? accent : i % 2 ? polymer : graphite, pitch, 0, bank);
    }
    pad(x + side * 0.093, y - 0.114, z + 0.17, 0.134, 0.294, 0.123, 0x334550, pitch, 0, bank);
    round(x, y + 0.035, z + 0.031, 0.03, 0.033, 0.044, 0.008, polymer, 0.1, -side * 0.28);
  }
  for (let i = 0; i < 3; i++) {
    pad(0, -0.069 - 0.019 * i, -0.031 + 0.006 * i, 0.097, 0.023, 0.027, leather, 0, 0.09);
    pad(-0.012, -0.076 - 0.018 * i, -0.045 + 0.004 * i, 0.089, 0.023, 0.027, suede, -0.13, 0.26);
  }
  pad(0.029, -0.044, -0.043, 0.025, 0.024, 0.089, suede, 0.12, -0.12);
  pad(-0.031, -0.044, 0.027, 0.031, 0.029, 0.084, leather, -0.29, 0.3);
  // The support thumb overlaps the palm even in the raised sight pose.
  pad(-0.046, -0.064, -0.034, 0.035, 0.044, 0.068, leather, -0.35, 0.2);
  pad(-0.048, -0.056, -0.063, 0.028, 0.029, 0.079, suede, -0.19, 0.15);
  pad(-0.049, -0.052, -0.082, 0.029, 0.027, 0.037, graphite, -0.19, 0.15);
  finish();
}

function receiver(root) {
  const mesh = assembly(root);
  const { box, round, tube } = mesh;
  round(0, -0.025, -0.061, 0.041, 0.027, 0.19, 0.004, graphite);
  round(0, -0.063, 0.004, 0.037, 0.122, 0.057, 0.006, polymer, -0.24);
  round(0, -0.025, 0.022, 0.042, 0.027, 0.046, 0.006, polymer);
  round(0, -0.13, 0.021, 0.042, 0.016, 0.061, 0.005, black, -0.24);
  box(0, -0.037, -0.106, 0.032, 0.01, 0.064, black);
  round(0, -0.059, -0.049, 0.015, 0.007, 0.065, 0.002, polymer);
  round(0, -0.044, -0.079, 0.015, 0.032, 0.007, 0.002, polymer, -0.11);
  tube(0, 0.001, -0.164, 0.011, 0.078, black, half);
  for (let i = 0; i < 5; i++) box(0, -0.042, -0.087 - i * 0.012, 0.034, 0.004, 0.007, alloy);
  for (const s of [-1, 1]) {
    round(s * 0.021, -0.024, -0.028, 0.006, 0.012, 0.029, 0.002, black);
    round(s * 0.024, -0.022, -0.024, 0.003, 0.008, 0.017, 0.001, accent);
    for (const z of [-0.115, -0.08, -0.055, 0.007]) {
      tube(s * 0.021, -0.024, z, 0.0036, 0.002, nickel, 0, 0, half);
      tube(s * 0.022, -0.024, z, 0.0021, 0.001, black, 0, 0, half);
    }
  }
  mesh.finish();
  gloves(root);
}

function upper(root) {
  const slide = new T.Group();
  root.add(slide);
  const kit = assembly(slide, new T.MeshPhongMaterial({ vertexColors: true, shininess: 30, specular: 0x353d43 }));
  const { box, round, tube } = kit;
  round(0, 0, -0.072, 0.039, 0.034, 0.219, 0.004, alloy);
  round(0, 0, 0.036, 0.03, 0.027, 0.005, 0.002, graphite);
  round(0, 0, 0.039, 0.024, 0.023, 0.003, 0.002, black);
  for (let i = 0; i < 7; i++) box(0, 0.009 - i * 0.003, 0.0405, 0.021, 0.0013, 0.001, alloy);
  tube(0, 0, 0.042, 0.003, 0.003, accent, half);
  round(0, 0.017, -0.061, 0.026, 0.003, 0.05, 0.001, black);
  round(0, 0.018, -0.058, 0.019, 0.003, 0.041, 0.001, nickel);
  for (const s of [-1, 1]) {
    for (let j = 0; j < 2; j++)
      for (let i = 0; i < 9; i++) {
        const z = 0.026 - 0.005 * i - j * 0.154;
        box(s * 0.0193, -0.001, z, 0.0018, 0.024, 0.0027, polymer, -0.26);
        box(s * 0.0196, -0.001, z + 0.0013, 0.0018, 0.024, 0.0005, nickel, -0.26);
      }
    box(s * 0.01965, 0.01, -0.068, 0.001, 0.002, 0.089, accent);
    round(s * 0.0105, 0.021, 0.027, 0.01, 0.009, 0.016, 0.001, black);
    tube(s * 0.01, 0.022, 0.0356, 0.0016, 0.0008, 0xe0ffb3, half);
  }
  round(0, 0.021, -0.166, 0.004, 0.008, 0.016, 0.001, graphite);
  box(0, 0.023, -0.157, 0.0022, 0.004, 0.002, accent);
  // Raised open competition sight. The reticle stays fixed on the true ray.
  round(0, 0.023, -0.006, 0.047, 0.013, 0.05, 0.003, polymer);
  round(0, 0.031, -0.004, 0.041, 0.004, 0.043, 0.001, alloy);
  for (const s of [-1, 1]) {
    round(s * 0.021, 0.048, -0.011, 0.005, 0.039, 0.016, 0.002, graphite, -0.07);
    tube(0.024 * s, 0.033, -0.012, 0.0062, 0.004, black, 0, 0, half);
    tube(0.026 * s, 0.033, -0.012, 0.0041, 0.001, nickel, 0, 0, half);
    box(0.027 * s, 0.033, -0.012, 0.001, 0.0068, 0.0014, black);
  }
  round(0, 0.067, -0.012, 0.046, 0.005, 0.016, 0.002, graphite);
  box(0, 0.067, -0.0038, 0.012, 0.0011, 0.00045, accent);
  kit.finish();
  const lens = new T.MeshBasicMaterial({ color: 0x34d9f5, transparent: true, opacity: 0.095, depthWrite: false });
  print(slide, lens, 0, 0.049, -0.011, 0.04, 0.034);
  const label = surface(256, 56, c => {
    c.fillStyle = '#141719';
    c.fillRect(0, 0, 256, 56);
    c.fillStyle = '#f09842';
    c.font = 'italic 900 37px sans-serif';
    c.textAlign = 'center';
    c.fillText('P   /   12', 128, 43);
  });
  print(slide, label, 0, 0.023, 0.0193, 0.035, 0.0075);
  return slide;
}

export function equipment() {
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(52, 1.6, 0.008, 2);
  const key = new T.DirectionalLight(0xe0edff, 2.4);
  key.position.set(1, 3, 0.8);
  const rim = new T.DirectionalLight(0xffae59, 2.1);
  rim.position.set(-1.4, 1.6, -2);
  scene.add(key, rim, new T.HemisphereLight(0xf6fcff, 0x997761, 1.1));
  const root = new T.Group();
  scene.add(root);
  receiver(root);
  const slide = upper(root);
  const flash = new T.Sprite(new T.SpriteMaterial({
    map: surface(128, 128, (c, rng) => {
      const g = c.createRadialGradient(64, 64, 1, 64, 64, 63);
      g.addColorStop(0, '#fff');
      g.addColorStop(0.28, '#fff4ac');
      g.addColorStop(0.56, '#feb32577');
      g.addColorStop(1, 'transparent');
      c.fillStyle = g;
      c.fillRect(0, 0, 128, 128);
      for (let i = 0; i < 10; i++) {
        c.translate(64, 64);
        c.rotate(rng() * 6);
        c.translate(-64, -64);
        c.beginPath();
        c.moveTo(50, 70);
        c.lineTo(67, rng() * 45);
        c.lineTo(76, 70);
        c.fill();
      }
    }).map,
    blending: T.AdditiveBlending, depthWrite: false,
  }));
  flash.position.set(0, 0, -0.235);
  flash.scale.setScalar(0.31);
  root.add(flash);
  const shell = assembly(scene);
  shell.tube(0, 0, 0, 0.0054, 0.023, 0xc69245);
  shell.tube(0, -0.011, 0, 0.0059, 0.002, 0xffca73);
  const casing = shell.finish();
  const light = new T.PointLight(0xffb861, 0, 0.65, 1);
  light.position.set(0.07, 0.04, -0.21);
  root.add(light);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  return (renderer, aspect, aim, since, reload) => {
    if (camera.aspect !== aspect) {
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
    }
    const shoulder = (1 - aim) * Math.min(1, aspect);
    const kick = Math.exp(-since * 19) * Math.sin(since * 48) * (still ? 0.24 : 1);
    const change = Math.sin(reload * Math.PI);
    root.position.set(0.121 * shoulder, -0.049 - (1 - aim) * 0.068 - 0.09 * change,
      -0.36 + 0.062 * aim + 0.035 * kick);
    root.rotation.set(0.16 * shoulder + 0.28 * kick + 0.47 * change, 0.18 * shoulder, -0.55 * change);
    slide.position.z = Math.max(0, 0.037 * Math.sin(Math.min(1, since / 0.103) * Math.PI));
    flash.visible = !still && since < 0.045;
    light.intensity = flash.visible ? 1.9 : 0;
    casing.visible = !still && since < 0.31;
    casing.position.copy(root.position);
    casing.position.x += since * 1.26;
    casing.position.y += 1.33 * since - 4.9 * since * since;
    casing.rotation.set(12 * since, since, -33 * since);
    renderer.clearDepth();
    renderer.render(scene, camera);
  };
}
