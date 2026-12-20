import * as T from 'three';
import { validPose } from './shared-contacts.js';
import { animateTool, equip } from './crew-tools.js';

function suitColor(id) {
  const hue = Array.from(id).reduce((v, c) => (v * 31 + c.charCodeAt(0)) % 360, 0);
  return 'hsl(' + hue + ', 75%, 51%)';
}

// Free4Talk renders names inside its own frame. Match each row to the
// corresponding work suit without accessing profile data.
export function showRoster(app, pause, list) {
  let previous;
  function update() {
    if (pause.state !== 'paused') return;
    const members = app.members;
    const key = JSON.stringify(members.map((p) => [p.id, p.role]));
    if (key === previous) return;
    previous = key;
    list.replaceChildren(
      ...members.map(({ id, role }) => {
        const row = document.createElement('li');
        const name = document.createElement('iframe');
        const tag = document.createElement('span');
        row.style.setProperty('--suit', suitColor(id));
        name.title = 'Free4Talk participant name';
        name.tabIndex = -1;
        name.setAttribute('sandbox', 'allow-scripts allow-same-origin');
        name.src =
          'https://www.free4talk.com/external-app-client.html?' +
          new URLSearchParams({
            type: 'name',
            id,
            color: '#ffffff',
            fontSize: '14px',
            lineHeight: '22px',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          });
        tag.textContent = (id === app.me.id ? 'You · ' : '') + (role === 'OWNER' ? 'Owner' : 'Guest');
        row.append(name, tag);
        return row;
      }),
    );
  }
  pause.listen(update);
  app.watch(update);
}

