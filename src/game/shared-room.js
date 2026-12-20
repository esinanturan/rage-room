// A round is an ordered log of owner-resolved contacts. Pull small pages on
// join so a slow guest never queues an unbounded burst on the voice channel.
const capacity = 2400,
  pageSize = 12;
const index = (n) => Number.isInteger(n) && n >= 0 && n <= capacity;
const validRound = (s) => typeof s === 'string' && s.length > 0 && s.length <= 64;

export function sharedRoom(app, game) {
  const log = [],
    live = new Set(),
    limits = new Map();
  let owner,
    self,
    peers = [],
    round,
    count = 0,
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
  function status() {
    const host = hosting();
    let label = host ? 'Owner' : 'Guest';
    if (!owner) label = 'Owner offline';
    else if (!synced) label = round ? 'Joining…' : 'Waiting for owner';
    else if (count === capacity) label = host ? 'Restart to keep playing' : 'Waiting for restart';
    game.status(label, host);
  }
  const send = (to, type, fields) => app.send(to, { type, round, ...fields });

  function pull(delay = 0) {
    clearTimeout(retry);
    if (!owner || hosting()) return;
    retry = setTimeout(() => {
      send([owner], 'join', { at: count });
      pull(3000);
    }, delay);
  }
  function reset(next) {
    clearTimeout(retry);
    if (round != null) game.reset();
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
  function consume(entry, replay) {
    if (typeof entry?.id !== 'string' || entry.id.length > 128 || !entry.action) return false;
    game.apply(entry, count++, replay);
    return true;
  }
  app.receive((from, msg) => {
    if (msg.type === 'pose' && synced && msg.round === round) {
      if (allowed(from, 'pose', 35)) game.pose(from, msg.pose, msg.tool, msg.active, msg.color, msg.aim);
      return;
    }
    if (hosting()) {
      if (msg.type === 'join' && index(msg.at) && allowed(from, 'join', 15)) {
        const at = msg.round === round && msg.at <= count ? msg.at : 0;
        const entries = log.slice(at, at + pageSize);
        const done = at + entries.length === count;
        if (done) live.add(from);
        else live.delete(from);
        send([from], 'page', { at, entries, done });
      } else if (msg.type === 'input' && msg.round === round && live.has(from) && allowed(from, 'input', 40))
        commit(from, msg.input);
      return;
    }
    if (from !== owner || !validRound(msg.round)) return;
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
      msg.at + msg.entries.length <= capacity
    ) {
      if (msg.round !== round && msg.at === 0) reset(msg.round);
      if (msg.round !== round || msg.at !== count) return;
      for (const entry of msg.entries) if (!consume(entry, true)) return;
      synced = msg.done === true;
      clearTimeout(retry);
      if (!synced) pull(60);
      status();
    } else if (
      msg.type === 'event' &&
      synced &&
      msg.round === round &&
      index(msg.at) &&
      msg.at >= count &&
      count < capacity
    ) {
      if (msg.at !== count || !consume(msg.entry, false)) {
        synced = false;
        pull();
      }
      if (!synced || count === capacity) status();
    }
  });
  app.watch(() => {
    const members = app.members;
    const next = app.me.role === 'OWNER' ? app.me.id : members.find((p) => p.role === 'OWNER')?.id;
    peers = members.map((p) => p.id).filter((id) => id !== app.me.id);
    if (next !== owner || self !== app.me.id) {
      self = app.me.id;
      owner = next;
      reset(hosting() ? crypto.randomUUID() : null);
    }
    for (const set of [live, limits]) for (const id of set.keys()) if (!peers.includes(id)) set.delete(id);
    game.members(peers);
    status();
  });
  return {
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
