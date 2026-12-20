import * as T from 'three';
import { createRng } from '../util/rng.js';
import { seamRadius } from '../textiles/textiles.js';
import { createSpray } from './spray.js';
import { copyAtlas } from './paint-cache.js';
import { buildGrid } from './strike-grid.js';
import { isAcrylic, isAssembly, isCloth, isDown } from '../physics/joints.js';

function paint(ctx, path, color, width = 0) {
  ctx.beginPath();
  for (const [x, y] of path) ctx.lineTo(x, y);
  if (width) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  } else {
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  }
}
function blot(ctx, color, edge, radius) {
  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
  grad.addColorStop(0, color);
  grad.addColorStop(1, edge);
  ctx.fillStyle = grad;
  ctx.fillRect(-radius, -radius, 2 * radius, 2 * radius);
}
function fault(ctx, rng, scale, glass) {
  const branches = [];
  for (let i = 0; i < 14; i++) {
    let a = ((i + rng() * 0.7) * Math.PI) / 7;
    const points = [[0, 0]],
      len = (0.35 + rng() * 0.9) * scale;
    for (let j = 1; j <= 12; j++) {
      a += (rng() - 0.5) * 0.18;
      const r = j === 1 ? 0.025 * scale : (len * j) / 12;
      const x = Math.cos(a) * r,
        y = Math.sin(a) * r;
      points.push([x, y]);
      if (j > 2 && rng() < 0.22) {
        const b = a + (rng() > 0.5 ? 1 : -1) * (0.31 + rng() * 0.5),
          d = scale * (0.04 + rng() * 0.22);
        const u = x + Math.cos(b) * d,
          v = y + Math.sin(b) * d;
        paint(
          ctx,
          [
            [x, y],
            [u, v],
            [u + d * 0.25 * Math.cos(b + 0.3), v + d * 0.25 * Math.sin(b + 0.3)],
          ],
          '#eeeeedb8',
          0.65,
        );
      }
    }
    paint(ctx, points, '#080c10c4', 1.6);
    ctx.translate(0.6, -0.45);
    paint(ctx, points, glass ? '#eafffff0' : '#e8eeffe3', 0.45 + 0.65 * rng());
    ctx.translate(-0.6, 0.45);
    branches.push(points);
  }
  for (let i = 0; i < branches.length; i++) {
    const here = branches[i],
      next = branches[(i + 1) % branches.length];
    for (let j = 2; j < 8; j += 2) {
      if (j > 2 && rng() < 0.41) continue;
      const [x, y] = here[j],
        [u, v] = next[j + Math.floor(rng() * 2)];
      const p = [here[j], [(x + u) * 0.54, (y + v) * 0.54], next[j + Math.floor(rng() * 2)]];
      paint(ctx, p, '#cee4f7a3', 0.6);
      if (glass && j === 2) paint(ctx, [[0, 0], ...p], rng() < 0.4 ? '#141e26f5' : '#bad9e97b');
    }
  }
  blot(ctx, '#f7ffffcc', '#d1f9ff00', glass ? 6 : 3);
}
function display(ctx, rng, hit, r) {
  const colors = ['#ff3067', '#4edbff', '#c098ff', '#ffebad', '#83efa7', '#eef6ff'];
  // The monitor panel is barely 80 px across in the capture. Scale the bleed, not just the crack.
  const scale = Math.min(1, hit.span / 295);
  ctx.scale(scale, scale);
  r /= scale;
  ctx.fillStyle = hit.stage === 1 ? '#09081766' : hit.stage === 2 ? '#090a13b8' : '#080a11f6';
  ctx.fillRect(-r, -r, 2 * r + 1, 2 * r + 1);
  if (hit.stage < 3) {
    for (let i = 0; i < 64; i++) {
      ctx.fillStyle = colors[i % colors.length] + (i % 7 ? 'ba' : '31');
      const x = (rng() - 0.5) * (i % 5 ? 62 : 175),
        y = (rng() - 0.5) * 42;
      if (i % 4)
        ctx.fillRect(x, y, i % 7 ? 0.6 + rng() * 1.4 : 3 + rng() * 13, (rng() < 0.48 ? -1 : 1) * r * 1.3);
      else ctx.fillRect(x, y, r * (rng() - 0.5) * 2, 0.7 + rng());
    }
    ctx.fillStyle = '#13182495';
    for (let i = -r; i < r; i += 3) ctx.fillRect(-r, i, r * 2, 1);
    blot(ctx, '#151016ff', '#29154200', 67);
    for (let i = 0; i < 7; i++) {
      ctx.save();
      ctx.translate((rng() - 0.5) * 37, (rng() - 0.5) * 53);
      ctx.scale(0.55 + rng(), 0.55 + rng() * 1.3);
      blot(ctx, '#07070bff', '#04040b00', 29);
      ctx.restore();
    }
  }
  fault(ctx, rng, Math.min(162, (hit.span * 0.58) / scale), false);
}
// The long cracks run down the member, not in the direction of the camera. The short
// broken fibres at the crushed centre expose a succession of lighter splinter faces.
function splinter(c, rng, { grain, stage, span }, left, right) {
  const n = Math.min(stage, 4),
    s = Math.min(span * 0.46, 12 + n * 22),
    w = Math.min(s * 0.32, 1.6 + n * n * 1.15);
  // Taper into the nearest joint on either side. A streak must not resume across a shelf divider.
  left = Math.min(left, s);
  right = Math.min(right, s);
  c.rotate(grain);
  c.save();
  c.scale(1, 0.14 + n * 0.025);
  blot(c, '#301807ac', '#25170c00', s * 0.94);
  c.restore();
  for (let i = 0; i < 2 + n * 2; i++) {
    const sign = i % 2 ? -1 : 1;
    let x = 0,
      y = (rng() - 0.5) * w * 1.7;
    const crack = [[x, y]],
      length = (sign < 0 ? left : right) * (0.53 + 0.47 * rng());
    for (let j = 1; j <= 8; j++) {
      x = (sign * length * j) / 8;
      y += (rng() - 0.5) * (j === 4 ? 7 : 2.7);
      crack.push([x, y]);
      if (j > 2 && rng() < 0.29)
        paint(
          c,
          [
            [x, y],
            [x + sign * 4, y + 1],
            [x + sign * length * 0.26, y + 3 + rng() * 4],
          ],
          '#22130dcb',
          0.75,
        );
    }
    paint(c, crack, '#201509e6', 0.84 + 0.35 * n * rng());
    c.translate(0, -1);
    paint(c, crack, '#f8dcaba8', 0.64);
    c.translate(0, 1);
  }
  for (let j = 0; j < 5 + n * 4; j++) {
    const y = (rng() - 0.5) * w * 1.75;
    const x = right * (0.12 + 0.68 * rng()),
      u = -left * (0.1 + 0.69 * rng()),
      t = 0.6 + rng() * w * 0.36;
    paint(
      c,
      [
        [u, y],
        [x * 0.34, y - t],
        [x, y + 0.65],
        [0.4 * u, y + t * 0.8],
      ],
      '#2b1608eb',
    );
    const tip = x * (0.52 + rng() * 0.45);
    paint(
      c,
      [
        [u, y],
        [u * 0.3, y - t * 0.46],
        [tip, y],
        [0, y + t * 0.53],
      ],
      j % 3 ? '#ac6937' : '#e2a463',
    );
    paint(
      c,
      [
        [u, y],
        [0.1 * x, y - t * 0.44],
        [tip, y],
      ],
      j % 2 ? '#f6db9d' : '#f6bd72',
    );
  }
  for (let j = 0; j < n * 12; j++) {
    const start = rng() - 0.5,
      x = start * (start < 0 ? left : right) * 0.6,
      y = (rng() - 0.5) * w * 1.9;
    const d = (rng() < 0.5 ? -left : right) * (0.06 + 0.34 * rng());
    paint(
      c,
      [
        [x, y],
        [x + d, y + rng() * 3 - 1.5],
        [x + d * 0.17, y + 0.4 + 1.6 * rng()],
      ],
      j % 4 ? '#ffe6b2cf' : '#38210cda',
    );
  }
}

