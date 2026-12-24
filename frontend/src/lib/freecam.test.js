import test from 'node:test';
import assert from 'node:assert/strict';
import { createVisualControls } from './freecam.js';
import { VISUAL_LAYOUT } from './objectData.js';

function send(target, type, data = {}) {
  const event = Object.assign(new Event(type, { cancelable: true }), data);
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `expected ${expected}, got ${actual}`);
}

function distance([x, y, z, fx, fy, fz]) {
  return Math.hypot(x - fx, y - fy, z - fz);
}

function pointer(button = 0, pointerId = 1, pointerType = 'mouse') {
  return { button, pointerId, pointerType, clientX: 100, clientY: 100 };
}

function drag(canvas, button, dx, dy, type = 'mouse') {
  const start = pointer(button, 1, type);
  assert.ok(send(canvas, 'pointerdown', start));
  send(canvas, 'pointermove', { ...start, clientX: 100 + dx, clientY: 100 + dy });
  send(canvas, 'pointerup', start);
}

function mockPointerLock(canvas) {
  const calls = { requests: 0, exits: 0 };
  canvas.requestPointerLock = () => {
    calls.requests++;
    document.pointerLockElement = canvas;
    send(document, 'pointerlockchange');
  };
  document.exitPointerLock = () => {
    calls.exits++;
    document.pointerLockElement = null;
    send(document, 'pointerlockchange');
  };
  return calls;
}

function setup(t) {
  const sessions = [];
  t.after(() => sessions.forEach(controls => controls.dispose()));
  let id = 0;
  const queue = new Map();
  const globals = {
    window: new EventTarget(),
    document: new EventTarget(),
    requestAnimationFrame: fn => { queue.set(++id, fn); return id; },
    cancelAnimationFrame: index => queue.delete(index),
  };
  for (const [name, value] of Object.entries(globals)) {
    const original = globalThis[name];
    globalThis[name] = value;
    t.after(() => { globalThis[name] = original; });
  }
  function tick(time = 0) {
    const pending = [...queue.values()];
    queue.clear();
    for (const cb of pending) cb(time);
  }
  const captured = new Set();
  const canvas = Object.assign(new EventTarget(), {
    classList: { toggle() {} },
    setPointerCapture: id => captured.add(id),
    hasPointerCapture: id => captured.has(id),
    releasePointerCapture: id => captured.delete(id),
    getBoundingClientRect: () => ({ width: 640, height: 480 }),
  });
  const lakitu = [10, 20, 30, 10, 20, -570, 0];
  const options = [];
  const cameras = [];
  const opacities = [];
  const drawDistances = [];
  const trails = [];
  const player = {
    canvas, frame: 84, captures: 0, draws: 0, frozen: { hidden: false },
    state: { levelNum: 6, areaIndex: 1 },
    capture() { this.captures++; },
    engine: {
      vis_get_lakitu_camera: () => lakitu.slice(),
      vis_set_freecam: (...args) => cameras.push(args),
      vis_set_options: (...args) => options.push(args),
      vis_set_opacity: alpha => opacities.push(alpha),
      vis_set_infinite_draw: enabled => drawDistances.push(enabled),
      vis_set_trail: (enabled, points, currentIdx) => trails.push({ enabled, points, currentIdx }),
      vis_get_min_y: () => -8191,
      vis_rerender: () => player.draws++,
      get_version: () => 'jp',
    },
  };
  const session = saved => {
    const controls = createVisualControls(player, saved);
    sessions.push(controls);
    return controls;
  };
  return { controls: session(), session, player, canvas, lakitu, tick, options, cameras, opacities, drawDistances, trails };
}

test('native toggles redraw the frozen frame and hitboxes work independently', t => {
  const { controls, options, player } = setup(t);
  assert.equal(player.draws, 0);
  controls.toggleCollision();
  assert.deepEqual(options.at(-1), [1, 15, true]);
  for (const bit of [1, 2, 4, 8]) controls.toggleFlag(bit);
  assert.deepEqual(options.at(-1), [1, 0, true]);
  controls.toggleHitboxes();
  controls.toggleCollision();
  assert.deepEqual(options.at(-1), [0, 0, false]);
  controls.toggleHitboxes();
  assert.deepEqual(options.at(-1), [0, 0, true]);
  assert.equal(player.frame, 84);
  assert.equal(player.frozen.hidden, true);
  assert.equal(player.draws, options.length);
  assert.equal(player.captures, player.draws);
});

test('Inf Draw starts on in WASM and toggles off and on immediately during Freecam', t => {
  const { controls, player, drawDistances, cameras, session, tick } = setup(t);
  player.playing = false;
  assert.equal(controls.getSettings().infiniteDraw, true);
  assert.deepEqual(drawDistances, [true]);
  controls.toggleFreecam();
  const pose = controls.snapshot().pose;
  const before = player.draws;
  player.frozen.hidden = false;
  controls.toggleInfiniteDraw();
  assert.deepEqual(drawDistances, [true, false]);
  assert.equal(controls.getSettings().infiniteDraw, false);
  assert.equal(player.draws, before + 1);
  assert.equal(player.captures, player.draws);
  assert.equal(player.frozen.hidden, true);
  assert.equal(player.frame, 84);
  assert.equal(cameras.length, 1);
  const saved = structuredClone(controls.snapshot());
  assert.equal(saved.settings.infiniteDraw, false);
  assert.equal(saved.settings.freecam, true);
  controls.dispose();

  const restored = session(saved);
  tick();
  assert.deepEqual(drawDistances, [true, false, false]);
  assert.equal(restored.getSettings().infiniteDraw, false);
  assert.equal(player.draws, before + 2);
  restored.toggleInfiniteDraw();
  assert.deepEqual(drawDistances, [true, false, false, true]);
  assert.equal(restored.snapshot().settings.infiniteDraw, true);
  assert.deepEqual(restored.snapshot().pose, pose);
  assert.equal(player.draws, before + 3);
  assert.equal(player.playing, false);
  restored.toggleFreecam();
  assert.equal(restored.getSettings().infiniteDraw, true);
  assert.deepEqual(drawDistances, [true, false, false, true]);
});

