import { PCFSoftShadowMap, WebGLRenderer } from 'three';
import { play } from './play.js';
import { sharedRoom } from './shared-room.js';
import { loadingStep, readyWithin } from './apartment-load.js';

const palette = {
  unknown: '#696f74',
  wood: '#c48948',
  metal: '#87a4ed',
  glass: '#55d6df',
  fabric: '#d47981',
  plastic: '#ab8cdb',
  paper: '#f0ce70',
  ceramic: '#ece8d6',
  screen: '#72ba77',
};

export async function launch(cache, entered) {
  // Use the game's real context to catch unavailable WebGL before fetching the room.
  loadingStep('Checking graphics…');
  const canvas = document.querySelector('figure canvas');
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.shadowMap.type = PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.enabled = true;
  const startup = new AbortController();
  // Fetch guest state alongside the apartment, never from the speculative
  // lobby. There is no physics world to mutate until play attaches it.
  const joining = entered.then(({ app, range }) =>
    !range && !startup.signal.aborted && app?.me.role === 'GUEST' ? sharedRoom(app) : null);
  try {
    loadingStep('Loading apartment engine…');
    const { loadApartment } = await readyWithin(import('./apartment.js'));
    const loaded = await loadApartment(Object.keys(palette), renderer, startup.signal, cache, entered);
    if (!loaded) {
      renderer.resetState();
      renderer.dispose();
      return;
    }
    const { world, media } = loaded;
    const { audio, pause, app, transition } = await entered;
    await transition;
    const { title, layout, recipe, regions } = world;
    const { model, studio, empty } = media;
    const room = { model, layout, key: 'apartment', title, studio };
    return await play(
      {
        room,
        canonical: layout,
        recipe,
        regions,
        buffer: null,
        photo: empty,
        empty,
        palette,
        atlas: null,
        offsets: null,
      },
      { qa: new URLSearchParams(location.search).has('qa'), audio, pause, app, renderer, joining: await joining },
    );
  } catch (error) {
    joining.then((room) => room?.close());
    if (!document.querySelector('#lobby').inert) renderer.dispose();
    throw error;
  } finally {
    startup.abort();
  }
}
