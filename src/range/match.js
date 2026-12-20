import {
  clayAt, clayDistance, clayRadius, clayTilt, duelWindow, interval, isDrill, laneAt,
  leadIn, multiplier, oneShot, playable, requiredRing, slide, turn, waveAt,
} from './drills.js';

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
  if (mode === 'clay') {
    const disc = clayAt(time);
    const dx = x * clayDistance - disc.x, dy = (eye + y * clayDistance - disc.y) / Math.sin(clayTilt);
    const broken = dx * dx + dy * dy <= clayRadius * clayRadius;
    return { lane: -1, points: broken ? 10 : 0, disc: broken ? disc : null };
  }
  const angle = wave < 0 ? 0 : turn(mode, time);
  for (const [i, [cx, cy, distance]] of lanes.entries()) {
    if (wave >= 0 && laneAt(wave) !== i) continue;
    const offset = mode === 'moving' ? slide(i, time) : 0;
    const facing = Math.cos(angle) - x * Math.sin(angle);
    if (facing <= 0) continue;
    const u = (x * distance - cx - offset) / facing;
    const v = eye + y * (distance + u * Math.sin(angle)) - cy;
    if (Math.abs(u) <= width / 2 && Math.abs(v) <= height / 2) {
      const ring = Math.max(0, 10 - Math.floor(Math.hypot(u, v) / radius * 10));
      return { lane: i, u, v, ring, points: mode === 'precision' && ring < requiredRing(wave) ? 0 : ring };
    }
  }
  return { lane: -1, points: 0 };
}

const validId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 128;
const natural = n => Number.isSafeInteger(n) && n >= 0;
const validRing = n => n === null || (natural(n) && n <= 10);
function validDuel(d, owner, current) {
  if (!Array.isArray(d?.players) || d.players.length < 2 || d.players.length > 128 ||
      d.players[0] !== owner || !d.players.every(validId) || new Set(d.players).size !== d.players.length ||
      !natural(d.wave)) return false;
  const aligned = (a, valid) => Array.isArray(a) && a.length === d.players.length && a.every(valid);
  if (!aligned(d.lives, n => natural(n) && n <= 3) || !aligned(d.rings, validRing) ||
      !aligned(d.previous, validRing)) return false;
  return !current || (d.wave >= current.wave && current.players.length === d.players.length &&
    d.players.every((id, i) => id === current.players[i] && d.lives[i] <= current.lives[i]));
}

// Null means out before this round. A player still competing who didn't fire scores zero.
function losingRing(scores) {
  let low = 11, high = -1;
  for (const score of scores) if (score !== null) {
    low = Math.min(low, score);
    high = Math.max(high, score);
  }
  return low < high ? low : null;
}
const validStats = s => s && natural(s.hits) && natural(s.chain) && natural(s.best) &&
  s.chain <= s.best && s.best <= s.hits && (s.wave === -1 || natural(s.wave));

