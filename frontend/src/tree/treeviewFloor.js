import { Box3, MathUtils, MOUSE, Vector3 } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

// Read the original indices, before the renderer drops invisible death planes.
// Some areas have several planes (HMC), or walls below the barrier (PSS).
export function collisionBounds({ v = [], t = [], s = [], types = [] } = {}) {
  const box = new Box3();
  const point = new Vector3();
  let deathY = Infinity;
  function include(index, death) {
    point.fromArray(v, 3 * index);
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) return;
    box.expandByPoint(point);
    if (death) deathY = Math.min(deathY, point.y);
  }
  for (let i = 0; i + 2 < t.length; i += 3) {
    const death = /DEATH_PLANE/.test(types[s[i / 3]]);
    for (let j = i; j < i + 3; j++) include(t[j], death);
  }
  // A vertex-only export can still provide a useful bounding box.
  if (box.isEmpty()) {
    for (let i = 0; i < v.length / 3; i++) include(i, false);
  }
  if (Number.isFinite(deathY)) box.min.y = deathY;
  return box;
}

// Keep the whole tree in frame, but let the area determine the lower limit.
// While geometry is loading or unavailable, use the unfiltered state bounds.
export function areaBounds(states, collision) {
  const box = states.clone();
  if (collision && !collision.isEmpty()) {
    box.union(collision);
    box.min.y = collision.min.y;
  }
  return box;
}

// OrbitControls can only dolly as far as its current pivot, even with
// zoomToCursor. Slide the pivot along the sight line without rotating the view.
function adjustZoomTarget(controls, event, floorY) {
  const { object: camera, target, domElement } = controls;
  const eye = camera.position;
  const height = eye.y - floorY;
  const distance = eye.distanceTo(target);
  if (!Number.isFinite(height) || height <= 0 || !distance) return;

  // The pointer can aim down even when the camera is level. Taper the
  // extension near the horizon so a horizontal wheel zoom still settles.
  const rect = domElement.getBoundingClientRect();
  const x = 2 * (event.clientX - rect.left) / rect.width - 1;
  const y = 1 - 2 * (event.clientY - rect.top) / rect.height;
  const ray = new Vector3(x, y, 0.5).unproject(camera).sub(eye).normalize();
  const down = -ray.y;
  if (down <= 0) return;
  // A steeper ray can hit the floor before the pivot. Limit the step to
  // that intersection so clamping won't pull the point away from the cursor.
  const reach = MathUtils.clamp(distance, height * Math.min(1, 2 * down), height / down);
  if (reach !== distance) target.lerpVectors(eye, target, Math.max(controls.minDistance, reach) / distance);
}

export function createTreeControls(camera, canvas, getFloorY) {
  // Register before OrbitControls so it dollies from the adjusted pivot.
  canvas.addEventListener('wheel', (e) => {
    if (e.buttons) return;
    // A previous ground pan must not lock cursor zoom to a horizontal plane.
    controls.screenSpacePanning = true;
    if (e.deltaY < 0) adjustZoomTarget(controls, e, getFloorY());
  }, { passive: true });
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.zoomToCursor = true;
  controls.minDistance = 1;
  controls.mouseButtons = { LEFT: MOUSE.PAN, MIDDLE: MOUSE.PAN, RIGHT: MOUSE.ROTATE };
  // Left drag pans on screen, middle drag pans across the ground.
  canvas.addEventListener('pointerdown', (e) => { controls.screenSpacePanning = e.button === 0; }, true);
  controls.addEventListener('change', () => {
    constrainToFloor(controls, getFloorY());
    // Keep close-up states in front of the near plane even on large courses.
    const near = Math.max(0.1, controls.getDistance() / 1000);
    if (camera.near !== near) {
      camera.near = near;
      camera.updateProjectionMatrix();
    }
  });
  return controls;
}

export function constrainToFloor(controls, floorY) {
  const { object: camera, target } = controls;
  const eye = camera.position;
  // Stop a downward pan without changing the viewing angle or zoom.
  if (target.y < floorY) {
    eye.y += floorY - target.y;
    target.y = floorY;
  }
  // Allow orbits below the target until the camera itself touches the floor.
  // Set the limit for subsequent damping steps too, even those too small
  // for OrbitControls to emit a change event.
  const radius = eye.distanceTo(target);
  controls.maxPolarAngle = Math.acos(Math.max(-1, (floorY - target.y) / radius));
  if (eye.y < floorY) {
    eye.setFromSphericalCoords(radius, controls.maxPolarAngle, controls.getAzimuthalAngle()).add(target);
    eye.y = floorY;
    camera.lookAt(target);
  }
}
