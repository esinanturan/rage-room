import layout from '../packed/flat.json?url';
import { apartmentCache } from './game/apartment-cache.js';
import { connectFree4Talk } from './game/free4talk.js';
import { createAudio } from './game/audio.js';
import { createFoyer } from './game/foyer.js';
import { loadingStep, readyWithin } from './game/apartment-load.js';
import { createPause, lockPointer } from './game/pause.js';
import { choice } from './game/choice.js';
import { setupQuality } from './game/quality.js';
import { createVolume, setupVolumeControls } from './game/volume.js';

const lobby = document.querySelector('#lobby');
const game = document.querySelector('#game');
const help = document.querySelector('#help');
const sound = document.querySelector('#sound');
const loading = document.querySelector('#start');
const canvas = game.querySelector('canvas');
const scene = document.querySelector('#scene');
const setScene = choice(scene, 'Scene', [
  ['apartment', 'Apartment'],
  ['range', 'Poligon · Shooting range'],
], 'apartment');
const quality = document.querySelector('#quality');
setupQuality(document.querySelectorAll('#quality, #menu-quality'));

if (location.hash) history.replaceState(history.state, '', location.pathname + location.search);
document.querySelector('#how-to').onclick = () => {
  const range = scene.value === 'range';
  document.querySelector('#poligon-help').hidden = !range;
  document.querySelector('#apartment-help').hidden = range;
  help.showModal();
};
help.querySelector('.close').onclick = () => help.close();
help.addEventListener('click', (event) => {
  if (event.target !== help) return;
  const { left, right, top, bottom } = help.getBoundingClientRect();
  const { clientX: x, clientY: y } = event;
  if (x < left || x > right || y < top || y > bottom) help.close();
});

