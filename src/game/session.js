import { PCFSoftShadowMap, WebGLRenderer } from 'three';
import { play } from './play.js';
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

export async function launch(audio, pause, app) {
  // Use the game's real context to catch unavailable WebGL before fetching the room.
  loadingStep('Checking graphics…');
  const canvas = document.querySelector('figure canvas');
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  loadingStep('Loading apartment engine…');
  const { loadApartment } = await readyWithin(import('./apartment.js'));
  renderer.shadowMap.type = PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.enabled = true;
  const startup = new AbortController();
  try {
    const quality = document.querySelector('#quality').value;
    const { world, media } = await loadApartment(Object.keys(palette), quality, renderer, startup.signal);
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
      { qa: new URLSearchParams(location.search).has('qa'), audio, pause, app, renderer },
    );
  } finally {
    startup.abort();
  }
}
