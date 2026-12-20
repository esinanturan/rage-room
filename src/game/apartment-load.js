// A resolved promise still runs ahead of input and paint. Yield a real task
// even in a hidden iframe, where requestAnimationFrame can stop completely.
export function yieldToBrowser() {
  return globalThis.scheduler?.yield?.() ?? new Promise((resolve) => setTimeout(resolve, 0));
}

export function loadingStep(text, detail = '', fraction) {
  const step = document.querySelector('#start .room-step');
  if (!step) return;
  if (step.textContent !== text) step.textContent = text;
  const bar = document.querySelector('#start progress');
  if (fraction == null) bar.removeAttribute('value');
  else bar.value = fraction;
  document.querySelector('#start .room-detail').textContent = detail;
}

export async function buildStep(text, detail) {
  loadingStep(text, detail);
  // Give a busy main thread a chance to paint before the next CPU-heavy step.
  if (document.hidden) return;
  await new Promise((resolve) => {
    // Embedded frames can stop receiving animation frames while minimized.
    const timer = setTimeout(resolve, 80);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      setTimeout(resolve, 0);
    });
  });
}

export function roomDownloads(total, count, signal, cache, sizes) {
  const start = performance.now();
  let cached = 0, hits = 0;
  let loaded = 0, files = 0, last = start, retryUntil = 0, graphics = false;
  function update(delta, retry) {
    loaded += delta;
    last = performance.now();
    if (retry) retryUntil = last + 2500;
  }
  function show() {
    const now = performance.now(), seconds = (now - start) / 1000;
    const rate = seconds > 0 ? (loaded - cached) / seconds : 0;
    const fraction = files === count ? 1 : Math.min(loaded / total, 0.999);
    const mb = (bytes) => (bytes / 1e6).toFixed(1);
    let note = files + ' / ' + count + ' files';
    if (now < retryUntil) note = 'Retrying an interrupted file…';
    else if (now - last > 4000) note = 'Waiting for data…';
    else if (seconds >= 3 && rate > 0 && loaded < total) {
      note = mb(rate) + ' MB/s · ~' + Math.ceil((total - loaded) / rate) + 's left';
    }
    if (hits) note += ' · ' + mb(cached) + ' MB cached';
    const action = hits && cached === loaded ? 'Restoring' : 'Downloading';
    const title = action + (graphics && files < count ? ' and preparing graphics' : ' apartment');
    loadingStep(title + ' · ' + Math.floor(fraction * 100) + '%',
      mb(loaded) + ' / ' + mb(total) + ' MB · ' + note, fraction);
  }
  show();
  const timer = setInterval(show, 200);
  return {
    preparingGraphics(active) {
      graphics = active;
    },
    async download(href, consume) {
      const result = await roomAsset(href, consume, signal, update, {
        cache, size: sizes?.get(href),
        hit(bytes) {
          cached += bytes;
          hits++;
          update(bytes);
        },
      });
      files++;
      return result;
    },
    stop() {
      clearInterval(timer);
      if (signal.aborted) return;
      show();
      const summary = document.querySelector('#cache-status');
      if (summary && hits) {
        summary.textContent = hits + ' / ' + count + ' apartment files from cache · ' + (cached / 1e6).toFixed(1) + ' MB';
      }
    },
  };
}

// Count inactivity, not elapsed download time. A slow connection making
// progress or a suspended tab must not lose a nearly complete room.
export function idleTimer(ms, expire) {
  let timer, last;
  function touch() {
    last = performance.now();
  }
  function check() {
    const left = ms - (performance.now() - last);
    if (left > 0) timer = setTimeout(check, left);
    else expire();
  }
  function visibility() {
    clearTimeout(timer);
    touch();
    if (!document.hidden) timer = setTimeout(check, ms);
  }
  document.addEventListener('visibilitychange', visibility);
  visibility();
  return {
    touch,
    stop() {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
    },
  };
}

// Module imports and driver callbacks have no native cancellation deadline.
export async function readyWithin(pending) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = idleTimer(120_000, () => reject(new Error('Room start timed out')));
  });
  try {
    return await Promise.race([pending, limit]);
  } finally {
    timer.stop();
  }
}

// Retry just the stalled or interrupted static GET once, including a body
// that stops arriving after successful headers. Never replay a game action.
export async function roomAsset(url, consume, batch, update, { cache, size, hit, enter } = {}) {
  batch?.throwIfAborted();
  if (cache?.has(url)) {
    const blob = await cache.read(url);
    batch?.throwIfAborted();
    if (blob && (size == null || blob.size === size)) {
      try {
        const result = await consume(new Response(blob));
        hit?.(blob.size);
        return result;
      } catch {
        // A saved layout or compressed mesh failed to parse. Replace only it.
      }
    }
    cache.discard(url);
  }
  // Lobby preparation is local only. Missing assets wait for Play.
  if (enter) await enter;
  for (let attempt = 0; ; attempt++) {
    batch?.throwIfAborted();
    const controller = new AbortController();
    const signal = batch ? AbortSignal.any([batch, controller.signal]) : controller.signal;
    const timer = idleTimer(15_000, () => controller.abort());
    let received = 0;
    try {
      // When Cache Storage is blocked, allow reuse of the browser's own
      // HTTP entry even after its freshness period. Dev URLs can change.
      const versioned = /\/assets\/[\w-]+-[\w-]{8}\.(json|webp|bin)$/.test(url);
      const mode = !cache && versioned ? 'force-cache' : 'default';
      const response = await fetch(url, { signal, cache: attempt ? 'reload' : mode });
      if (!response.ok) {
        if (attempt || ![408, 502, 503, 504].includes(response.status))
          throw new Error(`Apartment asset: HTTP ${response.status}`);
        await response.body?.cancel();
      } else {
        timer.touch();
        // Keep only compressed bytes, bounded by the existing worker pool.
        const save = cache?.canSave(url) && response.status === 200 && !response.redirected;
        // Textures already return a Blob. Only retain stream chunks for the
        // layout and meshes, which are parsed or inflated during transfer.
        const chunks = save && !url.includes('/tex-') && !url.endsWith('.webp') ? [] : null;
        const body = response.body.pipeThrough(new TransformStream({
          transform(chunk, output) {
            timer.touch();
            received += chunk.byteLength;
            update?.(chunk.byteLength);
            chunks?.push(chunk);
            output.enqueue(chunk);
          },
        }));
        const result = await consume(new Response(body, { headers: response.headers }));
        if (size != null && received !== size) throw new TypeError('Incomplete apartment asset');
        if (save && !signal.aborted) {
          if (result instanceof Blob) await cache.save(url, result);
          else if (chunks) await cache.save(url, new Blob(chunks));
        }
        return result;
      }
    } catch (error) {
      if (batch?.aborted || attempt || (!controller.signal.aborted && !(error instanceof TypeError))) throw error;
    } finally {
      timer.stop();
    }
    if (update) update(-received, true);
    else loadingStep('Reconnecting…');
  }
}