function mario(x, levelNum = 6, areaIndex = 1) {
  return { levelNum, areaIndex, pos: [x, -20, 30], vel: [-3, 700, 4] };
}

test('Trail packs horizontal speed and preserves visited future points across -1f', t => {
  const { controls, player, trails } = setup(t);
  player.playing = false;
  assert.equal(controls.getSettings().trail, false);
  const visit = frame => {
    player.frame = frame;
    player.state = mario(frame);
    controls.syncZone(player.state);
  };
  visit(9);
  visit(10);
  assert.equal(trails.length, 0);
  assert.equal(player.draws, 0);
  controls.toggleTrail();
  assert.equal(player.draws, 1);
  assert.deepEqual(trails.at(-1), {
    enabled: true, points: new Float32Array([9, -20, 30, 5, 10, -20, 30, 5]), currentIdx: 1,
  });
  visit(11);
  const future = new Float32Array([9, -20, 30, 5, 10, -20, 30, 5, 11, -20, 30, 5]);
  assert.deepEqual(trails.at(-1), { enabled: true, points: future, currentIdx: 2 });
  visit(10);
  assert.deepEqual(trails.at(-1), { enabled: true, points: future, currentIdx: 1 });
  assert.equal(player.draws, 3);
  assert.equal(player.captures, 3);
  // A new state at the same frame replaces exactly one sample.
  player.state = { ...mario(10.25), vel: [12, 99, -5] };
  controls.syncZone();
  future.set([10.25, -20, 30, 13], 4);
  assert.deepEqual(trails.at(-1), { enabled: true, points: future, currentIdx: 1 });
  controls.toggleTrail();
  assert.deepEqual(trails.at(-1), { enabled: false, points: future, currentIdx: 1 });
  assert.equal(player.draws, 5);
  visit(8);
  assert.equal(player.draws, 5);
  controls.toggleTrail();
  assert.deepEqual(trails.at(-1), {
    enabled: true, points: new Float32Array([8, -20, 30, 5, ...future]), currentIdx: 0,
  });
});

test('Trail switches by level and area, and Clear removes only the current zone', t => {
  const { controls, player, trails, tick } = setup(t);
  const visit = (frame, state) => {
    player.frame = frame;
    player.state = state;
    controls.syncZone();
  };
  visit(1, mario(1));
  controls.toggleTrail();
  visit(2, mario(2));
  visit(3, mario(3, 6, 2));
  assert.deepEqual(trails.at(-1).points, new Float32Array([3, -20, 30, 5]));
  visit(4, mario(4, 6, 2));
  visit(5, mario(5, 19, 2));
  assert.deepEqual(trails.at(-1).points, new Float32Array([5, -20, 30, 5]));
  visit(3, mario(3, 6, 2));
  assert.deepEqual(trails.at(-1), {
    enabled: true, points: new Float32Array([3, -20, 30, 5, 4, -20, 30, 5]), currentIdx: 0,
  });
  const before = player.draws;
  controls.clearTrail();
  assert.deepEqual(trails.at(-1), { enabled: true, points: new Float32Array(), currentIdx: 0 });
  assert.equal(player.draws, before + 1);
  assert.equal(controls.getSettings().trail, true);
  controls.syncZone();
  send(window, 'resize');
  tick();
  assert.equal(trails.at(-1).points.length, 0);
  visit(6, mario(6, 6, 2));
  assert.deepEqual(trails.at(-1).points, new Float32Array([6, -20, 30, 5]));
  visit(7, mario(7, 19, 2));
  assert.deepEqual(trails.at(-1).points, new Float32Array([5, -20, 30, 5, 7, -20, 30, 5]));
  visit(1, mario(1));
  assert.deepEqual(trails.at(-1), {
    enabled: true, points: new Float32Array([1, -20, 30, 5, 2, -20, 30, 5]), currentIdx: 0,
  });
});

test('Trail keeps the nearest 4096 samples when moving forward, backward and into a gap', t => {
  const { controls, player, trails } = setup(t);
  for (let f = 0; f < 4104; f++) {
    player.frame = f * 2;
    player.state = mario(player.frame);
    controls.sampleTrail();
  }
  controls.toggleTrail();
  const last = trails.at(-1);
  assert.equal(last.points.length, 4096 * 4);
  assert.equal(last.currentIdx, 4095);
  for (let i = 0; i < 4096; i++) assert.equal(last.points[i * 4], (i + 8) * 2);

  player.frame = 15;
  player.state = mario(15);
  controls.syncZone();
  const first = trails.at(-1);
  assert.equal(first.points.length, 4096 * 4);
  assert.equal(first.currentIdx, 0);
  assert.equal(first.points[0], 15);
  assert.equal(first.points[4], 16);
  assert.equal(first.points.at(-4), 8204);

  player.frame = 8001;
  player.state = mario(8001);
  controls.syncZone();
  const middle = trails.at(-1);
  assert.equal(middle.points.length, 4096 * 4);
  assert.equal(middle.points[0], 16);
  assert.equal(middle.points.at(-4), 8204);
  assert.equal(middle.points[(middle.currentIdx - 1) * 4], 8000);
  assert.equal(middle.points[middle.currentIdx * 4], 8001);
  assert.equal(middle.points[(middle.currentIdx + 1) * 4], 8002);
});

