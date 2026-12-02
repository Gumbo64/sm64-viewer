import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { romGeometry } from '../tree/romGeometry';
import { defaultGeomMode, nextGeomMode, saveGeomMode } from '../oss/geomPrefs';
import { zoneName } from '../oss/zones';
import { segmentsIn } from '../routes/routeData';
import { HEAD_COLOR, TENT_COLOR, kindColor, LIVE_COLOR } from './arData';

// The tree view's surface colours (as in oss/CellMap.jsx).
function surfaceColor(type, ny) {
  if (/PAINTING/.test(type)) return '#c9a227';
  if (/BURNING/.test(type)) return '#b8442e';
  if (/WATER/.test(type)) return '#2f6fb0';
  if (/WARP/.test(type)) return '#8a5cc7';
  if (/HANGABLE/.test(type)) return '#4f8a6a';
  if (/SLIPPERY/.test(type) && !/NOT_SLIPPERY/.test(type)) return ny > 0.5 ? '#7d8fae' : '#4a5670';
  return ny > 0.5 ? '#6b7486' : ny < -0.5 ? '#2a2f3b' : '#454c5c';
}

function geometryMesh(d) {
  const { v, t: tri } = d;
  const pos = [], col = [], c = new THREE.Color();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), e = new THREE.Vector3(), n = new THREE.Vector3(), w = new THREE.Vector3();
  for (let i = 0; i < tri.length / 3; i++) {
    const type = d.types[d.s[i]] ?? '';
    if (/DEATH_PLANE/.test(type)) continue;
    const [i0, i1, i2] = [tri[3 * i], tri[3 * i + 1], tri[3 * i + 2]];
    a.set(v[3 * i0], v[3 * i0 + 1], v[3 * i0 + 2]);
    b.set(v[3 * i1], v[3 * i1 + 1], v[3 * i1 + 2]);
    e.set(v[3 * i2], v[3 * i2 + 1], v[3 * i2 + 2]);
    n.subVectors(b, a).cross(w.subVectors(e, a)).normalize();
    c.set(surfaceColor(type, n.y));
    for (const p of [a, b, e]) {
      pos.push(p.x, p.y, p.z);
      col.push(c.r, c.g, c.b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
  mesh.renderOrder = -1;
  return mesh;
}

function applyGeom(mesh, mode) {
  if (!mesh) return;
  mesh.visible = mode !== 'off';
  mesh.material.transparent = mode === 'ghost';
  mesh.material.opacity = mode === 'ghost' ? 0.28 : 1;
  mesh.material.depthWrite = mode !== 'ghost';
  mesh.material.needsUpdate = true;
}

// A text label, a fixed size on screen.
function labelSprite(text) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 48;
  const g = c.getContext('2d');
  g.font = 'bold 28px ui-sans-serif, system-ui, sans-serif';
  g.fillStyle = 'rgba(14,16,21,.75)';
  g.fillRect(0, 0, g.measureText(text).width + 16, 48);
  g.fillStyle = '#e3e6ee';
  g.textBaseline = 'middle';
  g.fillText(text, 8, 26);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, sizeAttenuation: false }));
  s.scale.set(0.2, 0.0375, 1);
  s.center.set(-0.03, 0.5);
  s.renderOrder = 12;
  return s;
}

function dot(color, size) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3));
  const p = new THREE.Points(g, new THREE.PointsMaterial({ color, size, sizeAttenuation: false, depthTest: false }));
  p.renderOrder = 11;
  p.visible = false;
  return p;
}

const disposeTree = (o) =>
  o.traverse((x) => {
    x.geometry?.dispose();
    if (x.material) {
      x.material.map?.dispose();
      x.material.dispose();
    }
  });

const HIT_PX = 7;

/**
 * The agent-route session's map: the same 3D scene as the routes page's
 * RouteMap (copied: scene, geometry, camera, controls, Line2 lines), with
 * the session's paths. `paths`: [{ id, kind, onPath, pts }] (pts = [frame, zone,
 * x, y, z]); `live`: { pts, base, frontier } | null; `byId` maps a commit id to
 * its commit. HEAD's path is bold, other branches thin in their kind's colour,
 * the live path solid up to `base` and dashed after it, with a frontier marker.
 * Hovering a path names its commit, clicking selects it; `selected` is drawn
 * bold. The camera moves only when `fitKey` or the zone changes.
 */
