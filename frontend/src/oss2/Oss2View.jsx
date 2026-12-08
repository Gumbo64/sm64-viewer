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
import {
  TIME_GRADIENT_CSS,
  VENTURI_DEFAULT_ATLAS,
  VENTURI_DEFAULT_STAGE,
  VENTURI_DEFAULT_STAR,
  buildStageCatalog,
  fetchRouteGates,
  fetchVenturiData,
  findStarForFrame,
  getLensFirstEntry,
  getLensesForStar,
  getSegmentsForArea,
  getStarById,
  getUnionLensesForArea,
  getUnionRoutesForArea,
  hexForTime,
  loadVenturiSettings,
  pickDefaultStageForAtlas,
  readVenturiUrlState,
  resolveStage,
  sampleStarAtFrame,
  saveVenturiSettings,
} from './venturiData';
import Oss2Map3D from './Oss2Map3D';
import Oss2AtlasExplorer from './Oss2AtlasExplorer';
import FacetReplayButtons from './ReplayButtons';
import VenturiLiveDock from './VenturiLiveDock';
import RouteGatesPanel from './RouteGatesPanel';
import DropZone from '../components/DropZone';
import { ROM_SHA1, VERSION_NAME, addRom, storedVersions } from '../lib/roms';
import { nextGeomMode, saveGeomMode } from '../oss/geomPrefs';
import './oss2.css';

const BASE = import.meta.env.BASE_URL.replace(/\/?$/, '/');
const GEOM_OPACITY = { solid: 1, ghost: 0.28, off: 0 };

const DEFAULT_TOGGLES = {
  showRoute: true,
  timeColorRoute: true,
  unionAll: true,
  showLensMarkers: true,
  showGateMarkers: true,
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
  levelOpacity: GEOM_OPACITY.ghost,
  xrayWalls: true,
  levelWireframe: false,
};

const DEFAULT_LIVE_PREFS = {
  showLivePlayer: false,
  liveMuted: true,
  liveSpeed: 1,
};

function getViewportMode() {
  if (typeof window === 'undefined') return 'desktop';
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (w > 960 && h > 520) return 'desktop';
  return w > h ? 'mobile-landscape' : 'mobile-portrait';
}

