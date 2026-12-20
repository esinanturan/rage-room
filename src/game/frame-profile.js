// Local timings only. Retain a bounded window of full draws and allocate
// percentiles on pause, never during a cut. Render measures CPU submission.
export function frameProfile() {
  const capacity = 360;
  const interval = new Float32Array(capacity), rigid = new Float32Array(capacity),
    cloth = new Float32Array(capacity), render = new Float32Array(capacity),
    contacts = new Float32Array(capacity);
  let previous = 0, count = 0, hits = 0;
  function reset() {
    previous = count = hits = 0;
  }
  return {
    reset,
    idle() { previous = 0; hits = 0; },
    contact(ms) { hits += ms; },
    record(at, rigidMs, clothMs, renderMs) {
      if (previous && at > previous && at - previous < 500) {
        const i = count++ % capacity;
        interval[i] = at - previous;
        rigid[i] = rigidMs;
        cloth[i] = clothMs;
        render[i] = renderMs;
        contacts[i] = hits;
      }
      previous = at;
      hits = 0;
    },
    summary() {
      const n = Math.min(count, capacity);
      if (!n) return '';
      const mean = a => a.subarray(0, n).reduce((sum, v) => sum + v, 0) / n;
      const p95 = a => a.slice(0, n).sort()[Math.ceil(0.95 * n) - 1].toFixed(1);
      const pair = a => mean(a).toFixed(1) + '/' + p95(a);
      return n + ' draws · ' + Math.round(1000 / mean(interval)) + ' FPS · p95 ' + p95(interval) +
        ' ms · CPU avg/p95 ms · Rigid ' + pair(rigid) + ' · Cloth ' + pair(cloth) +
        ' · Hits ' + pair(contacts) + ' · Render ' + pair(render);
    },
  };
}
