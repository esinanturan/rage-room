import { drills, duration, interval, laneAt, waveAt } from './drills.js';
import { lanes, width } from './match.js';

const icons = [
  '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  '<path d="m6 8-4 4 4 4m12-8 4 4-4 4M2 12h20"/><circle cx="12" cy="12" r="6"/>',
  '<path d="M3 20h18M6 17V9a6 6 0 1 1 12 0v8ZM9 11l3-3 3 3m-3-3v6"/>',
  '<circle cx="12" cy="14" r="8"/><path d="M10 2h4m-2 0v4m6 2 2-2m-8 8 3-4"/>',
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
    if (!match.host() || pause.recovering || (id === match.mode && !finished)) return;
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
        button.disabled = active && !finished;
      }
    }
    name.textContent = label;
    restart.disabled = !host;
    restart.textContent = mode === 'trial' ? 'Restart trial' : 'Reset scores';
    caption.textContent = host ? 'Starting a new drill resets scores' : 'The owner chooses the drill.';
    hint.textContent = (mode === 'practice' ? 'Click to fire · Shift to zoom · R to reload' : description) +
      (host ? ' · 1–4 to switch · Esc for controls' : '');
    if (finished) result();
  }
  function result() {
    const [score, shots] = match.records.get(match.me) ?? [0, 0];
    const place = 1 + [...match.records.values()].filter(([points]) => points > score).length;
    const rank = match.records.size > 1 && shots ? ' · Rank ' + place : '';
    message.innerHTML = `<small>Time’s up</small><b>${score} pts</b>
      <span>${shots} shots${rank} · Esc for scores</span>
      <span>${match.host() ? 'Press 4 or tap Time trial to replay' : 'Waiting for the owner to start a round'}</span>`;
  }
  function tick(time, aim) {
    const mode = match.mode, trial = mode === 'trial';
    const end = trial && time >= duration;
    if (finished !== end || mode !== lastMode) {
      lastMode = mode;
      finished = end;
      seconds = lastWave = undefined;
      update();
      timer.hidden = !trial;
      message.hidden = !end && time >= 0;
    }
    if (trial) {
      const left = Math.max(0, Math.ceil((duration - Math.max(0, time)) / 1000));
      if (left !== seconds) {
        seconds = left;
        timer.textContent = '0:' + String(left).padStart(2, '0');
        timer.classList.toggle('urgent', left <= 5);
      }
      if (time < 0) {
        const prompt = 'Ready · ' + Math.ceil(-time / 1000);
        if (message.textContent !== prompt) message.textContent = prompt;
        message.hidden = false;
      } else if (!end) message.hidden = true;
    }
    const wave = time < 0 || end ? -1 : waveAt(mode, time);
    if (wave !== lastWave) lane.hidden = progress.hidden = wave < 0;
    if (wave >= 0) {
      const i = laneAt(wave), [x,, distance] = lanes[i];
      const dx = x - aim * distance;
      const direction = Math.abs(dx) < width / 2 ? 0 : Math.sign(dx);
      if (wave !== lastWave || direction !== lastDirection)
        lane.textContent = (direction < 0 ? '← ' : '') + 'Lane 0' + (i + 1) + (direction > 0 ? ' →' : '');
      lastDirection = direction;
      progress.style.transform = 'scaleX(' + (1 - time % interval(mode) / interval(mode)) + ')';
    }
    lastWave = wave;
  }
  return {
    tick, update,
    shortcut(code) {
      const key = /^(?:Digit|Numpad)([1-4])$/.exec(code);
      if (key) choose(drills[key[1] - 1][0]);
    },
  };
}
