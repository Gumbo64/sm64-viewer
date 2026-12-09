import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { romGeometry } from '../tree/romGeometry';
import { nameColor } from '../oss/zones';
import {
  formatClock,
  formatLevelArea,
  formatNum,
  getFacetVolumeInfo,
  kindColor,
} from './api';
import { colorForTime, hexForTime } from './venturiData';

const VIRIDIS = ['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6ece58', '#b5de2b', '#fde725'].map(
  (c) => new THREE.Color(c),
);
const REDCOIN_RAMP = ['#2563eb', '#f97316', '#ef4444', '#dc2626', '#f43f5e', '#ec4899', '#eab308', '#facc15', '#fef08a'].map(
  (c) => new THREE.Color(c),
);
const STAR_PALETTE = [
  '#64748b', '#38bdf8', '#22d3ee', '#34d399', '#a3e635',
  '#facc15', '#fbbf24', '#fb923c', '#f87171', '#f472b6',
  '#c084fc', '#a78bfa', '#818cf8', '#60a5fa', '#2dd4bf',
  '#4ade80', '#fde047',
].map((c) => new THREE.Color(c));
const GREY = new THREE.Color('#475569');

function sampleRampInto(stops, t, out) {
  const x = Math.max(0, Math.min(1, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  return out.copy(stops[i]).lerp(stops[i + 1], x - i);
}

const BUSY_TINT = new THREE.Color('#e2e8f0');

function surfaceColor(type, ny) {
  if (/PAINTING/.test(type)) return '#c9a227';
  if (/BURNING/.test(type)) return '#b8442e';
  if (/WATER/.test(type)) return '#2f6fb0';
  if (/WARP/.test(type)) return '#8a5cc7';
  if (/HANGABLE/.test(type)) return '#4f8a6a';
  if (/SLIPPERY/.test(type) && !/NOT_SLIPPERY/.test(type)) return ny > 0.5 ? '#7d8fae' : '#4a5670';
  return ny > 0.5 ? '#6b7486' : ny < -0.5 ? '#2a2f3b' : '#454c5c';
}

function buildLevelMesh(d) {
  const { v, t: tri } = d;
  if (!tri || !tri.length) return null;
  const floorPos = [];
  const floorCol = [];
  const wallPos = [];
  const wallCol = [];
  const c = new THREE.Color();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const e = new THREE.Vector3();
  const n = new THREE.Vector3();
  const w = new THREE.Vector3();

  for (let i = 0; i < tri.length / 3; i++) {
    const type = d.types[d.s[i]] ?? '';
    if (/DEATH_PLANE/.test(type)) continue;
    const i0 = tri[3 * i];
    const i1 = tri[3 * i + 1];
    const i2 = tri[3 * i + 2];
    a.set(v[3 * i0], v[3 * i0 + 1], v[3 * i0 + 2]);
    b.set(v[3 * i1], v[3 * i1 + 1], v[3 * i1 + 2]);
    e.set(v[3 * i2], v[3 * i2 + 1], v[3 * i2 + 2]);
    n.subVectors(b, a).cross(w.subVectors(e, a)).normalize();
    c.set(surfaceColor(type, n.y));
    const targetPos = n.y > 0.5 ? floorPos : wallPos;
    const targetCol = n.y > 0.5 ? floorCol : wallCol;
    for (const p of [a, b, e]) {
      targetPos.push(p.x, p.y, p.z);
      targetCol.push(c.r, c.g, c.b);
    }
  }
  const group = new THREE.Group();
  let floorMesh = null;
  let wallMesh = null;

  if (floorPos.length > 0) {
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute(floorPos, 3));
    fg.setAttribute('color', new THREE.Float32BufferAttribute(floorCol, 3));
    fg.computeVertexNormals();
    const fMat = new THREE.MeshLambertMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.65,
      depthWrite: true,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
    });
    floorMesh = new THREE.Mesh(fg, fMat);
    floorMesh.renderOrder = -2;
    group.add(floorMesh);
  }

  if (wallPos.length > 0) {
    const wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.Float32BufferAttribute(wallPos, 3));
    wg.setAttribute('color', new THREE.Float32BufferAttribute(wallCol, 3));
    wg.computeVertexNormals();
    // FrontSide backface-culls outer walls on enclosed towers (TTC, HMC, BBH, Castle)
    // and ultra-light translucency prevents stacked wall layers from occluding routes/Lenses!
    const wMat = new THREE.MeshLambertMaterial({
      vertexColors: true,
      side: THREE.FrontSide,
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
    });
    wallMesh = new THREE.Mesh(wg, wMat);
    wallMesh.renderOrder = -3;
    group.add(wallMesh);
  }

  for (const [x1, z1, x2, z2, y] of d.water ?? []) {
    const water = new THREE.Mesh(
      new THREE.PlaneGeometry(Math.abs(x2 - x1), Math.abs(z2 - z1)),
      new THREE.MeshBasicMaterial({
        color: 0x3d8bd9,
        transparent: true,
        opacity: 0.22,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    water.rotation.x = -Math.PI / 2;
    water.position.set((x1 + x2) / 2, y, (z1 + z2) / 2);
    group.add(water);
  }
  group.renderOrder = -2;
  group.userData.surfaceMesh = floorMesh || wallMesh;
  group.userData.floorMesh = floorMesh;
  group.userData.wallMesh = wallMesh;
  return group;
}

function disposeGroup(group) {
  if (!group) return;
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    child.traverse((o) => {
      o.geometry?.dispose();
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (m.map && m.map._oss2Owned) m.map.dispose();
          m.dispose();
        }
      }
    });
  }
}

function makeCirclePointTexture() {
  const sz = 64;
  const cv = document.createElement('canvas');
  cv.width = sz;
  cv.height = sz;
  const ctx = cv.getContext('2d');
  const grad = ctx.createRadialGradient(sz / 2, sz / 2, 2, sz / 2, sz / 2, sz / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.92)');
  grad.addColorStop(0.85, 'rgba(255,255,255,0.35)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, sz, sz);
  const tex = new THREE.CanvasTexture(cv);
  tex._oss2Owned = false;
  return tex;
}

function makeLabelSprite(text, accentHex, subtext = '') {
  const cv = document.createElement('canvas');
  const ctx = cv.getContext('2d');
  ctx.font = 'bold 26px ui-sans-serif, system-ui, sans-serif';
  const tw = Math.ceil(ctx.measureText(text).width);
  ctx.font = '600 18px ui-monospace, Menlo, monospace';
  const sw = subtext ? Math.ceil(ctx.measureText(subtext).width) : 0;
  const w = Math.max(120, Math.max(tw, sw) + 34);
  const h = subtext ? 68 : 44;
  cv.width = w;
  cv.height = h;

  // Rounded dark badge
  const r = 10;
  ctx.fillStyle = 'rgba(10, 14, 24, 0.88)';
  ctx.beginPath();
  ctx.roundRect(2, 2, w - 4, h - 4, r);
  ctx.fill();
  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 26px ui-sans-serif, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, subtext ? 24 : h / 2);

  if (subtext) {
    ctx.fillStyle = accentHex;
    ctx.font = '600 18px ui-monospace, Menlo, monospace';
    ctx.fillText(subtext, w / 2, 50);
  }

  const tex = new THREE.CanvasTexture(cv);
  tex._oss2Owned = true;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
  const sp = new THREE.Sprite(mat);
  sp.scale.set(w * 2.1, h * 2.1, 1);
  sp.renderOrder = 30;
  return sp;
}

function buildStageGridHelper(bounds, gridLog2, colorHex) {
  const [x0, y0, z0, x1, , z1] = bounds;
  const step = 1 << (gridLog2 || 8);
  const gx0 = Math.floor(x0 / step) * step;
  const gx1 = Math.ceil(x1 / step) * step;
  const gz0 = Math.floor(z0 / step) * step;
  const gz1 = Math.ceil(z1 / step) * step;
  // Cap line count to avoid massive geometry on huge spans while keeping square cells
  const nx = Math.max(1, Math.round((gx1 - gx0) / step));
  const nz = Math.max(1, Math.round((gz1 - gz0) / step));
  const stride = Math.max(1, Math.ceil(Math.max(nx, nz) / 48));
  const stepStride = step * stride;
  const pts = [];
  const y = y0 - 8;
  for (let x = gx0; x < gx1; x += stepStride) {
    pts.push(x, y, gz0, x, y, gz1);
  }
  pts.push(gx1, y, gz0, gx1, y, gz1);
  for (let z = gz0; z < gz1; z += stepStride) {
    pts.push(gx0, y, z, gx1, y, z);
  }
  pts.push(gx0, y, gz1, gx1, y, gz1);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return new THREE.LineSegments(
    geo,
    new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.38, depthWrite: false }),
  );
}

