import { Matrix4, Vector3 } from 'three';
import { fracturePiece } from './breakup.js';
import { paneFragments } from './panes.js';
import { pryBoard } from './floor.js';
import { cutLaminate, sawStack } from '../devices/device-laminate.js';

// Stable part and leaf indices identify geometry. Keep only successful nodes of
// the cut tree. Rebuild the final leaves before allocating any physics bodies.
export function shapeNode(source, hit, type, limit, count, slot, curl) {
  const { tool, seed, piece, kind, rehit, point, localPoint, localNormal, kerf, localKerf, inward, timber } = hit;
  return {
    type, slot, count, limit, curl, matrix: source.mesh.matrix.toArray(),
    tool, seed, piece, kind, rehit,
    point: point.toArray(), localPoint: localPoint?.toArray(), localNormal: localNormal?.toArray(),
    kerf: kerf?.toArray(), localKerf: localKerf?.toArray(), inward: inward?.toArray(),
    timber: timber && { ...timber, origin: timber.origin.toArray() },
  };
}

export function vector(a) {
  if (!Array.isArray(a) || a.length !== 3 || !a.every(n => Number.isFinite(n) && Math.abs(n) < 10000))
    throw Error('Invalid room vector');
  return new Vector3().fromArray(a);
}

export function shapeHit(node) {
  const h = { ...node };
  for (const k of ['point', 'localPoint', 'localNormal', 'kerf', 'localKerf', 'inward'])
    if (h[k]) h[k] = vector(h[k]);
  if (h.timber) h.timber = { ...h.timber, origin: vector(h.timber.origin) };
  return h;
}

export function shapeLeaves(p, nodes, devices) {
  const leaves = [];
  for (const node of nodes) {
    const { slot, count, limit, type, matrix } = node;
    if (!Number.isInteger(slot) || slot < 0 || slot >= Math.max(1, leaves.length) ||
        !Number.isInteger(limit) || limit < 2 || limit > 2048 ||
        matrix.length !== 16 || !matrix.every(n => Number.isFinite(n) && Math.abs(n) < 10000))
      throw Error('Invalid cut');
    const geometry = leaves[slot] ?? p.mesh.geometry;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const mesh = { geometry, matrix: new Matrix4().fromArray(matrix) };
    const hit = shapeHit(node);
    let cells;
    if (type === 'stock') cells = p.cuts;
    else if (type === 'children') cells = geometry.userData.children;
    else if (type === 'pane') cells = paneFragments(p, hit, limit);
    else if (type === 'screen') {
      const frame = devices.frame(p);
      if (hit.tool === 'saw') {
        sawStack([p], frame, hit);
        cells = hit.deviceCuts?.get(p);
      } else cells = cutLaminate(p, frame, hit);
    } else {
      const source = leaves.length ? { index: p.index, kind: p.kind, role: p.role, profile: p.profile,
        apartment: p.apartment, axis: p.axis, mesh, size: geometry.boundingBox.getSize(new Vector3()) } : Object.assign(Object.create(p), { mesh });
      cells = fracturePiece(source, hit, limit);
    }
    if (!cells || cells.length !== count || count < 2) throw Error('Incompatible cut tree');
    if (node.curl) pryBoard(cells, p.axis, hit.timber);
    leaves[slot] = cells[0];
    for (let i = 1; i < count; i++) leaves.push(cells[i]);
  }
  return leaves;
}

// Never transfer Rapier handles, solver internals or contact pairs. A resting
// body needs just its pose. Moving pieces also carry linear and angular speed.
export function bodyState(body) {
  const { x, y, z, w } = body.rotation();
  const xyz = ({ x, y, z }) => [x, y, z];
  const state = [xyz(body.translation()), [x, y, z, w]];
  if (!body.isSleeping()) state.push(xyz(body.linvel()), xyz(body.angvel()));
  return state;
}

export function setBody(body, [pos, q, velocity, spin]) {
  if (q.length !== 4 || !q.every(Number.isFinite) || Math.abs(Math.hypot(...q) - 1) > 0.002)
    throw Error('Invalid room rotation');
  body.setTranslation(vector(pos), false);
  body.setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] }, false);
  if (velocity) {
    body.setLinvel(vector(velocity), true);
    body.setAngvel(vector(spin), true);
  } else body.sleep();
}
