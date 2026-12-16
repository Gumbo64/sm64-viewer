import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RomDialog } from '../components/RomGate';
import ModeSwitch from '../components/ModeSwitch';
import { RomContext } from '../lib/romContext';
import { VERSION_LABEL, VERSION_NAME, addRom, storedVersions } from '../lib/roms';
import DualPlayer from './DualPlayer';
import { LagSparkline, ViVisitBar, ViVisitTable } from './ViCompare';
import {
  DEFAULT_SORT_DIR,
  DEFAULT_VI_SORT_DIR,
  buildAutoplayQueue,
  buildPresets,
  decodeLagMap,
  effectiveMetric,
  effectiveSync,
  fetchRunsManifest,
  findPair,
  fmtSec,
  fmtVis,
  flipDeltaPayload,
  getRun,
  normalizeRunPair,
  resolveStarKeyParam,
  resolveVisitParam,
  saveDeltaScroll,
  sortVisits,
  takeDeltaScroll,
} from './deltaState';
import './delta.css';

const BASE = import.meta.env.BASE_URL.replace(/\/?$/, '/');

function fmtTime(frames) {
  if (frames == null) return '—';
  const totalSec = frames / 30;
  const mins = Math.floor(totalSec / 60);
  const secs = (totalSec % 60).toFixed(1).padStart(4, '0');
  return `${mins}:${secs}`;
}

function fmtViTime(vis) {
  if (vis == null) return '—';
  const totalSec = vis / 60;
  const mins = Math.floor(totalSec / 60);
  return `${mins}:${(totalSec % 60).toFixed(2).padStart(5, '0')}`;
}

function fmtSigned(n) {
  if (n == null) return '—';
  return n > 0 ? `+${n}f` : `${n}f`;
}

const visitEnd = (side) => side.actionable_frame ?? side.star_frame;

function useAutoplay(data, metric, initial) {
  const queue = useMemo(() => buildAutoplayQueue(data, metric), [data, metric]);
  const [playback, setPlayback] = useState(initial ? { index: 0 } : null);
  const [restartId, setRestartId] = useState(0);
  const stop = useCallback(() => setPlayback(null), []);
  const item = playback && queue[playback.index];

  useEffect(() => {
    if (data && !queue.length) stop();
  }, [data, queue, stop]);

  // A hold belongs to one clip. Navigation, pausing or leaving Compare cancels its timer.
  useEffect(() => {
    if (!playback?.deadline) return;
    const remaining = playback.deadline - performance.now();
    const timer = setTimeout(() => {
      const left = Math.max(0, playback.deadline - performance.now());
      setPlayback((current) => {
        if (current !== playback) return current;
        return left > 0 ? { ...current, remaining: left } : { index: current.index + 1 };
      });
    }, remaining > 1000 ? remaining - 1000 : remaining);
    return () => clearTimeout(timer);
  }, [playback]);

  const play = (index) => setPlayback({ index });
  const restart = () => {
    setRestartId((value) => value + 1);
    play(0);
  };
  const finish = () => {
    const deadline = performance.now() + 2000;
    setPlayback((current) => {
      if (current !== playback) return current;
      return current.index === queue.length - 1 ? { ...current, complete: true } : { ...current, remaining: 2000, deadline };
    });
  };
  if (!item) return { queue, stop, restart, requested: Boolean(playback) };

  const vi = metric === 'vi';
  const { star, visit } = item;
  const framesTotal = fmtSigned(data.summary.grand_star_delta);
  const viTotal = `${fmtVis(data.vi_summary?.delta_vis)} VIs`;
  const hud = {
    restartId,
    index: playback.index + 1,
    total: queue.length,
    title: vi ? `${visit.visit} ${visit.course} — ${visit.star_keys.join(' · ')}` : `#${star.index} ${star.key} — ${star.star_label}`,
    rowDeltaLabel: vi ? `${fmtVis(item.rowDeltaVis)} VIs` : fmtSigned(item.rowDelta),
    deltaClass: deltaClass(vi ? item.rowDeltaVis : item.rowDelta),
    breakdown: vi ? `${fmtSigned(item.rowDeltaFrames)} · lag ${fmtVis(visit.d_lag_vis)} VIs` : item.breakdown.split(' = ')[0],
    cumBeforeLabel: vi ? `${fmtVis(item.cumVisBefore)} VIs` : fmtSigned(item.cumBefore),
    cumAfterLabel: vi ? `${fmtVis(item.cumVisAfter)} VIs` : fmtSigned(item.cumAfter),
    totalLabel: vi ? viTotal : framesTotal,
    summary: data.vi_summary ? `${framesTotal} (${viTotal})` : framesTotal,
    countdownSec: Math.ceil((playback.remaining || 0) / 1000),
    paused: !playback.deadline,
    onToggleHold: () => {
      const now = performance.now();
      setPlayback(playback.deadline
        ? { ...playback, deadline: null, remaining: Math.max(1, playback.deadline - now) }
        : { ...playback, deadline: now + playback.remaining });
    },
    onSeek: () => play(playback.index),
    onPrev: () => play(playback.index - 1),
    onNext: () => play(playback.index + 1),
    onStop: stop,
    isComplete: playback.complete,
    onRestart: restart,
  };
  return { queue, item, hud, stop, restart, finish, requested: true };
}

function visitTooltip(star) {
  const start = star.jp.load_frame == null ? 'Previous segment end' : 'Spawn';
  const grab = fmtSigned(star.delta.gp_star);
  if (!star.jp.exits_course) return `${start} → star grab · Star grab Δ ${grab}`;
  return `${start} → castle actionable (includes star exit / death-exit savings) · Star grab Δ ${grab} · Exit Δ ${fmtSigned(star.delta.exit)}`;
}

function deltaClass(n) {
  if (n == null || n === 0) return 'pos-tie';
  return n < 0 ? 'pos-fast' : 'pos-slow';
}

const fmtN = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));