export default function ArMap3D({ zone, paths, live, byId, selected, onSelect, showKinds, fitKey }) {
  const host = useRef(null);
  const three = useRef(null);
  const [geomMode, setGeomMode] = useState('solid');
  const [geomError, setGeomError] = useState(null);
  const [noGl, setNoGl] = useState(false);
  const [tip, setTip] = useState(null);
  const geomModeRef = useRef(geomMode);
  geomModeRef.current = geomMode;
  const hover = useRef(null);
  const selRef = useRef(selected);
  selRef.current = selected;

  useEffect(() => {
    const el = host.current;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      setNoGl(true);
      renderer = { domElement: document.createElement('canvas'), setSize() {}, setPixelRatio() {}, render() {}, dispose() {} };
    }
    renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#0e1015');
    scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    const sun = new THREE.DirectionalLight(0xffffff, 0.9);
    sun.position.set(0.4, 1, 0.3);
    scene.add(sun);
    const camera = new THREE.PerspectiveCamera(50, 1, 1, 1e6);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    // As in the tree and cells views: left drag pans in the screen plane,
    // middle drag pans across the ground, right drag orbits, wheel zooms.
    controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    const onDownCapture = (e) => (controls.screenSpacePanning = e.button === 0);
    const noAutoscroll = (e) => e.button === 1 && e.preventDefault();
    renderer.domElement.addEventListener('pointerdown', onDownCapture, true);
    renderer.domElement.addEventListener('mousedown', noAutoscroll);
    const overlay = new THREE.Group(); // the commits' paths
    scene.add(overlay);
    const liveGroup = new THREE.Group(); // the live path and the frontier marker
    scene.add(liveGroup);
    const t = { renderer, scene, camera, controls, overlay, liveGroup, geom: null, mats: [], liveMats: [], items: [], size: [1, 1], running: [] };
    three.current = t;
    let raf;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      for (const m of t.running) m.dashOffset -= 3;
      controls.update();
      renderer.render(scene, camera);
    };
    const resize = () => {
      const { clientWidth: w, clientHeight: h } = el;
      renderer.setSize(w, h);
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
      t.size = [w, h];
      for (const m of [...t.mats, ...t.liveMats]) m.resolution.set(w, h);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    loop();
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onDownCapture, true);
      renderer.domElement.removeEventListener('mousedown', noAutoscroll);
      controls.dispose();
      disposeTree(scene);
      renderer.dispose();
      el.removeChild(renderer.domElement);
      three.current = null;
    };
  }, []);

  // The area's geometry, in its remembered (or default) mode.
  useEffect(() => {
    if (zone != null) setGeomMode(defaultGeomMode(zone));
  }, [zone]);
  useEffect(() => {
    const t = three.current;
    if (!t || zone == null) return;
    let stop = false;
    setGeomError(null);
    if (t.geom) {
      t.scene.remove(t.geom);
      disposeTree(t.geom);
      t.geom = null;
    }
    romGeometry(zone >> 8, zone & 0xff).then(
      (d) => {
        if (stop) return;
        if (!d.t.length) setGeomError(`No collision geometry for ${zoneName(zone)}`);
        t.geom = geometryMesh(d);
        t.scene.add(t.geom);
        applyGeom(t.geom, geomModeRef.current);
        fitRef.current(true);
      },
      (e) => !stop && setGeomError(`No geometry for ${zoneName(zone)}: ${e.message}`),
    );
    return () => {
      stop = true;
    };
  }, [zone]);
  useEffect(() => {
    if (three.current) applyGeom(three.current.geom, geomMode);
  }, [geomMode]);

  // Line look for one commit's path: HEAD's bold, selected/hovered boldest, branches thin.
  const style = (it) => {
    const on = it.id === selRef.current || it.id === hover.current;
    const dim = (selRef.current != null || hover.current != null) && !on;
    it.mat.linewidth = it.onPath ? (on ? 6 : 3.5) : on ? 5 : 1.8;
    it.mat.opacity = on ? 1 : it.onPath ? (dim ? 0.55 : 1) : dim ? 0.4 : 0.8;
    it.mat.needsUpdate = true;
  };

  // The commits' paths in this area (rebuilt only when the commits or filters change).
  useEffect(() => {
    const t = three.current;
    if (!t || zone == null) return;
    disposeTree(t.overlay);
    t.overlay.clear();
    t.mats = [];
    t.items = [];
    const box = new THREE.Box3();
    const headBox = new THREE.Box3();
    const grow = (b, flat) => {
      for (let i = 0; i < flat.length; i += 3) b.expandByPoint(new THREE.Vector3(flat[i], flat[i + 1], flat[i + 2]));
    };
    // Branches first, HEAD's path over them.
    const list = paths.filter((p) => p.onPath || showKinds[p.kind]).sort((a, b) => (a.onPath ? 1 : 0) - (b.onPath ? 1 : 0));
    for (const p of list) {
      for (const seg of segmentsIn(p.pts, zone)) {
        const g = new LineGeometry();
        g.setPositions(seg);
        const m = new LineMaterial({ color: new THREE.Color(p.onPath ? HEAD_COLOR : kindColor(p.kind)).getHex(), linewidth: 2, transparent: true, depthTest: false });
        m.resolution.set(...t.size);
        t.mats.push(m);
        const line = new Line2(g, m);
        line.computeLineDistances();
        line.renderOrder = p.onPath ? 4 : 3;
        t.overlay.add(line);
        const it = { id: p.id, onPath: p.onPath, mat: m, seg };
        t.items.push(it);
        style(it);
        grow(box, seg);
        if (p.onPath) grow(headBox, seg);
      }
    }
    t.box = box;
    t.headBox = headBox;
  }, [paths, zone, showKinds]);  

  // Selection from the tree (or the map) restyles the lines in place.
  useEffect(() => {
    for (const it of three.current?.items ?? []) style(it);
  }, [selected]);  

  // The live path: frozen part solid, the tentative part (from `base`) dashed, a marker at the frontier.
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    disposeTree(t.liveGroup);
    t.liveGroup.clear();
    t.liveMats = [];
    t.running = [];
    t.liveBox = new THREE.Box3();
    if (!live || zone == null) return;
    const add = (seg, color, linewidth, dashed) => {
      const g = new LineGeometry();
      g.setPositions(seg);
      const m = new LineMaterial({ color: new THREE.Color(color).getHex(), linewidth, depthTest: false });
      if (dashed) {
        Object.assign(m, { dashed: true, dashSize: 60, gapSize: 40 });
        t.running.push(m);
      }
      m.resolution.set(...t.size);
      t.liveMats.push(m);
      const line = new Line2(g, m);
      line.computeLineDistances();
      line.renderOrder = dashed ? 6 : 5;
      t.liveGroup.add(line);
    };
    const flat = (pts) => pts.flatMap((p) => [p[2], p[3], p[4]]);
    let cur = [];
    const runs = [];
    for (const p of live.pts) {
      if (p[1] === zone) cur.push(p);
      else if (cur.length) (runs.push(cur), (cur = []));
    }
    if (cur.length) runs.push(cur);
    for (const run of runs) {
      const frozen = run.filter((p) => p[0] <= live.base);
      const open = run.filter((p) => p[0] >= live.base);
      if (frozen.length > 1) add(flat(frozen), LIVE_COLOR, 3.5, false);
      if (open.length > 1) {
        add(flat(open), '#0e1015', 6.5, false);
        add(flat(open), TENT_COLOR, 4, true);
      }
      for (const p of run) t.liveBox.expandByPoint(new THREE.Vector3(p[2], p[3], p[4]));
    }
    const end = live.pts[live.pts.length - 1];
    if (end && end[1] === zone) {
      const d = dot(TENT_COLOR, 12);
      d.position.set(end[2], end[3], end[4]);
      d.visible = true;
      t.liveGroup.add(d);
      const s = labelSprite(`frontier ${end[0]}`);
      s.position.set(end[2], end[3] + 40, end[4]);
      t.liveGroup.add(s);
    }
    const start = live.pts[0];
    if (start && start[1] === zone) {
      const d = dot(HEAD_COLOR, 9);
      d.position.set(start[2], start[3], start[4]);
      d.visible = true;
      t.liveGroup.add(d);
    }
  }, [live, zone]);

  // Camera: HEAD's and the live path in this area, else any drawn path, else the geometry.
  const fit = (onlyIfEmpty) => {
    const t = three.current;
    if (!t) return;
    const ok = (b) => b && !b.isEmpty();
    let b = null;
    for (const c of [t.headBox, t.liveBox]) if (ok(c)) (b ??= new THREE.Box3()).union(c);
    if (!b && ok(t.box)) b = t.box;
    if (!b) {
      if (!t.geom) return;
      t.geom.geometry.computeBoundingBox();
      b = t.geom.geometry.boundingBox;
    }
    if (onlyIfEmpty === true && t.fittedPaths) return;
    t.fittedPaths = ok(t.headBox) || ok(t.liveBox) || ok(t.box);
    const ctr = b.getCenter(new THREE.Vector3());
    const size = b.getSize(new THREE.Vector3());
    const r = Math.max(500, size.x, size.y, size.z);
    t.controls.target.copy(ctr);
    t.camera.position.set(ctr.x, ctr.y + r * 0.8, ctr.z + r * 0.9);
    t.camera.near = r / 1000;
    t.camera.far = r * 50;
    t.camera.updateProjectionMatrix();
  };
  const fitRef = useRef(fit);
  fitRef.current = fit;
  // Re-fit when the area or the caller's fitKey changes (not on every live update);
  // the first fit after the geometry arrives only runs if the paths hadn't fitted already.
   
  useEffect(() => {
    if (three.current) three.current.fittedPaths = false;
    fit();
  }, [fitKey, zone]);
  // Paths arriving after the first fit (they load a few at a time): fit once they exist.
  useEffect(() => {
    const t = three.current;
    const ok = (b) => b && !b.isEmpty();
    if (t && !t.fittedPaths && (ok(t.headBox) || ok(t.liveBox) || ok(t.box))) fit();
  }, [paths, live]);  

  // The commit whose path passes within HIT_PX of the pointer (branches win over HEAD's on a tie).
  const hit = (mx, my) => {
    const t = three.current;
    if (!t) return null;
    t.camera.updateMatrixWorld();
    const [w, h] = t.size;
    const v = new THREE.Vector3();
    const proj = (x, y, z) => {
      v.set(x, y, z).project(t.camera);
      return v.z > 1 ? null : [(v.x + 1) * w / 2, (1 - v.y) * h / 2];
    };
    let best = null, bd = HIT_PX;
    for (const it of t.items) {
      let prev = null;
      for (let i = 0; i < it.seg.length; i += 3) {
        const q = proj(it.seg[i], it.seg[i + 1], it.seg[i + 2]);
        if (q) {
          let d = Math.hypot(q[0] - mx, q[1] - my);
          if (prev) {
            const l2 = (q[0] - prev[0]) ** 2 + (q[1] - prev[1]) ** 2;
            const u = l2 ? Math.max(0, Math.min(1, ((mx - prev[0]) * (q[0] - prev[0]) + (my - prev[1]) * (q[1] - prev[1])) / l2)) : 0;
            d = Math.min(d, Math.hypot(prev[0] + u * (q[0] - prev[0]) - mx, prev[1] + u * (q[1] - prev[1]) - my));
          }
          if (d < bd - (it.onPath ? 0 : 1)) {
            bd = d;
            best = it.id;
          }
        }
        prev = q;
      }
    }
    return best;
  };
  const down = useRef(null);
  const onDown = (e) => (down.current = { x: e.clientX, y: e.clientY, button: e.button });
  const onMove = (e) => {
    if (e.buttons) return setTip(null);
    const r = host.current.getBoundingClientRect();
    const id = hit(e.clientX - r.left, e.clientY - r.top);
    if (id !== hover.current) {
      hover.current = id;
      for (const it of three.current?.items ?? []) style(it);
    }
    setTip(id ? { id, x: e.clientX - r.left + 12, y: e.clientY - r.top + 12 } : null);
  };
  const onUp = (e) => {
    const d = down.current;
    down.current = null;
    if (d && d.button === 0 && Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) <= 3) {
      const r = host.current.getBoundingClientRect();
      onSelect(hit(e.clientX - r.left, e.clientY - r.top));
    }
  };
  const onLeave = () => {
    if (hover.current != null) {
      hover.current = null;
      for (const it of three.current?.items ?? []) style(it);
    }
    setTip(null);
  };

  const tc = tip && byId.get(tip.id);
  return (
    <>
      <div className="view routes-map-view" ref={host} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onLeave} style={tip ? { cursor: 'pointer' } : undefined}>
        {tip && tc && (
          <div className="tip" style={{ left: tip.x, top: tip.y }}>
            <b>{tc.id}</b> · {tc.kind}{tc.on_path ? ' · on HEAD path' : ''}
            <br />
            {tc.label || '(no objective)'}
            <br />
            frames {tc.from}–{tc.to} ({tc.frames})
            {tc.note && (<><br /><i>{tc.note}</i></>)}
          </div>
        )}
      </div>
      <div className="routes-map-tools">
        <button onClick={() => fit()} title="Point the camera at the HEAD and live paths in this area">Fit</button>
        <button
          onClick={() => {
            const next = nextGeomMode(geomMode);
            setGeomMode(next);
            if (zone != null) saveGeomMode(zone, next);
          }}
          title="Level geometry: solid, see-through, off"
        >
          Geometry: {geomMode === 'ghost' ? 'see-through' : geomMode}
        </button>
      </div>
      {noGl && <div className="oss-map-empty">No WebGL in this browser: the 3D map is empty.</div>}
      {geomError && !noGl && <div className="oss-map-empty">{geomError}</div>}
      <div className="scale">left drag pan · middle drag pan across the ground · right drag orbit · wheel zoom · hover a path for its commit, click to select</div>
    </>
  );
}
