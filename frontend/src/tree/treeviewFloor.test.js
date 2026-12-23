import assert from 'node:assert/strict';
import test from 'node:test';
import { Box3, PerspectiveCamera, Vector3 } from 'three';
import { areaBounds, collisionBounds, createTreeControls } from './treeviewFloor.js';

test('PSS uses the death plane even with walls and states below it', () => {
  const collision = collisionBounds({
    v: [1, -10034, 2, 3, 7680, 4, 5, -4587, 6, 7, -8191, 8, 9, -8191, 10, 11, -8191, 12],
    t: [0, 1, 2, 3, 4, 5],
    types: ['SURFACE_DEATH_PLANE', 'SURFACE_DEFAULT'], s: [1, 0],
  });
  const states = new Box3(new Vector3(-20, -9000, -20), new Vector3(20, -4587, 20));
  const box = areaBounds(states, collision);
  assert.equal(box.min.y, -8191);
  assert.equal(box.max.y, 7680);
  assert.equal(states.min.y, -9000);
});

test('HMC uses the lowest of several death planes, in any triangle order', () => {
  const heights = [-2252, -7761, -1535];
  const v = heights.flatMap((y) => [0, y, 0, 1, y, 0, 0, y, 1]);
  const types = ['SURFACE_DEATH_PLANE'], s = [0, 0, 0];
  for (const t of [[0, 1, 2, 3, 4, 5, 6, 7, 8], [6, 7, 8, 0, 1, 2, 3, 4, 5]]) {
    assert.equal(collisionBounds({ v, t, s, types }).min.y, -7761);
  }
});

test('without a death plane, only referenced vertices set the floor, including positive and zero floors', () => {
  for (const y of [-3071, 512, 0]) {
    const box = collisionBounds({
      v: new Int16Array([0, -9999, 0, 1, 2000, 0, 0, y, 1, 0, 900, 0]),
      t: new Uint16Array([3, 1, 2]),
    });
    assert.equal(box.min.y, y);
  }
});

test('vertex-only, empty and missing collision fall back without inventing a floor', () => {
  const states = new Box3(new Vector3(-1, -4587, -1), new Vector3(1, -200, 1));
  const vertices = collisionBounds({ v: [0, NaN, 0, 5, -7000, 4, 0, -3000, 0] });
  assert.equal(areaBounds(states, vertices).min.y, -7000);
  assert.equal(areaBounds(states, collisionBounds({ v: [], t: [] })).min.y, -4587);
  assert.equal(areaBounds(states).min.y, -4587);
  assert.ok(areaBounds(new Box3(), collisionBounds()).isEmpty());
});

// Use the installed OrbitControls with a small DOM stand-in. No WebGL or ROM.
function view(t, floorY) {
  const canvas = Object.assign(new EventTarget(), {
    style: {}, clientHeight: 800,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 800 }),
    setPointerCapture() {}, releasePointerCapture() {},
  });
  const camera = new PerspectiveCamera(50, 1, 1, 1e6);
  camera.position.set(0, 8000, 9000);
  const controls = createTreeControls(camera, canvas, () => floorY);
  const frame = () => { controls.update(); camera.updateMatrixWorld(); };
  frame();
  const send = (type, props) => canvas.dispatchEvent(Object.assign(new Event(type), props));
  const wheel = (deltaY, clientX = 400, clientY = 400) => {
    send('wheel', { deltaY, clientX, clientY });
    frame();
  };
  const drag = (button, dx, dy) => {
    const mouse = { pointerType: 'mouse', pointerId: 1, button, clientX: 400, clientY: 400 };
    send('pointerdown', mouse);
    send('pointermove', { ...mouse, clientX: 400 + dx, clientY: 400 + dy });
    send('pointerup', mouse);
    for (let i = 0; i < 500; i++) frame(); // let damping settle
  };
  const oldWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 1 };
  t.after(() => {
    controls.dispose();
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  });
  return { camera, controls, frame, drag, wheel };
}

test('center wheel zoom passes a zero-height target and reaches the barrier without bouncing', (t) => {
  const floorY = -8191;
  const { camera, controls, wheel } = view(t, floorY);
  for (let i = 0; i < 100; i++) {
    const previous = camera.position.y;
    wheel(-500);
    assert.ok(camera.position.y <= previous + 1e-8);
    assert.ok(camera.position.y >= floorY);
    assert.ok(controls.target.y >= floorY);
  }
  assert.ok(camera.position.y <= floorY + 1.01);
  assert.ok(camera.near < controls.getDistance());
  wheel(500);
  assert.ok(camera.position.y > floorY + 1.01);
});

test('middle drag stays horizontal and the next wheel zoom tracks a subterranean point', (t) => {
  const { camera, controls, drag, wheel } = view(t, -8191);
  drag(1, 0, 50);
  assert.equal(controls.target.y, 0);
  assert.ok(controls.target.z < 0);
  const point = controls.target.clone().add(new Vector3(1000, -4587, 0));
  const start = point.clone().project(camera);
  for (let i = 0; i < 5; i++) wheel(-500, 400 * (1 + start.x), 400 * (1 - start.y));
  const end = point.project(camera);
  assert.ok(camera.position.y < 0);
  assert.ok(Math.abs(start.x - end.x) < 1e-8 && Math.abs(start.y - end.y) < 1e-8);
  assert.ok(end.z < 1);
});

test('a level camera can zoom downward under the pointer without drifting along the horizon', (t) => {
  const { camera, controls, frame, wheel } = view(t, -8191);
  controls.target.set(0, 400, 0);
  camera.position.set(0, 400, 10000);
  frame();
  for (let i = 0; i < 100; i++) wheel(-500);
  assert.ok(camera.position.distanceTo(new Vector3(0, 400, 0)) < 1.01);
  for (let i = 0; i < 200; i++) wheel(-500, 400, 700);
  assert.ok(camera.position.y >= -8191 && camera.position.y < -8189);
});

test('an off-center point on the floor stays under the cursor when the pivot is already on the floor', (t) => {
  const { camera, controls, frame, wheel } = view(t, -8191);
  controls.target.y = -8191;
  camera.position.y -= 8191;
  frame();
  const point = new Vector3(1000, -8191, 2800);
  const start = point.clone().project(camera);
  for (let i = 0; i < 40; i++) wheel(-400, 400 * (1 + start.x), 400 * (1 - start.y));
  const end = point.clone().project(camera);
  assert.ok(camera.position.distanceTo(point) < 3);
  assert.ok(Math.abs(start.x - end.x) < 1e-8 && Math.abs(start.y - end.y) < 1e-8);
});

test('left-drag pan and right-drag orbit stop at the floor without changing radius', (t) => {
  const { camera, controls, drag } = view(t, -3071);
  const distance = controls.getDistance();
  drag(0, 100, -350);
  assert.equal(controls.target.y, -3071);
  assert.ok(controls.target.x < 0);
  assert.ok(Math.abs(camera.position.y - (8000 - 3071)) < 1e-8);
  const pivot = controls.target.clone();
  drag(2, 100, -200);
  assert.ok(camera.position.y >= -3071 && camera.position.y < -3071 + 1e-8);
  assert.ok(controls.target.distanceTo(pivot) < 1e-7);
  assert.ok(Math.abs(controls.getDistance() - distance) < 1e-7);
});
