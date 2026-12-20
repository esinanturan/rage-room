import { choice } from './choice.js';

// Only rendering scales. The camera, input, paint atlas and shared hit
// coordinates all stay in the original 1600 x 1000 coordinate system.
export const presets = [
  { label: 'XLow', width: 768, height: 480, samples: 0, contacts: false, shadowWidth: 1024 },
  { label: 'Low', width: 1024, height: 640, samples: 0, contacts: true, shadowWidth: 2048 },
  { label: 'Medium', width: 1280, height: 800, samples: 4, contacts: true, shadowWidth: 2048 },
  { label: 'High', width: 1600, height: 1000, samples: 4, contacts: true, shadowWidth: 4096 },
  { label: 'Ultra High', width: 2048, height: 1280, samples: 4, contacts: true, shadowWidth: 4096 },
];

export function qualityMode(saved) {
  return presets.some((p) => p.label === saved) ? saved : 'Auto';
}

// A live preset change should never replace textures under an active room.
export function textureSize(label, memory) {
  if (label === 'High' || label === 'Ultra High') return null;
  if (label === 'XLow' || label === 'Low' || (label === 'Auto' && memory <= 4)) return 512;
  return 768;
}

export function preset(label) {
  // Auto starts at Medium until the first active frame samples arrive.
  return presets.find((p) => p.label === label) ?? presets[2];
}

export function setupQuality(controls) {
  const key = 'rage-room.graphics';
  let saved;
  try {
    saved = localStorage.getItem(key);
  } catch {
    // Third-party storage can be blocked in an embedded room.
  }
  const setters = [];
  for (const button of controls) {
    const detail = button.id === 'quality';
    const options = [['Auto', detail ? 'Auto · 60 FPS' : 'Auto']];
    for (const { label, width, height } of presets)
      options.push([label, detail ? label + ' · ' + width + ' × ' + height : label]);
    setters.push(choice(button, 'Graphics quality', options, qualityMode(saved)));
    button.addEventListener('change', () => {
      for (const set of setters) set(button.value);
      try {
        localStorage.setItem(key, button.value);
      } catch {
        // The current session still uses this setting.
      }
    });
  }
}
