import { connectFree4Talk } from './game/free4talk.js';
import { createAudio } from './game/audio.js';
import { createFoyer } from './game/foyer.js';
import { loadingStep, readyWithin } from './game/apartment-load.js';
import { createPause, lockPointer } from './game/pause.js';
import { setupQuality } from './game/quality.js';

const lobby = document.querySelector('#lobby');
const game = document.querySelector('#game');
const help = document.querySelector('#help');
const sound = document.querySelector('#sound');
const loading = document.querySelector('#start');
const canvas = game.querySelector('canvas');
setupQuality(document.querySelectorAll('.quality select'));

if (location.hash) history.replaceState(history.state, '', location.pathname + location.search);
document.querySelector('#how-to').onclick = () => help.showModal();
help.querySelector('.close').onclick = () => help.close();
help.addEventListener('click', (event) => {
  if (event.target !== help) return;
  const { left, right, top, bottom } = help.getBoundingClientRect();
  const { clientX: x, clientY: y } = event;
  if (x < left || x > right || y < top || y > bottom) help.close();
});

const app = connectFree4Talk(window);
const start = document.querySelector('#quick-play');
let foyer;
function openLobby() {
  if (foyer) return;
  foyer = createFoyer(lobby, app);
  start.disabled = false;
}
if (app) {
  start.disabled = true;
  const status = document.querySelector('#room-status');
  status.hidden = false;
  status.textContent = 'Connecting to Free4Talk…';
  document.querySelector('#undo-help').textContent = 'Only the owner can restart the shared room. Undo is off.';
  app.watch(() => {
    openLobby();
    if (!lobby.inert) status.textContent = 'Free4Talk · ' + (app.me.role === 'OWNER' ? 'Owner' : 'Guest') +
      ' · ' + app.members.length + ' in app';
  });
} else openLobby();
start.onclick = async (event) => {
  if (lobby.inert) return;
  // Browser permissions are tied to this click. Ask before the first await.
  const audio = createAudio(sound);
  app?.watch(() => audio.setMinimized(app.minimized));
  audio.unlock();
  game.hidden = false;
  document.body.classList.replace('in-lobby', 'in-game');
  document.querySelector('#world-name').textContent = document.title;
  const enabled = sound.getAttribute('aria-pressed') === 'true';
  history.replaceState({ sound: enabled }, '', location.href);
  if (!app) history.pushState({ playing: true, sound: enabled }, '', location.href);
  window.scrollTo(0, 0);

  const pause = createPause(game, { pauseOnBlur: !app });
  pause.listen((state) => audio.setPaused(state !== 'running'));
  canvas.focus({ preventScroll: true });
  lockPointer(canvas);
  function backToMenu() {
    audio.setPaused(true);
    history.replaceState({ sound: sound.getAttribute('aria-pressed') === 'true' }, '', location.href);
    location.reload();
  }
  document.querySelector('#menu').onclick = backToMenu;
  if (!app) addEventListener('popstate', backToMenu);

  try {
    await foyer(event, audio, loading);
    loadingStep('Loading game engine…');
    const { launch } = await readyWithin(import('./game/session.js'));
    await launch(audio, pause, app);
    pause.start();
  } catch (error) {
    console.error('Could not load the apartment', error);
    const stage = loading.querySelector('.room-step')?.textContent ?? 'Opening room';
    loading.textContent = '';
    const reason = /WebGL/i.test(error.message) ? 'WebGL 2 unavailable. Check browser graphics acceleration.'
      : /Loading game|Downloading|Reconnecting|Loading apartment/.test(stage)
        ? 'Download interrupted. Check your connection and try again.'
        : 'Exit and try XLow graphics from the main menu.';
    pause.fail(stage + ' · ' + reason);
  }
};
