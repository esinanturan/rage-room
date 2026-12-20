import { preset, presets } from './quality.js';

// Draw each destruction pose once on fast displays. Never wait for another
// physics tick on a 60 Hz display, even when the timestamp is rounded down.
export function poseDue(carry) {
  // Chrome rounds timestamps to tenths of a millisecond. Consume the full
  // step from carry even when it is due a fraction early, preserving time.
  return carry >= 1 / 60 - 0.0001;
}

export function repeatPose(ms, carry) {
  return ms > 0 && ms < 15 && !poseDue(carry);
}

// The saw and its camera roll use real time. After a missed refresh they
// can animate on a short callback even if both physics ticks were already
// consumed. Retain at most one missed draw and never bank time at idle.
export function sawCadence() {
  const period = 1000 / 60;
  let elapsed = 0;
  return (ms, active, repeat) => {
    if (!active || ms <= 0 || ms > 100) {
      elapsed = 0;
      return false;
    }
    elapsed = Math.min(period * 2, elapsed + ms);
    if (repeat && elapsed < period - 0.1) return false;
    elapsed = Math.max(-period, elapsed - period);
    return repeat;
  };
}

// An 8 ms callback followed by a missed refresh can leave two ticks due
// together. Give the next fast callback one of them instead of drawing
// only the second pose and then skipping that callback. Keep all elapsed
// time in carry, and flush the debt before a hit or a sustained slowdown.
export function poseBudget(carry, sinceFast, canSpread) {
  const due = Math.floor((carry + 0.0001) * 60);
  return canSpread && sinceFast < 50 && due === 2 ? 1 : due;
}

// A long frame can owe six physics ticks. Stop catch-up if another tick
// at the current cost would consume the time reserved for input and draw.
// Carry one outstanding tick and the fractional remainder into the next frame.
export function catchUpCarry(carry, completed, elapsedMs) {
  if (elapsedMs * (1 + 1 / completed) <= 10) return null;
  const owed = Math.floor((carry + 0.0001) * 60);
  return carry - Math.max(0, owed - 1) / 60;
}

// The sun cache covers the union of the previous and current silhouettes.
// Defer at most one moving-shadow pass, never a fracture or the final pose.
export function motionShadows() {
  let pending = false;
  return (moving, immediate, busy) => {
    const update = immediate || pending || (moving && !busy);
    pending = moving && !update;
    return update;
  };
}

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
    hadBurst = false,
    slow = 0,
    fast = 0;
  let settle = 0,
    trial = 0,
    upgradeAfter = 8,
    recovering = false;
  const baseline = preset('Auto');

  function reset() {
    elapsed = draws = active = 0;
    time = frames = late = slow = fast = 0;
    hadBurst = false;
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
    recovering = false;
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
    hadBurst ||= busy;
    if (rendered) frames++;
    if (ms > 20) late++;
    const fps = frames * 1000 / time;
    // A lone asset upload can stall an otherwise smooth second.
    const burst = hadBurst && time >= 500 && late >= 3 && fps < 48;
    if (!burst && time < 1000) return;
    const overloaded = burst || (fps < 42 && late >= 3);
    const destruction = hadBurst;
    hadBurst = false;
    time = frames = late = 0;
    slow = (focused || destruction) && fps < 57 ? slow + 1 : 0;
    // The apartment stops drawing full frames six seconds after a hit.
    // Recover a burst downgrade within that window, including a visible
    // observer. Never treat cached idle frames as evidence of headroom.
    fast = (focused || recovering) && !destruction && fps >= 59 ? fast + 1 : 0;
    const level = presets.indexOf(current);
    if ((focused || destruction) && level > 0 && (overloaded || slow >= 2)) {
      // Avoid repeatedly oscillating on a vsync-limited display when the
      // higher preset immediately misses its frame budget.
      recovering = destruction && trial === 0 && current.width <= baseline.width;
      upgradeAfter = trial > 0 ? 30 : recovering ? 2 : 8;
      trial = 0;
      apply(presets[level - 1]);
    } else if (level < presets.length - 1 && fast >= upgradeAfter) {
      const next = presets[level + 1];
      recovering = recovering && next.width < baseline.width;
      trial = 5;
      upgradeAfter = recovering ? 2 : 8;
      apply(next);
    } else if (trial > 0) trial--;
  }

  function tick(ms, draw, focused, busy = false) {
    // Embedded Chromium can deliver another callback for the same refresh.
    if (ms === 0) return;
    if (ms < 0 || ms > 500) return reset();
    elapsed += ms;
    if (draw && draw !== 'repeat') draws++;
    if (draw === 'room') active++;
    if (elapsed >= 500 - 1e-6) {
      report(Math.round(draws * 1000 / elapsed), active === 0);
      elapsed = draws = active = 0;
    }
    if (mode !== 'Auto') return;
    if (!focused && ((!busy && !recovering) || ms > 100)) {
      time = frames = late = slow = fast = 0;
      hadBurst = false;
    } else if (draw === 'room' || draw === 'repeat') tune(ms, draw === 'room', focused, busy);
  }

  return {
    get current() {
      return current;
    },
    select,
    tick,
    reset,
    restart() {
      reset();
      settle = 500;
    },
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