test('batched advances and muted seek steps record every frame without rendering intermediates', t => {
  const { controls, player, trails, tick } = setup(t);
  player.state = mario(84);
  controls.toggleTrail();
  for (let frame = 85; frame <= 87; frame++) {
    player.frame = frame;
    player.state = mario(frame);
    controls.sampleTrail();
  }
  assert.equal(trails.length, 1);
  controls.syncZone();
  assert.equal(trails.length, 2);
  assert.equal(trails.at(-1).currentIdx, 3);

  // Loading a checkpoint calls refreshStill immediately. The player can
  // advance again before its animation callback or the next emitted view.
  player.frame = 80;
  player.state = mario(80);
  controls.refreshStill();
  player.seeking = true;
  player.quiet = true;
  for (let frame = 81; frame <= 86; frame++) {
    player.frame = frame;
    player.state = mario(frame);
    controls.sampleTrail();
  }
  tick();
  assert.equal(player.draws, 2);
  assert.equal(trails.length, 2);
  player.quiet = false;
  player.seeking = false;
  controls.syncZone();
  assert.equal(player.draws, 3);
  assert.equal(trails.at(-1).currentIdx, 6);
  assert.deepEqual(trails.at(-1).points.filter((_, i) => i % 4 === 0), new Float32Array([80, 81, 82, 83, 84, 85, 86, 87]));

  // An exact checkpoint hit can replace the state without moving the playhead.
  player.state = mario(-86);
  controls.refreshStill();
  tick();
  assert.equal(trails.at(-1).points[6 * 4], -86);
  assert.equal(trails.at(-1).points[7 * 4], 87);
  assert.equal(player.draws, 4);
  controls.syncZone();
  assert.equal(player.draws, 4);
});

test('Trail reads engine state when needed and ignores prewarm, export and dead players', t => {
  const { controls, player, trails } = setup(t);
  player.state = null;
  let state = mario(84);
  player.engine.get_game_state = () => state;
  controls.toggleTrail();
  for (const flag of ['quiet', 'exporting', 'dead']) {
    player[flag] = true;
    player.frame++;
    state = mario(player.frame);
    controls.sampleTrail();
    controls.syncZone(state);
    player[flag] = false;
  }
  assert.equal(trails.length, 1);
  player.frame = 90;
  state = { ...mario(90), pos: new Float32Array([90, 20, -30]), vel: new Float32Array([5, -800, -12]) };
  controls.syncZone();
  assert.deepEqual(trails.at(-1), {
    enabled: true, points: new Float32Array([84, -20, 30, 5, 90, 20, -30, 13]), currentIdx: 1,
  });
});

test('a same-replay reload restores Trail and the future preview at the landing frame', t => {
  const { controls, player, trails, session, tick } = setup(t);
  player.state = mario(84);
  controls.toggleTrail();
  player.frame++;
  player.state = mario(85);
  controls.syncZone();
  const saved = controls.snapshot();
  controls.clearTrail();
  controls.dispose();

  player.frame--;
  player.state = mario(84);
  const pending = structuredClone(saved);
  const restored = session(pending);
  tick();
  assert.equal(restored.getSettings().trail, true);
  assert.deepEqual(trails.at(-1), {
    enabled: true, points: new Float32Array([84, -20, 30, 5, 85, -20, 30, 5]), currentIdx: 0,
  });
  restored.clearTrail();
  assert.deepEqual(pending, saved);
});

test('a replacement at frame zero restores overlays and reanchors active freecam, even in the same area', t => {
  const { controls, player, tick, options, cameras, trails } = setup(t);
  player.frame = 0;
  player.state = mario(1);
  controls.toggleFreecam();
  controls.toggleCollision();
  controls.toggleFlag(4);
  controls.toggleTrail();
  for (const x of [5632, -2000]) {
    const draws = player.draws;
    player.state = mario(x, 27);
    controls.refreshStill();
    controls.onStateLoaded();
    controls.syncZone();
    tick();
    assert.equal(player.draws, draws + 1);
    assert.deepEqual(options.at(-1), [1, 11, true]);
    assert.equal(cameras.at(-1)[0], true);
    assert.deepEqual(cameras.at(-1).slice(4), [x, 56, 30, 0]);
    assert.deepEqual(trails.at(-1).points, new Float32Array([x, -20, 30, 5]));
    assert.deepEqual(Object.keys(controls.snapshot().zoneTrails), ['27:1']);
  }
});

test('an uninitialized Lakitu camera frames the loaded Mario position', t => {
  const { controls, player, lakitu } = setup(t);
  player.state = mario(5632, 27);
  lakitu.fill(0);
  controls.toggleFreecam();
  assert.deepEqual(controls.snapshot().pose, [5632, 240, 590, 5632, 56, 30, 0]);
});

test('a checkpoint updates camera, Inf Draw and Trail together with a single paused redraw', t => {
  const { controls, player, trails, drawDistances, cameras, tick } = setup(t);
  player.state = mario(84);
  controls.toggleFreecam();
  controls.toggleTrail();
  controls.toggleInfiniteDraw();
  const before = player.draws;

  player.frame = 120;
  player.state = mario(120, 19);
  controls.refreshStill();
  controls.syncZone();
  tick();
  assert.equal(player.draws, before + 1);
  assert.equal(cameras.at(-1)[0], false);
  assert.deepEqual(drawDistances, [true, false, false]);
  assert.deepEqual(trails.at(-1), { enabled: true, points: new Float32Array([120, -20, 30, 5]), currentIdx: 0 });

  // Reloading the same checkpoint can replace native buffers too.
  const uploads = trails.length;
  controls.refreshStill();
  tick();
  assert.equal(trails.length, uploads + 1);
  assert.deepEqual(trails.at(-1), trails.at(-2));
  assert.equal(player.draws, before + 2);
});

test('Trail uses an unannounced checkpoint zone and samples a fresh load after Clear', t => {
  const { controls, player, trails, tick } = setup(t);
  player.state = mario(84);
  controls.syncZone();
  player.state = mario(180, 19, 2);
  player.frame = 180;
  controls.refreshStill();
  controls.toggleTrail();
  tick();
  assert.equal(player.draws, 1);
  assert.deepEqual(trails.at(-1).points, new Float32Array([180, -20, 30, 5]));
  controls.clearTrail();
  assert.equal(trails.at(-1).points.length, 0);
  player.state = { ...mario(180, 19, 2), pos: { x: -10, y: 0, z: 45 } };
  controls.refreshStill();
  tick();
  assert.deepEqual(trails.at(-1).points, new Float32Array([-10, 0, 45, 5]));
  player.frame = 85;
  player.state = mario(85);
  controls.syncZone();
  assert.deepEqual(trails.at(-1).points, new Float32Array([84, -20, 30, 5, 85, -20, 30, 5]));
});

