import * as T from 'three';
import { assembly } from './hall.js';
import { height, radius } from './match.js';
import { clayAt, clayDistance, clayRadius, clayTilt, laneAt, requiredRing } from './drills.js';

// One reusable flying target and one short-lived instanced burst. Nothing
// enters the apartment physics world or needs a position update over TCP.
export function challenges(scene, targets) {
  const shape = assembly(scene, new T.MeshBasicMaterial({ vertexColors: true }));
  shape.tube(0, 0, 0, clayRadius, 0.065, 0x311c16);
  shape.tube(0, 0.027, 0, clayRadius, 0.028, 0xff5a14);
  shape.tube(0, 0.052, 0, 0.206, 0.026, 0xd5340a);
  shape.tube(0, 0.069, 0, 0.181, 0.022, 0xff8228);
  shape.add(new T.TorusGeometry(0.14, 0.009, 6, 32), 0, 0.08, 0, 0xffcf62, Math.PI / 2);
  const disc = shape.finish();
  const marker = new T.Mesh(new T.RingGeometry(1, 1.1, 64),
    new T.MeshBasicMaterial({ color: 0x45ffcb }));
  marker.position.set(0, -height / 2, 0.003);
  const pieces = new T.InstancedMesh(new T.TetrahedronGeometry(1),
    new T.MeshBasicMaterial(), 24);
  pieces.frustumCulled = false;
  scene.add(pieces);
  const particle = new T.Object3D(), origin = new T.Vector3();
  const colors = [0xff5a14, 0xffac36, 0xba3107, 0xff7026].map(hex => new T.Color(hex));
  const velocities = Array.from({ length: pieces.count }, (_, i) => {
    pieces.setColorAt(i, colors[i % colors.length]);
    const angle = i * 2.4, speed = 0.9 + i % 7 * 0.36;
    return new T.Vector3(Math.cos(angle) * speed, 1 + Math.sin(angle) * speed, i % 5 - 2);
  });
  let burst = -Infinity;
  return {
    clear() { burst = -Infinity; },
    breakClay(at, now) {
      origin.set(at.x, at.y, -clayDistance);
      burst = now;
    },
    draw(mode, time, wave, live, broken, now) {
      marker.visible = live && mode === 'precision';
      if (marker.visible) {
        const target = targets[laneAt(wave)];
        if (marker.parent !== target) target.add(marker);
        marker.scale.setScalar(radius * (11 - requiredRing(wave)) / 10);
      }
      disc.visible = live && mode === 'clay' && wave !== broken;
      if (disc.visible) {
        clayAt(time, disc.position);
        disc.position.z = -clayDistance;
        disc.rotation.set(clayTilt, time * 0.008, 0);
      }
      const age = now - burst;
      pieces.visible = mode === 'clay' && age < 0.63;
      if (!pieces.visible) return;
      for (let i = 0; i < velocities.length; i++) {
        particle.position.copy(origin).addScaledVector(velocities[i], age);
        particle.position.y -= 4.905 * age * age;
        particle.rotation.set(i + age * 9, age * (i + 7), i * 2);
        particle.scale.set(0.095, 0.032, 0.066).multiplyScalar(1 - age / 0.63);
        particle.updateMatrix();
        pieces.setMatrixAt(i, particle.matrix);
      }
      pieces.instanceMatrix.needsUpdate = true;
    },
  };
}
