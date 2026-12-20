import * as T from 'three';
import { validPose } from './shared-contacts.js';
import { crewGear } from '../render/crew-gear.js';
import { equip } from './crew-tools.js';
import { makeRig, animateRig, pulseDuration } from './crew-rig.js';
import { swingTiming } from '../render/swing.js';

function suitColor(id) {
  const hue = Array.from(id).reduce((v, c) => (v * 31 + c.charCodeAt(0)) % 360, 0);
  return 'hsl(' + hue + ', 75%, 51%)';
}

// Free4Talk renders names inside its own frame. Match each row to the
// corresponding work suit without accessing profile data.
export function showRoster(app, pause, list) {
  let previous;
  function update() {
    if (pause.state !== 'paused') {
      // Each name is a separate Free4Talk document with its own scripts.
      if (previous !== undefined) list.replaceChildren();
      previous = undefined;
      return;
    }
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
export function createCrew(scene, camera, view = []) {
  const players = new Map();
  // All visors and held tools share one physical material.
  const box = new T.BoxGeometry(),
    capsule = new T.LatheGeometry(
      [[0, -1], [0.37, -0.88], [0.49, -0.51], [0.5, 0.52], [0.4, 0.87], [0, 1]]
        .map(([r, y]) => new T.Vector2(r, y)), 8,
    );
  const gear = crewGear(view, capsule);
  scene.add(gear.mesh);
  const beacon = new T.MeshBasicMaterial();
  const cloth = new T.MeshLambertMaterial();
  const batches = [
    { geometry: capsule, material: cloth },
    { geometry: box, material: cloth },
    { geometry: new T.SphereGeometry(0.5, 8, 5), material: beacon },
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
  const markBounds = new T.Sphere(new T.Vector3(), 0.061);
  let reflected = false;
  function views(eye) {
    front.setFromProjectionMatrix(clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    reflected = !!eye;
    if (eye) mirror.setFromProjectionMatrix(clip.multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse));
  }
  function seen(sphere) {
    return front.intersectsSphere(sphere) || (reflected && mirror.intersectsSphere(sphere));
  }
  function inView({ root, dot }) {
    if (!root.visible) return false;
    bounds.center.copy(root.position);
    bounds.center.y -= 0.64;
    if (seen(bounds)) return true;
    if (!dot.scale.x) return false;
    markBounds.center.copy(dot.position).applyQuaternion(root.quaternion).add(root.position);
    return seen(markBounds);
  }
  // The rig lives outside the scene. Until updateMatrixWorld its matrices
  // still describe the last image, including the old arm and leg positions.
  const damage = new T.Box2(),
    transform = new T.Matrix4(),
    corner = new T.Vector4(),
    pixel = new T.Vector2();
  function include({ root, parts, wrist, model }) {
    bounds.center.setFromMatrixPosition(root.matrixWorld);
    bounds.center.y -= 0.64;
    const bodyVisible = front.intersectsSphere(bounds);
    for (const { parent, local, batch } of parts) {
      if (batch.material === beacon) {
        if (!parent.matrixWorld.getMaxScaleOnAxis()) continue;
        markBounds.center.setFromMatrixPosition(parent.matrixWorld);
        if (!front.intersectsSphere(markBounds)) continue;
      } else if (!bodyVisible) continue;
      transform.multiplyMatrices(clip, parent.matrixWorld).multiply(local);
      if (!project(batch === gear || batch.geometry === capsule ? 1 : 0.5)) return false;
    }
    if (bodyVisible && model) {
      transform.multiplyMatrices(clip, wrist.matrixWorld).multiply(model.bounds);
      return project(0.5);
    }
    return true;
  }
  function project(h) {
    for (let i = 0; i < 8; i++) {
      corner.set(i & 1 ? 0.5 : -0.5, i & 2 ? h : -h, i & 4 ? 0.5 : -0.5, 1).applyMatrix4(transform);
      // A bound straddling the eye cannot be projected conservatively.
      if (corner.w <= 0) return false;
      damage.expandByPoint(pixel.set(corner.x / corner.w, corner.y / corner.w));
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
  const matrix = new T.Matrix4(), suits = new T.Sphere(), marks = new T.Sphere();
  function prepare(frame) {
    if (!dirty) return false;
    let partial =
      !!frame &&
      !reflected &&
      !removed &&
      transform.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).equals(clip);
    damage.makeEmpty();
    suits.makeEmpty();
    marks.makeEmpty();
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
        mesh.boundingSphere = new T.Sphere();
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
      if (moved) root.updateMatrixWorld();
      if (partial && moved) partial = include(p);
      // Bound each actor once instead of rescanning every instance in
      // each batch. The remote reticle can lie beyond the body bounds.
      bounds.center.copy(root.position);
      bounds.center.y -= 0.64;
      suits.union(bounds);
      if (p.dot.scale.x) {
        markBounds.center.setFromMatrixPosition(p.dot.matrixWorld);
        marks.union(markBounds);
      }
      for (const { parent, local, color, batch } of parts) {
        if (batch === gear) {
          gear.visor(matrix.multiplyMatrices(parent.matrixWorld, local));
          continue;
        }
        const mesh = batch.mesh;
        if (!moved && !colorsChanged) {
          mesh.count++;
          continue;
        }
        if (colorsChanged && color) mesh.setColorAt(mesh.count, color);
        mesh.setMatrixAt(mesh.count++, matrix.multiplyMatrices(parent.matrixWorld, local));
      }
      gear.draw(p);
    }
    gear.finish(suits);
    for (const { mesh } of batches) {
      if (!mesh) continue;
      mesh.boundingSphere.copy(mesh.material === beacon ? marks : suits);
      mesh.visible = !mesh.boundingSphere.isEmpty();
      if (!mesh.count) continue;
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
    const root = new T.Group(), parts = [];
    root.visible = false;
    root.position.copy(pos);
    function part(parent, material, x, y, z, w, h, d, rounded = false, tilt = 0) {
      const batch = material === gear ? gear : batches[rounded ? 0 : 1];
      const local = new T.Matrix4().makeScale(w, rounded ? h / 2 : h, d).setPosition(x, y, z);
      if (tilt) local.makeRotationX(tilt).scale(new T.Vector3(w, h, d)).setPosition(x, y, z);
      parts.push({ parent, local, color: material.isColor ? material : null, batch });
    }
    function marker(parent, color, w, h, d) {
      parts.push({ parent, local: new T.Matrix4().makeScale(w, h, d), color, batch: batches[2] });
    }
    const rig = makeRig(root, suit, part, gear, marker);
    for (const batch of batches) batch.perSuit ??= parts.filter((part) => part.batch === batch).length;
    return {
      ...rig, root, parts, pos, models: gear.models, phaseTime: 0,
      yaw: 0, pitch: 0, phase: 0, swing: 0, stride: 0, power: 0, active: false,
    };
  }
  function reachable(point, pose) {
    return Array.isArray(point) && point.length === 3 &&
      point.every(Number.isFinite) &&
      Math.hypot(point[0] - pose[0], point[1] - pose[1], point[2] - pose[2]) <= 2.201;
  }
  function pose(id, coords, tool, active, color, aim) {
    if (!validPose(coords)) return;
    let player = players.get(id);
    if (!player) {
      player = make(id, new T.Vector3().fromArray(coords));
      players.set(id, player);
    }
    angles.setFromQuaternion(rotation.fromArray(coords, 3).normalize());
    player.pos.fromArray(coords);
    player.yaw = angles.y;
    player.pitch = angles.x;
    player.seen = performance.now();
    const visible = reachable(aim, coords);
    if (visible !== player.hasAim || (visible && !player.aim.equals(delta.fromArray(aim)))) {
      player.hasAim = visible;
      if (visible) player.aim.fromArray(aim);
      player.aimChanged = true;
    }
    equip(player, tool, color);
    if (active === true && !player.active && !player.motor && !player.pulse) player.swing = swingTiming.recovery;
    player.active = active === true;
  }
  const delta = new T.Vector3(), up = new T.Vector3(0, 1, 0);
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
    pose,
    hit(id, { tool, color, point, pose: coords }) {
      if (tool === 'door' || !validPose(coords) || !reachable(point, coords)) return;
      if (!players.has(id)) pose(id, coords, tool, false, color);
      const player = players.get(id);
      equip(player, tool, color);
      player.impact.fromArray(point);
      player.pulse = pulseDuration;
      if (player.motor) player.power = 1;
      else player.swing = swingTiming.recovery - swingTiming.contact;
    },
    step(dt) {
      let changed = false;
      const k = 1 - Math.exp(-dt * 18),
        now = performance.now();
      for (const [id, p] of players) {
        if (now - p.seen > 4000) {
          changed ||= inView(p);
          remove(id);
          continue;
        }
        const { root, pos } = p;
        if (p.equipped) removed = true; // The previous tool has different bounds.
        if (now - p.seen > 1400) p.active = false;
        const distance = root.position.distanceTo(pos);
        const yaw = T.MathUtils.euclideanModulo(p.yaw - root.rotation.y + Math.PI, 2 * Math.PI) - Math.PI;
        const visible = camera.position.distanceToSquared(pos) > 0.32;
        if (
          visible === root.visible &&
          distance < 0.001 &&
          Math.abs(yaw) < 0.002 &&
          Math.abs(p.elevation - p.pitch) < 0.002 &&
          !p.aimChanged &&
          !p.pulse &&
          !p.equipped &&
          !(p.motor && p.active) &&
          !p.power &&
          !p.swing &&
          p.stride < 0.002
        )
          continue;
        dirty = p.changed = true;
        p.equipped = p.aimChanged = false;
        changed ||= inView(p);
        if (root.visible !== visible) colorsChanged = true;
        root.visible = visible;
        delta.subVectors(pos, root.position);
        root.position.lerp(pos, k);
        root.rotation.y += k * yaw;
        p.elevation += k * (p.pitch - p.elevation);
        // Phase follows horizontal distance, so jumps do not pedal the legs.
        delta.y = 0;
        const walked = k * delta.length();
        if (walked > 0.0001) {
          delta.normalize().applyAxisAngle(up, -root.rotation.y);
          p.travel.lerp(delta, k);
          p.phase += walked * 4.3;
        }
        p.stride += k * (Math.min(1, walked / Math.max(0.001, dt * 1.6)) - p.stride);
        p.swing = Math.max(0, p.swing - dt);
        p.power = p.motor && p.active ? Math.min(1, p.power + dt * 6) : Math.max(0, p.power - dt * 4);
        if (p.motor) p.phaseTime = p.power ? p.phaseTime + dt * p.power : 0;
        p.pulse = Math.max(0, p.pulse - dt);
        if (visible) animateRig(p, now);
        changed ||= inView(p);
      }
      return changed;
    },
    get size() {
      return players.size;
    },
  };
}
