// Only the outer Free4Talk frame supplies identities. Never persist an ID or
// accept a participant's claim to own the room.
const origin = 'https://www.free4talk.com';
const participant = (p) =>
  typeof p?.id === 'string' &&
  p.id.length > 0 &&
  p.id.length <= 128 &&
  !p.id.includes('|') &&
  (p.role === 'OWNER' || p.role === 'GUEST');

export function connectFree4Talk(frame) {
  const parentOrigin = frame.location?.ancestorOrigins?.[0];
  if (frame.parent === frame || (parentOrigin && parentOrigin !== origin)) return null;
  const listeners = new Set();
  const messages = new Set();
  let me,
    list,
    display,
    ready = false;
  const app = {
    get me() {
      return me;
    },
    // In Developer Mode a lone owner receives an empty participant list.
    get members() {
      return [me, ...list.filter((p) => p.id !== me.id)];
    },
    get minimized() {
      return display === 'MINIMIZED';
    },
    watch(fn, signal) {
      listeners.add(fn);
      signal?.addEventListener('abort', () => listeners.delete(fn), { once: true });
      if (ready) fn();
    },
    receive(fn, signal) {
      messages.add(fn);
      signal?.addEventListener('abort', () => messages.delete(fn), { once: true });
    },
    send(ids, data, protocol = 'TCP') {
      if (!ready) return;
      const to = list
        .filter((p) => p.id !== me.id && ids.includes(p.id))
        .map((p) => p.id)
        .join('|');
      if (to) frame.parent.postMessage({ cmd: 'MESSAGE', protocol, to, data }, origin);
    },
  };
  frame.addEventListener('message', ({ source, origin: sender, data: msg }) => {
    if (source !== frame.parent || sender !== origin || !msg || typeof msg !== 'object') return;
    const { cmd, data, from } = msg;
    if (cmd === 'ME' && participant(data)) me = data;
    else if (cmd === 'PARTICIPANT_LIST' && Array.isArray(data) && data.every(participant)) list = data;
    else if (cmd === 'DISPLAY_MODE' && ['NORMAL', 'MINIMIZED'].includes(data)) display = data;
    else if (cmd === 'READY' && !ready && me && list && display) ready = true;
    else if (cmd === 'MESSAGE' && ready && from !== me.id && list.some((p) => p.id === from)) {
      if (data && typeof data === 'object') for (const fn of messages) fn(from, data);
      return;
    } else return;
    if (ready) for (const fn of [...listeners]) fn();
  });
  frame.parent.postMessage({ cmd: 'READY' }, origin);
  return app;
}
