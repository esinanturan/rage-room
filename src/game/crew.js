import * as T from 'three';
import { validPose } from './shared-contacts.js';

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
  const rubber = new T.MeshStandardMaterial({ color: 0x24282c });
  const visor = new T.MeshStandardMaterial({ color: 0x75cedb, metalness: 0.55, roughness: 0.18 });
  const stripe = new T.MeshBasicMaterial({ color: 0xf1ffd2 });
  const angles = new T.Euler(0, 0, 0, 'YXZ'),
    rotation = new T.Quaternion();
  function make(id, pos) {
    const suit = new T.MeshStandardMaterial({ color: new T.Color(suitColor(id)) });
    const root = new T.Group(),
      head = new T.Group(),
      legs = [],
      arms = [];
    scene.add(root);
    root.add(head);
    root.position.copy(pos);
    function part(parent, material, x, y, z, w, h, d, rounded = false) {
      const mesh = new T.Mesh(rounded ? capsule : box, material);
      mesh.position.set(x, y, z);
      mesh.scale.set(w, rounded ? h / 2 : h, d);
      parent.add(mesh);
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
    return { root, head, legs, arms, suit, pos, yaw: 0, pitch: 0, phase: 0, swing: 0, stride: 0 };
  }
  function remove(id, player) {
    scene.remove(player.root);
    player.suit.dispose();
    players.delete(id);
  }
  return {
    members(ids) {
      for (const [id, player] of players) if (!ids.includes(id)) remove(id, player);
    },
    pose(id, pose) {
      if (!validPose(pose)) return;
      const pos = new T.Vector3().fromArray(pose);
      const player = players.get(id) ?? make(id, pos);
      players.set(id, player);
      angles.setFromQuaternion(rotation.fromArray(pose, 3));
      player.pos.copy(pos);
      player.yaw = angles.y;
      player.pitch = angles.x;
      player.seen = performance.now();
    },
    hit(id) {
      const player = players.get(id);
      if (player) player.swing = 1;
    },
    step(dt) {
      let changed = false;
      const k = 1 - Math.exp(-dt * 18);
      for (const [id, p] of players) {
        if (performance.now() - p.seen > 4000) {
          remove(id, p);
          changed = true;
          continue;
        }
        const { root, head, pos, legs, arms } = p;
        const distance = root.position.distanceTo(pos);
        const yaw = T.MathUtils.euclideanModulo(p.yaw - root.rotation.y + Math.PI, 2 * Math.PI) - Math.PI;
        const visible = camera.position.distanceToSquared(pos) > 0.32;
        if (
          visible === root.visible &&
          distance < 0.001 &&
          Math.abs(yaw) < 0.002 &&
          Math.abs(head.rotation.x - p.pitch) < 0.002 &&
          !p.swing &&
          p.stride < 0.002
        )
          continue;
        changed = true;
        root.visible = visible;
        root.position.lerp(pos, k);
        root.rotation.y += k * yaw;
        head.rotation.x += k * (p.pitch - head.rotation.x);
        p.phase += distance * k * 4.3;
        p.stride += k * (Math.min(0.48, distance * 3) - p.stride);
        p.swing = Math.max(0, p.swing - dt * 3);
        for (let i = 0; i < 2; i++) {
          legs[i].rotation.x = Math.sin(p.phase) * p.stride * (i ? 1 : -1);
          arms[i].rotation.x = 0.16 - legs[i].rotation.x + (i ? 1.6 * p.swing : 0);
        }
      }
      return changed;
    },
    get size() {
      return players.size;
    },
  };
}
