import { Color } from 'three';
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

export function animateTool(p, now) {
  const reach = p.motor ? p.power : 0;
  // Lift the head, follow through, then return the wrist to its carry angle.
  const lift = Math.sin(Math.PI * p.swing);
  const chop = Math.sin(2 * Math.PI * p.swing);
  const jitter = reach * Math.sin(now * 0.081) * (p.tool === 'spray' ? 0.009 : 0.032);
  const aim = p.head.rotation.x;
  const arm = p.arms[1];
  arm.rotation.x = 0.77 + aim * 0.58 + 0.64 * reach + 0.83 * lift - 0.31 * chop -
    p.legs[1].rotation.x * 0.38 + jitter;
  p.wrist.rotation.x = -arm.rotation.x + aim * 0.83 + (p.motor ? -0.49 * (1 - reach) : -0.47 - 0.78 * lift - 0.69 * chop);
  if (p.tool === 'saw') p.arms[0].rotation.x = arm.rotation.x + 0.23;
}
