import { decodeRoom, encodeRoom, validPart } from './room-transfer.js';

// Snapshots cover the prefix ending at a specific owner sequence number.
// Keep the bounded log for older clients, repair and the live tail.
const capacity = 2400,
  pageSize = 12;
const index = (n) => Number.isInteger(n) && n >= 0 && n <= capacity;
const validRound = (s) => typeof s === 'string' && s.length > 0 && s.length <= 64;
const validEntry = (entry) => typeof entry?.id === 'string' && entry.id.length <= 128 && !!entry.action;

export function sharedRoom(app, game) {
  const connection = new AbortController();
  const log = [],
    sending = new Map(),
    pending = new Map(),
    live = new Set(),
    limits = new Map();
  let incoming,
    fallback = false,
    owner,
    self,
    peers = [],
    round,
    count = 0,
    total = 0,
    complete = false,
    restoring = false,
    draining,
    synced = false,
    retry,
    lastPose = 0,
    lastSent = 0,
    previous,
    previousTool,
    previousActive,
    previousColor,
    previousAim;
  const hosting = () => owner != null && owner === self;
  // The next network offset can lead the simulated world by up to one
  // bounded round. Never acknowledge input until both offsets agree.
  const received = () => (incoming?.ready ? incoming.at : count) + pending.size;
  function status() {
    if (!game) return;
    const host = hosting();
    let label = host ? 'Owner' : 'Guest';
    if (!owner) label = 'Owner offline';
    else if (!synced) label = total ? 'Joining · ' + count + ' / ' + total : round ? 'Joining…' : 'Waiting for owner';
    else if (count === capacity) label = host ? 'Restart to keep playing' : 'Waiting for restart';
    game.status(label, host);
  }
  const send = (to, type, fields) => app.send(to, { type, round, ...fields });

  function pull(delay = 0) {
    clearTimeout(retry);
    if (!owner || hosting() || complete) return;
    retry = setTimeout(() => {
      const at = received();
      send([owner], 'join', !fallback && !at && (!game || restoring) ? { at, snapshot: true } : { at });
      pull(3000);
    }, delay);
  }
  function reset(next) {
    clearTimeout(retry);
    clearTimeout(draining);
    draining = undefined;
    pending.clear();
    sending.clear();
    incoming = undefined;
    fallback = false;
    total = 0;
    complete = false;
    if (round != null) game?.reset();
    previous = null;
    round = next;
    log.length = count = 0;
    live.clear();
    limits.clear();
    synced = hosting();
    status();
    if (synced) send(peers, 'round');
    else pull();
  }
  function allowed(id, channel, interval) {
    if (!limits.has(id)) limits.set(id, {});
    const times = limits.get(id),
      now = performance.now();
    if (now - (times[channel] ?? -Infinity) < interval) return false;
    times[channel] = now;
    return true;
  }
  function commit(id, input, localHit) {
    if (count >= capacity) return;
    const action = game.resolve(input, localHit);
    if (!action) return;
    const entry = { id, action };
    game.apply(entry, count, false);
    log.push(entry);
    send([...live], 'event', { at: count++, entry });
    if (count === capacity) status();
  }
  function applySlice() {
    const start = performance.now();
    while (pending.size) {
      const { entry, replay } = pending.get(count);
      pending.delete(count);
      game.apply(entry, count++, replay);
      // One expensive fracture is indivisible. Stop immediately after it
      // and leave the rest of the frame to physics, paint and input.
      if (performance.now() - start >= 3) break;
    }
  }
  function drain() {
    if (!game || restoring || draining !== undefined || hosting()) return;
    applySlice();
    if (pending.size) {
      draining = setTimeout(() => {
        draining = undefined;
        drain();
      }, 16);
    } else if (complete && !synced) {
      synced = true;
      game.caughtUp?.();
    }
    status();
  }
  function page(from, at) {
    const entries = log.slice(at, at + pageSize);
    const done = at + entries.length === count;
    if (done) live.add(from);
    else live.delete(from);
    send([from], 'page', { at, entries, done, total: count });
  }
  async function publish(from) {
    const at = count, token = {};
    sending.set(from, token);
    live.delete(from);
    const current = () => sending.get(from) === token && !connection.signal.aborted;
    try {
      // Capture synchronously. A strike during compression belongs to the tail.
      const parts = await encodeRoom(game.capture());
      for (const [i, data] of parts.entries()) {
        if (!current()) return;
        const done = i === parts.length - 1 && count === at;
        if (done) live.add(from);
        send([from], 'snapshot', { i, n: parts.length, at, total: count, data, done });
        if (i < parts.length - 1) await new Promise(resolve => setTimeout(resolve, 12));
      }
    } catch (error) {
      console.warn('Could not capture room', error);
      if (current()) page(from, 0);
    } finally {
      if (current()) sending.delete(from);
    }
  }
  function retryPages() {
    incoming = undefined;
    fallback = true;
    pending.clear();
    complete = false;
    count = 0;
    pull();
  }
  function receivePart(msg) {
    if (synced || complete || fallback || count || pending.size || incoming?.ready) return;
    if (round == null && msg.i === 0) reset(msg.round);
    if (round !== msg.round) return;
    if (game && !restoring) return retryPages();
    if (!validPart(msg) || !index(msg.at) || !msg.at || !index(msg.total) || msg.total < msg.at)
      return retryPages();
    if (!incoming) incoming = { at: msg.at, n: msg.n, parts: [] };
    const { at, n, parts } = incoming;
    if (msg.at !== at || n !== msg.n || msg.i !== parts.length) return retryPages();
    parts.push(msg.data);
    total = msg.total;
    clearTimeout(retry);
    if (parts.length < n) {
      retry = setTimeout(retryPages, 2000);
      return;
    }
    incoming.ready = true;
    incoming.data = decodeRoom(parts).catch(() => null);
    complete = msg.done === true && at === total;
    if (!complete) pull(20);
  }
  app.receive((from, msg) => {
    if (msg.type === 'pose' && synced && msg.round === round) {
      if (allowed(from, 'pose', 35)) game?.pose(from, msg.pose, msg.tool, msg.active, msg.color, msg.aim);
      return;
    }
    if (hosting()) {
      if (msg.type === 'join' && index(msg.at) && allowed(from, 'join', 15)) {
        const at = msg.round === round && msg.at <= count ? msg.at : 0;
        if (!at && msg.snapshot === true && count && game?.capture) {
          if (!sending.has(from) && allowed(from, 'capture', 1000)) void publish(from);
        } else {
          sending.delete(from);
          page(from, at);
        }
      } else if (game && msg.type === 'input' && msg.round === round && live.has(from) && allowed(from, 'input', 40))
        commit(from, msg.input);
      return;
    }
    if (from !== owner || !validRound(msg.round)) return;
    if (msg.type === 'snapshot') return receivePart(msg);
    if (msg.type === 'round') {
      if (msg.round !== round) reset(msg.round);
      return;
    }
    if (
      msg.type === 'page' &&
      !synced &&
      index(msg.at) &&
      Array.isArray(msg.entries) &&
      msg.entries.length <= pageSize &&
      msg.at + msg.entries.length <= capacity &&
      msg.entries.every(validEntry)
    ) {
      if (round == null && msg.at === 0) reset(msg.round);
      if (msg.round !== round || msg.at !== received() || complete) return;
      for (const entry of msg.entries) pending.set(received(), { entry, replay: true });
      total = Math.max(received(), index(msg.total) ? msg.total : 0);
      complete = msg.done === true;
      clearTimeout(retry);
      if (!complete) pull(20);
      drain();
    } else if (
      msg.type === 'event' &&
      complete &&
      msg.round === round &&
      index(msg.at) &&
      msg.at >= received() &&
      received() < capacity
    ) {
      if (msg.at !== received() || !validEntry(msg.entry)) {
        synced = complete = false;
        pull();
        status();
      } else if (synced) {
        game.apply(msg.entry, count++, false);
        if (count === capacity) status();
      } else {
        // An action that arrived before graphics setup finished is also
        // history. Do not play a backlog of sounds and flying chips.
        pending.set(msg.at, { entry: msg.entry, replay: !game || restoring });
        total = received();
        drain();
      }
    }
  }, connection.signal);
  app.watch(() => {
    const members = app.members;
    const next = app.me.role === 'OWNER' ? app.me.id : members.find((p) => p.role === 'OWNER')?.id;
    peers = members.map((p) => p.id).filter((id) => id !== app.me.id);
    if (next !== owner || self !== app.me.id) {
      self = app.me.id;
      owner = next;
      reset(hosting() ? crypto.randomUUID() : null);
    }
    for (const set of [live, limits, sending]) for (const id of set.keys()) if (!peers.includes(id)) set.delete(id);
    game?.members(peers);
    status();
  }, connection.signal);
  return {
    close() {
      connection.abort();
      clearTimeout(retry);
      clearTimeout(draining);
      pending.clear();
    },
    async attach(world, restore) {
      game = world;
      game.members(peers);
      if (restore && !hosting() && owner && !synced) {
        restoring = true;
        try {
          const start = performance.now();
          while (owner && !hosting() && !complete && !pending.size && !incoming?.ready) {
            if (performance.now() - start > (incoming ? 4500 : 1500)) {
              retryPages();
              break;
            }
            await new Promise(resolve => setTimeout(resolve, 20));
          }
          const packet = incoming;
          if (packet?.ready) {
            try {
              const state = await packet.data;
              if (packet === incoming) {
                if (!state || !game.install) throw Error('Invalid room');
                let slice = performance.now();
                for (const _ of game.install(state)) {
                  if (performance.now() - slice < 6) continue;
                  await restore(0, packet.at, 'snapshot');
                  if (packet !== incoming) break;
                  slice = performance.now();
                }
                if (packet === incoming) {
                  count = packet.at;
                  incoming = undefined;
                  await restore(count, total, 'snapshot');
                }
              }
            } catch (error) {
              if (packet === incoming) {
                console.warn('Room snapshot unavailable, requesting contacts', error);
                game.reset();
                retryPages();
              }
            }
          }
          if (!complete && !count && !pending.size && !fallback) retryPages();
          let last = performance.now();
          while (!hosting() && owner && (pending.size || !complete)) {
            if (pending.size) {
              applySlice();
              await restore(count, total);
              last = performance.now();
            } else {
              if (performance.now() - last > (fallback ? 1800 : 500)) break;
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
          }
        } finally {
          restoring = false;
        }
      }
      if (hosting()) status();
      else drain();
    },
    submit(input, localHit) {
      if (!synced || count >= capacity) return;
      // Only the owner's own continuous tools have already picked the authoritative scene.
      if (hosting()) commit(self, input, localHit);
      else send([owner], 'input', { input });
    },
    restart() {
      if (!hosting()) return false;
      reset(crypto.randomUUID());
      return true;
    },
    step(at, readPose, tool, active, color, aim) {
      if (!synced || at - lastPose < 100) return;
      lastPose = at;
      if (!peers.length) return;
      const pose = readPose();
      // A falling object can cross a stationary reticle. Send its world
      // point in the existing pose packet without another scene query.
      const sameAim = aim === previousAim || (aim && previousAim && aim.every((v, i) => v === previousAim[i]));
      if (
        previous && sameAim && at - lastSent < 1000 &&
        previousTool === tool && previousActive === active && previousColor === color &&
        pose.every((v, i) => Math.abs(v - previous[i]) < 0.001)
      ) return;
      previous = pose;
      previousTool = tool;
      previousActive = active;
      previousColor = color;
      previousAim = aim;
      lastSent = at;
      app.send(peers, { type: 'pose', round, pose, tool, active, color, aim }, 'UDP');
    },
    get count() {
      return count;
    },
    get synced() {
      return synced;
    },
  };
}
