// All times are milliseconds on the range owner's round clock.
export const drills = [
  ['practice', 'Practice', 'Five fixed targets'],
  ['moving', 'Moving', 'Track the sliding targets'],
  ['popup', 'Pop-up', 'A fresh target every 2.5 seconds'],
  ['trial', 'Time trial', 'Score as many points as you can in 30 seconds'],
  ['clay', 'Clays', 'Break 10 flying discs · First hit claims the clay'],
  ['precision', 'Precision', 'One shot per paper · Hit inside the highlighted ring'],
  ['duel', 'Knockout', 'One shot each · Lowest scores lose a life unless everyone ties'],
];
export const countdown = 3000, duration = 30000;
export const duelWindow = 6000, targetCount = 10;
const periods = { popup: 2500, trial: 2000, clay: 2600, precision: 4000, duel: duelWindow + 2000 };
export const interval = mode => periods[mode];
export const timed = mode => mode === 'trial' || mode === 'precision' || mode === 'clay';
export const deadline = mode => mode === 'trial' ? duration : timed(mode) ? targetCount * interval(mode) : Infinity;
export const oneShot = mode => mode === 'precision' || mode === 'duel';
export const leadIn = mode => timed(mode) || mode === 'duel' ? countdown : 0;
export const isDrill = id => drills.some(([key]) => key === id);
export const playable = (mode, time) => time >= 0 && time < deadline(mode) &&
  (mode !== 'duel' || time % interval(mode) < duelWindow);

// Each set of five presents every lane once. Begin at centre, then cycle
// through different orders without repeating a lane across a set boundary.
const order = [2, 1, 4, 3, 0, 3, 1, 2, 0, 4, 1, 3, 4, 0, 2, 4, 2, 0, 1, 3];
export const waveAt = (mode, time) => interval(mode) && time >= 0 ? Math.floor(time / interval(mode)) : -1;
export const laneAt = wave => order[wave % order.length];
export const requiredRing = wave => 6 + Math.floor(wave / 2);
export const multiplier = chain => Math.min(4, 1 + Math.floor(chain / 3));

// The same projected disc is used by the launcher and the hit test.
export const clayDistance = 7.5, clayRadius = 0.27, clayTilt = 0.85;
const peaks = [1.57, 2.1, 1.88, 2.35, 1.75];
export function clayAt(time, out = {}) {
  const wave = waveAt('clay', time), period = interval('clay');
  const u = (time % period) / period;
  const apex = peaks[wave % peaks.length];
  out.x = (wave % 2 ? -1 : 1) * (u - 0.5) * 9.6;
  out.y = 0.48 + 4 * (apex - 0.48) * u * (1 - u);
  return out;
}

const travel = [0.32, 0.46, 0.34, 0.46, 0.32];
export function slide(lane, time) {
  // The centre paper is closer to the shooter. Limit its angular travel
  // so the two adjacent lanes always have a clear line of sight.
  const rate = lane === 0 ? -0.00145 : lane === 4 ? -0.0021 : 0.0018;
  return travel[lane] * Math.sin(time * rate);
}

// Turn a fresh paper face-on around its vertical axis, then fold it away.
// The same angle is used to intersect the shot with the rotating paper.
export function turn(mode, time) {
  const period = interval(mode), age = time % period;
  const t = Math.max(0, 1 - Math.min(age, period - age) / 180);
  return t * t * Math.PI / 2;
}
