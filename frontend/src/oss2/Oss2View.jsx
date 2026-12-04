import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchAtlas,
  fetchAtlases,
  fetchCellKey,
  fetchRunData,
  fetchRuns,
  isStaticMode,
  flattenAtlas,
  formatClock,
  formatLevelArea,
  formatNum,
  gatePillsForNode,
  getFacetVolumeInfo,
  kindColor,
  matchesLevelArea,
  replayM64Url,
} from './api';
import Oss2Map3D from './Oss2Map3D';
import Oss2AtlasExplorer from './Oss2AtlasExplorer';
import FacetReplayButtons from './ReplayButtons';
import { defaultGeomMode, nextGeomMode, saveGeomMode } from '../oss/geomPrefs';
import './oss2.css';

const GEOM_OPACITY = { solid: 1, ghost: 0.28, off: 0 };

const DEFAULT_TOGGLES = {
  showLens: true,
  showSide: true,
  showQuest: true,
  showStageGrid: false,
  showWireframes: true,
  showLabels: true,
  volumeOpacity: 0.24,
  showCells: true,
  showLineage: true,
  showBusy: true,
  redCoinsOnly: false,
  colorBy: 'frames',
  levelOpacity: 1,
  levelWireframe: false,
};

const DEFAULT_ATLAS = 'star16.json';

