import { createMenuGlass } from './menu-glass.js';
import { createMenuMusic } from './menu-music.js';
import { loadingMug } from './loading-mug.js';
import flight from '../../content/foyer/flight.webm?url&no-inline';
import poster from '../../content/foyer/flight.webp?url&no-inline';
import masthead from '../../content/foyer/masthead.webp?url&no-inline';
import intro from '../../content/foyer/glass-tax.mp3?url&no-inline';

async function loadIntro(signal, context) {
  const response = await fetch(intro, { signal });
  if (!response.ok) throw new Error(`Intro: HTTP ${response.status}`);
  return context.decodeAudioData(await response.arrayBuffer());
}

// The game gets the click (sound and pointer lock) immediately. Keep only
// the glass and the last frame above it until the fragments have cleared.
export function createFoyer(lobby, app, volume) {
  const video = lobby.querySelector('video'),
    still = lobby.querySelector('#stage img');
  const button = lobby.querySelector('#quick-play'),
    title = lobby.querySelector('h1');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  still.src = poster;
  title.querySelector('img').src = masthead;
  title.style.setProperty('--letters', `url("${masthead}")`);
  const glass = createMenuGlass(button, video, still);
  const events = new AbortController(),
    options = { signal: events.signal };
  function motion() {
    if (reduced.matches || document.hidden) {
      video.pause();
      video.hidden = true;
      return;
    }
    if (!video.src) video.src = flight;
    video.play().catch(() => {
      video.hidden = true;
    });
  }
  video.addEventListener(
    'playing',
    () => {
      video.hidden = false;
    },
    options,
  );
  reduced.addEventListener('change', motion, options);
  document.addEventListener('visibilitychange', motion, options);
  motion();
  createMenuMusic(lobby.querySelector('#menu-sound'), document.querySelector('#sound'), loadIntro, events.signal, app, volume);
  return async (event, audio, loading) => {
    events.abort();
    video.pause();
    lobby.inert = true;
    // Commit the compositor layers behind the outgoing film, before the
    // level import can monopolise the main thread.
    const line = document.createElement('span');
    line.textContent = lobby.querySelector('#scene').value === 'range' ? 'Poligon · Shooting range' : 'Bad day? We’re putting the good china out.';
    const step = document.createElement('small');
    step.className = 'room-step';
    step.textContent = 'Opening room…';
    const bar = document.createElement('progress');
    bar.setAttribute('aria-label', 'Current loading step');
    const detail = document.createElement('small');
    detail.className = 'room-detail';
    detail.setAttribute('aria-live', 'off');
    loading.replaceChildren(loadingMug(reduced.matches), line, step, bar, detail);
    if (!reduced.matches) {
      audio.entry();
      lobby.classList.add('breaking');
      await glass.shatter(event);
    }
    glass.dispose();
    lobby.hidden = true;
    // Removing a paused video alone can keep its decoder and last frames alive.
    video.removeAttribute('src');
    video.load();
    video.remove();
    still.removeAttribute('src');
    title.querySelector('img').removeAttribute('src');
    title.style.removeProperty('--letters');
    button.onclick = null;
  };
}
