import * as T from 'three';
import { frameProfile } from './frame-profile.js';
import { captureDamage, installDamage } from './room-damage.js';
import { sharedRoom } from './shared-room.js';
import { sharedContacts, cameraPose } from './shared-contacts.js';
import { createCrew, showRoster } from './crew.js';
import { packRigidSurfaces } from './packed-geometry.js';
import { createMarks } from '../materials/spuren.js';
import { debris } from '../physics/debris.js';
import { createUndo } from '../physics/undo.js';
import { finishDraw, linkPrograms, watchGraphics } from './apartment-images.js';
import { buildStep, loadingStep, yieldToBrowser } from './apartment-load.js';
import { instrumentHit } from '../physics/instruments.js';
import { timberContact } from '../physics/timber.js';
import { seamAt } from '../textiles/textiles.js';
import { plasterContact } from '../physics/plaster.js';
import { masonryContact } from '../physics/masonry.js';
import { chairContact } from '../physics/furnishings.js';
import { createSwing } from '../render/swing.js';
import { createToolWheel } from './tool-wheel.js';
import { spraySample, deposit } from '../materials/spray.js';
import { createCan } from '../materials/spray-kit.js';
import { advanceContact } from '../physics/tool-contact.js';
import { buildRoom } from './room.js';
import { contactLighting } from '../render/contact.js';
import { preset } from './quality.js';
import { catchUpCarry, motionShadows, poseBudget, repeatPose, sawCadence, setupFrameRate } from './frame-rate.js';
import { apartmentSight } from '../render/sight.js';
import { wetFilm } from '../materials/wet.js';
import { crackMaterial } from '../physics/panes.js';
import { createStructure, stageKey } from '../physics/structure.js';
import { createPicker } from './picking.js';
import { controls } from './controls.js';

const W = 1600,
  H = 1000;
const el = (s) => document.querySelector(s);
const seed = (x, y, n) => ((x + W * y) * 31337 + 1099 * n) >>> 0;
// Linking GLSL doesn't create the native pipeline for the multisampled
// room. The cube probe uses a different attachment format. Draw one small
// representative per program into a matching pixel before handing over.
function primeSurfaces(renderer, scene, camera, variants, frame) {
  const sample = new T.Scene(),
    programs = new Map();
  sample.environment = scene.environment;
  sample.matrixWorldAutoUpdate = false;
  scene.traverseVisible((o) => {
    if (o.isLight) sample.children.push(o);
  });
  for (const mesh of variants.children) {
    const program = renderer.properties.get(mesh.material).currentProgram;
    const prev = programs.get(program);
    if (!prev || mesh.geometry.attributes.position.count < prev.geometry.attributes.position.count)
      programs.set(program, mesh);
  }
  const empty = [];
  for (const source of programs.values()) {
    // The chip shaders read instanceMatrix and instanceColor. Borrow their
    // existing buffers, including the first slot of each empty pool.
    if (source.isInstancedMesh) {
      if (!source.count) {
        empty.push(source);
        source.count = 1;
      }
      sample.children.push(source);
    } else {
      const mesh = new T.Mesh(source.geometry, source.material);
      mesh.frustumCulled = false;
      sample.add(mesh);
    }
  }
  const pixel = new T.WebGLRenderTarget(1, 1, {
    colorSpace: frame.texture.colorSpace,
    samples: frame.samples,
    depthTexture: new T.DepthTexture(1, 1, frame.depthTexture.type),
  });
  try {
    renderer.setRenderTarget(pixel);
    try {
      renderer.render(sample, camera);
    } finally {
      for (const mesh of empty) mesh.count = 0;
    }
  } finally {
    renderer.setRenderTarget(null);
    pixel.dispose();
  }
}

