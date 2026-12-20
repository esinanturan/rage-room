// All times are milliseconds on the range owner's round clock.
export const drills = [
  ['practice', 'Practice', 'Five fixed targets'],
  ['moving', 'Moving', 'Track the sliding targets'],
  ['popup', 'Pop-up', 'A fresh target every 2.5 seconds'],
  ['trial', 'Time trial', 'Score as many points as you can in 30 seconds'],
];
export const countdown = 3000, duration = 30000;
export const isDrill = id => drills.some(([key]) => key === id);
export const playable = (mode, time) => time >= 0 && (mode !== 'trial' || time < duration);

// Each set of five presents every lane once. Begin at centre, then cycle
// through different orders without repeating a lane across a set boundary.
const order = [2, 1, 4, 3, 0, 3, 1, 2, 0, 4, 1, 3, 4, 0, 2, 4, 2, 0, 1, 3];
export const interval = mode => mode === 'trial' ? 2000 : 2500;
export const waveAt = (mode, time) => mode === 'trial' || mode === 'popup'
  ? Math.floor(time / interval(mode)) : -1;
export const laneAt = wave => order[wave % order.length];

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
