import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { romGeometry } from '../tree/romGeometry';
import { zoneName } from '../oss/zones';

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
  const pos = [];
  const col = [];
  const c = new THREE.Color();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const e = new THREE.Vector3();
  const n = new THREE.Vector3();
  const w = new THREE.Vector3();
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
  const mesh = new THREE.Mesh(
    g,
    new THREE.MeshLambertMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
    }),
  );
  mesh.renderOrder = -1;
  return mesh;
}

function applyGeom(mesh, mode) {
  if (!mesh) return;
  mesh.visible = mode !== 'off';
  mesh.material.transparent = mode === 'ghost';
  mesh.material.opacity = mode === 'ghost' ? 0.30 : 1;
  mesh.material.depthWrite = mode !== 'ghost';
  mesh.material.needsUpdate = true;
}

function disposeTree(o) {
  if (!o) return;
  o.traverse((x) => {
    x.geometry?.dispose();
    if (x.material) {
      if (Array.isArray(x.material)) x.material.forEach((m) => m.dispose());
      else x.material.dispose();
    }
  });
}

function makeMarkerGroup(color, radius, ringRadius = 0) {
  const g = new THREE.Group();
  const sphere = new THREE.Mesh(
    new THREE.SphereGeometry(radius, 18, 14),
    new THREE.MeshBasicMaterial({ color, depthTest: false }),
  );
  sphere.renderOrder = 20;
  g.add(sphere);

  // Vertical beacon stem so the point is unmistakable from any angle
  const stemGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 320, 0),
  ]);
  const stem = new THREE.Line(stemGeo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.75, depthTest: false }));
  stem.renderOrder = 19;
  g.add(stem);

  if (ringRadius > 0) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(ringRadius - 18, ringRadius, 40),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: 0.55, depthTest: false }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.renderOrder = 18;
    g.add(ring);
  }
  return g;
}

/**
 * Interactive 3D SM64 Scattershot & Model Evolution Map:
 * - Renders actual SM64 ROM collision geometry (`romGeometry`)
 * - Overlays K=24 parallel 600-frame trajectories for any set of model generations
 * - Animates glowing Mario positions along all 24 arms simultaneously as `stepIdx` changes
 * - Lets the user click directly on the 3D SM64 level mesh to place Start or Goal points!
 */