function summarizeDivergence(div) {
  if (!div) return [];
  const tags = [];
  const dialogDelta = div.time_stop_a - div.time_stop_b;
  for (const ev of div.events || []) {
    if (ev.kind === 'selector_pad') {
      tags.push({ kind: 'selector_pad', text: ev.label.replace('Act selector ', 'Sel '), title: ev.detail });
    } else if (ev.kind === 'first_input_div' && /Pause skipped/i.test(ev.label)) {
      tags.push({ kind: 'dialog_tax', text: ev.label, title: ev.detail });
    }
  }
  // Shifted freezes can produce two opposing timeline events with no net cost.
  if (dialogDelta) {
    tags.push({
      kind: 'dialog_tax',
      text: `Dialog ${fmtSigned(dialogDelta)}`,
      title: `Frozen during dialog or time-stop for ${div.time_stop_a}f on the left and ${div.time_stop_b}f on the right`,
    });
  }
  if (div.max_pos_dist > 50) {
    tags.push({
      kind: 'peak_pos_div',
      text: `Peak ${Math.round(div.max_pos_dist).toLocaleString('en-US')}u`,
      title: `Max 3D Mario separation ${div.max_pos_dist.toFixed(1)}u (${div.diverged_frames}f diverged)`,
    });
  }
  return tags.slice(0, 3);
}

function SortTh({ label, colKey, sortBy, sortDir, onSort, num = false, title }) {
  const active = sortBy === colKey;
  const ariaSort = active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none';
  const arrow = active ? (sortDir === 'asc' ? '▲' : '▼') : '↕';
  return (
    <th className={`sortable${num ? ' num' : ''}`} aria-sort={ariaSort}>
      <button
        type="button"
        className={`th-sort-btn${active ? ' active' : ''}`}
        onClick={() => onSort(colKey)}
        title={title || `Sort by ${label}`}
        data-testid={`sort-col-${colKey}`}
      >
        <span>{label}</span>
        <span className="sort-arrow" aria-hidden="true">
          {arrow}
        </span>
      </button>
    </th>
  );
}

/**
 * Compare mode — Universal Side-by-Side viewer (?compare=<left>,<right>&metric=frames|vi).
 *
 * Every run, preset pill, default star and default visit comes from public/replays/runs_manifest.json
 * (written by `venturi_cli.py publish`). Two metrics:
 *   - frames: per-star input-frame deltas + dual WASM lockstep playback aligned by input frame;
 *   - vi:     per-visit deterministic real-N64 VI deltas + VI-paced real-time sync.
 */