export default function Oss2Map3D({
  level,
  area,
  cells,
  lineage,
  facetsInLevel,
  toggles,
  geomMode = 'solid',
  onCycleGeom,
  onFit,
  selectedFacetId,
  selectedCell,
  onSelectFacet,
  onSelectCell,
  focusRequest, // { id, center, radius, seq, level?, area? }
  fitSeq,
  stageNameById,
  selectedStar = null,
  starRouteSegments = [],
  unionRoutes = [],
  starLensMarkers = [],
  activeSample = null,
  onJumpLens = null,
  routeOverlay = null,
  romWarning = null,
  romSeq = 0,
  isMobile = false,
  gateMarkers = null,
  onSelectGateMarker = null,
}) {
  const hostRef = useRef(null);
  const threeRef = useRef(null);
  const [geomStatus, setGeomStatus] = useState('idle'); // idle | loading | ready | none | err
  const [noGl, setNoGl] = useState(false);
  const [hoverInfo, setHoverInfo] = useState(null);

  const onSelectFacetRef = useRef(onSelectFacet);
  onSelectFacetRef.current = onSelectFacet;
  const onSelectCellRef = useRef(onSelectCell);
  onSelectCellRef.current = onSelectCell;
  const onJumpLensRef = useRef(onJumpLens);
  onJumpLensRef.current = onJumpLens;
  const onSelectGateMarkerRef = useRef(onSelectGateMarker);
  onSelectGateMarkerRef.current = onSelectGateMarker;
  const levelKeyRef = useRef(`${level}:${area || 1}`);
  levelKeyRef.current = `${level}:${area || 1}`;

  // Filtered cells according to toggles
  const filteredCells = useMemo(() => {
    if (!cells || !cells.length || !toggles.showCells) return [];
    return cells.filter((c) => {
      if (!toggles.showBusy && c.busy) return false;
      if (toggles.redCoinsOnly && !(c.red_coins > 0)) return false;
      return true;
    });
  }, [cells, toggles.showCells, toggles.showBusy, toggles.redCoinsOnly]);

  const cellById = useMemo(() => {
    const m = new Map();
    for (const c of cells || []) m.set(c.id, c);
    return m;
  }, [cells]);

  // 1. Initialize Three.js scene once
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#070a10');

    const camera = new THREE.PerspectiveCamera(50, el.clientWidth / Math.max(1, el.clientHeight), 1, 1e6);
    camera.position.set(0, 4800, 6800);

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    } catch {
      // No WebGL: the panels still work; the 3D view says why it's empty (as in the other SM64 views).
      setNoGl(true);
      renderer = { domElement: document.createElement('canvas'), setSize() {}, setPixelRatio() {}, render() {}, dispose() {} };
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(Math.max(1, el.clientWidth), Math.max(1, el.clientHeight), false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    el.innerHTML = '';
    el.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    // Allow full 3D navigation across tall vertical courses like TTC (y = -5211..+7152),
    // RR, BitS, HMC, THI: screen-space panning moves freely UP & DOWN (on both mouse & touch!),
    // full vertical orbit allows looking up from underneath platforms, and generous zoom limits.
    controls.screenSpacePanning = true;
    controls.minPolarAngle = 0.02;
    controls.maxPolarAngle = Math.PI * 0.98;
    controls.minDistance = 40;
    controls.maxDistance = 120000;
    controls.zoomToCursor = true;
    controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    renderer.domElement.style.touchAction = 'none';
    const noAutoscroll = (e) => {
      if (e.button === 1) e.preventDefault();
    };
    renderer.domElement.addEventListener('mousedown', noAutoscroll);

    scene.add(new THREE.AmbientLight(0xffffff, 0.72));
    const dl1 = new THREE.DirectionalLight(0xffffff, 0.72);
    dl1.position.set(0.45, 0.9, 0.35);
    scene.add(dl1);
    const dl2 = new THREE.DirectionalLight(0x88b0ff, 0.3);
    dl2.position.set(-0.55, -0.35, -0.55);
    scene.add(dl2);

    const geomGroup = new THREE.Group();
    const volumesGroup = new THREE.Group();
    const cellsGroup = new THREE.Group();
    const lineageGroup = new THREE.Group();
    const routeGroup = new THREE.Group();
    const gatesGroup = new THREE.Group();
    const cursorGroup = new THREE.Group();
    const selectionGroup = new THREE.Group();
    scene.add(geomGroup, volumesGroup, cellsGroup, lineageGroup, routeGroup, gatesGroup, cursorGroup, selectionGroup);

    const pointTex = makeCirclePointTexture();
    const raycaster = new THREE.Raycaster();
    raycaster.params.Points.threshold = 130;
    const ndc = new THREE.Vector2();

    const state = {
      scene,
      camera,
      renderer,
      controls,
      geomGroup,
      volumesGroup,
      cellsGroup,
      lineageGroup,
      routeGroup,
      gatesGroup,
      cursorGroup,
      selectionGroup,
      pointTex,
      geomMesh: null,
      focusedForLevel: null,
      pickableVolumes: [], // [{ mesh, node, info }]
      pickableLensMarkers: [], // [{ mesh, marker }]
      pickableGateMarkers: [], // [{ mesh, marker }]
      pointsObj: null,
      pointsCells: [],
      lineMats: [],
      routeLineMats: [],
      pulseMeshes: [],
      fitCamera(box) {
        if (!box || box.isEmpty()) return;
        const c = box.getCenter(new THREE.Vector3());
        const sz = box.getSize(new THREE.Vector3());
        const r = Math.max(500, sz.x, sz.y, sz.z);
        controls.target.copy(c);
        camera.position.set(c.x, c.y + r * 0.65, c.z + r * 0.9);
        camera.near = Math.max(5, Math.min(25, r / 1000));
        camera.far = Math.max(150000, r * 50);
        camera.updateProjectionMatrix();
        controls.update();
        raycaster.params.Points.threshold = Math.max(30, r / 150);
      },
      focusPoint(center, radius = 900) {
        const c = new THREE.Vector3(center[0], center[1], center[2]);
        const r = Math.max(320, Math.min(4000, radius * 1.6));
        controls.target.copy(c);
        camera.position.set(c.x, c.y + r * 0.55, c.z + r * 0.85);
        camera.near = Math.max(2, Math.min(20, r / 1000));
        camera.far = Math.max(150000, r * 50);
        camera.updateProjectionMatrix();
        controls.update();
      },
    };
    threeRef.current = state;

    let downXY = null;
    const setNdc = (ev) => {
      const rect = renderer.domElement.getBoundingClientRect();
      ndc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      return rect;
    };

    const onPointerDown = (ev) => {
      if (ev.button === 0) downXY = [ev.clientX, ev.clientY];
      renderer.domElement.style.cursor = 'grabbing';
      setHoverInfo(null);
    };

    let lastHoverTs = 0;
    let lastHoverKey = '';
    const onPointerMove = (ev) => {
      if (ev.buttons) {
        renderer.domElement.style.cursor = 'grabbing';
        if (lastHoverKey) {
          lastHoverKey = '';
          setHoverInfo(null);
        }
        return;
      }
      const now = performance.now();
      if (now - lastHoverTs < 45) return;
      lastHoverTs = now;

      const rect = setNdc(ev);
      raycaster.setFromCamera(ndc, camera);
      const gateMeshes = state.pickableGateMarkers.map((m) => m.mesh);
      if (gateMeshes.length) {
        const ghits = raycaster.intersectObjects(gateMeshes, false);
        if (ghits.length) {
          const gm = ghits[0].object.userData?.venturiGateMarker;
          if (gm) {
            renderer.domElement.style.cursor = 'pointer';
            const hk = `gm:${gm.kind}:${gm.frame}:${gm.label}`;
            if (hk !== lastHoverKey) {
              lastHoverKey = hk;
              setHoverInfo({
                x: ev.clientX - rect.left,
                y: ev.clientY - rect.top,
                type: 'gate_marker',
                marker: gm,
              });
            }
            return;
          }
        }
      }
      const markerMeshes = state.pickableLensMarkers.map((m) => m.mesh);
      if (markerMeshes.length) {
        const mhits = raycaster.intersectObjects(markerMeshes, false);
        if (mhits.length) {
          const mk = mhits[0].object.userData?.venturiLensMarker;
          if (mk) {
            renderer.domElement.style.cursor = 'pointer';
            const hk = `lm:${mk.id}:${mk.frame}`;
            if (hk !== lastHoverKey) {
              lastHoverKey = hk;
              setHoverInfo({
                x: ev.clientX - rect.left,
                y: ev.clientY - rect.top,
                type: 'lens_marker',
                marker: mk,
              });
            }
            return;
          }
        }
      }
      const volMeshes = state.pickableVolumes.map((v) => v.mesh);
      if (volMeshes.length) {
        const hits = raycaster.intersectObjects(volMeshes, false);
        if (hits.length) {
          const hitObj = hits[0].object;
          const meta = hitObj.userData?.oss2Facet;
          if (meta) {
            renderer.domElement.style.cursor = 'pointer';
            const hk = `f:${meta.id}`;
            if (hk !== lastHoverKey) {
              lastHoverKey = hk;
              setHoverInfo({
                x: ev.clientX - rect.left,
                y: ev.clientY - rect.top,
                type: 'facet',
                node: meta,
              });
            }
            return;
          }
        }
      }
      if (state.pointsObj && state.pointsCells.length) {
        const phits = raycaster.intersectObject(state.pointsObj, false);
        if (phits.length) {
          const idx = phits[0].index;
          const cell = state.pointsCells[idx];
          if (cell) {
            renderer.domElement.style.cursor = 'pointer';
            const hk = `c:${cell.id}`;
            if (hk !== lastHoverKey) {
              lastHoverKey = hk;
              setHoverInfo({
                x: ev.clientX - rect.left,
                y: ev.clientY - rect.top,
                type: 'cell',
                cell,
              });
            }
            return;
          }
        }
      }
      renderer.domElement.style.cursor = 'grab';
      if (lastHoverKey) {
        lastHoverKey = '';
        setHoverInfo(null);
      }
    };

    const onPointerUp = (ev) => {
      if (!ev.buttons) renderer.domElement.style.cursor = 'grab';
      if (ev.button !== 0 || !downXY) return;
      const distSq = (ev.clientX - downXY[0]) ** 2 + (ev.clientY - downXY[1]) ** 2;
      downXY = null;
      if (distSq > 16) return; // dragged to pan

      setNdc(ev);
      raycaster.setFromCamera(ndc, camera);

      // 0a. Check 3D Gate / Critical Divergence / 0f Manip pins first
      const gateMeshes = state.pickableGateMarkers.map((m) => m.mesh);
      if (gateMeshes.length) {
        const ghits = raycaster.intersectObjects(gateMeshes, false);
        if (ghits.length) {
          const gm = ghits[0].object.userData?.venturiGateMarker;
          if (gm) {
            onSelectGateMarkerRef.current?.(gm);
            return;
          }
        }
      }

      // 0. Check Venturi Lens first-entry beacons on the route first
      const markerMeshes = state.pickableLensMarkers.map((m) => m.mesh);
      if (markerMeshes.length) {
        const mhits = raycaster.intersectObjects(markerMeshes, false);
        if (mhits.length) {
          const mk = mhits[0].object.userData?.venturiLensMarker;
          if (mk) {
            onJumpLensRef.current?.(mk.id);
            return;
          }
        }
      }

      // 1. Check 3D Lens volumes (pick closest hit)
      const volMeshes = state.pickableVolumes.map((v) => v.mesh);
      if (volMeshes.length) {
        const hits = raycaster.intersectObjects(volMeshes, false);
        if (hits.length) {
          const meta = hits[0].object.userData?.oss2Facet;
          if (meta) {
            onSelectFacetRef.current?.(meta.id);
            return;
          }
        }
      }

      // 2. Check Atlas cell points
      if (state.pointsObj && state.pointsCells.length) {
        const phits = raycaster.intersectObject(state.pointsObj, false);
        if (phits.length) {
          const cell = state.pointsCells[phits[0].index];
          if (cell) {
            onSelectCellRef.current?.(cell);
            return;
          }
        }
      }
    };

    const onPointerLeave = () => {
      renderer.domElement.style.cursor = 'grab';
      setHoverInfo(null);
    };

    renderer.domElement.style.cursor = 'grab';
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);

    let orientRaf = 0;
    const syncSize = () => {
      const w = Math.max(1, Math.round(el.clientWidth));
      const h = Math.max(1, Math.round(el.clientHeight));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(dpr);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      for (const m of state.lineMats) m.resolution.set(w, h);
      for (const m of state.routeLineMats) m.resolution.set(w, h);
    };
    const onOrientationOrResize = () => {
      syncSize();
      cancelAnimationFrame(orientRaf);
      orientRaf = requestAnimationFrame(syncSize);
    };
    const ro = new ResizeObserver(syncSize);
    ro.observe(el);
    window.addEventListener('resize', onOrientationOrResize);
    window.addEventListener('orientationchange', onOrientationOrResize);

    let raf = 0;
    const clock = new THREE.Clock();
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const t = clock.getElapsedTime();
      if (state.pulseMeshes.length) {
        const s = 1 + Math.sin(t * 4.2) * 0.045;
        for (const m of state.pulseMeshes) m.scale.setScalar(s);
      }
      controls.update();
      if (typeof window !== 'undefined') {
        window.__venturiCamera = {
          pos: [Math.round(camera.position.x), Math.round(camera.position.y), Math.round(camera.position.z)],
          target: [Math.round(controls.target.x), Math.round(controls.target.y), Math.round(controls.target.z)],
          screenSpacePanning: controls.screenSpacePanning,
          minPolarAngle: controls.minPolarAngle,
          maxPolarAngle: controls.maxPolarAngle,
          minDistance: controls.minDistance,
          maxDistance: controls.maxDistance,
          far: camera.far,
          near: camera.near,
          setPose(pos, tgt) {
            camera.position.set(pos[0], pos[1], pos[2]);
            controls.target.set(tgt[0], tgt[1], tgt[2]);
            controls.update();
          },
        };
      }
      renderer.render(scene, camera);
    };
    tick();

    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(orientRaf);
      ro.disconnect();
      window.removeEventListener('resize', onOrientationOrResize);
      window.removeEventListener('orientationchange', onOrientationOrResize);
      renderer.domElement.removeEventListener('mousedown', noAutoscroll);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      disposeGroup(geomGroup);
      disposeGroup(volumesGroup);
      disposeGroup(cellsGroup);
      disposeGroup(lineageGroup);
      disposeGroup(routeGroup);
      disposeGroup(gatesGroup);
      disposeGroup(cursorGroup);
      disposeGroup(selectionGroup);
      pointTex.dispose();
      controls.dispose();
      renderer.dispose();
      threeRef.current = null;
    };
  }, []);

  // 2. Load SM64 ROM level collision geometry when level/area changes
  useEffect(() => {
    const st = threeRef.current;
    if (!st || level == null) return;
    let cancelled = false;
    const key = `${level}:${area || 1}`;
    disposeGroup(st.geomGroup);
    st.geomMesh = null;
    setGeomStatus('loading');

    romGeometry(level, area || 1)
      .then((d) => {
        if (cancelled) return;
        const mesh = buildLevelMesh(d);
        if (!mesh) {
          setGeomStatus('none');
          return;
        }
        st.geomGroup.add(mesh);
        st.geomMesh = mesh;
        setGeomStatus('ready');
        // Fit camera to level geometry unless an explicit focus already targeted this level
        if (st.focusedForLevel !== key) {
          const box = new THREE.Box3().setFromObject(mesh);
          if (!box.isEmpty()) st.fitCamera(box);
        }
      })
      .catch(() => {
        if (!cancelled) setGeomStatus('err');
      });

    return () => {
      cancelled = true;
    };
  }, [level, area, romSeq]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.__venturiMapDebug = {
        ...(window.__venturiMapDebug || {}),
        geomStatus,
      };
    }
  }, [geomStatus]);

  // 3. Apply level geometry opacity, X-Ray wall backface culling, and wireframe toggles
  useEffect(() => {
    const st = threeRef.current;
    if (!st || !st.geomMesh) return;
    const op = toggles.levelOpacity;
    const xray = toggles.xrayWalls !== false;
    st.geomMesh.visible = op > 0.01;

    const floorMat = st.geomMesh.userData?.floorMesh?.material;
    const wallMat = st.geomMesh.userData?.wallMesh?.material;
    const floorOp = xray ? Math.min(0.68, op * 0.72) : op;
    const wallOp = xray ? Math.min(0.2, op * 0.22) : Math.min(0.65, op * 0.65);

    if (floorMat) {
      floorMat.side = THREE.DoubleSide;
      floorMat.transparent = floorOp < 0.99;
      floorMat.opacity = floorOp;
      floorMat.depthWrite = floorOp >= 0.55;
      floorMat.wireframe = Boolean(toggles.levelWireframe);
      floorMat.needsUpdate = true;
    }
    if (wallMat) {
      wallMat.side = THREE.FrontSide;
      wallMat.transparent = true;
      wallMat.opacity = wallOp;
      wallMat.depthWrite = !xray && wallOp >= 0.85;
      wallMat.wireframe = Boolean(toggles.levelWireframe);
      wallMat.needsUpdate = true;
    }

    if (typeof window !== 'undefined') {
      window.__venturiMapDebug = {
        ...(window.__venturiMapDebug || {}),
        xrayWalls: xray,
        floorOpacity: Number(floorOp.toFixed(3)),
        wallOpacity: Number(wallOp.toFixed(3)),
        wallSide: wallMat?.side ?? null,
      };
    }
  }, [toggles.levelOpacity, toggles.levelWireframe, toggles.xrayWalls, geomStatus]);

  // 4. Rebuild semi-transparent 3D Facet Volumes
  useEffect(() => {
    const st = threeRef.current;
    if (!st) return;
    disposeGroup(st.volumesGroup);
    st.pickableVolumes = [];
    st.pulseMeshes = [];

    const opacity = toggles.volumeOpacity;

    for (const node of facetsInLevel || []) {
      const info = getFacetVolumeInfo(node);
      if (!info) continue;

      const isSelected = node.id === selectedFacetId;
      const colorHex = kindColor(node.kind);
      const color = new THREE.Color(colorHex);
      const cellsCount = node.stats?.cells || 0;

      // Visibility filters by volume kind
      if (info.type === 'lens_sphere' || info.type === 'lens_box') {
        if (!toggles.showLens) continue;
      } else if (info.type === 'side_plane') {
        if (!toggles.showSide) continue;
      } else if (info.type === 'stage_bounds') {
        if (!toggles.showStageGrid) continue;
      } else if (info.type === 'quest_marker') {
        if (!toggles.showQuest) continue;
      }

      const grp = new THREE.Group();

      if (info.type === 'lens_sphere') {
        const [cx, cy, cz] = info.center;
        grp.position.set(cx, cy, cz);
        const geo = new THREE.SphereGeometry(info.radius, 28, 20);
        const mat = new THREE.MeshPhongMaterial({
          color,
          emissive: isSelected ? color : new THREE.Color('#000000'),
          emissiveIntensity: isSelected ? 0.55 : 0.12,
          transparent: true,
          opacity: isSelected ? Math.min(0.62, opacity + 0.22) : opacity,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.renderOrder = isSelected ? 14 : 6;
        mesh.userData.oss2Facet = node;
        grp.add(mesh);
        st.pickableVolumes.push({ mesh, node, info });

        if (toggles.showWireframes || isSelected) {
          const tmpSph = new THREE.SphereGeometry(info.radius * 1.003, 18, 12);
          const wfGeo = new THREE.WireframeGeometry(tmpSph);
          tmpSph.dispose();
          const wf = new THREE.LineSegments(
            wfGeo,
            new THREE.LineBasicMaterial({
              color: isSelected ? '#ffffff' : colorHex,
              transparent: true,
              opacity: isSelected ? 0.95 : 0.45,
              depthWrite: false,
            }),
          );
          wf.renderOrder = 15;
          grp.add(wf);
          if (isSelected) st.pulseMeshes.push(wf);
        }

        // Center beacon
        const core = new THREE.Mesh(
          new THREE.SphereGeometry(Math.max(35, Math.min(90, info.radius * 0.12)), 14, 10),
          new THREE.MeshBasicMaterial({ color: isSelected ? '#ffffff' : colorHex }),
        );
        grp.add(core);

        if (toggles.showLabels) {
          const lbl = makeLabelSprite(node.name, colorHex, cellsCount > 0 ? `${formatNum(cellsCount)} cells` : 'Lens');
          lbl.position.set(0, info.radius + 140, 0);
          grp.add(lbl);
        }
      } else if (info.type === 'lens_box') {
        const [cx, cy, cz] = info.center;
        const sx = Math.max(40, Math.abs(info.max[0] - info.min[0]));
        const sy = Math.max(40, Math.abs(info.max[1] - info.min[1]));
        const sz = Math.max(40, Math.abs(info.max[2] - info.min[2]));
        grp.position.set(cx, cy, cz);
        const geo = new THREE.BoxGeometry(sx, sy, sz);
        const mat = new THREE.MeshPhongMaterial({
          color,
          emissive: isSelected ? color : new THREE.Color('#000000'),
          emissiveIntensity: isSelected ? 0.5 : 0.1,
          transparent: true,
          opacity: isSelected ? Math.min(0.6, opacity + 0.2) : opacity,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.userData.oss2Facet = node;
        mesh.renderOrder = 6;
        grp.add(mesh);
        st.pickableVolumes.push({ mesh, node, info });

        if (toggles.showWireframes || isSelected) {
          const edges = new THREE.LineSegments(
            new THREE.EdgesGeometry(geo),
            new THREE.LineBasicMaterial({ color: isSelected ? '#ffffff' : colorHex, transparent: true, opacity: isSelected ? 1 : 0.65 }),
          );
          grp.add(edges);
          if (isSelected) st.pulseMeshes.push(edges);
        }
        if (toggles.showLabels) {
          const lbl = makeLabelSprite(node.name, colorHex, cellsCount > 0 ? `${formatNum(cellsCount)} cells` : 'Lens Box');
          lbl.position.set(0, sy * 0.5 + 140, 0);
          grp.add(lbl);
        }
      } else if (info.type === 'side_plane') {
        const [px, py, pz] = info.center;
        const nVec = new THREE.Vector3(info.normal[0], info.normal[1], info.normal[2]).normalize();
        const r = info.radius;
        grp.position.set(px, py, pz);

        const discGeo = new THREE.CircleGeometry(r, 40);
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), nVec);
        const discMat = new THREE.MeshPhongMaterial({
          color,
          emissive: isSelected ? color : new THREE.Color('#000000'),
          emissiveIntensity: isSelected ? 0.55 : 0.15,
          transparent: true,
          opacity: isSelected ? Math.min(0.65, opacity + 0.22) : Math.max(0.14, opacity * 0.95),
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const disc = new THREE.Mesh(discGeo, discMat);
        disc.quaternion.copy(q);
        disc.renderOrder = isSelected ? 14 : 7;
        disc.userData.oss2Facet = node;
        grp.add(disc);
        st.pickableVolumes.push({ mesh: disc, node, info });

        // Perimeter ring
        const ringGeo = new THREE.RingGeometry(r * 0.96, r, 48);
        const ring = new THREE.Mesh(
          ringGeo,
          new THREE.MeshBasicMaterial({
            color: isSelected ? '#ffffff' : colorHex,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: isSelected ? 1.0 : 0.72,
            depthWrite: false,
          }),
        );
        ring.quaternion.copy(q);
        ring.renderOrder = 15;
        grp.add(ring);
        if (isSelected) st.pulseMeshes.push(ring);

        // Positive half-space arrow (+normal, bright green/gold)
        const arrowLen = Math.min(1100, Math.max(420, r * 0.6));
        const posArrow = new THREE.ArrowHelper(
          nVec,
          new THREE.Vector3(0, 0, 0),
          arrowLen,
          isSelected ? 0xffffff : 0x34d399,
          Math.min(220, arrowLen * 0.28),
          Math.min(130, arrowLen * 0.16),
        );
        grp.add(posArrow);

        // Subtle negative half-space stub (-normal, red)
        const negArrow = new THREE.ArrowHelper(
          nVec.clone().negate(),
          new THREE.Vector3(0, 0, 0),
          arrowLen * 0.42,
          0xf43f5e,
          Math.min(110, arrowLen * 0.16),
          Math.min(75, arrowLen * 0.1),
        );
        grp.add(negArrow);

        if (toggles.showLabels) {
          const lbl = makeLabelSprite(node.name, colorHex, cellsCount > 0 ? `${formatNum(cellsCount)} cells` : 'Side (+n)');
          lbl.position.set(0, Math.min(r * 0.65, 650) + 120, 0);
          grp.add(lbl);
        }
      } else if (info.type === 'stage_bounds') {
        const b = info.bounds;
        const sx = Math.max(128, b[3] - b[0]);
        const sy = Math.max(128, b[4] - b[1]);
        const sz = Math.max(128, b[5] - b[2]);
        const cx = (b[0] + b[3]) * 0.5;
        const cy = (b[1] + b[4]) * 0.5;
        const cz = (b[2] + b[5]) * 0.5;

        const boxGeo = new THREE.BoxGeometry(sx, sy, sz);
        const boxEdgesGeo = new THREE.EdgesGeometry(boxGeo);
        boxGeo.dispose();
        const boxEdges = new THREE.LineSegments(
          boxEdgesGeo,
          new THREE.LineBasicMaterial({
            color: isSelected ? '#ffffff' : '#38bdf8',
            transparent: true,
            opacity: isSelected ? 0.95 : 0.45,
          }),
        );
        boxEdges.position.set(cx, cy, cz);
        grp.add(boxEdges);

        // Floor cell grid lines matching Stage's 2^grid_log2!
        const gridLines = buildStageGridHelper(b, info.gridLog2, isSelected ? '#93c5fd' : '#0ea5e9');
        grp.add(gridLines);

        if (toggles.showLabels) {
          const lbl = makeLabelSprite(
            `${node.name} (${1 << info.gridLog2}u)`,
            '#38bdf8',
            `${formatNum(cellsCount)} buckets`,
          );
          lbl.position.set(cx, b[4] + 220, cz);
          grp.add(lbl);
        }
      } else if (info.type === 'quest_marker') {
        const [cx, cy, cz] = info.center;
        const r = info.radius || 360;
        grp.position.set(cx, cy, cz);

        // Semi-transparent outer halo sphere (clickable)
        const haloGeo = new THREE.SphereGeometry(r, 20, 14);
        const haloMat = new THREE.MeshPhongMaterial({
          color,
          emissive: color,
          emissiveIntensity: isSelected ? 0.6 : 0.22,
          transparent: true,
          opacity: isSelected ? Math.min(0.55, opacity + 0.2) : Math.max(0.14, opacity * 0.78),
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const halo = new THREE.Mesh(haloGeo, haloMat);
        halo.renderOrder = isSelected ? 14 : 8;
        halo.userData.oss2Facet = node;
        grp.add(halo);
        st.pickableVolumes.push({ mesh: halo, node, info });

        // Crisp inner octahedron beacon
        const oct = new THREE.Mesh(
          new THREE.OctahedronGeometry(Math.max(85, r * 0.32), 0),
          new THREE.MeshBasicMaterial({
            color: isSelected ? '#ffffff' : colorHex,
            wireframe: !info.liveAnchored,
            transparent: true,
            opacity: 0.9,
          }),
        );
        oct.renderOrder = 16;
        grp.add(oct);

        // Ground ring
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(r * 0.85, r, 36),
          new THREE.MeshBasicMaterial({
            color: isSelected ? '#ffffff' : colorHex,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: isSelected ? 0.95 : 0.65,
            depthWrite: false,
          }),
        );
        ring.rotation.x = -Math.PI / 2;
        grp.add(ring);
        if (isSelected) st.pulseMeshes.push(ring);

        if (toggles.showWireframes || isSelected) {
          const tmpSph = new THREE.SphereGeometry(r * 1.01, 12, 8);
          const wfGeo = new THREE.WireframeGeometry(tmpSph);
          tmpSph.dispose();
          const wf = new THREE.LineSegments(
            wfGeo,
            new THREE.LineBasicMaterial({ color: isSelected ? '#ffffff' : colorHex, transparent: true, opacity: isSelected ? 0.9 : 0.32 }),
          );
          grp.add(wf);
        }

        if (toggles.showLabels) {
          const sub = cellsCount > 0 ? `${formatNum(cellsCount)} cells · f${node.stats.best_frames}` : `${node.kind} (landmark)`;
          const lbl = makeLabelSprite(node.name, colorHex, sub);
          lbl.position.set(0, r + 170, 0);
          grp.add(lbl);
        }
      }

      st.volumesGroup.add(grp);
    }

    // If no ROM collision mesh and no route geometry exist yet (e.g. 0-pass stage like Bowser1),
    // auto-fit camera cleanly onto the 3D Lens volumes so the viewport is NEVER stranded or blank!
    const key = levelKeyRef.current;
    if (!st.geomMesh && st.routeGroup.children.length === 0 && st.volumesGroup.children.length > 0 && st.focusedForLevel !== key) {
      const box = new THREE.Box3().setFromObject(st.volumesGroup);
      if (!box.isEmpty()) st.fitCamera(box);
    }
    if (typeof window !== 'undefined') {
      window.__venturiMapDebug = {
        ...(window.__venturiMapDebug || {}),
        volumeCount: st.volumesGroup.children.length,
        facetsInLevelCount: facetsInLevel?.length || 0,
      };
    }
  }, [
    facetsInLevel,
    selectedFacetId,
    toggles.showLens,
    toggles.showSide,
    toggles.showQuest,
    toggles.showStageGrid,
    toggles.showWireframes,
    toggles.showLabels,
    toggles.volumeOpacity,
  ]);

  // 5. Rebuild Atlas Cells Point Cloud
  useEffect(() => {
    const st = threeRef.current;
    if (!st) return;
    disposeGroup(st.cellsGroup);
    st.pointsObj = null;
    st.pointsCells = [];

    if (!filteredCells.length) return;

    const n = filteredCells.length;
    const positions = new Float32Array(n * 3);
    const colors = new Float32Array(n * 3);

    let minF = Infinity;
    let maxF = -Infinity;
    let maxV = 1;
    for (const c of filteredCells) {
      if (c.frames < minF) minF = c.frames;
      if (c.frames > maxF) maxF = c.frames;
      if (c.visits > maxV) maxV = c.visits;
    }
    const spanF = Math.max(1, maxF - minF);
    const logMaxV = Math.log1p(maxV);
    const tmp = new THREE.Color();

    for (let i = 0; i < n; i++) {
      const c = filteredCells[i];
      positions[3 * i] = c.x;
      positions[3 * i + 1] = c.y + 18;
      positions[3 * i + 2] = c.z;

      if (toggles.colorBy === 'frames') {
        sampleRampInto(VIRIDIS, (c.frames - minF) / spanF, tmp);
      } else if (toggles.colorBy === 'stars') {
        tmp.copy(STAR_PALETTE[Math.min(STAR_PALETTE.length - 1, Math.max(0, c.stars || 0))]);
      } else if (toggles.colorBy === 'visits') {
        if (c.visits <= 0) tmp.copy(GREY);
        else sampleRampInto(VIRIDIS, Math.log1p(c.visits) / Math.max(1e-5, logMaxV), tmp);
      } else if (toggles.colorBy === 'red_coins') {
        const rc = Math.min(8, Math.max(0, c.red_coins || 0));
        tmp.copy(REDCOIN_RAMP[rc]);
      } else {
        // Group / Stage
        const sName = (c.stage_id != null && stageNameById.get(c.stage_id)) || `Stage_${c.stage_id ?? 0}`;
        tmp.set(nameColor(sName));
      }

      if (c.busy) {
        tmp.lerp(BUSY_TINT, 0.25);
      }
      colors[3 * i] = tmp.r;
      colors[3 * i + 1] = tmp.g;
      colors[3 * i + 2] = tmp.b;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.PointsMaterial({
      size: n > 5000 ? 110 : 145,
      sizeAttenuation: true,
      vertexColors: true,
      map: st.pointTex,
      alphaTest: 0.12,
      transparent: true,
      opacity: 0.92,
    });
    const pts = new THREE.Points(geo, mat);
    pts.renderOrder = 4;
    st.cellsGroup.add(pts);
    st.pointsObj = pts;
    st.pointsCells = filteredCells;
  }, [filteredCells, toggles.colorBy, stageNameById]);

  // 6. Rebuild Best Progress Lineage Path
  useEffect(() => {
    const st = threeRef.current;
    if (!st) return;
    disposeGroup(st.lineageGroup);
    st.lineMats = [];

    if (!toggles.showLineage || !lineage || lineage.length < 2) return;

    const coords = [];
    const cols = [];
    const cStart = new THREE.Color('#22d3ee');
    const cEnd = new THREE.Color('#facc15');
    const tmp = new THREE.Color();

    for (let i = 0; i < lineage.length; i++) {
      const p = lineage[i];
      coords.push(p.x, p.y + 42, p.z);
      tmp.copy(cStart).lerp(cEnd, i / Math.max(1, lineage.length - 1));
      cols.push(tmp.r, tmp.g, tmp.b);
    }

    const lg = new LineGeometry();
    lg.setPositions(coords);
    lg.setColors(cols);
    const el = hostRef.current;
    const lm = new LineMaterial({
      vertexColors: true,
      linewidth: 4.5,
      resolution: new THREE.Vector2(el?.clientWidth || 1000, el?.clientHeight || 700),
      transparent: true,
      opacity: 0.95,
    });
    st.lineMats.push(lm);
    const line = new Line2(lg, lm);
    line.renderOrder = 18;
    st.lineageGroup.add(line);

    // Start & end spheres
    const first = lineage[0];
    const last = lineage[lineage.length - 1];
    const sMesh = new THREE.Mesh(
      new THREE.SphereGeometry(72, 14, 12),
      new THREE.MeshBasicMaterial({ color: '#22d3ee', depthTest: false }),
    );
    sMesh.position.set(first.x, first.y + 42, first.z);
    sMesh.renderOrder = 19;

    const eMesh = new THREE.Mesh(
      new THREE.SphereGeometry(95, 16, 12),
      new THREE.MeshBasicMaterial({ color: '#facc15', depthTest: false }),
    );
    eMesh.position.set(last.x, last.y + 42, last.z);
    eMesh.renderOrder = 19;
    st.lineageGroup.add(sMesh, eMesh);
  }, [lineage, toggles.showLineage]);

  // 6b. Rebuild Venturi Disjoint Time-Colored Best-Run Star Route (or Union-All Multi-Colored Routes) & Lens Beacons
  useEffect(() => {
    const st = threeRef.current;
    if (!st) return;
    disposeGroup(st.routeGroup);
    st.routeLineMats = [];
    st.pickableLensMarkers = [];

    const showRoute = toggles.showRoute !== false;
    const useTimeColor = toggles.timeColorRoute !== false;
    const unionAll = Boolean(toggles.unionAll);
    const showLensMarkers = toggles.showLensMarkers !== false;
    let totalVertices = 0;
    let maxStep = 0;
    let renderedSegCount = 0;
    const renderedUnionColors = [];

    const el = hostRef.current;
    const rw = el?.clientWidth || 1000;
    const rh = el?.clientHeight || 700;

    if (showRoute && unionAll && unionRoutes && unionRoutes.length > 0) {
      // Union mode: render EVERY star/visit route in this (level, area) with its own distinct palette color!
      for (const rt of unionRoutes) {
        const isActiveStar = rt.starId === selectedStar?.id;
        const [cr, cg, cb] = rt.rgb || [0.13, 0.83, 0.93];
        let routeHasLine = false;
        for (const seg of rt.segments || []) {
          const pts = seg.points || [];
          if (pts.length < 2) continue;
          const coords = [];
          const cols = [];
          for (let i = 0; i < pts.length; i++) {
            const p = pts[i];
            coords.push(p.x, p.y + (isActiveStar ? 50 : 42), p.z);
            cols.push(cr, cg, cb);
            if (i > 0) {
              const prev = pts[i - 1];
              const dx = p.x - prev.x;
              const dy = p.y - prev.y;
              const dz = p.z - prev.z;
              const df = Math.max(1, (p.frame ?? i) - (prev.frame ?? (i - 1)));
              const dPerFrame = Math.sqrt(dx * dx + dy * dy + dz * dz) / df;
              if (dPerFrame > maxStep) maxStep = dPerFrame;
            }
          }
          totalVertices += pts.length;
          renderedSegCount += 1;
          routeHasLine = true;

          const lg = new LineGeometry();
          lg.setPositions(coords);
          lg.setColors(cols);
          const lm = new LineMaterial({
            vertexColors: true,
            linewidth: isActiveStar ? 5.5 : 3.6,
            resolution: new THREE.Vector2(rw, rh),
            transparent: true,
            opacity: isActiveStar ? 0.98 : 0.84,
          });
          st.routeLineMats.push(lm);
          const line = new Line2(lg, lm);
          line.renderOrder = isActiveStar ? 22 : 19;
          st.routeGroup.add(line);

          const first = pts[0];
          const last = pts[pts.length - 1];
          const sMesh = new THREE.Mesh(
            new THREE.SphereGeometry(isActiveStar ? 62 : 46, 12, 8),
            new THREE.MeshBasicMaterial({ color: rt.color, depthTest: false }),
          );
          sMesh.position.set(first.x, first.y + 46, first.z);
          sMesh.renderOrder = 21;
          const eMesh = new THREE.Mesh(
            new THREE.SphereGeometry(isActiveStar ? 74 : 54, 12, 8),
            new THREE.MeshBasicMaterial({ color: rt.color, depthTest: false }),
          );
          eMesh.position.set(last.x, last.y + 46, last.z);
          eMesh.renderOrder = 21;
          st.routeGroup.add(sMesh, eMesh);
        }
        if (routeHasLine) renderedUnionColors.push(rt.color);
      }
    } else if (showRoute && starRouteSegments && starRouteSegments.length > 0) {
      for (const seg of starRouteSegments) {
        const pts = seg.points || [];
        if (pts.length < 2) continue;

        const coords = [];
        const cols = [];
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i];
          coords.push(p.x, p.y + 46, p.z);
          if (useTimeColor) {
            const [r, g, b] = colorForTime(p.t);
            cols.push(r, g, b);
          } else {
            cols.push(0.13, 0.83, 0.93);
          }
          if (i > 0) {
            const prev = pts[i - 1];
            const dx = p.x - prev.x;
            const dy = p.y - prev.y;
            const dz = p.z - prev.z;
            const df = Math.max(1, (p.frame ?? i) - (prev.frame ?? (i - 1)));
            const dPerFrame = Math.sqrt(dx * dx + dy * dy + dz * dz) / df;
            if (dPerFrame > maxStep) maxStep = dPerFrame;
          }
        }
        totalVertices += pts.length;
        renderedSegCount += 1;

        const lg = new LineGeometry();
        lg.setPositions(coords);
        lg.setColors(cols);
        const lm = new LineMaterial({
          vertexColors: true,
          linewidth: 5,
          resolution: new THREE.Vector2(rw, rh),
          transparent: true,
          opacity: 0.96,
        });
        st.routeLineMats.push(lm);
        const line = new Line2(lg, lm);
        line.renderOrder = 20;
        st.routeGroup.add(line);

        // Segment entry & exit caps colored by their exact star time
        const first = pts[0];
        const last = pts[pts.length - 1];
        const sMesh = new THREE.Mesh(
          new THREE.SphereGeometry(62, 14, 10),
          new THREE.MeshBasicMaterial({ color: hexForTime(first.t), depthTest: false }),
        );
        sMesh.position.set(first.x, first.y + 46, first.z);
        sMesh.renderOrder = 21;

        const eMesh = new THREE.Mesh(
          new THREE.SphereGeometry(76, 14, 10),
          new THREE.MeshBasicMaterial({ color: hexForTime(last.t), depthTest: false }),
        );
        eMesh.position.set(last.x, last.y + 46, last.z);
        eMesh.renderOrder = 21;
        st.routeGroup.add(sMesh, eMesh);
      }
    }

    // Lens First-Entry Beacons along the route(s) for the active (level, area)
    if (showRoute && showLensMarkers && starLensMarkers && starLensMarkers.length > 0) {
      const starSpan = selectedStar ? Math.max(1, selectedStar.end_frame - selectedStar.start_frame) : 1;
      for (const mk of starLensMarkers) {
        if (mk.level !== level || mk.area !== area || !Array.isArray(mk.pos)) continue;
        const isSel = mk.id === selectedFacetId;
        const t = selectedStar ? Math.max(0, Math.min(1, (mk.frame - selectedStar.start_frame) / starSpan)) : 0.5;
        const col = isSel ? '#ffffff' : kindColor(mk.kind) || hexForTime(t);
        const beacon = new THREE.Mesh(
          new THREE.OctahedronGeometry(isSel ? 125 : 88, 0),
          new THREE.MeshBasicMaterial({ color: col, depthTest: false }),
        );
        beacon.position.set(mk.pos[0], mk.pos[1] + 95, mk.pos[2]);
        beacon.renderOrder = 23;
        beacon.userData = { venturiLensMarker: mk };
        st.routeGroup.add(beacon);
        st.pickableLensMarkers.push({ mesh: beacon, marker: mk });

        if (toggles.showLabels && (isSel || starLensMarkers.length <= 22)) {
          const spr = makeLabelSprite(mk.name, col, `f${mk.frame}`);
          spr.position.set(mk.pos[0], mk.pos[1] + 240, mk.pos[2]);
          spr.renderOrder = 24;
          st.routeGroup.add(spr);
        }
      }
    }

    // If no ROM level collision mesh is present, auto-fit camera onto the route(s) — or Lens volumes if 0 routes!
    const key = `${level}:${area || 1}`;
    if (!st.geomMesh && st.focusedForLevel !== key) {
      const box = new THREE.Box3();
      if (st.routeGroup.children.length > 0) box.expandByObject(st.routeGroup);
      else if (st.volumesGroup.children.length > 0) box.expandByObject(st.volumesGroup);
      if (!box.isEmpty()) st.fitCamera(box);
    }

    if (typeof window !== 'undefined') {
      window.__venturiMapDebug = {
        ...(window.__venturiMapDebug || {}),
        level,
        area,
        starId: selectedStar?.id || null,
        segmentCount: showRoute ? renderedSegCount : 0,
        totalVertices,
        maxSegmentStep: Math.round(maxStep),
        timeColorRoute: useTimeColor,
        showRoute,
        unionAll,
        unionRouteCount: unionAll ? renderedUnionColors.length : 0,
        unionColors: unionAll ? renderedUnionColors : [],
        unionLensCount: st.pickableLensMarkers.length,
        volumeCount: st.volumesGroup.children.length,
      };
    }
  }, [
    starRouteSegments,
    unionRoutes,
    starLensMarkers,
    selectedStar,
    selectedFacetId,
    level,
    area,
    toggles.showRoute,
    toggles.timeColorRoute,
    toggles.unionAll,
    toggles.showLensMarkers,
    toggles.showLabels,
  ]);

  // 6b2. Rebuild 3D Gate Markers: Red RNG Crits, Amber GT Crits, Cyan/Green 0f Manip Spots & RngLens Choke Spheres
  useEffect(() => {
    const st = threeRef.current;
    if (!st) return;
    disposeGroup(st.gatesGroup);
    st.pickableGateMarkers = [];

    const showGates = toggles.showGateMarkers !== false;
    let rngCritsCount = 0;
    let gtCritsCount = 0;
    let manipCount = 0;
    let lensCount = 0;

    if (showGates && gateMarkers) {
      const addPinMarker = (mk, colorHex, geom, liftY, sublabel) => {
        if (!Array.isArray(mk.pos) || mk.pos.length !== 3) return;
        const [x, y, z] = mk.pos;
        const isHi = Boolean(mk.active);
        const mesh = new THREE.Mesh(
          geom,
          new THREE.MeshBasicMaterial({ color: colorHex, depthTest: false }),
        );
        mesh.position.set(x, y + liftY, z);
        mesh.renderOrder = isHi ? 27 : 24;
        mesh.userData = { venturiGateMarker: mk };
        st.gatesGroup.add(mesh);
        st.pickableGateMarkers.push({ mesh, marker: mk });

        const stemGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(x, y, z),
          new THREE.Vector3(x, y + liftY, z),
        ]);
        const stem = new THREE.Line(
          stemGeo,
          new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: isHi ? 0.95 : 0.65, depthTest: false }),
        );
        stem.renderOrder = 23;
        st.gatesGroup.add(stem);

        const ring = new THREE.Mesh(
          new THREE.RingGeometry(isHi ? 130 : 90, isHi ? 185 : 128, 28),
          new THREE.MeshBasicMaterial({ color: colorHex, side: THREE.DoubleSide, transparent: true, opacity: isHi ? 0.92 : 0.62, depthTest: false }),
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(x, y + 32, z);
        ring.renderOrder = 23;
        st.gatesGroup.add(ring);

        if (toggles.showLabels && (isHi || mk.alwaysLabel)) {
          const spr = makeLabelSprite(mk.label, colorHex, sublabel);
          spr.position.set(x, y + liftY + 170, z);
          spr.renderOrder = 28;
          st.gatesGroup.add(spr);
        }
      };

      // Red: RNG critical divergence points
      for (const rc of gateMarkers.rngCrits || []) {
        if (rc.level !== level || rc.area !== area) continue;
        rngCritsCount += 1;
        addPinMarker(
          { ...rc, kind: 'rng_crit', alwaysLabel: rngCritsCount <= 6 },
          '#ef4444',
          new THREE.OctahedronGeometry(rc.active ? 135 : 98, 0),
          150,
          `RNG crit · f${rc.frame}`,
        );
      }

      // Amber/Orange: GT critical divergence points
      for (const gc of gateMarkers.gtCrits || []) {
        if (gc.level !== level || gc.area !== area) continue;
        gtCritsCount += 1;
        addPinMarker(
          { ...gc, kind: 'gt_crit', alwaysLabel: gtCritsCount <= 6 },
          '#f59e0b',
          new THREE.ConeGeometry(gc.active ? 105 : 78, gc.active ? 210 : 155, 6),
          170,
          `GT(${gc.dgt}) crit · f${gc.frame}`,
        );
      }

      // Cyan/Emerald: Mined 0f manip spots
      for (const ms of gateMarkers.manipSpots || []) {
        if (ms.level !== level || ms.area !== area) continue;
        manipCount += 1;
        addPinMarker(
          { ...ms, kind: 'manip', alwaysLabel: manipCount <= 8 },
          '#10b981',
          new THREE.TorusGeometry(ms.active ? 95 : 72, 22, 10, 20),
          120,
          `0f ${ms.manipLabel || ms.kind} · f${ms.frame}`,
        );
      }

      // Cyan choke volumes for RngLens nodes: render AABB min/max accurately as wireframe boxes,
      // and spherical RngLens nodes as wireframe spheres!
      for (const rl of gateMarkers.rngLenses || []) {
        if (rl.level !== level || rl.area !== area) continue;
        const hasBox = Array.isArray(rl.min) && rl.min.length === 3 && Array.isArray(rl.max) && rl.max.length === 3;
        if (!hasBox && !Array.isArray(rl.center)) continue;
        lensCount += 1;
        if (hasBox) {
          const sx = Math.max(40, Math.abs(rl.max[0] - rl.min[0]));
          const sy = Math.max(40, Math.abs(rl.max[1] - rl.min[1]));
          const sz = Math.max(40, Math.abs(rl.max[2] - rl.min[2]));
          const cx = (rl.min[0] + rl.max[0]) * 0.5;
          const cy = (rl.min[1] + rl.max[1]) * 0.5;
          const cz = (rl.min[2] + rl.max[2]) * 0.5;
          const boxGeo = new THREE.BoxGeometry(sx, sy, sz);
          const boxMesh = new THREE.Mesh(
            boxGeo,
            new THREE.MeshBasicMaterial({
              color: '#06b6d4',
              transparent: true,
              opacity: rl.active ? 0.14 : 0.08,
              side: THREE.DoubleSide,
              depthWrite: false,
            }),
          );
          boxMesh.position.set(cx, cy, cz);
          boxMesh.renderOrder = 16;
          const mkMeta = { ...rl, pos: [cx, cy, cz], kind: 'rng_lens', label: rl.name };
          boxMesh.userData = { venturiGateMarker: mkMeta };
          st.gatesGroup.add(boxMesh);
          st.pickableGateMarkers.push({ mesh: boxMesh, marker: mkMeta });

          const edges = new THREE.LineSegments(
            new THREE.EdgesGeometry(boxGeo),
            new THREE.LineBasicMaterial({
              color: '#22d3ee',
              transparent: true,
              opacity: rl.active ? 0.82 : 0.52,
              depthWrite: false,
            }),
          );
          edges.position.set(cx, cy, cz);
          edges.renderOrder = 17;
          st.gatesGroup.add(edges);
        } else {
          const [cx, cy, cz] = rl.center;
          const r = Math.max(120, Number(rl.radius) || 350);
          const sph = new THREE.Mesh(
            new THREE.SphereGeometry(r, 20, 14),
            new THREE.MeshBasicMaterial({
              color: '#06b6d4',
              transparent: true,
              opacity: rl.active ? 0.2 : 0.1,
              wireframe: true,
              depthWrite: false,
            }),
          );
          sph.position.set(cx, cy, cz);
          sph.renderOrder = 16;
          const mkMeta = { ...rl, pos: rl.center, kind: 'rng_lens', label: rl.name };
          sph.userData = { venturiGateMarker: mkMeta };
          st.gatesGroup.add(sph);
          st.pickableGateMarkers.push({ mesh: sph, marker: mkMeta });
        }
      }
    }

    if (typeof window !== 'undefined') {
      window.__venturiMapDebug = {
        ...(window.__venturiMapDebug || {}),
        gateMarkerCounts: {
          rngCrits: rngCritsCount,
          gtCrits: gtCritsCount,
          manipSpots: manipCount,
          rngLenses: lensCount,
        },
      };
    }
  }, [gateMarkers, level, area, toggles.showGateMarkers, toggles.showLabels]);

  // 6c. Rebuild Active Frame Cursor on the 3D Star Route
  useEffect(() => {
    const st = threeRef.current;
    if (!st) return;
    disposeGroup(st.cursorGroup);

    const onThisArea = activeSample && activeSample.level === level && activeSample.area === area;
    if (onThisArea) {
      const col = toggles.timeColorRoute !== false ? hexForTime(activeSample.t) : '#22d3ee';
      const core = new THREE.Mesh(
        new THREE.SphereGeometry(118, 20, 14),
        new THREE.MeshBasicMaterial({ color: '#ffffff', depthTest: false }),
      );
      core.position.set(activeSample.x, activeSample.y + 62, activeSample.z);
      core.renderOrder = 30;

      const halo = new THREE.Mesh(
        new THREE.RingGeometry(155, 225, 32),
        new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, depthTest: false }),
      );
      halo.rotation.x = -Math.PI / 2;
      halo.position.set(activeSample.x, activeSample.y + 58, activeSample.z);
      halo.renderOrder = 29;

      const pillarGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(activeSample.x, activeSample.y, activeSample.z),
        new THREE.Vector3(activeSample.x, activeSample.y + 340, activeSample.z),
      ]);
      const pillar = new THREE.Line(
        pillarGeo,
        new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.9, depthTest: false }),
      );
      pillar.renderOrder = 28;
      st.cursorGroup.add(core, halo, pillar);
    }

    if (typeof window !== 'undefined') {
      window.__venturiMapDebug = {
        ...(window.__venturiMapDebug || {}),
        activeFrame: activeSample?.frame ?? null,
        cursorPos: onThisArea
          ? [Math.round(activeSample.x), Math.round(activeSample.y), Math.round(activeSample.z)]
          : null,
      };
    }
  }, [activeSample, level, area, toggles.timeColorRoute]);

  // 7. Rebuild Selected Cell Highlight & Parent Chain
  useEffect(() => {
    const st = threeRef.current;
    if (!st) return;
    disposeGroup(st.selectionGroup);
    if (!selectedCell) return;

    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(110, 18, 14),
      new THREE.MeshBasicMaterial({ color: '#ffffff', depthTest: false }),
    );
    marker.position.set(selectedCell.x, selectedCell.y + 25, selectedCell.z);
    marker.renderOrder = 25;
    st.selectionGroup.add(marker);

    const halo = new THREE.Mesh(
      new THREE.RingGeometry(150, 210, 32),
      new THREE.MeshBasicMaterial({ color: '#38bdf8', side: THREE.DoubleSide, depthTest: false }),
    );
    halo.rotation.x = -Math.PI / 2;
    halo.position.set(selectedCell.x, selectedCell.y + 25, selectedCell.z);
    halo.renderOrder = 24;
    st.selectionGroup.add(halo);

    // Walk parent chain within loaded cells
    const chainPts = [];
    let cur = selectedCell;
    const seen = new Set();
    while (cur && !seen.has(cur.id) && chainPts.length < 400) {
      seen.add(cur.id);
      chainPts.push(new THREE.Vector3(cur.x, cur.y + 36, cur.z));
      cur = cellById.get(cur.parent);
    }
    if (chainPts.length >= 2) {
      const geo = new THREE.BufferGeometry().setFromPoints(chainPts);
      const ln = new THREE.Line(
        geo,
        new THREE.LineBasicMaterial({ color: '#f472b6', transparent: true, opacity: 0.95, depthTest: false }),
      );
      ln.renderOrder = 23;
      st.selectionGroup.add(ln);
    }
  }, [selectedCell, cellById]);

  // 8. Handle Focus Camera requests (e.g. "Jump to 3D Volume" from Atlas Explorer)
  useEffect(() => {
    const st = threeRef.current;
    if (!st || !focusRequest?.center) return;
    st.focusedForLevel =
      focusRequest.level != null
        ? `${focusRequest.level}:${focusRequest.area || 1}`
        : levelKeyRef.current;
    st.focusPoint(focusRequest.center, focusRequest.radius || 900);
  }, [focusRequest]);

  // 9. Handle explicit Fit View trigger
  useEffect(() => {
    const st = threeRef.current;
    if (!st || !fitSeq) return;
    st.focusedForLevel = null;
    const box = new THREE.Box3();
    if (st.geomMesh && st.geomMesh.visible) box.expandByObject(st.geomMesh);
    if (st.routeGroup && st.routeGroup.children.length) box.expandByObject(st.routeGroup);
    if (st.pointsObj) box.expandByObject(st.pointsObj);
    if (box.isEmpty() && st.volumesGroup.children.length) box.expandByObject(st.volumesGroup);
    if (box.isEmpty() && st.geomMesh) box.expandByObject(st.geomMesh);
    if (!box.isEmpty()) st.fitCamera(box);
  }, [fitSeq]);

  return (
    <div className="oss2-viewport">
      <div className="oss2-canvas-host" ref={hostRef}>
        {noGl && (
          <div className="oss2-nogl">
            This browser has no WebGL, so the 3D view is off. The panels still update.
          </div>
        )}
      </div>

      <div className="oss2-hud-top-stack">
        <div className="oss2-hud-top">
          <div className="oss2-hud-chip">
            <b>{formatLevelArea(level, area)}</b>
            {selectedStar && (
              <>
                <span className="oss2-muted">·</span>
                <span style={{ color: '#7dd3fc', fontWeight: 600 }}>{selectedStar.title}</span>
                <span className="oss2-muted">·</span>
                <span>
                  {toggles.unionAll && unionRoutes.length > 0
                    ? `${unionRoutes.length} route${unionRoutes.length === 1 ? '' : 's'}`
                    : `${starRouteSegments.length} seg${starRouteSegments.length === 1 ? '' : 's'}`}
                </span>
              </>
            )}
            {filteredCells.length > 0 && (
              <>
                <span className="oss2-muted">·</span>
                <span>{formatNum(filteredCells.length)} cells</span>
              </>
            )}
            <span className="oss2-muted">·</span>
            <span>{facetsInLevel?.length || 0} Lenses</span>
            {geomStatus === 'loading' && <span className="oss2-pill dim">Loading ROM mesh…</span>}
            {geomStatus === 'none' && !romWarning && <span className="oss2-pill dim">No ROM mesh</span>}
            {geomStatus === 'err' && !romWarning && <span className="oss2-pill dim">ROM-less preview</span>}
          </div>
          <div className="oss2-hud-chip oss2-hud-tools">
            {onFit && (
              <button
                className="oss2-btn oss2-hud-btn"
                onClick={onFit}
                title="Point the camera at the level geometry and star route"
              >
                Fit
              </button>
            )}
            {onCycleGeom && (
              <button
                className={`oss2-btn oss2-hud-btn${geomMode !== 'off' ? ' active' : ''}`}
                aria-pressed={geomMode !== 'off'}
                onClick={onCycleGeom}
                title="Level collision geometry: solid, see-through, off (remembered per area)"
              >
                Geometry: {geomMode === 'ghost' ? 'see-through' : geomMode}
              </button>
            )}
          </div>
        </div>
        {romWarning}
      </div>

      {routeOverlay}

      {!isMobile && (
        <div className="oss2-hud-bottom">
          <div className="oss2-hud-chip">
            <span className="oss2-swatch" style={{ background: '#34d399' }} /> Lens
            <span className="oss2-swatch" style={{ background: '#22d3ee' }} /> RngLens
            <span className="oss2-swatch" style={{ background: '#ef4444' }} /> RNG Crit
            <span className="oss2-swatch" style={{ background: '#f59e0b' }} /> GT Crit
            <span className="oss2-swatch" style={{ background: '#10b981' }} /> 0f Manip
            <span className="oss2-swatch" style={{ background: '#facc15' }} /> StarCollect
          </div>
          <div className="oss2-hud-chip oss2-hud-hint">
            <span className="oss2-muted">
              left drag pan · middle drag ground pan · right drag orbit · wheel zoom · click Lens/beacon to jump
            </span>
          </div>
        </div>
      )}

      {hoverInfo && (
        <div
          className="oss2-tooltip"
          style={{
            left: Math.min((hostRef.current?.clientWidth || 800) - 240, hoverInfo.x + 14),
            top: Math.max(12, hoverInfo.y - 12),
          }}
        >
          {hoverInfo.type === 'gate_marker' ? (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
                <span
                  className="oss2-kind-badge"
                  style={{
                    color: hoverInfo.marker.kind === 'rng_crit' ? '#f87171' : hoverInfo.marker.kind === 'gt_crit' ? '#fbbf24' : hoverInfo.marker.kind === 'manip' ? '#34d399' : '#22d3ee',
                    borderColor: hoverInfo.marker.kind === 'rng_crit' ? '#ef4444' : hoverInfo.marker.kind === 'gt_crit' ? '#f59e0b' : hoverInfo.marker.kind === 'manip' ? '#10b981' : '#06b6d4',
                  }}
                >
                  {hoverInfo.marker.kind === 'rng_crit'
                    ? 'RNG CRIT'
                    : hoverInfo.marker.kind === 'gt_crit'
                      ? `GT(${hoverInfo.marker.dgt}) CRIT`
                      : hoverInfo.marker.kind === 'manip'
                        ? '0f MANIP'
                        : 'RngLens'}
                </span>
                <b>{hoverInfo.marker.label}</b>
              </div>
              {hoverInfo.marker.frame != null && (
                <div className="oss2-muted">
                  Frame: <b style={{ color: '#fde047' }}>f{formatNum(hoverInfo.marker.frame)}</b>
                  {hoverInfo.marker.reason && <> · {hoverInfo.marker.reason}</>}
                  {hoverInfo.marker.delta_rng != null && <> · Δrng={hoverInfo.marker.delta_rng}</>}
                </div>
              )}
              <div className="oss2-muted" style={{ fontSize: 10, marginTop: 2 }}>Click to focus &amp; seek</div>
            </>
          ) : hoverInfo.type === 'lens_marker' ? (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
                <span
                  className="oss2-kind-badge"
                  style={{
                    color: kindColor(hoverInfo.marker.kind),
                    borderColor: kindColor(hoverInfo.marker.kind),
                  }}
                >
                  {hoverInfo.marker.kind}
                </span>
                <b>{hoverInfo.marker.name}</b>
              </div>
              <div className="oss2-muted">
                First entry: <b style={{ color: '#fde047' }}>f{formatNum(hoverInfo.marker.frame)}</b> ({formatClock(hoverInfo.marker.frame)})
              </div>
              <div className="oss2-muted" style={{ fontSize: 10, marginTop: 2 }}>Click to skip to first entry</div>
            </>
          ) : hoverInfo.type === 'facet' ? (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
                <span
                  className="oss2-kind-badge"
                  style={{
                    color: kindColor(hoverInfo.node.kind),
                    borderColor: kindColor(hoverInfo.node.kind),
                  }}
                >
                  {hoverInfo.node.kind}
                </span>
                <b>{hoverInfo.node.name}</b>
              </div>
              <div className="oss2-muted">
                Cells: <b style={{ color: '#e2e8f0' }}>{formatNum(hoverInfo.node.stats?.cells || 0)}</b>
                {hoverInfo.node.stats?.best_frames != null && (
                  <> · Best: <b style={{ color: '#fde047' }}>f{hoverInfo.node.stats.best_frames}</b> ({formatClock(hoverInfo.node.stats.best_frames)})</>
                )}
              </div>
              <div className="oss2-muted" style={{ fontSize: 10, marginTop: 2 }}>Click to inspect volume</div>
            </>
          ) : (
            <>
              <div><b>Cell #{hoverInfo.cell.id}</b> · f{hoverInfo.cell.frames} ({formatClock(hoverInfo.cell.frames)})</div>
              <div className="oss2-muted">
                ★{hoverInfo.cell.stars} · 🔑{hoverInfo.cell.keys}
                {hoverInfo.cell.red_coins > 0 && ` · 🔴${hoverInfo.cell.red_coins}`}
                {' '}· ({Math.round(hoverInfo.cell.x)}, {Math.round(hoverInfo.cell.y)}, {Math.round(hoverInfo.cell.z)})
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