// Guests supply aim rays and their display time. Authoritative totals and the latest holes
// fit in a single packet regardless of how long the range has been open.
export function rangeMatch(app, { status, clear, impact, point, clock = () => performance.now() }) {
  const records = new Map(), holes = [], limits = new Map();
  const stats = new Map(), joined = new Set();
  let duel, broken = -1, pending = -1;
  const me = app?.me.id ?? 'local';
  let owner, peers = [], round, seq = 0, retry, lastAim = 0, lastRay;
  let mode = 'practice', start = 0, pausedAt, requested, transit = 0;
  const elapsed = () => (pausedAt ?? clock()) - start;
  const host = () => owner === me;
  // Build the lookup only on roster changes and verdicts, never in the render loop.
  const seats = new Map();
  let remaining, winner, cutoff;
  function standings(next) {
    duel = next;
    seats.clear();
    remaining = 0;
    winner = undefined;
    if (!duel) return;
    cutoff = losingRing(duel.previous);
    duel.players.forEach((id, i) => {
      seats.set(id, i);
      if (duel.lives[i]) {
        remaining++;
        winner = id;
      }
    });
    if (remaining !== 1) winner = undefined;
  }
  const finished = () => !!duel && remaining <= 1;
  const active = id => !duel || (!finished() && duel.lives[seats.get(id)] > 0);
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
    stats.clear();
    standings(null);
    broken = pending = -1;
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
    send(to, 'state', { seq, mode, time: elapsed(), holes: holes.slice(), records: [...records],
      stats: [...stats], broken, duel });
  }
  function verdict() {
    standings(duel);
    send(peers, 'verdict', { seq: ++seq, duel, time: elapsed() });
    status();
  }
  // Only the owner settles the duel. A suspension can skip empty rounds,
  // which are ties, without looping over every missed timer.
  function advance() {
    if (!duel || !host() || finished()) return;
    const due = Math.floor((elapsed() + interval('duel') - duelWindow) / interval('duel'));
    if (due <= duel.wave) return;
    duel.previous = duel.rings.map((ring, i) => duel.lives[i] ? ring ?? 0 : null);
    const low = losingRing(duel.previous);
    if (low !== null) duel.previous.forEach((ring, i) => {
      if (ring === low) duel.lives[i]--;
    });
    duel.rings.fill(null);
    duel.wave = due;
    verdict();
  }
  function leave(ids) {
    let changed = false;
    for (const id of ids) {
      if (!joined.delete(id) || !duel || !active(id)) continue;
      const i = seats.get(id);
      duel.lives[i] = 0;
      duel.rings[i] = null;
      changed = true;
    }
    if (changed) verdict();
    else status();
  }
  function permitted(id, time) {
    if (!playable(mode, time)) return false;
    const wave = waveAt(mode, time);
    if (mode === 'clay') return broken !== wave;
    if (oneShot(mode) && stats.get(id)?.wave === wave) return false;
    return !duel || (active(id) && duel.wave === wave);
  }
  function chain(id, wave) {
    const s = stats.get(id);
    if (!s || ((oneShot(mode) || mode === 'clay') && wave > s.wave + 1)) return 0;
    return s.chain;
  }
  function fired(id, ray, time) {
    const hit = score(ray, mode, time);
    const wave = waveAt(mode, time);
    if (hit.disc) broken = wave;
    if (duel) duel.rings[seats.get(id)] = hit.points;
    const s = stats.get(id) ?? { hits: 0, best: 0 };
    s.chain = hit.points ? chain(id, wave) + 1 : 0;
    s.wave = wave;
    if (hit.points) s.hits++;
    s.best = Math.max(s.best, s.chain);
    stats.set(id, s);
    const factor = multiplier(s.chain);
    const [points, shots] = records.get(id) ?? [0, 0];
    records.set(id, [points + hit.points * factor, shots + 1]);
    if (hit.lane !== -1) {
      if (holes.length === 48) holes.shift();
      holes.push([id, ray, time]);
    }
    seq++;
    impact(id, hit, false, wave, factor);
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
    advance();
    const now = elapsed();
    if (!permitted(id, now) || !allow(id, 'shot', 90)) return;
    // Compensate only for recent display/transport delay. The host always
    // checks the actual start and finish before accepting a shot.
    const time = Number.isFinite(at) && at >= 0 && at <= now && now - at <= 350 ? at : now;
    if ((oneShot(mode) || mode === 'clay') && waveAt(mode, time) !== waveAt(mode, now)) return;
    fired(id, ray, time);
    send(peers, 'shot', { id, ray, seq, time });
  }
  function restart(drill = mode) {
    if (!host() || !isDrill(drill) || (drill === 'duel' && !joined.size)) return;
    reset(crypto.randomUUID(), drill, -leadIn(drill));
    if (mode === 'duel') {
      const players = [me, ...joined];
      standings({ players, wave: 0, lives: players.map(() => 3),
        rings: players.map(() => null), previous: players.map(() => null) });
    }
    publish(peers);
    status();
  }
  function watch() {
    const members = app?.members ?? [{ id: me, role: 'OWNER' }];
    const next = members.find(p => p.role === 'OWNER')?.id;
    peers = members.map(p => p.id).filter(id => id !== me);
    for (const map of [records, limits, stats])
      for (const id of map.keys()) if (id !== me && !peers.includes(id)) map.delete(id);
    const departed = [...joined].filter(id => !peers.includes(id));
    if (departed.length && next === owner) leave(departed);
    if (next !== owner) {
      joined.clear();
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
    if (op === 'aim' && round && m.round === round && active(from) && validAim(ray) && allow(from, 'aim', 55))
      point(from, ray);
    if (host()) {
      if (op === 'leave' && joined.has(from)) leave([from]);
      if (op === 'join' && allow(from, 'join', 250)) {
        joined.add(from);
        advance();
        publish([from]);
        status();
      }
      if (op === 'fire' && m.round === round && validAim(ray)) commit(from, ray, m.time);
      return;
    }
    if (from !== owner || !validId(m.round) || !Number.isSafeInteger(m.seq) || m.seq < 0) return;
    if (!Number.isFinite(m.time) || m.time > Number.MAX_SAFE_INTEGER) return;
    if (op === 'state') {
      if (!isDrill(m.mode) || m.time < -leadIn(m.mode) ||
          (m.mode === 'duel' ? !validDuel(m.duel, owner, m.round === round && duel) : m.duel !== null) ||
          !(m.broken === -1 || (m.mode === 'clay' && natural(m.broken))) ||
          !Array.isArray(m.stats) || m.stats.length > 128 ||
          !m.stats.every(s => Array.isArray(s) && validId(s[0]) && validStats(s[1]))) return;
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
      standings(m.duel);
      broken = m.broken;
      for (const [id, value] of m.stats) stats.set(id, value);
      for (const [id, value] of m.records) records.set(id, value);
      for (const [id, ray, time] of m.holes) {
        const wave = waveAt(mode, time);
        if (wave !== waveAt(mode, elapsed())) continue;
        const hit = score(ray, mode, time);
        if (hit.lane !== -1) impact(id, hit, true, wave);
      }
      status();
    } else if (m.round === round && m.seq > seq && (op === 'verdict' || op === 'shot')) {
      if (m.seq !== seq + 1) return join();
      if (op === 'verdict' && duel && validDuel(m.duel, owner, duel)) {
        standings(m.duel);
        seq = m.seq;
        status();
      } else if (op === 'shot' && validId(id) && validAim(ray) && permitted(id, m.time)) {
        fired(id, ray, m.time);
      }
    }
  });
  const match = {
    me, host, restart, elapsed, advance,
    leave() { if (owner && !host()) send([owner], 'leave'); },
    get canDuel() { return joined.size > 0; },
    get entrants() { return joined.size + 1; },
    seat(id) { return seats.get(id); },
    get remaining() { return remaining; },
    get cutoff() { return cutoff; },
    get finished() { return finished(); },
    get duel() { return duel; },
    get winner() { return winner; },
    get broken() { return broken; },
    get stats() { return stats; },
    get streak() { return chain(me, waveAt(mode, elapsed())); },
    get mode() { return mode; },
    get live() {
      const time = elapsed();
      return !!round && permitted(me, time) && (!oneShot(mode) || pending !== waveAt(mode, time));
    },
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
      if (!match.live || !validAim(ray)) return;
      if (host()) commit(me, ray, time);
      else {
        if (oneShot(mode)) pending = waveAt(mode, time);
        send([owner], 'fire', { ray, time });
      }
    },
    aim(time, ray) {
      if (!round || !peers.length || !active(me) || time - lastAim < 110) return;
      // Keep a stationary sight visible without broadcasting every frame.
      if (lastRay && ray[0] === lastRay[0] && ray[1] === lastRay[1] && time - lastAim < 650) return;
      lastRay = ray;
      lastAim = time;
      send(peers, 'aim', { ray }, 'UDP');
    },
  };
  return match;
}