export default function Oss2View({ state, onState, onPlay, onBack }) {
  const [page, setPage] = useState(state?.page === 'explorer' ? 'explorer' : 'live3d');
  const [runs, setRuns] = useState([]);
  const [atlases, setAtlases] = useState([]);
  const [selectedRun, setSelectedRun] = useState(state?.run || '');
  const [selectedAtlasFile, setSelectedAtlasFile] = useState(DEFAULT_ATLAS);
  const [autoRefresh, setAutoRefresh] = useState(true);
  // True when serving the bundled public/oss2/ snapshot (GitHub Pages, no :8095 server).
  const [staticSnapshot, setStaticSnapshot] = useState(false);

  const [atlasPayload, setAtlasPayload] = useState(null);
  const [runData, setRunData] = useState(null);
  const [levelArea, setLevelArea] = useState(() =>
    state?.level != null ? { level: Number(state.level), area: Number(state.area || 1) } : null,
  );
  const activeZone = ((levelArea?.level ?? 6) << 8) | (levelArea?.area ?? 1);
  const [geomMode, setGeomMode] = useState(() => defaultGeomMode(activeZone));
  const [toggles, setToggles] = useState(() => ({
    ...DEFAULT_TOGGLES,
    levelOpacity: GEOM_OPACITY[defaultGeomMode(((state?.level != null ? Number(state.level) : 6) << 8) | (state?.area ? Number(state.area) : 1))],
  }));

  const [selectedFacetId, setSelectedFacetId] = useState(
    state?.facet != null ? Number(state.facet) : null,
  );
  const [selectedCell, setSelectedCell] = useState(null);
  const [selectedCellRawKey, setSelectedCellRawKey] = useState(null);
  const [inspectorTab, setInspectorTab] = useState('volume'); // 'volume' | 'cell'
  const [focusRequest, setFocusRequest] = useState(null);
  const [fitSeq, setFitSeq] = useState(0);
  const [error, setError] = useState(null);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [lastRefreshMs, setLastRefreshMs] = useState(null);
  const [autoPausedNote, setAutoPausedNote] = useState(null);
  const [loadingZone, setLoadingZone] = useState(false);

  // Collapsible Global Info cards
  const [openGlobal, setOpenGlobal] = useState({
    root: true,
    tracking: true,
    telemetry: true,
    operators: false,
  });

  const userPickedLevelRef = useRef(state?.level != null);
  const runPickerRef = useRef(null);
  const runWheelTimerRef = useRef(null);
  const atlasAbortRef = useRef(null);
  const runDataAbortRef = useRef(null);
  const atlasEtagRef = useRef(null);
  const runDataEtagRef = useRef(null);
  const atlasTargetKeyRef = useRef('');
  const runDataTargetKeyRef = useRef('');
  const refreshInFlightRef = useRef(false);
  const levelAreaRef = useRef(levelArea);
  levelAreaRef.current = levelArea;
  const pollCountRef = useRef(0);

  // Per-area geometry visibility defaults (shared with tree/cells/routes/ar views).
  useEffect(() => {
    const mode = defaultGeomMode(activeZone);
    setGeomMode(mode);
    setToggles((prev) => ({ ...prev, levelOpacity: GEOM_OPACITY[mode] }));
  }, [activeZone]);

  // Sync URL query params
  useEffect(() => {
    onState?.({
      run: selectedRun || '1',
      page: page === 'explorer' ? 'explorer' : undefined,
      level: levelArea?.level,
      area: levelArea?.area,
      facet: selectedFacetId ?? undefined,
    });
  }, [selectedRun, page, levelArea, selectedFacetId, onState]);

  // Load runs list (and atlases on initial mount or manual refresh)
  const loadLists = useCallback(async ({ includeAtlases = false } = {}) => {
    try {
      const rRes = await fetchRuns();
      const rList = rRes?.runs || [];
      setRuns(rList);
      if (includeAtlases) {
        const aRes = await fetchAtlases();
        const aList = aRes?.atlases || [];
        setAtlases(aList);
        // Default standalone atlas: star16.json live; the first featured atlas
        // (star120_jp.json) in the static snapshot; else whatever exists.
        setSelectedAtlasFile((prev) => {
          if (isStaticMode() && prev === DEFAULT_ATLAS && aList[0]?.featured) return aList[0].filename;
          return aList.some((a) => a.filename === prev) ? prev : aList[0]?.filename || prev;
        });
      }
      if (isStaticMode()) {
        setStaticSnapshot(true);
        setAutoRefresh(false);
      }
      setSelectedRun((prev) => {
        if (prev && prev !== '1' && rList.some((r) => r.name === prev)) return prev;
        // Prefer live run, else newest run
        const live = rList.find((r) => r.live);
        return live ? live.name : rList[0]?.name || '';
      });
      setError(null);
    } catch (e) {
      if (e?.name === 'AbortError') return;
      setError(`Data server unreachable: ${e.message}`);
    }
  }, []);

  useEffect(() => {
    loadLists({ includeAtlases: true });
  }, [loadLists]);

  // Fetch Atlas (only when run/atlas changes, or on explicit/auto refresh with ETag 304)
  const loadAtlasOnly = useCallback(async ({ force = false } = {}) => {
    const targetKey = selectedRun ? `run:${selectedRun}` : `atlas:${selectedAtlasFile}`;
    if (atlasTargetKeyRef.current !== targetKey) {
      atlasTargetKeyRef.current = targetKey;
      atlasEtagRef.current = null;
    }
    atlasAbortRef.current?.abort();
    const ac = new AbortController();
    atlasAbortRef.current = ac;

    const res = await fetchAtlas(
      selectedRun ? { run: selectedRun } : { atlas: selectedAtlasFile },
      { signal: ac.signal, etag: force ? null : atlasEtagRef.current },
    );
    if (ac.signal.aborted) return null;
    if (res.etag) atlasEtagRef.current = res.etag;
    if (!res.notModified && res.data) {
      setAtlasPayload(res.data);
      if (!selectedRun && !levelAreaRef.current) {
        const firstStage = res.data?.global_config?.stages?.[0];
        if (firstStage?.level != null) {
          setLevelArea({ level: firstStage.level, area: firstStage.area ?? 1 });
        } else {
          setLevelArea({ level: 6, area: 1 });
        }
      }
    }
    return res;
  }, [selectedRun, selectedAtlasFile]);

  // Fetch active Level/Area cell cloud only (fast, aborts stale area switches immediately)
  const loadRunDataOnly = useCallback(async ({ force = false, areaOverride = undefined } = {}) => {
    if (!selectedRun) {
      setRunData(null);
      return null;
    }
    const la = areaOverride !== undefined ? areaOverride : levelAreaRef.current;
    const reqLevel = userPickedLevelRef.current && la ? la.level : undefined;
    const reqArea = userPickedLevelRef.current && la ? la.area : undefined;
    const targetKey = `${selectedRun}:${reqLevel ?? 'auto'}:${reqArea ?? 'auto'}`;
    if (runDataTargetKeyRef.current !== targetKey) {
      runDataTargetKeyRef.current = targetKey;
      runDataEtagRef.current = null;
    }

    runDataAbortRef.current?.abort();
    const ac = new AbortController();
    runDataAbortRef.current = ac;
    setLoadingZone(true);

    try {
      const res = await fetchRunData(
        {
          run: selectedRun,
          level: reqLevel,
          area: reqArea,
          maxCells: 6000,
        },
        { signal: ac.signal, etag: force ? null : runDataEtagRef.current },
      );
      if (ac.signal.aborted) return null;
      if (res.etag) runDataEtagRef.current = res.etag;
      if (!res.notModified && res.data) {
        setRunData(res.data);
        if (!userPickedLevelRef.current || !la) {
          setLevelArea({ level: res.data.level, area: res.data.area });
        }
      }
      return res;
    } finally {
      if (runDataAbortRef.current === ac) setLoadingZone(false);
    }
  }, [selectedRun]);

  // Full refresh (Atlas + active area runData in parallel, measured for >2s auto-pause)
  const loadAllData = useCallback(async ({ force = false, isAuto = false, includeRuns = false } = {}) => {
    if (isAuto && refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    const t0 = performance.now();
    try {
      const tasks = [loadAtlasOnly({ force })];
      if (selectedRun) tasks.push(loadRunDataOnly({ force }));
      else setRunData(null);
      if (includeRuns) tasks.push(loadLists({ includeAtlases: force }));
      await Promise.all(tasks);
      const dt = Math.round(performance.now() - t0);
      setLastRefreshMs(dt);
      setLastUpdated(new Date());
      setError(null);
      if (isAuto && dt > 2000) {
        setAutoRefresh(false);
        setAutoPausedNote(`Auto-refresh paused (refresh took ${(dt / 1000).toFixed(1)}s > 2s)`);
      }
    } catch (e) {
      if (e?.name === 'AbortError') return;
      setError(`Failed to load oss2 data: ${e.message}`);
    } finally {
      refreshInFlightRef.current = false;
    }
  }, [selectedRun, loadAtlasOnly, loadRunDataOnly, loadLists]);

  // Reload Atlas + RunData when run or standalone atlas changes
  useEffect(() => {
    loadAllData({ force: false, isAuto: false });
  }, [selectedRun, selectedAtlasFile, loadAllData]);

  // Fast area switch: ONLY fetch run_data for the new (level, area), never re-fetch Atlas/Runs!
  useEffect(() => {
    if (!selectedRun || !userPickedLevelRef.current || !levelArea) return;
    const t0 = performance.now();
    loadRunDataOnly({ force: false, areaOverride: levelArea })
      .then(() => {
        setLastRefreshMs(Math.round(performance.now() - t0));
        setLastUpdated(new Date());
      })
      .catch((e) => {
        if (e?.name !== 'AbortError') setError(`Failed to load area data: ${e.message}`);
      });
  }, [selectedRun, levelArea, loadRunDataOnly]);

  // Abort any pending requests on unmount
  useEffect(() => {
    return () => {
      atlasAbortRef.current?.abort();
      runDataAbortRef.current?.abort();
    };
  }, []);

  // Serialized auto-refresh: waits 3s AFTER previous refresh finishes, skips hidden tabs,
  // and auto-pauses if a refresh takes > 2 seconds.
  useEffect(() => {
    if (!autoRefresh) return;
    let cancelled = false;
    let timer = null;

    const schedule = () => {
      if (cancelled) return;
      timer = setTimeout(async () => {
        if (cancelled) return;
        if (!document.hidden) {
          pollCountRef.current += 1;
          await loadAllData({
            force: false,
            isAuto: true,
            includeRuns: pollCountRef.current % 5 === 0,
          });
        }
        schedule();
      }, 3000);
    };
    schedule();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [autoRefresh, loadAllData]);

  // Lazily fetch raw_key only for the single cell the user inspects
  useEffect(() => {
    if (!selectedCell || !selectedRun) {
      setSelectedCellRawKey(null);
      return;
    }
    if (selectedCell.raw_key) {
      setSelectedCellRawKey(selectedCell.raw_key);
      return;
    }
    const ac = new AbortController();
    setSelectedCellRawKey(null);
    fetchCellKey({ run: selectedRun, id: selectedCell.id }, { signal: ac.signal })
      .then((res) => {
        if (!ac.signal.aborted) setSelectedCellRawKey(res?.raw_key || []);
      })
      .catch(() => {});
    return () => ac.abort();
  }, [selectedCell, selectedRun]);

  // Flatten Atlas tree for fast lookups
  const flatAtlas = useMemo(() => flattenAtlas(atlasPayload?.atlas), [atlasPayload?.atlas]);

  const stageNameById = useMemo(() => {
    const m = new Map();
    for (const s of flatAtlas.stages) m.set(s.id, s.name);
    return m;
  }, [flatAtlas.stages]);

  // All available Level/Area options (union of run zones + Atlas stages)
  const levelOptions = useMemo(() => {
    const map = new Map();
    for (const z of runData?.zones || atlasPayload?.run_telemetry?.zones || []) {
      const key = `${z.level}:${z.area}`;
      map.set(key, {
        level: z.level,
        area: z.area,
        cells: z.cells,
        max_stars: z.max_stars,
        max_keys: z.max_keys,
        max_red_coins: z.max_red_coins,
        best_frames: z.best_frames,
        stagesCount: (z.stage_ids || []).length,
      });
    }
    for (const st of atlasPayload?.global_config?.stages || []) {
      if (st.level == null) continue;
      const area = st.area ?? 1;
      const key = `${st.level}:${area}`;
      if (!map.has(key)) {
        map.set(key, {
          level: st.level,
          area,
          cells: 0,
          max_stars: 0,
          max_keys: 0,
          max_red_coins: 0,
          best_frames: null,
          stagesCount: 1,
        });
      }
    }
    return [...map.values()].sort((a, b) => {
      // Non-menu with cells first, then by cells desc, then level asc
      const am = a.level >= 4 ? 1 : 0;
      const bm = b.level >= 4 ? 1 : 0;
      if (a.cells > 0 !== b.cells > 0) return b.cells - a.cells;
      if (am !== bm) return bm - am;
      if (b.cells !== a.cells) return b.cells - a.cells;
      return a.level - b.level || a.area - b.area;
    });
  }, [runData?.zones, atlasPayload?.run_telemetry?.zones, atlasPayload?.global_config?.stages]);

  // Facets belonging to the active (level, area)
  const facetsInLevel = useMemo(() => {
    if (!levelArea) return [];
    return flatAtlas.nodes.filter((n) => matchesLevelArea(n, levelArea.level, levelArea.area));
  }, [flatAtlas.nodes, levelArea]);

  const selectedFacet = selectedFacetId != null ? flatAtlas.byId.get(selectedFacetId) || null : null;

  const currentRunMeta = useMemo(
    () => runs.find((r) => r.name === selectedRun) || null,
    [runs, selectedRun],
  );

  const isLive = Boolean(runData?.live || atlasPayload?.run_telemetry?.live || currentRunMeta?.live);
  const globalCfg = atlasPayload?.global_config;
  const telemetry = atlasPayload?.run_telemetry;

  const setToggle = (k, v) => setToggles((prev) => ({ ...prev, [k]: v }));

  const cycleGeom = useCallback(() => {
    setGeomMode((prev) => {
      const next = nextGeomMode(prev);
      saveGeomMode(activeZone, next);
      setToggles((t) => ({ ...t, levelOpacity: GEOM_OPACITY[next] }));
      return next;
    });
  }, [activeZone]);

  const handleLevelOpacity = (op) => {
    setToggle('levelOpacity', op);
    setGeomMode(op <= 0.01 ? 'off' : op >= 0.99 ? 'solid' : 'ghost');
  };

  const handleSelectRun = useCallback((name) => {
    userPickedLevelRef.current = false;
    setSelectedCell(null);
    setSelectedRun(name);
  }, []);

  // Mouse wheel over the run dropdown steps through runs (debounced, as in tree & scattershot views).
  useEffect(() => {
    const sel = runPickerRef.current;
    if (!sel) return;
    const onWheel = (e) => {
      e.preventDefault();
      const i = Math.max(0, Math.min(sel.options.length - 1, sel.selectedIndex + Math.sign(e.deltaY)));
      if (i === sel.selectedIndex) return;
      sel.selectedIndex = i;
      clearTimeout(runWheelTimerRef.current);
      runWheelTimerRef.current = setTimeout(() => handleSelectRun(sel.value), 250);
    };
    sel.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      clearTimeout(runWheelTimerRef.current);
      sel.removeEventListener('wheel', onWheel);
    };
  }, [runs, handleSelectRun]);

  const handleSelectLevelArea = (level, area) => {
    userPickedLevelRef.current = true;
    setSelectedCell(null);
    setLevelArea({ level, area });
  };

  const handleSelectFacet = (id) => {
    setSelectedFacetId(id);
    if (id != null) setInspectorTab('volume');
  };

  const handleSelectCell = (cell) => {
    setSelectedCell(cell);
    if (cell) setInspectorTab('cell');
  };

  const focusFacet = (node) => {
    if (!node) return;
    const info = getFacetVolumeInfo(node);
    if (info?.center) {
      setFocusRequest({ id: node.id, center: info.center, radius: info.radius || 900, seq: Date.now() });
    }
  };

  const handleJumpTo3D = ({ facetId, level, area, center, radius }) => {
    const nextArea = area ?? 1;
    userPickedLevelRef.current = true;
    setLevelArea({ level, area: nextArea });
    setSelectedFacetId(facetId);
    setInspectorTab('volume');
    setPage('live3d');
    if (center) {
      setFocusRequest({
        id: facetId,
        center,
        radius: radius || 900,
        level,
        area: nextArea,
        seq: Date.now(),
      });
    }
  };

  const handlePlayReplay = useCallback(
    (cellRef, title) => {
      if (!selectedRun || !cellRef || cellRef.id == null) return;
      const url = replayM64Url(selectedRun, cellRef.id);
      if (!url) return;
      const frames = Number(cellRef.frames) || 0;
      const start = Math.max(0, frames - 150);
      const replayTitle = title || `${selectedRun} · cell #${cellRef.id} (f${frames})`;
      const backState = {
        run: selectedRun,
        page: page === 'explorer' ? 'explorer' : undefined,
        level: levelArea?.level,
        area: levelArea?.area,
        facet: selectedFacetId ?? undefined,
      };
      if (onPlay) {
        onPlay({ url, start, title: replayTitle, state: backState });
      } else {
        const dest = new URL(window.location.href);
        dest.search = '';
        dest.searchParams.set('m64', url);
        if (start > 0) dest.searchParams.set('start', String(start));
        dest.searchParams.set('back', 'oss2');
        dest.searchParams.set('oss2', backState.run || '1');
        if (backState.page) dest.searchParams.set('page', backState.page);
        if (backState.level != null) dest.searchParams.set('level', String(backState.level));
        if (backState.area != null) dest.searchParams.set('area', String(backState.area));
        if (backState.facet != null) dest.searchParams.set('facet', String(backState.facet));
        window.location.href = dest.toString();
      }
    },
    [selectedRun, page, levelArea, selectedFacetId, onPlay],
  );

  // Decode selectedCell's raw_key entries into readable Facet.field = value rows
  const decodedCellKey = useMemo(() => {
    const rk = selectedCell?.raw_key || selectedCellRawKey;
    if (!rk || !rk.length) return [];
    const fmap = runData?.facets_map || {};
    return rk.map(([oid, fidx, val]) => {
      const f = fmap[String(oid)] || flatAtlas.byId.get(oid);
      const fname = f?.fields?.[fidx] ?? `f${fidx}`;
      return {
        oid,
        facetName: f?.name || `Facet #${oid}`,
        kind: f?.kind || '',
        field: fname,
        val,
      };
    });
  }, [selectedCell, selectedCellRawKey, runData?.facets_map, flatAtlas.byId]);

  const cellById = useMemo(() => {
    const m = new Map();
    for (const c of runData?.cells || []) m.set(c.id, c);
    return m;
  }, [runData?.cells]);

  const stagesWithSpecialTracking = useMemo(() => {
    const all = globalCfg?.stages || [];
    return all.filter(
      (s) => s.key_red_coins || s.key_health || s.key_coins || s.require_ddd_sub !== null && s.require_ddd_sub !== undefined,
    );
  }, [globalCfg?.stages]);

  return (
    <div className="oss2-shell">
      {/* Shared Top Bar */}
      <header className="oss2-topbar">
        {onBack && (
          <button className="oss2-btn" onClick={onBack} title="Return to SM64 Viewer Home">
            ← Home
          </button>
        )}
        <div className="oss2-brand">
          <h1>OSS2 Atlas-Directive</h1>
          <span className="oss2-brand-tag">Visualizer</span>
        </div>

        <div className="oss2-page-tabs" role="tablist" aria-label="OSS2 View Mode">
          <button
            role="tab"
            aria-selected={page === 'live3d'}
            className={`oss2-tab${page === 'live3d' ? ' active' : ''}`}
            onClick={() => setPage('live3d')}
          >
            🌐 3D Live View
          </button>
          <button
            role="tab"
            aria-selected={page === 'explorer'}
            className={`oss2-tab${page === 'explorer' ? ' active' : ''}`}
            onClick={() => setPage('explorer')}
          >
            🗺️ Atlas Explorer
          </button>
        </div>

        <select
          ref={runPickerRef}
          className="oss2-select"
          value={selectedRun}
          onChange={(e) => handleSelectRun(e.target.value)}
          title="Select an OSS2 search run (scroll wheel to step through runs)"
        >
          <option value="">{staticSnapshot ? `📚 Browse ${atlases.length} Atlases (no run)` : '(Standalone Atlas — No Run)'}</option>
          {runs.map((r) => (
            <option key={r.name} value={r.name}>
              {r.live ? '● LIVE · ' : ''}
              {r.name} ({formatNum(r.cells_count)} cells
              {r.max_stars != null ? ` · ★${r.max_stars}` : ''}
              {r.max_keys ? ` 🔑${r.max_keys}` : ''})
            </option>
          ))}
        </select>

        {!selectedRun && atlases.length > 0 && (
          <select
            className="oss2-select"
            value={selectedAtlasFile}
            onChange={(e) => setSelectedAtlasFile(e.target.value)}
            title="Select standalone Atlas JSON"
          >
            {atlases.map((a) => (
              <option key={a.filename} value={a.filename}>
                {a.featured ? '★ ' : ''}{a.name} ({a.filename}{a.stages_count != null ? ` · ${a.stages_count} stages / ${a.facets_count} facets` : ''})
              </option>
            ))}
          </select>
        )}

        <span className={`oss2-live-badge ${isLive ? 'live' : 'idle'}`}>
          {isLive && <span className="oss2-pulse-dot" />}
          {isLive ? 'LIVE' : selectedRun ? 'STATIC' : 'ATLAS ONLY'}
        </span>
        {staticSnapshot && (
          <span
            className="oss2-pill dim"
            title="No oss2_viz_server here (GitHub Pages): showing a bundled snapshot of real OSS2 atlases and runs. Run oss2_viz_server.py on :8095 locally for live data."
          >
            📦 Static snapshot
          </span>
        )}

        <div className="oss2-spacer" />

        {telemetry && (
          <span className="oss2-muted oss2-mono" style={{ whiteSpace: 'nowrap', fontSize: 11 }}>
            {formatNum(telemetry.total_cells)} buckets · ★{telemetry.max_stars} · 🔑{telemetry.max_keys} · best f{telemetry.best_frames}
          </span>
        )}

        {!staticSnapshot && <button
          className={`oss2-btn${autoRefresh ? ' active' : ''}`}
          onClick={() => {
            setAutoPausedNote(null);
            setAutoRefresh((v) => !v);
          }}
          title={autoPausedNote || 'Automatically refresh every 3s (auto-pauses if refresh takes > 2s)'}
        >
          {autoRefresh ? '⏱ Auto 3s: ON' : autoPausedNote ? '⏸ Auto: PAUSED (>2s)' : '⏱ Auto 3s: OFF'}
        </button>}

        <button
          className="oss2-btn"
          onClick={() => {
            loadAllData({ force: true, isAuto: false, includeRuns: true });
          }}
          title="Refresh now"
        >
          {loadingZone ? '⏳ Loading…' : '↻ Refresh'}
        </button>

        {lastUpdated && (
          <span
            className="oss2-muted oss2-mono"
            style={{ fontSize: 10.5, whiteSpace: 'nowrap' }}
            title={autoPausedNote || undefined}
          >
            {lastUpdated.toLocaleTimeString()}
            {lastRefreshMs != null ? ` (${lastRefreshMs}ms)` : ''}
          </span>
        )}
      </header>

      {autoPausedNote && !autoRefresh && (
        <div
          className="oss2-error-banner"
          style={{ background: 'rgba(245, 158, 11, 0.14)', borderColor: 'rgba(245, 158, 11, 0.45)', color: '#fde68a' }}
        >
          <span>⏸ {autoPausedNote}</span>
          <button
            className="oss2-btn"
            onClick={() => {
              setAutoPausedNote(null);
              setAutoRefresh(true);
            }}
          >
            Resume Auto-Refresh
          </button>
        </div>
      )}

      {error && (
        <div className="oss2-error-banner">
          <span>⚠ {error}</span>
          <button className="oss2-btn" onClick={() => loadAllData({ force: true, isAuto: false, includeRuns: true })}>Retry</button>
        </div>
      )}

      {/* PAGE 1: 3D LIVE VIEW */}
      {page === 'live3d' ? (
        <div className="oss2-live-grid">
          {/* LEFT PANEL: Level selector, Toggles, Global Info */}
          <aside className="oss2-panel left">
            {/* Level / Area Selector */}
            <div className="oss2-card">
              <div className="oss2-card-head" onClick={() => setFitSeq((s) => s + 1)}>
                <span className="oss2-card-title">📍 Level / Area ({levelOptions.length})</span>
                <button
                  className="oss2-btn"
                  style={{ padding: '2px 7px', fontSize: 11 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setFitSeq((s) => s + 1);
                  }}
                >
                  Fit View
                </button>
              </div>
              <div className="oss2-level-list">
                {levelOptions.map((opt) => {
                  const active = levelArea && opt.level === levelArea.level && opt.area === levelArea.area;
                  return (
                    <button
                      key={`${opt.level}:${opt.area}`}
                      className={`oss2-level-item${active ? ' active' : ''}`}
                      onClick={() => handleSelectLevelArea(opt.level, opt.area)}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {formatLevelArea(opt.level, opt.area)}
                      </span>
                      <span className="oss2-level-meta">
                        {opt.max_red_coins > 0 && <span style={{ color: '#fca5a5' }}>🔴{opt.max_red_coins}</span>}
                        {opt.max_stars > 0 && <span style={{ color: '#fde047' }}>★{opt.max_stars}</span>}
                        <b style={{ color: opt.cells > 0 ? '#e2e8f0' : '#475569' }}>
                          {formatNum(opt.cells)}
                        </b>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Comprehensive Toggles Panel */}
            <div className="oss2-card">
              <div className="oss2-card-title">🎛️ 3D Volumes & Data Toggles</div>

              <div className="oss2-subhead">Facet Volumes</div>
              <div className="oss2-toggle-grid">
                <label className="oss2-check">
                  <input type="checkbox" checked={toggles.showLens} onChange={(e) => setToggle('showLens', e.target.checked)} />
                  <span className="oss2-swatch" style={{ background: '#34d399' }} /> Lens
                </label>
                <label className="oss2-check">
                  <input type="checkbox" checked={toggles.showSide} onChange={(e) => setToggle('showSide', e.target.checked)} />
                  <span className="oss2-swatch" style={{ background: '#fbbf24' }} /> Side Planes
                </label>
                <label className="oss2-check">
                  <input type="checkbox" checked={toggles.showQuest} onChange={(e) => setToggle('showQuest', e.target.checked)} />
                  <span className="oss2-swatch" style={{ background: '#fb7185' }} /> Quest/Boss
                </label>
                <label className="oss2-check">
                  <input type="checkbox" checked={toggles.showStageGrid} onChange={(e) => setToggle('showStageGrid', e.target.checked)} />
                  <span className="oss2-swatch" style={{ background: '#38bdf8' }} /> Stage Grid
                </label>
                <label className="oss2-check">
                  <input type="checkbox" checked={toggles.showWireframes} onChange={(e) => setToggle('showWireframes', e.target.checked)} />
                  Wireframes
                </label>
                <label className="oss2-check">
                  <input type="checkbox" checked={toggles.showLabels} onChange={(e) => setToggle('showLabels', e.target.checked)} />
                  3D Labels
                </label>
              </div>
              <div className="oss2-slider-row">
                <span>Vol Opacity</span>
                <input
                  type="range"
                  min={0.05}
                  max={0.75}
                  step={0.02}
                  value={toggles.volumeOpacity}
                  onChange={(e) => setToggle('volumeOpacity', Number(e.target.value))}
                />
                <span className="oss2-slider-val">{Math.round(toggles.volumeOpacity * 100)}%</span>
              </div>

              <div className="oss2-subhead">Archive Data & Geometry</div>
              <div className="oss2-toggle-grid">
                <label className="oss2-check">
                  <input type="checkbox" checked={toggles.showCells} onChange={(e) => setToggle('showCells', e.target.checked)} />
                  Atlas Cells
                </label>
                <label className="oss2-check">
                  <input type="checkbox" checked={toggles.showLineage} onChange={(e) => setToggle('showLineage', e.target.checked)} />
                  Best Lineage
                </label>
                <label className="oss2-check">
                  <input type="checkbox" checked={toggles.showBusy} onChange={(e) => setToggle('showBusy', e.target.checked)} />
                  Busy/Cutscene
                </label>
                <label className="oss2-check">
                  <input type="checkbox" checked={toggles.redCoinsOnly} onChange={(e) => setToggle('redCoinsOnly', e.target.checked)} />
                  🔴 Red Coins Only
                </label>
              </div>

              <div className="oss2-slider-row">
                <span>Color By</span>
                <select
                  className="oss2-select"
                  style={{ flex: 1 }}
                  value={toggles.colorBy}
                  onChange={(e) => setToggle('colorBy', e.target.value)}
                >
                  <option value="frames">Frame (Early → Late)</option>
                  <option value="stars">Star Count</option>
                  <option value="visits">Visits (Log)</option>
                  <option value="stage">Group / Stage</option>
                  <option value="red_coins">Red Coins (0 → 8)</option>
                </select>
              </div>

              <div className="oss2-slider-row">
                <span>Level Geo</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={toggles.levelOpacity}
                  onChange={(e) => handleLevelOpacity(Number(e.target.value))}
                />
                <span className="oss2-slider-val">{Math.round(toggles.levelOpacity * 100)}%</span>
              </div>
              <label className="oss2-check">
                <input
                  type="checkbox"
                  checked={toggles.levelWireframe}
                  onChange={(e) => setToggle('levelWireframe', e.target.checked)}
                />
                SM64 Level Wireframe
              </label>
            </div>

            {/* Global Info Panel: Root Atlas Settings */}
            {globalCfg && (
              <div className="oss2-card">
                <div
                  className="oss2-card-head"
                  onClick={() => setOpenGlobal((g) => ({ ...g, root: !g.root }))}
                >
                  <span className="oss2-card-title">🧭 Root Atlas Global Config</span>
                  <span className="oss2-muted">{openGlobal.root ? '▾' : '▸'}</span>
                </div>
                {openGlobal.root && (
                  <>
                    <div style={{ fontWeight: 700, color: '#f8fafc' }}>
                      {globalCfg.name}{' '}
                      <span className="oss2-muted" style={{ fontWeight: 400 }}>
                        ({globalCfg.total_stages} stages · {globalCfg.total_facets} facets)
                      </span>
                    </div>
                    <div className="oss2-pills">
                      <span className="oss2-pill grid">grid_log2: {globalCfg.grid_log2} ({1 << globalCfg.grid_log2}u)</span>
                      <span className={`oss2-pill ${globalCfg.key_red_coins ? 'redcoin' : 'bool-off'}`}>
                        key_red_coins: {String(globalCfg.key_red_coins)}
                      </span>
                      <span className={`oss2-pill ${globalCfg.key_holding ? 'bool-on' : 'bool-off'}`}>
                        key_holding: {String(globalCfg.key_holding)}
                      </span>
                      <span className={`oss2-pill ${globalCfg.key_ddd_sub ? 'ddd' : 'bool-off'}`}>
                        key_ddd_sub: {String(globalCfg.key_ddd_sub)}
                      </span>
                      {globalCfg.key_save_mask ? (
                        <span className="oss2-pill dim">save_mask: 0x{globalCfg.key_save_mask.toString(16)}</span>
                      ) : null}
                    </div>
                    {globalCfg.doc && (
                      <div className="oss2-muted" style={{ fontSize: 11, lineHeight: 1.4 }}>
                        {globalCfg.doc}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Global Info Panel: Per-Stage Special Tracking */}
            {globalCfg && (
              <div className="oss2-card">
                <div
                  className="oss2-card-head"
                  onClick={() => setOpenGlobal((g) => ({ ...g, tracking: !g.tracking }))}
                >
                  <span className="oss2-card-title">
                    🏷️ Stage Tracking Rules ({stagesWithSpecialTracking.length})
                  </span>
                  <span className="oss2-muted">{openGlobal.tracking ? '▾' : '▸'}</span>
                </div>
                {openGlobal.tracking && (
                  <div className="oss2-stage-track-list">
                    {stagesWithSpecialTracking.map((s) => (
                      <div
                        key={s.id}
                        className="oss2-stage-track-row"
                        onClick={() => {
                          if (s.level != null) handleSelectLevelArea(s.level, s.area ?? 1);
                          handleSelectFacet(s.id);
                        }}
                      >
                        <div className="oss2-stage-track-top">
                          <span>{s.name}</span>
                          <span className="oss2-muted oss2-mono" style={{ fontSize: 10.5 }}>
                            L{s.level}{s.area != null ? ` A${s.area}` : ''} · {formatNum(s.cells)}c
                          </span>
                        </div>
                        <div className="oss2-pills">
                          {s.key_red_coins && (
                            <span className="oss2-pill redcoin">
                              🔴 key_red_coins{s.red_coin_star != null ? ` (star ${s.red_coin_star})` : ''}
                            </span>
                          )}
                          {s.key_health && <span className="oss2-pill health">❤️ key_health</span>}
                          {s.key_coins && <span className="oss2-pill coin">🪙 key_coins</span>}
                          {s.require_ddd_sub === true && <span className="oss2-pill ddd">🌊 require_ddd_sub: true</span>}
                          {s.require_ddd_sub === false && <span className="oss2-pill ddd">🌊 require_ddd_sub: false</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Global Info Panel: Live Run Telemetry */}
            {telemetry && (
              <div className="oss2-card">
                <div
                  className="oss2-card-head"
                  onClick={() => setOpenGlobal((g) => ({ ...g, telemetry: !g.telemetry }))}
                >
                  <span className="oss2-card-title">📊 Live Run Telemetry</span>
                  <span className="oss2-muted">{openGlobal.telemetry ? '▾' : '▸'}</span>
                </div>
                {openGlobal.telemetry && (
                  <>
                    <div className="oss2-stat-grid">
                      <div className="oss2-stat-box">
                        <div className="oss2-stat-label">Total Buckets</div>
                        <div className="oss2-stat-value">{formatNum(telemetry.total_cells)}</div>
                        <div className="oss2-stat-sub">{telemetry.replaced ? `${formatNum(telemetry.replaced)} improved` : ''}</div>
                      </div>
                      <div className="oss2-stat-box">
                        <div className="oss2-stat-label">Progress</div>
                        <div className="oss2-stat-value" style={{ color: '#fde047' }}>
                          ★{telemetry.max_stars} · 🔑{telemetry.max_keys}
                        </div>
                        <div className="oss2-stat-sub">best f{telemetry.best_frames} ({formatClock(telemetry.best_frames)})</div>
                      </div>
                      {telemetry.rollouts != null && (
                        <div className="oss2-stat-box">
                          <div className="oss2-stat-label">Rollouts</div>
                          <div className="oss2-stat-value">{formatNum(telemetry.rollouts)}</div>
                          <div className="oss2-stat-sub">{telemetry.elapsed_s ? `${telemetry.elapsed_s.toFixed(0)}s elapsed` : ''}</div>
                        </div>
                      )}
                      {telemetry.frames_simulated != null && (
                        <div className="oss2-stat-box">
                          <div className="oss2-stat-label">Sim Frames</div>
                          <div className="oss2-stat-value">{(telemetry.frames_simulated / 1e6).toFixed(1)}M</div>
                          <div className="oss2-stat-sub">
                            {telemetry.elapsed_s > 0 ? `${Math.round(telemetry.frames_simulated / telemetry.elapsed_s / 1000)}k FPS` : ''}
                          </div>
                        </div>
                      )}
                    </div>

                    {telemetry.operators && (
                      <div style={{ marginTop: 4 }}>
                        <div className="oss2-subhead">Operators</div>
                        <table className="oss2-kv-table">
                          <tbody>
                            {Object.entries(telemetry.operators).map(([name, op]) => (
                              <tr key={name}>
                                <td>{name}</td>
                                <td>
                                  +{formatNum(op.added)} / ↑{formatNum(op.improved)} ({formatNum(op.rollouts)}r)
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </aside>

          {/* CENTER: Three.js 3D Viewport */}
          <Oss2Map3D
            level={levelArea?.level ?? 6}
            area={levelArea?.area ?? 1}
            cells={runData?.cells || []}
            lineage={runData?.lineage || []}
            facetsInLevel={facetsInLevel}
            toggles={toggles}
            geomMode={geomMode}
            onCycleGeom={cycleGeom}
            onFit={() => setFitSeq((s) => s + 1)}
            selectedFacetId={selectedFacetId}
            selectedCell={selectedCell}
            onSelectFacet={handleSelectFacet}
            onSelectCell={handleSelectCell}
            focusRequest={focusRequest}
            fitSeq={fitSeq}
            stageNameById={stageNameById}
          />

          {/* RIGHT PANEL: Volume Inspector / Cell Inspector + Facets in Level */}
          <aside className="oss2-panel right">
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                className={`oss2-btn${inspectorTab === 'volume' ? ' active' : ''}`}
                style={{ flex: 1 }}
                onClick={() => setInspectorTab('volume')}
              >
                🔮 Volume Inspector
              </button>
              <button
                className={`oss2-btn${inspectorTab === 'cell' ? ' active' : ''}`}
                style={{ flex: 1 }}
                onClick={() => setInspectorTab('cell')}
              >
                📍 Cell Inspector
              </button>
            </div>

            {inspectorTab === 'volume' ? (
              selectedFacet ? (
                <>
                  <div className="oss2-card">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span
                        className="oss2-kind-badge"
                        style={{
                          color: kindColor(selectedFacet.kind),
                          borderColor: kindColor(selectedFacet.kind),
                        }}
                      >
                        {selectedFacet.kind} · #{selectedFacet.id}
                      </span>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button className="oss2-btn" onClick={() => focusFacet(selectedFacet)} title="Focus camera on volume">
                          🎯 Focus
                        </button>
                        <button className="oss2-btn" onClick={() => setPage('explorer')} title="View in Atlas Explorer">
                          🗺️ Graph
                        </button>
                      </div>
                    </div>

                    <h2 style={{ margin: '2px 0 0', fontSize: 15, color: '#f8fafc' }}>{selectedFacet.name}</h2>
                    {selectedFacet.stage && selectedFacet.kind !== 'Stage' && (
                      <div className="oss2-muted">
                        Stage: <b style={{ color: '#7dd3fc' }}>{selectedFacet.stage.name}</b> ·{' '}
                        {formatLevelArea(selectedFacet.stage.level, selectedFacet.stage.area)}
                      </div>
                    )}
                    {selectedFacet.landmark && !(selectedFacet.stats?.cells > 0) && (
                      <div className="oss2-pill dim">Landmark anchor: {selectedFacet.landmark.note}</div>
                    )}

                    <div className="oss2-pills">
                      {gatePillsForNode(selectedFacet).map((p, i) => (
                        <span key={i} className={`oss2-pill ${p.tone}`}>{p.text}</span>
                      ))}
                    </div>
                  </div>

                  <FacetReplayButtons node={selectedFacet} run={selectedRun} onPlayReplay={handlePlayReplay} />

                  <div className="oss2-card">
                    <div className="oss2-card-title">Live Bucket Stats</div>
                    <div className="oss2-stat-grid">
                      <div className="oss2-stat-box">
                        <div className="oss2-stat-label">Buckets</div>
                        <div className="oss2-stat-value">{formatNum(selectedFacet.stats?.cells || 0)}</div>
                      </div>
                      <div className="oss2-stat-box">
                        <div className="oss2-stat-label">Best Frame</div>
                        <div className="oss2-stat-value" style={{ color: '#fde047' }}>
                          {selectedFacet.stats?.best_frames != null ? `f${selectedFacet.stats.best_frames}` : '—'}
                        </div>
                        <div className="oss2-stat-sub">{formatClock(selectedFacet.stats?.best_frames)}</div>
                      </div>
                      <div className="oss2-stat-box">
                        <div className="oss2-stat-label">Visits</div>
                        <div className="oss2-stat-value">{formatNum(Math.round(selectedFacet.stats?.visits || 0))}</div>
                      </div>
                      <div className="oss2-stat-box">
                        <div className="oss2-stat-label">Success Rate</div>
                        <div className="oss2-stat-value" style={{ color: '#34d399' }}>
                          {(selectedFacet.stats?.visits || 0) > 0
                            ? `${(((selectedFacet.stats.succ || 0) / selectedFacet.stats.visits) * 100).toFixed(1)}%`
                            : '—'}
                        </div>
                      </div>
                    </div>
                    {selectedFacet.stats?.centroid && (
                      <div className="oss2-muted oss2-mono" style={{ fontSize: 11 }}>
                        Centroid: [{selectedFacet.stats.centroid.join(', ')}]
                      </div>
                    )}
                  </div>

                  <div className="oss2-card">
                    <div className="oss2-card-title">Raw JSON Params</div>
                    {Object.keys(selectedFacet.params || {}).length > 0 ? (
                      <table className="oss2-kv-table">
                        <tbody>
                          {Object.entries(selectedFacet.params).map(([k, v]) => (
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
                </>
              ) : (
                <div className="oss2-card">
                  <div className="oss2-card-title">Volume Inspector</div>
                  <p className="oss2-muted" style={{ margin: 0, lineHeight: 1.45 }}>
                    Click any semi-transparent 3D Facet volume (Lens sphere, Side plane, or Quest/Boss marker) in the scene — or pick one below — to inspect its JSON parameters and live run stats.
                  </p>
                </div>
              )
            ) : selectedCell ? (
              <>
                <div className="oss2-card">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span className="oss2-card-title">Cell #{selectedCell.id}</span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {selectedCell.parent >= 0 && cellById.has(selectedCell.parent) && (
                        <button
                          className="oss2-btn"
                          onClick={() => setSelectedCell(cellById.get(selectedCell.parent))}
                        >
                          ↑ Parent #{selectedCell.parent}
                        </button>
                      )}
                      <button
                        className="oss2-btn"
                        onClick={() =>
                          setFocusRequest({
                            center: [selectedCell.x, selectedCell.y, selectedCell.z],
                            radius: 500,
                            seq: Date.now(),
                          })
                        }
                      >
                        🎯 Focus
                      </button>
                    </div>
                  </div>
                  <div className="oss2-stat-grid">
                    <div className="oss2-stat-box">
                      <div className="oss2-stat-label">Frame</div>
                      <div className="oss2-stat-value" style={{ color: '#fde047' }}>f{selectedCell.frames}</div>
                      <div className="oss2-stat-sub">{formatClock(selectedCell.frames)}</div>
                    </div>
                    <div className="oss2-stat-box">
                      <div className="oss2-stat-label">Progress</div>
                      <div className="oss2-stat-value">★{selectedCell.stars} · 🔑{selectedCell.keys}</div>
                      <div className="oss2-stat-sub">
                        {selectedCell.red_coins > 0 ? `🔴 ${selectedCell.red_coins} red` : '0 red'}
                        {selectedCell.busy ? ' · BUSY' : ''}
                      </div>
                    </div>
                    <div className="oss2-stat-box">
                      <div className="oss2-stat-label">Position ({selectedCell.grid}u)</div>
                      <div className="oss2-stat-value oss2-mono" style={{ fontSize: 11.5 }}>
                        {Math.round(selectedCell.x)}, {Math.round(selectedCell.y)}, {Math.round(selectedCell.z)}
                      </div>
                    </div>
                    <div className="oss2-stat-box">
                      <div className="oss2-stat-label">Expansions</div>
                      <div className="oss2-stat-value">
                        {selectedCell.succ}/{selectedCell.visits}
                      </div>
                      <div className="oss2-stat-sub">posterior p={selectedCell.p}</div>
                    </div>
                  </div>
                  <div className="oss2-pills">
                    <span className="oss2-pill dim">parent: #{selectedCell.parent}</span>
                    {selectedCell.holding && <span className="oss2-pill lens">holding</span>}
                    {selectedCell.ddd_sub && <span className="oss2-pill ddd">ddd_sub</span>}
                    {selectedCell.health != null && <span className="oss2-pill health">HP: {selectedCell.health}</span>}
                    {selectedCell.coins != null && <span className="oss2-pill coin">coins: {selectedCell.coins}</span>}
                  </div>
                  {selectedRun && replayM64Url(selectedRun, selectedCell.id) && (
                    <div className="oss2-replay-row" style={{ marginTop: 4 }}>
                      <button
                        className="oss2-replay-btn enter"
                        onClick={() =>
                          handlePlayReplay(
                            selectedCell,
                            `${selectedRun} · Cell #${selectedCell.id} (f${selectedCell.frames})`,
                          )
                        }
                        title={`Play SM64 replay seeking to f${Math.max(0, selectedCell.frames - 150)} -> f${selectedCell.frames}`}
                      >
                        <span>▶ Replay to Cell</span>
                        <span className="oss2-mono" style={{ fontSize: 10.5 }}>
                          f{selectedCell.frames} ({formatClock(selectedCell.frames)})
                        </span>
                      </button>
                      <a
                        className="oss2-replay-dl"
                        href={replayM64Url(selectedRun, selectedCell.id, { download: true })}
                        download={`${selectedRun}-cell-${selectedCell.id}-f${selectedCell.frames}.m64`}
                        title={`Download .m64 for Cell #${selectedCell.id}`}
                      >
                        ⬇ .m64
                      </a>
                    </div>
                  )}
                </div>

                <div className="oss2-card">
                  <div className="oss2-card-title">Decoded BucketKey ({decodedCellKey.length})</div>
                  <table className="oss2-kv-table">
                    <tbody>
                      {decodedCellKey.map((row, idx) => (
                        <tr
                          key={idx}
                          style={{ cursor: 'pointer' }}
                          onClick={() => handleSelectFacet(row.oid)}
                          title="Click to inspect this Facet"
                        >
                          <td>
                            <span style={{ color: kindColor(row.kind) }}>{row.facetName}</span>.{row.field}
                          </td>
                          <td>{row.val}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <div className="oss2-card">
                <div className="oss2-card-title">Cell Inspector</div>
                <p className="oss2-muted" style={{ margin: 0, lineHeight: 1.45 }}>
                  Click any Atlas cell point in the 3D viewport to inspect its decoded BucketKey, frame, stars, keys, and highlight its parent lineage chain.
                </p>
              </div>
            )}

            {/* Facets in Current Level Quick-Pick List */}
            <div className="oss2-card">
              <div className="oss2-card-title">
                🧩 Facets in {formatLevelArea(levelArea?.level, levelArea?.area)} ({facetsInLevel.length})
              </div>
              <div className="oss2-facet-list">
                {facetsInLevel.length === 0 ? (
                  <span className="oss2-muted">No Stage/Facet volumes defined for this level/area.</span>
                ) : (
                  facetsInLevel.map((f) => {
                    const isSel = f.id === selectedFacetId;
                    const color = kindColor(f.kind);
                    const rep = f.stats?.replays;
                    const onBest = rep?.on_best_run === true;
                    const repTag = rep?.on_best_run === true ? 'Best Run' : rep?.on_best_run === false ? 'Archive fallback' : null;
                    return (
                      <div
                        key={f.id}
                        className={`oss2-facet-row${isSel ? ' selected' : ''}`}
                        onClick={() => {
                          handleSelectFacet(f.id);
                          focusFacet(f);
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <span className="oss2-swatch" style={{ background: color }} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: f.kind === 'Stage' ? 700 : 500 }}>
                            {f.name}
                          </span>
                          {onBest && (
                            <span style={{ color: '#fde047', fontSize: 10, flexShrink: 0 }} title="Visited on current best run">
                              ★
                            </span>
                          )}
                        </div>
                        <span className="oss2-level-meta">
                          <span style={{ color }}>{f.kind}</span>
                          <b>{formatNum(f.stats?.cells || 0)}</b>
                          {selectedRun && rep?.enter_cell && (
                            <button
                              className="oss2-replay-mini"
                              title={`Replay entering ${f.name} (f${rep.enter_cell.frames})${repTag ? ` · ${repTag}` : ''}`}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                handlePlayReplay(
                                  rep.enter_cell,
                                  `${f.name} · Entering (f${rep.enter_cell.frames})${repTag ? ` · ${repTag}` : ''}`,
                                );
                              }}
                            >
                              ▶
                            </button>
                          )}
                          {selectedRun && rep?.leave_cell && (
                            <button
                              className="oss2-replay-mini leave"
                              title={`Replay leaving ${f.name} (f${rep.leave_cell.frames})${repTag ? ` · ${repTag}` : ''}`}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                handlePlayReplay(
                                  rep.leave_cell,
                                  `${f.name} · Leaving (f${rep.leave_cell.frames})${repTag ? ` · ${repTag}` : ''}`,
                                );
                              }}
                            >
                              ↪
                            </button>
                          )}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </aside>
        </div>
      ) : (
        /* PAGE 2: FULL ATLAS EXPLORER */
        <Oss2AtlasExplorer
          atlasRoot={atlasPayload?.atlas}
          run={selectedRun}
          selectedFacetId={selectedFacetId}
          onSelectFacet={setSelectedFacetId}
          onJumpTo3D={handleJumpTo3D}
          onPlayReplay={handlePlayReplay}
          globalConfig={globalCfg}
        />
      )}
    </div>
  );
}
