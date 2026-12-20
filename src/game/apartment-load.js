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

export function roomDownloads(total, count, signal) {
  const start = performance.now();
  let loaded = 0, files = 0, last = start, retryUntil = 0, graphics = false;
  function update(delta, retry) {
    loaded += delta;
    last = performance.now();
    if (retry) retryUntil = last + 2500;
  }
  function show() {
    const now = performance.now(), seconds = (now - start) / 1000;
    const rate = seconds > 0 ? loaded / seconds : 0;
    const fraction = files === count ? 1 : Math.min(loaded / total, 0.999);
    const mb = (bytes) => (bytes / 1e6).toFixed(1);
    let note = files + ' / ' + count + ' files';
    if (now < retryUntil) note = 'Retrying an interrupted file…';
    else if (now - last > 4000) note = 'Waiting for data…';
    else if (seconds >= 3 && rate > 0 && loaded < total) {
      note = mb(rate) + ' MB/s · ~' + Math.ceil((total - loaded) / rate) + 's left';
    }
    const title = graphics && files < count ? 'Downloading and preparing graphics' : 'Downloading apartment';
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
      const result = await roomAsset(href, consume, signal, update);
      files++;
      return result;
    },
    stop() {
      clearInterval(timer);
      if (!signal.aborted) show();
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
export async function roomAsset(url, consume, batch, update) {
  for (let attempt = 0; ; attempt++) {
    batch?.throwIfAborted();
    const controller = new AbortController();
    const signal = batch ? AbortSignal.any([batch, controller.signal]) : controller.signal;
    const timer = idleTimer(15_000, () => controller.abort());
    let received = 0;
    try {
      const response = await fetch(url, { signal, cache: attempt ? 'reload' : 'default' });
      if (!response.ok) {
        if (attempt || ![408, 502, 503, 504].includes(response.status))
          throw new Error(`Apartment asset: HTTP ${response.status}`);
        await response.body?.cancel();
      } else {
        timer.touch();
        const body = response.body.pipeThrough(new TransformStream({
          transform(chunk, output) {
            timer.touch();
            received += chunk.byteLength;
            update?.(chunk.byteLength);
            output.enqueue(chunk);
          },
        }));
        return await consume(new Response(body, { headers: response.headers }));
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
