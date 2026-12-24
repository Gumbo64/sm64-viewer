import { readMarioPos } from './objectData.js';

const FLY_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Space', 'KeyE', 'ShiftLeft', 'ShiftRight', 'KeyQ',
]);
const LOCK_RADIANS = 0.002; // radians per pixel at 1×
const PITCH_LIMIT = Math.PI / 2 - 0.005;
const MAX_TRAIL_POINTS = 4096;
// The Tree Viewer's perspective camera has a 50° vertical field of view.
const VIEW_HEIGHT = 2 * Math.tan(25 * Math.PI / 180);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const editing = node => node?.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(node?.tagName);

function zoneKey(state) {
  if (state?.levelNum == null || state.areaIndex == null) return null;
  return `${state.levelNum}:${state.areaIndex}`;
}

// Keep samples outside the player's savestates. Replaying from a checkpoint
// replaces individual points without truncating the preview ahead of Mario.
function createTrails(saved) {
  // Samples are immutable. Copy the maps so resuming a replay can't edit
  // the snapshot it was started from, or retain a reference to live maps.
  const copy = (zones = {}) => Object.fromEntries(
    Object.entries(zones).map(([key, points]) => [key, new Map(points)]),
  );
  const zoneTrails = copy(saved);
  let samples;
  let frames;
  let clearedFrame = null;

  // Only the active zone needs a sorted index. Playback normally appends.
  function select(key) {
    const next = zoneTrails[key] ??= new Map();
    if (next === samples) return;
    samples = next;
    frames = [...samples.keys()].sort((a, b) => a - b);
    clearedFrame = null;
  }

  function record(key, frame, { pos, vel }, checkpoint) {
    if (!pos || !vel || !Number.isInteger(frame)) return false;
    const point = [pos[0] ?? pos.x, pos[1] ?? pos.y, pos[2] ?? pos.z, Math.hypot(vel[0], vel[2])];
    if (!point.every(Number.isFinite)) return false;
    select(key);
    // A pause, resize or other toolbar action can emit the cleared frame again.
    if (frame === clearedFrame && !checkpoint) return false;
    clearedFrame = null;
    const prev = samples.get(frame);
    if (prev && point.every((value, i) => value === prev[i])) return false;
    if (!prev) {
      if (frames.length === MAX_TRAIL_POINTS) {
        const dropFirst = frame - frames[0] >= frames.at(-1) - frame;
        samples.delete(dropFirst ? frames.shift() : frames.pop());
      }
      if (!frames.length || frame > frames.at(-1)) frames.push(frame);
      else {
        let index = frames.length;
        while (index && frames[index - 1] > frame) index--;
        frames.splice(index, 0, frame);
      }
    }
    samples.set(frame, point);
    return true;
  }

  function pack(key, frame) {
    select(key);
    const points = new Float32Array(frames.length * 4);
    let currentIdx = 0;
    for (let i = 0; i < frames.length; i++) {
      points.set(samples.get(frames[i]), 4 * i);
      if (frames[i] <= frame) currentIdx = i;
    }
    return [points, currentIdx];
  }

  return {
    record,
    pack,
    clear(key, frame) {
      select(key);
      samples.clear();
      frames.length = 0;
      clearedFrame = frame;
    },
    snapshot: () => copy(zoneTrails),
  };
}

function heading([x, , z, fx, , fz]) {
  return x === fx && z === fz ? 0 : Math.atan2(fx - x, z - fz);
}