export default function EvoMap3D({
  zone,
  startPos,
  goalPos,
  refPts,
  showRef,
  layers, // [{ id, color, best_k, arms: [{ k, pts, closed, min_dist }] }]
  stepIdx,
  pickMode, // 'orbit' | 'pickGoal' | 'pickStart'
  goalYOffset,
  startAnchors, // [{ id, pos:[x,y,z] }]
  onPickGoal,
  onPickStart,
  fitKey,
}) {
  const hostRef = useRef(null);
  const stRef = useRef(null);
  const [geomMode, setGeomMode] = useState('solid');
  const [geomErr, setGeomErr] = useState(null);
  const [hoverPos, setHoverPos] = useState(null);

  const pickModeRef = useRef(pickMode);
  pickModeRef.current = pickMode;
  const goalYOffsetRef = useRef(goalYOffset);
  goalYOffsetRef.current = goalYOffset;
  const onPickGoalRef = useRef(onPickGoal);
  onPickGoalRef.current = onPickGoal;
  const onPickStartRef = useRef(onPickStart);
  onPickStartRef.current = onPickStart;
  const geomModeRef = useRef(geomMode);
  geomModeRef.current = geomMode;
  const anchorsRef = useRef(startAnchors);
  anchorsRef.current = startAnchors;

  // 1) Init Three.js scene once
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#0b0e14');

    const camera = new THREE.PerspectiveCamera(48, el.clientWidth / Math.max(1, el.clientHeight), 20, 90000);
    camera.position.set(0, 4500, 6500);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(el.clientWidth, el.clientHeight);
    el.innerHTML = '';
    el.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxDistance = 42000;
    controls.minDistance = 200;

    scene.add(new THREE.AmbientLight(0xffffff, 0.65));
    const dl = new THREE.DirectionalLight(0xffffff, 0.72);
    dl.position.set(0.45, 0.9, 0.35);
    scene.add(dl);
    const dl2 = new THREE.DirectionalLight(0x88aaff, 0.25);
    dl2.position.set(-0.5, -0.4, -0.6);
    scene.add(dl2);

    const geomGroup = new THREE.Group();
    const trailsGroup = new THREE.Group();
    const dotsGroup = new THREE.Group();
    const anchorsGroup = new THREE.Group();
    const markersGroup = new THREE.Group();
    scene.add(geomGroup, trailsGroup, dotsGroup, anchorsGroup, markersGroup);

    const startMarker = makeMarkerGroup('#22d3ee', 85, 160);
    const goalMarker = makeMarkerGroup('#f43f5e', 105, 300);
    const hoverMarker = makeMarkerGroup('#ffffff', 60, 120);
    hoverMarker.visible = false;
    markersGroup.add(startMarker, goalMarker, hoverMarker);

    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let downXY = null;
    let raf = 0;

    const lineMats = [];
    const state = {
      scene, camera, renderer, controls,
      geomGroup, trailsGroup, dotsGroup, anchorsGroup,
      startMarker, goalMarker, hoverMarker,
      geomMesh: null, lineMats,
      fitToPoints(pts) {
        if (!pts.length) return;
        const box = new THREE.Box3();
        for (const p of pts) box.expandByPoint(new THREE.Vector3(p[0], p[1], p[2]));
        const c = box.getCenter(new THREE.Vector3());
        const sz = box.getSize(new THREE.Vector3());
        const span = Math.max(2200, sz.length());
        controls.target.copy(c);
        camera.position.set(c.x + span * 0.55, c.y + span * 0.58, c.z + span * 0.62);
        controls.update();
      },
    };
    stRef.current = state;

    const raycastMesh = (ev) => {
      const mesh = state.geomMesh;
      if (!mesh || !mesh.visible) return null;
      const rect = renderer.domElement.getBoundingClientRect();
      ndc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObject(mesh, false);
      if (!hits.length) return null;
      const p = hits[0].point;
      return [Math.round(p.x), Math.round(p.y), Math.round(p.z)];
    };

    const onPointerDown = (ev) => {
      if (ev.button !== 0) return;
      downXY = [ev.clientX, ev.clientY];
    };

    const onPointerMove = (ev) => {
      const pm = pickModeRef.current;
      if (pm === 'orbit') {
        hoverMarker.visible = false;
        setHoverPos(null);
        return;
      }
      const hit = raycastMesh(ev);
      if (hit) {
        const yOff = pm === 'pickGoal' ? (goalYOffsetRef.current || 0) : 0;
        hoverMarker.position.set(hit[0], hit[1] + yOff, hit[2]);
        hoverMarker.visible = true;
        setHoverPos([hit[0], hit[1] + yOff, hit[2]]);
      } else {
        hoverMarker.visible = false;
        setHoverPos(null);
      }
    };

    const onPointerUp = (ev) => {
      if (ev.button !== 0 || !downXY) return;
      const dx = ev.clientX - downXY[0];
      const dy = ev.clientY - downXY[1];
      downXY = null;
      if (Math.hypot(dx, dy) > 6) return; // User orbited, not clicked!
      const pm = pickModeRef.current;
      if (pm === 'orbit') return;
      const hit = raycastMesh(ev);
      if (!hit) return;
      if (pm === 'pickGoal') {
        const g = [hit[0], hit[1] + (goalYOffsetRef.current || 0), hit[2]];
        onPickGoalRef.current?.(g);
      } else if (pm === 'pickStart') {
        // Snap to nearest real start anchor if available
        const anchors = anchorsRef.current || [];
        if (anchors.length) {
          let best = anchors[0];
          let bestD = Infinity;
          for (const a of anchors) {
            const d = Math.hypot(a.pos[0] - hit[0], a.pos[1] - hit[1], a.pos[2] - hit[2]);
            if (d < bestD) {
              bestD = d;
              best = a;
            }
          }
          onPickStartRef.current?.(best);
        } else {
          onPickStartRef.current?.({ id: null, pos: hit });
        }
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    const ro = new ResizeObserver(() => {
      if (!el.clientWidth || !el.clientHeight) return;
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(el.clientWidth, el.clientHeight);
      for (const m of state.lineMats) m.resolution.set(el.clientWidth, el.clientHeight);
    });
    ro.observe(el);

    const tick = () => {
      raf = requestAnimationFrame(tick);
      controls.update();
      renderer.render(scene, camera);
    };
    tick();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      disposeTree(geomGroup);
      disposeTree(trailsGroup);
      disposeTree(dotsGroup);
      disposeTree(anchorsGroup);
      disposeTree(markersGroup);
      state.lineMats.length = 0;
      controls.dispose();
      renderer.renderLists?.dispose();
      renderer.dispose();
      renderer.forceContextLoss?.();
      stRef.current = null;
    };
  }, []);

  // 2) Load SM64 ROM collision mesh whenever `zone` changes
  useEffect(() => {
    const st = stRef.current;
    if (!st || !zone) return;
    let alive = true;
    setGeomErr(null);
    disposeTree(st.geomGroup);
    st.geomGroup.clear();
    st.geomMesh = null;
    romGeometry(zone >> 8, zone & 0xff)
      .then((d) => {
        if (!alive) return;
        if (!d.t.length) {
          setGeomErr(`No collision geometry for ${zoneName(zone)} (L${zone >> 8}:A${zone & 0xff})`);
          return;
        }
        const mesh = geometryMesh(d);
        applyGeom(mesh, geomModeRef.current);
        st.geomGroup.add(mesh);
        st.geomMesh = mesh;
      })
      .catch((e) => {
        if (alive) setGeomErr(String(e.message ?? e));
      });
    return () => {
      alive = false;
    };
  }, [zone]);

  // 3) Apply geometry visibility mode
  useEffect(() => {
    const st = stRef.current;
    if (st?.geomMesh) applyGeom(st.geomMesh, geomMode);
  }, [geomMode]);

  // 4) Update Start & Goal markers + Start anchor pins
  useEffect(() => {
    const st = stRef.current;
    if (!st) return;
    if (startPos) {
      st.startMarker.visible = true;
      st.startMarker.position.set(startPos[0], startPos[1], startPos[2]);
    } else {
      st.startMarker.visible = false;
    }
    if (goalPos) {
      st.goalMarker.visible = true;
      st.goalMarker.position.set(goalPos[0], goalPos[1], goalPos[2]);
    } else {
      st.goalMarker.visible = false;
    }
  }, [startPos, goalPos]);

  useEffect(() => {
    const st = stRef.current;
    if (!st) return;
    disposeTree(st.anchorsGroup);
    st.anchorsGroup.clear();
    if (pickMode === 'pickStart' && startAnchors?.length) {
      const pos = [];
      for (const a of startAnchors) pos.push(a.pos[0], a.pos[1] + 40, a.pos[2]);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const pts = new THREE.Points(
        g,
        new THREE.PointsMaterial({ color: '#38bdf8', size: 8, sizeAttenuation: false, depthTest: false, transparent: true, opacity: 0.85 }),
      );
      pts.renderOrder = 15;
      st.anchorsGroup.add(pts);
    }
  }, [pickMode, startAnchors]);

  // 5) Rebuild 24-arm scattershot trails whenever layers or refPts change
  useEffect(() => {
    const st = stRef.current;
    if (!st) return;
    disposeTree(st.trailsGroup);
    st.trailsGroup.clear();
    st.lineMats.length = 0;

    const w = st.renderer.domElement.clientWidth || 800;
    const h = st.renderer.domElement.clientHeight || 600;

    // Optional held-out WR reference trajectory (subtle white dashed line)
    if (showRef && refPts?.length > 1) {
      const flat = [];
      for (const p of refPts) flat.push(p[0], p[1] + 25, p[2]);
      const lg = new LineGeometry();
      lg.setPositions(flat);
      const lm = new LineMaterial({ color: 0xffffff, linewidth: 2.2, dashed: true, dashSize: 120, gapSize: 90, opacity: 0.55, transparent: true });
      lm.resolution.set(w, h);
      st.lineMats.push(lm);
      const l2 = new Line2(lg, lm);
      l2.computeLineDistances();
      l2.renderOrder = 4;
      st.trailsGroup.add(l2);
    }

    for (const layer of layers || []) {
      const col = new THREE.Color(layer.color);

      if (layer.anytime) {
        // 1) Persistent anytime search tree / RHEA elite funnel (all historical edges in one fast LineSegments!)
        if (layer.tree_edges?.length >= 6) {
          const gTree = new THREE.BufferGeometry();
          const arr = new Float32Array(layer.tree_edges.length);
          for (let i = 0; i < layer.tree_edges.length; i += 3) {
            arr[i] = layer.tree_edges[i];
            arr[i + 1] = layer.tree_edges[i + 1] + 14;
            arr[i + 2] = layer.tree_edges[i + 2];
          }
          gTree.setAttribute('position', new THREE.BufferAttribute(arr, 3));
          const treeLines = new THREE.LineSegments(
            gTree,
            new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: layers.length > 1 ? 0.38 : 0.54 }),
          );
          treeLines.renderOrder = 4;
          st.trailsGroup.add(treeLines);
        }

        // 2) Active wave / current RHEA generation burst (brighter live fan shooting from `expanded_from`!)
        const burstPos = [];
        for (const arm of layer.recent_arms || []) {
          const pts = arm.pts || [];
          for (let i = 0; i < pts.length - 1; i++) {
            burstPos.push(pts[i][0], pts[i][1] + 22, pts[i][2], pts[i + 1][0], pts[i + 1][1] + 22, pts[i + 1][2]);
          }
        }
        if (burstPos.length) {
          const gB = new THREE.BufferGeometry();
          gB.setAttribute('position', new THREE.Float32BufferAttribute(burstPos, 3));
          const burstLines = new THREE.LineSegments(
            gB,
            new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.65 }),
          );
          burstLines.renderOrder = 6;
          st.trailsGroup.add(burstLines);
        }

        // 3) Active frontier cells / RHEA committed spine checkpoints!
        if (layer.frontier_pts?.length) {
          const fPos = [];
          for (const p of layer.frontier_pts) fPos.push(p[0], p[1] + 28, p[2]);
          const gF = new THREE.BufferGeometry();
          gF.setAttribute('position', new THREE.Float32BufferAttribute(fPos, 3));
          const fPts = new THREE.Points(
            gF,
            new THREE.PointsMaterial({ color: col, size: 6.5, sizeAttenuation: false, transparent: true, opacity: 0.85, depthTest: false }),
          );
          fPts.renderOrder = 9;
          st.trailsGroup.add(fPts);
        }

        // 4) Full-length BEST / FASTEST path from Start -> Closest/Goal as a bold glowing Line2 ribbon!
        if (layer.best_path?.length > 1) {
          const flat = [];
          for (const p of layer.best_path) flat.push(p[0], p[1] + 36, p[2]);
          const lg = new LineGeometry();
          lg.setPositions(flat);
          const lm = new LineMaterial({ color: col.getHex(), linewidth: 4.0, transparent: true, opacity: 0.99 });
          lm.resolution.set(w, h);
          st.lineMats.push(lm);
          const l2 = new Line2(lg, lm);
          l2.renderOrder = 12;
          st.trailsGroup.add(l2);
        }

        // 5) Current expansion / RHEA rolling-horizon head beacon!
        if (layer.expanded_from) {
          const gH = new THREE.BufferGeometry();
          gH.setAttribute('position', new THREE.Float32BufferAttribute([layer.expanded_from[0], layer.expanded_from[1] + 45, layer.expanded_from[2]], 3));
          const hDot = new THREE.Points(
            gH,
            new THREE.PointsMaterial({ color: '#ffffff', size: 12, sizeAttenuation: false, depthTest: false }),
          );
          hDot.renderOrder = 15;
          st.trailsGroup.add(hDot);
        }
        continue;
      }

      // Preset 24-arm 600f scattershot rendering
      const segPos = [];
      for (const arm of layer.arms || []) {
        const pts = arm.pts || [];
        for (let i = 0; i < pts.length - 1; i++) {
          segPos.push(pts[i][0], pts[i][1] + 15, pts[i][2], pts[i + 1][0], pts[i + 1][1] + 15, pts[i + 1][2]);
        }
      }
      if (segPos.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(segPos, 3));
        const mat = new THREE.LineBasicMaterial({
          color: col,
          transparent: true,
          opacity: (layers.length > 1 ? 0.34 : 0.48),
        });
        const lines = new THREE.LineSegments(g, mat);
        lines.renderOrder = 5;
        st.trailsGroup.add(lines);
      }

      // Highlight the BEST arm as a bold Line2 ribbon!
      const bestArm = (layer.arms || [])[layer.best_k ?? 0];
      if (bestArm?.pts?.length > 1) {
        const flat = [];
        for (const p of bestArm.pts) flat.push(p[0], p[1] + 30, p[2]);
        const lg = new LineGeometry();
        lg.setPositions(flat);
        const lm = new LineMaterial({ color: col.getHex(), linewidth: 3.6, transparent: true, opacity: 0.98 });
        lm.resolution.set(w, h);
        st.lineMats.push(lm);
        const l2 = new Line2(lg, lm);
        l2.renderOrder = 10;
        st.trailsGroup.add(l2);
      }
    }
  }, [layers, refPts, showRef]);

  // 6) Update animated glowing Mario dots at current `stepIdx` across all 24 arms!
  useEffect(() => {
    const st = stRef.current;
    if (!st) return;
    disposeTree(st.dotsGroup);
    st.dotsGroup.clear();
    for (const layer of layers || []) {
      const ptsPos = [];
      for (const arm of layer.arms || []) {
        const pts = arm.pts || [];
        if (!pts.length) continue;
        const p = pts[Math.min(stepIdx, pts.length - 1)];
        ptsPos.push(p[0], p[1] + 35, p[2]);
      }
      if (ptsPos.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(ptsPos, 3));
        const pObj = new THREE.Points(
          g,
          new THREE.PointsMaterial({ color: layer.color, size: 10, sizeAttenuation: false, depthTest: false }),
        );
        pObj.renderOrder = 16;
        st.dotsGroup.add(pObj);
      }
    }
  }, [layers, stepIdx]);

  // 7) Fit camera when task/zone/fitKey changes
  useEffect(() => {
    const st = stRef.current;
    if (!st) return;
    const pts = [];
    if (startPos) pts.push(startPos);
    if (goalPos) pts.push(goalPos);
    for (const layer of layers || []) {
      const ba = (layer.arms || [])[layer.best_k ?? 0];
      if (ba?.pts) for (let i = 0; i < ba.pts.length; i += 8) pts.push(ba.pts[i]);
    }
    if (pts.length) st.fitToPoints(pts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zone, fitKey]);

  const cycleGeom = () => setGeomMode((m) => (m === 'solid' ? 'ghost' : m === 'ghost' ? 'off' : 'solid'));

  return (
    <div className="evo-map-wrap">
      <div
        ref={hostRef}
        className="evo-map-canvas"
        style={{ cursor: pickMode === 'orbit' ? 'grab' : 'crosshair' }}
      />
      <div className="evo-map-banner">
        <div>
          <b>{zone ? zoneName(zone) : 'SM64 3D Arena'}</b>
          {pickMode === 'pickGoal' && <span style={{ color: '#f87171', marginLeft: 8 }}>● Click anywhere on level to set GOAL &amp; sample!</span>}
          {pickMode === 'pickStart' && <span style={{ color: '#22d3ee', marginLeft: 8 }}>● Click level (or cyan pins) to snap START!</span>}
          {pickMode === 'orbit' && <span style={{ color: '#93a1be', marginLeft: 8 }}>Drag to orbit · Scroll to zoom</span>}
        </div>
        {hoverPos && (
          <div style={{ fontSize: 11, color: '#cbd5e1', marginTop: 2 }}>
            Cursor: ({hoverPos[0]}, {hoverPos[1]}, {hoverPos[2]})
          </div>
        )}
        {geomErr && <div className="evo-status-err">ROM geometry: {geomErr}</div>}
      </div>
      <div className="evo-map-hud">
        <button onClick={cycleGeom}>Geometry: {geomMode}</button>
        <button
          onClick={() => {
            const pts = [];
            if (startPos) pts.push(startPos);
            if (goalPos) pts.push(goalPos);
            stRef.current?.fitToPoints(pts);
          }}
        >
          Fit view
        </button>
      </div>
    </div>
  );
}