// Work suits are visual only. Keep them out of the picker's surface list.
export function createCrew(scene, camera) {
  const players = new Map();
  const box = new T.BoxGeometry(),
    capsule = new T.CapsuleGeometry(0.5, 1, 4, 10);
  const rubber = new T.Color(0x24282c);
  const visor = new T.MeshStandardMaterial({ color: 0x75cedb, metalness: 0.55, roughness: 0.18 });
  const stripe = new T.MeshBasicMaterial({ color: 0xf1ffd2 });
  const cloth = new T.MeshStandardMaterial();
  const batches = [
    { geometry: capsule, material: cloth },
    { geometry: box, material: cloth },
    { geometry: capsule, material: visor },
    { geometry: box, material: stripe },
  ];
  let dirty = false,
    removed = false,
    colorsChanged = false;
  // Capture both views that contributed to the cached room. Suits don't cast
  // shadows, so animation outside both views can't change the cached picture.
  const front = new T.Frustum(),
    mirror = new T.Frustum(),
    clip = new T.Matrix4();
  const bounds = new T.Sphere(new T.Vector3(), 1.85);
  let reflected = false;
  function views(eye) {
    front.setFromProjectionMatrix(clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    reflected = !!eye;
    if (eye) mirror.setFromProjectionMatrix(clip.multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse));
  }
  function inView(root) {
    if (!root.visible) return false;
    bounds.center.copy(root.position);
    bounds.center.y -= 0.64;
    return front.intersectsSphere(bounds) || (reflected && mirror.intersectsSphere(bounds));
  }
  // The rig lives outside the scene. Until updateMatrixWorld its matrices
  // still describe the last image, including the old arm and leg positions.
  const damage = new T.Box2(),
    transform = new T.Matrix4(),
    corner = new T.Vector4(),
    pixel = new T.Vector2();
  function include({ root, parts }) {
    bounds.center.setFromMatrixPosition(root.matrixWorld);
    bounds.center.y -= 0.64;
    if (!front.intersectsSphere(bounds)) return true;
    for (const { parent, local, batch } of parts) {
      transform.multiplyMatrices(clip, parent.matrixWorld).multiply(local);
      const h = batch.geometry === capsule ? 1 : 0.5;
      for (let i = 0; i < 8; i++) {
        corner.set(i & 1 ? 0.5 : -0.5, i & 2 ? h : -h, i & 4 ? 0.5 : -0.5, 1).applyMatrix4(transform);
        // A bound straddling the eye cannot be projected conservatively.
        if (corner.w <= 0) return false;
        damage.expandByPoint(pixel.set(corner.x / corner.w, corner.y / corner.w));
      }
    }
    return true;
  }
  function crop(frame) {
    const { width, height, scissor } = frame;
    const { min, max } = damage;
    // Leave a guard for sample coverage and derivatives at silhouettes.
    const x = Math.max(0, Math.floor((min.x + 1) * width / 2) - 2),
      y = Math.max(0, Math.floor((min.y + 1) * height / 2) - 2),
      right = Math.min(width, Math.ceil((max.x + 1) * width / 2) + 2),
      top = Math.min(height, Math.ceil((max.y + 1) * height / 2) + 2);
    if (right <= x || top <= y || (right - x) * (top - y) > width * height * 0.9) return false;
    scissor.set(x, y, right - x, top - y);
    return true;
  }
  // Keep the articulated transforms off the scene graph. Submit all suits in
  // four draws, sharing the same matrices between the eye and the mirror.
  const matrix = new T.Matrix4();
  function prepare(frame) {
    if (!dirty) return false;
    let partial =
      !!frame &&
      !reflected &&
      !removed &&
      transform.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).equals(clip);
    damage.makeEmpty();
    dirty = false;
    removed = false;
    for (const batch of batches) {
      const needed = players.size * batch.perSuit;
      if (needed && (!batch.mesh || batch.mesh.instanceMatrix.count < needed)) {
        if (batch.mesh) {
          scene.remove(batch.mesh);
          batch.mesh.dispose();
        }
        const capacity = 2 ** Math.ceil(Math.log2(needed));
        const mesh = new T.InstancedMesh(batch.geometry, batch.material, capacity);
        batch.mesh = mesh;
        colorsChanged = true;
        mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
        scene.add(mesh);
      }
      if (batch.mesh) batch.mesh.count = 0;
    }
    for (const p of players.values()) {
      const { root, parts } = p;
      const moved = p.changed;
      p.changed = false;
      if (partial && moved && p.drawn) partial = include(p);
      p.drawn = root.visible;
      if (!root.visible) continue;
      root.updateMatrixWorld();
      if (partial && moved) partial = include(p);
      for (const { parent, local, color, batch } of parts) {
        const mesh = batch.mesh;
        if (colorsChanged && color) mesh.setColorAt(mesh.count, color);
        mesh.setMatrixAt(mesh.count++, matrix.multiplyMatrices(parent.matrixWorld, local));
      }
    }
    for (const { mesh } of batches) {
      if (!mesh) continue;
      mesh.visible = mesh.count > 0;
      if (!mesh.visible) continue;
      mesh.computeBoundingSphere();
      mesh.instanceMatrix.needsUpdate = true;
      if (colorsChanged && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    colorsChanged = false;
    return partial && crop(frame);
  }
  const angles = new T.Euler(0, 0, 0, 'YXZ'),
    rotation = new T.Quaternion();
  function make(id, pos) {
    const suit = new T.Color(suitColor(id));
    const root = new T.Group(),
      head = new T.Group(),
      parts = [],
      legs = [],
      arms = [];
    root.visible = false;
    root.add(head);
    root.position.copy(pos);
    function part(parent, material, x, y, z, w, h, d, rounded = false, tilt = 0) {
      const batch = batches[material === visor ? 2 : material === stripe ? 3 : rounded ? 0 : 1];
      const local = new T.Matrix4().makeScale(w, rounded ? h / 2 : h, d).setPosition(x, y, z);
      if (tilt) local.makeRotationX(tilt).scale(new T.Vector3(w, h, d)).setPosition(x, y, z);
      parts.push({ parent, local, color: material.isColor ? material : null, batch });
    }
    part(root, suit, 0, -0.44, 0, 0.4, 0.72, 0.26, true);
    part(root, rubber, 0, -0.61, 0, 0.37, 0.08, 0.25);
    part(root, stripe, 0, -0.32, 0, 0.4, 0.04, 0.26);
    part(head, rubber, 0, -0.02, 0, 0.27, 0.34, 0.28, true);
    part(head, suit, 0, 0.09, 0, 0.31, 0.16, 0.32, true);
    part(head, suit, 0, 0.055, -0.1, 0.31, 0.025, 0.22);
    part(head, visor, 0, -0.015, -0.113, 0.24, 0.1, 0.075, true);
    for (const side of [-1, 1]) {
      const arm = new T.Group(),
        leg = new T.Group();
      arm.position.set(0.237 * side, -0.23, 0);
      leg.position.set(0.101 * side, -0.69, 0);
      root.add(arm, leg);
      arms.push(arm);
      legs.push(leg);
      part(arm, suit, 0, -0.23, 0, 0.137, 0.61, 0.15, true);
      part(arm, rubber, 0, -0.55, 0, 0.128, 0.19, 0.145, true);
      part(leg, rubber, 0, -0.34, 0, 0.18, 0.82, 0.195, true);
      part(leg, stripe, 0, -0.56, 0, 0.156, 0.034, 0.17);
      part(leg, rubber, 0, -0.75, -0.034, 0.175, 0.14, 0.26);
    }
    const wrist = new T.Group();
    wrist.position.set(0, -0.55, 0);
    arms[1].add(wrist);
    for (const batch of batches) batch.perSuit ??= parts.filter((part) => part.batch === batch).length;
    return {
      root, head, legs, arms, parts, pos, wrist, part, bodyCount: parts.length,
      yaw: 0, pitch: 0, phase: 0, swing: 0, stride: 0, power: 0, active: false,
    };
  }
  function remove(id) {
    players.delete(id);
    dirty = colorsChanged = removed = true;
  }
  return {
    views,
    prepare,
    members(ids) {
      for (const id of players.keys()) if (!ids.includes(id)) remove(id);
    },
    pose(id, pose, tool, active, color) {
      if (!validPose(pose)) return;
      let player = players.get(id);
      if (!player) {
        player = make(id, new T.Vector3().fromArray(pose));
        players.set(id, player);
      }
      angles.setFromQuaternion(rotation.fromArray(pose, 3));
      player.pos.fromArray(pose);
      player.yaw = angles.y;
      player.pitch = angles.x;
      player.seen = performance.now();
      equip(player, tool, color);
      if (active === true && !player.active && !player.motor) player.swing = 1;
      player.active = active === true;
    },
    hit(id, tool, color) {
      const player = players.get(id);
      if (!player || tool === 'door') return;
      equip(player, tool, color);
      if (player.motor) player.power = 1;
      else if (!player.swing) player.swing = 1;
    },
    step(dt) {
      let changed = false;
      const k = 1 - Math.exp(-dt * 18),
        now = performance.now();
      for (const [id, p] of players) {
        if (now - p.seen > 4000) {
          changed ||= inView(p.root);
          remove(id);
          continue;
        }
        const { root, head, pos, legs, arms } = p;
        if (p.equipped) {
          // The previous silhouette has a different set of pieces. Invalidate
          // the crop and re-pack colours for players following this one.
          for (const batch of batches)
            batch.perSuit = Math.max(batch.perSuit, p.parts.filter((part) => part.batch === batch).length);
          colorsChanged = removed = true;
        }
        if (now - p.seen > 1400) p.active = false;
        const distance = root.position.distanceTo(pos);
        const yaw = T.MathUtils.euclideanModulo(p.yaw - root.rotation.y + Math.PI, 2 * Math.PI) - Math.PI;
        const visible = camera.position.distanceToSquared(pos) > 0.32;
        if (
          visible === root.visible &&
          distance < 0.001 &&
          Math.abs(yaw) < 0.002 &&
          Math.abs(head.rotation.x - p.pitch) < 0.002 &&
          !p.equipped &&
          !(p.motor && p.active) &&
          !p.power &&
          !p.swing &&
          p.stride < 0.002
        )
          continue;
        dirty = p.changed = true;
        p.equipped = false;
        changed ||= inView(root);
        if (root.visible !== visible) colorsChanged = true;
        root.visible = visible;
        root.position.lerp(pos, k);
        changed ||= inView(root);
        root.rotation.y += k * yaw;
        head.rotation.x += k * (p.pitch - head.rotation.x);
        p.phase += distance * k * 4.3;
        p.stride += k * (Math.min(0.48, distance * 3) - p.stride);
        p.swing = Math.max(0, p.swing - dt * 2);
        p.power = p.motor && p.active ? Math.min(1, p.power + dt * 6) : Math.max(0, p.power - dt * 4);
        for (let i = 0; i < 2; i++) {
          legs[i].rotation.x = Math.sin(p.phase) * p.stride * (i ? 1 : -1);
          arms[i].rotation.x = 0.16 - legs[i].rotation.x + (i ? 1.6 * p.swing : 0);
        }
        if (p.tool) animateTool(p, now);
      }
      return changed;
    },
    get size() {
      return players.size;
    },
  };
}
