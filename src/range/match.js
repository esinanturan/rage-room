import { countdown, isDrill, laneAt, playable, slide, turn, waveAt } from './drills.js';

// All players stand on one firing line. Intersect the centre ray with the
// scored paper, independent of display aspect, zoom and the cosmetic flutter.
export const lanes = [
  [-4.4, 1.44, 7], [-2.2, 1.85, 10], [0, 1.57, 5], [2.2, 1.33, 10], [4.4, 1.71, 7],
];
export const eye = 1.57, radius = 0.45, width = 1.04, height = 1.31, magazine = 12;
export const validAim = (aim) => Array.isArray(aim) && aim.length === 2 &&
  aim.every(a => Number.isFinite(a) && Math.abs(a) <= 1.6);

export function score([x, y], mode = 'practice', time = 0) {
  const wave = waveAt(mode, time);
  const angle = wave < 0 ? 0 : turn(mode, time);
  for (const [i, [cx, cy, distance]] of lanes.entries()) {
    if (wave >= 0 && laneAt(wave) !== i) continue;
    const offset = mode === 'moving' ? slide(i, time) : 0;
    const facing = Math.cos(angle) - x * Math.sin(angle);
    if (facing <= 0) continue;
    const u = (x * distance - cx - offset) / facing;
    const v = eye + y * (distance + u * Math.sin(angle)) - cy;
    if (Math.abs(u) <= width / 2 && Math.abs(v) <= height / 2)
      return { lane: i, u, v, points: Math.max(0, 10 - Math.floor(Math.hypot(u, v) / radius * 10)) };
  }
  return { lane: -1, points: 0 };
}

const validId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 128;

