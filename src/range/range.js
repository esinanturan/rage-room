import * as T from 'three';
import { setupFrameRate } from '../game/frame-rate.js';
import { lockPointer } from '../game/pause.js';
import { showRoster, suitColor } from '../game/roster.js';
import { buildHall, surface } from './hall.js';
import { equipment } from './equipment.js';
import { rangeMatch, eye, height, lanes, magazine } from './match.js';
import { laneAt, oneShot, playable, slide, turn, waveAt } from './drills.js';
import { challenges } from './challenges.js';
import { rangeControls } from './controls.js';
import './range.css';

const clamp = T.MathUtils.clamp;
const loadTime = 1.25;

// One texture and one draw per lane, with a fixed-size circular history.
function paperHoles(pivots) {
  const material = surface(64, 64, (c, random) => {
    c.translate(32, 32);
    c.fillStyle = '#c3b89d';
    c.beginPath();
    for (let i = 0; i < 44; i++) {
      const r = 21 + random() * 10, a = i * Math.PI / 22;
      c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    c.fill();
    c.fillStyle = '#100f0c';
    c.beginPath();
    c.arc(0, 0, 19, 0, Math.PI * 2);
    c.fill();
  });
  material.alphaTest = 0.5;
  const g = new T.PlaneGeometry(0.046, 0.046);
  const hidden = new T.Matrix4().makeScale(0, 0, 0);
  const position = new T.Matrix4();
  const meshes = pivots.map(pivot => {
    const m = new T.InstancedMesh(g, material, 48);
    m.frustumCulled = false;
    pivot.add(m);
    return m;
  });
  const history = [];
  return {
    clear() {
      history.length = 0;
      for (const m of meshes) {
        for (let i = 0; i < 48; i++) m.setMatrixAt(i, hidden);
        m.instanceMatrix.needsUpdate = true;
      }
    },
    add({ lane, u, v }) {
      if (history.length === 48) {
        const old = history.shift();
        old.m.setMatrixAt(old.index, hidden);
        old.m.instanceMatrix.needsUpdate = true;
      }
      const m = meshes[lane];
      const index = history.length === 0 ? 0 : (history.at(-1).index + 1) % 48;
      history.push({ m, index });
      m.setMatrixAt(index, position.makeTranslation(u, v - height / 2, 0.004 + index * 0.00005));
      m.instanceMatrix.needsUpdate = true;
    },
  };
}

function reports(audio) {
  let crack;
  return (kind) => {
    const bus = audio.effects;
    if (!bus) return;
    const { context, destination } = bus;
    const now = context.currentTime;
    if (!crack) {
      crack = context.createBuffer(1, Math.ceil(context.sampleRate * 0.32), context.sampleRate);
      const samples = crack.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    }
    function voice(t, volume, length, pitch) {
      const gain = context.createGain();
      const source = pitch ? context.createOscillator() : context.createBufferSource();
      if (pitch) {
        source.frequency.setValueAtTime(pitch, t);
        source.frequency.exponentialRampToValueAtTime(pitch * 0.38, t + length);
      } else source.buffer = crack;
      gain.gain.setValueAtTime(volume, t);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
      source.connect(gain).connect(destination);
      source.start(t);
      source.stop(t + length);
    }
    if (kind === 'load') {
      voice(now, 0.12, 0.09);
      voice(now + 0.78, 0.13, 0.08);
      voice(now + 0.86, 0.09, 0.06);
    } else if (kind === 'bull') voice(now + 0.1, 0.033, 0.23, 1720);
    else {
      const level = kind === 'remote' ? 0.06 : 0.32;
      voice(now, level, 0.19);
      voice(now, level * 0.8, 0.26, 161);
      voice(now + 0.075, level * 0.22, 0.3);
    }
  };
}

export async function launchRange({ canvas, app, pause, audio, quality }) {
  const game = canvas.closest('#game');
  const q = s => game.querySelector(s);
  const running = () => pause.state === 'running' && !document.hidden && !app?.minimized;
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.autoClear = false;
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(54, 1, 0.05, 45);
  camera.position.y = eye;
  const targets = buildHall(scene), holes = paperHoles(targets), drawGear = equipment();
  const extras = challenges(scene, targets);
  holes.clear();
  const sound = reports(audio);
  const lastHit = targets.map(() => -10);
  const now = () => performance.now() / 1000;
  const keys = new Set(), peers = new Map();
  let x = 0, y = 0, zoom = 0, ammo = magazine, lastShot = -5, reloadAt = 0, hitAt = -5;
  let trigger = false, focus = false, drag, triedLock = false, paperWave = -1;
  game.classList.add('poligon');
  canvas.setAttribute('aria-label', 'Poligon shooting range. Aim with mouse or arrows, fire with click or Enter.');
  q('#world-name').textContent = 'Poligon';
  q('#undo').hidden = true;
  const restart = q('#clear');
  restart.textContent = 'Reset scores';
  restart.title = 'Clear all scores and replace the targets';
  q('#pause-keys').innerHTML = `
    <dl data-input="keys">
      <dt>Aim</dt><dd>Mouse, arrows or W A S D</dd>
      <dt>Zoom</dt><dd>Hold Shift or right click</dd>
      <dt>Shoot</dt><dd>Click or Enter</dd>
      <dt>Reload</dt><dd>R</dd>
      <dt>Drill</dt><dd>1–7 (owner)</dd>
      <dt>Pause</dt><dd>Esc</dd>
      <dt>Toggle FPS</dt><dd>P</dd>
    </dl>
    <dl data-input="touch">
      <dt>Aim</dt><dd>Drag the range</dd>
      <dt>Zoom</dt><dd>Hold Aim</dd>
      <dt>Shoot</dt><dd>Tap Fire</dd>
    </dl>
    <p>Hit 3, 6 or 9 in a row for 2×, 3× or 4× points. A miss resets your combo.
    In Precision, hit the green zone with one shot. In Clays, the first hit breaks the disc.</p>
    <p>Knockout includes everyone in Poligon at the start. Three lives, one shot each in six seconds.
    All players tied for last lose a life unless everyone ties. Late arrivals watch until the rematch.
    ${app ? 'The room clock keeps running while paused.' : ''}</p>`;
  const hud = document.createElement('div');
  hud.className = 'range-hud';
  hud.innerHTML = `
    <div class="range-board"><span>Score <b>0</b></span><span>Shots <b>0</b></span><span>Ammo <b>12</b></span><span>Combo <b class="range-combo">1×</b></span></div>
    <i class="range-sight"></i><strong class="range-feedback"></strong>
    <p class="range-hint"></p>
    <div class="range-touch">
      <button id="range-aim">Aim</button><button id="range-load">Reload</button><button id="range-fire">Fire</button>
    </div>`;
  game.append(hud);
  const [total, shots, remaining] = hud.querySelectorAll('b');
  const feedback = q('.range-feedback');
  const hint = q('.range-hint');
  const status = document.getElementById('room-status');
  const crew = q('#crew');
  if (app) showRoster(app, pause, crew);

  function board() {
    const [sum, count] = match.records.get(match.me) ?? [0, 0];
    total.textContent = sum;
    shots.textContent = count;
    remaining.textContent = ammo;
    if (app && pause.state === 'paused') {
      app.members.forEach(({ id, role }, i) => {
        const row = crew.children[i];
        if (!row) return;
        const [score, attempts] = match.records.get(id) ?? [0, 0];
        const seat = match.seat(id);
        const lives = match.duel?.lives[seat];
        const label = match.duel && match.duel.players.length > 2 && seat !== undefined ?
          'P' + (seat + 1) : role === 'OWNER' ? 'Owner' : 'Guest';
        const state = !match.duel ? '' : seat === undefined ? 'Watching' : match.winner === id ? 'Winner' :
          lives === 0 ? 'Out' : lives + (lives === 1 ? ' life' : ' lives');
        row.lastElementChild.textContent = (id === match.me ? 'You · ' : '') +
          label + ' · ' + score + ' pts / ' + attempts + (state ? ' · ' + state : '');
      });
    }
  }
  function release() {
    keys.clear();
    trigger = focus = false;
    drag = null;
  }
  const match = rangeMatch(app, {
    status() {
      controls.update();
      if (app) {
        status.hidden = false;
        status.textContent = match.ready ? 'Poligon · ' + app.members.length + ' in app' : 'Waiting for range owner…';
        for (const [id, peer] of peers) {
          if (app.members.some(p => p.id === id)) continue;
          peer.dot.remove();
          peers.delete(id);
        }
        if (app.minimized) release();
      }
      board();
    },
    clear() {
      release();
      x = y = zoom = reloadAt = 0;
      lastShot = hitAt = -5;
      lastHit.fill(-10);
      ammo = magazine;
      holes.clear();
      extras.clear();
      for (const peer of peers.values()) peer.dot.remove();
      peers.clear();
      feedback.textContent = '';
      hint.hidden = false;
    },
    impact(id, hit, restored, wave, factor) {
      if (hit.disc && !restored) extras.breakClay(hit.disc, now());
      if (hit.lane >= 0 && wave === waveAt(match.mode, match.elapsed())) {
        changePaper(wave);
        holes.add(hit);
        if (!restored) lastHit[hit.lane] = now();
      }
      if (restored) return;
      if (id === match.me) {
        hitAt = now();
        const pts = hit.points;
        const label = hit.disc ? ' Clay' : pts === 10 ? ' Bullseye' : '';
        feedback.textContent = pts ? '+' + pts * factor + label + (factor > 1 ? ' · ' + factor + '×' : '') :
          hit.ring ? 'Outside zone' : 'Miss';
        if (pts === 10 && running()) sound('bull');
      } else if (running()) sound('remote');
      board();
      if (!match.live) controls.update();
    },
    point(id, ray) {
      if (!peers.has(id)) {
        const dot = document.createElement('i');
        dot.className = 'range-peer';
        dot.style.color = suitColor(id);
        hud.append(dot);
        peers.set(id, { dot, position: new T.Vector3() });
      }
      const peer = peers.get(id);
      peer.position.set(ray[0], eye + ray[1], -1);
      peer.until = now() + 1;
    },
  });
  function changePaper(wave) {
    if (wave === paperWave) return;
    paperWave = wave;
    holes.clear();
    lastHit.fill(-10);
  }
  const controls = rangeControls(game, hud, match, pause);
  match.start();
  if (app) addEventListener('pagehide', () => match.leave());
  restart.onclick = () => {
    match.restart();
    pause.resume(true);
  };

  function reload() {
    if (reloadAt || ammo === magazine || !running() || !match.live) return;
    reloadAt = now();
    sound('load');
  }
  function fire() {
    const t = now();
    if (!running() || !match.live || reloadAt || !ammo || t - lastShot < 0.19) return;
    lastShot = t;
    ammo--;
    hint.hidden = true;
    remaining.textContent = ammo;
    sound('shot');
    match.fire([x, y]);
  }
  function move(dx, dy) {
    x = clamp(x + dx, -0.79, 0.79);
    y = clamp(y + dy, -0.26, 0.26);
  }
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  // Mouse buttons can be held together. Pointer events alone only report
  // the first button pressed and last released.
  canvas.addEventListener('mousedown', e => {
    if (!running()) return;
    audio.unlock();
    if (!triedLock && document.pointerLockElement !== canvas) {
      lockPointer(canvas);
      triedLock = true;
    }
    if (e.button === 2) focus = true;
    if (e.button === 0) {
      trigger = true;
      fire();
    }
  });
  canvas.addEventListener('pointerdown', e => {
    if (!running()) return;
    if (document.pointerLockElement !== canvas) canvas.setPointerCapture(e.pointerId);
    if (e.pointerType === 'mouse') return;
    e.preventDefault();
    drag = e;
  });
  canvas.addEventListener('pointermove', e => {
    if (!running()) return;
    const sensitivity = (1 - 0.64 * zoom) * 0.00135;
    if (e.pointerType === 'mouse') {
      if (document.pointerLockElement === canvas)
        move(e.movementX * sensitivity, -e.movementY * sensitivity);
      else {
        // Sandboxed frames may block capture. The middle 84% of the frame
        // still reaches all five lanes, including when zoomed.
        x = clamp((e.clientX / canvas.clientWidth - 0.5) * 1.7, -0.79, 0.79);
        y = clamp((0.5 - e.clientY / canvas.clientHeight) * 0.56, -0.26, 0.26);
      }
    } else if (e.pointerId === drag?.pointerId) {
      move((e.clientX - drag.clientX) * sensitivity * 2, (drag.clientY - e.clientY) * sensitivity * 2);
      drag = e;
    }
  });
  addEventListener('mouseup', e => {
    if (e.button === 2) focus = false;
    if (e.button === 0) trigger = false;
  });
  addEventListener('pointerup', e => {
    if (e.pointerId === drag?.pointerId) drag = null;
  });
  addEventListener('pointercancel', release);
  addEventListener('blur', release);
  document.addEventListener('visibilitychange', release);
  for (const button of hud.querySelectorAll('.range-touch button')) {
    button.onpointerdown = e => {
      if (!running()) return;
      e.preventDefault();
      button.setPointerCapture(e.pointerId);
      audio.unlock();
      if (button.id === 'range-load') reload();
      if (button.id === 'range-aim') focus = true;
      if (button.id === 'range-fire') {
        trigger = true;
        fire();
      }
    };
    button.onlostpointercapture = () => {
      if (button.id === 'range-aim') focus = false;
      if (button.id === 'range-fire') trigger = false;
    };
  }
  addEventListener('keydown', e => {
    if (!running() || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (e.target.closest?.('button') && (e.code === 'Enter' || e.code === 'Space')) return;
    controls.shortcut(e.code);
    keys.add(e.code);
    if (e.code === 'KeyR') reload();
    if (e.code === 'Enter') fire();
    if (e.code === 'Enter' || e.code.startsWith('Arrow')) e.preventDefault();
  });
  addEventListener('keyup', e => keys.delete(e.code));

  function resize(preset) {
    camera.aspect = Math.max(1, canvas.clientWidth) / Math.max(1, canvas.clientHeight);
    camera.updateProjectionMatrix();
    const h = Math.min(3072, 4096 / camera.aspect, Math.sqrt(preset.width * preset.height / camera.aspect));
    const width = Math.max(1, Math.round(camera.aspect * h)), height = Math.max(1, Math.round(h));
    if (canvas.width !== width || canvas.height !== height) renderer.setSize(width, height, false);
  }
  const meter = setupFrameRate(quality, resize, running);
  resize(meter.current);
  addEventListener('resize', () => resize(meter.current));
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    pause.recover(true);
  });
  canvas.addEventListener('webglcontextrestored', () => pause.recover(false));
  pause.listen(state => {
    release();
    match.pause(state === 'paused');
    board();
    meter.restart();
    resize(meter.current);
  });
  const screen = new T.Vector3();
  const down = (a, b) => Number(keys.has(a) || keys.has(b));
  let previous;
  function render(t, dt) {
    const mode = match.mode, time = match.elapsed();
    const wave = waveAt(mode, time);
    const live = match.ready && playable(mode, time);
    changePaper(wave);
    if (reloadAt && t - reloadAt >= loadTime) {
      reloadAt = 0;
      ammo = magazine;
      remaining.textContent = ammo;
      feedback.textContent = '';
    }
    if (!ammo && t - lastShot >= 0.3) reload();
    const ads = !reloadAt && (focus || down('ShiftLeft', 'ShiftRight'));
    zoom = T.MathUtils.damp(zoom, ads ? 1 : 0, 18, dt);
    const speed = dt * (0.62 - zoom * 0.45);
    move(speed * (down('KeyD', 'ArrowRight') - down('KeyA', 'ArrowLeft')),
      speed * (down('KeyW', 'ArrowUp') - down('KeyS', 'ArrowDown')));
    controls.tick(time, x);
    if (!oneShot(mode) && (trigger || keys.has('Enter'))) fire();
    if (running() && app) match.aim(t * 1000, [x, y]);
    camera.lookAt(x, eye + y, -1);
    camera.fov = 54 - zoom * 26;
    camera.updateProjectionMatrix();
    targets.forEach((target, i) => {
      target.visible = live && !match.finished && mode !== 'clay' && (wave < 0 || i === laneAt(wave));
      if (!target.visible) return;
      target.position.x = lanes[i][0] + (mode === 'moving' ? slide(i, time) : 0);
      target.rotation.y = wave < 0 ? 0 : turn(mode, time);
      const age = t - lastHit[i];
      target.rotation.x = age < 1 ? Math.sin(age * 23) * Math.exp(-age * 6) * 0.1 : 0;
    });
    extras.draw(mode, time, wave, live, match.broken, t);
    renderer.clear();
    renderer.render(scene, camera);
    drawGear(renderer, camera.aspect, zoom, t - lastShot, reloadAt ? (t - reloadAt) / loadTime : 0);
    if (reloadAt && feedback.textContent !== 'Reloading') feedback.textContent = 'Reloading';
    if (!reloadAt && feedback.textContent && t - hitAt > 0.65) feedback.textContent = '';
    for (const { dot, position, until } of peers.values()) {
      if (t > until) {
        dot.hidden = true;
        continue;
      }
      dot.hidden = false;
      screen.copy(position).project(camera);
      dot.style.left = (1 + screen.x) * 50 + '%';
      dot.style.top = (1 - screen.y) * 50 + '%';
    }
  }
  render(now(), 0);
  renderer.setAnimationLoop(() => {
    match.advance();
    if (!running()) {
      previous = undefined;
      return;
    }
    const t = now(), dt = t - (previous ?? t);
    previous = t;
    render(t, Math.min(dt, 0.05));
    meter.tick(dt * 1000, 'room', document.hasFocus(), t - lastShot < 0.4);
  });
}
