const channels = ['music', 'effects'];

// Separate Free4Talk and standalone preferences. Some embedded browsers
// block storage, so the lobby also carries the mix across Exit via history.
export function createVolume(inRoom) {
  const key = inRoom ? 'rage-room.volume.room' : 'rage-room.volume.solo';
  const levels = inRoom ? { music: 20, effects: 35 } : { music: 100, effects: 100 };
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(key));
  } catch {
    // Storage denied or invalid JSON.
  }
  saved ??= globalThis.history?.state?.[key];
  for (const channel of channels) {
    const n = saved?.[channel];
    if (Number.isInteger(n) && n >= 0 && n <= 100) levels[channel] = n;
  }
  const listeners = new Set();
  return {
    levels,
    watch(fn, signal) {
      listeners.add(fn);
      signal?.addEventListener('abort', () => listeners.delete(fn), { once: true });
      fn(levels);
    },
    set(channel, value) {
      if (!channels.includes(channel) || !Number.isInteger(value) || value < 0 || value > 100) return;
      levels[channel] = value;
      for (const fn of listeners) fn(levels);
    },
    save() {
      try {
        localStorage.setItem(key, JSON.stringify(levels));
      } catch {
        // Still usable for this page and when returning to its lobby.
      }
    },
    historyState() { return { [key]: { ...levels } }; },
  };
}

export function setupVolumeControls(volume) {
  const panel = document.querySelector('#volume-panel');
  const copy = document.querySelector('#game-volume').cloneNode(true);
  copy.removeAttribute('id');
  panel.append(copy);
  for (const input of document.querySelectorAll('[data-volume]')) {
    const channel = input.dataset.volume;
    const readout = input.nextElementSibling;
    volume.watch(levels => {
      const value = levels[channel];
      input.value = value;
      input.setAttribute('aria-valuetext', value + '%');
      input.style.setProperty('--level', value + '%');
      readout.textContent = value + '%';
    });
    input.addEventListener('input', () => volume.set(channel, input.valueAsNumber));
    input.addEventListener('change', () => volume.save());
  }
}

// Keep user gains downstream of automatic music ducking and effects compression.
export function connectVolume(context, master, music, dry, volume) {
  const musicLevel = context.createGain(), effects = context.createGain();
  music.connect(musicLevel).connect(master);
  dry.connect(effects).connect(master);
  volume.watch(levels => {
    musicLevel.gain.value = levels.music / 100;
    effects.gain.value = levels.effects / 100;
  });
  return effects;
}