// Fly rotates the focus about the eye. Orbit rotates the eye about the focus.
function rotate(pose, dx, dy, orbitFloor) {
  const [x, y, z, fx, fy, fz, roll] = pose;
  const horizontal = Math.hypot(fx - x, fz - z);
  const distance = Math.hypot(horizontal, fy - y) || 600;
  const yaw = heading(pose) + dx;
  let pitch = clamp(Math.atan2(fy - y, horizontal) - dy, -PITCH_LIMIT, PITCH_LIMIT);
  if (orbitFloor != null) {
    const targetY = Math.max(fy, orbitFloor);
    // Stop at the barrier without moving the pivot or shortening the radius.
    pitch = Math.min(pitch, Math.asin(Math.min(1, (targetY - orbitFloor) / distance)));
    const h = distance * Math.cos(pitch);
    return [fx - h * Math.sin(yaw), Math.max(orbitFloor, targetY - distance * Math.sin(pitch)),
      fz + h * Math.cos(yaw), fx, targetY, fz, roll];
  }
  const h = distance * Math.cos(pitch);
  return [x, y, z, x + h * Math.sin(yaw), y + distance * Math.sin(pitch), z - h * Math.cos(yaw), roll];
}

function translate(pose, dx, dy, dz, minY = -Infinity) {
  const [x, y, z, fx, fy, fz, roll] = pose;
  const rise = Math.max(dy, minY - Math.min(y, fy));
  // At the limit, adding a long translation can round just below the floor.
  return [x + dx, Math.max(minY, y + rise), z + dz, fx + dx, Math.max(minY, fy + rise), fz + dz, roll];
}

function pan(pose, dx, dy, height, ground, minY) {
  const [x, y, z, fx, fy, fz] = pose;
  const yaw = heading(pose);
  const sin = Math.sin(yaw), cos = Math.cos(yaw);
  const horizontal = Math.hypot(fx - x, fz - z);
  const distance = Math.hypot(horizontal, fy - y) || 600;
  const scale = VIEW_HEIGHT * distance / height;
  // Drag the scene with the pointer. Vertical drag uses camera up in screen
  // space, or the horizontal heading for a ground-plane pan.
  const right = -dx * scale;
  const forward = dy * scale * (ground ? 1 : (y - fy) / distance);
  const up = ground ? 0 : dy * scale * horizontal / distance;
  return translate(pose, right * cos + forward * sin, up, right * sin - forward * cos, minY);
}

function dolly(pose, factor, minY) {
  const [x, y, z, fx, fy, fz, roll] = pose;
  const targetY = Math.max(fy, minY);
  const dx = x - fx, dy = Math.max(y, minY) - targetY, dz = z - fz;
  const distance = Math.hypot(dx, dy, dz);
  if (!distance) return [x, targetY, z + 1, fx, targetY, fz, roll];
  // Limit travel along the ray so a low camera never slides off-axis.
  const limit = dy < 0 ? (targetY - minY) / -dy : Infinity;
  const scale = Math.min(limit, clamp(distance * factor, 1, 1e6) / distance);
  return [fx + dx * scale, Math.max(minY, targetY + dy * scale), fz + dz * scale, fx, targetY, fz, roll];
}

function fly(pose, keys, step, minY) {
  const down = (...codes) => Number(codes.some(code => keys.has(code)));
  const forward = down('KeyW', 'ArrowUp') - down('KeyS', 'ArrowDown');
  const right = down('KeyD', 'ArrowRight') - down('KeyA', 'ArrowLeft');
  const up = down('Space', 'KeyE') - down('ShiftLeft', 'ShiftRight', 'KeyQ');
  const yaw = heading(pose);
  const [x, y, z, fx, fy, fz] = pose;
  const length = Math.hypot(fx - x, fy - y, fz - z);
  const scale = step / Math.max(1, Math.hypot(forward, right, up));
  return translate(pose,
    (right * Math.cos(yaw) + forward * (length ? (fx - x) / length : 0)) * scale,
    (up + forward * (length ? (fy - y) / length : 0)) * scale,
    (right * Math.sin(yaw) + forward * (length ? (fz - z) / length : -1)) * scale,
    minY,
  );
}

