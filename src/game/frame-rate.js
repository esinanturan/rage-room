import { preset, presets } from './quality.js';

// Each interval belongs to the preceding frame. Count only actual draws for
// the HUD. Visible multiplayer observers can shed load during destruction.
export function frameRate(mode, resize, report) {
  let current = preset(mode);
  let elapsed = 0,
    draws = 0,
    active = 0;
  let time = 0,
    frames = 0,
    late = 0,
    slow = 0,
    fast = 0;
  let settle = 0,
    trial = 0,
    upgradeAfter = 8;

  function reset() {
    elapsed = draws = active = 0;
    time = frames = late = slow = fast = 0;
  }

  function apply(next) {
    reset();
    if (next === current) return;
    current = next;
    resize(next);
    // Ignore target reallocation, shader warmup and the shadow refresh.
    settle = 750;
  }

  function select(label) {
    mode = label;
    trial = settle = 0;
    upgradeAfter = 8;
    apply(preset(label));
  }

  function tune(ms, rendered, focused, busy) {
    if (settle > 0) {
      settle -= ms;
      return;
    }
    time += ms;
    if (rendered) frames++;
    if (ms > 20) late++;
    const fps = frames * 1000 / time;
    // A lone asset upload can stall an otherwise smooth second.
    const burst = busy && time >= 500 && late >= 3 && fps < 56;
    if (!burst && time < 1000) return;
    const overloaded = burst || (fps < 42 && late >= 3);
    time = frames = late = 0;
    slow = fps < 57 ? slow + 1 : 0;
    fast = focused && !busy && fps >= 59 ? fast + 1 : 0;
    const level = presets.indexOf(current);
    if (level > 0 && (overloaded || slow >= 2)) {
      // Avoid repeatedly oscillating on a vsync-limited display when the
      // higher preset immediately misses its frame budget.
      upgradeAfter = trial > 0 ? 30 : 8;
      trial = 0;
      apply(presets[level - 1]);
    } else if (level < presets.length - 1 && fast >= upgradeAfter) {
      trial = 5;
      upgradeAfter = 8;
      apply(presets[level + 1]);
    } else if (trial > 0) trial--;
  }

  function tick(ms, draw, focused, busy = false) {
    if (ms <= 0 || ms > 500) return reset();
    elapsed += ms;
    if (draw && draw !== 'repeat') draws++;
    if (draw === 'room') active++;
    if (elapsed >= 500 - 1e-6) {
      report(Math.round(draws * 1000 / elapsed), active === 0);
      elapsed = draws = active = 0;
    }
    if (mode !== 'Auto') return;
    if (!focused && (!busy || ms > 100)) time = frames = late = slow = fast = 0;
    else if (draw === 'room' || draw === 'repeat') tune(ms, draw === 'room', focused, busy);
  }

  return {
    get current() {
      return current;
    },
    select,
    tick,
    reset,
  };
}

export function setupFrameRate(graphics, resize, running) {
  const hud = document.querySelector('#fps'),
    value = hud.querySelector('strong'),
    level = hud.querySelector('span'),
    button = document.querySelector('#fps-toggle');
  const key = 'rage-room.fps';
  function report(fps, idle) {
    if (hud.hidden) return;
    const name = graphics.value === 'Auto' ? 'Auto · ' + meter.current.label : meter.current.label;
    const detail = idle ? name + ' · Idle' : name;
    const reading = (fps ?? '—') + ' FPS';
    if (value.textContent !== reading) value.textContent = reading;
    if (level.textContent !== detail) level.textContent = detail;
  }
  const meter = frameRate(
    graphics.value,
    (next) => {
      resize(next);
      report();
    },
    report,
  );
  graphics.addEventListener('change', () => {
    meter.select(graphics.value);
    report();
  });

  function show(enabled) {
    hud.hidden = !enabled;
    button.setAttribute('aria-pressed', String(enabled));
    button.querySelector('span').textContent = enabled ? 'On' : 'Off';
    report();
  }
  function toggle() {
    show(hud.hidden);
    try {
      localStorage.setItem(key, String(!hud.hidden));
    } catch {
      // Embedded sessions may disallow storage.
    }
  }
  let enabled = true;
  try {
    enabled = localStorage.getItem(key) !== 'false';
  } catch {
    // Use the in-session default.
  }
  show(enabled);
  button.addEventListener('click', toggle);
  window.addEventListener('keydown', (event) => {
    if (
      event.code !== 'KeyP' ||
      !running() ||
      event.repeat ||
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    ) return;
    toggle();
  });
  return meter;
}
