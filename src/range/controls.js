import { drills, deadline, duelWindow, interval, laneAt, multiplier, requiredRing, targetCount, waveAt } from './drills.js';
import { lanes, width } from './match.js';

const icons = [
  '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  '<path d="m6 8-4 4 4 4m12-8 4 4-4 4M2 12h20"/><circle cx="12" cy="12" r="6"/>',
  '<path d="M3 20h18M6 17V9a6 6 0 1 1 12 0v8ZM9 11l3-3 3 3m-3-3v6"/>',
  '<circle cx="12" cy="14" r="8"/><path d="M10 2h4m-2 0v4m6 2 2-2m-8 8 3-4"/>',
  '<ellipse cx="13" cy="11" rx="9" ry="4" transform="rotate(-25 13 11)"/><path d="m3 17 4-2m-3 6 6-3"/>',
  '<circle cx="12" cy="12" r="7"/><path d="M12 2v6m0 8v6M2 12h6m8 0h6"/>',
  '<path d="M7 3h10v6a5 5 0 0 1-10 0ZM7 5H3v2a5 5 0 0 0 5 5m9-7h4v2a5 5 0 0 1-5 5m-4 2v6m-5 1h10"/>',
];

function buttons() {
  const group = document.createElement('div');
  group.className = 'range-drills';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Start a new drill');
  group.innerHTML = drills.map(([id, label, description], i) => `
    <button type="button" data-drill="${id}" aria-label="${label}" title="${description} · New round">
      <svg viewBox="0 0 24 24" aria-hidden="true">${icons[i]}</svg>
      ${label}<kbd>${i + 1}</kbd>
    </button>`).join('');
  return group;
}

