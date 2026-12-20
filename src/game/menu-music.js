// The game inherits the preference, not autoplay permission. A suspended
// context needs an Enable click, even when the game should start with sound.
export function createMenuMusic(button, sound, render, signal, app, volume) {
  let enabled = history.state?.sound !== false;
  sound.setAttribute('aria-pressed', String(enabled));
  if (!window.AudioContext) {
    button.disabled = true;
    button.title = 'Sound unavailable';
    return;
  }

  let context, gain, source, buffer;
  let rendering = false, failed = false;
  const options = { signal };
  const active = () => enabled && !app?.minimized && !document.hidden && context?.state === 'running';

  async function prepare() {
    rendering = true;
    try {
      const score = await render(signal, context);
      if (signal.aborted) return;
      buffer = score;
    } catch (error) {
      if (signal.aborted) return;
      failed = true;
      console.warn('Menu music', error);
    }
    rendering = false;
    update();
  }

  function update() {
    if (signal.aborted) return;
    const ready = active() && !failed;
    if (ready && !source) {
      if (buffer) {
        source = context.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        source.connect(gain);
        source.start();
        buffer = null;
      } else if (!rendering) prepare();
    }
    button.setAttribute('aria-pressed', String(Boolean(ready && source)));
    button.title = ready ? (source ? 'Mute sound' : 'Cancel sound') : failed ? 'Retry sound' : 'Enable sound';
  }

  function sync() {
    if (!enabled || app?.minimized || document.hidden) {
      if (context) {
        gain.gain.value = 0;
        context.suspend().catch(update);
      }
    } else {
      if (!context) {
        try {
          // The stereo loop is recorded at 44.1 kHz. Avoid doubling its
          // entire decoded buffer on high-rate audio devices.
          context = new window.AudioContext({ sampleRate: 44100 });
        } catch {
          try {
            context = new window.AudioContext();
          } catch {
            button.title = 'Retry sound';
            return;
          }
        }
        gain = context.createGain();
        gain.connect(context.destination);
        context.addEventListener('statechange', update, options);
      }
      gain.gain.value = (volume?.levels.music ?? 100) / 100;
      // A denied resume can stay pending indefinitely. Retry in the actual
      // gesture, and also queue resume if an earlier suspend is still pending.
      context.resume().then(update, update);
    }
    update();
  }

  volume?.watch(({ music }) => {
    if (gain && enabled && !app?.minimized && !document.hidden) gain.gain.value = music / 100;
  }, signal);

  function unlock(event) {
    if (!enabled || active() || event.repeat || document.hidden) return;
    const activation = event.type !== 'keydown' || event.key === 'Enter' || event.key === ' ';
    if (activation && event.target.closest?.('#menu-sound, #quick-play')) return;
    sync();
  }
  for (const type of ['pointerdown', 'touchend', 'keydown', 'click']) {
    document.addEventListener(type, unlock, { signal, passive: true });
  }
  document.addEventListener('visibilitychange', sync, options);
  button.addEventListener('click', () => {
    enabled = !active() || failed;
    failed = false;
    sound.setAttribute('aria-pressed', String(enabled));
    history.replaceState({ ...history.state, sound: enabled }, '');
    sync();
  }, options);
  signal.addEventListener('abort', () => {
    if (!context) return;
    const close = () => {
      source?.disconnect();
      source = buffer = null;
      gain.disconnect();
      context.close().catch(error => console.warn('Menu audio close', error));
    };
    if (!source || !active()) return close();
    const now = context.currentTime;
    gain.gain.setTargetAtTime(0, now, 0.01);
    source.stop(now + 0.06);
    // An interrupted audio clock may never fire ended. Never hold up Play.
    setTimeout(close, 80);
  }, { once: true });
  if (app) app.watch(sync, signal);
  else sync();
}