const app = connectFree4Talk(window);
const volume = createVolume(!!app);
setupVolumeControls(volume);
const start = document.querySelector('#quick-play');
const compatible = new URLSearchParams(location.search).get('compat') === '1';
if (compatible) start.querySelector('span').textContent = 'Play (compat)';
// Reuse one renderer and one set of Three programs from the returning
// player's lobby through the first frame. Audio and input still need a click.
let foyer, session, enter, startingRange = false;
const entered = new Promise((resolve) => { enter = resolve; });
const cache = apartmentCache(layout);
function prepare() {
  return session ??= Promise.all([readyWithin(import('./game/session.js')), cache])
    .then(([engine, saved]) => startingRange ? undefined : engine.launch(saved, entered));
}
function openLobby() {
  if (foyer || lobby.inert) return;
  foyer = createFoyer(lobby, app, volume);
  start.disabled = false;
  cache.then((saved) => {
    if (scene.value === 'range' || !saved?.has(layout) || document.hidden || lobby.inert || navigator.connection?.saveData) return;
    prepare().catch(() => {
      // A speculative import or context failure must not disable Play.
      if (!lobby.inert) session = null;
    });
  });
}
function announceScene() {
  if (app?.me?.role === 'OWNER') app.send(app.members.map(p => p.id), { type: 'scene', value: scene.value });
}
if (app) {
  start.disabled = true;
  const status = document.querySelector('#room-status');
  status.hidden = false;
  status.textContent = 'Connecting to Free4Talk…';
  document.querySelector('#look-help').textContent = 'Mouse, hold C to steer, or arrow keys';
  document.querySelector('#mouse-help').textContent =
    'Move to aim. Hold C and move the mouse away from the centre to keep turning. Release C to stop.';
  document.querySelector('#undo-help').textContent = 'Only the owner can restart the shared room. Undo is off.';
  let owner, wait;
  scene.onchange = announceScene;
  app.receive((from, msg) => {
    if (msg.type === 'scene-request' && app.me.role === 'OWNER') return announceScene();
    if (from !== owner || msg.type !== 'scene' || !['apartment', 'range'].includes(msg.value)) return;
    if (lobby.inert) {
      if (scene.value !== msg.value) status.textContent = 'Owner changed scene · Exit and press Play to join';
      return;
    }
    clearTimeout(wait);
    setScene(msg.value);
    start.disabled = false;
  });
  app.watch(() => {
    openLobby();
    scene.disabled = app.me.role !== 'OWNER';
    const next = app.members.find(p => p.role === 'OWNER')?.id;
    if (owner !== next) {
      owner = next;
      clearTimeout(wait);
      start.disabled = scene.disabled && !!owner;
      if (start.disabled && !lobby.inert) {
        app.send([owner], { type: 'scene-request' });
        // An older apartment host does not know about scene selection.
        wait = setTimeout(() => { start.disabled = false; }, 1400);
      }
    }
    announceScene();
    if (!lobby.inert) status.textContent = 'Free4Talk · ' + (app.me.role === 'OWNER' ? 'Owner' : 'Guest') +
      ' · ' + app.members.length + ' in app';
  });
} else openLobby();
start.onclick = async (event) => {
  if (lobby.inert) return;
  document.querySelector('#volume-panel').hidePopover?.();
  startingRange = scene.value === 'range';
  announceScene();
  const started = performance.now();
  // Browser permissions are tied to this click. Ask before the first await.
  const audio = createAudio(sound, { range: startingRange, volume });
  app?.watch(() => audio.setMinimized(app.minimized));
  audio.unlock();
  game.hidden = false;
  document.body.classList.replace('in-lobby', 'in-game');
  document.querySelector('#world-name').textContent = document.title;
  const enabled = sound.getAttribute('aria-pressed') === 'true';
  history.replaceState({ sound: enabled, ...volume.historyState() }, '', location.href);
  if (!app) history.pushState({ playing: true, sound: enabled, ...volume.historyState() }, '', location.href);
  window.scrollTo(0, 0);

  const pause = createPause(game, { pauseOnBlur: !app });
  pause.listen((state) => audio.setPaused(state !== 'running'));
  canvas.focus({ preventScroll: true });
  // Leave the drill buttons clickable until the first shot in Poligon.
  if (!startingRange) lockPointer(canvas);
  function backToMenu() {
    audio.setPaused(true);
    const url = new URL(location.href);
    if (compatible) url.searchParams.delete('compat');
    history.replaceState({ sound: sound.getAttribute('aria-pressed') === 'true', ...volume.historyState() }, '', url);
    location.reload();
  }
  document.querySelector('#menu').onclick = backToMenu;
  if (!app) addEventListener('popstate', backToMenu);

  try {
    const transition = foyer(event, audio, loading);
    foyer = null;
    loadingStep('Loading game engine…');
    enter({ audio, pause, app, transition, range: startingRange });
    if (startingRange) {
      loadingStep('Opening shooting range…');
      const [module] = await Promise.all([import('./range/range.js'), transition, session?.catch(() => {})]);
      await module.launchRange({ canvas, app, pause, audio, quality });
      loading.textContent = '';
    } else await Promise.all([prepare(), transition]);
    pause.start();
    const summary = document.querySelector('#cache-status');
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    summary.textContent = 'Ready in ' + seconds + ' s' + (summary.textContent ? ' · ' + summary.textContent : '');
    summary.hidden = false;
  } catch (error) {
    console.error('Could not load the scene', error);
    const stage = loading.querySelector('.room-step')?.textContent ?? 'Opening room';
    loading.textContent = '';
    if (startingRange && /dynamically imported module|importing a module script|module script failed|preload CSS/i.test(error.message)) {
      pause.fail('Could not download the shooting range. Press Exit to refresh the lobby, then select Poligon and try again.');
      return;
    }
    if (/graphics|shader/i.test(error.message)) {
      if (compatible) {
        pause.fail('Graphics setup failed in compatibility mode. Check browser graphics acceleration and update your graphics driver.');
        return;
      }
      const retry = document.querySelector('#graphics-retry');
      retry.hidden = false;
      retry.onclick = () => {
        const url = new URL(location.href);
        url.searchParams.set('compat', '1');
        location.replace(url.href);
      };
      pause.fail('Graphics setup failed. Retry with simpler damage marks, then press Play.');
      retry.focus();
      return;
    }
    const reason = /WebGL/i.test(error.message) ? 'WebGL 2 unavailable. Check browser graphics acceleration.'
      : /Loading game|Downloading|Reconnecting|Loading apartment/.test(stage)
        ? 'Download interrupted. Check your connection and try again.'
        : 'Exit and try XLow graphics from the main menu.';
    pause.fail(stage + ' · ' + reason);
  }
};
