// Only Vite's content-addressed production files are safe to reuse indefinitely.
// A different app hosted on the same Pages origin has its own directory.
export async function apartmentCache(layout, page = location.href) {
  const base = new URL('./', page);
  const assets = new URL('assets/', base).href;
  function immutable(url) {
    return url.startsWith(assets) && /^[\w-]+-[\w-]{8}\.(json|webp|bin)$/.test(url.slice(assets.length));
  }
  if (!immutable(layout)) return;

  // Storage is optional in embedded and private windows. One stuck operation
  // disables further work instead of adding a timeout for each of 196 files.
  let enabled = true, writable = true;
  async function attempt(work) {
    if (!enabled) return;
    let timer;
    try {
      return await Promise.race([work(), new Promise((resolve) => {
        timer = setTimeout(() => { enabled = false; resolve(); }, 1000);
      })]);
    } catch (error) {
      if (error.name === 'QuotaExceededError') writable = false;
      else enabled = false;
    } finally {
      clearTimeout(timer);
    }
  }
  const store = await attempt(() => caches.open('rage-room:apartment:v1:' + base.pathname));
  if (!store) return;
  const requests = await attempt(() => store.keys());
  if (!requests) return;
  const keys = new Set(requests.map((request) => request.url));
  return {
    has: (url) => enabled && immutable(url) && keys.has(url),
    read(url) {
      if (!this.has(url)) return;
      return attempt(async () => {
        const response = await store.match(url);
        if (response?.status === 200) return response.blob();
      });
    },
    canSave: (url) => enabled && writable && immutable(url),
    save(url, blob) {
      if (!this.canSave(url)) return;
      return attempt(async () => {
        await store.put(url, new Response(blob));
        keys.add(url);
      });
    },
    discard(url) {
      if (keys.delete(url)) return attempt(() => store.delete(url));
    },
    prune(current) {
      for (const url of keys) if (!current.has(url)) this.discard(url);
    },
  };
}