test('engines without the new visual methods can toggle, redraw, clear and restore', t => {
  const { controls, player, session, tick } = setup(t);
  delete player.engine.vis_set_infinite_draw;
  delete player.engine.vis_set_trail;
  player.state = mario(84);
  controls.toggleInfiniteDraw();
  controls.toggleTrail();
  controls.clearTrail();
  assert.equal(player.draws, 3);
  const saved = controls.snapshot();
  controls.dispose();
  const restored = session(saved);
  tick();
  assert.equal(restored.getSettings().infiniteDraw, false);
  assert.equal(restored.getSettings().trail, true);
  assert.equal(player.draws, 4);
  restored.toggleTrail();
  restored.toggleInfiniteDraw();
  assert.equal(player.draws, 6);
});

test('drag, wheel and held keys share animation frames without advancing the replay', t => {
  const { controls, canvas, lakitu, cameras, tick, player } = setup(t);
  assert.equal(send(window, 'keydown', { code: 'Space' }), false);
  controls.toggleFreecam();
  assert.deepEqual(cameras.at(-1), [true, ...lakitu]);
  const event = { pointerId: 7, button: 0, clientX: 100, clientY: 100, pointerType: 'touch' };
  assert.ok(send(canvas, 'pointerdown', event));
  send(canvas, 'pointermove', { ...event, clientX: 180 });
  send(canvas, 'pointermove', { ...event, clientX: 260 });
  tick();
  assert.equal(cameras.length, 2);
  assert.ok(cameras.at(-1)[4] > lakitu[0]);
  send(canvas, 'pointerup', event);
  const turned = controls.snapshot().pose;
  assert.ok(send(canvas, 'wheel', { deltaY: -400 }));
  assert.equal(controls.getSettings().speed, 2);
  assert.deepEqual(controls.snapshot().pose, turned);
  assert.ok(send(window, 'keydown', { code: 'ArrowRight' }));
  tick(100);
  tick(116);
  send(window, 'keyup', { code: 'ArrowRight' });
  tick(133);
  const moved = controls.snapshot().pose;
  assert.ok(moved[0] > turned[0]);
  assert.ok(moved[2] > turned[2]);
  assert.equal(player.frame, 84);
  for (const [code, sign] of [['Space', 1], ['KeyE', 1], ['ShiftLeft', -1], ['KeyQ', -1]]) {
    const y = controls.snapshot().pose[1];
    assert.ok(send(window, 'keydown', { code }));
    tick(150);
    send(window, 'blur');
    assert.equal(Math.sign(controls.snapshot().pose[1] - y), sign);
  }
  controls.toggleFreecam();
  assert.equal(cameras.at(-1)[0], false);
  assert.equal(send(window, 'keydown', { code: 'ArrowRight' }), false);
  assert.equal(send(canvas, 'wheel', { deltaY: 20 }), false);
});

test('checkpoint loads, playback, resize and fallback reload keep a fixed pose until an explicit snap', t => {
  const { player, controls, tick, lakitu, cameras, session } = setup(t);
  controls.toggleFreecam();
  const before = controls.snapshot();
  lakitu[0] = 5000;
  for (const frame of [83, 84, 680, 0]) {
    player.frame = frame;
    controls.refreshStill();
    tick();
    assert.deepEqual(controls.snapshot(), before);
  }
  player.playing = true;
  send(window, 'resize');
  player.frame++;
  tick();
  player.playing = false;
  assert.equal(cameras.length, 5);
  for (const camera of cameras) assert.deepEqual(camera, [true, ...before.pose]);
  controls.dispose();
  const restored = session(structuredClone(before));
  tick();
  assert.deepEqual(restored.snapshot(), before);
  restored.snapLakitu();
  assert.deepEqual(cameras.at(-1), [true, ...lakitu]);

  const addr = VISUAL_LAYOUT.jp.gMarioStates;
  const buffer = new ArrayBuffer(addr + 200);
  new Float32Array(buffer, addr + 0x3c, 3).set([-6100, -4200, 5883]);
  player.engine.memory = { buffer };
  restored.snapMario();
  assert.deepEqual(restored.snapshot().pose.slice(3), [-6100, -4124, 5883, 0]);
  assert.equal(player.frame, 1);
});

test('opacity updates WASM immediately, batches paused redraws and restores zero on reload', t => {
  const { controls, player, opacities, options, tick, session } = setup(t);
  assert.equal(controls.getSettings().opacity, 1);
  player.playing = false;
  controls.toggleCollision();
  const values = [];
  const unsubscribe = controls.subscribe(() => values.push(controls.getSettings().opacity));
  controls.setOpacity(0.73);
  controls.setOpacity(0.12);
  assert.deepEqual(values, [0.73, 0.12]);
  assert.deepEqual(opacities, values);
  assert.deepEqual(options, [[1, 15, true]]);
  tick();
  assert.equal(player.draws, 2);
  controls.setOpacity(2);
  controls.setOpacity(-1);
  controls.setOpacity(NaN);
  assert.deepEqual(opacities.slice(-2), [1, 0]);
  tick(1000 / 60);
  assert.equal(player.draws, 3);
  assert.equal(player.frame, 84);
  unsubscribe();
  const saved = controls.snapshot();
  controls.dispose();
  const restored = session(structuredClone(saved));
  tick();
  assert.equal(restored.getSettings().opacity, 0);
  assert.equal(restored.getSettings().collision, true);
  assert.deepEqual(opacities, [0.73, 0.12, 1, 0, 0]);
  assert.equal(player.draws, 4);
});