export default function Oss2View({ state, onState, onPlay, onBack }) {
  const [viewportMode, setViewportMode] = useState(getViewportMode);
  const isMobile = viewportMode !== 'desktop';
  const isMobileLandscape = viewportMode === 'mobile-landscape';
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(true);
  const [mobileTab, setMobileTab] = useState(state?.panel === 'gates' ? 'gates' : 'lenses'); // 'lenses' | 'stars' | 'gates' | 'live' | 'details'
  const [bottomTab, setBottomTab] = useState(state?.panel === 'gates' ? 'gates' : 'closed'); // 'closed' | 'gates'
  const [gatesExpanded, setGatesExpanded] = useState(false);
  const [gatesRomMode, setGatesRomMode] = useState('jp'); // 'jp' | 'us' | 'compare'
  const [routeGatesData, setRouteGatesData] = useState(null);
  const [routeGatesLoading, setRouteGatesLoading] = useState(false);
  const [routeGatesErr, setRouteGatesErr] = useState(null);
  const [selectedGateVisitKey, setSelectedGateVisitKey] = useState(null);

  // Track stored SM64 ROMs so we can prompt cleanly when US ROM (level geometry) is missing
  const [storedRoms, setStoredRoms] = useState(null); // null = checking | string[]
  const [romSeq, setRomSeq] = useState(0);
  const [romWarningDismissed, setRomWarningDismissed] = useState(false);
  const [romModalOpen, setRomModalOpen] = useState(false);
  const [romModalBusy, setRomModalBusy] = useState(false);
  const [romModalError, setRomModalError] = useState(null);

  const refreshStoredRoms = useCallback(async () => {
    try {
      const vs = await storedVersions();
      setStoredRoms(vs);
      return vs;
    } catch {
      setStoredRoms([]);
      return [];
    }
  }, []);

  useEffect(() => {
    refreshStoredRoms();
  }, [refreshStoredRoms]);

  const handleRomFileUpload = useCallback(
    async (file) => {
      setRomModalError(null);
      setRomModalBusy(true);
      try {
        await addRom(await file.arrayBuffer());
        const vs = await refreshStoredRoms();
        setRomSeq((s) => s + 1);
        if (vs.includes('us')) {
          setRomModalOpen(false);
        }
      } catch (e) {
        setRomModalError(String(e?.message ?? e));
      } finally {
        setRomModalBusy(false);
      }
    },
    [refreshStoredRoms],
  );

  useEffect(() => {
    const onResize = () => setViewportMode(getViewportMode());
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);
  const [page, setPage] = useState(state?.page === 'explorer' ? 'explorer' : 'live3d');
  const [runs, setRuns] = useState([]);
  const [atlases, setAtlases] = useState([]);
  const [selectedRun, setSelectedRun] = useState(state?.run && state.run !== '1' ? state.run : '');
  const [selectedAtlasFile, setSelectedAtlasFile] = useState(state?.atlas || VENTURI_DEFAULT_ATLAS);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [staticSnapshot, setStaticSnapshot] = useState(false);

  // Best 120-star Frame-0 verified trajectory + Lens first-entry dataset
  const [venturiData, setVenturiData] = useState(null);
  const [venturiErr, setVenturiErr] = useState(null);
  const [selectedStageId, setSelectedStageId] = useState(state?.stage || VENTURI_DEFAULT_STAGE);
  const [selectedStarId, setSelectedStarId] = useState(state?.star || VENTURI_DEFAULT_STAR);
  const [stageSearch, setStageSearch] = useState('');
  const [activeFrame, setActiveFrame] = useState(
    state?.frame != null && Number.isFinite(Number(state.frame)) ? Number(state.frame) : null,
  );
  const [previewPlaying, setPreviewPlaying] = useState(false);

  // Persisted user settings (NEVER reset on browser Back / Forward popstate!)
  const [toggles, setToggles] = useState(() => loadVenturiSettings(DEFAULT_TOGGLES));
  const [livePrefs, setLivePrefs] = useState(() => {
    const saved = loadVenturiSettings(DEFAULT_LIVE_PREFS);
    return {
      showLivePlayer: Boolean(saved.showLivePlayer),
      liveMuted: saved.liveMuted !== false,
      liveSpeed: Number(saved.liveSpeed) || 1,
    };
  });
  const [liveSeekSeq, setLiveSeekSeq] = useState(0);
  const [liveState, setLiveState] = useState(null);

  const [atlasPayload, setAtlasPayload] = useState(null);
  const [loadedAtlasFile, setLoadedAtlasFile] = useState(null);
  const [runData, setRunData] = useState(null);
  const [levelArea, setLevelArea] = useState(() =>
    state?.level != null
      ? { level: Number(state.level), area: Number(state.area || 1) }
      : { level: 13, area: 1 },
  );
  const activeZone = ((levelArea?.level ?? 13) << 8) | (levelArea?.area ?? 1);
  // Default to middle "see-through" (ghost) transparent geometry across Venturi unless user explicitly saved a mode
  const [geomMode, setGeomMode] = useState(() => {
    const op = toggles.levelOpacity;
    return op <= 0.01 ? 'off' : op >= 0.99 ? 'solid' : 'ghost';
  });

  const initLens = state?.lens ?? state?.facet;
  const [selectedFacetId, setSelectedFacetId] = useState(
    initLens != null && Number.isFinite(Number(initLens)) ? Number(initLens) : null,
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
    tracking: false,
    telemetry: true,
    operators: false,
  });

  const userPickedLevelRef = useRef(state?.level != null);
  const runPickerRef = useRef(null);
  const runWheelTimerRef = useRef(null);
  const atlasPickerRef = useRef(null);
  const atlasWheelTimerRef = useRef(null);
  const pendingAtlasAutoJumpRef = useRef(null);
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
  const suppressUrlSyncRef = useRef(false);
  const pendingPushRef = useRef(false);
  const venturiDataRef = useRef(null);
  venturiDataRef.current = venturiData;
  const onStateRef = useRef(onState);
  onStateRef.current = onState;

  // Persist user settings to localStorage whenever toggled
  useEffect(() => {
    saveVenturiSettings({ ...toggles, ...livePrefs });
  }, [toggles, livePrefs]);

  // Keep persisted Venturi geometry mode consistent across areas (defaulting to middle see-through mode!)
  useEffect(() => {
    const op = toggles.levelOpacity;
    setGeomMode(op <= 0.01 ? 'off' : op >= 0.99 ? 'solid' : 'ghost');
  }, [toggles.levelOpacity]);

  // Load Venturi 120-star trajectory + Lens first-entry dataset once
  useEffect(() => {
    const ac = new AbortController();
    fetchVenturiData({ signal: ac.signal })
      .then((d) => {
        if (ac.signal.aborted) return;
        setVenturiData(d);
        setVenturiErr(null);
        const initStar = getStarById(d, state?.star || VENTURI_DEFAULT_STAR, { fallback: true });
        if (initStar) {
          setSelectedStarId(initStar.id);
          const initF =
            state?.frame != null && Number.isFinite(Number(state.frame))
              ? Math.max(initStar.start_frame, Math.min(initStar.end_frame, Number(state.frame)))
              : initStar.start_frame;
          setActiveFrame(initF);
          if (state?.level == null) {
            const sample = sampleStarAtFrame(initStar, initF);
            setLevelArea({
              level: sample?.level ?? initStar.level,
              area: sample?.area ?? initStar.area,
            });
          }
        }
      })
      .catch((e) => {
        if (e?.name !== 'AbortError') setVenturiErr(e.message || String(e));
      });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load US & JP Route Gates dataset (empirical RNG/GT crits, 0f manip spots, RngLens choke spheres)
  useEffect(() => {
    const ac = new AbortController();
    setRouteGatesLoading(true);
    fetchRouteGates({ signal: ac.signal })
      .then((d) => {
        if (ac.signal.aborted) return;
        setRouteGatesData(d);
        setRouteGatesErr(null);
      })
      .catch((e) => {
        if (e?.name !== 'AbortError') setRouteGatesErr(e.message || String(e));
      })
      .finally(() => {
        if (!ac.signal.aborted) setRouteGatesLoading(false);
      });
    return () => ac.abort();
  }, []);

  // Sync URL query params (pushes browser history entry on discrete navigation, replaces on scrub/init)
  useEffect(() => {
    if (suppressUrlSyncRef.current) {
      suppressUrlSyncRef.current = false;
      pendingPushRef.current = false;
      return;
    }
    const push = pendingPushRef.current;
    pendingPushRef.current = false;
    onStateRef.current?.(
      {
        run: selectedRun || '',
        atlas: selectedRun ? undefined : selectedAtlasFile,
        page: page === 'explorer' ? 'explorer' : undefined,
        panel: bottomTab === 'gates' ? 'gates' : undefined,
        stage: selectedRun ? undefined : selectedStageId,
        star: selectedRun ? undefined : selectedStarId,
        level: levelArea?.level,
        area: levelArea?.area,
        lens: selectedFacetId ?? undefined,
        facet: selectedFacetId ?? undefined,
        frame: selectedRun ? undefined : (activeFrame ?? undefined),
      },
      { push },
    );
  }, [selectedRun, selectedAtlasFile, page, bottomTab, selectedStageId, selectedStarId, levelArea, selectedFacetId, activeFrame]);

  // Browser Back / Forward (`popstate`) restores atlas / stage / star / Lens / frame / tab
  // while keeping ALL active user settings (toggles, livePrefs, loaded ROM) 100% intact!
  useEffect(() => {
    const onPopState = () => {
      const q = new URLSearchParams(window.location.search);
      if (!q.has('venturi') && !q.has('oss2')) return;
      const next = readVenturiUrlState(q);
      suppressUrlSyncRef.current = true;
      pendingAtlasAutoJumpRef.current = null;
      setPreviewPlaying(false);
      setPage(next.page);
      setBottomTab(next.panel === 'gates' ? 'gates' : 'closed');
      if (next.panel === 'gates') setMobileTab('gates');
      setSelectedRun(next.run || '');
      setSelectedAtlasFile(next.atlas || VENTURI_DEFAULT_ATLAS);
      setSelectedStageId(next.stage || VENTURI_DEFAULT_STAGE);
      setSelectedFacetId(next.lens ?? null);

      const vd = venturiDataRef.current;
      const starObj = vd
        ? getStarById(vd, next.star !== undefined ? next.star : next.stage ? '' : VENTURI_DEFAULT_STAR, {
            fallback: !next.stage,
          })
        : null;
      if (starObj) {
        setSelectedStarId(starObj.id);
        const targetF = next.frame != null
          ? Math.max(starObj.start_frame, Math.min(starObj.end_frame, next.frame))
          : starObj.start_frame;
        setActiveFrame(targetF);
        const sample = sampleStarAtFrame(starObj, targetF);
        setLevelArea({
          level: next.level ?? sample?.level ?? starObj.level,
          area: next.area ?? sample?.area ?? starObj.area,
        });
        setLiveSeekSeq((s) => s + 1);
      } else {
        setSelectedStarId(next.star || '');
        setActiveFrame(next.frame ?? null);
        if (next.level != null) setLevelArea({ level: next.level, area: next.area ?? 1 });
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Load runs list & atlases list (defaulting cleanly to star120_jp.json + Best 120★ Run unless a run was explicitly requested!)
  const loadLists = useCallback(async ({ includeAtlases = false } = {}) => {
    try {
      const rRes = await fetchRuns();
      const rList = rRes?.runs || [];
      setRuns(rList);
      if (includeAtlases) {
        const aRes = await fetchAtlases();
        const aList = aRes?.atlases || [];
        setAtlases(aList);
        setSelectedAtlasFile((prev) => {
          if (aList.some((a) => a.filename === prev)) return prev;
          if (aList.some((a) => a.filename === VENTURI_DEFAULT_ATLAS)) return VENTURI_DEFAULT_ATLAS;
          return aList[0]?.filename || prev;
        });
      }
      if (isStaticMode()) {
        setStaticSnapshot(true);
        setAutoRefresh(false);
      }
      setSelectedRun((prev) => {
        if (prev && prev !== '1' && rList.some((r) => r.name === prev)) return prev;
        return '';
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

  // Fetch Atlas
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
      setLoadedAtlasFile(selectedRun ? '' : selectedAtlasFile);
      if (!selectedRun && !levelAreaRef.current) {
        setLevelArea({ level: 13, area: 1 });
      }
    }
    return res;
  }, [selectedRun, selectedAtlasFile]);

  // Fetch active Level/Area cell cloud only when an archive search run is selected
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
      setError(`Failed to load Venturi data: ${e.message}`);
    } finally {
      refreshInFlightRef.current = false;
    }
  }, [selectedRun, loadAtlasOnly, loadRunDataOnly, loadLists]);

  useEffect(() => {
    loadAllData({ force: false, isAuto: false });
  }, [selectedRun, selectedAtlasFile, loadAllData]);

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

  useEffect(() => {
    return () => {
      atlasAbortRef.current?.abort();
      runDataAbortRef.current?.abort();
    };
  }, []);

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

  // Flatten Atlas tree & build Stage -> Filtered Stars/Passes catalog
  const flatAtlas = useMemo(() => flattenAtlas(atlasPayload?.atlas), [atlasPayload?.atlas]);

  const stageCatalog = useMemo(
    () => buildStageCatalog(atlasPayload?.atlas, venturiData),
    [atlasPayload?.atlas, venturiData],
  );

  const selectedStage = useMemo(() => {
    if (!stageCatalog.length) return null;
    return (
      resolveStage(stageCatalog, {
        stageId: selectedStageId,
        starId: selectedStarId,
        level: levelArea?.level,
        area: levelArea?.area,
      }) || pickDefaultStageForAtlas(stageCatalog, selectedAtlasFile)
    );
  }, [stageCatalog, selectedStageId, selectedStarId, levelArea?.level, levelArea?.area, selectedAtlasFile]);

  const starsForStage = useMemo(() => selectedStage?.stars || [], [selectedStage]);
  const stageEntryIds = useMemo(() => new Set(starsForStage.map((s) => s.id)), [starsForStage]);

  const stageNameById = useMemo(() => {
    const m = new Map();
    for (const s of flatAtlas.stages) m.set(s.id, s.name);
    return m;
  }, [flatAtlas.stages]);

  // Derived Venturi Best-Run Star/Pass state (supports both star visits & hub/castle/Bowser transit passes!)
  const selectedStar = useMemo(
    () => (selectedRun ? null : getStarById(venturiData, selectedStarId)),
    [selectedRun, venturiData, selectedStarId],
  );

  const starRouteSegments = useMemo(() => {
    if (!selectedStar || !levelArea) return [];
    return getSegmentsForArea(selectedStar, levelArea.level, levelArea.area);
  }, [selectedStar, levelArea]);

  const starLensMarkers = useMemo(() => {
    if (!venturiData || !selectedStar) return [];
    return getLensesForStar(venturiData, selectedStar.id);
  }, [venturiData, selectedStar]);

  const unionRoutes = useMemo(() => {
    if (!toggles.unionAll || selectedRun || !venturiData || !levelArea) return [];
    return getUnionRoutesForArea(venturiData, levelArea.level, levelArea.area, selectedStage);
  }, [toggles.unionAll, selectedRun, venturiData, levelArea, selectedStage]);

  const unionLenses = useMemo(() => {
    if (!toggles.unionAll || selectedRun || !venturiData || !levelArea) return [];
    return getUnionLensesForArea(venturiData, levelArea.level, levelArea.area, {
      allowedEntryIds: stageEntryIds,
    });
  }, [toggles.unionAll, selectedRun, venturiData, levelArea, stageEntryIds]);

  const displayedLensMarkers = toggles.unionAll ? unionLenses : starLensMarkers;

  const effectiveFrame = useMemo(() => {
    if (!selectedStar) return null;
    if (activeFrame == null) return selectedStar.start_frame;
    return Math.max(selectedStar.start_frame, Math.min(selectedStar.end_frame, Math.round(activeFrame)));
  }, [selectedStar, activeFrame]);

  const activeSample = useMemo(
    () => (selectedStar && effectiveFrame != null ? sampleStarAtFrame(selectedStar, effectiveFrame) : null),
    [selectedStar, effectiveFrame],
  );

  // Smooth 30 FPS trajectory preview loop when Play is active and Live WASM dock is closed
  useEffect(() => {
    if (!previewPlaying || livePrefs.showLivePlayer || !selectedStar) return;
    let raf = 0;
    let lastTs = performance.now();
    let acc = 0;
    const stepMs = 1000 / (30 * (livePrefs.liveSpeed || 1));

    const tick = (now) => {
      acc += Math.min(120, now - lastTs);
      lastTs = now;
      if (acc >= stepMs) {
        const inc = Math.max(1, Math.floor(acc / stepMs));
        acc -= inc * stepMs;
        setActiveFrame((prev) => {
          const cur = prev ?? selectedStar.start_frame;
          const nxt = cur + inc;
          if (nxt >= selectedStar.end_frame) {
            setPreviewPlaying(false);
            return selectedStar.end_frame;
          }
          const smp = sampleStarAtFrame(selectedStar, nxt);
          if (smp && levelAreaRef.current && (smp.level !== levelAreaRef.current.level || smp.area !== levelAreaRef.current.area)) {
            setLevelArea({ level: smp.level, area: smp.area });
          }
          return nxt;
        });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [previewPlaying, livePrefs.showLivePlayer, livePrefs.liveSpeed, selectedStar]);

  // Whenever the user flicks to a new Atlas in the top bar (or loaded Atlas doesn't contain selectedStageId),
  // auto-jump cleanly to that Atlas's default valid Stage + matching Star (zero stranded stage!).
  // Guarded on `loadedAtlasFile === selectedAtlasFile` so a stale previous atlas during async fetch/popstate NEVER overwrites state!
  useEffect(() => {
    if (selectedRun || !stageCatalog.length || loadedAtlasFile !== selectedAtlasFile) return;
    const isAtlasChange = pendingAtlasAutoJumpRef.current === selectedAtlasFile;
    const stageMissing = selectedStageId && !stageCatalog.some((s) => s.id === selectedStageId);
    if (!isAtlasChange && !stageMissing) return;
    pendingAtlasAutoJumpRef.current = null;

    const targetStage = pickDefaultStageForAtlas(stageCatalog, selectedAtlasFile);
    if (!targetStage) return;
    const targetStar = targetStage.defaultStarId ? getStarById(venturiData, targetStage.defaultStarId) : null;
    const entryF = targetStar ? (targetStage.entryFrameByStar[targetStar.id] ?? targetStar.start_frame) : null;

    setSelectedStageId(targetStage.id);
    setSelectedFacetId(targetStage.nodeId);
    setSelectedStarId(targetStar ? targetStar.id : '');
    setActiveFrame(entryF);
    userPickedLevelRef.current = true;
    setLevelArea({ level: targetStage.level, area: targetStage.area });
    setFitSeq((s) => s + 1);
    setLiveSeekSeq((s) => s + 1);
  }, [stageCatalog, loadedAtlasFile, selectedAtlasFile, selectedRun, selectedStageId, venturiData]);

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
      const am = a.level >= 4 ? 1 : 0;
      const bm = b.level >= 4 ? 1 : 0;
      if (a.cells > 0 !== b.cells > 0) return b.cells - a.cells;
      if (am !== bm) return bm - am;
      if (b.cells !== a.cells) return b.cells - a.cells;
      return a.level - b.level || a.area - b.area;
    });
  }, [runData?.zones, atlasPayload?.run_telemetry?.zones, atlasPayload?.global_config?.stages]);

  const facetsInLevel = useMemo(() => {
    if (!levelArea) return [];
    return flatAtlas.nodes.filter((n) => matchesLevelArea(n, levelArea.level, levelArea.area));
  }, [flatAtlas.nodes, levelArea]);

  const selectedFacet = selectedFacetId != null ? flatAtlas.byId.get(selectedFacetId) || null : null;
  const selectedFacetFirstEntry = useMemo(
    () => (selectedFacet ? getLensFirstEntry(venturiData, selectedFacet.id, selectedStar?.id) : null),
    [selectedFacet, venturiData, selectedStar?.id],
  );

  const currentRunMeta = useMemo(
    () => runs.find((r) => r.name === selectedRun) || null,
    [runs, selectedRun],
  );

  const isLive = Boolean(runData?.live || atlasPayload?.run_telemetry?.live || currentRunMeta?.live);
  const globalCfg = atlasPayload?.global_config;
  const telemetry = atlasPayload?.run_telemetry;

  const setToggle = useCallback((k, v) => setToggles((prev) => ({ ...prev, [k]: v })), []);
  const setLivePref = useCallback((k, v) => setLivePrefs((prev) => ({ ...prev, [k]: v })), []);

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

  const handleSelectPage = useCallback((nextPage) => {
    pendingPushRef.current = true;
    setPage(nextPage);
  }, []);

  const handleSelectRun = useCallback((name) => {
    pendingPushRef.current = true;
    userPickedLevelRef.current = false;
    setSelectedCell(null);
    setPreviewPlaying(false);
    setSelectedRun(name);
  }, []);

  const handleSelectAtlas = useCallback((filename) => {
    if (!filename) return;
    pendingPushRef.current = true;
    pendingAtlasAutoJumpRef.current = filename;
    setPreviewPlaying(false);
    setSelectedRun('');
    setSelectedAtlasFile(filename);
  }, []);

  const handleStepAtlas = useCallback(
    (delta) => {
      if (!atlases.length) return;
      const idx = Math.max(0, atlases.findIndex((a) => a.filename === selectedAtlasFile));
      const nextIdx = (idx + delta + atlases.length) % atlases.length;
      handleSelectAtlas(atlases[nextIdx].filename);
    },
    [atlases, selectedAtlasFile, handleSelectAtlas],
  );

  // Choose a Stage -> filters Stars strictly to that Stage & auto-skips 3D map, route & cursor straight there!
  const handleSelectStage = useCallback(
    (stageId, { push = true } = {}) => {
      const st = stageCatalog.find((s) => s.id === stageId);
      if (!st) return;
      if (push) pendingPushRef.current = true;
      setPreviewPlaying(false);
      setSelectedRun('');
      setSelectedStageId(st.id);
      setSelectedFacetId(st.nodeId);
      setInspectorTab('volume');

      const keepCurrent = st.stars.find((s) => s.id === selectedStarId);
      const chosenStar = keepCurrent || (st.defaultStarId ? getStarById(venturiDataRef.current, st.defaultStarId) : null);
      const entryF = chosenStar ? (st.entryFrameByStar[chosenStar.id] ?? chosenStar.start_frame) : null;

      setSelectedStarId(chosenStar ? chosenStar.id : '');
      setActiveFrame(entryF);
      userPickedLevelRef.current = true;
      setLevelArea({ level: st.level, area: st.area });
      setFitSeq((s) => s + 1);
      setLiveSeekSeq((s) => s + 1);
    },
    [stageCatalog, selectedStarId],
  );

  // Select a star/visit (coupled to its Stage so area & entry frame always match cleanly!)
  const handleSelectStar = useCallback(
    (starId, { targetFrame = null, push = true } = {}) => {
      const vd = venturiDataRef.current;
      const star = getStarById(vd, starId);
      if (!star) return;
      if (push) pendingPushRef.current = true;
      setPreviewPlaying(false);
      setSelectedRun('');
      setSelectedStarId(star.id);

      const curSt = selectedStage && selectedStage.stars.some((s) => s.id === star.id)
        ? selectedStage
        : resolveStage(stageCatalog, { starId: star.id, level: star.level, area: star.area });
      if (curSt) {
        setSelectedStageId(curSt.id);
      }

      const stageEntry = curSt?.entryFrameByStar?.[star.id];
      const f = targetFrame != null
        ? Math.max(star.start_frame, Math.min(star.end_frame, Math.round(targetFrame)))
        : (stageEntry ?? star.start_frame);
      setActiveFrame(f);
      const smp = sampleStarAtFrame(star, f);
      const lv = curSt?.level ?? smp?.level ?? star.level;
      const ar = curSt?.area ?? smp?.area ?? star.area;
      userPickedLevelRef.current = true;
      setLevelArea({ level: lv, area: ar });
      setFitSeq((s) => s + 1);
      setLiveSeekSeq((s) => s + 1);
    },
    [selectedStage, stageCatalog],
  );

  // Seek to ANY frame within the selected star (forward OR backward!)
  const handleSeekFrame = useCallback((targetFrame, { push = false, focus = false } = {}) => {
    if (!selectedStar) return;
    const clamped = Math.max(selectedStar.start_frame, Math.min(selectedStar.end_frame, Math.round(Number(targetFrame) || selectedStar.start_frame)));
    if (push) pendingPushRef.current = true;
    setPreviewPlaying(false);
    setActiveFrame(clamped);
    const smp = sampleStarAtFrame(selectedStar, clamped);
    if (smp) {
      if (!levelAreaRef.current || smp.level !== levelAreaRef.current.level || smp.area !== levelAreaRef.current.area) {
        userPickedLevelRef.current = true;
        setLevelArea({ level: smp.level, area: smp.area });
      }
      if (focus) {
        setFocusRequest({
          center: [smp.x, smp.y, smp.z],
          radius: 750,
          level: smp.level,
          area: smp.area,
          seq: Date.now(),
        });
      }
    }
    setLiveSeekSeq((s) => s + 1);
  }, [selectedStar]);

  // Switch subarea within the selected star (e.g. L13 A1 <-> L13 A3 Wiggler Cave)
  const handleSelectStarSubarea = useCallback((lv, ar) => {
    pendingPushRef.current = true;
    setPreviewPlaying(false);
    userPickedLevelRef.current = true;
    setLevelArea({ level: lv, area: ar });
    if (selectedStar) {
      const segs = getSegmentsForArea(selectedStar, lv, ar);
      if (segs.length > 0) {
        const f0 = segs[0].startFrame;
        setActiveFrame(f0);
        setLiveSeekSeq((s) => s + 1);
      }
    }
    setFitSeq((s) => s + 1);
  }, [selectedStar]);

  // Skip directly to the exact Frame-0 verified first entry of ANY Lens!
  const handleJumpLensFirstEntry = useCallback(
    (nodeId, { switchTo3D = false } = {}) => {
      const vd = venturiDataRef.current;
      const node = flatAtlas.byId.get(Number(nodeId));
      const entry = getLensFirstEntry(vd, nodeId, selectedStar?.id);
      pendingPushRef.current = true;
      setPreviewPlaying(false);
      setSelectedFacetId(Number(nodeId));
      setInspectorTab('volume');
      if (switchTo3D) setPage('live3d');

      if (entry) {
        const targetStar =
          (entry.starId ? getStarById(vd, entry.starId) : null) ||
          findStarForFrame(vd, entry.frame) ||
          selectedStar;
        if (targetStar && targetStar.id !== selectedStar?.id) {
          setSelectedRun('');
          setSelectedStarId(targetStar.id);
        }
        const matchSt =
          (node?.kind === 'Stage' ? stageCatalog.find((s) => s.nodeId === node.id) : null) ||
          (node?.stage?.name ? stageCatalog.find((s) => s.id === node.stage.name) : null) ||
          resolveStage(stageCatalog, { starId: targetStar?.id, level: entry.level, area: entry.area });
        if (matchSt) setSelectedStageId(matchSt.id);
        setActiveFrame(entry.frame);
        userPickedLevelRef.current = true;
        setLevelArea({ level: entry.level, area: entry.area });
        if (Array.isArray(entry.pos) && entry.pos.length === 3) {
          setFocusRequest({
            id: Number(nodeId),
            center: entry.pos,
            radius: 780,
            level: entry.level,
            area: entry.area,
            seq: Date.now(),
          });
        }
        setLiveSeekSeq((s) => s + 1);
        return;
      }

      // Fallback when Lens wasn't triggered in the 120-star run: focus its 3D volume
      if (node) {
        const stageParams = node.kind === 'Stage' ? node.params : node.stage;
        if (stageParams?.level != null) {
          userPickedLevelRef.current = true;
          setLevelArea({ level: stageParams.level, area: stageParams.area ?? 1 });
        }
        const info = getFacetVolumeInfo(node);
        if (info?.center) {
          setFocusRequest({
            id: node.id,
            center: info.center,
            radius: info.radius || 900,
            level: stageParams?.level,
            area: stageParams?.area ?? 1,
            seq: Date.now(),
          });
        }
      }
    },
    [flatAtlas.byId, selectedStar, stageCatalog],
  );

  // Sync live WASM player state back into 3D cursor while playing
  const handleLiveState = useCallback((m) => {
    setLiveState(m);
    if (!m || m.seeking) return;
    if (m.playing && selectedStar && m.frame >= selectedStar.start_frame && m.frame <= selectedStar.end_frame) {
      suppressUrlSyncRef.current = true;
      setActiveFrame(m.frame);
      if (m.levelNum && m.areaIndex && levelAreaRef.current && (m.levelNum !== levelAreaRef.current.level || m.areaIndex !== levelAreaRef.current.area)) {
        setLevelArea({ level: m.levelNum, area: m.areaIndex });
      }
    }
  }, [selectedStar]);

  // Open full solo Viewer from exact current frame with safe_land pre-warp checkpoint
  const handleOpenBestRunInViewer = useCallback(() => {
    if (!venturiData?.replay?.file) return;
    const url = `${BASE}${venturiData.replay.file}`;
    const start = Math.max(0, Math.round(effectiveFrame ?? selectedStar?.start_frame ?? 0));
    const land = selectedStar?.safe_land ?? 0;
    const title = selectedStar ? `${selectedStar.title} (f${start})` : venturiData.replay.name;
    const backState = {
      run: '',
      atlas: selectedAtlasFile,
      page: page === 'explorer' ? 'explorer' : undefined,
      panel: bottomTab === 'gates' ? 'gates' : undefined,
      star: selectedStar?.id,
      level: levelArea?.level,
      area: levelArea?.area,
      lens: selectedFacetId ?? undefined,
      frame: start,
    };
    if (onPlay) {
      onPlay({ url, start, land, version: venturiData.replay.version || 'jp', title, state: backState });
    }
  }, [venturiData, effectiveFrame, selectedStar, selectedAtlasFile, page, bottomTab, levelArea, selectedFacetId, onPlay]);

  // 3D Gate Markers for the active (level, area) from route_gates.json (Red RNG crits, Amber GT crits, Green 0f manips, Cyan RngLens)
  const gateMarkers = useMemo(() => {
    if (!routeGatesData || !levelArea || selectedRun) return null;
    const romKey = gatesRomMode === 'us' ? 'us' : 'jp';
    const route = routeGatesData[romKey];
    if (!route) return null;

    const lv = levelArea.level;
    const ar = levelArea.area;
    const rngCrits = [];
    const gtCrits = [];

    for (const v of route.visits || []) {
      const isAct =
        selectedGateVisitKey === `${romKey}:${v.visit_idx}` ||
        (selectedStar?.id && v.venturi_star_id === selectedStar.id);
      if (v.rng_crit && v.rng_crit.level === lv && v.rng_crit.area === ar) {
        rngCrits.push({
          ...v.rng_crit,
          visit: v,
          rom: romKey,
          label: `${v.name} RNG`,
          active: isAct,
        });
      }
      if (v.gt_crit && v.gt_crit.level === lv && v.gt_crit.area === ar) {
        gtCrits.push({
          ...v.gt_crit,
          visit: v,
          rom: romKey,
          label: `${v.name} GT(${v.gt_crit.dgt})`,
          active: isAct,
        });
      }
    }

    const manipSpots = [];
    for (const ms of route.manip_spots || []) {
      if (ms.level !== lv || ms.area !== ar) continue;
      manipSpots.push({
        ...ms,
        rom: romKey,
        manipLabel: ms.label,
        label: `0f ${ms.label}`,
        active: Boolean(selectedStar && ms.frame >= selectedStar.start_frame - 250 && ms.frame <= selectedStar.end_frame),
      });
    }

    // Show RngLens choke spheres from route_gates when viewing US mode (so US RngLens spheres show on top of JP atlas!)
    const rngLenses =
      romKey === 'us'
        ? (route.rng_lenses || [])
            .filter((rl) => rl.level === lv && rl.area === ar && Array.isArray(rl.center))
            .map((rl) => ({ ...rl, rom: romKey, active: true }))
        : [];

    return { rngCrits, gtCrits, manipSpots, rngLenses };
  }, [routeGatesData, levelArea, selectedRun, gatesRomMode, selectedGateVisitKey, selectedStar]);

  // Clicking a Visit row in Routes & Gates jumps/focuses the 3D Route Viewer straight onto that segment!
  const handleSelectGateVisit = useCallback(
    ({ rom, visit, venturiStarId }) => {
      if (!visit) return;
      setSelectedGateVisitKey(`${rom}:${visit.visit_idx}`);
      const vd = venturiDataRef.current;
      const starObj = venturiStarId ? getStarById(vd, venturiStarId) : null;
      if (starObj) {
        const targetF = rom === 'jp' ? (visit.spawn_f || visit.entry_f) : starObj.start_frame;
        handleSelectStar(starObj.id, { targetFrame: targetF, push: true });
      } else {
        const st = resolveStage(stageCatalog, { level: visit.level, area: visit.area });
        if (st) {
          handleSelectStage(st.id, { push: true });
        } else {
          userPickedLevelRef.current = true;
          setLevelArea({ level: visit.level, area: visit.area });
        }
      }
      const focusPos = visit.rng_crit?.pos || visit.gt_crit?.pos || visit.entry_pos;
      if (Array.isArray(focusPos) && focusPos.length === 3) {
        setFocusRequest({
          center: focusPos,
          radius: 950,
          level: visit.rng_crit?.level ?? visit.gt_crit?.level ?? visit.level,
          area: visit.rng_crit?.area ?? visit.gt_crit?.area ?? visit.area,
          seq: Date.now(),
        });
      }
    },
    [handleSelectStar, handleSelectStage, stageCatalog],
  );

  // Clicking an RNG Crit, GT Crit, 0f Manip, or RngLens pill (or 3D pin!) seeks & flies camera right to that spot!
  const handleFocusGatePoint = useCallback(
    ({ rom, visit, frame, level: lv, area: ar, pos, kind }) => {
      const vd = venturiDataRef.current;
      if (visit) setSelectedGateVisitKey(`${rom || gatesRomMode}:${visit.visit_idx}`);
      pendingPushRef.current = true;
      setPreviewPlaying(false);
      setSelectedRun('');

      if (rom !== 'us' && vd && frame != null) {
        const byFrame = findStarForFrame(vd, frame);
        const byId = visit?.venturi_star_id ? getStarById(vd, visit.venturi_star_id) : null;
        const targetStar = byFrame || byId;
        if (targetStar) {
          setSelectedStarId(targetStar.id);
          const clampedF = Math.max(targetStar.start_frame, Math.min(targetStar.end_frame, Math.round(frame)));
          setActiveFrame(clampedF);
          const matchSt = resolveStage(stageCatalog, { starId: targetStar.id, level: lv, area: ar });
          if (matchSt) setSelectedStageId(matchSt.id);
        }
      } else {
        const matchSt = resolveStage(stageCatalog, { level: lv, area: ar });
        if (matchSt) setSelectedStageId(matchSt.id);
      }

      if (lv != null) {
        userPickedLevelRef.current = true;
        setLevelArea({ level: lv, area: ar ?? 1 });
      }
      if (Array.isArray(pos) && pos.length === 3) {
        setFocusRequest({
          center: pos,
          radius: kind === 'rng_lens' ? 700 : 520,
          level: lv,
          area: ar ?? 1,
          seq: Date.now(),
        });
      }
      setLiveSeekSeq((s) => s + 1);
    },
    [gatesRomMode, stageCatalog],
  );

  const handleWatchGateVisit = useCallback(
    ({ visit }) => {
      if (!visit || !venturiData?.replay?.file || !onPlay) return;
      const url = `${BASE}${venturiData.replay.file}`;
      onPlay({
        url,
        start: Math.max(0, visit.entry_f),
        land: visit.safe_land ?? 0,
        version: 'jp',
        title: `${visit.name} (f${visit.entry_f})`,
        state: {
          run: '',
          atlas: selectedAtlasFile,
          panel: 'gates',
          star: visit.venturi_star_id,
          level: visit.level,
          area: visit.area,
          frame: visit.entry_f,
        },
      });
    },
    [venturiData, selectedAtlasFile, onPlay],
  );

  // Step to Previous / Next Lens first-entry inside the current star
  const handleStepLens = useCallback((dir) => {
    if (!starLensMarkers.length || effectiveFrame == null) return;
    if (dir < 0) {
      const prev = [...starLensMarkers].reverse().find((m) => m.frame < effectiveFrame);
      if (prev) handleJumpLensFirstEntry(prev.id);
    } else {
      const next = starLensMarkers.find((m) => m.frame > effectiveFrame);
      if (next) handleJumpLensFirstEntry(next.id);
    }
  }, [starLensMarkers, effectiveFrame, handleJumpLensFirstEntry]);

  // Mouse wheel over the run dropdown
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
    pendingPushRef.current = true;
    userPickedLevelRef.current = true;
    setSelectedCell(null);
    setLevelArea({ level, area });
  };

  const handleSelectFacet = (id) => {
    pendingPushRef.current = true;
    setSelectedFacetId(id);
    if (id != null) setInspectorTab('volume');
  };

  const handleSelectCell = (cell) => {
    setSelectedCell(cell);
    if (cell) setInspectorTab('cell');
  };

  const focusFacet = (node) => {
    if (!node) return;
    const entry = getLensFirstEntry(venturiData, node.id, selectedStar?.id);
    if (entry?.pos) {
      setFocusRequest({ id: node.id, center: entry.pos, radius: 800, seq: Date.now() });
      return;
    }
    const info = getFacetVolumeInfo(node);
    if (info?.center) {
      setFocusRequest({ id: node.id, center: info.center, radius: info.radius || 900, seq: Date.now() });
    }
  };

  const handleJumpTo3D = ({ facetId, level, area, center, radius }) => {
    const nextArea = area ?? 1;
    pendingPushRef.current = true;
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
        lens: selectedFacetId ?? undefined,
      };
      if (onPlay) {
        onPlay({ url, start, title: replayTitle, state: backState });
      }
    },
    [selectedRun, page, levelArea, selectedFacetId, onPlay],
  );

  // Mouse wheel over the Atlas dropdown flicks between whole Atlases (just like TreeView!)
  useEffect(() => {
    const sel = atlasPickerRef.current;
    if (!sel) return;
    const onWheel = (e) => {
      e.preventDefault();
      const i = Math.max(0, Math.min(sel.options.length - 1, sel.selectedIndex + Math.sign(e.deltaY)));
      if (i === sel.selectedIndex) return;
      sel.selectedIndex = i;
      clearTimeout(atlasWheelTimerRef.current);
      atlasWheelTimerRef.current = setTimeout(() => handleSelectAtlas(sel.value), 180);
    };
    sel.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      clearTimeout(atlasWheelTimerRef.current);
      sel.removeEventListener('wheel', onWheel);
    };
  }, [atlases, handleSelectAtlas]);

  // Filtered Stage list for quick search inside the active Atlas
  const filteredStages = useMemo(() => {
    const q = stageSearch.trim().toLowerCase();
    if (!q) return stageCatalog;
    return stageCatalog.filter((st) =>
      `${st.name} ${formatLevelArea(st.level, st.area)} ${st.stars.map((s) => s.title).join(' ')}`.toLowerCase().includes(q),
    );
  }, [stageCatalog, stageSearch]);

  // Expose live state snapshot for Playwright & debugging
  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.__venturiState = {
      atlas: selectedAtlasFile,
      run: selectedRun,
      page,
      stageId: selectedStage?.id || null,
      stageCount: stageCatalog.length,
      stageStarIds: starsForStage.map((s) => s.id),
      starId: selectedStar?.id || null,
      starTitle: selectedStar?.title || null,
      activeFrame: effectiveFrame,
      selectedLensId: selectedFacetId,
      level: levelArea?.level ?? null,
      area: levelArea?.area ?? null,
      segmentCount: starRouteSegments.length,
      starLensCount: displayedLensMarkers.length,
      unionRouteCount: unionRoutes.length,
      settings: { ...toggles, ...livePrefs },
      liveFrame: liveState?.frame ?? null,
      liveSeeking: liveState?.seeking ?? false,
      liveTrailSize: liveState?.trailSize ?? 0,
      viewportMode,
      mobileDrawerOpen,
      mobileTab,
      bottomTab,
      gatesRomMode,
      routeGatesLoaded: Boolean(routeGatesData),
    };
  }, [
    selectedAtlasFile,
    selectedRun,
    page,
    selectedStage,
    stageCatalog.length,
    starsForStage,
    selectedStar,
    effectiveFrame,
    selectedFacetId,
    levelArea,
    starRouteSegments.length,
    displayedLensMarkers.length,
    unionRoutes.length,
    toggles,
    livePrefs,
    liveState,
    viewportMode,
    mobileDrawerOpen,
    mobileTab,
    bottomTab,
    gatesRomMode,
    routeGatesData,
  ]);

  const decodedCellKey = useMemo(() => {
    const rk = selectedCell?.raw_key || selectedCellRawKey;
    if (!rk || !rk.length) return [];
    const fmap = runData?.facets_map || {};
    return rk.map(([oid, fidx, val]) => {
      const f = fmap[String(oid)] || flatAtlas.byId.get(oid);
      const fname = f?.fields?.[fidx] ?? `f${fidx}`;
      return {
        oid,
        facetName: f?.name || `Lens #${oid}`,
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
      (s) => s.key_red_coins || s.key_health || s.key_coins || (s.require_ddd_sub !== null && s.require_ddd_sub !== undefined),
    );
  }, [globalCfg?.stages]);

  // Pointer-drag helper for touch-friendly timeline scrubbing
  const scrubberDragRef = useRef(false);
  const frameFromPointer = useCallback((el, clientX) => {
    if (!selectedStar || !el) return null;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return Math.round(selectedStar.start_frame + ratio * (selectedStar.end_frame - selectedStar.start_frame));
  }, [selectedStar]);

  // Build non-overlapping amber warning pill when US ROM (needed for 3D level geometry) is not loaded
  const showRomWarning = Array.isArray(storedRoms) && !storedRoms.includes('us') && !romWarningDismissed;
  const romWarningBanner = showRomWarning ? (
    <div className="venturi-rom-warning" role="status" data-testid="venturi-rom-warning">
      <span className="venturi-rom-warning-text">
        <span aria-hidden="true">⚠</span>{' '}
        {isMobile
          ? storedRoms.includes('jp')
            ? 'Add US ROM for 3D level geometry'
            : 'No ROM — add ROM for level geometry'
          : storedRoms.includes('jp')
            ? 'JP ROM loaded — add a US SM64 ROM (.z64) to render 3D level geometry'
            : 'No ROM loaded — add a SM64 ROM to render 3D level geometry & live replay'}
      </span>
      <div className="venturi-rom-warning-actions">
        <button
          className="oss2-btn primary venturi-rom-add-btn"
          data-testid="venturi-add-rom-btn"
          onClick={() => {
            setRomModalError(null);
            setRomModalOpen(true);
          }}
        >
          + Add ROM
        </button>
        <button
          className="venturi-rom-dismiss"
          data-testid="venturi-rom-dismiss"
          onClick={() => setRomWarningDismissed(true)}
          aria-label="Dismiss ROM warning"
          title="Dismiss for this session"
        >
          ×
        </button>
      </div>
    </div>
  ) : !selectedRun && selectedStage ? (
    <div
      className={`venturi-timeline-overlay${isMobile ? ' is-mobile' : ''}${isMobileLandscape ? ' is-landscape' : ''}`}
      data-testid="venturi-empty-stage-note"
    >
      <div className="venturi-timeline-card venturi-empty-stage-card">
        <span>
          <b style={{ color: '#f8fafc' }}>{selectedStage.name}</b>{' '}
          <span className="oss2-muted">
            ({formatLevelArea(selectedStage.level, selectedStage.area)}) — no pass in JP 120★ master; showing 3D level &amp;{' '}
            {facetsInLevel.length} {facetsInLevel.length === 1 ? 'Lens' : 'Lenses'}.
          </span>
        </span>
      </div>
    </div>
  ) : null;

  // Compact union route legend (cap at 10 chips so busy hub stages like Lobby/Upstairs stay sleek)
  const MAX_UNION_CHIPS = isMobile ? 6 : 10;
  const visibleUnionLegend = useMemo(() => {
    if (!unionRoutes.length) return { chips: [], hidden: 0 };
    if (unionRoutes.length <= MAX_UNION_CHIPS) return { chips: unionRoutes, hidden: 0 };
    const chips = unionRoutes.slice(0, MAX_UNION_CHIPS);
    if (selectedStar && !chips.some((r) => r.starId === selectedStar.id)) {
      const act = unionRoutes.find((r) => r.starId === selectedStar.id);
      if (act) chips[chips.length - 1] = act;
    }
    return { chips, hidden: unionRoutes.length - chips.length };
  }, [unionRoutes, selectedStar, MAX_UNION_CHIPS]);

  const formatStageBadge = (st) => {
    if (st.starCount > 0 && st.passCount > 0) return `${st.starCount}★ + ${st.passCount}p`;
    if (st.starCount > 0) return `${st.starCount}★`;
    if (st.passCount > 0) return `${st.passCount} ${st.passCount === 1 ? 'pass' : 'passes'}`;
    return '0 passes';
  };

  // Build on-canvas Time-Color Legend + Interactive Frame Scrubber overlay for 3D viewport
  const routeOverlay = selectedStar && effectiveFrame != null ? (
    <div className={`venturi-timeline-overlay${isMobile ? ' is-mobile' : ''}${isMobileLandscape ? ' is-landscape' : ''}`} data-testid="venturi-timeline">
      {!isMobile && livePrefs.showLivePlayer && venturiData?.replay?.file && (
        <VenturiLiveDock
          replayFile={venturiData.replay.file}
          version={venturiData.replay.version || 'jp'}
          star={selectedStar}
          activeFrame={effectiveFrame}
          seekSeq={liveSeekSeq}
          playing={previewPlaying}
          speed={livePrefs.liveSpeed}
          muted={livePrefs.liveMuted}
          onSpeedChange={(sp) => setLivePref('liveSpeed', sp)}
          onMutedChange={(m) => setLivePref('liveMuted', m)}
          onPlayToggle={() => setPreviewPlaying((p) => !p)}
          onLiveState={handleLiveState}
          onClose={() => setLivePref('showLivePlayer', false)}
        />
      )}

      <div className="venturi-timeline-card">
        <div className="venturi-tl-top">
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: isMobile ? 'nowrap' : 'wrap', minWidth: 0, overflow: 'hidden' }}>
            <b style={{ color: '#f8fafc', fontSize: isMobile ? 11 : 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {isMobile ? selectedStar.id : selectedStar.title}
            </b>
            <span className="oss2-mono" style={{ fontSize: 11, color: hexForTime(activeSample?.t ?? 0), fontWeight: 700, flexShrink: 0 }} data-testid="venturi-active-frame">
              f{formatNum(effectiveFrame)}
            </span>
            {!isMobile && (
              <span className="oss2-muted oss2-mono" style={{ fontSize: 10.5 }}>
                ({formatClock(effectiveFrame)} · Δ+{effectiveFrame - selectedStar.start_frame}f)
              </span>
            )}
            {activeSample && !isMobileLandscape && (
              <span className="oss2-muted oss2-mono" style={{ fontSize: 10.5, whiteSpace: 'nowrap' }}>
                · L{activeSample.level} A{activeSample.area} · ★{activeSample.stars} · 🪙{activeSample.coins}
                {!isMobile && ` · (${Math.round(activeSample.x)}, ${Math.round(activeSample.y)}, ${Math.round(activeSample.z)})`}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            <button
              className="oss2-btn"
              style={{ padding: isMobile ? '4px 8px' : '2px 7px', fontSize: 11 }}
              onClick={() => handleStepLens(-1)}
              title="Skip backward to previous Lens first entry"
            >
              {isMobile ? '⏮' : '⏮ Lens'}
            </button>
            {!isMobile && (
              <button
                className="oss2-btn"
                style={{ padding: '2px 7px', fontSize: 11 }}
                onClick={() => handleSeekFrame(effectiveFrame - 10, { push: true })}
                title="Seek backward 10 frames (uses savestates in Live SM64 mode)"
              >
                ◀ -10f
              </button>
            )}
            <button
              className={`oss2-btn${previewPlaying ? ' active' : ''}`}
              style={{ padding: isMobile ? '4px 10px' : '2px 9px', fontSize: 11 }}
              onClick={() => setPreviewPlaying((p) => !p)}
              title={previewPlaying ? 'Pause route playback' : 'Play route forward'}
            >
              {previewPlaying ? (isMobile ? '⏸' : '⏸ Pause') : (isMobile ? '▶' : '▶ Play')}
            </button>
            {!isMobile && (
              <button
                className="oss2-btn"
                style={{ padding: '2px 7px', fontSize: 11 }}
                onClick={() => handleSeekFrame(effectiveFrame + 10, { push: true })}
                title="Step forward 10 frames"
              >
                +10f ▶
              </button>
            )}
            <button
              className="oss2-btn"
              style={{ padding: isMobile ? '4px 8px' : '2px 7px', fontSize: 11 }}
              onClick={() => handleStepLens(1)}
              title="Skip forward to next Lens first entry"
            >
              {isMobile ? '⏭' : 'Lens ⏭'}
            </button>
            {!isMobile && (
              <button
                className={`oss2-btn${livePrefs.showLivePlayer ? ' active' : ''}`}
                style={{ padding: '2px 8px', fontSize: 11 }}
                onClick={() => setLivePref('showLivePlayer', !livePrefs.showLivePlayer)}
                title="Toggle live SM64 WASM replay dock with savestate backward seeking"
                data-testid="venturi-live-toggle"
              >
                🎮 Live SM64
              </button>
            )}
            {!isMobile && onPlay && (
              <button
                className="oss2-btn primary"
                style={{ padding: '2px 8px', fontSize: 11 }}
                onClick={handleOpenBestRunInViewer}
                title={`Open full SM64 Replay Viewer from f${effectiveFrame} (safe_land f${selectedStar.safe_land})`}
              >
                ↗ Watch
              </button>
            )}
            {isMobileLandscape && selectedStar.areas && selectedStar.areas.length > 1 && (
              <div className="venturi-subareas" role="group" aria-label="Star subareas">
                {selectedStar.areas.map(([lv, ar]) => {
                  const isAct = levelArea?.level === lv && levelArea?.area === ar;
                  return (
                    <button
                      key={`${lv}:${ar}`}
                      className={`venturi-subarea-btn${isAct ? ' active' : ''}`}
                      data-testid={`subarea-${lv}-${ar}`}
                      onClick={() => handleSelectStarSubarea(lv, ar)}
                    >
                      A{ar}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Clickable & Touch-Draggable Time-Colored Scrubber with Lens first-entry tick marks */}
        <div className="venturi-scrubber-wrap">
          <div
            className="venturi-scrubber-track"
            data-testid="venturi-scrubber"
            onPointerDown={(e) => {
              if (e.target.closest('.venturi-scrubber-tick')) return;
              scrubberDragRef.current = true;
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // Synthetic test events may not have a pointerId.
              }
              const target = frameFromPointer(e.currentTarget, e.clientX);
              if (target != null) handleSeekFrame(target, { push: false, focus: false });
            }}
            onPointerMove={(e) => {
              if (!scrubberDragRef.current) return;
              const target = frameFromPointer(e.currentTarget, e.clientX);
              if (target != null) handleSeekFrame(target, { push: false, focus: false });
            }}
            onPointerUp={(e) => {
              if (!scrubberDragRef.current) return;
              scrubberDragRef.current = false;
              const target = frameFromPointer(e.currentTarget, e.clientX);
              if (target != null) handleSeekFrame(target, { push: true, focus: false });
            }}
            onPointerCancel={() => {
              scrubberDragRef.current = false;
            }}
            onClick={(e) => {
              if (e.target.closest('.venturi-scrubber-tick')) return;
              const target = frameFromPointer(e.currentTarget, e.clientX);
              if (target != null) handleSeekFrame(target, { push: true, focus: false });
            }}
            title="Tap or drag anywhere on the timeline (before or after current frame) to seek cleanly"
          >
            <div
              className="venturi-scrubber-gradient"
              style={{ background: toggles.timeColorRoute ? TIME_GRADIENT_CSS : '#22d3ee' }}
            />
            {starLensMarkers.map((mk) => {
              const pct =
                ((mk.frame - selectedStar.start_frame) / Math.max(1, selectedStar.end_frame - selectedStar.start_frame)) * 100;
              return (
                <button
                  key={`${mk.id}-${mk.frame}`}
                  className={`venturi-scrubber-tick${mk.id === selectedFacetId ? ' active' : ''}`}
                  style={{ left: `${pct}%`, background: kindColor(mk.kind) }}
                  title={`Skip to ${mk.name} first entry · f${mk.frame}`}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    handleJumpLensFirstEntry(mk.id);
                  }}
                />
              );
            })}
            <div
              className="venturi-scrubber-thumb"
              style={{
                left: `${((effectiveFrame - selectedStar.start_frame) / Math.max(1, selectedStar.end_frame - selectedStar.start_frame)) * 100}%`,
                borderColor: hexForTime(activeSample?.t ?? 0),
              }}
            />
          </div>
          {!isMobile && (
            <input
              type="range"
              className="venturi-scrubber-range"
              aria-label="Star route frame scrubber"
              min={selectedStar.start_frame}
              max={selectedStar.end_frame}
              value={effectiveFrame}
              onChange={(e) => handleSeekFrame(Number(e.target.value), { push: false })}
              onMouseUp={(e) => handleSeekFrame(Number(e.currentTarget.value), { push: true })}
              onTouchEnd={(e) => handleSeekFrame(Number(e.currentTarget.value), { push: true })}
            />
          )}
        </div>

        {/* Time-Color Legend (or Union Multi-Route Color Legend) + Subarea Pills */}
        {!isMobileLandscape && (
          <div className="venturi-tl-bottom">
            {toggles.unionAll && unionRoutes.length > 0 ? (
              <div className="venturi-union-legend" data-testid="venturi-union-legend">
                {visibleUnionLegend.chips.map((rt) => (
                  <button
                    key={rt.starId}
                    className={`venturi-union-chip${rt.starId === selectedStar?.id ? ' active' : ''}`}
                    style={{ borderColor: rt.color }}
                    onClick={() => handleSelectStar(rt.starId)}
                    title={rt.title}
                  >
                    <span className="oss2-swatch" style={{ background: rt.color }} />
                    <span>{rt.starId}</span>
                  </button>
                ))}
                {visibleUnionLegend.hidden > 0 && (
                  <span
                    className="venturi-union-chip venturi-union-more"
                    title={`All ${unionRoutes.length} routes rendered in 3D — pick any from the Pass dropdown`}
                  >
                    +{visibleUnionLegend.hidden} more ({unionRoutes.length} total)
                  </span>
                )}
              </div>
            ) : (
              <div className="venturi-legend-bar">
                <span className="oss2-mono" style={{ color: '#22d3ee' }}>f{formatNum(selectedStar.start_frame)}</span>
                <span
                  className="venturi-legend-swatch"
                  style={{ background: toggles.timeColorRoute ? TIME_GRADIENT_CSS : '#22d3ee' }}
                />
                <span className="oss2-mono" style={{ color: '#ec4899' }}>f{formatNum(selectedStar.end_frame)}</span>
                <span className="oss2-muted oss2-mono">
                  {isMobile ? `${(selectedStar.duration / 30).toFixed(1)}s` : `Δt ${formatNum(selectedStar.duration)}f (${(selectedStar.duration / 30).toFixed(1)}s)`}
                </span>
              </div>
            )}

            {selectedStar.areas && selectedStar.areas.length > 1 && (
              <div className="venturi-subareas" role="group" aria-label="Star subareas">
                {!isMobile && <span className="oss2-muted" style={{ fontSize: 10.5 }}>Subareas:</span>}
                {selectedStar.areas.map(([lv, ar]) => {
                  const segCount = getSegmentsForArea(selectedStar, lv, ar).length;
                  const isAct = levelArea?.level === lv && levelArea?.area === ar;
                  return (
                    <button
                      key={`${lv}:${ar}`}
                      className={`venturi-subarea-btn${isAct ? ' active' : ''}`}
                      data-testid={`subarea-${lv}-${ar}`}
                      onClick={() => handleSelectStarSubarea(lv, ar)}
                    >
                      L{lv} A{ar} ({segCount})
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  ) : !selectedRun && selectedStage ? (
    <div
      className={`venturi-timeline-overlay${isMobile ? ' is-mobile' : ''}${isMobileLandscape ? ' is-landscape' : ''}`}
      data-testid="venturi-empty-stage-note"
    >
      <div className="venturi-timeline-card venturi-empty-stage-card">
        <span>
          <b style={{ color: '#f8fafc' }}>{selectedStage.name}</b>{' '}
          <span className="oss2-muted">
            ({formatLevelArea(selectedStage.level, selectedStage.area)}) — no pass in JP 120★ master; showing 3D level &amp;{' '}
            {facetsInLevel.length} {facetsInLevel.length === 1 ? 'Lens' : 'Lenses'}.
          </span>
        </span>
      </div>
    </div>
  ) : null;

  return (
    <div className={`oss2-shell mode-${viewportMode}`}>
      {/* Shared Top Bar (ultra-slim single row on mobile portrait & landscape!) */}
      <header className="oss2-topbar">
        {onBack && (
          <button className="oss2-btn" onClick={onBack} title="Return to SM64 Viewer Home">
            {isMobile ? '←' : '← Home'}
          </button>
        )}
        <div className="oss2-brand">
          <h1>Venturi</h1>
          {!isMobile && <span className="oss2-brand-tag">Atlas Explorer</span>}
        </div>

        <div className="oss2-page-tabs" role="tablist" aria-label="Venturi View Mode">
          <button
            role="tab"
            aria-selected={page === 'live3d'}
            className={`oss2-tab${page === 'live3d' ? ' active' : ''}`}
            onClick={() => handleSelectPage('live3d')}
          >
            {isMobile ? '3D' : '🌐 3D Route & Lenses'}
          </button>
          <button
            role="tab"
            aria-selected={page === 'explorer'}
            className={`oss2-tab${page === 'explorer' ? ' active' : ''}`}
            onClick={() => handleSelectPage('explorer')}
          >
            {isMobile ? 'Graph' : '🗺️ Atlas Graph'}
          </button>
        </div>

        {isMobile ? (
          <>
            {atlases.length > 0 && (
              <select
                ref={atlasPickerRef}
                className="oss2-select venturi-topbar-atlas"
                value={selectedAtlasFile}
                onChange={(e) => handleSelectAtlas(e.target.value)}
                aria-label="Switch Venturi Atlas"
                title="Flick between Venturi Atlases"
                data-testid="venturi-atlas-select"
              >
                {atlases.map((a) => (
                  <option key={a.filename} value={a.filename}>
                    {a.featured ? '★ ' : ''}{a.name}
                  </option>
                ))}
              </select>
            )}
            <div className="oss2-spacer" />
            {page === 'live3d' && (
              <button
                className={`oss2-btn${mobileDrawerOpen ? ' active' : ''}`}
                data-testid="mobile-drawer-toggle"
                onClick={() => setMobileDrawerOpen((v) => !v)}
                aria-expanded={mobileDrawerOpen}
                title={mobileDrawerOpen ? 'Collapse panel for full-screen map' : 'Show Lenses & Stages panel'}
              >
                {mobileDrawerOpen
                  ? (isMobileLandscape ? 'Hide ▸' : 'Map ▾')
                  : (isMobileLandscape ? '◂ Panel' : 'Lenses ▴')}
              </button>
            )}
          </>
        ) : (
          <>
            {!selectedRun && atlases.length > 0 && (
              <div className="venturi-atlas-flicker" role="group" aria-label="Switch Venturi Atlas">
                <button
                  className="oss2-btn venturi-flick-btn"
                  onClick={() => handleStepAtlas(-1)}
                  title="Previous Atlas"
                  aria-label="Previous Atlas"
                >
                  ◀
                </button>
                <select
                  ref={atlasPickerRef}
                  className="oss2-select"
                  value={selectedAtlasFile}
                  onChange={(e) => handleSelectAtlas(e.target.value)}
                  title="Flick between Venturi Atlases (or use mouse wheel)"
                  data-testid="venturi-atlas-select"
                >
                  {atlases.map((a) => (
                    <option key={a.filename} value={a.filename}>
                      {a.featured ? '★ ' : ''}{a.name} ({a.filename}{a.stages_count != null ? ` · ${a.stages_count}s / ${a.facets_count} Lenses` : ''})
                    </option>
                  ))}
                </select>
                <button
                  className="oss2-btn venturi-flick-btn"
                  onClick={() => handleStepAtlas(1)}
                  title="Next Atlas"
                  aria-label="Next Atlas"
                >
                  ▶
                </button>
              </div>
            )}

            <select
              ref={runPickerRef}
              className="oss2-select"
              value={selectedRun}
              onChange={(e) => handleSelectRun(e.target.value)}
              title="Select Best 120★ Run or an archived search run"
            >
              <option value="">
                ★ Best 120★ Run ({venturiData?.replay ? `${formatNum(venturiData.replay.frames)}f JP` : '129,270f JP'})
              </option>
              {runs.map((r) => (
                <option key={r.name} value={r.name}>
                  {r.live ? '● LIVE · ' : ''}
                  {r.name} ({formatNum(r.cells_count)} cells
                  {r.max_stars != null ? ` · ★${r.max_stars}` : ''}
                  {r.max_keys ? ` 🔑${r.max_keys}` : ''})
                </option>
              ))}
            </select>

            <span className={`oss2-live-badge ${isLive ? 'live' : selectedRun ? 'idle' : 'live'}`}>
              {isLive && <span className="oss2-pulse-dot" />}
              {isLive ? 'LIVE' : selectedRun ? 'ARCHIVE' : '120★ ROUTE'}
            </span>
            {staticSnapshot && (
              <span
                className="oss2-pill dim"
                title="Bundled Frame-0 verified 120-star dataset & Venturi atlases."
              >
                📦 Frame-0 Verified
              </span>
            )}

            <div className="oss2-spacer" />

            {telemetry ? (
              <span className="oss2-muted oss2-mono" style={{ whiteSpace: 'nowrap', fontSize: 11 }}>
                {formatNum(telemetry.total_cells)} buckets · ★{telemetry.max_stars} · 🔑{telemetry.max_keys} · best f{telemetry.best_frames}
              </span>
            ) : venturiData?.replay ? (
              <span className="oss2-muted oss2-mono" style={{ whiteSpace: 'nowrap', fontSize: 11 }}>
                120★ + Grand · {formatNum(venturiData.replay.frames)}f · {Object.keys(venturiData.lens_hits || {}).length} Lenses hit
              </span>
            ) : null}

            {!staticSnapshot && selectedRun && (
              <button
                className={`oss2-btn${autoRefresh ? ' active' : ''}`}
                onClick={() => {
                  setAutoPausedNote(null);
                  setAutoRefresh((v) => !v);
                }}
                title={autoPausedNote || 'Automatically refresh every 3s'}
              >
                {autoRefresh ? '⏱ Auto 3s: ON' : autoPausedNote ? '⏸ Auto: PAUSED (>2s)' : '⏱ Auto 3s: OFF'}
              </button>
            )}

            <button
              className="oss2-btn"
              onClick={() => loadAllData({ force: true, isAuto: false, includeRuns: true })}
              title="Refresh now"
            >
              {loadingZone ? '⏳ Loading…' : '↻ Refresh'}
            </button>

            {lastUpdated && (
              <span className="oss2-muted oss2-mono" style={{ fontSize: 10.5, whiteSpace: 'nowrap' }}>
                {lastUpdated.toLocaleTimeString()}
                {lastRefreshMs != null ? ` (${lastRefreshMs}ms)` : ''}
              </span>
            )}
          </>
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

      {(error || venturiErr) && (
        <div className="oss2-error-banner">
          <span>⚠ {error || venturiErr}</span>
          <button className="oss2-btn" onClick={() => loadAllData({ force: true, isAuto: false, includeRuns: true })}>Retry</button>
        </div>
      )}

      {/* PAGE 1: 3D ROUTE & LENSES VIEW */}
      {page === 'live3d' ? (
        isMobile ? (
          <div className={`venturi-mobile-layout ${isMobileLandscape ? 'landscape' : 'portrait'}${mobileDrawerOpen ? ' drawer-open' : ' drawer-closed'}`}>
            <div className="venturi-mobile-stage">
              <Oss2Map3D
                level={levelArea?.level ?? 13}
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
                selectedStar={selectedStar}
                starRouteSegments={starRouteSegments}
                unionRoutes={unionRoutes}
                starLensMarkers={displayedLensMarkers}
                activeSample={activeSample}
                onJumpLens={handleJumpLensFirstEntry}
                routeOverlay={routeOverlay}
                romWarning={romWarningBanner}
                romSeq={romSeq}
                gateMarkers={gateMarkers}
                onSelectGateMarker={handleFocusGatePoint}
                isMobile
              />
            </div>

            {mobileDrawerOpen && (
              <aside className={`venturi-mobile-drawer${mobileTab === 'gates' ? ' is-gates' : ''}`} data-testid="mobile-drawer">
                <div className="venturi-mobile-tabs" role="tablist" aria-label="Mobile panel sections">
                  {[
                    ['lenses', `Lenses (${starLensMarkers.length || facetsInLevel.length})`],
                    ['stars', 'Stages'],
                    ['gates', 'Gates'],
                    ['live', 'Live SM64'],
                    ['details', 'Details'],
                  ].map(([key, label]) => (
                    <button
                      key={key}
                      role="tab"
                      aria-selected={mobileTab === key}
                      className={`venturi-mobile-tab${mobileTab === key ? ' active' : ''}`}
                      data-testid={`mobile-tab-${key}`}
                      onClick={() => setMobileTab(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className={`venturi-mobile-drawer-body${mobileTab === 'gates' ? ' is-gates' : ''}`}>
                  {mobileTab === 'lenses' && (
                    <>
                      {!selectedRun && (selectedStar || toggles.unionAll) && displayedLensMarkers.length > 0 && (
                        <div className="oss2-card" data-testid="venturi-star-lenses">
                          <div className="oss2-card-title">
                            {toggles.unionAll
                              ? `🌈 All Lenses in ${selectedStage?.name || `L${levelArea?.level} A${levelArea?.area}`} (${displayedLensMarkers.length})`
                              : `⚡ Lenses Hit in ${selectedStar.id} (${displayedLensMarkers.length})`}
                          </div>
                          <div className="oss2-facet-list venturi-mobile-list">
                            {displayedLensMarkers.map((mk) => {
                              const isSel = mk.id === selectedFacetId;
                              const color = kindColor(mk.kind);
                              return (
                                <div
                                  key={`${mk.id}-${mk.frame}`}
                                  className={`oss2-facet-row${isSel ? ' selected' : ''}`}
                                  data-testid={`lens-jump-${mk.name}`}
                                  onClick={() => handleJumpLensFirstEntry(mk.id)}
                                >
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                    <span className="oss2-swatch" style={{ background: color }} />
                                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: mk.kind === 'Stage' ? 700 : 500 }}>
                                      {mk.name}
                                    </span>
                                  </div>
                                  <span className="oss2-level-meta">
                                    <span className="oss2-muted" style={{ fontSize: 10 }}>L{mk.level}A{mk.area}</span>
                                    <span className="venturi-jump-pill in-star">⏭ f{formatNum(mk.frame)}</span>
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="oss2-card">
                        <div className="oss2-card-title">
                          🧩 Lenses in {formatLevelArea(levelArea?.level, levelArea?.area)} ({facetsInLevel.length})
                        </div>
                        <div className="oss2-facet-list venturi-mobile-list">
                          {facetsInLevel.map((f) => {
                            const isSel = f.id === selectedFacetId;
                            const color = kindColor(f.kind);
                            const firstEntry = getLensFirstEntry(venturiData, f.id, selectedStar?.id);
                            return (
                              <div
                                key={f.id}
                                className={`oss2-facet-row${isSel ? ' selected' : ''}`}
                                onClick={() => handleJumpLensFirstEntry(f.id)}
                              >
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                  <span className="oss2-swatch" style={{ background: color }} />
                                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: f.kind === 'Stage' ? 700 : 500 }}>
                                    {f.name}
                                  </span>
                                </div>
                                <span className="oss2-level-meta">
                                  {firstEntry ? (
                                    <span className={`venturi-jump-pill${firstEntry.inSelectedStar ? ' in-star' : ''}`}>
                                      ⏭ f{formatNum(firstEntry.frame)}
                                    </span>
                                  ) : (
                                    <span className="oss2-muted" style={{ fontSize: 10 }}>—</span>
                                  )}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  )}

                  {mobileTab === 'stars' && (
                    <>
                      {!selectedRun && stageCatalog.length > 0 && (
                        <div className="oss2-card">
                          <div className="oss2-card-head">
                            <span className="oss2-card-title">1. Stage ({stageCatalog.length})</span>
                            {selectedAtlasFile === VENTURI_DEFAULT_ATLAS && selectedStage?.id !== VENTURI_DEFAULT_STAGE && (
                              <button className="oss2-btn" onClick={() => handleSelectStage(VENTURI_DEFAULT_STAGE)}>
                                THI 100c
                              </button>
                            )}
                          </div>
                          <select
                            className="oss2-select"
                            style={{ width: '100%', maxWidth: '100%' }}
                            value={selectedStage?.id || ''}
                            onChange={(e) => handleSelectStage(e.target.value)}
                            aria-label="Choose Atlas Stage"
                            data-testid="venturi-stage-select"
                          >
                            {stageCatalog.map((st) => (
                              <option key={st.id} value={st.id}>
                                {st.name} · L{st.level} A{st.area} ({formatStageBadge(st)})
                              </option>
                            ))}
                          </select>
                          <input
                            className="oss2-input"
                            type="search"
                            placeholder="Filter stages (e.g. THI, Lobby, BoB)…"
                            value={stageSearch}
                            onChange={(e) => setStageSearch(e.target.value)}
                          />
                          {stageSearch.trim() && (
                            <div className="oss2-level-list" style={{ maxHeight: 130 }}>
                              {filteredStages.map((st) => (
                                <button
                                  key={st.id}
                                  className={`oss2-level-item${st.id === selectedStage?.id ? ' active' : ''}`}
                                  onClick={() => handleSelectStage(st.id)}
                                >
                                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{st.name}</span>
                                  <span className="oss2-level-meta"><b>{formatStageBadge(st)}</b></span>
                                </button>
                              ))}
                            </div>
                          )}

                          <div className="oss2-subhead" style={{ marginTop: 4 }}>
                            2. {selectedStage?.starCount === 0 && selectedStage?.passCount > 0 ? 'Pass' : 'Star / Pass'} in {selectedStage?.name || 'Stage'} ({starsForStage.length})
                          </div>
                          <label className="oss2-check venturi-union-toggle">
                            <input
                              type="checkbox"
                              checked={Boolean(toggles.unionAll)}
                              onChange={(e) => setToggle('unionAll', e.target.checked)}
                              data-testid="toggle-union-all"
                            />
                            Union all routes &amp; lenses in map
                          </label>
                          {starsForStage.length > 0 ? (
                            <>
                              <select
                                className="oss2-select"
                                style={{ width: '100%', maxWidth: '100%' }}
                                value={selectedStar?.id || ''}
                                onChange={(e) => handleSelectStar(e.target.value)}
                                aria-label="Choose Star in Stage"
                                data-testid="venturi-star-select"
                              >
                                {starsForStage.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    {s.title} · {s.duration}f
                                  </option>
                                ))}
                              </select>
                              <div className="oss2-level-list" style={{ maxHeight: 150 }}>
                                {starsForStage.map((s) => (
                                  <button
                                    key={s.id}
                                    className={`oss2-level-item${s.id === selectedStar?.id ? ' active' : ''}`}
                                    onClick={() => handleSelectStar(s.id)}
                                  >
                                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.title}</span>
                                    <span className="oss2-level-meta"><b>{s.duration}f</b></span>
                                  </button>
                                ))}
                              </div>
                            </>
                          ) : (
                            <span className="oss2-muted">No 120★ visit touches this Stage directly.</span>
                          )}
                        </div>
                      )}
                    </>
                  )}

                  {mobileTab === 'gates' && (
                    <RouteGatesPanel
                      data={routeGatesData}
                      loading={routeGatesLoading}
                      error={routeGatesErr}
                      romMode={gatesRomMode}
                      onRomModeChange={setGatesRomMode}
                      activeStarId={selectedStar?.id}
                      activeLevel={levelArea?.level ?? null}
                      onSelectVisit={handleSelectGateVisit}
                      onFocusPoint={handleFocusGatePoint}
                      onWatchReplay={handleWatchGateVisit}
                      onViewFull3D={() => setMobileDrawerOpen(false)}
                      compact
                    />
                  )}

                  {mobileTab === 'live' && (
                    <div className="venturi-mobile-live-wrap">
                      {venturiData?.replay?.file && selectedStar && effectiveFrame != null && (
                        <VenturiLiveDock
                          replayFile={venturiData.replay.file}
                          version={venturiData.replay.version || 'jp'}
                          star={selectedStar}
                          activeFrame={effectiveFrame}
                          seekSeq={liveSeekSeq}
                          playing={previewPlaying}
                          speed={livePrefs.liveSpeed}
                          muted={livePrefs.liveMuted}
                          onSpeedChange={(sp) => setLivePref('liveSpeed', sp)}
                          onMutedChange={(m) => setLivePref('liveMuted', m)}
                          onPlayToggle={() => setPreviewPlaying((p) => !p)}
                          onLiveState={handleLiveState}
                          onClose={() => setMobileTab('lenses')}
                        />
                      )}
                      {onPlay && selectedStar && (
                        <button className="oss2-btn primary" style={{ width: '100%', padding: '8px 10px' }} onClick={handleOpenBestRunInViewer}>
                          ↗ Open Full Replay Viewer (f{formatNum(effectiveFrame)})
                        </button>
                      )}
                    </div>
                  )}

                  {mobileTab === 'details' && (
                    <>
                      {selectedFacet && (
                        <div className="oss2-card">
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                            <span className="oss2-kind-badge" style={{ color: kindColor(selectedFacet.kind), borderColor: kindColor(selectedFacet.kind) }}>
                              {selectedFacet.kind} · #{selectedFacet.id}
                            </span>
                            <button className="oss2-btn" onClick={() => focusFacet(selectedFacet)}>🎯 Focus</button>
                          </div>
                          <b style={{ fontSize: 14, color: '#f8fafc' }}>{selectedFacet.name}</b>
                          {selectedFacetFirstEntry && (
                            <button
                              className="oss2-btn primary"
                              style={{ width: '100%', padding: '7px 10px' }}
                              onClick={() => handleJumpLensFirstEntry(selectedFacet.id)}
                            >
                              ⏭ First Entry · f{formatNum(selectedFacetFirstEntry.frame)} ({formatClock(selectedFacetFirstEntry.frame)})
                            </button>
                          )}
                        </div>
                      )}
                      <div className="oss2-card">
                        <div className="oss2-card-title">🎛️ Route &amp; Lens Toggles</div>
                        <div className="oss2-toggle-grid">
                          <label className="oss2-check">
                            <input type="checkbox" checked={toggles.showRoute !== false} onChange={(e) => setToggle('showRoute', e.target.checked)} data-testid="toggle-show-route" />
                            Star Route
                          </label>
                          <label className="oss2-check">
                            <input type="checkbox" checked={toggles.timeColorRoute !== false} onChange={(e) => setToggle('timeColorRoute', e.target.checked)} data-testid="toggle-time-color" />
                            Time Gradient
                          </label>
                          <label className="oss2-check">
                            <input type="checkbox" checked={toggles.showLensMarkers !== false} onChange={(e) => setToggle('showLensMarkers', e.target.checked)} data-testid="toggle-lens-markers" />
                            Lens Beacons
                          </label>
                          <label className="oss2-check">
                            <input type="checkbox" checked={toggles.showGateMarkers !== false} onChange={(e) => setToggle('showGateMarkers', e.target.checked)} data-testid="toggle-gate-markers" />
                            Gate &amp; Manip Pins
                          </label>
                          <label className="oss2-check">
                            <input type="checkbox" checked={toggles.showLabels} onChange={(e) => setToggle('showLabels', e.target.checked)} data-testid="toggle-labels" />
                            3D Labels
                          </label>
                          <label className="oss2-check">
                            <input type="checkbox" checked={toggles.showLens} onChange={(e) => setToggle('showLens', e.target.checked)} />
                            Lens Volumes
                          </label>
                          <label className="oss2-check">
                            <input type="checkbox" checked={toggles.showWireframes} onChange={(e) => setToggle('showWireframes', e.target.checked)} />
                            Wireframes
                          </label>
                          <label className="oss2-check">
                            <input
                              type="checkbox"
                              checked={toggles.xrayWalls !== false}
                              onChange={(e) => setToggle('xrayWalls', e.target.checked)}
                              data-testid="toggle-xray-walls"
                            />
                            X-Ray Walls
                          </label>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </aside>
            )}
          </div>
        ) : (
        <div className="oss2-live-grid">
          {/* LEFT PANEL: Stage -> Filtered Stars, Toggles, Global Config */}
          <aside className="oss2-panel left">
            {/* Step 1: Choose Stage -> Step 2: Choose Star in Stage */}
            {!selectedRun && stageCatalog.length > 0 && (
              <div className="oss2-card">
                <div className="oss2-card-head">
                  <span className="oss2-card-title">📍 1. Stage ({stageCatalog.length})</span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    {selectedAtlasFile === VENTURI_DEFAULT_ATLAS && selectedStage?.id !== VENTURI_DEFAULT_STAGE && (
                      <button
                        className="oss2-btn"
                        style={{ padding: '1px 6px', fontSize: 10.5 }}
                        onClick={() => handleSelectStage(VENTURI_DEFAULT_STAGE)}
                        title="Jump back to default THI 100c stage"
                      >
                        THI 100c
                      </button>
                    )}
                    <button
                      className="oss2-btn"
                      style={{ padding: '1px 6px', fontSize: 10.5 }}
                      onClick={() => setFitSeq((s) => s + 1)}
                    >
                      Fit
                    </button>
                  </div>
                </div>
                <select
                  className="oss2-select"
                  style={{ width: '100%', maxWidth: '100%' }}
                  value={selectedStage?.id || ''}
                  onChange={(e) => handleSelectStage(e.target.value)}
                  aria-label="Choose Atlas Stage"
                  data-testid="venturi-stage-select"
                >
                  {stageCatalog.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name} · {formatLevelArea(st.level, st.area)} ({formatStageBadge(st)})
                    </option>
                  ))}
                </select>
                <input
                  className="oss2-input"
                  type="search"
                  placeholder="Filter stages (e.g. THI, Lobby, BoB)…"
                  value={stageSearch}
                  onChange={(e) => setStageSearch(e.target.value)}
                  style={{ width: '100%' }}
                />
                {stageSearch.trim() && (
                  <div className="oss2-level-list" style={{ maxHeight: 140 }}>
                    {filteredStages.map((st) => (
                      <button
                        key={st.id}
                        className={`oss2-level-item${st.id === selectedStage?.id ? ' active' : ''}`}
                        onClick={() => handleSelectStage(st.id)}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {st.name}
                        </span>
                        <span className="oss2-level-meta">
                          <span className="oss2-muted">L{st.level}A{st.area}</span>
                          <b>{formatStageBadge(st)}</b>
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                <div className="oss2-subhead" style={{ marginTop: 4 }}>
                  ⭐ 2. {selectedStage?.starCount === 0 && selectedStage?.passCount > 0 ? 'Pass' : 'Star / Pass'} in {selectedStage?.name || 'Stage'} ({starsForStage.length})
                </div>
                <label className="oss2-check venturi-union-toggle">
                  <input
                    type="checkbox"
                    checked={Boolean(toggles.unionAll)}
                    onChange={(e) => setToggle('unionAll', e.target.checked)}
                    data-testid="toggle-union-all"
                  />
                  Union all routes &amp; lenses in map
                </label>
                {starsForStage.length > 0 ? (
                  <>
                    <select
                      className="oss2-select"
                      style={{ width: '100%', maxWidth: '100%' }}
                      value={selectedStar?.id || ''}
                      onChange={(e) => handleSelectStar(e.target.value)}
                      aria-label="Choose Star in Stage"
                      data-testid="venturi-star-select"
                    >
                      {starsForStage.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.title} · {s.duration}f{s.areas.length > 1 ? ` (${s.areas.length} areas)` : ''}
                        </option>
                      ))}
                    </select>
                    <div className="oss2-level-list" style={{ maxHeight: 160 }}>
                      {starsForStage.map((s) => (
                        <button
                          key={s.id}
                          className={`oss2-level-item${s.id === selectedStar?.id ? ' active' : ''}`}
                          onClick={() => handleSelectStar(s.id)}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {s.title}
                          </span>
                          <span className="oss2-level-meta">
                            <b>{s.duration}f</b>
                          </span>
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <span className="oss2-muted">No 120★ visit touches this Stage directly.</span>
                )}

                {selectedStar && (
                  <div className="oss2-pills">
                    <span className="oss2-pill level">
                      f{formatNum(selectedStar.start_frame)}–{formatNum(selectedStar.end_frame)}
                    </span>
                    <span className="oss2-pill star">{selectedStar.duration}f</span>
                    <span className="oss2-pill lens">{starLensMarkers.length} Lenses hit</span>
                    <span className="oss2-pill dim">
                      {starRouteSegments.length} seg{starRouteSegments.length === 1 ? '' : 's'} in L{levelArea?.level} A{levelArea?.area}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Archive Run Level/Area Selector (shown only when browsing an archived search run) */}
            {selectedRun && (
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
                          {opt.cells > 0 && <b style={{ color: '#e2e8f0' }}>{formatNum(opt.cells)}</b>}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Comprehensive Toggles Panel (Persisted across Back/Forward!) */}
            <div className="oss2-card">
              <div className="oss2-card-title">🎛️ Route, Lenses &amp; Geometry</div>

              <div className="oss2-subhead">Star Trajectory</div>
              <div className="oss2-toggle-grid">
                <label className="oss2-check">
                  <input
                    type="checkbox"
                    checked={toggles.showRoute !== false}
                    onChange={(e) => setToggle('showRoute', e.target.checked)}
                    data-testid="toggle-show-route"
                  />
                  Star Route
                </label>
                <label className="oss2-check">
                  <input
                    type="checkbox"
                    checked={toggles.timeColorRoute !== false}
                    onChange={(e) => setToggle('timeColorRoute', e.target.checked)}
                    data-testid="toggle-time-color"
                  />
                  Time Gradient
                </label>
                <label className="oss2-check">
                  <input
                    type="checkbox"
                    checked={toggles.showLensMarkers !== false}
                    onChange={(e) => setToggle('showLensMarkers', e.target.checked)}
                    data-testid="toggle-lens-markers"
                  />
                  Lens Beacons
                </label>
                <label className="oss2-check">
                  <input
                    type="checkbox"
                    checked={toggles.showGateMarkers !== false}
                    onChange={(e) => setToggle('showGateMarkers', e.target.checked)}
                    data-testid="toggle-gate-markers"
                  />
                  Gate &amp; Manip Pins
                </label>
                <label className="oss2-check">
                  <input
                    type="checkbox"
                    checked={toggles.showLabels}
                    onChange={(e) => setToggle('showLabels', e.target.checked)}
                    data-testid="toggle-labels"
                  />
                  3D Labels
                </label>
              </div>

              <div className="oss2-subhead">Lens Volumes</div>
              <div className="oss2-toggle-grid">
                <label className="oss2-check">
                  <input type="checkbox" checked={toggles.showLens} onChange={(e) => setToggle('showLens', e.target.checked)} />
                  <span className="oss2-swatch" style={{ background: '#34d399' }} /> Lenses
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

              {selectedRun && (
                <>
                  <div className="oss2-subhead">Archive Data</div>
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
                </>
              )}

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
              <div className="oss2-toggle-grid">
                <label className="oss2-check">
                  <input
                    type="checkbox"
                    checked={toggles.xrayWalls !== false}
                    onChange={(e) => setToggle('xrayWalls', e.target.checked)}
                    data-testid="toggle-xray-walls"
                  />
                  X-Ray Walls (TTC)
                </label>
                <label className="oss2-check">
                  <input
                    type="checkbox"
                    checked={toggles.levelWireframe}
                    onChange={(e) => setToggle('levelWireframe', e.target.checked)}
                  />
                  Level Wireframe
                </label>
              </div>
            </div>

            {/* Global Info Panel: Root Atlas Settings */}
            {globalCfg && (
              <div className="oss2-card">
                <div
                  className="oss2-card-head"
                  onClick={() => setOpenGlobal((g) => ({ ...g, root: !g.root }))}
                >
                  <span className="oss2-card-title">🧭 Venturi Atlas Config</span>
                  <span className="oss2-muted">{openGlobal.root ? '▾' : '▸'}</span>
                </div>
                {openGlobal.root && (
                  <>
                    <div style={{ fontWeight: 700, color: '#f8fafc' }}>
                      {globalCfg.name}{' '}
                      <span className="oss2-muted" style={{ fontWeight: 400 }}>
                        ({globalCfg.total_stages} stages · {globalCfg.total_lenses ?? globalCfg.total_facets} Lenses)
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

            {/* Stage Tracking Rules */}
            {globalCfg && stagesWithSpecialTracking.length > 0 && (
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
                        onClick={() => handleJumpLensFirstEntry(s.id)}
                      >
                        <div className="oss2-stage-track-top">
                          <span>{s.name}</span>
                          <span className="oss2-muted oss2-mono" style={{ fontSize: 10.5 }}>
                            L{s.level}{s.area != null ? ` A${s.area}` : ''}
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

            {/* Archive Run Telemetry */}
            {telemetry && (
              <div className="oss2-card">
                <div
                  className="oss2-card-head"
                  onClick={() => setOpenGlobal((g) => ({ ...g, telemetry: !g.telemetry }))}
                >
                  <span className="oss2-card-title">📊 Search Telemetry</span>
                  <span className="oss2-muted">{openGlobal.telemetry ? '▾' : '▸'}</span>
                </div>
                {openGlobal.telemetry && (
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
                  </div>
                )}
              </div>
            )}
          </aside>

          {/* CENTER: Three.js 3D Viewport + Docked Tabs directly underneath (Routes & Gates) */}
          <div className="venturi-center-col">
            <div className="venturi-center-map">
              <Oss2Map3D
                level={levelArea?.level ?? 13}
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
                selectedStar={selectedStar}
                starRouteSegments={starRouteSegments}
                unionRoutes={unionRoutes}
                starLensMarkers={displayedLensMarkers}
                activeSample={activeSample}
                onJumpLens={handleJumpLensFirstEntry}
                routeOverlay={routeOverlay}
                romWarning={romWarningBanner}
                romSeq={romSeq}
                gateMarkers={gateMarkers}
                onSelectGateMarker={handleFocusGatePoint}
              />
            </div>

            {!selectedRun && (
              <section
                className={`venturi-bottom-dock${bottomTab === 'gates' ? (gatesExpanded ? ' is-tall' : ' is-open') : ''}`}
                aria-label="3D Route Viewer bottom tabs"
              >
                <div className="venturi-dock-bar" role="tablist">
                  <button
                    role="tab"
                    aria-selected={bottomTab === 'closed'}
                    className={`venturi-dock-tab${bottomTab === 'closed' ? ' active' : ''}`}
                    data-testid="dock-tab-3d"
                    onClick={() => {
                      pendingPushRef.current = true;
                      setBottomTab('closed');
                    }}
                  >
                    🌐 3D Full Height
                  </button>
                  <button
                    role="tab"
                    aria-selected={bottomTab === 'gates'}
                    className={`venturi-dock-tab${bottomTab === 'gates' ? ' active' : ''}`}
                    data-testid="dock-tab-gates"
                    onClick={() => {
                      pendingPushRef.current = true;
                      setBottomTab((t) => (t === 'gates' ? 'closed' : 'gates'));
                    }}
                  >
                    🧭 Routes &amp; Gates (US / JP)
                    {routeGatesData?.jp?.summary && (
                      <span className="venturi-dock-badge">
                        {routeGatesData.jp.summary.rng_gates} RNG · {routeGatesData.jp.summary.gt_gates} GT · {routeGatesData.jp.summary.invariant_visits} Inv
                      </span>
                    )}
                  </button>
                  <div className="oss2-spacer" />
                  {gateMarkers && (
                    <span className="oss2-muted oss2-mono" style={{ fontSize: 10.5, whiteSpace: 'nowrap' }}>
                      In L{levelArea?.level}A{levelArea?.area}: 🔴{gateMarkers.rngCrits.length} · 🟠{gateMarkers.gtCrits.length} · 🟢{gateMarkers.manipSpots.length}
                    </span>
                  )}
                  {bottomTab === 'gates' && (
                    <button
                      className="oss2-btn"
                      style={{ padding: '2px 7px', fontSize: 10.5 }}
                      onClick={() => setGatesExpanded((v) => !v)}
                      title={gatesExpanded ? 'Restore split height' : 'Expand Routes & Gates drawer'}
                    >
                      {gatesExpanded ? '▾ Half' : '▴ Tall'}
                    </button>
                  )}
                </div>

                {bottomTab === 'gates' && (
                  <div className="venturi-dock-body">
                    <RouteGatesPanel
                      data={routeGatesData}
                      loading={routeGatesLoading}
                      error={routeGatesErr}
                      romMode={gatesRomMode}
                      onRomModeChange={setGatesRomMode}
                      activeStarId={selectedStar?.id}
                      activeLevel={levelArea?.level ?? null}
                      onSelectVisit={handleSelectGateVisit}
                      onFocusPoint={handleFocusGatePoint}
                      onWatchReplay={handleWatchGateVisit}
                    />
                  </div>
                )}
              </section>
            )}
          </div>

          {/* RIGHT PANEL: Lens Inspector + Lenses Hit in Star + Lenses in Area */}
          <aside className="oss2-panel right">
            {selectedRun && (
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  className={`oss2-btn${inspectorTab === 'volume' ? ' active' : ''}`}
                  style={{ flex: 1 }}
                  onClick={() => setInspectorTab('volume')}
                >
                  🔮 Lens Inspector
                </button>
                <button
                  className={`oss2-btn${inspectorTab === 'cell' ? ' active' : ''}`}
                  style={{ flex: 1 }}
                  onClick={() => setInspectorTab('cell')}
                >
                  📍 Cell Inspector
                </button>
              </div>
            )}

            {inspectorTab === 'volume' || !selectedRun ? (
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
                        <button className="oss2-btn" onClick={() => focusFacet(selectedFacet)} title="Focus camera on Lens">
                          🎯 Focus
                        </button>
                        <button className="oss2-btn" onClick={() => handleSelectPage('explorer')} title="View in Atlas Graph">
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
                    {selectedFacet.doc && (
                      <p className="oss2-muted" style={{ margin: '2px 0', fontSize: 11, lineHeight: 1.4 }}>
                        {selectedFacet.doc}
                      </p>
                    )}

                    {selectedFacetFirstEntry && (
                      <button
                        className="oss2-btn primary"
                        style={{ width: '100%', padding: '6px 9px', marginTop: 4 }}
                        onClick={() => handleJumpLensFirstEntry(selectedFacet.id)}
                        data-testid="venturi-inspector-jump"
                      >
                        ⏭ Skip to First Entry · f{formatNum(selectedFacetFirstEntry.frame)} ({formatClock(selectedFacetFirstEntry.frame)})
                      </button>
                    )}

                    <div className="oss2-pills">
                      {gatePillsForNode(selectedFacet).map((p, i) => (
                        <span key={i} className={`oss2-pill ${p.tone}`}>{p.text}</span>
                      ))}
                    </div>
                  </div>

                  <FacetReplayButtons node={selectedFacet} run={selectedRun} onPlayReplay={handlePlayReplay} />

                  {selectedFacetFirstEntry && (
                    <div className="oss2-card">
                      <div className="oss2-card-title">First-Entry Telemetry (120★ Master)</div>
                      <div className="oss2-stat-grid">
                        <div className="oss2-stat-box">
                          <div className="oss2-stat-label">First Entry</div>
                          <div className="oss2-stat-value" style={{ color: '#fde047' }}>
                            f{formatNum(selectedFacetFirstEntry.frame)}
                          </div>
                          <div className="oss2-stat-sub">{formatClock(selectedFacetFirstEntry.frame)}</div>
                        </div>
                        <div className="oss2-stat-box">
                          <div className="oss2-stat-label">Active Frames</div>
                          <div className="oss2-stat-value" style={{ color: '#34d399' }}>
                            {formatNum(selectedFacetFirstEntry.framesActive)}f
                          </div>
                          <div className="oss2-stat-sub">
                            L{selectedFacetFirstEntry.level} A{selectedFacetFirstEntry.area}
                          </div>
                        </div>
                      </div>
                      <div className="oss2-muted oss2-mono" style={{ fontSize: 11 }}>
                        Entry Pos: [{selectedFacetFirstEntry.pos.join(', ')}]
                      </div>
                    </div>
                  )}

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
                  <div className="oss2-card-title">🔮 Lens Inspector</div>
                  <p className="oss2-muted" style={{ margin: 0, lineHeight: 1.45 }}>
                    Click any Lens below — or any glowing beacon on the 3D route — to skip directly to its exact first-entry frame in the 120★ JP master and inspect its parameters.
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
                      >
                        <span>▶ Replay to Cell</span>
                        <span className="oss2-mono" style={{ fontSize: 10.5 }}>
                          f{selectedCell.frames}
                        </span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="oss2-card">
                  <div className="oss2-card-title">Decoded BucketKey ({decodedCellKey.length})</div>
                  <table className="oss2-kv-table">
                    <tbody>
                      {decodedCellKey.map((row, idx) => (
                        <tr key={idx} style={{ cursor: 'pointer' }} onClick={() => handleSelectFacet(row.oid)}>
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
                  Click any Atlas cell point in the 3D viewport to inspect its decoded BucketKey.
                </p>
              </div>
            )}

            {/* Lenses Hit in Currently Selected Star/Pass (or All Unioned Lenses in Map) */}
            {!selectedRun && (selectedStar || toggles.unionAll) && displayedLensMarkers.length > 0 && (
              <div className="oss2-card" data-testid="venturi-star-lenses">
                <div className="oss2-card-title">
                  {toggles.unionAll
                    ? `🌈 All Lenses in ${selectedStage?.name || `L${levelArea?.level} A${levelArea?.area}`} (${displayedLensMarkers.length})`
                    : `⚡ Lenses Hit in ${selectedStar.id} (${displayedLensMarkers.length})`}
                </div>
                <div className="oss2-facet-list" style={{ maxHeight: 230 }}>
                  {displayedLensMarkers.map((mk) => {
                    const isSel = mk.id === selectedFacetId;
                    const color = kindColor(mk.kind);
                    return (
                      <div
                        key={`${mk.id}-${mk.frame}`}
                        className={`oss2-facet-row${isSel ? ' selected' : ''}`}
                        data-testid={`lens-jump-${mk.name}`}
                        onClick={() => handleJumpLensFirstEntry(mk.id)}
                        title={`Skip to first entry of ${mk.name} at f${mk.frame} (L${mk.level} A${mk.area})`}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <span className="oss2-swatch" style={{ background: color }} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: mk.kind === 'Stage' ? 700 : 500 }}>
                            {mk.name}
                          </span>
                        </div>
                        <span className="oss2-level-meta">
                          <span className="oss2-muted" style={{ fontSize: 10 }}>L{mk.level}A{mk.area}</span>
                          <span className="venturi-jump-pill in-star">⏭ f{formatNum(mk.frame)}</span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* All Lenses in Current Level/Area */}
            <div className="oss2-card">
              <div className="oss2-card-title">
                🧩 Lenses in {formatLevelArea(levelArea?.level, levelArea?.area)} ({facetsInLevel.length})
              </div>
              <div className="oss2-facet-list">
                {facetsInLevel.length === 0 ? (
                  <span className="oss2-muted">No Stage/Lens volumes defined for this level/area.</span>
                ) : (
                  facetsInLevel.map((f) => {
                    const isSel = f.id === selectedFacetId;
                    const color = kindColor(f.kind);
                    const firstEntry = getLensFirstEntry(venturiData, f.id, selectedStar?.id);
                    const rep = f.stats?.replays;
                    return (
                      <div
                        key={f.id}
                        className={`oss2-facet-row${isSel ? ' selected' : ''}`}
                        onClick={() => handleJumpLensFirstEntry(f.id)}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <span className="oss2-swatch" style={{ background: color }} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: f.kind === 'Stage' ? 700 : 500 }}>
                            {f.name}
                          </span>
                        </div>
                        <span className="oss2-level-meta">
                          <span style={{ color, fontSize: 10 }}>{f.kind}</span>
                          {firstEntry ? (
                            <button
                              className={`venturi-jump-pill${firstEntry.inSelectedStar ? ' in-star' : ''}`}
                              title={`Skip to first entry of ${f.name} at f${firstEntry.frame}`}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                handleJumpLensFirstEntry(f.id);
                              }}
                            >
                              ⏭ f{formatNum(firstEntry.frame)}
                            </button>
                          ) : (
                            <span className="oss2-muted" style={{ fontSize: 10 }}>—</span>
                          )}
                          {selectedRun && rep?.enter_cell && (
                            <button
                              className="oss2-replay-mini"
                              title={`Replay entering ${f.name} (f${rep.enter_cell.frames})`}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                handlePlayReplay(rep.enter_cell, `${f.name} · Entering (f${rep.enter_cell.frames})`);
                              }}
                            >
                              ▶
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
        )
      ) : (
        /* PAGE 2: FULL ATLAS GRAPH */
        <Oss2AtlasExplorer
          atlasRoot={atlasPayload?.atlas}
          run={selectedRun}
          selectedFacetId={selectedFacetId}
          onSelectFacet={handleSelectFacet}
          onJumpTo3D={handleJumpTo3D}
          onPlayReplay={handlePlayReplay}
          globalConfig={globalCfg}
          venturiData={venturiData}
          selectedStarId={selectedStar?.id}
          onJumpLensFirstEntry={handleJumpLensFirstEntry}
        />
      )}

      {romModalOpen && (
        <div
          className="rom-dialog-backdrop"
          data-testid="venturi-rom-modal"
          onClick={(e) => e.target === e.currentTarget && !romModalBusy && setRomModalOpen(false)}
        >
          <div className="card rom-dialog" role="dialog" aria-label="Add a Super Mario 64 ROM">
            <h2>Add Super Mario 64 ROM</h2>
            <p className="small">
              Stored locally in your browser (IndexedDB) — never uploaded. Drop a <b>US .z64</b> ROM to render 3D level geometry, and/or a <b>JP .z64</b> ROM for live 120★ WASM replay.
            </p>
            <div className="oss2-pills" style={{ marginBottom: 10 }}>
              <span className={`oss2-pill ${storedRoms?.includes('us') ? 'bool-on' : 'dim'}`}>
                US (3D Level Geometry): {storedRoms?.includes('us') ? 'Loaded ✓' : 'Not loaded'}
              </span>
              <span className={`oss2-pill ${storedRoms?.includes('jp') ? 'bool-on' : 'dim'}`}>
                JP (120★ Live Replay): {storedRoms?.includes('jp') ? 'Loaded ✓' : 'Not loaded'}
              </span>
            </div>
            <DropZone
              accept=".z64"
              onFile={handleRomFileUpload}
              label={romModalBusy ? 'Checking & storing ROM…' : 'Drop a US or JP .z64 ROM here or click to choose'}
            />
            {romModalError && <p className="error">{romModalError}</p>}
            <p className="muted small rom-hashes">
              {['us', 'jp'].map((v) => (
                <span key={v}>
                  {VERSION_NAME[v]}: SHA-1 <span className="mono">{ROM_SHA1[v]}</span>
                </span>
              ))}
            </p>
            <div className="row end">
              <button className="oss2-btn" onClick={() => setRomModalOpen(false)} disabled={romModalBusy}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
