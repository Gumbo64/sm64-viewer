import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CATEGORY_STYLE,
  formatClock,
  formatLevelArea,
  formatNum,
  gatePillsForNode,
  getFacetVolumeInfo,
  kindCategory,
  kindColor,
  replayM64Url,
} from './api';
import FacetReplayButtons from './ReplayButtons';
import { getLensFirstEntry } from './venturiData';

const CARD_W = 244;
const CARD_H = 104;
const GAP_X = 76;
const GAP_Y = 18;
const V_GAP_X = 24;
const V_GAP_Y = 70;

/**
 * Compute a clean non-overlapping tidy tree layout for the visible nodes.
 * Supports Horizontal ('LR') and Vertical ('TD') orientations.
 */
function computeTidyLayout(root, collapsedIds, orientation = 'LR') {
  if (!root) return { items: [], edges: [], bounds: { minX: 0, minY: 0, maxX: 600, maxY: 400 } };

  const items = [];
  const edges = [];

  if (orientation === 'LR') {
    let nextRow = 0;

    function layoutLR(node, depth) {
      const children = collapsedIds.has(node.id) ? [] : (node.children || []);
      const x = depth * (CARD_W + GAP_X);
      let y;
      if (!children.length) {
        y = nextRow * (CARD_H + GAP_Y);
        nextRow += 1;
      } else {
        const childYs = children.map((ch) => layoutLR(ch, depth + 1));
        y = (childYs[0] + childYs[childYs.length - 1]) * 0.5;
      }
      const item = { node, x, y, w: CARD_W, h: CARD_H, depth };
      items.push(item);
      for (const ch of children) {
        edges.push({ fromId: node.id, toId: ch.id });
      }
      return y;
    }

    layoutLR(root, 0);
  } else {
    let nextCol = 0;

    function layoutTD(node, depth) {
      const children = collapsedIds.has(node.id) ? [] : (node.children || []);
      const y = depth * (CARD_H + V_GAP_Y);
      let x;
      if (!children.length) {
        x = nextCol * (CARD_W + V_GAP_X);
        nextCol += 1;
      } else {
        const childXs = children.map((ch) => layoutTD(ch, depth + 1));
        x = (childXs[0] + childXs[childXs.length - 1]) * 0.5;
      }
      const item = { node, x, y, w: CARD_W, h: CARD_H, depth };
      items.push(item);
      for (const ch of children) {
        edges.push({ fromId: node.id, toId: ch.id });
      }
      return x;
    }

    layoutTD(root, 0);
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const byId = new Map();
  for (const it of items) {
    byId.set(it.node.id, it);
    if (it.x < minX) minX = it.x;
    if (it.y < minY) minY = it.y;
    if (it.x + it.w > maxX) maxX = it.x + it.w;
    if (it.y + it.h > maxY) maxY = it.y + it.h;
  }

  const edgePaths = edges
    .map((e) => {
      const a = byId.get(e.fromId);
      const b = byId.get(e.toId);
      if (!a || !b) return null;
      let d;
      if (orientation === 'LR') {
        const x1 = a.x + a.w;
        const y1 = a.y + a.h * 0.5;
        const x2 = b.x;
        const y2 = b.y + b.h * 0.5;
        const mx = (x1 + x2) * 0.5;
        d = `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
      } else {
        const x1 = a.x + a.w * 0.5;
        const y1 = a.y + a.h;
        const x2 = b.x + b.w * 0.5;
        const y2 = b.y;
        const my = (y1 + y2) * 0.5;
        d = `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;
      }
      return {
        key: `${e.fromId}-${e.toId}`,
        fromId: e.fromId,
        toId: e.toId,
        d,
        active: (b.node.stats?.cells || 0) > 0,
        color: kindColor(b.node.kind),
      };
    })
    .filter(Boolean);

  return {
    items,
    edges: edgePaths,
    byId,
    bounds: { minX, minY, maxX, maxY },
  };
}

function nodeMatchesFilter(node, query, filterMode) {
  const cat = kindCategory(node.kind);
  if (filterMode === 'Stage' && cat !== 'Stage') return false;
  if (filterMode === 'Lens' && cat !== 'Lens') return false;
  if (filterMode === 'Side' && cat !== 'Side') return false;
  if (filterMode === 'Quest' && cat !== 'Quest') return false;
  if (filterMode === 'Modal' && cat !== 'Modal') return false;
  if (filterMode === 'red_coins' && !node.params?.key_red_coins) return false;
  if (filterMode === 'active' && !(node.stats?.cells > 0)) return false;

  if (query.trim()) {
    const q = query.trim().toLowerCase();
    const hay = [
      node.name,
      node.kind,
      String(node.id),
      node.stage?.name || '',
      JSON.stringify(node.params || {}),
    ]
      .join(' ')
      .toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

export default function Oss2AtlasExplorer({
  atlasRoot,
  run,
  selectedFacetId,
  onSelectFacet,
  onJumpTo3D,
  onPlayReplay,
  globalConfig,
  venturiData = null,
  selectedStarId = null,
  onJumpLensFirstEntry = null,
}) {
  const canvasRef = useRef(null);
  const [orientation, setOrientation] = useState('LR');
  const [collapsedIds, setCollapsedIds] = useState(() => new Set());
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState('all'); // all | Stage | Lens | Side | Quest | Modal | red_coins | active
  const [cam, setCam] = useState({ x: 36, y: 36, s: 0.72 });
  const camRef = useRef(cam);
  camRef.current = cam;
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef(null);

  const layout = useMemo(
    () => computeTidyLayout(atlasRoot, collapsedIds, orientation),
    [atlasRoot, collapsedIds, orientation],
  );

  const matchSet = useMemo(() => {
    const filtering = filterMode !== 'all' || search.trim().length > 0;
    if (!filtering) return null;
    const set = new Set();
    for (const it of layout.items) {
      if (nodeMatchesFilter(it.node, search, filterMode)) set.add(it.node.id);
    }
    return set;
  }, [layout.items, search, filterMode]);

  const selectedItem = selectedFacetId != null ? layout.byId?.get(selectedFacetId) : null;
  const selectedNode = selectedItem?.node || null;

  const fitToView = useCallback(() => {
    const el = canvasRef.current;
    if (!el || !layout.items.length) return;
    const vw = el.clientWidth;
    const vh = el.clientHeight;
    const { minX, minY, maxX, maxY } = layout.bounds;
    const bw = Math.max(100, maxX - minX);
    const bh = Math.max(100, maxY - minY);
    const pad = 48;
    const s = Math.max(0.18, Math.min(1.05, Math.min((vw - pad * 2) / bw, (vh - pad * 2) / bh)));
    const x = (vw - bw * s) * 0.5 - minX * s;
    const y = (vh - bh * s) * 0.5 - minY * s;
    setCam({ x, y, s });
  }, [layout]);

  // Fit on initial load or orientation switch
  const didInitialFitRef = useRef(false);
  useEffect(() => {
    if (!layout.items.length) return;
    if (!didInitialFitRef.current) {
      didInitialFitRef.current = true;
      fitToView();
    }
  }, [layout.items.length, fitToView]);

  const toggleCollapse = (id, ev) => {
    ev.stopPropagation();
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const collapseAllStages = () => {
    const next = new Set();
    for (const ch of atlasRoot?.children || []) {
      if ((ch.children || []).length > 0) next.add(ch.id);
    }
    setCollapsedIds(next);
  };

  const expandAll = () => setCollapsedIds(new Set());

  // Non-passive native wheel + touch (1-finger pan, 2-finger pinch zoom) listeners
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (ev) => {
      ev.preventDefault();
      const rect = el.getBoundingClientRect();
      const mx = ev.clientX - rect.left;
      const my = ev.clientY - rect.top;
      const factor = ev.deltaY < 0 ? 1.12 : 0.89;
      setCam((c) => {
        const ns = Math.max(0.14, Math.min(2.2, c.s * factor));
        const ratio = ns / c.s;
        return {
          x: mx - (mx - c.x) * ratio,
          y: my - (my - c.y) * ratio,
          s: ns,
        };
      });
    };

    let touchState = null;
    const touchDist = (t0, t1) => Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
    const onTouchStart = (ev) => {
      if (ev.target.closest('.oss2-graph-controls')) return;
      if (ev.touches.length === 1) {
        if (ev.target.closest('button')) return;
        const t = ev.touches[0];
        const c = camRef.current;
        touchState = { mode: 'pan', x: t.clientX, y: t.clientY, cx: c.x, cy: c.y, moved: false };
      } else if (ev.touches.length === 2) {
        ev.preventDefault();
        const [a, b] = [ev.touches[0], ev.touches[1]];
        const rect = el.getBoundingClientRect();
        const c = camRef.current;
        touchState = {
          mode: 'pinch',
          dist: Math.max(10, touchDist(a, b)),
          midX: (a.clientX + b.clientX) * 0.5 - rect.left,
          midY: (a.clientY + b.clientY) * 0.5 - rect.top,
          cx: c.x,
          cy: c.y,
          cs: c.s,
        };
      }
    };
    const onTouchMove = (ev) => {
      if (!touchState) return;
      if (touchState.mode === 'pan' && ev.touches.length === 1) {
        const t = ev.touches[0];
        const dx = t.clientX - touchState.x;
        const dy = t.clientY - touchState.y;
        if (!touchState.moved && dx * dx + dy * dy < 16) return;
        touchState.moved = true;
        ev.preventDefault();
        setCam((c) => ({ ...c, x: touchState.cx + dx, y: touchState.cy + dy }));
      } else if (touchState.mode === 'pinch' && ev.touches.length === 2) {
        ev.preventDefault();
        const [a, b] = [ev.touches[0], ev.touches[1]];
        const rect = el.getBoundingClientRect();
        const nd = Math.max(10, touchDist(a, b));
        const mx = (a.clientX + b.clientX) * 0.5 - rect.left;
        const my = (a.clientY + b.clientY) * 0.5 - rect.top;
        const ns = Math.max(0.14, Math.min(2.2, touchState.cs * (nd / touchState.dist)));
        const ratio = ns / touchState.cs;
        setCam({
          x: mx - (touchState.midX - touchState.cx) * ratio,
          y: my - (touchState.midY - touchState.cy) * ratio,
          s: ns,
        });
      }
    };
    const onTouchEnd = () => {
      touchState = null;
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, []);

  const onMouseDown = (ev) => {
    if (ev.button === 1) ev.preventDefault(); // stop browser middle-click autoscroll
    if (ev.button !== 0 && ev.button !== 1) return;
    if (ev.button === 0 && (ev.target.closest('.oss2-node-card') || ev.target.closest('.oss2-graph-controls'))) return;
    setDragging(true);
    dragStartRef.current = { x: ev.clientX, y: ev.clientY, cx: cam.x, cy: cam.y };
  };

  const onMouseMove = (ev) => {
    const start = dragStartRef.current;
    if (!dragging || !start) return;
    const nx = start.cx + (ev.clientX - start.x);
    const ny = start.cy + (ev.clientY - start.y);
    setCam((c) => ({ ...c, x: nx, y: ny }));
  };

  const onMouseUp = () => {
    setDragging(false);
    dragStartRef.current = null;
  };

  const canJump3D = (node) => {
    if (!node) return false;
    if (node.kind === 'Stage' && node.params?.level != null) return true;
    if (node.stage?.level != null) return true;
    return false;
  };

  const handleJump = (node) => {
    if (!node) return;
    const stageParams = node.kind === 'Stage' ? node.params : node.stage;
    if (!stageParams || stageParams.level == null) return;
    const vol = getFacetVolumeInfo(node);
    onJumpTo3D?.({
      facetId: node.id,
      level: stageParams.level,
      area: stageParams.area ?? 1,
      center: vol?.center || null,
      radius: vol?.radius || 900,
    });
  };

  return (
    <div className="oss2-explorer-shell">
      <div className="oss2-explorer-toolbar">
        <input
          className="oss2-input oss2-explorer-search"
          type="search"
          placeholder="Search Lenses, Stages, params…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {[
          ['all', `All Lenses (${globalConfig?.total_facets ?? layout.items.length})`],
          ['Stage', `Stages (${globalConfig?.total_stages ?? ''})`],
          ['Lens', 'Lenses'],
          ['Side', 'Side'],
          ['Quest', 'Quest / Boss'],
          ['Modal', 'Modal'],
          ['red_coins', '🔴 key_red_coins'],
          ['active', '⚡ Active in Run'],
        ].map(([k, label]) => (
          <button
            key={k}
            className={`oss2-filter-chip${filterMode === k ? ' active' : ''}`}
            onClick={() => setFilterMode(k)}
          >
            {label}
          </button>
        ))}

        <div className="oss2-spacer" />

        <button
          className="oss2-btn"
          onClick={() => {
            setOrientation((o) => (o === 'LR' ? 'TD' : 'LR'));
            didInitialFitRef.current = false;
          }}
        >
          Layout: {orientation === 'LR' ? 'Horizontal →' : 'Vertical ↓'}
        </button>
        <button className="oss2-btn" onClick={expandAll}>Expand All</button>
        <button className="oss2-btn" onClick={collapseAllStages}>Collapse Stages</button>
        <button className="oss2-btn primary" onClick={fitToView}>Fit to View</button>
      </div>

      <div className={`oss2-explorer-body${selectedNode ? '' : ' no-side'}`}>
        <div
          ref={canvasRef}
          className={`oss2-graph-canvas${dragging ? ' dragging' : ''}`}
          onMouseDown={onMouseDown}
          onMouseMove={onMouseMove}
          onMouseUp={onMouseUp}
          onMouseLeave={onMouseUp}
        >
          <div
            className="oss2-graph-world"
            style={{ transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.s})` }}
          >
            <svg className="oss2-graph-svg" width="1" height="1">
              {layout.edges.map((e) => {
                const isSelEdge = selectedFacetId != null && (e.fromId === selectedFacetId || e.toId === selectedFacetId);
                const dimmed = matchSet && !matchSet.has(e.toId) && !matchSet.has(e.fromId);
                return (
                  <path
                    key={e.key}
                    d={e.d}
                    fill="none"
                    stroke={isSelEdge ? '#93c5fd' : e.active ? e.color : '#2e3c59'}
                    strokeWidth={isSelEdge ? 3.2 : e.active ? 2.2 : 1.5}
                    strokeOpacity={dimmed ? 0.14 : isSelEdge ? 1 : e.active ? 0.78 : 0.55}
                  />
                );
              })}
            </svg>

            {layout.items.map(({ node, x, y, w, h }) => {
              const cat = kindCategory(node.kind);
              const st = CATEGORY_STYLE[cat] || CATEGORY_STYLE.Modal;
              const accent = kindColor(node.kind);
              const isSelected = node.id === selectedFacetId;
              const isDimmed = matchSet != null && !matchSet.has(node.id);
              const cells = node.stats?.cells || 0;
              const bestF = node.stats?.best_frames;
              const firstEntry = getLensFirstEntry(venturiData, node.id, selectedStarId);
              const pills = gatePillsForNode(node).slice(0, 4);
              const hasKids = (node.children || []).length > 0;
              const isCollapsed = collapsedIds.has(node.id);

              return (
                <div
                  key={node.id}
                  className={`oss2-node-card${isSelected ? ' selected' : ''}${isDimmed ? ' dimmed' : ''}${cells > 0 || firstEntry ? ' active-run' : ''}`}
                  style={{
                    left: x,
                    top: y,
                    width: w,
                    minHeight: h,
                    borderColor: isSelected ? '#93c5fd' : (cells > 0 || firstEntry?.inSelectedStar) ? accent : st.border,
                  }}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onSelectFacet?.(node.id);
                  }}
                >
                  <div className="oss2-node-head">
                    <span
                      className="oss2-kind-badge"
                      style={{ color: accent, background: st.bg, borderColor: accent }}
                    >
                      {node.kind}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <span className="oss2-muted oss2-mono" style={{ fontSize: 10 }}>#{node.id}</span>
                      {hasKids && (
                        <button
                          className="oss2-collapse-btn"
                          title={isCollapsed ? 'Expand children' : 'Collapse children'}
                          onClick={(ev) => toggleCollapse(node.id, ev)}
                        >
                          {isCollapsed ? `▸ ${node.children.length}` : '▾'}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="oss2-node-title" title={node.name}>
                    {node.name}
                  </div>

                  {pills.length > 0 && (
                    <div className="oss2-pills">
                      {pills.map((p, idx) => (
                        <span key={idx} className={`oss2-pill ${p.tone}`}>{p.text}</span>
                      ))}
                    </div>
                  )}

                  <div className="oss2-node-stats-bar">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <span
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: '50%',
                          background: cells > 0 || firstEntry ? '#34d399' : '#475569',
                          boxShadow: cells > 0 || firstEntry ? '0 0 6px #34d399' : 'none',
                        }}
                      />
                      {cells > 0 ? (
                        <>
                          <b style={{ color: '#f1f5f9' }}>{formatNum(cells)}</b> cells
                        </>
                      ) : firstEntry ? (
                        <b style={{ color: firstEntry.inSelectedStar ? '#fde047' : '#7dd3fc' }}>
                          {firstEntry.framesActive}f hit
                        </b>
                      ) : (
                        <span className="oss2-muted">0 cells</span>
                      )}
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {firstEntry && onJumpLensFirstEntry ? (
                        <button
                          className={`venturi-jump-pill${firstEntry.inSelectedStar ? ' in-star' : ''}`}
                          title={`Skip to first entry of ${node.name} at f${firstEntry.frame} (${formatClock(firstEntry.frame)})`}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onJumpLensFirstEntry(node.id, { switchTo3D: true });
                          }}
                        >
                          ⏭ f{formatNum(firstEntry.frame)}
                        </button>
                      ) : bestF != null ? (
                        <b style={{ color: '#fde047' }}>f{bestF}</b>
                      ) : (
                        <span className="oss2-muted">unvisited</span>
                      )}
                      {run && node.stats?.replays?.enter_cell && replayM64Url(run, node.stats.replays.enter_cell.id) && (
                        <button
                          className="oss2-replay-mini"
                          title={`Replay entering ${node.name} (f${node.stats.replays.enter_cell.frames})`}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onPlayReplay?.(
                              node.stats.replays.enter_cell,
                              `${node.name} · Entering (f${node.stats.replays.enter_cell.frames})`,
                            );
                          }}
                        >
                          ▶
                        </button>
                      )}
                      {run && node.stats?.replays?.leave_cell && replayM64Url(run, node.stats.replays.leave_cell.id) && (
                        <button
                          className="oss2-replay-mini leave"
                          title={`Replay leaving ${node.name} (f${node.stats.replays.leave_cell.frames})`}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onPlayReplay?.(
                              node.stats.replays.leave_cell,
                              `${node.name} · Leaving (f${node.stats.replays.leave_cell.frames})`,
                            );
                          }}
                        >
                          ↪
                        </button>
                      )}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="oss2-graph-controls">
            <button className="oss2-btn" onClick={() => setCam((c) => ({ ...c, s: Math.min(2.2, c.s * 1.2) }))}>+</button>
            <button className="oss2-btn" onClick={() => setCam((c) => ({ ...c, s: Math.max(0.14, c.s * 0.82) }))}>−</button>
            <button className="oss2-btn" onClick={fitToView}>{Math.round(cam.s * 100)}% · Fit</button>
          </div>
        </div>

        {selectedNode && (
          <aside className="oss2-panel right">
            <div className="oss2-card">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span
                  className="oss2-kind-badge"
                  style={{
                    color: kindColor(selectedNode.kind),
                    borderColor: kindColor(selectedNode.kind),
                  }}
                >
                  {selectedNode.kind} · #{selectedNode.id}
                </span>
                <button className="oss2-btn" onClick={() => onSelectFacet?.(null)}>✕</button>
              </div>
              <h2 style={{ margin: '2px 0 0', fontSize: 16, color: '#f8fafc' }}>{selectedNode.name}</h2>
              {selectedNode.stage && selectedNode.kind !== 'Stage' && (
                <div className="oss2-muted">
                  Parent Stage: <b style={{ color: '#7dd3fc' }}>{selectedNode.stage.name}</b> ({formatLevelArea(selectedNode.stage.level, selectedNode.stage.area)})
                </div>
              )}
              {selectedNode.doc && (
                <p style={{ margin: '2px 0', color: '#cbd5e1', lineHeight: 1.45, fontSize: 11.5 }}>
                  {selectedNode.doc}
                </p>
              )}

              {(() => {
                const entry = getLensFirstEntry(venturiData, selectedNode.id, selectedStarId);
                return entry && onJumpLensFirstEntry ? (
                  <button
                    className="oss2-btn primary"
                    style={{ width: '100%', padding: '7px 10px', marginTop: 4 }}
                    onClick={() => onJumpLensFirstEntry(selectedNode.id, { switchTo3D: true })}
                  >
                    ⏭ Jump to First Entry · f{formatNum(entry.frame)} ({formatClock(entry.frame)})
                  </button>
                ) : null;
              })()}
              {canJump3D(selectedNode) && (
                <button
                  className="oss2-btn"
                  style={{ width: '100%', padding: '7px 10px', marginTop: 4 }}
                  onClick={() => handleJump(selectedNode)}
                >
                  🎯 Jump to 3D Lens Volume ({formatLevelArea(
                    selectedNode.kind === 'Stage' ? selectedNode.params?.level : selectedNode.stage?.level,
                    selectedNode.kind === 'Stage' ? selectedNode.params?.area : selectedNode.stage?.area,
                  )})
                </button>
              )}
            </div>

            <FacetReplayButtons node={selectedNode} run={run} onPlayReplay={onPlayReplay} />

            <div className="oss2-card">
              <div className="oss2-card-title">Live Run Stats</div>
              <div className="oss2-stat-grid">
                <div className="oss2-stat-box">
                  <div className="oss2-stat-label">Buckets / Cells</div>
                  <div className="oss2-stat-value">{formatNum(selectedNode.stats?.cells || 0)}</div>
                </div>
                <div className="oss2-stat-box">
                  <div className="oss2-stat-label">Best Frame</div>
                  <div className="oss2-stat-value" style={{ color: '#fde047' }}>
                    {selectedNode.stats?.best_frames != null ? `f${selectedNode.stats.best_frames}` : '—'}
                  </div>
                  <div className="oss2-stat-sub">{formatClock(selectedNode.stats?.best_frames)}</div>
                </div>
                <div className="oss2-stat-box">
                  <div className="oss2-stat-label">Visits</div>
                  <div className="oss2-stat-value">{formatNum(Math.round(selectedNode.stats?.visits || 0))}</div>
                </div>
                <div className="oss2-stat-box">
                  <div className="oss2-stat-label">Success Rate</div>
                  <div className="oss2-stat-value" style={{ color: '#34d399' }}>
                    {(selectedNode.stats?.visits || 0) > 0
                      ? `${(((selectedNode.stats.succ || 0) / selectedNode.stats.visits) * 100).toFixed(1)}%`
                      : '—'}
                  </div>
                </div>
              </div>
              {selectedNode.stats?.centroid && (
                <div className="oss2-muted oss2-mono" style={{ fontSize: 11 }}>
                  Centroid: [{selectedNode.stats.centroid.join(', ')}]
                </div>
              )}
            </div>

            <div className="oss2-card">
              <div className="oss2-card-title">Gating & Tracking</div>
              <div className="oss2-pills">
                {gatePillsForNode(selectedNode).length > 0 ? (
                  gatePillsForNode(selectedNode).map((p, i) => (
                    <span key={i} className={`oss2-pill ${p.tone}`}>{p.text}</span>
                  ))
                ) : (
                  <span className="oss2-muted">No special gate predicates</span>
                )}
              </div>
            </div>

            <div className="oss2-card">
              <div className="oss2-card-title">Raw JSON Params</div>
              {Object.keys(selectedNode.params || {}).length > 0 ? (
                <table className="oss2-kv-table">
                  <tbody>
                    {Object.entries(selectedNode.params).map(([k, v]) => (
                      <tr key={k}>
                        <td>{k}</td>
                        <td>{typeof v === 'object' ? JSON.stringify(v) : String(v)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <span className="oss2-muted">{'{}'}</span>
              )}
            </div>

            {selectedNode.fields?.length > 0 && (
              <div className="oss2-card">
                <div className="oss2-card-title">BucketKey Fields ({selectedNode.fields.length})</div>
                <div className="oss2-pills">
                  {selectedNode.fields.map((f, idx) => (
                    <span key={idx} className="oss2-pill grid">
                      {idx}:{f}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