test('released slider values survive pending redraws, playback, ±1f, zone changes and reload', t => {
  const { controls, player, opacities, tick, session } = setup(t);
  controls.toggleCollision();
  controls.toggleFreecam();
  const updates = [];
  const unsubscribe = controls.subscribe(() => updates.push(controls.getSettings()));
  for (const percent of [85, 56, 37, 37]) controls.setOpacity(percent / 100);
  controls.setSensitivity(1.4);
  controls.setSensitivity(1.4);
  unsubscribe();
  assert.deepEqual(updates.map(s => [s.opacity, s.sensitivity]), [
    [0.85, 0.9], [0.56, 0.9], [0.37, 0.9], [0.37, 1.4],
  ]);
  assert.equal(controls.getSettings(), updates.at(-1));
  assert.deepEqual(opacities, [0.85, 0.56, 0.37]);

  function check(active) {
    const { opacity, sensitivity } = active.getSettings();
    assert.equal(opacity, 0.37);
    assert.equal(sensitivity, 1.4);
    assert.equal(opacities.at(-1), 0.37);
  }
  // A playback step can win the race with the coalesced slider redraw.
  for (const [frame, playing, areaIndex] of [
    [85, true, 1], [85, false, 1], [84, false, 1], [85, false, 1], [86, true, 2], [85, false, 1],
  ]) {
    player.playing = playing;
    const backward = frame < player.frame;
    player.frame = frame;
    player.state = mario(frame, 6, areaIndex);
    if (backward) {
      opacities.push(1); // simulate a checkpoint replacing the native setting
      controls.refreshStill();
    }
    controls.syncZone();
    tick();
    check(controls);
  }
  send(window, 'resize');
  tick();
  controls.toggleCollision();
  controls.toggleCollision();
  check(controls);
  const saved = structuredClone(controls.snapshot());
  controls.dispose();
  const restored = session(saved);
  tick();
  check(restored);
});

test('optional opacity support degrades to state updates and a redraw', t => {
  const { controls, player, tick, session } = setup(t);
  delete player.engine.vis_set_opacity;
  controls.toggleCollision();
  controls.setOpacity(0.45);
  tick();
  assert.equal(player.draws, 2);
  const saved = controls.snapshot();
  controls.dispose();
  assert.equal(session(saved).getSettings().opacity, 0.45);
});

test('the slider keeps its arrow keys until a canvas press returns focus to Freecam', t => {
  const { controls, canvas, lakitu, tick } = setup(t);
  controls.toggleCollision();
  controls.toggleFreecam();
  document.activeElement = { tagName: 'INPUT', blur() { document.activeElement = null; } };
  const arrow = Object.assign(new Event('keydown', { cancelable: true }), { code: 'ArrowUp' });
  Object.defineProperty(arrow, 'target', { value: document.activeElement });
  window.dispatchEvent(arrow);
  tick();
  assert.equal(arrow.defaultPrevented, false);
  assert.deepEqual(controls.snapshot().pose, lakitu);
  send(canvas, 'pointerdown', pointer());
  assert.equal(document.activeElement, null);
  assert.ok(send(window, 'keydown', { code: 'ArrowUp' }));
  tick();
  assert.ok(controls.snapshot().pose[2] < lakitu[2]);
});

test('new areas follow Lakitu, returning restores the exact pose, and explicit Off forgets it', t => {
  const { controls, canvas, cameras, player, tick, lakitu } = setup(t);
  const zoneA = player.state;
  const zoneB = { ...zoneA, areaIndex: 2 };
  assert.equal(controls.getSettings().freecam, false);
  assert.deepEqual(controls.snapshot().zonePoses, {});
  controls.toggleFreecam();
  drag(canvas, 0, 96, -20);
  tick();
  const poseA = controls.snapshot().pose;
  assert.notDeepEqual(poseA, lakitu);

  player.playing = true;
  player.state = zoneB;
  player.frame++;
  controls.syncZone();
  assert.equal(controls.getSettings().freecam, false);
  assert.equal(cameras.at(-1)[0], false);
  assert.deepEqual(controls.snapshot().zonePoses, { '6:1': poseA });
  assert.equal(send(canvas, 'contextmenu'), false);
  lakitu[0] = 8000;
  player.playing = false;
  player.frame--;
  player.state = zoneA;
  controls.syncZone();
  assert.equal(controls.getSettings().freecam, true);
  assert.deepEqual(cameras.at(-1), [true, ...poseA]);
  controls.toggleFreecam();
  assert.deepEqual(controls.snapshot().zonePoses, {});
  for (const state of [zoneB, zoneA]) {
    player.state = state;
    controls.syncZone();
    assert.equal(controls.getSettings().freecam, false);
    assert.equal(controls.snapshot().pose, null);
  }
  controls.toggleFreecam();
  assert.deepEqual(cameras.at(-1), [true, ...lakitu]);
});

test('same-area frame steps, seeks and hidden checkpoints leave pose, keys and lock alone', t => {
  const { controls, canvas, player, tick, lakitu, cameras } = setup(t);
  const locks = mockPointerLock(canvas);
  controls.toggleFreecam();
  send(canvas, 'pointerdown', pointer());
  send(document, 'mousemove', { movementX: 312, movementY: 10 });
  tick();
  const before = controls.snapshot();
  const count = cameras.length;
  lakitu[1] = -4500;
  for (const frame of [83, 84, 501, 502, 501, 0]) {
    player.frame = frame;
    player.playing = !player.playing;
    player.state = { levelNum: 6, areaIndex: 1 };
    controls.syncZone();
    controls.refreshStill();
    tick();
    assert.deepEqual(controls.snapshot(), before);
  }
  for (const flag of ['quiet', 'seeking', 'exporting']) {
    player[flag] = true;
    controls.syncZone({ levelNum: 19, areaIndex: 2 });
    player[flag] = false;
    controls.syncZone();
    assert.deepEqual(controls.snapshot(), before);
  }
  assert.equal(cameras.length, count + 6);
  for (const camera of cameras.slice(count)) assert.deepEqual(camera, [true, ...before.pose]);
  assert.equal(locks.exits, 0);
  assert.equal(document.pointerLockElement, canvas);
  assert.ok(send(window, 'keydown', { code: 'KeyW' }));
  controls.syncZone();
  tick();
  assert.notDeepEqual(controls.snapshot().pose, before.pose);
});