export async function play(data, { qa, audio, pause, app, renderer, joining }) {
  const canvas = el('figure canvas'),
    stage = el('figure');
  const mode = 'walk';
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const running = () => pause.state === 'running';
  const { atlas, recipe, regions } = data;
  const graphics = el('#quality');
  const quality = preset(graphics.value);
  renderer.setSize(quality.width, quality.height, false);
  const scene = new T.Scene();
  scene.background = new T.Color(0x292e30);
  const camera = new T.PerspectiveCamera(
    T.MathUtils.radToDeg(2 * Math.atan((H * 0.5) / data.canonical.focal)),
    W / H,
    0.022,
    data.room.studio?.continuous ? 4000 : 30,
  );
  const contact = contactLighting(renderer, camera, quality, data.room.studio?.continuous);
  function fitView() {
    contact.crop(window.innerWidth, window.innerHeight);
    dirty = true;
  }
  const resizeSun = (mode) => {
    const width = Math.min(mode.shadowWidth, renderer.capabilities.maxTextureSize);
    if (data.room.studio?.resizeSun?.(width)) renderer.shadowMap.needsUpdate = true;
  };
  resizeSun(quality);
  await yieldToBrowser();
  const marks = createMarks(W, H, atlas, recipe.parts, renderer),
    swing = createSwing(data.room.studio?.view, scene);
  await buildStep('Building walls and furniture…');
  const room = await buildRoom({
    ...data, scene, marks,
    progress(done, total) {
      loadingStep('Building walls and furniture', done + ' / ' + total + ' parts', done / total);
    },
  });
  await buildStep('Starting physics…');
  const chips = await debris(scene, room.box, room.rear, room.optics, room.windows);
  await buildStep('Preparing destructible objects…');
  room.shared = !!app;
  const structure = createStructure(scene, room, chips, audio, camera),
    drapes = room.textiles?.drapes;
  await yieldToBrowser();
  const hand = new T.Vector3();
  const picker = createPicker(room, camera, regions);
  const equipment = !!data.room.studio?.continuous && !!data.room.studio.view;
  if (equipment) packRigidSurfaces(room.parts);
  const walls = equipment ? room.parts.filter((p) => p?.role === 'wall') : [];
  await buildStep('Setting up the view…');
  const sight = equipment ? apartmentSight(room.parts, data.room.studio.model, room.scenery) : null;
  const timings = app && frameProfile();
  if (app) {
    chips.world.profilerEnabled = true;
    chips.profile = timings.sample;
  }
  const crew = app && createCrew(scene, camera, data.room.studio?.view);
  let shared, pass = 0;
  const readPose = () => cameraPose(camera);
  let aimPoint;
  function trackAim(hit) {
    if (!app) return;
    const point = hit?.point;
    aimPoint = point && point.toArray().map((v) => Math.round(v * 1000) / 1000);
  }
  function submit(action, localHit) {
    shared.submit({
      pose: readPose(),
      tool: action,
      pass,
      variant: current?.variant ?? 0,
      color: can.selected.color,
      cap: can.selected.cap,
    }, localHit);
  }
  let tool = 'axe',
    held = null,
    wheel;
  const continuous = () => tool === 'spray' || tool === 'saw' || tool === 'drill';
  const hits = [],
    history = createUndo(),
    stages = new Map();
  // Physics needs the old event ordinal for its random seeds, not a list
  // of spray samples. Only the QA build keeps per-trigger summaries.
  let strokes = 0;
  const summaries = qa ? [] : null;
  // Secondary impacts belong to the existing gesture. Replay the actual
  // contact decal and electronic fault, never the impulse or its sound.
  room.onImpact = (hit, now) => {
    room.mark(hit, now);
    if (hit.electric) {
      const view = hit.point.clone().project(camera);
      hit.u = 0.5 + 0.5 * view.x;
      hit.v = 0.5 - 0.5 * view.y;
      room.pulse(hit, now);
    }
    hits.push(hit);
    mostRecent = now;
    update();
  };
  // Build Rapier's spatial index while every apartment collider is still
  // fixed. Otherwise the first strike pays for all 3,000+ inserts at once.
  if (equipment) {
    await yieldToBrowser();
    chips.world.step();
  }
  const empty = snapshot();
  function snapshot() {
    return { physics: structure.snapshot(), cloth: drapes?.snapshot(), count: hits.length, strokes };
  }
  function remember() {
    if (app) return;
    const state = snapshot();
    if (held && tool === 'spray') state.paint = marks.spray.begin();
    history.push(state);
  }
  let dirty = true,
    clock = 0,
    carry = 0,
    last = 0,
    mostRecent = -10;
  let current = null,
    queued = null,
    powerCut = -1,
    lostLight = 0,
    nextSlide = 0,
    pushes = 0,
    raf = 0,
    frozen = 0;
  fitView();
  window.addEventListener('resize', fitView);
  const can = createCan(swing, audio);
  let sprayUntil = 0;

  function update() {
    el('#undo').disabled = !history.length;
    dirty = true;
  }
  function release() {
    if (!held) return;
    // Render the closing valve and the last mist without waking the room.
    if (tool === 'spray') {
      sprayUntil = poseTime + 0.2;
      marks.spray.finish();
      can.release(poseTime);
    }
    held = null;
    swing.setActive(false);
    audio.motor(null);
    dirty = true;
  }
  function stop() {
    release();
    can.reset();
    current = queued = null;
    room.pulse();
    audio.stop();
    dirty = true;
  }
  function restore(state) {
    stop();
    structure.restore(state.physics);
    if (state === empty) marks.spray.clear();
    else if (state.paint) marks.spray.undo(state.paint);
    room.clearMarks(state === empty);
    stages.clear();
    hits.length = state.count;
    strokes = state.strokes;
    if (summaries) summaries.length = strokes;
    marks.spray.replay(hits, (h) => {
      if (h.back) {
        room.mark(h.back);
        stages.set(h.back.key, h.back.stage);
      }
      if (h.kind !== 'unknown') room.mark(h);
      if (!h.rehit && !h.scoring && !h.landing) stages.set(h.key, h.stage);
    });
    drapes?.restore(state.cloth);
    room.setLight(structure.lightLevel);
    powerCut = -1;
    room.setMode(mode);
    input.halt();
    input.unstick();
    nextSlide = 0;
    renderer.shadowMap.needsUpdate = true;
    mostRecent = clock;
    update();
  }
  // Draw the frozen room once, so Undo in the pause menu shows its result behind the glass.
  function still() {
    structure.draw(clock);
    room.tick(clock);
    render(Infinity);
  }
  el('#undo').onclick = () => {
    if (app) return;
    const state = history.pop();
    if (!state) return;
    restore(state);
    if (!running()) still();
  };
  // Restart is always possible: it also brings a player who only walked back to the start.
  el('#clear').disabled = false;
  function resetRoom() {
    aimPoint = undefined;
    history.clear();
    hits.length = pushes = 0;
    slowTicks = peakStep = 0;
    timings?.reset();
    contact.releaseBurst();
    restore(empty);
    meter.restart();
    input.reset();
    swing.reset();
  }
  el('#clear').onclick = () => {
    if (pause.state !== 'paused') return;
    if (app) {
      if (!shared?.restart()) return;
    } else resetRoom();
    audio.radio.next();
    pause.resume(true);
  };
  // Pressure pulses share one undo point with the whole pass, even across
  // successive parts. A miss never spends one of the sixteen undo slots.
  function checkpoint() {
    if (held?.saved) return;
    remember();
    if (held) held.saved = true;
  }
  function strike(hit, actor) {
    const eye = actor?.eye ?? camera;
    const weapon = actor?.tool ?? tool;
    const motor = actor?.motor ?? !!held;
    const localPlayer = !actor || (!actor.replay && actor.id === app.me.id);
    if (!hit || hit.far) return;
    const target = room.parts[hit.piece];
    hit.tool = weapon;
    hit.pressure ??= 1;
    if (motor) {
      hit.inward = hit.point.clone().sub(eye.position).normalize();
      if (hit.localNormal && !hit.weave && hit.shard !== -1) {
        const saw = weapon === 'saw',
          n = hit.localNormal;
        let angle = 0;
        if (saw) {
          const mesh = target.shards?.[hit.shard]?.mesh ?? target.mesh;
          const normal = n.clone().transformDirection(mesh.matrixWorld);
          const dir = new T.Vector3().setFromMatrixColumn(eye.matrixWorld, 1).projectOnPlane(normal);
          if (dir.lengthSq() < 0.001) dir.setFromMatrixColumn(eye.matrixWorld, 0).projectOnPlane(normal);
          hit.kerf = dir.normalize();
          const local = (hit.localKerf = dir.clone().transformDirection(mesh.matrixWorld.clone().invert()));
          const t = new T.Vector3()
            .crossVectors(n, Math.abs(n.y) > 0.91 ? new T.Vector3(1, 0, 0) : new T.Vector3(0, 1, 0))
            .normalize();
          angle = Math.atan2(local.dot(new T.Vector3().crossVectors(n, t)), local.dot(t));
        }
        hit.cut = {
          angle,
          radius: saw
            ? 0.048 + 0.033 * Math.min(4, hit.pressure)
            : 0.009 + 0.0025 * Math.min(4, hit.pressure),
        };
      }
    }
    // A running motor may score the finish before the joint gives way.
    // Weave and mortar have no rigid finish: only the completed cut counts.
    if (hit.scoring && !hit.cut) return;
    if (!actor) checkpoint();
    // A seam's threads and the ragged edge of plaster also use the original
    // contact index as a seed. Retain that ordinal, not the spray history.
    hit.ordinal = actor?.ordinal ?? (hits.length + strokes);
    hit.seed = seed(hit.x, hit.y, hit.ordinal);
    if (hit.scoring) {
      hit.stage = 1;
      hit.electric = false;
      hit.variant = 0;
      hit.nx = -hit.inward.x;
      hit.nz = -hit.inward.z;
      structure.strike(hit);
      room.mark(hit, clock);
      if (!actor?.replay) {
        chips.emit(hit, clock);
        audio.impact(hit, true);
      }
      hits.push(hit);
      mostRecent = clock;
      update();
      return;
    }
    if (hit.weave) hit.seam = seamAt(hit, hits);
    if (target.apartment && target.role === 'wall' && !target.loose && !hit.cut)
      hit.plaster = plasterContact(target, hit, hits);
    if (target.plumbing && !target.loose) hit.plumbing = true;
    instrumentHit(target, hit);
    if (hit.kind === 'wood') {
      hit.timber = timberContact(target, hit, hits);
      const size = target.shards?.[hit.shard]?.size ?? target.size;
      hit.woodSpan = Math.max(size.x, size.y, size.z);
      hit.woodDepth = Math.min(size.x, size.y, size.z);
    }
    if (target.study && !target.loose) masonryContact(target, hit, hits);
    hit.key = stageKey(hit);
    hit.rehit = target.loose && !hit.weave;
    if (hit.cut && hit.role === 'wall' && !hit.masonry) {
      // A series of shallow bores cannot accumulate as blows to an entire partition.
      const { x, y, z } = hit.localPoint;
      hit.key = `${hit.tool}:${hit.piece}:${Math.round(x * 32)}:${Math.round(y * 32)}:${Math.round(z * 32)}`;
    }
    hit.stage = (stages.get(hit.key) || 0) + 1;
    if (!hit.rehit) stages.set(hit.key, hit.stage);
    hit.electric = false;
    room.devices?.contact(hit);
    const dx = eye.position.x - hit.point.x,
      dz = eye.position.z - hit.point.z;
    const distance = Math.hypot(dx, dz);
    hit.nx = distance ? dx / distance : 0;
    hit.nz = distance ? dz / distance : 1;
    const before = structure.lightLevel;
    hit.variant = actor?.variant ?? current?.variant ?? 0;
    structure.strike(hit);
    const back = !motor && target.apartment && chairContact(room, hit, eye.position);
    if (back) {
      hit.back = back;
      back.key = stageKey(back);
      back.stage = (stages.get(back.key) || 0) + 1;
      stages.set(back.key, back.stage);
      back.tool = weapon;
      structure.strike(back);
      room.mark(back, clock);
      if (!actor?.replay) chips.emit(back, clock);
      renderer.shadowMap.needsUpdate = true;
    }
    if (!motor && localPlayer) {
      swing.impact(hit);
      input.impact(hit.variant);
    }
    if (before > structure.lightLevel) {
      if (actor?.replay) room.setLight(structure.lightLevel);
      else {
        powerCut = clock;
        lostLight = before - structure.lightLevel;
      }
    }
    if (hit.broken || hit.plaster || hit.kind === 'metal' || hit.kind === 'wood')
      renderer.shadowMap.needsUpdate = true;
    if (hit.kind !== 'unknown') {
      if (!hit.rehit && (hit.filling || (hit.kind === 'metal' && !hit.broken)))
        hit.inward = hit.point.clone().sub(eye.position).normalize();
      room.mark(hit, clock);
      if (!actor?.replay) {
        if (hit.wetRag) structure.squeeze(target, hit);
        chips.emit(hit, clock);
      }
    }
    if (!actor?.replay) {
      if (hit.paper && hit.kind !== 'paper')
        chips.emit({ ...hit, kind: 'paper', electric: false, seed: hit.seed + 101, scatter: 12 }, clock);
      if (hit.paper && hit.kind === 'paper')
        chips.emit({ ...hit, kind: 'plastic', electric: false, seed: hit.seed + 23, scatter: 5 }, clock);
      audio.impact(hit, target.apartment);
      room.pulse(hit, clock);
      if ((!motor && localPlayer) || hit.broken) input.unstick();
    }
    hits.push(hit);
    mostRecent = clock;
    update();
  }
  function sustain(dt) {
    dirty = true;
    held.elapsed += dt;
    const painting = tool === 'spray';
    if (painting ? held.elapsed < (app ? 0.1 : 1 / 60) : held.elapsed < 0) return;
    const hit = picker.at(0.5, 0.5, mode);
    trackAim(hit);
    const exposure = held.elapsed;
    held.elapsed = painting ? 0 : Math.min(0, held.elapsed - (tool === 'saw' ? 0.09 : 0.165));
    if (!hit || hit.far) {
      held.last = null;
      held.sample = null;
      swing.contactLoad(0);
      audio.motor(tool, false);
      return;
    }
    if (painting) {
      const prev = held.sample;
      const range = camera.position.distanceTo(hit.point);
      const target = room.parts[hit.piece],
        mesh = target.shards?.[hit.shard]?.mesh ?? target.mesh;
      // The live normal carries rebound, the undeformed face carries dye.
      hand
        .copy(hit.localNormal)
        .transformDirection(mesh.matrixWorld)
        .transformDirection(camera.matrixWorldInverse);
      if (hand.z < 0) hand.negate();
      swing.contactLoad(range, false, hand);
      if (app) return submit(tool, hit);
      const sample = spraySample(hit, range, prev, exposure, can.selected);
      held.sample = sample;
      if (!sample) return;
      held.stroke ??= { paint: [], order: hits.length };
      const path = held.stroke.paint;
      deposit(sample, prev, held, exposure);
      if (!path.length) return;
      if (!held.saved) {
        checkpoint();
        if (summaries) {
          const { id, role, bay, piece, kind, study } = hit;
          summaries.push({ id, role, bay, piece, kind, study, tool, effect: 'Fresh paint', broken: 0,
            order: hits.length + strokes, samples: 0 });
        }
        strokes++;
        update();
      }
      if (summaries) summaries.at(-1).samples += path.length;
      for (const stamp of path) marks.spray.raster(stamp, walls, held.stroke.order);
      path.length = 0;
      return;
    }
    audio.motor(tool, true);
    advanceContact(held, hit, tool);
    if (app) submit(tool, hit);
    else strike(hit);
    if (!held) return; // Moving out of a newly exposed obstacle can release the trigger.
    // A completed slit frees the bar even when no rigid piece fell away.
    const slit = tool === 'saw' && hit.weave && !hit.scoring;
    swing.contactLoad(0.4 + (0.6 * hit.pressure) / held.threshold, !!(hit.broken || slit));
  }
  function begin(aim, at = performance.now()) {
    if (drapes?.held || held || wheel?.open) return;
    if (continuous()) {
      pass = (pass + 1) >>> 0;
      if (tool === 'spray') can.interrupt();
      held = { elapsed: tool === 'spray' ? (app ? 0.1 : 1 / 60) : 0, pressure: 0, saved: false };
      swing.setActive(true);
      audio.motor(tool, false);
      sustain(0);
      return;
    }
    if (current) {
      queued = aim;
      return;
    }
    const { u, v } = aim;
    const variant = swing.start(u, v);
    audio.swing(u * 2 - 1, variant, tool, swing.contact);
    current = { at, u, v, variant, landed: false };
    stage.classList.remove('aiming');
    dirty = true;
  }
  function move(pos, dx, dz, radius, level) {
    if (!structure.count && !structure.free && !chips.size) return;
    const handle = chips.sweep(pos, dx, dz, radius, level);
    if (handle === undefined) return;
    mostRecent = clock;
    pushes++;
    if (clock < nextSlide) return;
    const kind = chips.kindOf(handle) ?? structure.kindOf(handle);
    audio.shuffle(kind);
    nextSlide = clock + 0.2;
  }
  if (room.landing)
    room.landing.beforeUse = () => {
      if (current || held || drapes?.held) return false;
      if (app) {
        submit('door');
        return false;
      }
      remember();
      mostRecent = clock;
      audio.shuffle('wood');
      update();
    };
  function grab() {
    if (current || held || drapes.held) return;
    const hit = picker.at(0.5, 0.5, mode);
    if (!hit?.weave) return;
    const p = room.parts[hit.piece];
    if (!p.drape || p.role === 'fringe') return;
    remember();
    drapes.grab(p, hit);
    dirty = true;
    update();
  }
  let caption, timer;
  function hideTitle() {
    clearTimeout(timer);
    caption?.remove();
  }
  function setTitle({ genre, title, failed }) {
    caption.textContent = failed ? 'Music unavailable' : `${genre === 'drill' ? 'Drill' : 'West Coast'} · ${title}`;
  }
  function nextTrack() {
    if (!caption) {
      caption = document.createElement('output');
      caption.id = 'radio-title';
      caption.style.cssText =
        'position:absolute;top:max(18px,env(safe-area-inset-top));left:50%;transform:translateX(-50%);' +
        'pointer-events:none;font-size:13px;letter-spacing:.02em;color:#fff;background:#161311b8;padding:7px 14px;border-radius:24px;white-space:nowrap';
    }
    audio.radio.next(setTitle);
    stage.append(caption);
    clearTimeout(timer);
    timer = setTimeout(hideTitle, 1800);
  }
  const input = controls({
    canvas,
    embedded: !!app,
    room,
    camera,
    move,
    footstep: audio.footstep,
    nextTrack,
    unlock: () => audio.unlock(),
    live: () => running() && !wheel?.open,
    continuous,
    release,
    grab: drapes && grab,
    shoot: (u, v) => begin({ u, v }),
    change: () => {
      dirty = true;
    },
  });
  const clothHelp = el('#cloth-help');
  if (clothHelp) clothHelp.hidden = !drapes;
  if (equipment) {
    for (const tip of document.querySelectorAll('#tool-help,#touch-tool-help')) tip.hidden = false;
    wheel = createToolWheel({
      stage,
      canvas,
      can,
      applySpray: (choice) => can.select(choice, poseTime),
      enabled: running,
      trackMovement: input.trackMovement,
      openChange(open) {
        if (open) {
          hideTitle();
          input.halt(true);
          can.interrupt();
          current = queued = null;
          swing.reset();
        }
        dirty = true;
      },
      select(id) {
        hideTitle();
        release();
        can.interrupt();
        current = queued = null;
        tool = id;
        swing.setTool(tool, poseTime);
        audio.radio.select(tool === 'spray');
        dirty = true;
      },
    });
  }
  stop();
  input.reset();
  room.setMode(mode);
  renderer.shadowMap.enabled = room.shell.visible;
  renderer.shadowMap.needsUpdate = true;
  stage.classList.add('walking');
  update();
  if (qa) {
    // Runtime copies such as the inner oven pane share their source's packed ID.
    const packed = new Set();
    for (const part of room.parts) if (part?.nativePart != null) packed.add(part.nativePart);
    const packedParts = packed.size;
    function events() {
      const result = [];
      let index = 0, paint = 0;
      while (index < hits.length || paint < summaries.length) {
        result.push(summaries[paint]?.order === result.length ? summaries[paint++] : hits[index++]);
      }
      return result;
    }
    window.__rage = (u, v) =>
      u !== undefined
        ? picker.at(u, v, mode)
        : {
            mode,
            multiplayer: shared && { synced: shared.synced, actions: shared.count, peers: crew.size },
            view: camera.position.toArray(),
            look: camera.getWorldDirection(new T.Vector3()).toArray(),
            state: pause.state,
            paused: pause.state === 'paused',
            feet: input.feet.toArray(),
            steps: input.gait.steps,
            pushes,
            variant: current?.variant,
            tool,
            wheel: !!wheel?.open,
            radio: audio.radio.status(),
            spray: { ...can.selected, shaking: can.shaking },
            held: !!held,
            undo: history.length,
            memory: {
              undoBytes: history.bytes,
              paintUndoBytes: history.paintBytes,
              paintCache: marks.stats(),
              paintBytes: marks.spray.bytes,
              paintLayers: marks.spray.layers,
              paintCapacity: marks.spray.ink.value.image.depth,
              recovering: pause.recovering,
              ...renderer.info.memory,
            },
            hits: events().map(
              ({
                id,
                role,
                bay,
                piece,
                kind,
                effect,
                broken,
                stage,
                electric,
                variant,
                instrument,
                tool,
                pressure,
                samples,
                study,
              }) => ({
                id,
                role,
                bay,
                piece,
                kind,
                effect,
                broken,
                stage,
                electric,
                variant,
                instrument,
                tool,
                pressure,
                samples,
                study,
              }),
            ),
            phase: current ? (current.landed ? 'recovery' : 'swing') : 'ready',
            lit: structure.lit,
            power: room.power.value,
            box: room.box,
            rear: room.rear,
            models: room.byId.size,
            studio: !!data.room.studio,
            parts: room.selected.length,
            packedParts,
            loose: structure.count,
            chips: chips.size,
            drapes: drapes?.metrics(),
            ...structure.metrics(),
          };
  }

  let poseTime = 0,
    lastPose = 0,
    nextReticle = 0,
    reticlePending = false;
  const showArm = () => !drapes?.held;
  const poseArm = (age) =>
    swing.pose(age, 0.49 + 0.51 * room.power.value, input.gait, camera, poseTime, reduced.matches);
  const meter = setupFrameRate(
    graphics,
    (next) => {
      renderer.setSize(next.width, next.height, false);
      contact.resize(next);
      fitView();
      resizeSun(next);
    },
    running,
  );
  let previousDraw = null;
  let lastFast = -Infinity, slowTicks = 0, peakStep = 0;
  let hadMist = false;
  let movingShadow = false;
  const shadowDue = motionShadows();
  const sawDue = sawCadence();
  let drawnHits = -1;
  const destroying = () => crew?.size > 0 && hits.length > 0 && clock - mostRecent < 1.5;
  function sendPose(at) {
    shared?.step(at, readPose, tool, !!(current || held), tool === 'spray' ? can.selected.color : undefined,
      drapes?.held ? undefined : aimPoint);
  }
  function renderRoom(mist, crewOnly = false, samePose = false) {
    const lit = room.shell.visible;
    // A restored rug has new geometry. Resolve its bounds before lighting,
    // without rebuilding the coarse light field for every moving thread.
    const clothMoved = lit && !samePose && room.textiles?.tick(clock);
    const relight = renderer.shadowMap.needsUpdate || movingShadow;
    renderer.shadowMap.needsUpdate = shadowDue(
      !!clothMoved || movingShadow,
      renderer.shadowMap.needsUpdate,
      equipment && meter.current.width <= 1280 && destroying(),
    );
    // A deferred rigid-body change still needs its window field refreshed
    // on the next draw, even if the last body has just fallen asleep.
    if (renderer.shadowMap.needsUpdate) movingShadow = false;
    // A different target has no valid pixels outside the avatar scissor.
    const switched = contact.selectFrame(
      lit && (chips.size > 0 || structure.count > 0) && (clock - mostRecent < 5.9 || structure.awake),
    );
    const reuse = crewOnly && !switched && lit && !mist && !hadMist && !chips.fluttering && !renderer.shadowMap.needsUpdate;
    const partial = crew?.prepare(reuse ? contact.frame : null);
    hadMist = !!mist;
    if (lit) {
      if (relight && renderer.shadowMap.needsUpdate) data.room.studio?.updateLight?.(room.selected);
      sight?.prepare(camera, partial && contact.frame);
      if (!partial) {
        const mirror = data.room.studio?.reflect?.(renderer, scene, camera, room.parts, sight);
        crew?.views(mirror);
      }
      contact.prepareFrame(partial);
      renderer.setRenderTarget(contact.frame);
    }
    // Keep the vapour in the depth-tested room pass, out of the mirror,
    // shadow and hand passes. Only the hand and can clear scene depth.
    if (mist) scene.add(mist);
    if (lit) sight?.cull(renderer.shadowMap.needsUpdate);
    renderer.render(scene, camera);
    sight?.restore();
    if (mist) scene.remove(mist);
    if (lit) {
      contact.frame.scissorTest = false;
      contact.finish(input.gait.travel);
    }
  }
  function renderSawPose() {
    renderRoom(undefined, false, true);
  }
  function render(age, crewOnly, samePose = false) {
    if (room.windows.length) audio.courtyard(room.windows, camera.position);
    const arm = showArm(),
      mist = arm && poseArm(age);
    if (arm && held && tool === 'saw')
      swing.withVibration(camera, samePose ? renderSawPose : renderRoom);
    else renderRoom(mist, crewOnly);
    if (arm) swing.draw(renderer);
  }
  function wake() {
    if (!raf && running()) raf = requestAnimationFrame(frame);
  }
  function frame(at) {
    raf = 0;
    if (!running()) return;
    // Keep the previous draw until the display timestamp advances.
    if (last && at === last) return wake();
    const ms = last ? at - last : 0;
    if (!last) lastFast = -Infinity;
    else if (ms > 0 && ms < 12) lastFast = at;
    last = at;
    const dt = Math.min(0.1, ms * 0.001);
    // Resize before drawing, since resizing clears the drawing buffer.
    if (wheel?.open || document.hidden || app?.minimized || (shared && !shared.synced)) meter.reset();
    else meter.tick(ms, previousDraw, document.hasFocus(), destroying());
    previousDraw = null;
    if (wheel?.open) {
      if (dirty) {
        render(Infinity);
        dirty = false;
      }
      wake();
      return;
    }
    input.step(dt);
    // Avatars can change the picture but never the reticle's pick target.
    const crewMoved = crew?.step(dt);
    poseTime += dt;
    if (tool === 'spray') can.step(poseTime, dt, !!held);
    let age = current ? Math.max(0, (at - current.at) * 0.001) : Infinity;
    if (current || held) dirty = true;
    const simulating = clock - mostRecent < 6 || structure.awake;
    const fabric = drapes?.awake;
    if (dirty || crewMoved || simulating || fabric || poseTime < sprayUntil) {
      const before = structure.count;
      carry += dt;
      // A 120 Hz display often asks for the same 60 Hz physics pose twice.
      // Preserve elapsed time and service input/networking on both callbacks.
      const repeat =
        equipment &&
        repeatPose(ms, carry) &&
        ((!dirty && !crewMoved) || destroying()) &&
        !can.shaking &&
        !hadMist &&
        poseTime >= sprayUntil &&
        !renderer.shadowMap.needsUpdate;
      const extra = sawDue(ms, !!held && tool === 'saw' && destroying() && showArm(), repeat);
      if (repeat && !extra) {
        if (held) sustain(dt);
        sendPose(at);
        previousDraw = 'repeat';
        wake();
        return;
      }
      // Looking around a settled apartment doesn't move thousands of fixed
      // colliders. A hit, a door, a grab or a foot nudging debris wakes it.
      const advance = !equipment || simulating || chips.awake || !lastPose;
      if (drapes?.held) camera.getWorldDirection(hand).multiplyScalar(0.91).add(camera.position);
      const spread = equipment && destroying() && !current && !drapes?.held &&
        (!held || (tool === 'saw' && held.elapsed + dt < 0));
      const steps = poseBudget(carry, at - lastFast, spread);
      const timed = app && steps && (advance || fabric);
      const start = timed ? performance.now() : 0;
      let rigidMs = 0, clothMs = 0;
      for (let step = 0; step < steps; step++) {
        if (advance && structure.step(mode === 'walk' ? input : null, clock)) movingShadow = true;
        if (timed) rigidMs = performance.now() - start - clothMs;
        // Pulling a sheet wakes its fabric, not the entire rigid-body world.
        // Still visit supports on every rigid step (doors, drawers, chairs).
        if (advance || fabric) drapes?.step(hand);
        carry -= 1 / 60;
        clock += 1 / 60;
        if (timed) {
          const elapsed = performance.now() - start;
          clothMs = elapsed - rigidMs;
          peakStep = Math.max(peakStep, elapsed);
          if (step + 1 < steps) {
            const remaining = catchUpCarry(carry, step + 1, elapsed);
            if (remaining !== null) {
              carry = remaining;
              slowTicks++;
              break;
            }
          }
        }
      }
      if (before !== structure.count) {
        renderer.shadowMap.needsUpdate = true;
        update();
      }
      // The elapsed interval ends at this frame's contact. Advance the
      // old world first: a new shard must not fall during the backswing.
      if (held) sustain(dt);
      const contactNow = current && !current.landed && age >= swing.contact;
      if (contactNow) {
        current.landed = true;
        if (app) {
          aimPoint = undefined;
          submit(tool);
        } else strike(picker.at(current.u, current.v, mode));
      }
      if (current && age >= swing.recovery) {
        current = null;
        age = Infinity;
        if (queued) {
          const aim = queued;
          queued = null;
          begin(aim, at);
          if (current) age = 0;
        }
      }
      if (powerCut >= 0) {
        const lapse = clock - powerCut;
        const flicker =
          lapse < 0.067 ? 0.06 : lapse < 0.115 ? 0.46 : Math.max(0, 0.46 - (lapse - 0.115) * 3.9);
        room.setLight(structure.lightLevel + flicker * lostLight);
        if (lapse > 0.24) powerCut = -1;
      }
      // Only reuse the physical buffers for an intervening saw animation.
      // A local tooth or a remote impact can still change the same tick.
      const samePose = extra && !steps && hits.length === drawnHits && !renderer.shadowMap.needsUpdate;
      const renderStart = timings ? performance.now() : 0;
      if (!samePose && (advance || contactNow || held)) structure.draw(clock);
      room.tick(clock);
      render(age, crewMoved && !dirty && !advance && !fabric && poseTime >= sprayUntil, samePose);
      timings?.record(at, rigidMs, clothMs, performance.now() - renderStart);
      drawnHits = hits.length;
      previousDraw = 'room';
      lastPose = at;
      if (dirty || structure.awake) reticlePending = true;
      dirty = false;
    } else if (
      data.room.studio?.view &&
      room.shell.visible &&
      (can.shaking || at - lastPose >= 1000 / 30 - 0.5)
    ) {
      timings?.idle();
      // Only the glove is breathing. Redisplay the cached colour and contact
      // buffers; do not rerun physics, the room, the mirror or the shadow pass.
      contact.resolve();
      previousDraw = 'idle';
      if (showArm()) {
        poseArm(Infinity);
        swing.draw(renderer);
      }
      lastPose = at;
    }
    // Sample the reticle, not tool contacts. Process the last movement even
    // when the room has settled and only the glove is being redisplayed.
    if (reticlePending && mode === 'walk' && !current && !held && !drapes?.held && at >= nextReticle) {
      reticlePending = false;
      nextReticle = at + (equipment ? 60 : 0);
      const target = picker.at(0.5, 0.5, mode, true);
      trackAim(target);
      if (target?.piece != null) data.room.studio?.warmCuts?.(target.piece);
      stage.classList.toggle('aiming', !!target?.id);
    }
    sendPose(at);
    wake();
  }
  // Paused means no frame at all: no physics step, swing, debris or footstep. On resume, the swing in
  // flight shifts by the duration of the pause, and the first frame has dt 0, so nothing jumps.
  pause.listen((state) => {
    if (state === 'running') {
      const gap = frozen ? performance.now() - frozen : 0;
      frozen = 0;
      if (current) current.at += gap;
      last = 0;
      timings?.reset();
      meter.reset();
      dirty = true;
      wake();
    } else if (!frozen) {
      if (shared && state === 'paused') {
        const stats = el('#simulation-status');
        stats.textContent = shared.count + ' actions · Peak physics per frame ' +
          peakStep.toFixed(1) + ' ms · Catch-up limited on ' + slowTicks + ' frames';
        const profile = timings.summary();
        if (profile) stats.textContent += ' · ' + profile;
        const roles = {};
        for (const [,, role] of structure.metrics().moves) roles[role] = (roles[role] || 0) + 1;
        stats.textContent += ' · Loose ' + structure.count + '/' + structure.free + ' chips ' + chips.awake +
          ' ' + JSON.stringify(roles) + ' mesh ' + room.parts.reduce((n,p) =>
            n + (p?.onRemesh ? p.mesh.geometry.index?.count || 0 : 0), 0) / 3;
        const awake = drapes?.metrics().filter(s => s.awake).map(s => s.role);
        if (awake?.length) stats.textContent += ' · Active fabric ' + awake.join(', ');
        stats.hidden = false;
      }
      frozen = performance.now();
      cancelAnimationFrame(raf);
      raf = 0;
      hideTitle();
      wheel?.cancel();
      input.halt();
      can.interrupt();
    }
  });
  async function drawApartment(signal, restoring, progress) {
    const studio = data.room.studio;
    studio.prepare(renderer, scene);
    renderer.shadowMap.needsUpdate = true;
    if (restoring) {
      await studio.images.upload(renderer, signal, progress);
      signal.throwIfAborted();
      marks.restore();
      still();
      progress();
      return finishDraw(renderer, signal);
    }
    // Start the links in parallel before the probe's six views. Include the
    // hidden bricks, boards and fragments that a first blow can uncover.
    const variants = new T.Group(),
      seen = new Set();
    scene.traverse((mesh) => {
      if (!mesh.isMesh || !mesh.material.isMeshStandardMaterial || seen.has(mesh.material)) return;
      seen.add(mesh.material);
      variants.children.push(mesh);
    });
    // The first spill and the first crack need a real draw too. Match the
    // UV and vertex-colour streams, not just the linked shader sources.
    const film = wetFilm(
      { size: { x: 1, z: 1 }, power: { value: 1 } },
      1,
      1,
      new Float32Array(16),
      scene.environment,
    );
    const crack = new T.BufferGeometry();
    const triangle = new T.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3);
    crack.setAttribute('position', triangle);
    crack.setAttribute('color', triangle);
    crack.setAttribute('uv', new T.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
    variants.add(film, new T.Mesh(crack, crackMaterial()));
    room.devices.prime(variants, crack);
    const previousShaderError = renderer.debug.onShaderError;
    try {
      await room.textiles.prime(variants, crack, async () => {
        await yieldToBrowser();
        signal.throwIfAborted();
      });
      signal.throwIfAborted();
      // Link while the image decoders run. Only reflect uniforms once the
      // final upload has completed, never from a lost context's program list.
      const batch = new T.Group(), meshes = variants.children;
      let slice = performance.now();
      for (let i = 0; i < meshes.length; i += 16) {
        batch.children = meshes.slice(i, i + 16);
        try {
          renderer.setRenderTarget(contact.frame);
          renderer.compile(batch, camera, scene);
        } finally {
          renderer.setRenderTarget(null);
        }
        if (performance.now() - slice >= 10) {
          loadingStep('Preparing graphics', Math.min(i + 16, meshes.length) + ' / ' + meshes.length + ' materials',
            Math.min(1, (i + 16) / meshes.length));
          progress();
          await yieldToBrowser();
          signal.throwIfAborted();
          slice = performance.now();
        }
      }
      progress();
      await studio.images.upload(renderer, signal, progress);
      signal.throwIfAborted();
      loadingStep('Preparing materials…');
      await linkPrograms(renderer, signal, progress);
      signal.throwIfAborted();
      // The probe, mirror and effects can request new shader variants
      // during their first draw, after the precompiled list was checked.
      renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
        if (gl.isContextLost()) return;
        console.error('Graphics shader failed', gl.getProgramInfoLog(program),
          gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment));
        throw new Error('Graphics shader failed to link');
      };
      await buildStep('Lighting the room…', 'The first frame can take longer on this device.');
      signal.throwIfAborted();
      if (studio.cold || joining) {
        // Bind the hand's first pose before capturing the room, just like
        // render(). The next pose picks up the finished reflection.
        const arm = showArm(), mist = arm && poseArm(Infinity);
        studio.updateLight(room.selected);
        await yieldToBrowser();
        signal.throwIfAborted();
        for (const face of studio.capture(renderer, scene, true)) {
          loadingStep('Lighting the room…', 'Reflection ' + face + ' / 6', face / 6);
          progress();
          await yieldToBrowser();
          signal.throwIfAborted();
        }
        await yieldToBrowser();
        signal.throwIfAborted();
        renderRoom(mist);
        if (arm) swing.draw(renderer);
      } else render(Infinity);
      progress();
      await finishDraw(renderer, signal);
      signal.throwIfAborted();
      await buildStep('Finishing surfaces…', 'Preparing effects for the first hit.');
      signal.throwIfAborted();
      film.material.uniforms.roomProbe.value = scene.environment;
      primeSurfaces(renderer, scene, camera, variants, contact.frame);
      progress();
      await finishDraw(renderer, signal);
    } finally {
      renderer.debug.onShaderError = previousShaderError;
      film.material.uniforms.film.value.dispose();
      film.geometry.dispose();
      crack.dispose();
    }
  }
  function releaseApartment() {
    data.room.studio.images.release();
    scene.traverse((node) => {
      node.geometry?.dispose();
      if (node.isInstancedMesh) node.dispose();
    });
  }
  if (equipment) {
    await buildStep('Preparing graphics…');
    await watchGraphics(renderer, pause, drawApartment, releaseApartment);
    // Apartment lighting installs its shadow hook on the first probe. Prepare
    // paint before Three builds each subsequent pass, including the mirror
    // and all six environment faces during WebGL recovery.
    const shade = scene.onBeforeRender;
    scene.onBeforeRender = (device, world, eye, target) => {
      // The live mirror shares the player's working set. The recovery cube
      // is rendered face by face before either view needs to be resident.
      if (marks.sideDamage.value) marks.prepare(room.parts, camera, eye, target?.isWebGLCubeRenderTarget);
      shade.call(scene, device, world, eye, target);
    };
  } else render(Infinity);
  if (app) {
    const paint = [];
    const contacts = sharedContacts(room, camera, regions, {
      strike,
      door(open, replay) {
        room.landing?.drive(open);
        mostRecent = clock;
        if (!replay) audio.shuffle('wood');
        update();
      },
      paint(path, hit, first) {
        if (first) {
          summaries?.push({ piece: hit.piece, tool: 'spray', order: hits.length + strokes, samples: path.length });
          strokes++;
        }
        for (const stamp of path) {
          if (app.me.role === 'OWNER') paint.push([hits.length, stamp]);
          marks.spray.raster(stamp, walls, hits.length);
        }
        update();
      },
    });
    showRoster(app, pause, el('#crew'));
    el('#undo').hidden = true;
    el('#clear').textContent = 'Restart room';
    shared = joining ?? sharedRoom(app);
    let lastBreak = structure.count, restored = 0, snapshotAt = 0;
    await shared.attach({
      resolve: contacts.resolve,
      capture() {
        return { physics: structure.captureRoom(), surfaces: captureDamage(hits, paint),
          stages: [...stages], motors: contacts.motors(), strokes };
      },
      *install(state) {
        yield* structure.installRoom(state.physics);
        yield* installDamage(state.surfaces, room, marks, walls, hits);
        for (const [key, value] of state.stages) stages.set(key, value);
        contacts.resume(state.motors);
        strokes = state.strokes;
        room.setLight(structure.lightLevel);
        renderer.shadowMap.needsUpdate = dirty = true;
      },
      apply(entry, ordinal, replay) {
        const start = performance.now();
        contacts.apply(entry, ordinal, replay);
        if (!replay) timings.contact(performance.now() - start);
        if (!replay && entry.id !== app.me.id) crew.hit(entry.id, entry.action);
      },
      caughtUp() {
        input.unstick();
        meter.reset();
      },
      reset() {
        paint.length = snapshotAt = 0;
        contacts.clear();
        crew.members([]);
        resetRoom();
      },
      pose: crew.pose,
      members(ids) {
        crew.members(ids);
        dirty = true;
      },
      status(label, owner) {
        const text = label + ' · ' + app.members.length + ' in app';
        const badge = el('#room-status');
        if (badge.textContent !== text) badge.textContent = text;
        el('#world-name').textContent = 'Free4Talk · ' + text;
        el('#clear').disabled = !owner;
        el('#clear').title = owner ? 'Restart for everyone' : 'Only the owner can restart';
      },
    }, async (done, total, kind) => {
      restored = done;
      if (kind === 'snapshot') {
        snapshotAt = done;
        lastBreak = structure.count;
        loadingStep('Restoring room snapshot…', total + ' actions covered', done ? 1 : undefined);
        await yieldToBrowser();
        return;
      }
      loadingStep('Restoring shared room…', done + ' / ' + total + ' actions', done / total);
      await yieldToBrowser();
      // Space out new colliders without paying for a shadow pass, mirror
      // and full-screen draw after every small group of historical contacts.
      if (structure.count !== lastBreak) {
        structure.step(null, clock);
        clock += 1 / 60;
        lastBreak = structure.count;
        renderer.shadowMap.needsUpdate = true;
        await yieldToBrowser();
      }
    });
    if (restored && shared.synced && shared.count === restored && !pause.recovering) {
      // Newly released bodies would otherwise all start falling on the
      // guest's first frame, even if the owner broke them minutes ago.
      // Run the normal fixed steps without rendering intermediate poses.
      // Stop on a live action, a restart, or the wall-time limit.
      const start = performance.now();
      let slice = start;
      for (let i = 0; !snapshotAt && i < 150 && (structure.awake || drapes?.awake || chips.awake); i++) {
        if (shared.count !== restored || !shared.synced || pause.recovering) break;
        structure.step(null, clock);
        drapes?.step(hand);
        clock += 1 / 60;
        const now = performance.now();
        if (now - start >= 1000) break;
        if (now - slice >= 8) {
          loadingStep('Settling debris…', '', Math.max(i / 150, (now - start) / 1000));
          await yieldToBrowser();
          slice = performance.now();
        }
      }
      if (snapshotAt) el('#cache-status').textContent +=
        ' · Snapshot · ' + snapshotAt + ' actions · ' + structure.count + ' loose bodies';
      await buildStep('Preparing the shared view…');
      if (shared.count === restored && shared.synced && !pause.recovering) {
        if (!structure.awake && !chips.awake) mostRecent = clock - 7;
        renderer.shadowMap.needsUpdate = true;
        input.unstick();
        still();
        // Flush new damage textures, meshes and their first shadow pass
        // before handing input to the guest. The normal recovery listener
        // already owns any context loss at this point.
        try {
          await finishDraw(renderer, AbortSignal.timeout(15_000));
        } catch (error) {
          if (!pause.recovering && !renderer.getContext().isContextLost())
            throw new Error('Shared graphics setup failed', { cause: error });
        }
      }
    }
  }
  el('#start').textContent = '';
  wake();
}