export default function DeltaView({ initialState = {}, onStateChange, onOpenSolo, onBack }) {
  const [manifest, setManifest] = useState(null);
  const [leftRunId, setLeftRunId] = useState(initialState.left || '');
  const [rightRunId, setRightRunId] = useState(initialState.right || '');
  const [metric, setMetric] = useState(effectiveMetric(initialState));
  const [syncPref, setSyncPref] = useState(initialState.sync || '');

  const [data, setData] = useState(null);
  const [pairMeta, setPairMeta] = useState(null);
  const [loadingPair, setLoadingPair] = useState(false);
  const [error, setError] = useState(null);
  const [stored, setStored] = useState(null);
  const [romRevision, setRomRevision] = useState(0);
  const [askRom, setAskRom] = useState(null);

  const datasetCacheRef = useRef({});
  const lagCacheRef = useRef({});
  const restoredScrollRef = useRef(false);

  const [query, setQuery] = useState(initialState.query || '');
  const [sortBy, setSortBy] = useState(initialState.sortBy || 'index');
  const [sortDir, setSortDir] = useState(initialState.sortDir || DEFAULT_SORT_DIR[initialState.sortBy || 'index'] || 'asc');
  const [viSortBy, setViSortBy] = useState(initialState.viSortBy || 'abs');
  const [viSortDir, setViSortDir] = useState(initialState.viSortDir || DEFAULT_VI_SORT_DIR[initialState.viSortBy || 'abs']);
  const [changedOnly, setChangedOnly] = useState(Boolean(initialState.changedOnly));
  const [poolOpen, setPoolOpen] = useState(initialState.poolOpen !== false);
  const [visitKey, setVisitKey] = useState(initialState.visitKey || '');

  const { queue, item, hud, stop, restart, finish, requested } = useAutoplay(data, metric, initialState.autoplay);
  const [dualState, setDualState] = useState(() =>
    initialState.starKey && !initialState.autoplay
      ? { starKey: initialState.starKey, pair: initialState.pair || 'jp-us', unmergedId: initialState.unmergedId || null }
      : null,
  );
  const [dualSpeed, setDualSpeed] = useState(initialState.speed || 1);
  const [lags, setLags] = useState({ left: null, right: null });
  const dualAnchorRef = useRef(null);
  const pageRef = useRef(null);

  const syncMode = effectiveSync({ metric, sync: syncPref });

  // ---- manifest ----
  useEffect(() => {
    fetchRunsManifest(BASE).then(
      (m) => {
        setManifest(m);
        const norm = normalizeRunPair(m, initialState.left, initialState.right);
        setLeftRunId(norm.left);
        setRightRunId(norm.right);
      },
      (e) => setError(`${e?.message ?? e} — run \`python3 tools/venturi_cli.py publish\` in sm64-AI-binds/venturi.`),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const presets = useMemo(() => buildPresets(manifest), [manifest]);
  const leftMeta = getRun(manifest, leftRunId);
  const rightMeta = getRun(manifest, rightRunId);

  const currentDeltaState = useMemo(
    () => ({
      left: leftRunId,
      right: rightRunId,
      metric,
      autoplay: requested,
      sync: syncPref,
      query,
      sortBy,
      sortDir,
      viSortBy,
      viSortDir,
      changedOnly,
      poolOpen,
      visitKey: item?.visit?.visit || visitKey,
      starKey: item?.starKey || dualState?.starKey || '',
      pair: dualState?.pair || 'jp-us',
      unmergedId: dualState?.unmergedId || '',
      speed: dualSpeed,
    }),
    [leftRunId, rightRunId, metric, requested, item, syncPref, query, sortBy, sortDir, viSortBy, viSortDir, changedOnly, poolOpen, visitKey, dualState, dualSpeed],
  );

  const onStateChangeRef = useRef(onStateChange);
  onStateChangeRef.current = onStateChange;
  useEffect(() => {
    if (manifest) onStateChangeRef.current?.(currentDeltaState);
  }, [currentDeltaState, manifest]);

  const handleOpenSolo = useCallback(
    (opts) => {
      saveDeltaScroll(window.scrollY);
      onOpenSolo({ ...opts, deltaState: { ...currentDeltaState, autoplay: false } });
    },
    [onOpenSolo, currentDeltaState],
  );

  const handleDualOptionsChange = useCallback(({ pair, unmergedId, speed }) => {
    setDualState((prev) => {
      if (!prev) return prev;
      const nextUnm = unmergedId || null;
      if (prev.pair === pair && prev.unmergedId === nextUnm) return prev;
      return { ...prev, pair, unmergedId: nextUnm };
    });
    if (speed != null) setDualSpeed((prev) => (prev === speed ? prev : speed));
  }, []);

  const handleSort = useCallback(
    (colKey) => {
      if (sortBy === colKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
      else {
        setSortBy(colKey);
        setSortDir(DEFAULT_SORT_DIR[colKey] || 'asc');
      }
    },
    [sortBy],
  );

  const handleViSort = useCallback(
    (colKey) => {
      if (viSortBy === colKey) setViSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
      else {
        setViSortBy(colKey);
        setViSortDir(DEFAULT_VI_SORT_DIR[colKey] || 'asc');
      }
    },
    [viSortBy],
  );

  const selectRunPair = useCallback(
    (nextLeft, nextRight, nextMetric) => {
      if (!manifest) return;
      stop();
      const norm = normalizeRunPair(manifest, nextLeft, nextRight);
      setLeftRunId(norm.left);
      setRightRunId(norm.right);
      if (nextMetric) setMetric(nextMetric);
      setVisitKey('');
      setDualState((prev) => (prev ? { ...prev, pair: 'jp-us', unmergedId: null } : null));
    },
    [manifest, stop],
  );

  const changeMetric = (next) => {
    if (metric !== next) stop();
    setMetric(next);
  };

  const handleLeftSelect = (v) => (v === rightRunId ? selectRunPair(v, leftRunId) : selectRunPair(v, rightRunId));
  const handleRightSelect = (v) => (v === leftRunId ? selectRunPair(rightRunId, v) : selectRunPair(leftRunId, v));
  const handleSwapRuns = () => selectRunPair(rightRunId, leftRunId);

  useEffect(() => {
    storedVersions().then(setStored, () => setStored([]));
  }, []);

  const addRomFile = useCallback(async (file) => {
    const version = await addRom(await file.arrayBuffer());
    setStored(await storedVersions());
    setRomRevision((r) => r + 1);
    return version;
  }, []);
  const romCtxValue = useMemo(() => ({ stored: stored || [], add: addRomFile }), [stored, addRomFile]);

  // ---- pair dataset (cached, lossless Left<->Right flip) ----
  useEffect(() => {
    if (!manifest || !leftRunId || !rightRunId) return undefined;
    let cancelled = false;
    const found = findPair(manifest, leftRunId, rightRunId);
    if (!found) {
      setData(null);
      setPairMeta(null);
      setError(`No precomputed delta for ${leftRunId} vs ${rightRunId}. Re-run \`venturi_cli.py publish\`.`);
      return undefined;
    }
    const { file, swapped, pair } = found;

    const applyPayload = (rawJson) => {
      if (cancelled) return;
      const viewData = swapped ? flipDeltaPayload(rawJson) : rawJson;
      setData(viewData);
      setPairMeta(pair);
      setError(null);
      setLoadingPair(false);
      setDualState((prev) => {
        if (!prev?.starKey) return null;
        const resolved = resolveStarKeyParam(prev.starKey, viewData.stars);
        if (!resolved) return null;
        return resolved === prev.starKey ? prev : { ...prev, starKey: resolved };
      });
      setVisitKey((prev) => resolveVisitParam(prev, viewData.visits_vi) || '');
      if (!restoredScrollRef.current) {
        restoredScrollRef.current = true;
        const savedScroll = takeDeltaScroll();
        if (savedScroll != null) requestAnimationFrame(() => window.scrollTo(0, savedScroll));
      }
    };

    if (datasetCacheRef.current[file]) {
      applyPayload(datasetCacheRef.current[file]);
      return () => {
        cancelled = true;
      };
    }
    setLoadingPair(true);
    fetch(`${BASE}${file}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status} loading ${file}`);
        return r.json();
      })
      .then((json) => {
        datasetCacheRef.current[file] = json;
        applyPayload(json);
      })
      .catch((e) => {
        if (!cancelled) {
          setLoadingPair(false);
          setError(String(e?.message ?? e));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [manifest, leftRunId, rightRunId]);

  const leftRun = data?.left_run || null;
  const rightRun = data?.right_run || null;
  const leftShort = leftMeta?.short || leftRun?.short || 'Left';
  const rightShort = rightMeta?.short || rightRun?.short || 'Right';
  const isSameRom = Boolean(leftMeta && rightMeta && leftMeta.rom === rightMeta.rom);
  const requiredVersions = useMemo(() => [...new Set([leftMeta?.rom, rightMeta?.rom].filter(Boolean))], [leftMeta, rightMeta]);
  const missingRom = item && stored && requiredVersions.find((v) => !stored.includes(v));

  const unmergedById = useMemo(() => {
    const m = {};
    for (const u of data?.unmerged || []) m[u.id] = u;
    return m;
  }, [data]);

  const starByKey = useMemo(() => {
    const m = {};
    for (const s of data?.stars || []) m[s.key] = s;
    return m;
  }, [data]);

  const openDual = useCallback((starKey, pair = 'jp-us', unmergedId = null) => {
    if (!starKey) return;
    stop();
    setDualState({ starKey, pair, unmergedId });
    requestAnimationFrame(() => dualAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }, [stop]);

  // ---- VI lag maps for VI-paced sync (only fetched once the dual player is open) ----
  const activeDualStar = starByKey[item?.starKey || dualState?.starKey];
  const needLags = Boolean(activeDualStar || metric === 'vi');
  useEffect(() => {
    if (!needLags || !leftMeta || !rightMeta) return undefined;
    let cancelled = false;
    const load = (run) => {
      if (!run?.vi_json) return Promise.resolve(null);
      if (!lagCacheRef.current[run.vi_json]) {
        lagCacheRef.current[run.vi_json] = fetch(`${BASE}${run.vi_json}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((doc) => (doc ? decodeLagMap(doc) : null))
          .catch(() => null);
      }
      return lagCacheRef.current[run.vi_json];
    };
    Promise.all([load(leftMeta), load(rightMeta)]).then(([l, r]) => {
      if (!cancelled) setLags({ left: l, right: r, leftMeta, rightMeta });
    });
    return () => {
      cancelled = true;
    };
  }, [needLags, leftMeta, rightMeta]);

  // Temporarily reveal all rows, preserving the user's filters for when they stop.
  const tableQuery = item ? '' : query;
  const onlyChanged = !item && changedOnly;

  // ---- frames metric ----
  const filteredStars = useMemo(() => {
    if (!data?.stars) return [];
    const q = tableQuery.trim().toLowerCase();
    let list = data.stars;
    if (q) {
      list = list.filter((s) =>
        `${s.index} ${s.key} ${s.course} ${s.course_name} ${s.star_label} ${s.delta?.version_note || ''}`.toLowerCase().includes(q),
      );
    }
    const bestUnmSave = (s) => {
      let best = Infinity;
      for (const id of s.unmerged_ids || []) {
        const u = unmergedById[id];
        if (u && u.save_frames < best) best = u.save_frames;
      }
      return best === Infinity ? null : best;
    };
    const dir = sortDir === 'asc' ? 1 : -1;
    const keyFns = {
      index: (s) => s.index,
      jp: (s) => visitEnd(s.jp),
      us: (s) => visitEnd(s.us),
      gp: (s) => s.delta.gp ?? 0,
      no_dialog: (s) => s.delta.no_dialog ?? s.delta.gp ?? 0,
      version: (s) => s.delta.version ?? 0,
      optimised: (s) => s.delta.optimised ?? s.delta.gp ?? 0,
      peak: (s) => s.divergence?.max_pos_dist ?? 0,
    };
    return [...list].sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'course') cmp = `${a.course} ${a.star_label}`.localeCompare(`${b.course} ${b.star_label}`);
      else if (sortBy === 'unmerged') {
        const ua = bestUnmSave(a);
        const ub = bestUnmSave(b);
        if (ua == null && ub == null) return a.index - b.index;
        if (ua == null) return 1;
        if (ub == null) return -1;
        cmp = ua - ub;
      } else cmp = (keyFns[sortBy] || keyFns.index)(a) - (keyFns[sortBy] || keyFns.index)(b);
      return cmp !== 0 ? cmp * dir : a.index - b.index;
    });
  }, [data, tableQuery, sortBy, sortDir, unmergedById]);

  const defaultStarKey = data?.default_star || pairMeta?.default_star || data?.stars?.[0]?.key || '';
  const featuredStar = starByKey[defaultStarKey] || data?.stars?.[0] || null;
  const hasUnmerged = Boolean(data?.unmerged?.length);

  // ---- vi metric ----
  const visits = useMemo(() => data?.visits_vi || [], [data]);
  const hasVi = visits.length > 0;
  const viRows = useMemo(
    () => sortVisits(visits, { sortBy: viSortBy, sortDir: viSortDir, query: tableQuery, changedOnly: onlyChanged }),
    [visits, viSortBy, viSortDir, tableQuery, onlyChanged],
  );
  const selectedVisitId = item?.visit?.visit || visitKey || data?.default_vi_visit || pairMeta?.default_vi_visit || '';
  const selectedVisit = visits.find((v) => v.visit === selectedVisitId) || null;
  const selectVisit = useCallback((v) => {
    stop();
    setVisitKey(v.visit);
  }, [stop]);
  const watchVisit = useCallback(
    (v) => {
      selectVisit(v);
      if (v.primary_star_key) {
        setSyncPref('');
        openDual(v.primary_star_key, 'jp-us', null);
      }
    },
    [openDual, selectVisit],
  );
  const vs = data?.vi_summary;
  const grandDelta = data?.summary?.grand_star_delta;
  const lagsReady = lags.leftMeta === leftMeta && lags.rightMeta === rightMeta;
  const needViClock = item && metric === 'vi' && (!lagsReady || !lags.left || !lags.right);
  const showingClip = item && stored && !missingRom && !needViClock;

  useEffect(() => {
    if (!showingClip) return;
    const page = pageRef.current;
    const header = page.querySelector('.delta-topbar');
    const alignStage = () => {
      const offset = getComputedStyle(header).position === 'sticky' ? header.offsetHeight : 0;
      window.scrollBy(0, dualAnchorRef.current.getBoundingClientRect().top - offset - 8);
      // Scroll the table independently so the stage stays in view.
      const row = page.querySelector('.stars-section .row-selected');
      const wrap = row?.closest('.delta-table-wrap');
      if (wrap) {
        const inset = wrap.querySelector('thead').offsetHeight;
        wrap.scrollTop += row.getBoundingClientRect().top - wrap.getBoundingClientRect().top - inset - 2;
      }
    };
    alignStage();
    window.addEventListener('resize', alignStage);
    return () => window.removeEventListener('resize', alignStage);
  }, [item, showingClip, hud?.restartId, filteredStars, viRows]);

  return (
    <RomContext.Provider value={romCtxValue}>
      <div ref={pageRef} className={`delta-page${showingClip ? ' showcasing' : ''}`}>
        <header className="delta-topbar">
          <ModeSwitch mode="compare" onWatch={onBack} />
          <div className="delta-topbar-title">
            <h1>Compare</h1>
            <span className="small muted">
              {leftMeta && rightMeta
                ? `${leftShort} vs ${rightShort} · ${metric === 'vi' ? 'VI Estimate' : 'Input Frames'} · ${isSameRom ? 'Same ROM' : 'Cross-ROM'}`
                : 'Universal side-by-side: any 2 published runs'}
            </span>
          </div>
          <span className="spacer" />
          <div className="delta-rom-pills" data-testid="delta-rom-pills">
            {requiredVersions.map((v) =>
              stored?.includes(v) ? (
                <span key={v} className={`rom-pill ok ver-${v}`} title={`${VERSION_NAME[v]} stored`}>
                  {VERSION_LABEL[v]} ✓
                </span>
              ) : (
                <button key={v} className="mini-btn" onClick={() => setAskRom(v)} title={`Add ${VERSION_NAME[v]} ROM`}>
                  + {VERSION_LABEL[v]} ROM
                </button>
              ),
            )}
          </div>
          {leftMeta && rightMeta && (
            <div className="delta-quick-solo">
              {[leftMeta, rightMeta].map((r) => (
                <button
                  key={r.id}
                  className="mini-btn"
                  onClick={() => handleOpenSolo({ file: r.file, version: r.rom, start: 0, title: r.label, runId: r.id })}
                  title={`Watch ${r.label} solo`}
                  disabled={!r.file}
                >
                  ▶ {r.short}
                </button>
              ))}
            </div>
          )}
        </header>

        <main className="delta-main">
          <section className="compare-bar" aria-label="Compare runs" data-testid="compare-runs-bar">
            <div className="compare-presets" role="group" aria-label="Comparison presets">
              <span className="compare-label">Compare:</span>
              {presets.map((p) => {
                const active = leftRunId === p.left && rightRunId === p.right && metric === p.metric;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`preset-pill${active ? ' active' : ''}${p.highlight ? ' preset-wr' : ''}`}
                    onClick={() => selectRunPair(p.left, p.right, p.metric)}
                    data-testid={`preset-${p.id}`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>

            <div className="compare-pickers">
              <label className="compare-select-wrap">
                <span className="small muted">Left</span>
                <select value={leftRunId} onChange={(e) => handleLeftSelect(e.target.value)} aria-label="Left comparison run" data-testid="select-left-run">
                  {(manifest?.runs || []).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="mini-btn swap-btn" onClick={handleSwapRuns} title="Swap Left and Right runs" data-testid="swap-runs-btn">
                ⇄ Swap
              </button>
              <label className="compare-select-wrap">
                <span className="small muted">Right</span>
                <select value={rightRunId} onChange={(e) => handleRightSelect(e.target.value)} aria-label="Right comparison run" data-testid="select-right-run">
                  {(manifest?.runs || []).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="seg-group metric-toggle" role="group" aria-label="Metric">
                <button className={`seg-btn${metric === 'frames' ? ' active' : ''}`} onClick={() => changeMetric('frames')} data-testid="metric-frames-btn">
                  Input Frames
                </button>
                <button
                  className={`seg-btn${metric === 'vi' ? ' active' : ''}`}
                  onClick={() => changeMetric('vi')}
                  disabled={data && !hasVi}
                  title={data && !hasVi ? 'No deterministic VI data for this pair' : 'Deterministic real-N64 VIs per visit'}
                  data-testid="metric-vi-btn"
                >
                  VI Estimate
                </button>
              </div>
              <button
                className="primary autoplay-launch"
                data-testid="autoplay-all"
                disabled={!queue.length || loadingPair || Boolean(error)}
                title={queue.length ? 'Play every change in run order' : 'No changes for this metric'}
                onClick={() => {
                  setDualState(null);
                  restart();
                }}
              >
                ▶ Autoplay All Deltas ({queue.length})
              </button>
            </div>
          </section>

          {error && <div className="card error">{error}</div>}
          {(!data || loadingPair) && !error && (
            <div className="center-screen">
              <div className="spinner" />
              <p className="muted">Loading comparison…</p>
            </div>
          )}

          {data && leftRun && rightRun && leftMeta && rightMeta && (
            <>
              {metric === 'frames' ? (
                <section className="kpi-grid" aria-label="Run summary">
                  {[
                    ['Left', leftMeta, leftRun],
                    ['Right', rightMeta, rightRun],
                  ].map(([side, meta, run]) => (
                    <div className="kpi-card" key={side}>
                      <div className="kpi-label">
                        {side} · <span className={`ver-pill ver-${meta.rom}`}>{VERSION_LABEL[meta.rom]}</span> {meta.short}
                      </div>
                      <div className="kpi-val mono">
                        {fmtN(meta.frames ?? run.frames)}f<span className="kpi-sub"> ({fmtTime(meta.frames ?? run.frames)})</span>
                      </div>
                      <div className="small muted mono">
                        120★ @ f{fmtN(run.star_120_frame)} · Grand @ f{fmtN(run.grand_star_frame)}
                        {meta.inputs != null && meta.inputs !== meta.frames ? ` · ${fmtN(meta.inputs)} inputs` : ''}
                      </div>
                      {side === 'Right' && (
                        <div className="small muted mono">
                          Grand ★ Δ ({leftShort} − {rightShort}):{' '}
                          <b className={deltaClass(grandDelta)} data-testid="kpi-total-delta">
                            {fmtSigned(grandDelta)} ({((grandDelta ?? 0) / 30).toFixed(2)}s)
                          </b>
                        </div>
                      )}
                    </div>
                  ))}

                  <div className="kpi-card">
                    <div className="kpi-label">Delta Breakdown ({data.stars.length} Stars)</div>
                    <div className="kpi-pills mono">
                      <span className={deltaClass(data.summary.no_dialog_delta)}>No-Dlg {fmtSigned(data.summary.no_dialog_delta)}</span>
                      <span className={deltaClass(data.summary.version_delta)}>Ver {fmtSigned(data.summary.version_delta)}</span>
                      <span className={deltaClass(data.summary.optimised_delta)}>Opt {fmtSigned(data.summary.optimised_delta)}</span>
                    </div>
                    <div className="small muted mono">
                      Visits {fmtSigned(data.summary.gp_delta)} · Sel {fmtSigned(data.summary.sel_delta)} · Hub {fmtSigned(data.summary.hub_delta)}
                    </div>
                    <div className="small muted mono">
                      Dialog {fmtSigned(data.summary.dialog_delta)} · Faster {data.summary.stars_faster} · Tied {data.summary.stars_tied} · Slower {data.summary.stars_slower}
                    </div>
                  </div>

                  {hasUnmerged ? (
                    <div className="kpi-card kpi-unmerged">
                      <div className="kpi-label">Unmerged Verified Win Pool</div>
                      <div className="kpi-val mono pos-fast">
                        {data.summary.unmerged_raw_save}f<span className="kpi-sub"> across {data.summary.unmerged_count} wins</span>
                      </div>
                      <div className="small muted mono">
                        Projected if banked: {fmtN(data.summary.projected_after_unmerged)}f ({fmtSigned(data.summary.projected_after_unmerged - rightRun.frames)} vs{' '}
                        {rightShort})
                      </div>
                      <div className="kpi-chips">
                        {data.unmerged.slice(0, 5).map((u) => (
                          <button key={u.id} className="unm-chip mono" onClick={() => openDual(u.primary_key, 'unm-jp', u.id)} title={`Compare ${u.label} side-by-side against ${leftShort}`}>
                            ⚡ {u.label.split(' (')[0]} {u.save_frames}f
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : featuredStar ? (
                    <div className="kpi-card kpi-unmerged">
                      <div className="kpi-label">
                        Biggest Star Change · {featuredStar.course} {featuredStar.star_label}
                      </div>
                      <div className={`kpi-val mono ${deltaClass(featuredStar.delta.gp)}`}>
                        {fmtSigned(featuredStar.delta.gp)}
                        <span className="kpi-sub"> visit (#{featuredStar.index})</span>
                      </div>
                      <div className="small muted">{featuredStar.delta.version_note || `${featuredStar.key} · L${featuredStar.level}A${featuredStar.area}`}</div>
                      <div className="kpi-chips">
                        <button className="unm-chip mono" onClick={() => openDual(featuredStar.key, 'jp-us', null)} data-testid="watch-default-star-btn">
                          ◫ Watch {featuredStar.course} {featuredStar.star_label} side-by-side
                        </button>
                      </div>
                    </div>
                  ) : null}
                </section>
              ) : (
                <section className="kpi-grid" aria-label="VI estimate summary">
                  {[
                    ['Left', leftMeta, vs?.left_vis, vs?.left_lag_vis],
                    ['Right', rightMeta, vs?.right_vis, vs?.right_lag_vis],
                  ].map(([side, meta, vis, lag]) => (
                    <div className="kpi-card" key={side}>
                      <div className="kpi-label">
                        {side} · <span className={`ver-pill ver-${meta.rom}`}>{VERSION_LABEL[meta.rom]}</span> {meta.short}
                      </div>
                      <div className="kpi-val mono">
                        {fmtN(vis)} VIs<span className="kpi-sub"> ({fmtViTime(vis)})</span>
                      </div>
                      <div className="small muted mono">
                        lag {fmtN(lag)} VIs · {fmtN(meta.frames)}f
                      </div>
                    </div>
                  ))}
                  <div className="kpi-card">
                    <div className="kpi-label">ΔVIs ({leftShort} − {rightShort})</div>
                    <div className={`kpi-val mono ${deltaClass(vs?.delta_vis)}`} data-testid="kpi-total-vi-delta">
                      {fmtVis(vs?.delta_vis)} VIs<span className="kpi-sub"> ({fmtSec(vs?.delta_vis)})</span>
                    </div>
                    <div className="small muted mono">
                      Δlag {fmtVis(vs?.delta_lag_vis)} VIs · Δframes {fmtSigned(grandDelta)}
                    </div>
                  </div>
                  <div className="kpi-card">
                    <div className="kpi-label">Visit Win Split ({visits.length} Visits)</div>
                    <div className="kpi-pills mono">
                      <span className="pos-fast">Faster {vs?.visits_faster ?? '—'}</span>
                      <span className="pos-tie">Tied {vs?.visits_tied ?? '—'}</span>
                      <span className="pos-slow">Slower {vs?.visits_slower ?? '—'}</span>
                    </div>
                    <div className="small muted">Deterministic libmupen64plus (RandomizeInterrupt=False, +1f boot, fresh EEPROM).</div>
                  </div>
                </section>
              )}

              {metric === 'vi' && hasVi && (
                <section className="vi-strip" aria-label="Per-visit VI comparison" data-testid="vi-strip">
                  <ViVisitBar visits={visits} selected={selectedVisit?.visit} onSelect={selectVisit} leftShort={leftShort} rightShort={rightShort} />
                  {selectedVisit && (
                    <div className="vi-visit-card">
                      <div className="vi-visit-title">
                        <span className="star-num-badge mono">{selectedVisit.visit}</span>
                        <b>{selectedVisit.course}</b>
                        {selectedVisit.star_keys?.length > 0 && <span className="small muted mono">{selectedVisit.star_keys.join(', ')}</span>}
                        <span className={`delta-chip mono ${deltaClass(selectedVisit.d_vis)}`} data-testid="selected-visit-dvis">
                          {fmtVis(selectedVisit.d_vis)} VIs ({fmtSec(selectedVisit.d_vis)})
                        </span>
                        <span className="small muted mono">
                          L {fmtN(selectedVisit.left.vis)} ({selectedVisit.left.lag_vis} lag) · R {fmtN(selectedVisit.right.vis)} ({selectedVisit.right.lag_vis} lag) · Δframes{' '}
                          {fmtSigned(selectedVisit.d_frames)}
                        </span>
                        <span className="spacer" />
                        <button
                          className="primary"
                          disabled={!selectedVisit.primary_star_key}
                          onClick={() => watchVisit(selectedVisit)}
                          data-testid="watch-visit-btn"
                        >
                          ◫ Watch {selectedVisit.visit} side-by-side (VI-paced)
                        </button>
                      </div>
                      <LagSparkline visit={selectedVisit} leftLag={lags.left} rightLag={lags.right} leftShort={leftShort} rightShort={rightShort} />
                    </div>
                  )}
                </section>
              )}

              <div ref={dualAnchorRef}>
                {needViClock ? (
                  <div className="dual-launcher-bar">
                    {lagsReady ? 'VI clocks unavailable. Reload the comparison to retry.' : 'Loading VI clocks…'}
                    <button onClick={stop}>Stop Autoplay</button>
                  </div>
                ) : activeDualStar && (!item || showingClip) ? (
                  <DualPlayer
                    key={item ? 'showcase' : 'manual'}
                    data={data}
                    star={activeDualStar}
                    initialPair={dualState?.pair}
                    initialUnmergedId={dualState?.unmergedId}
                    autoStart={Boolean(item)}
                    onSegmentFinished={finish}
                    autoplayHud={hud}
                    customRange={item?.customRange}
                    initialSpeed={dualSpeed}
                    storedRoms={stored || []}
                    romRevision={romRevision}
                    leftLag={lags.left}
                    rightLag={lags.right}
                    syncMode={item ? metric : syncMode}
                    onSyncModeChange={(m) => setSyncPref(m === metric ? '' : m)}
                    onRequestAddRom={(v) => setAskRom(v)}
                    onOpenSolo={handleOpenSolo}
                    onOptionsChange={handleDualOptionsChange}
                    onClose={() => setDualState(null)}
                  />
                ) : metric === 'frames' ? (
                  <div className="dual-launcher-bar">
                    <div>
                      <b>Side-by-Side Dual WASM Player</b>
                      <span className="small muted">
                        {' '}
                        — Play {leftShort} and {rightShort} simultaneously, aligned by input frame or paced by real-N64 VIs.
                      </span>
                    </div>
                    <div className="row tight">
                      {featuredStar && (
                        <button className="primary" onClick={() => openDual(featuredStar.key, 'jp-us', null)} data-testid="launch-dual-btn">
                          ◫ Launch Side-by-Side ({featuredStar.course} #{featuredStar.index})
                        </button>
                      )}
                      {data.unmerged?.[0] && (
                        <button onClick={() => openDual(data.unmerged[0].primary_key, 'unm-jp', data.unmerged[0].id)}>
                          ⚡ Watch {data.unmerged[0].label.split(' (')[0]} ({data.unmerged[0].save_frames}f) vs {leftShort}
                        </button>
                      )}
                    </div>
                  </div>
                ) : null}
              </div>

              <section className="delta-toolbar" aria-label="Search">
                <input
                  type="search"
                  className="delta-search"
                  placeholder={metric === 'vi' ? 'Filter visit, course or star (e.g. V029, DDD, HMC)…' : 'Filter course or star (e.g. RR, BBH, BoB, TTC)…'}
                  value={tableQuery}
                  onChange={(e) => {
                    stop();
                    setQuery(e.target.value);
                  }}
                  aria-label="Filter"
                />
                {metric === 'vi' && (
                  <label className="small muted changed-only">
                    <input type="checkbox" checked={onlyChanged} onChange={(e) => {
                      stop();
                      setChangedOnly(e.target.checked);
                    }} data-testid="vi-changed-only" /> Only changed visits
                  </label>
                )}
                {metric === 'frames' && (sortBy !== 'index' || sortDir !== 'asc') && (
                  <button
                    className="mini-btn"
                    onClick={() => {
                      setSortBy('index');
                      setSortDir('asc');
                    }}
                    title="Reset table sort back to run order"
                  >
                    ↺ Reset sort
                  </button>
                )}
                <span className="spacer" />
                <span className="small muted">Click any column header to sort</span>
              </section>

              {metric === 'vi' ? (
                <section className="stars-section" aria-label="Per-visit VI table">
                  <div className="section-head">
                    <h2>
                      All Visits ({viRows.length} of {visits.length}) — {leftShort} vs {rightShort} (VI Estimate)
                    </h2>
                    <span className="small muted mono">Generated {data.generated_at}</span>
                  </div>
                  <ViVisitTable
                    nowPlaying={showingClip && !hud.isComplete}
                    rows={viRows}
                    total={visits.length}
                    selected={selectedVisit?.visit}
                    onSelect={selectVisit}
                    onWatch={watchVisit}
                    sortBy={viSortBy}
                    sortDir={viSortDir}
                    onSort={handleViSort}
                    leftShort={leftShort}
                    rightShort={rightShort}
                  />
                </section>
              ) : (
                <section className="stars-section" aria-label="Per-star frame delta table">
                  <div className="section-head">
                    <h2>
                      All Stars ({filteredStars.length} of {data.stars.length}) — {leftShort} vs {rightShort}
                    </h2>
                    <span className="small muted mono">Generated {data.generated_at}</span>
                  </div>
                  <div className="delta-table-wrap">
                    <table className="delta-table" data-testid="star-delta-table">
                      <thead>
                        <tr>
                          <SortTh label="#" colKey="index" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title="Sort by run order" />
                          <SortTh label="Course & Star" colKey="course" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} title="Sort alphabetically by course and star" />
                          <SortTh label={`${leftShort} End`} colKey="jp" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title={`Sort by ${leftShort} visit end (castle actionable or star grab)`} />
                          <SortTh label={`${rightShort} End`} colKey="us" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title={`Sort by ${rightShort} visit end (castle actionable or star grab)`} />
                          <SortTh label="Visit Δ" colKey="gp" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title="Spawn → castle actionable (includes star exit / death-exit savings). Hover a visit for star grab Δ. Non-exiting visits end at the grab." />
                          <SortTh label="No-Dialog Δ" colKey="no_dialog" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title="Visit Δ minus dialog and time-stop freezes, including the exit save dialog" />
                          <SortTh label="Version Δ" colKey="version" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title="Version-based frame delta (0f for same-ROM comparisons)" />
                          <SortTh label="Optimised Δ" colKey="optimised" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title="Optimised movement / routing / tech delta (Visit Δ − Version Δ)" />
                          <SortTh label="Divergence" colKey="peak" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} title="Sort by peak 3D Mario separation" />
                          {hasUnmerged && <SortTh label="Unmerged" colKey="unmerged" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} title="Sort by verified unmerged frame savings" />}
                          <th>Watch</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredStars.map((s) => {
                          const divTags = summarizeDivergence(s.divergence);
                          const unmList = (s.unmerged_ids || []).map((id) => unmergedById[id]).filter(Boolean);
                          const primaryUnm = unmList[0] || null;
                          const isSelected = s.key === (activeDualStar?.key || defaultStarKey);
                          const noDlg = s.delta.no_dialog ?? s.delta.gp;
                          const verDelta = s.delta.version ?? 0;
                          const optDelta = s.delta.optimised ?? s.delta.gp;
                          const isHot = isSameRom ? optDelta !== 0 : optDelta > 20;
                          return (
                            <tr
                              key={s.key}
                              data-star-key={s.key}
                              onClick={(e) => {
                                if (!e.target.closest('button')) openDual(s.key);
                              }}
                              className={[isSelected && 'row-selected', s.is_grand_star && 'row-grand', isHot && 'row-hot'].filter(Boolean).join(' ')}
                            >
                              <td className="num mono muted">{s.is_grand_star ? '★121' : s.index}</td>
                              <td>
                                <div className="star-cell-main">
                                  <span className="course-tag mono">{s.course}</span>
                                  <b>{s.star_label}</b>
                                  {isSelected && showingClip && !hud.isComplete && <span className="now-playing">NOW PLAYING</span>}
                                </div>
                                <div className="small muted mono">
                                  {s.key} · L{s.level}A{s.area}
                                </div>
                              </td>
                              {[s.jp, s.us].map((side, i) => (
                                <td className="num mono" key={i} title={`Star grab f${fmtN(side.star_frame)} · Visit start f${fmtN(side.spawn_frame)} · Hub ${side.hub}f`}>
                                  <div>{fmtN(visitEnd(side))}</div>
                                  <div className="small muted">
                                    visit {side.gp ?? '—'}
                                    {side.sel ? ` · sel ${side.sel}` : ''}
                                  </div>
                                </td>
                              ))}
                              <td className="num mono" title={visitTooltip(s)}>
                                <span className={`delta-chip ${deltaClass(s.delta.gp)}`}>{fmtSigned(s.delta.gp)}</span>
                                {s.delta.sel !== 0 && <div className="small pos-warn">sel {fmtSigned(s.delta.sel)}</div>}
                                {s.delta.hub ? <div className={`small ${deltaClass(s.delta.hub)}`}>hub {fmtSigned(s.delta.hub)}</div> : null}
                              </td>
                              <td className="num mono" title={`Visit ${fmtSigned(s.delta.gp)} minus Dialog ${fmtSigned(s.delta.dialog)}`}>
                                <span className={`delta-chip ${deltaClass(noDlg)}`}>{fmtSigned(noDlg)}</span>
                                {s.delta.dialog !== 0 && <div className="small muted">dlg {fmtSigned(s.delta.dialog)}</div>}
                              </td>
                              <td className="num mono" title={s.delta.version_note || 'No ROM-version delta'}>
                                <span className={`delta-chip ver-chip ${deltaClass(verDelta)}`}>{fmtSigned(verDelta)}</span>
                              </td>
                              <td className="num mono" title={`Movement / routing / tech delta (Visit ${fmtSigned(s.delta.gp)} − Version ${fmtSigned(verDelta)})`}>
                                <span className={`delta-chip ${deltaClass(optDelta)}`}>{fmtSigned(optDelta)}</span>
                              </td>
                              <td>
                                <div className="div-tags">
                                  {divTags.length > 0 ? (
                                    divTags.map((t, i) => (
                                      <button key={i} className={`div-tag-btn kind-${t.kind}`} onClick={() => openDual(s.key, 'jp-us', null)} title={`${t.title} — click to inspect side-by-side`}>
                                        {t.text}
                                      </button>
                                    ))
                                  ) : (
                                    <span className="small muted">Synced</span>
                                  )}
                                </div>
                              </td>
                              {hasUnmerged && (
                                <td>
                                  {primaryUnm ? (
                                    <button className="unm-chip mono" onClick={() => openDual(s.key, 'unm-jp', primaryUnm.id)} title={`${primaryUnm.label}: ${primaryUnm.note}`}>
                                      ⚡ {primaryUnm.save_frames}f
                                    </button>
                                  ) : (
                                    <span className="small muted">—</span>
                                  )}
                                </td>
                              )}
                              <td>
                                <div className="action-btns">
                                  <button
                                    className="mini-btn primary-tint"
                                    onClick={() => openDual(s.key, 'jp-us', primaryUnm?.id ?? null)}
                                    title={`Play ${leftShort} vs ${rightShort} side-by-side`}
                                    data-testid={`dual-btn-${s.key}`}
                                  >
                                    ◫ Dual
                                  </button>
                                  {[
                                    ['L', leftMeta, s.jp, 'solo-jp'],
                                    ['R', rightMeta, s.us, 'solo-us'],
                                  ].map(([lab, meta, side, tid]) => (
                                    <button
                                      key={lab}
                                      className="mini-btn"
                                      onClick={() =>
                                        handleOpenSolo({
                                          file: meta.file,
                                          version: meta.rom,
                                          start: side.spawn_frame ?? Math.max(0, side.star_frame - 300),
                                          land: side.safe_land,
                                          title: `${meta.short}: ${s.course} ${s.star_label}`,
                                        })
                                      }
                                      title={`Open ${meta.short} individually at this star`}
                                      data-testid={`${tid}-${s.key}`}
                                    >
                                      ▶ {lab}
                                    </button>
                                  ))}
                                  {primaryUnm && (
                                    <button
                                      className="mini-btn unm-tint"
                                      onClick={() =>
                                        handleOpenSolo({
                                          file: primaryUnm.file,
                                          version: 'jp',
                                          start: primaryUnm.cand_spawn_frame ?? 0,
                                          land: primaryUnm.divergence_vs_master?.safe_land_a,
                                          title: `Unmerged: ${primaryUnm.label}`,
                                        })
                                      }
                                      title="Open this unmerged candidate individually"
                                      data-testid={`solo-unm-${s.key}`}
                                    >
                                      ▶ Unm
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {metric === 'frames' && hasUnmerged && (
                <section className="unmerged-section" aria-label="Unmerged verified wins">
                  <div className="section-head">
                    <h2>
                      ⚡ Unmerged Verified Wins ({data.unmerged.length} Frame-0 verified · <span className="pos-fast mono">{data.summary.unmerged_raw_save}f</span> pool)
                    </h2>
                    <button className="ghost small" onClick={() => setPoolOpen((o) => !o)}>
                      {poolOpen ? '▾ Hide pool table' : '▸ Show pool table'}
                    </button>
                  </div>
                  {poolOpen && (
                    <div className="delta-table-wrap">
                      <table className="delta-table unmerged-table">
                        <thead>
                          <tr>
                            <th>Visit / Candidate</th>
                            <th>Stars</th>
                            <th className="num">Savings</th>
                            <th>Status &amp; Verification Note</th>
                            <th>Compare / Play</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.unmerged.map((u) => (
                            <tr key={u.id}>
                              <td>
                                <b>{u.label}</b>
                                <div className="small muted mono">
                                  {fmtN(u.frames)}f ({u.total_stars}★) · rng {u.end_rng}
                                </div>
                              </td>
                              <td className="mono small">{u.stars.join(', ')}</td>
                              <td className="num mono">
                                <span className="delta-chip pos-fast">{u.save_frames}f</span>
                                <div className="small muted">{u.metric}</div>
                              </td>
                              <td>
                                <span className="unm-status">{u.status}</span>
                                <div className="small muted">{u.note}</div>
                              </td>
                              <td>
                                <div className="action-btns">
                                  <button className="mini-btn primary-tint" onClick={() => openDual(u.primary_key, 'unm-jp', u.id)} title={`Watch Unmerged vs ${leftShort} side-by-side`}>
                                    ◫ vs {leftShort}
                                  </button>
                                  <button className="mini-btn" onClick={() => openDual(u.primary_key, 'unm-us', u.id)} title={`Watch Unmerged vs ${rightShort} side-by-side`}>
                                    ◫ vs {rightShort}
                                  </button>
                                  <button
                                    className="mini-btn"
                                    onClick={() =>
                                      handleOpenSolo({
                                        file: u.file,
                                        version: 'jp',
                                        start: u.cand_spawn_frame ?? 0,
                                        land: u.divergence_vs_master?.safe_land_a,
                                        title: `Unmerged: ${u.label}`,
                                      })
                                    }
                                    title="Open this unmerged replay individually in the solo viewer"
                                  >
                                    ▶ Unm
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </main>

        {missingRom ? (
          <RomDialog key={missingRom} version={missingRom} onCancel={stop} onDone={() => {}} />
        ) : askRom && <RomDialog version={askRom} onCancel={() => setAskRom(null)} onDone={() => setAskRom(null)} />}
      </div>
    </RomContext.Provider>
  );
}
