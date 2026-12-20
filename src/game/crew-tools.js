import { Color, Vector3 } from 'three';
import { colors } from '../materials/spray-kit.js';

const paints = colors.map(({ hex }) => new Color(hex));

export function equip(p, tool, color) {
  const model = p.models.get(tool);
  if (!model) return;
  const tint = tool === 'spray' && Number.isInteger(color) ? paints[color] ?? paints[0] : paints[0];
  if (p.tool === tool && p.tint === tint) return;
  p.tool = tool;
  p.tint = tint;
  p.active = false;
  p.swing = 0;
  p.power = 0;
  p.motor = tool === 'saw' || tool === 'drill' || tool === 'spray';
  p.model = model;
  p.phaseTime = 0;
  p.equipped = true;
}

// The working edge comes from the same model as the wrist geometry.
const ray = new Vector3(), offset = new Vector3();
export function poseHands(p, reach, wind, step, now, limb) {
  const [left, right] = p.arms;
  const { hand, upper } = right;
  const [height, forward] = p.model?.tip ?? p.models.get('axe').tip;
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
    if (p.model.grip) offset.copy(p.model.grip);
    else offset.set(-0.013, 0.158, 0);
    left.hand.position.copy(offset).applyQuaternion(hand.quaternion).add(hand.position);
  } else left.hand.position.copy(left.upper.position).add(offset.set(-0.035, -0.55, -0.107 - step * 0.19));
  limb(left.upper, left.sleeve, left.hand, 0.293, -0.62, -1, 0.42);
  left.hand.quaternion.copy(left.sleeve.quaternion);
}
