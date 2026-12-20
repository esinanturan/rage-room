// All players stand on one firing line. Intersect the centre ray with the
// scored paper, independent of display aspect, zoom and the cosmetic flutter.
export const lanes = [
  [-4.4, 1.44, 7], [-2.2, 1.85, 10], [0, 1.57, 5], [2.2, 1.33, 10], [4.4, 1.71, 7],
];
export const eye = 1.57, radius = 0.45, width = 1.04, height = 1.31, magazine = 12;
export const validAim = (aim) => Array.isArray(aim) && aim.length === 2 &&
  aim.every(a => Number.isFinite(a) && Math.abs(a) <= 1.6);

export function score([x, y]) {
  for (const [i, [cx, cy, distance]] of lanes.entries()) {
    const u = x * distance - cx, v = eye + y * distance - cy;
    if (Math.abs(u) <= width / 2 && Math.abs(v) <= height / 2)
      return { lane: i, u, v, points: Math.max(0, 10 - Math.floor(Math.hypot(u, v) / radius * 10)) };
  }
  return { lane: -1, points: 0 };
}

export function playerColor(id) {
  let hue = 0;
  for (const c of id) hue = (hue * 31 + c.charCodeAt(0)) % 360;
  return 'hsl(' + hue + ',75%,51%)';
}

const validId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 128;

// Guests only supply aim rays. Authoritative totals and the latest holes
// fit in a single packet regardless of how long the range has been open.
export function rangeMatch(app, { status, clear, impact, point }) {
  const records = new Map(), holes = [], limits = new Map();
  const me = app?.me.id ?? 'local';
  let owner, peers = [], round, seq = 0, retry, lastAim = 0, lastRay;
  const host = () => owner === me;
  const send = (ids, op, fields, protocol = 'TCP') =>
    app?.send(ids, { type: 'poligon', op, round, ...fields }, protocol);
  function reset(next) {
    round = next;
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
    send([owner], 'join');
  }
  function publish(to) {
    send(to, 'state', { seq, holes: holes.slice(), records: [...records] });
  }
  function fired(id, ray) {
    const hit = score(ray);
    const [points, shots] = records.get(id) ?? [0, 0];
    records.set(id, [points + hit.points, shots + 1]);
    if (hit.lane !== -1) {
      if (holes.length === 48) holes.shift();
      holes.push([id, ray]);
    }
    seq++;
    impact(id, hit, false);
  }
  function allow(id, op, interval) {
    const now = performance.now();
    if (!limits.has(id)) limits.set(id, {});
    const times = limits.get(id);
    if (now - (times[op] ?? -Infinity) < interval) return false;
    times[op] = now;
    return true;
  }
  function commit(id, ray) {
    if (!allow(id, 'shot', 90)) return;
    fired(id, ray);
    send(peers, 'shot', { id, ray, seq });
  }
  function restart() {
    if (!host()) return;
    reset(crypto.randomUUID());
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
      clearTimeout(retry);
      if (host()) restart();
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
      if (op === 'fire' && m.round === round && validAim(ray)) commit(from, ray);
      return;
    }
    if (from !== owner || !validId(m.round) || !Number.isSafeInteger(m.seq) || m.seq < 0) return;
    if (op === 'state') {
      if (m.round === round && m.seq <= seq) {
        if (m.seq === seq) clearTimeout(retry);
        return;
      }
      if (!Array.isArray(m.holes) || m.holes.length > 48 || !Array.isArray(m.records) ||
          m.records.length > 128 || !m.holes.every(h => Array.isArray(h) && validId(h[0]) && validAim(h[1])) ||
          !m.records.every(r => Array.isArray(r) && validId(r[0]) && Array.isArray(r[1]) && r[1].length === 2 &&
            r[1].every(n => Number.isSafeInteger(n) && n >= 0))) return;
      clearTimeout(retry);
      reset(m.round);
      seq = m.seq;
      for (const [id, value] of m.records) records.set(id, value);
      for (const [id, ray] of m.holes) impact(id, score(ray), true);
      status();
    } else if (op === 'shot' && m.round === round && validId(id) && validAim(ray) && m.seq > seq) {
      if (m.seq === seq + 1) fired(id, ray);
      else join();
    }
  });
  const match = {
    me, host, restart,
    start() { if (app) app.watch(watch); else watch(); },
    get ready() { return !!round; },
    get records() { return records; },
    fire(ray) {
      if (!round || !validAim(ray)) return;
      if (host()) commit(me, ray);
      else send([owner], 'fire', { ray });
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