function tear(c, rng, hit) {
  const { stage, span, piece, kind, profile } = hit,
    cloth = isCloth(hit);
  const n = Math.min(stage, 3),
    paper = kind === 'paper';
  const s = Math.min(span * 0.34, paper ? 32 : profile === 'pillow' ? 56 : 13 + 23 * n);
  const w = s * (paper ? 0.14 : [0, 0.087, 0.23, 0.41][n]);
  // The seam keeps its axis across repeat hits. A few stress folds run beyond the torn edge.
  c.rotate(paper ? -0.94 : ((piece * 37) % 113) * 0.014 - 0.93);
  c.save();
  c.scale(1, 0.24 + 0.13 * n);
  blot(c, '#170f0ae6', '#190f0900', s * 1.29);
  c.restore();
  for (const sign of [-1, 1])
    for (let i = 0; i < 7; i++) {
      const x = sign * s * (0.46 + 0.5 * rng()),
        y = w * (rng() - 0.5);
      const end = x + sign * s * (0.23 + 0.48 * rng()),
        dy = (rng() - 0.5) * s * 0.71;
      paint(
        c,
        [
          [x, y],
          [end, dy],
          [x * 0.82, y + w * 0.17],
        ],
        '#170e0a51',
      );
      paint(
        c,
        [
          [x, y],
          [end, dy],
        ],
        '#fff1cd42',
        0.74,
      );
    }
  const path = [];
  for (const sign of [-1, 1])
    for (let i = 0; i <= 35; i++) {
      const u = sign * (i / 17.5 - 1),
        v = sign * w * (1 - u * u) * (0.69 + 0.53 * rng());
      path.push([u * s + 4 * (rng() - 0.5), v + s * (0.057 * Math.sin(5 * u) + 0.023 * Math.sin(14 * u))]);
    }
  paint(c, path, '#241812');
  paint(c, path, '#27170bea', n + 1);
  c.save();
  c.clip();
  // Recessed wadding with an occluded edge; by the third hit the woven backing shows through.
  const padded = !paper && !cloth,
    down = isDown(hit),
    backing = padded && !down && n === 3;
  if (padded) {
    const fill = c.createLinearGradient(0, -w, 0, w);
    fill.addColorStop(0, down ? '#38312f' : '#462d1b');
    fill.addColorStop(0.29, down ? '#b8b1a7' : '#c79556');
    fill.addColorStop(0.63, down ? '#faf7ed' : '#f4dfac');
    fill.addColorStop(1, down ? '#6d6561' : '#81583c');
    c.fillStyle = fill;
  } else c.fillStyle = paper ? '#e9dfc6' : '#07090b';
  c.fillRect(-s, -w * 1.5, s * 2, 3 * w);
  if (backing) {
    c.save();
    c.scale(1, 0.42);
    blot(c, '#160e0cff', '#1c120f00', s * 0.82);
    c.restore();
    for (let i = -1; i <= 1; i++) {
      paint(
        c,
        [
          [i * s * 0.3 - 10, -w * 0.7],
          [i * s * 0.26 + 9, w * 0.64],
        ],
        '#342719d1',
        6,
      );
      paint(
        c,
        [
          [i * s * 0.3 - 12, -w * 0.68],
          [i * s * 0.26 + 7, w * 0.64],
        ],
        '#c6a67e86',
        1.4,
      );
    }
  }
  if (padded)
    for (let i = 0; i < n * 24; i++) {
      const x = (rng() - 0.5) * s * 1.92,
        y = (rng() - 0.5) * w * 2;
      if (backing && Math.abs(y) < w * 0.5 && Math.abs(x) < s * 0.43) continue;
      const r = (0.024 + rng() * 0.135) * s;
      const tuft = c.createRadialGradient(x, y - r * 0.26, 0, x, y, r);
      tuft.addColorStop(0, down ? (i % 3 ? '#fffef7' : '#c5bdb2') : i % 3 ? '#ffebc1' : '#d1a766');
      tuft.addColorStop(0.64, down ? '#e9e5dfba' : '#dab175ba');
      tuft.addColorStop(1, down ? '#9e948a00' : '#87542700');
      c.fillStyle = tuft;
      c.fillRect(x - r, y - r, r * 2, r * 2);
    }
  c.restore();
  for (const [x, y] of path) {
    const d = rng() - 0.5,
      e = rng() - 0.46;
    c.beginPath();
    c.moveTo(x, y);
    c.quadraticCurveTo(x + 11 * d, y - 17 * e, x + 21 * d, y + 18 * e);
    c.strokeStyle = cloth
      ? rng() < 0.6
        ? '#161719cd'
        : '#bec2c6df'
      : rng() < 0.23
        ? '#412918cb'
        : '#ffefcfdf';
    c.lineWidth = 0.38 + rng() * 0.94;
    c.stroke();
  }
}
// Store depth, open cracks and stressed edges in separate channels, not painted RGB.
// Backlit white stress lines run past the chip, but the dark cavity stops at its rim.
function shell(ctx, rng, { span, stage = 1, keycaps }) {
  const s = Math.max(5, Math.min(span * 0.097, keycaps ? 10 : 11 + Math.min(3, stage) * 5));
  ctx.rotate(rng() * 1.4 - 0.92);
  ctx.scale(1, 0.61 + rng() * 0.29);
  blot(ctx, '#ff0000fb', '#ff000000', s * 1.83);
  const lip = [];
  for (let i = 0; i < 13; i++) {
    const a = (i * 2 * Math.PI) / 13,
      r = s * (0.38 + 0.52 * rng());
    const x = Math.cos(a) * r,
      y = Math.sin(a) * r;
    lip.push([x, y]);
    if (i % 3 === 0) {
      const line = [
        [x, y],
        [x * 1.34, y * 1.46],
        [x * 2.06, y * 1.72],
        [x * 2.8 + 1, y * 2.1 + 3],
      ];
      paint(ctx, line, '#0000ff66', 2.7);
      paint(ctx, line, '#00ff00d5', 0.82);
    }
  }
  lip.push(lip[0]);
  paint(ctx, lip, '#0000ff91', 4.9);
  paint(ctx, lip, '#0000fffc', 2.2);
  paint(ctx, lip, '#00ff00ff');
  for (let i = 0; i < 13; i += 2) {
    const [x, y] = lip[i];
    paint(ctx, [[x * 1.18, y * 1.18], lip[i + 1], [x * 0.78, y * 0.76]], '#0000ffbc');
  }
}
function dent(ctx, rng, s) {
  ctx.rotate(-0.65 + rng() * 0.4);
  ctx.scale(1, 0.45);
  // Linear shader inputs: red depression, green furrow, blue polished lip.
  blot(ctx, '#ff0000ff', '#ff000000', s);
  for (let i = 0; i < 9; i++) {
    const y = (rng() - 0.5) * 14,
      x = (rng() - 0.5) * s * 0.72;
    const line = [
      [x - s, y],
      [x, y + rng() * 2],
      [x + s * 0.8, y + 2],
    ];
    paint(ctx, line, '#00ff00dc', 0.8 + rng() * 1.5);
    ctx.translate(0, 1.65);
    paint(ctx, line, '#0000ffe9', 0.54 + rng());
    ctx.translate(0, -1.65);
  }
}