test('snapshot keeps distinct poses across levels and reloads into the actual landing area', t => {
  const { controls, player, canvas, session, tick, lakitu, cameras } = setup(t);
  const zoneA = player.state;
  const zoneB = { levelNum: 19, areaIndex: 1 };
  controls.toggleFreecam();
  const poseA = controls.snapshot().pose;
  player.state = zoneB;
  controls.refreshStill();
  tick();
  assert.equal(controls.getSettings().freecam, false);
  lakitu[2] = 4567;
  controls.toggleFreecam();
  controls.setScheme('orbit');
  drag(canvas, 2, 16, -12);
  tick();
  const saved = structuredClone(controls.snapshot());
  assert.deepEqual(saved.zonePoses, { '6:1': poseA, '19:1': saved.pose });
  assert.notDeepEqual(saved.pose, poseA);
  controls.dispose();

  // Rewind may boot into a different level before it reaches the target.
  player.state = { levelNum: 0, areaIndex: 0 };
  const restored = session(saved);
  assert.equal(restored.getSettings().freecam, false);
  assert.equal(restored.snapshot().pose, null);
  assert.equal(cameras.at(-1)[0], false);
  player.state = zoneA;
  restored.syncZone();
  tick();
  assert.deepEqual(cameras.at(-1), [true, ...poseA]);
  assert.equal(restored.getSettings().scheme, 'orbit');
  player.state = zoneB;
  restored.syncZone();
  assert.deepEqual(cameras.at(-1), [true, ...saved.pose]);
  restored.toggleFreecam();
  assert.deepEqual(restored.snapshot().zonePoses, { '6:1': poseA });
  assert.deepEqual(saved.zonePoses['19:1'], saved.pose);
});

test('syncZone falls back to engine state and ignores transient missing area data', t => {
  const { controls, player, lakitu } = setup(t);
  controls.toggleFreecam();
  player.state = null;
  let state = null;
  player.engine.get_game_state = () => state;
  controls.syncZone();
  assert.deepEqual(controls.snapshot().pose, lakitu);
  state = { levelNum: 6, areaIndex: 3 };
  controls.syncZone();
  assert.equal(controls.getSettings().freecam, false);
  state.areaIndex = 1;
  controls.syncZone();
  assert.deepEqual(controls.snapshot().pose, lakitu);
});

test('Fly mouse lock reads relative motion without dragging or screen edges', t => {
  const { controls, canvas, cameras, lakitu, tick, player } = setup(t);
  const locks = mockPointerLock(canvas);
  assert.equal(controls.getSettings().scheme, 'fly');
  assert.equal(send(canvas, 'pointerdown', pointer()), false);
  controls.toggleFreecam();
  assert.ok(send(canvas, 'pointerdown', pointer()));
  assert.equal(locks.requests, 1);
  assert.equal(document.pointerLockElement, canvas);
  assert.equal(canvas.hasPointerCapture(1), false);
  send(canvas, 'pointerup', pointer());
  send(document, 'mousemove', { movementX: 900, movementY: -50 });
  send(document, 'mousemove', { movementX: 900, movementY: 75 });
  tick();
  assert.equal(cameras.length, 2);
  const pose = controls.snapshot().pose;
  assert.deepEqual(pose.slice(0, 3), lakitu.slice(0, 3));
  const yaw = 1800 * 0.002 * 0.9, pitch = -25 * 0.002 * 0.9;
  near(pose[3], lakitu[0] + 600 * Math.sin(yaw) * Math.cos(pitch));
  near(pose[4], lakitu[1] + 600 * Math.sin(pitch));
  near(pose[5], lakitu[2] - 600 * Math.cos(yaw) * Math.cos(pitch));
  assert.equal(player.frame, 84);

  // Native Escape can release the lock without delivering a keydown.
  document.pointerLockElement = null;
  send(document, 'pointerlockchange');
  send(document, 'mousemove', { movementX: 300, movementY: 1 });
  tick();
  assert.deepEqual(controls.snapshot().pose, pose);
  assert.equal(controls.getSettings().freecam, true);
});

test('Escape, either click, switching schemes, blur, exit and disposal release only our lock', t => {
  const { controls, canvas } = setup(t);
  const locks = mockPointerLock(canvas);
  controls.toggleFreecam();
  for (const release of [
    () => send(window, 'keydown', { code: 'Escape' }),
    () => send(canvas, 'pointerdown', pointer(0)),
    () => send(canvas, 'pointerdown', pointer(2)),
    () => send(window, 'blur'),
    () => send(document, 'visibilitychange'),
    () => controls.setScheme('orbit'),
    () => controls.toggleFreecam(),
    () => controls.dispose(),
  ]) {
    if (!controls.getSettings().freecam) controls.toggleFreecam();
    controls.setScheme('fly');
    send(canvas, 'pointerdown', pointer());
    assert.equal(document.pointerLockElement, canvas);
    release();
    assert.equal(document.pointerLockElement, null);
    assert.equal(locks.exits, locks.requests);
  }
  assert.equal(locks.requests, 8);
  document.pointerLockElement = new EventTarget();
  controls.dispose();
  assert.equal(locks.exits, 8);
  assert.equal(send(canvas, 'contextmenu'), false);
});

test('zone changes release mouse lock and clear held keys even between two active poses', t => {
  const { controls, player, canvas, tick, lakitu } = setup(t);
  const locks = mockPointerLock(canvas);
  const zoneA = player.state;
  const zoneB = { ...zoneA, areaIndex: 2 };
  controls.toggleFreecam();
  send(canvas, 'pointerdown', pointer());
  send(document, 'mousemove', { movementX: 91, movementY: 14 });
  const poseA = controls.snapshot().pose;
  player.state = zoneB;
  controls.syncZone();
  assert.equal(locks.exits, 1);
  assert.equal(controls.getSettings().freecam, false);
  lakitu[0] += 850;
  controls.toggleFreecam();
  send(canvas, 'pointerdown', pointer());
  send(window, 'keydown', { code: 'KeyW' });
  player.state = zoneA;
  controls.syncZone();
  tick();
  assert.equal(locks.exits, 2);
  assert.equal(document.pointerLockElement, null);
  assert.deepEqual(controls.snapshot().pose, poseA);
  assert.deepEqual(controls.snapshot().zonePoses['6:2'], lakitu);
});