// Guests supply aim rays and their display time. Authoritative totals and the latest holes
// fit in a single packet regardless of how long the range has been open.
export function rangeMatch(app, { status, clear, impact, point, clock = () => performance.now() }) {
  const records = new Map(), holes = [], limits = new Map();
  const me = app?.me.id ?? 'local';
  let owner, peers = [], round, seq = 0, retry, lastAim = 0, lastRay;
  let mode = 'practice', start = 0, pausedAt, requested, transit = 0;
  const elapsed = () => (pausedAt ?? clock()) - start;
  const host = () => owner === me;
  const send = (ids, op, fields, protocol = 'TCP') =>
    app?.send(ids, { type: 'poligon', op, round, ...fields }, protocol);
  function reset(next, drill = 'practice', time = 0) {
    round = next;
    mode = drill;
    start = (pausedAt ?? clock()) - time;
    lastRay = null;
    seq = 0;
    holes.length = 0;
    limits.clear();
    records.clear();
    clear();
  }
  function join() {
    clearTimeout(retry);
    if (!owner || host()) return;
    retry = setTimeout(join, 3000);
    requested = clock();
    send([owner], 'join');
  }
  function publish(to) {
    send(to, 'state', { seq, mode, time: elapsed(), holes: holes.slice(), records: [...records] });
  }
  function fired(id, ray, time) {
    const hit = score(ray, mode, time);
    const [points, shots] = records.get(id) ?? [0, 0];
    records.set(id, [points + hit.points, shots + 1]);
    if (hit.lane !== -1) {
      if (holes.length === 48) holes.shift();
      holes.push([id, ray, time]);
    }
    seq++;
    impact(id, hit, false, waveAt(mode, time));
  }
  function allow(id, op, interval) {
    const now = clock();
    if (!limits.has(id)) limits.set(id, {});
    const times = limits.get(id);
    if (now - (times[op] ?? -Infinity) < interval) return false;
    times[op] = now;
    return true;
  }
  function commit(id, ray, at) {
    const now = elapsed();
    if (!playable(mode, now) || !allow(id, 'shot', 90)) return;
    // Compensate only for recent display/transport delay. The host always
    // checks the actual start and finish before accepting a shot.
    const time = Number.isFinite(at) && at >= 0 && at <= now && now - at <= 350 ? at : now;
    fired(id, ray, time);
    send(peers, 'shot', { id, ray, seq, time });
  }
  function restart(drill = mode) {
    if (!host() || !isDrill(drill)) return;
    reset(crypto.randomUUID(), drill, drill === 'trial' ? -countdown : 0);
    publish(peers);
    status();
  }
  function watch() {
    const members = app?.members ?? [{ id: me, role: 'OWNER' }];
    const next = members.find(p => p.role === 'OWNER')?.id;
    peers = members.map(p => p.id).filter(id => id !== me);
    for (const map of [records, limits])
      for (const id of map.keys()) if (id !== me && !peers.includes(id)) map.delete(id);
    if (next !== owner) {
      owner = next;
      requested = undefined;
      transit = 0;
      clearTimeout(retry);
      if (host()) restart('practice');
      else {
        reset(null);
        join();
      }
    }
    status();
  }
  app?.receive((from, m) => {
    if (m.type !== 'poligon') return;
    const { op, ray, id } = m;
    if (op === 'aim' && round && m.round === round && validAim(ray) && allow(from, 'aim', 55))
      point(from, ray);
    if (host()) {
      if (op === 'join' && allow(from, 'join', 250)) publish([from]);
      if (op === 'fire' && m.round === round && validAim(ray)) commit(from, ray, m.time);
      return;
    }
    if (from !== owner || !validId(m.round) || !Number.isSafeInteger(m.seq) || m.seq < 0) return;
    if (!Number.isFinite(m.time) || m.time > Number.MAX_SAFE_INTEGER) return;
    if (op === 'state') {
      if (!isDrill(m.mode) || m.time < (m.mode === 'trial' ? -countdown : 0)) return;
      if (m.round === round && m.seq <= seq) {
        if (m.seq === seq) clearTimeout(retry);
        return;
      }
      if (!Array.isArray(m.holes) || m.holes.length > 48 || !Array.isArray(m.records) ||
          m.records.length > 128 || !m.holes.every(h => Array.isArray(h) && validId(h[0]) && validAim(h[1]) &&
            Number.isFinite(h[2]) && h[2] <= m.time && playable(m.mode, h[2])) ||
          !m.records.every(r => Array.isArray(r) && validId(r[0]) && Array.isArray(r[1]) && r[1].length === 2 &&
            r[1].every(n => Number.isSafeInteger(n) && n >= 0))) return;
      clearTimeout(retry);
      // Estimate one-way delay from the join round trip. Afterwards a
      // drill change needs only one state packet, no per-frame transforms.
      if (requested !== undefined) transit = Math.min(250, (clock() - requested) / 2);
      requested = undefined;
      reset(m.round, m.mode, m.time + transit);
      seq = m.seq;
      for (const [id, value] of m.records) records.set(id, value);
      for (const [id, ray, time] of m.holes) {
        const wave = waveAt(mode, time);
        if (wave !== waveAt(mode, elapsed())) continue;
        const hit = score(ray, mode, time);
        if (hit.lane !== -1) impact(id, hit, true, wave);
      }
      status();
    } else if (op === 'shot' && m.round === round && validId(id) && validAim(ray) && m.seq > seq) {
      if (!playable(mode, m.time)) return;
      if (m.seq === seq + 1) fired(id, ray, m.time);
      else join();
    }
  });
  const match = {
    me, host, restart, elapsed,
    get mode() { return mode; },
    get live() { return !!round && playable(mode, elapsed()); },
    pause(value) {
      // Free4Talk rounds continue for everyone else while a menu is open.
      if (app) return;
      if (value) pausedAt ??= clock();
      else if (pausedAt !== undefined) {
        start += clock() - pausedAt;
        pausedAt = undefined;
      }
    },
    start() { if (app) app.watch(watch); else watch(); },
    get ready() { return !!round; },
    get records() { return records; },
    fire(ray) {
      const time = elapsed();
      if (!round || !playable(mode, time) || !validAim(ray)) return;
      if (host()) commit(me, ray, time);
      else send([owner], 'fire', { ray, time });
    },
    aim(time, ray) {
      if (!round || !peers.length || time - lastAim < 110) return;
      // Keep a stationary sight visible without broadcasting every frame.
      if (lastRay && ray[0] === lastRay[0] && ray[1] === lastRay[1] && time - lastAim < 650) return;
      lastRay = ray;
      lastAim = time;
      send(peers, 'aim', { ray }, 'UDP');
    },
  };
  return match;
}
