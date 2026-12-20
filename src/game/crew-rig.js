import { Color, Group, MathUtils, Vector3 } from 'three';
import { poseHands } from './crew-tools.js';
import { swingTiming } from '../render/swing.js';

export const pulseDuration = 0.22;

const boot = new Color(0x25292e),
  guard = new Color(0x434c52),
  webbing = new Color(0x31393e),
  alloy = new Color(0xa0a6a7),
  glove = new Color(0x694631),
  tape = new Color(0xe1efce),
  hot = new Color(0xffda75);
const down = new Vector3(0, -1, 0), up = new Vector3(0, 1, 0);
const axis = new Vector3(), joint = new Vector3(), bend = new Vector3();

// Solve in the player's yaw frame. The elbow/knee lies on the circle
// where two equal-length limb segments meet. A pole chooses the bend.
function limb(upper, lower, end, length, poleX, poleY, poleZ) {
  const start = upper.position;
  axis.subVectors(end.position, start);
  const distance = Math.min(axis.length(), 2 * length - 0.001);
  axis.normalize();
  end.position.copy(start).addScaledVector(axis, distance);
  bend.set(poleX, poleY, poleZ);
  bend.addScaledVector(axis, -bend.dot(axis)).normalize();
  const half = distance / 2;
  joint.copy(start).addScaledVector(axis, half).addScaledVector(bend, Math.sqrt(length * length - half * half));
  lower.position.copy(joint);
  upper.quaternion.setFromUnitVectors(down, axis.subVectors(joint, start).normalize());
  lower.quaternion.setFromUnitVectors(down, axis.subVectors(end.position, joint).normalize());
}

export function makeRig(root, suit, part, visor, marker) {
  function node() {
    const g = new Group();
    root.add(g);
    return g;
  }
  const hips = node(), chest = node(), head = node();
  const dark = suit.clone().multiplyScalar(0.48);
  const fabric = suit.clone().lerp(guard, 0.18);
  const arms = [], legs = [];
  function round(parent, color, x, y, z, w, h, d) {
    part(parent, color, x, y, z, w, h, d, true);
  }

  // Jacket with a tapered waist, harness, zipped collar and tool belt.
  round(chest, fabric, 0, 0.282, 0, 0.398, 0.428, 0.252);
  round(chest, dark, 0, 0.132, 0, 0.329, 0.284, 0.233);
  round(chest, webbing, 0, 0.474, 0, 0.19, 0.145, 0.192);
  part(chest, webbing, 0, 0.271, -0.126, 0.014, 0.285, 0.01);
  round(hips, webbing, 0, -0.036, 0, 0.349, 0.211, 0.246);
  round(hips, boot, 0, 0.044, 0, 0.37, 0.079, 0.27);
  part(hips, alloy, 0, 0.044, -0.137, 0.069, 0.045, 0.012);
  // Helmet, visor gasket, ear protection and twin respirator cartridges.
  round(head, boot, 0, -0.008, 0, 0.212, 0.276, 0.222);
  round(head, suit, 0, 0.087, 0, 0.255, 0.152, 0.265);
  round(head, dark, 0, 0.042, -0.028, 0.28, 0.025, 0.344);
  round(head, guard, 0, 0, -0.072, 0.222, 0.116, 0.124);
  round(head, visor, 0, 0.002, -0.084, 0.212, 0.096, 0.125);
  round(head, guard, 0, -0.083, -0.101, 0.137, 0.102, 0.106);
  round(head, boot, 0, -0.076, -0.145, 0.055, 0.053, 0.028);
  for (const side of [-1, 1]) {
    round(head, webbing, side * 0.109, -0.025, 0, 0.052, 0.106, 0.081);
    round(head, alloy, side * 0.068, -0.09, -0.097, 0.06, 0.068, 0.064);
    part(chest, webbing, side * 0.113, 0.321, -0.103, 0.043, 0.301, 0.034);
    part(chest, tape, side * 0.113, 0.328, -0.122, 0.032, 0.064, 0.006);
    part(chest, webbing, side * 0.113, 0.321, 0.102, 0.043, 0.301, 0.034);
    part(hips, guard, side * 0.161, 0.02, -0.052, 0.068, 0.119, 0.099);

    const upper = node(), sleeve = node(), hand = node();
    arms.push({ upper, sleeve, hand, side });
    round(upper, fabric, 0, -0.121, 0, 0.134, 0.364, 0.15);
    round(upper, tape, 0, -0.17, 0, 0.139, 0.036, 0.154);
    round(sleeve, dark, 0, -0.1, 0, 0.116, 0.298, 0.126);
    round(sleeve, webbing, 0, -0.204, 0, 0.112, 0.076, 0.12);
    // Keep the top and bottom of the barrel visible between the gloves.
    round(hand, glove, side * 0.019, -0.002, 0.006, 0.084, 0.107, 0.111);
    for (let i = 0; i < 4; i++)
      round(hand, glove, -side * 0.009, 0.035 - 0.024 * i, -0.036, 0.105 - i * 0.005, 0.026, 0.056);
    round(hand, boot, -side * 0.041, 0.023, 0, 0.041, 0.051, 0.083);

    const thigh = node(), shin = node(), foot = node();
    legs.push({ thigh, shin, foot, side });
    round(thigh, dark, 0, -0.175, 0, 0.166, 0.463, 0.19);
    round(shin, webbing, 0, -0.144, 0, 0.138, 0.391, 0.154);
    round(shin, boot, 0, -0.012, -0.06, 0.129, 0.148, 0.08);
    round(shin, tape, 0, -0.208, 0, 0.144, 0.028, 0.16);
    round(shin, boot, 0, -0.293, 0, 0.148, 0.163, 0.166);
    round(foot, boot, 0, -0.026, -0.049, 0.148, 0.122, 0.275);
    part(foot, webbing, 0, -0.078, -0.051, 0.143, 0.025, 0.255);
  }
  const dot = node(), flash = node();
  // All depth-tested indicators share one unlit draw.
  marker(dot, suit.clone().lerp(tape, 0.33), 0.029, 0.029, 0.029);
  marker(flash, hot, 0.12, 0.012, 0.012);
  marker(flash, hot, 0.012, 0.12, 0.012);
  marker(flash, hot, 0.012, 0.012, 0.12);
  dot.scale.setScalar(0);
  flash.scale.setScalar(0);
  return {
    hips, chest, head, arms, legs, dot, flash, wrist: arms[1].hand,
    travel: new Vector3(), target: new Vector3(), aim: new Vector3(), impact: new Vector3(),
    hasAim: false, pulse: 0, elevation: 0,
  };
}

