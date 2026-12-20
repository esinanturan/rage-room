import { Color, Vector3 } from 'three';
import { colors } from '../materials/spray-kit.js';

// Metres from the palm, with the working end pointing down local -Z.
// These pieces share the suits' instanced boxes and capsules.
const grip = new Color(0x222327),
  steel = new Color(0xc6c8ca),
  iron = new Color(0x69717b),
  ash = new Color(0xc48d58),
  red = new Color(0xff3925),
  orange = new Color(0xe96323),
  yellow = new Color(0xffad32),
  paints = colors.map(({ hex }) => new Color(hex));

const models = {
  axe(add) {
    add(ash, 0.13, 0, 0.045, 0.55, 0.046);
    add(red, 0.36, -0.02, 0.077, 0.10, 0.19);
    add(red, 0.36, -0.135, 0.051, 0.145, 0.06);
    add(steel, 0.36, -0.176, 0.027, 0.17, 0.025);
  },
  mallet(add) {
    add(ash, 0.115, 0, 0.048, 0.49, 0.048);
    add(grip, 0.325, 0, 0.124, 0.13, 0.222);
    add(red, 0.325, 0, 0.13, 0.138, 0.08);
    for (const end of [-0.12, 0.12]) add(iron, 0.325, end, 0.116, 0.116, 0.035);
  },
  pry(add) {
    add(red, 0.08, 0, 0.032, 0.54, 0.032);
    add(iron, 0.35, -0.04, 0.038, 0.038, 0.11);
    add(steel, 0.316, -0.093, 0.05, 0.09, 0.026, false, 0.25);
    add(steel, -0.21, 0, 0.044, 0.072, 0.018);
  },
  saw(add) {
    add(grip, 0, 0, 0.05, 0.17, 0.05);
    add(orange, 0.03, -0.14, 0.165, 0.16, 0.22);
    add(grip, 0.04, -0.396, 0.032, 0.104, 0.335);
    add(steel, 0.04, -0.39, 0.038, 0.072, 0.31);
    add(grip, 0.165, -0.17, 0.205, 0.037, 0.037);
    for (const x of [-0.09, 0.09]) add(grip, 0.116, -0.17, 0.029, 0.122, 0.037, false, 0, x);
  },
  drill(add) {
    add(grip, 0, 0, 0.052, 0.21, 0.06);
    add(yellow, -0.106, -0.02, 0.092, 0.052, 0.14);
    add(yellow, 0.103, -0.045, 0.095, 0.109, 0.205);
    add(grip, 0.103, -0.17, 0.072, 0.079, 0.058);
    add(steel, 0.103, -0.265, 0.021, 0.021, 0.14);
  },
  spray(add, tint) {
    add(tint, 0.03, 0, 0.096, 0.257, 0.096, true);
    add(steel, 0.14, 0, 0.084, 0.034, 0.084, true);
    add(grip, 0.163, -0.012, 0.034, 0.032, 0.05);
  },
};

export function equip(p, tool, color) {
  if (typeof tool !== 'string' || !Object.hasOwn(models, tool)) return;
  const tint = tool === 'spray' && Number.isInteger(color) ? paints[color] ?? paints[0] : paints[0];
  if (p.tool === tool && p.tint === tint) return;
  p.tool = tool;
  p.tint = tint;
  p.active = false;
  p.swing = 0;
  p.power = 0;
  p.motor = tool === 'saw' || tool === 'drill' || tool === 'spray';
  p.parts.length = p.bodyCount;
  models[tool]((material, y, z, w, h, d, rounded, tilt, x = 0) => {
    p.part(p.wrist, material, x, y, z, w, h, d, rounded, tilt);
  }, tint);
  p.equipped = true;
}

// Working edges in palm space, matching the geometry above. The camera can
// reach farther than an arm. Aim the head/bit along the remaining distance
// rather than stretching the forearm or pulling the player off their feet.
const tips = {
  axe: [0.36, 0.188], mallet: [0.325, 0.137], pry: [0.275, 0.106],
  saw: [0.04, 0.564], drill: [0.103, 0.335], spray: [0.163, 0.037],
};
const ray = new Vector3(), offset = new Vector3();
export function poseHands(p, reach, wind, step, now, limb) {
  const [left, right] = p.arms;
  const { hand, upper } = right;
  const [height, forward] = tips[p.tool] ?? tips.axe;
  const jitter = p.power * Math.sin(now * 0.081) * (p.tool === 'spray' ? 0.002 : 0.007);
  ray.subVectors(p.target, upper.position);
  const length = Math.hypot(height, forward);
  const extension = Math.min(0.575, Math.max(0.19, ray.length() - length));
  ray.setLength(extension);
  offset.set(0.033, -0.34 + wind * 0.54, -0.356 + 0.085 * step);
  offset.lerp(ray, reach * (1 - wind)).add(upper.position);
  hand.position.copy(offset);
  limb(upper, right.sleeve, hand, 0.293, 0.63, -1, 0.48);

  ray.subVectors(p.target, hand.position);
  const yaw = Math.atan2(-ray.x, -ray.z);
  const pitch = Math.atan2(ray.y, Math.hypot(ray.x, ray.z));
  // The saw, drill and nozzle point forward above the grip. Offset the
  // palm for their height so the working axis passes through the mark.
  let angle = pitch - Math.atan2(height, forward);
  if (p.motor) angle = pitch - Math.asin(Math.min(1, height / Math.max(0.001, ray.length())));
  else {
    const ready = -0.42 + pitch * 0.35;
    angle = ready + wind * 0.96 + (angle - ready) * reach * (1 - wind);
  }
  hand.rotation.set(angle + jitter, yaw, -0.075 * wind, 'YXZ');

  const support = p.tool === 'saw' || p.tool === 'mallet' || p.tool === 'drill';
  if (support) {
    if (p.tool === 'saw') offset.set(-0.09, 0.165, -0.17);
    else if (p.tool === 'mallet') offset.set(-0.013, 0.158, 0);
    else offset.set(-0.045, 0.055, -0.094);
    left.hand.position.copy(offset).applyQuaternion(hand.quaternion).add(hand.position);
  } else left.hand.position.copy(left.upper.position).add(offset.set(-0.035, -0.55, -0.107 - step * 0.19));
  limb(left.upper, left.sleeve, left.hand, 0.293, -0.62, -1, 0.42);
  left.hand.quaternion.copy(left.sleeve.quaternion);
}