test('a delayed pointer lock cannot recapture the mouse after entering another zone', async t => {
  const { controls, player, canvas } = setup(t);
  const locks = mockPointerLock(canvas);
  let grant;
  canvas.requestPointerLock = () => new Promise(resolve => { grant = resolve; });
  controls.toggleFreecam();
  send(canvas, 'pointerdown', pointer());
  player.state.areaIndex++;
  controls.syncZone();
  assert.equal(canvas.hasPointerCapture(1), false);
  document.pointerLockElement = canvas;
  grant();
  await Promise.resolve();
  assert.equal(locks.exits, 1);
  assert.equal(document.pointerLockElement, null);
});

test('Fly drag uses the default sensitivity on touch and with missing, thrown or rejected pointer lock', async t => {
  const { controls, canvas, lakitu, tick } = setup(t);
  controls.toggleFreecam();
  let attempts = 0;
  for (const request of [
    undefined,
    () => { attempts++; throw new Error('unsupported'); },
    () => { attempts++; return Promise.reject(new Error('denied')); },
  ]) {
    canvas.requestPointerLock = request;
    controls.snapLakitu();
    const start = pointer();
    send(canvas, 'pointerdown', start);
    await Promise.resolve();
    send(canvas, 'pointermove', { ...start, clientX: 180, clientY: 80 });
    send(canvas, 'pointerup', start);
    tick();
    const pose = controls.snapshot().pose;
    near(Math.atan2(pose[3] - pose[0], pose[2] - pose[5]), 80 * 0.9 * Math.PI / 640);
    near(Math.asin((pose[4] - pose[1]) / 600), 20 * 0.9 * Math.PI / 640);
  }
  controls.snapLakitu();
  drag(canvas, 0, 80, 0, 'touch');
  near(controls.snapshot().pose[3], lakitu[0] + 600 * Math.sin(80 * 0.9 * Math.PI / 640));
  assert.equal(attempts, 2);
});

test('sensitivity scales both axes of Fly lock, Fly drag and Orbit right drag independently of speed', t => {
  const { controls, canvas, tick } = setup(t);
  assert.equal(controls.getSettings().sensitivity, 0.9);
  controls.toggleFreecam();
  const check = radians => {
    tick();
    const [x, y, z, fx, fy, fz] = controls.snapshot().pose;
    near(Math.atan2(fx - x, z - fz), 20 * radians);
    near(Math.asin((fy - y) / 600), -8 * radians);
  };
  for (const [value, scale] of [[0, 0.2], [1.3, 1.3], [4, 3]]) {
    controls.setScheme('fly');
    controls.snapLakitu();
    controls.setSensitivity(value);
    controls.setSensitivity(NaN);
    assert.equal(controls.snapshot().settings.sensitivity, scale);
    assert.equal(controls.getSettings().speed, 1);
    drag(canvas, 0, 20, 8, 'touch');
    check(scale * Math.PI / 640);

    controls.snapLakitu();
    mockPointerLock(canvas);
    send(canvas, 'pointerdown', pointer());
    send(document, 'mousemove', { movementX: 20, movementY: 8 });
    check(scale * 0.002);
    controls.setScheme('orbit');
    controls.snapLakitu();
    drag(canvas, 2, 20, 8);
    check(scale * 2 * Math.PI / 480);
  }
});

test('Fly and Orbit switches preserve eye, focus and roll without resampling Lakitu', t => {
  const { controls, canvas, lakitu, cameras, tick } = setup(t);
  lakitu[6] = -1599;
  controls.toggleFreecam();
  drag(canvas, 0, 24, 20);
  const before = controls.snapshot().pose;
  lakitu[0] = 4000;
  controls.setScheme('orbit');
  tick();
  assert.deepEqual(cameras.at(-1), [true, ...before]);
  assert.deepEqual(controls.snapshot().pose, before);
  drag(canvas, 2, 8, -2);
  const after = controls.snapshot().pose;
  assert.notDeepEqual(after, before);
  controls.setScheme('fly');
  tick();
  assert.deepEqual(controls.snapshot().pose, after);
  assert.deepEqual(cameras.at(-1), [true, ...after]);
});

test('Orbit left drag pans in screen space with distance, middle drag pans only in XZ', t => {
  const { controls, canvas, lakitu, cameras, tick } = setup(t);
  const lock = mockPointerLock(canvas);
  lakitu.splice(0, 7, 100, 120, 300, 100, -330, -300, 0);
  controls.toggleFreecam();
  controls.setScheme('orbit');
  const scale = 2 * Math.tan(25 * Math.PI / 180) * 750 / 480;
  drag(canvas, 0, 20, 40);
  tick();
  const screen = controls.snapshot().pose;
  assert.deepEqual(cameras.at(-1), [true, ...screen]);
  for (const i of [0, 3]) {
    near(screen[i] - lakitu[i], -20 * scale);
    near(screen[i + 1] - lakitu[i + 1], 40 * scale * 0.8);
    near(screen[i + 2] - lakitu[i + 2], -40 * scale * 0.6);
  }
  near(distance(screen), 750);
  assert.ok(send(canvas, 'mousedown', { button: 1 }));
  drag(canvas, 1, -10, 75);
  tick();
  const ground = controls.snapshot().pose;
  for (const i of [0, 3]) {
    near(ground[i] - screen[i], 10 * scale);
    assert.equal(ground[i + 1], screen[i + 1]);
    near(ground[i + 2] - screen[i + 2], -75 * scale);
  }
  assert.equal(lock.requests, 0);
  lakitu[1] += 450;
  lakitu[2] += 600;
  controls.snapLakitu();
  drag(canvas, 0, 20, 0);
  near(controls.snapshot().pose[0] - lakitu[0], -40 * scale);
});