// Keep the view outside the replay trail. A seek can replace every saved
// byte without resampling Lakitu or moving the camera within an area.
export function createVisualControls(player, saved) {
  const { canvas, engine } = player;
  function readState(state) {
    if (zoneKey(state)) return state;
    if (zoneKey(player.state)) return player.state;
    return engine.get_game_state?.();
  }
  const minY = () => engine.vis_get_min_y?.() ?? -11000;
  function marioPose(yaw) {
    const pos = readState()?.pos;
    const mario = pos ? { x: pos[0] ?? pos.x, y: pos[1] ?? pos.y, z: pos[2] ?? pos.z }
      : readMarioPos(engine);
    if (!mario) return null;
    const { x, y, z } = mario;
    if (![x, y, z, yaw].every(Number.isFinite)) return null;
    return [x - 560 * Math.sin(yaw), y + 260, z + 560 * Math.cos(yaw), x, y + 76, z, 0];
  }

  function lakituPose() {
    const camera = Array.from(engine.vis_get_lakitu_camera());
    const [x, y, z, fx, fy, fz] = camera;
    // A paused load can precede the first camera update.
    if (!camera.every(Number.isFinite) || !Math.hypot(x - fx, y - fy, z - fz)) {
      return marioPose(0) ?? camera;
    }
    return camera;
  }
  const locked = () => document.pointerLockElement === canvas;
  const zonePoses = { ...saved?.zonePoses };
  let trails = createTrails(saved?.zoneTrails);
  let trailDirty = false;
  let trailFrame = null;
  const initialState = readState();
  let zone = zoneKey(initialState);
  let pose = zonePoses[zone] ?? null;
  // Older snapshots and players without area information have a single pose.
  if (!saved?.zonePoses || (!zone && !saved.zone)) pose = saved?.pose ?? null;
  let settings = {
    collision: false, flags: 15, opacity: 1, hitboxes: false, infiniteDraw: true, trail: false,
    speed: 1, scheme: 'fly', sensitivity: 0.9,
    ...saved?.settings, freecam: !!pose,
  };
  const pointers = new Map();
  let pinch = null;
  let wantsLock = false;
  let animation = 0;
  let refresh = 0;
  let lastTime = null;
  const keys = new Set();
  const listeners = new Set();

  function update(changes) {
    settings = { ...settings, ...changes };
    for (const listener of listeners) listener();
  }

  function redraw(capture = true) {
    if (!engine.vis_rerender || player.dead || player.quiet || player.exporting || player.seeking) return;
    engine.vis_rerender();
    if (player.frozen) player.frozen.hidden = true;
    // The player's resize fallback needs only the last still frame. Avoid
    // copying the WebGL canvas to a 2D canvas on every mouse or key event.
    if (capture) player.capture();
  }

  function applyOptions(changes) {
    update(changes);
    engine.vis_set_options(Number(settings.collision), settings.flags, settings.hitboxes);
    redraw();
  }

  function applyCamera() {
    engine.vis_set_freecam?.(!!pose, ...(pose || [0, 0, 0, 0, 0, 0, 0]));
  }

  function renderCamera() {
    applyCamera();
    redraw(!pointers.size && !(wantsLock && locked()) && !keys.size);
  }

  function frame(time) {
    animation = 0;
    if (!pose || player.dead) return;
    if (keys.size) {
      const seconds = lastTime == null ? 1 / 60 : clamp((time - lastTime) / 1000, 0, 0.05);
      pose = fly(pose, keys, 1000 * settings.speed * seconds, settings.scheme === 'orbit' ? minY() : undefined);
      lastTime = time;
      requestFrame();
    } else {
      lastTime = null;
    }
    renderCamera();
  }

  function requestFrame() {
    if (!animation) animation = requestAnimationFrame(frame);
  }

  function keydown(event) {
    if (event.code === 'Escape' || event.key === 'Escape') {
      releaseLock();
      return;
    }
    if (!FLY_KEYS.has(event.code) || event.altKey || event.ctrlKey || event.metaKey || editing(event.target)) return;
    // Capture before Viewer handles Space and the arrows as playback keys.
    event.preventDefault();
    event.stopPropagation();
    keys.add(event.code);
    requestFrame();
  }

  function keyup(event) {
    keys.delete(event.code);
  }

  function clearPointers() {
    for (const id of pointers.keys()) {
      if (canvas.hasPointerCapture?.(id)) canvas.releasePointerCapture(id);
    }
    pointers.clear();
    pinch = null;
  }

  function releaseLock() {
    if (wantsLock && locked()) requestFrame();
    wantsLock = false;
    if (locked()) document.exitPointerLock?.();
  }

  function lockChanged() {
    if (locked()) {
      // Permission may arrive after a zone or scheme change.
      if (!wantsLock) releaseLock();
      else clearPointers();
    } else if (wantsLock) {
      wantsLock = false;
      requestFrame();
    }
  }

  function requestLock() {
    if (!canvas.requestPointerLock) return;
    wantsLock = true;
    try {
      // Track a drag until the lock is confirmed. Both the legacy void API
      // and the promise API can deny the request without breaking that drag.
      canvas.requestPointerLock?.()?.then(() => {
        if (!wantsLock) releaseLock();
      }, () => { wantsLock = false; });
    } catch {
      wantsLock = false;
    }
  }

  function mouseLook({ movementX = 0, movementY = 0 }) {
    if (!locked() || !wantsLock || (!movementX && !movementY)) return;
    const radians = LOCK_RADIANS * settings.sensitivity;
    pose = rotate(pose, movementX * radians, movementY * radians);
    requestFrame();
  }

  function touchPair() {
    const [a, b] = pointers.values();
    return {
      x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
      span: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    };
  }

  function pointerDown(event) {
    const { button, pointerId, pointerType } = event;
    if (locked()) {
      event.preventDefault();
      if (button === 0 || button === 2) releaseLock();
      return;
    }
    const orbit = settings.scheme === 'orbit';
    const touch = pointerType === 'touch';
    if (button !== 0 && !(orbit && (button === 1 || button === 2))) return;
    if (pointers.size && !(orbit && touch && pointers.size === 1 && pointers.values().next().value.touch)) return;
    event.preventDefault();
    // preventDefault also prevents the usual focus transfer from the slider
    // or frame input. Return the movement keys to the canvas on a press.
    if (editing(document.activeElement)) document.activeElement.blur();
    canvas.setPointerCapture?.(pointerId);
    pointers.set(pointerId, { button, touch, x: event.clientX, y: event.clientY });
    if (pointers.size === 2) pinch = { ...touchPair(), pose };
    if (!orbit && (!pointerType || pointerType === 'mouse')) requestLock();
  }

  function pointerMove(event) {
    const pointer = pointers.get(event.pointerId);
    if (!pointer || locked()) return;
    const dx = event.clientX - pointer.x, dy = event.clientY - pointer.y;
    if (!dx && !dy) return;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    const rect = canvas.getBoundingClientRect();
    if (settings.scheme === 'fly') {
      const radians = settings.sensitivity * Math.PI / Math.max(1, rect.width);
      pose = rotate(pose, dx * radians, dy * radians);
    } else {
      const height = rect.height || rect.width * 0.75 || 1;
      const floor = minY();
      if (pinch) {
        // Both fingers report separately. Measure from the start of the
        // gesture so a symmetric pinch cannot accumulate a sideways drift.
        const pair = touchPair();
        const moved = pan(pinch.pose, pair.x - pinch.x, pair.y - pinch.y, height, false, floor);
        pose = dolly(moved, pinch.span / pair.span, floor);
      } else if (pointer.touch || pointer.button === 2) {
        const radians = settings.sensitivity * 2 * Math.PI / height;
        pose = rotate(pose, dx * radians, dy * radians, floor);
      } else {
        pose = pan(pose, dx, dy, height, pointer.button === 1, floor);
      }
    }
    requestFrame();
  }

  function pointerUp(event) {
    if (!pointers.delete(event.pointerId)) return;
    pinch = null;
    requestFrame();
  }

  function wheel(event) {
    if (event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 800 : 1);
    if (settings.scheme === 'orbit') {
      pose = dolly(pose, Math.pow(0.95, -pixels / 100), minY());
      requestFrame();
    } else {
      update({ speed: clamp(settings.speed * Math.pow(2, -pixels / 400), 0.0625, 32) });
    }
  }

  function stop() {
    keys.clear();
    lastTime = null;
    clearPointers();
    releaseLock();
    cancelAnimationFrame(animation);
    animation = 0;
  }

  let input;
  function bindInput() {
    input?.abort();
    stop();
    canvas.classList.toggle('freecam', !!pose);
    if (!pose) return;
    input = new AbortController();
    const { signal } = input;
    window.addEventListener('keydown', keydown, { capture: true, signal });
    window.addEventListener('keyup', keyup, { capture: true, signal });
    window.addEventListener('blur', stop, { signal });
    document.addEventListener('visibilitychange', stop, { signal });
    document.addEventListener('mousemove', mouseLook, { capture: true, signal });
    canvas.addEventListener('pointerdown', pointerDown, { signal });
    canvas.addEventListener('pointermove', pointerMove, { signal });
    canvas.addEventListener('pointerup', pointerUp, { signal });
    canvas.addEventListener('pointercancel', pointerUp, { signal });
    canvas.addEventListener('lostpointercapture', pointerUp, { signal });
    canvas.addEventListener('contextmenu', event => event.preventDefault(), { signal });
    canvas.addEventListener('mousedown', event => {
      if (event.button === 1) event.preventDefault();
    }, { signal });
    canvas.addEventListener('wheel', wheel, { passive: false, signal });
  }

  function setCamera(next) {
    const toggled = !!pose !== !!next;
    pose = next;
    if (toggled) {
      bindInput();
      update({ freecam: !!pose });
    }
    renderCamera();
  }

  function rememberZone() {
    if (!zone) return;
    if (pose) zonePoses[zone] = pose;
    else delete zonePoses[zone];
  }

  // Several advances can share a single displayed frame. Record even with
  // the toggle off, but skip speculative prewarming and video export.
  function sampleTrail(state, checkpoint = false) {
    if (player.dead || player.exporting || (player.quiet && !player.seeking)) return null;
    const current = readState(state);
    const key = zoneKey(current);
    if (key && trails.record(key, player.frame, current, checkpoint)) trailDirty = true;
    return key;
  }

  function applyTrail() {
    engine.vis_set_trail?.(settings.trail, ...trails.pack(zone, player.frame));
    trailFrame = player.frame;
    trailDirty = false;
  }

  function syncZone(state, forceTrail = false) {
    const next = sampleTrail(state);
    // Wait for a visible landing before switching cameras or uploading points.
    if (!next || player.quiet || player.seeking) return false;
    const changed = zone !== next;
    if (changed) {
      rememberZone();
      zone = next;
    }
    const drawTrail = forceTrail || (settings.trail && (changed || trailDirty || trailFrame !== player.frame));
    const restored = zonePoses[zone] ?? null;
    const changeCamera = changed && (pose || restored);
    if (!drawTrail && !changeCamera) return false;
    // The trail and camera share one redraw, including exact checkpoint hits.
    cancelAnimationFrame(refresh);
    refresh = 0;
    if (drawTrail) applyTrail();
    if (changeCamera) {
      if (pose && restored) stop();
      setCamera(restored);
    } else {
      // Player.tick already captures the canvas during normal playback.
      redraw(!player.playing);
    }
    return true;
  }

  // A restore can land exactly on a checkpoint (including a .st at frame
  // zero). Wait for the seek to settle and skip if a real step already drew.
  function queueRefresh() {
    const at = player.frame;
    cancelAnimationFrame(refresh);
    refresh = requestAnimationFrame(() => {
      refresh = 0;
      if (player.frame === at && !syncZone()) redraw();
    });
  }

  function refreshStill() {
    // A seek may step away from a loaded checkpoint before the next paint.
    sampleTrail(player.state, true);
    trailDirty = true;
    // A raw checkpoint or the portable loader's boot reset can overwrite
    // native options without a zone change or a React settings update.
    engine.vis_set_options?.(Number(settings.collision), settings.flags, settings.hitboxes);
    applyCamera();
    engine.vis_set_opacity?.(settings.opacity);
    engine.vis_set_infinite_draw?.(settings.infiniteDraw);
    queueRefresh();
  }

  // Unlike a seek, a replacement replay origin invalidates the old samples
  // and camera anchor even if the level, area and frame all stayed the same.
  function onStateLoaded() {
    zone = zoneKey(readState());
    for (const key of Object.keys(zonePoses)) delete zonePoses[key];
    trails = createTrails();
    if (pose) {
      stop();
      pose = marioPose(heading(pose)) ?? lakituPose();
      rememberZone();
    }
    refreshStill();
  }

  window.addEventListener('resize', queueRefresh);
  document.addEventListener('pointerlockchange', lockChanged);
  sampleTrail(initialState);
  // The native renderer starts with ordinary draw distance. Apply the
  // viewer default even on a fresh attach, before the first replay step.
  engine.vis_set_infinite_draw?.(settings.infiniteDraw);
  if (saved) {
    engine.vis_set_options?.(Number(settings.collision), settings.flags, settings.hitboxes);
    engine.vis_set_opacity?.(settings.opacity);
    if (settings.trail) applyTrail();
    if (pose) bindInput();
    applyCamera();
    queueRefresh();
  }

  return {
    available: !!(engine.vis_rerender && engine.vis_set_options && engine.vis_set_freecam && engine.vis_get_lakitu_camera),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSettings: () => settings,
    snapshot() {
      rememberZone();
      return { settings, zone, pose, zonePoses: { ...zonePoses }, zoneTrails: trails.snapshot() };
    },
    sampleTrail,
    syncZone,
    refreshStill,
    onStateLoaded,
    toggleInfiniteDraw() {
      const next = !settings.infiniteDraw;
      update({ infiniteDraw: next });
      engine.vis_set_infinite_draw?.(next);
      redraw();
    },
    toggleTrail() {
      update({ trail: !settings.trail });
      // A checkpoint may already be loaded before its view is emitted.
      if (!syncZone(player.state, true)) {
        applyTrail();
        redraw();
      }
    },
    clearTrail() {
      trails.clear(zone, player.frame);
      applyTrail();
      redraw();
    },
    toggleCollision() {
      const collision = !settings.collision;
      applyOptions({ collision, hitboxes: collision || settings.hitboxes });
    },
    setOpacity(value) {
      const opacity = clamp(value, 0, 1);
      if (!Number.isFinite(opacity) || opacity === settings.opacity) return;
      update({ opacity });
      engine.vis_set_opacity?.(opacity);
      // Coalesce slider input at display rate, even when playback is paused.
      queueRefresh();
    },
    setSensitivity(value) {
      const sensitivity = clamp(value, 0.2, 3);
      if (!Number.isFinite(sensitivity) || sensitivity === settings.sensitivity) return;
      update({ sensitivity });
    },
    toggleFlag: bit => applyOptions({ flags: settings.flags ^ bit }),
    toggleHitboxes: () => applyOptions({ hitboxes: !settings.hitboxes }),
    toggleFreecam() {
      setCamera(pose ? null : lakituPose());
      rememberZone();
    },
    setScheme(scheme) {
      if (scheme === settings.scheme || !['fly', 'orbit'].includes(scheme)) return;
      stop();
      update({ scheme });
      if (pose) renderCamera();
    },
    snapLakitu: () => setCamera(lakituPose()),
    snapMario() {
      if (pose) setCamera(marioPose(heading(pose)) ?? pose);
    },
    dispose() {
      input?.abort();
      stop();
      window.removeEventListener('resize', queueRefresh);
      document.removeEventListener('pointerlockchange', lockChanged);
      canvas.classList.toggle('freecam', false);
      cancelAnimationFrame(refresh);
      listeners.clear();
    },
  };
}