export function animateRig(p, now) {
  const { root, head, chest, hips, target, travel } = p;
  // The model follows interpolated movement, but a confirmed strike stays
  // exactly on the owner's world coordinate even as the player walks away.
  const point = p.pulse > 0 ? p.impact : p.hasAim ? p.aim : null;
  if (point) {
    target.copy(point).sub(root.position);
    target.applyAxisAngle(up, -root.rotation.y);
    p.dot.position.copy(target);
    p.flash.position.copy(target);
  } else {
    target.set(0, Math.sin(p.elevation), -Math.cos(p.elevation)).multiplyScalar(2);
    p.dot.position.setScalar(0);
    p.flash.position.setScalar(0);
  }
  p.dot.scale.setScalar(point ? 1 : 0);
  p.flash.scale.setScalar(p.pulse / pulseDuration);
  const pitch = point ? Math.atan2(target.y, Math.hypot(target.x, target.z)) : p.elevation;
  const turn = point ? MathUtils.clamp(Math.atan2(-target.x, -target.z), -0.65, 0.65) : 0;
  const { recovery, contact } = swingTiming;
  const age = recovery - p.swing;
  const wind = age < contact ? Math.sin(Math.PI * MathUtils.smoothstep(age, 0, contact)) : 0;
  const reach = Math.max(p.power, age < contact
    ? MathUtils.smoothstep(age, contact * 0.4, contact)
    : 1 - MathUtils.smoothstep(age, contact + 0.04, recovery));
  const bend = MathUtils.clamp(-pitch * 0.31 + reach * 0.16, -0.16, 0.58);
  const crouch = MathUtils.smoothstep(-pitch, 0.53, 1.48) * (0.087 + 0.089 * reach);
  const step = Math.sin(p.phase) * p.stride;
  hips.position.set(0, -0.684 - crouch + 0.019 * Math.abs(step), 0.056 * bend);
  hips.rotation.y = 0.095 * step;
  chest.position.copy(hips.position);
  chest.rotation.set(-bend, turn * 0.53 - 0.11 * step - 0.18 * reach, 0.033 * step, 'YXZ');
  head.position.set(0, 0.66, -0.014).applyQuaternion(chest.quaternion).add(chest.position);
  head.rotation.set(MathUtils.clamp(pitch, -1.21, 1.15), turn, 0, 'YXZ');

  for (const { side, thigh, shin, foot } of p.legs) {
    thigh.position.set(0.091 * side, -0.052, 0).applyQuaternion(hips.quaternion).add(hips.position);
    const lift = Math.max(0, side * Math.cos(p.phase)) * p.stride;
    foot.position.set(0.128 * side + travel.x * step * side * 0.115, -1.42 + 0.106 * lift,
      0.038 * side + travel.z * step * side * 0.192);
    foot.rotation.set(-0.25 * lift, -0.105 * side, 0);
    limb(thigh, shin, foot, 0.362, side * 0.13, 0, -1);
  }
  for (const { side, upper } of p.arms)
    upper.position.set(side * 0.214, 0.404, 0).applyQuaternion(chest.quaternion).add(chest.position);
  poseHands(p, reach, wind, step, now, limb);
}
