import { deadline, waveAt } from './drills.js';

// Offset and length in seconds in the mono Poligon recording.
const shot = [0, 0.7], reload = [0.75, 1.25], clay = [2, 0.75], paper = [2.75, 0.25];
const brass = [3, 0.45], bell = [3.5, 0.5], tick = [4, 0.25];
const vary = () => 0.97 + Math.random() * 0.06;

export function rangeAudio(audio) {
  const play = audio.rangeCue;
  let previous, lives, ended = false;
  function clear() {
    previous = lives = undefined;
    ended = false;
    audio.stop();
  }
  function fire() {
    play(shot, { level: 0.66, rate: vary(), duckMusic: true });
    play(brass, { level: 0.056, delay: 0.52 + Math.random() * 0.1, pan: 0.69, rate: vary() });
  }
  function impact(match, id, hit, factor) {
    const distant = id !== match.me;
    const pan = hit.disc ? hit.disc.x / 5 : hit.lane >= 0 ? (hit.lane - 2) * 0.38 : 0;
    if (distant) {
      // The players share a firing line. Keep the centre clear for the local pistol.
      const side = id.charCodeAt(id.length - 1) % 2 ? 1 : -1;
      play(shot, { level: 0.135, rate: 0.91 * vary(), pan: side * 0.58, distant });
    }
    if (hit.disc || hit.lane >= 0) {
      const level = hit.disc ? 0.37 : 0.24;
      play(hit.disc ? clay : paper, {
        level: distant ? level * 0.35 : level, rate: vary(), delay: 0.085, pan, distant,
      });
    }
    if (distant || !hit.points) return;
    const bonus = factor > 1 && match.streak === (factor - 1) * 3;
    if (hit.points === 10 || bonus) play(bell, { level: 0.074, delay: 0.142 });
    if (bonus) play(bell, { level: 0.064, delay: 0.235, rate: 1 + (factor - 1) / 6 });
  }
  function tickClock(match, time) {
    if (!match.ready || ended) return;
    const before = previous;
    previous = time;
    const current = match.duel?.lives[match.seat(match.me)];
    const lost = current < lives;
    lives = current;
    ended = match.finished || time >= deadline(match.mode);
    // Do not announce an old result on joining or catch up after a suspended tab.
    if (before === undefined ? time >= 0 || ended : time - before > 500) return;
    if (ended) {
      const won = match.winner === match.me;
      const notes = won ? [1, 1.25, 1.5, 2] : match.duel ? [0.75, 0.5] : [1, 1.5];
      notes.forEach((rate, i) => play(bell, { level: 0.094, rate, delay: i * 0.104 }));
    } else if (time < 0) {
      if (before === undefined || Math.floor(time / 1000) > Math.floor(before / 1000))
        play(tick, { level: 0.11 });
    } else if (lost) {
      play(bell, { level: 0.09, rate: 0.5 });
    } else if (before < 0 || (match.duel && waveAt('duel', time) > waveAt('duel', before))) {
      play(tick, { level: 0.145, rate: 2 });
    }
  }
  return { fire, impact, reload: () => play(reload, { level: 0.42 }), tick: tickClock, clear };
}