export function rangeControls(game, hud, match, pause) {
  const dock = buttons(), menu = buttons();
  const hint = hud.querySelector('.range-hint');
  const combo = hud.querySelector('.range-combo');
  const challenge = document.createElement('div');
  challenge.className = 'range-challenge';
  challenge.hidden = true;
  hud.append(challenge);
  const restart = game.querySelector('#clear');
  const info = document.createElement('div');
  info.className = 'range-drill-info';
  info.innerHTML = '<span></span><strong></strong><time></time><i></i>';
  const [name, lane, timer, progress] = info.children;
  const message = document.createElement('div');
  message.className = 'range-message';
  message.setAttribute('role', 'status');
  message.hidden = true;
  hud.append(info, message, dock);
  const caption = document.createElement('p');
  caption.className = 'range-caption';
  game.querySelector('.pause-actions').after(caption, menu);

  function choose(id) {
    if (!match.host() || (id === 'duel' && !match.canDuel) || pause.recovering || (id === match.mode && !finished)) return;
    match.restart(id);
    if (pause.state === 'paused') pause.resume(true);
    else game.querySelector('canvas').focus({ preventScroll: true });
  }
  for (const group of [dock, menu]) {
    for (const button of group.children) button.onclick = () => choose(button.dataset.drill);
  }
  let finished = false, lastWave, seconds, lastMode, lastDirection;
  function update() {
    const host = match.host(), mode = match.mode;
    const [, label, description] = drills.find(([id]) => id === mode);
    for (const group of [dock, menu]) {
      group.hidden = !host;
      for (const button of group.children) {
        const active = button.dataset.drill === mode;
        button.setAttribute('aria-pressed', String(active));
        const waiting = button.dataset.drill === 'duel' && !match.canDuel;
        button.disabled = waiting || (active && !finished);
        if (button.dataset.drill === 'duel')
          button.title = waiting ? 'A second player must enter Poligon' :
            match.entrants + ' players ready · Three lives · One shot each per round';
      }
    }
    name.textContent = label;
    restart.disabled = !host || (mode === 'duel' && !match.canDuel);
    restart.textContent = mode === 'trial' ? 'Restart trial' : mode === 'duel' ? 'Rematch' : 'Reset scores';
    caption.textContent = !host ? 'The owner chooses the drill.' : match.canDuel ?
      match.entrants + ' ready for Knockout · New drills reset scores' :
      'Knockout unlocks when a second player enters Poligon.';
    hint.textContent = (mode === 'practice' ? 'Click to fire · Shift to zoom · R to reload' : description) +
      (host ? ' · 1–7 to switch · Esc for controls' : '');
    if (finished) result();
  }
  function result() {
    const [score, shots] = match.records.get(match.me) ?? [0, 0];
    const stats = match.stats.get(match.me);
    const place = 1 + [...match.records.values()].filter(([points]) => points > score).length;
    const rank = match.records.size > 1 && shots ? ' · Rank ' + place : '';
    const index = drills.findIndex(([id]) => id === match.mode);
    const label = drills[index][1];
    let title = match.mode === 'trial' ? 'Time’s up' : label + ' complete';
    let headline = score + ' pts';
    if (match.duel) {
      const survivor = match.seat(match.winner);
      title = match.seat(match.me) === undefined ? 'Knockout over' : match.winner === match.me ? 'Victory' : 'Eliminated';
      if (survivor === undefined) headline = 'No winner';
      else {
        const who = match.winner === match.me ? 'You' : survivor === 0 ? 'Owner' :
          match.duel.players.length === 2 ? 'Guest' : 'Player ' + (survivor + 1);
        headline = match.duel.players.length === 2 ? who + ' · ' + match.duel.lives[survivor] + '–0' :
          who === 'You' ? 'Last standing' : who + ' wins';
      }
    }
    const attempts = shots + (shots === 1 ? ' shot' : ' shots');
    const summary = match.mode === 'trial' ? attempts :
      match.duel ? score + ' pts · ' + attempts : (stats?.hits ?? 0) + '/' + targetCount + ' hits';
    const replay = !match.host() ? 'Waiting for the owner to start a round' :
      match.duel && !match.canDuel ? 'Waiting for a second player' : 'Press ' + (index + 1) + ' or tap ' + label + ' to replay';
    message.innerHTML = `<small>${title}</small><b>${headline}</b>
      <span>${summary}${match.duel ? '' : rank} · Best streak ${stats?.best ?? 0}</span>
      <span>${replay}</span>`;
  }
  function duelText(duel, wave, intermission) {
    const i = match.seat(match.me);
    const count = match.remaining + '/' + duel.players.length + ' left';
    if (i === undefined) return 'Spectating · ' + count;
    if (!duel.lives[i]) return 'Eliminated · ' + count;
    const pair = duel.players.length === 2;
    const lives = pair ? 'You ' + duel.lives[i] + ' – ' + duel.lives[1 - i] + ' Rival' :
      duel.lives[i] + (duel.lives[i] === 1 ? ' life' : ' lives') + ' · ' + count;
    if (intermission && duel.wave > wave) {
      if (!pair) {
        const outcome = match.cutoff === null ? 'Tie' : duel.previous[i] === match.cutoff ? '−1 life' : 'Safe';
        return outcome + ' · ' + lives;
      }
      const a = duel.previous[i], b = duel.previous[1 - i];
      return (a === b ? 'Tie' : a > b ? 'Won' : 'Lost') + ' ' + a + '–' + b + ' · ' + lives;
    }
    return lives + (duel.rings[i] === null ? ' · One shot' : ' · Shot ' + duel.rings[i]);
  }
  let lastChain = -1;
  function tick(time, aim) {
    const mode = match.mode, limit = deadline(mode), duel = match.duel;
    const end = time >= limit || match.finished;
    const wave = time < 0 || end ? -1 : waveAt(mode, time);
    const period = interval(mode);
    const age = wave < 0 ? 0 : time % period;
    const between = duel && age >= duelWindow;
    const streak = match.streak;
    if (lastChain !== streak) {
      lastChain = streak;
      combo.textContent = multiplier(streak) + '×';
      combo.classList.toggle('hot', streak >= 3);
    }
    if (finished !== end || mode !== lastMode) {
      lastMode = mode;
      finished = end;
      seconds = lastWave = undefined;
      update();
      timer.hidden = !duel && !Number.isFinite(limit);
      message.hidden = !end && time >= 0;
    }
    if (time < 0 && !end) {
      const prompt = 'Ready · ' + Math.ceil(-time / 1000);
      if (message.textContent !== prompt) message.textContent = prompt;
      message.hidden = false;
    } else if (!end && !message.hidden) message.hidden = true;
    if (!timer.hidden) {
      const remaining = duel ? (between ? period : duelWindow) - age : limit - Math.max(0, time);
      const left = end ? 0 : Math.max(0, Math.ceil(remaining / 1000));
      if (left !== seconds) {
        seconds = left;
        timer.textContent = '0:' + String(left).padStart(2, '0');
        timer.classList.toggle('urgent', left <= (duel ? 2 : 5));
      }
    }
    if (wave !== lastWave) lane.hidden = progress.hidden = wave < 0;
    let detail = '';
    if (wave >= 0) {
      if (mode === 'clay') {
        const text = match.broken === wave ? 'Broken' : 'Disc ' + (wave + 1) + '/' + targetCount;
        if (lane.textContent !== text) lane.textContent = text;
      } else {
        const i = laneAt(wave), [x,, distance] = lanes[i];
        const dx = x - aim * distance;
        const direction = Math.abs(dx) < width / 2 ? 0 : Math.sign(dx);
        if (between) {
          if (lane.textContent !== 'Next up') lane.textContent = 'Next up';
        } else if (wave !== lastWave || direction !== lastDirection)
          lane.textContent = (direction < 0 ? '← ' : '') + 'Lane 0' + (i + 1) + (direction > 0 ? ' →' : '');
        lastDirection = direction;
      }
      if (mode === 'precision') {
        const ring = requiredRing(wave);
        const goal = ring === 10 ? 'Bullseye' : 'Ring ' + ring + '+';
        detail = (wave + 1) + '/' + targetCount + ' · ' + goal +
          (match.stats.get(match.me)?.wave === wave ? ' · Shot taken' : ' · One shot');
      }
      if (duel) detail = duelText(duel, wave, between);
      const fraction = between ? (period - age) / (period - duelWindow) : 1 - age / (duel ? duelWindow : period);
      progress.style.transform = 'scaleX(' + fraction + ')';
    }
    if (challenge.textContent !== detail) {
      challenge.textContent = detail;
      challenge.hidden = !detail;
    }
    lastWave = wave;
  }
  return {
    tick, update,
    shortcut(code) {
      const key = /^(?:Digit|Numpad)([1-7])$/.exec(code);
      if (key) choose(drills[key[1] - 1][0]);
    },
  };
}