test('Orbit right drag rotates around a stationary target and suppresses the canvas menu', t => {
  const { controls, canvas, lakitu, tick } = setup(t);
  assert.equal(send(canvas, 'contextmenu'), false);
  controls.toggleFreecam();
  assert.ok(send(canvas, 'contextmenu'));
  controls.setScheme('orbit');
  assert.ok(send(canvas, 'contextmenu'));
  drag(canvas, 2, 23, 8);
  tick();
  const orbit = controls.snapshot().pose;
  const radians = 0.9 * 2 * Math.PI / 480;
  near(distance(orbit), 600);
  near(orbit[0], lakitu[3] - 600 * Math.cos(8 * radians) * Math.sin(23 * radians));
  near(orbit[1], lakitu[4] + 600 * Math.sin(8 * radians));
  near(orbit[2], lakitu[5] + 600 * Math.cos(8 * radians) * Math.cos(23 * radians));
  assert.deepEqual(orbit.slice(3), lakitu.slice(3));
  controls.toggleFreecam();
  assert.equal(send(canvas, 'contextmenu'), false);
  assert.equal(send(canvas, 'mousedown', { button: 1 }), false);
});

test('Orbit wheel dollies below zero along the focus ray and stops at the PSS barrier', t => {
  const { controls, canvas, lakitu, tick, cameras, player } = setup(t);
  lakitu.splice(0, 7, 10, -7400, 30, 10, -7000, -570, 0);
  controls.toggleFreecam();
  controls.setScheme('orbit');
  assert.equal(send(canvas, 'wheel', { deltaY: 400, ctrlKey: true }), false);
  assert.ok(send(canvas, 'wheel', { deltaY: -100 }));
  tick();
  const closer = controls.snapshot().pose;
  assert.deepEqual(closer.slice(3), lakitu.slice(3));
  assert.ok(closer[1] > -7400 && closer[1] < -7000);
  near(distance(closer), distance(lakitu) * 0.95);
  assert.ok(send(canvas, 'wheel', { deltaY: 5000 }));
  tick();
  const limit = controls.snapshot().pose;
  assert.equal(limit[1], -8191);
  assert.deepEqual(limit.slice(3), lakitu.slice(3));
  near((limit[2] - limit[5]) / (limit[1] - limit[4]), -1.5);
  assert.deepEqual(cameras.at(-1), [true, ...limit]);
  assert.ok(send(canvas, 'wheel', { deltaY: 200, deltaMode: 1 }));
  tick();
  assert.deepEqual(controls.snapshot().pose, limit);
  assert.equal(controls.getSettings().speed, 1);
  assert.equal(player.frame, 84);
});

test('Orbit floor constrains rotation, pan and keys with different courses and older engines', t => {
  const { controls, player, canvas, lakitu, tick } = setup(t);
  lakitu.splice(0, 7, 10, -7900, 30, 10, -8000, -570, 0);
  controls.toggleFreecam();
  controls.setScheme('orbit');
  drag(canvas, 2, 14, -80);
  const rotated = controls.snapshot().pose;
  assert.equal(rotated[1], -8191);
  assert.deepEqual(rotated.slice(3), lakitu.slice(3));
  near(distance(rotated), distance(lakitu));
  controls.snapLakitu();
  drag(canvas, 0, 10, -1500);
  const panned = controls.snapshot().pose;
  assert.equal(panned[4], -8191);
  assert.equal(panned[1], -8091);
  near(distance(panned), distance(lakitu));
  send(window, 'keydown', { code: 'KeyQ' });
  tick();
  send(window, 'keyup', { code: 'KeyQ' });
  assert.deepEqual(controls.snapshot().pose, panned);

  // Rounding 1.2 + (-8191 - 1.2) must never put the camera below the barrier.
  lakitu[1] = lakitu[4] = 1.2;
  controls.snapLakitu();
  drag(canvas, 0, 0, -10000);
  assert.equal(controls.snapshot().pose[1], -8191);
  assert.equal(controls.snapshot().pose[4], -8191);

  player.state = { levelNum: 19, areaIndex: 1 };
  player.engine.vis_get_min_y = () => -3071;
  lakitu[1] = lakitu[4] = 120;
  controls.syncZone();
  controls.toggleFreecam();
  drag(canvas, 0, 0, -8000);
  assert.equal(controls.snapshot().pose[1], -3071);
  assert.equal(controls.snapshot().pose[4], -3071);
  delete player.engine.vis_get_min_y;
  drag(canvas, 0, 0, -10000);
  assert.equal(controls.snapshot().pose[1], -11000);
  assert.equal(controls.snapshot().pose[4], -11000);
});

test('Orbit touch switches between one-finger orbit, pinch and two-finger pan without drift', t => {
  const { controls, canvas, lakitu, tick } = setup(t);
  const locks = mockPointerLock(canvas);
  controls.toggleFreecam();
  controls.setScheme('orbit');
  const a = pointer(0, 7, 'touch');
  const b = { ...pointer(0, 8, 'touch'), clientX: 220 };
  send(canvas, 'pointerdown', a);
  send(canvas, 'pointermove', { ...a, clientX: 120 });
  const orbit = controls.snapshot().pose;
  assert.notDeepEqual(orbit.slice(0, 3), lakitu.slice(0, 3));
  assert.deepEqual(orbit.slice(3), lakitu.slice(3));
  send(canvas, 'pointerdown', b);
  send(canvas, 'pointermove', { ...a, clientX: 70 });
  send(canvas, 'pointermove', { ...b, clientX: 270 });
  tick();
  const pinched = controls.snapshot().pose;
  near(distance(pinched), distance(orbit) / 2);
  assert.deepEqual(pinched.slice(3), orbit.slice(3));
  send(canvas, 'pointermove', { ...b, clientX: 290, clientY: 130 });
  send(canvas, 'pointermove', { ...a, clientX: 90, clientY: 130 });
  tick();
  const panned = controls.snapshot().pose;
  near(distance(panned), distance(pinched));
  assert.notDeepEqual(panned.slice(3), pinched.slice(3));
  for (const i of [0, 1, 2]) near(panned[i] - pinched[i], panned[i + 3] - pinched[i + 3]);
  send(canvas, 'pointercancel', b);
  send(canvas, 'pointermove', { ...a, clientX: 95, clientY: 120 });
  const last = controls.snapshot().pose;
  assert.deepEqual(last.slice(3), panned.slice(3));
  near(distance(last), distance(panned));
  assert.notDeepEqual(last, panned);
  send(canvas, 'pointerup', a);
  assert.equal(locks.requests, 0);
});