// Raster is calibrated to the rest pose. Keep stamps inside the struck material on the struck object.
function photoCanvas(w, h) {
  const atlas = document.createElement('canvas');
  atlas.width = w;
  atlas.height = h;
  const dst = atlas.getContext('2d'),
    stamp = document.createElement('canvas');
  stamp.width = stamp.height = 769;
  const c = stamp.getContext('2d', { willReadFrequently: true });
  const texture = new T.CanvasTexture(atlas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = T.LinearFilter;
  texture.flipY = false;
  return { dst, stamp, c, texture };
}

export function createMarks(w, h, evidence, parts, renderer) {
  const gl = renderer.getContext();
  // The apartment records all damage in surface coordinates. Even clearing
  // an unused full-size photo canvas on restart can allocate its backing.
  const { dst, stamp, c, texture = null } = evidence ? photoCanvas(w, h) : {};
  // Rows 0 and 1 index parts and intact objects separately. Keeping the
  // physical width at one slot per part fits a 4096-wide GPU (3232 slots).
  // Each strike stores position/radius, normal/material and a link in each list.
  const slots = Math.max(256, parts.length + 1),
    boundsStart = 2 * slots,
    sideDamage = { value: false };
  // Rows 2 and 3 carry two immutable texels per part. Children inherit their parent's shell,
  // so another split never grows a fresh bezel or a second display stack.
  const first = boundsStart * 2;
  const baseLength = slots * 6 * 4;
  let field = new Float32Array(baseLength),
    next = first;
  let movedFirst, movedLast;
  function makeTexture() {
    const map = new T.DataTexture(field, slots, field.length / (4 * slots), T.RGBAFormat, T.FloatType);
    map.onUpdate = () => {
      if (map.source.dataReady) return; // Three already sent a full structural edit.
      // Only the physical addresses changed. Exclude the headers, immutable
      // bounds and spatial index; send one contiguous span while Three has
      // the texture bound. WebGL2's source offset counts floats, not bytes.
      const y = Math.floor(movedFirst / slots);
      const rows = Math.floor(movedLast / slots) - y + 1;
      const x = rows === 1 ? movedFirst % slots : 0;
      const w = rows === 1 ? movedLast - movedFirst + 1 : slots;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, rows, gl.RGBA, gl.FLOAT, field, 4 * (y * slots + x));
      map.source.dataReady = true;
    };
    return map;
  }
  const localHits = { value: makeTexture() };
  function changeField() {
    // A new strike, rewind, grid rebuild or context restore supersedes
    // any pending address-only upload, including one on a culled pass.
    localHits.value.source.dataReady = true;
    localHits.value.needsUpdate = true;
  }
  let gridDirty = false, indexed = 0, gridTexels = 0;
  function ensure(length) {
    if (length <= field.length) return;
    const larger = new Float32Array(Math.ceil(length / baseLength) * baseLength);
    larger.set(field);
    field = larger;
    localHits.value.dispose();
    localHits.value = makeTexture();
  }
  function invalidate(piece) {
    if (field[piece * 4 + 2] >= 8) gridDirty = true;
  }
  function bindPart(part, geometry) {
    if (
      part.kind !== 'screen' &&
      part.kind !== 'plastic' &&
      !(part.kind === 'metal' && (part.role === 'case' || part.role === 'housing' || part.role === 'fascia'))
    )
      return;
    // Horizontal principal axes, measured on the untransformed model (including interleaved scans).
    const p = geometry.attributes.position,
      n = p.count;
    let sx = 0,
      sz = 0,
      xx = 0,
      xz = 0,
      zz = 0;
    for (let i = 0; i < n; i++) {
      const x = p.getX(i),
        z = p.getZ(i);
      sx += x;
      sz += z;
      xx += x * x;
      xz += x * z;
      zz += z * z;
    }
    const a = 0.5 * Math.atan2(2 * (xz - (sx * sz) / n), xx - zz - (sx * sx - sz * sz) / n);
    let nx = -Math.sin(a),
      nz = Math.cos(a);
    if (part.kind === 'screen') {
      const eye = new T.Vector3().setFromMatrixPosition(part.fromModel.clone().invert());
      if (nx * (eye.x - sx / n) + nz * (eye.z - sz / n) < 0) {
        nx = -nx;
        nz = -nz;
      }
    }
    let left = Infinity,
      right = -Infinity,
      back = Infinity,
      front = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = p.getX(i),
        z = p.getZ(i),
        u = x * nz - z * nx,
        d = x * nx + z * nz;
      left = Math.min(left, u);
      right = Math.max(right, u);
      back = Math.min(back, d);
      front = Math.max(front, d);
    }
    const box = geometry.boundingBox;
    field.set([nx, nz, front, back, left, right, box.min.y, box.max.y], (boundsStart + part.index * 2) * 4);
    changeField();
  }
  function append(slot, lane) {
    const header = slot * 4,
      tail = field[header + 1];
    if (tail) field[tail * 4 + 8 + lane] = next;
    else field[header] = next;
    field[header + 1] = next;
    field[header + 2]++;
  }
  function addSide({
    piece,
    id,
    index,
    localPoint,
    localNormal,
    kind,
    stage = 1,
    axis = 0,
    seam,
    reach,
    role,
    plaster,
  }) {
    // A deepening blow at the same spot extends the fissures. Don't add a
    // shader iteration per click or keep overpainting the same chalk dust.
    if (axis === 5 || axis === 6) {
      // Coalesce adjacent motor samples only. Paint applied over an older
      // cut must remain below the new one when the action is replayed.
      const i = field[piece * 4 + 1] * 4;
      if (
        i &&
        field[i + 11] === axis &&
        Math.abs(field[i + 7] - index) < 0.04 &&
        field[i + 4] * localNormal.x + field[i + 5] * localNormal.y + field[i + 6] * localNormal.z > 0.99 &&
        (field[i] - localPoint.x) ** 2 +
          (field[i + 1] - localPoint.y) ** 2 +
          (field[i + 2] - localPoint.z) ** 2 <
          0.004 ** 2
      ) {
        if (reach > field[i + 3]) {
          field[i + 3] = reach;
          invalidate(piece);
          changeField();
        }
        return;
      }
    } else if (plaster && axis === 3) {
      for (let i = field[piece * 4] * 4; i; i = field[i + 8] * 4) {
        if (
          field[i + 11] !== 3 ||
          field[i + 4] !== localNormal.x ||
          field[i + 5] !== localNormal.y ||
          field[i + 6] !== localNormal.z
        )
          continue;
        if (
          (field[i] - localPoint.x) ** 2 +
            (field[i + 1] - localPoint.y) ** 2 +
            (field[i + 2] - localPoint.z) ** 2 >
          0.012 ** 2
        )
          continue;
        if (reach > field[i + 3]) {
          field[i + 3] = reach;
          field[i + 10] = stage;
          invalidate(piece);
          changeField();
        }
        return;
      }
    }
    const start = next * 4;
    ensure(start + 12);
    // New strikes occupy the old grid tail. Neither of their list links
    // may inherit a packed pointer from it.
    field[start + 8] = field[start + 9] = 0;
    const level = Math.min(stage, seam ? 5 : 4);
    (seam?.origin ?? localPoint).toArray(field, start);
    const pane = kind === 'glass' && ['window', 'mirror', 'showerScreen', 'ovenPane'].includes(role);
    field[start + 3] =
      reach ??
      (seam
        ? seamRadius(level)
        : kind === 'fabric'
          ? 0.067 + level * 0.044
          : kind === 'wood'
            ? 0.058 + level * 0.058
            : pane
              ? role === 'window'
                ? 0.48
                : 0.29
              : 0.078);
    (seam?.normal ?? localNormal).toArray(field, start + 4);
    field[start + 7] = index;
    field[start + 10] = level;
    field[start + 11] = axis;
    append(piece, 0);
    append(slots + id, 1);
    next += 3;
    if (indexed) gridDirty = true;
    else invalidate(piece);
    sideDamage.value = true;
    changeField();
    return next - 3;
  }
  const spray = createSpray(addSide, (x, y, layer, size, data) => {
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, x, y, layer, size, size, 1, gl.RGBA, gl.UNSIGNED_BYTE, data);
  }, {
    copy: (from, to) => copyAtlas(renderer, from, to),
    move(record, index) {
      const address = record + 1, map = localHits.value;
      field[address * 4 + 3] = index;
      if (map.source.dataReady) {
        if (renderer.properties.get(map).__version !== map.version) return; // Full upload pending.
        movedFirst = movedLast = address;
        map.source.dataReady = false;
        map.needsUpdate = true;
      } else {
        movedFirst = Math.min(movedFirst, address);
        movedLast = Math.max(movedLast, address);
      }
    },
    invalidate,
  });
  const main = new T.Frustum(), reflected = new T.Frustum(), clip = new T.Matrix4(), box = new T.Box3();
  const seen = new Uint32Array(slots), inView = new Uint8Array(slots);
  let pass = 0, owners, secondary;
  function visible(binding) {
    for (const { piece } of binding.refs) {
      if (seen[piece] !== pass) {
        seen[piece] = pass;
        const p = owners[piece], mesh = p.mesh;
        // A drill ejects a painted core without adding it to p.shards.
        // Like other fragments it can draw far beyond the owner's bounds.
        // Cloth refits its own bounds before each pass.
        let live = p.shards || p.bored || p.loose || p.moved || p.free || p.study === 'citrus' ||
          mesh.geometry.attributes.compression || !mesh.matrixWorld.equals(p.fit);
        if (!live && (secondary || (mesh.userData.batch ?? mesh).visible)) {
          if (p.weave) box.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
          else box.copy(p.box);
          box.expandByScalar(0.04);
          live = main.intersectsBox(box) || (secondary && reflected.intersectsBox(box));
        }
        inView[piece] = live ? 1 : 0;
      }
      if (inView[piece]) return true;
    }
    return false;
  }
  function prepare(parts, camera, eye, probe) {
    owners = parts;
    pass++;
    if (probe) camera = eye;
    secondary = camera !== eye;
    main.setFromProjectionMatrix(clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    if (secondary) reflected.setFromProjectionMatrix(clip.multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse));
    spray.prepare(visible, probe);
    if (!gridDirty) return;
    const grid = buildGrid(field, slots, next, spray.boxes(field));
    indexed = grid.count;
    gridTexels = grid.data.length / 4;
    ensure(4 * next + grid.data.length);
    field.set(grid.data, 4 * next);
    changeField();
    gridDirty = false;
  }
  function restore() {
    changeField();
    spray.restore();
  }
  function stats() {
    return { ...spray.stats(), indexed, gridTexels, records: (next - first) / 3, strikeBytes: field.byteLength };
  }
  function clear() {
    gridDirty = false;
    indexed = gridTexels = 0;
    if (texture) {
      dst.clearRect(0, 0, w, h);
      texture.needsUpdate = true;
    }
    if (sideDamage.value) {
      // Keep the immutable part bounds, but release excess strike rows.
      if (field.length > baseLength) {
        const base = new Float32Array(baseLength);
        base.set(field.subarray(boundsStart * 4, first * 4), boundsStart * 4);
        field = base;
        localHits.value.dispose();
        localHits.value = makeTexture();
      } else {
        field.fill(0, 0, boundsStart * 4);
        field.fill(0, first * 4, next * 4);
      }
      changeField();
      next = first;
      sideDamage.value = false;
    }
  }
  function reach({ piece, x, y, grain }, sign) {
    const dx = Math.cos(grain) * sign,
      dy = Math.sin(grain) * sign;
    for (let j = 1; j <= 108; j++) {
      const u = x + Math.round(dx * j),
        v = y + Math.round(dy * j);
      if (u < 0 || u >= w || v < 0 || v >= h || evidence[(v * w + u) * 4 + 2] !== piece) return j;
    }
    return 108;
  }
  function add(hit) {
    if (hit.cut) {
      if (hit.plaster) addSide(hit);
      // Axis codes 4, 7 and 8 are reserved for paint projection charts.
      addSide({ ...hit, axis: hit.tool === 'saw' ? 6 : 5, index: hit.cut.angle, reach: hit.cut.radius });
      return;
    }
    if (hit.unmapped) {
      addSide(hit);
      if (hit.study && !hit.seam && !hit.plaster && !hit.landing) {
        const axis = hit.tool === 'pry' ? 10 : hit.tool === 'axe' ? 11 : hit.tool === 'mallet' ? 12 : 0;
        if (axis)
          addSide({
            ...hit,
            axis,
            index: axis === 11 ? 1.18 + 0.18 * (hit.variant ?? 0) : 1.57,
            reach: axis === 10 ? 0.053 : axis === 11 ? 0.076 : 0.095,
          });
      }
      return;
    }
    const { x, y, kind, id, index, seed } = hit;
    const r = kind === 'screen' ? 384 : 160,
      d = r * 2 + 1;
    const rng = createRng(seed);
    c.clearRect(0, 0, d, d);
    c.save();
    c.translate(r, r);
    if (kind === 'screen') display(c, rng, hit, r);
    else if (kind === 'glass' || kind === 'ceramic' || isAcrylic(hit))
      fault(c, rng, Math.min(126, hit.span * (kind === 'ceramic' ? 0.35 : 0.63)), true);
    else if (kind === 'wood') splinter(c, rng, hit, reach(hit, -1), reach(hit, 1));
    else if (kind === 'fabric' || kind === 'paper') tear(c, rng, hit);
    else if (kind === 'plastic') shell(c, rng, hit);
    else dent(c, rng, isAssembly(hit) ? Math.max(8, Math.min(hit.span * 0.19, 14 + 7 * hit.stage)) : 30);
    c.restore();
    const x0 = Math.max(0, x - r),
      y0 = Math.max(0, y - r),
      width = Math.min(w, x + r + 1) - x0,
      height = Math.min(h, y + r + 1) - y0;
    const img = c.getImageData(x0 - x + r, y0 - y + r, width, height);
    const local = kind === 'wood' || kind === 'fabric' || kind === 'plastic' || isAssembly(hit),
      pane = hit.profile === 'cabinet' && kind === 'glass';
    for (let j = 0; j < height; j++) {
      let k = ((j + y0) * w + x0) * 4;
      for (let i = j * width * 4, stop = i + width * 4; i < stop; i += 4, k += 4)
        if (
          evidence[k] !== id ||
          evidence[k + 1] !== index ||
          (local && evidence[k + 2] !== hit.piece) ||
          (pane && parts[evidence[k + 2] - 1]?.bay !== hit.bay)
        )
          img.data[i + 3] = 0;
    }
    c.putImageData(img, 0, 0);
    dst.drawImage(stamp, 0, 0, width, height, x0, y0, width, height);
    texture.needsUpdate = true;
  }
  return { texture, localHits, sideDamage, bindPart, add, clear, spray, prepare, restore, stats };
}
