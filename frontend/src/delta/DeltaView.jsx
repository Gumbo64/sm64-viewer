import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RomDialog } from '../components/RomGate';
import { RomContext } from '../lib/romContext';
import { VERSION_LABEL, VERSION_NAME, addRom, storedVersions } from '../lib/roms';
import DualPlayer from './DualPlayer';
import {
  DEFAULT_LEFT_RUN,
  DEFAULT_RIGHT_RUN,
  DEFAULT_SORT_DIR,
  DELTA_PRESETS,
  DELTA_RUNS,
  flipDeltaPayload,
  normalizeRunPair,
  resolveDeltaDataset,
  resolveStarKeyParam,
  saveDeltaScroll,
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

function fmtSigned(n) {
  if (n == null) return '—';
  return n > 0 ? `+${n}f` : `${n}f`;
}

function deltaClass(n) {
  if (n == null || n === 0) return 'pos-tie';
  return n < 0 ? 'pos-fast' : 'pos-slow';
}

function summarizeDivergence(div) {
  if (!div) return [];
  const tags = [];
  for (const ev of div.events || []) {
    if (ev.kind === 'selector_pad') {
      tags.push({ kind: 'selector_pad', text: ev.label.replace('Act selector ', 'Sel '), title: ev.detail });
    } else if (ev.kind === 'dialog_tax') {
      tags.push({ kind: 'dialog_tax', text: ev.label.replace('Time-stop/Dialog', 'Dialog'), title: ev.detail });
    } else if (ev.kind === 'first_input_div' && /Pause skipped/i.test(ev.label)) {
      tags.push({ kind: 'dialog_tax', text: ev.label, title: ev.detail });
    }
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
 * Live Star Frame Delta + Multi-Run Pair Comparison + Side-by-Side Dual Player (?delta=1).
 *
 * Compare any 2 of:
 *   - New US 120★ WR (128,804f, -4f)
 *   - Old US 120★ WR 7310M (128,808f)
 *   - JP 120★ Live Master (129,266f)
 * with exact per-star deltas, divergence highlights, and 0-frame lockstep dual WASM playback.
 */
export default function DeltaView({ initialState = {}, onStateChange, onOpenSolo, onBack }) {
  const initPair = normalizeRunPair(initialState.left || DEFAULT_LEFT_RUN, initialState.right || DEFAULT_RIGHT_RUN);
  const [leftRunId, setLeftRunId] = useState(initPair.left);
  const [rightRunId, setRightRunId] = useState(initPair.right);

  const [data, setData] = useState(null);
  const [loadingPair, setLoadingPair] = useState(false);
  const [error, setError] = useState(null);
  const [stored, setStored] = useState([]);
  const [romRevision, setRomRevision] = useState(0);
  const [askRom, setAskRom] = useState(null);

  // Cache raw fetched JSONs by file path so switching presets or swapping Left <-> Right is instant
  const datasetCacheRef = useRef({});
  const restoredScrollRef = useRef(false);

  // Search & column sorting (initialized from URL so ← Delta & Browser Back restore exact selections)
  const [query, setQuery] = useState(initialState.query || '');
  const [sortBy, setSortBy] = useState(initialState.sortBy || 'index');
  const [sortDir, setSortDir] = useState(initialState.sortDir || DEFAULT_SORT_DIR[initialState.sortBy || 'index'] || 'asc');
  const [poolOpen, setPoolOpen] = useState(initialState.poolOpen !== false);

  // Active Side-by-Side selection
  const [dualState, setDualState] = useState(() =>
    initialState.starKey
      ? {
          starKey: initialState.starKey,
          pair: initialState.pair || 'jp-us',
          unmergedId: initialState.unmergedId || null,
        }
      : null,
  );
  const [dualSpeed, setDualSpeed] = useState(initialState.speed || 1);
  const dualAnchorRef = useRef(null);

  const currentDeltaState = useMemo(
    () => ({
      left: leftRunId,
      right: rightRunId,
      query,
      sortBy,
      sortDir,
      poolOpen,
      starKey: dualState?.starKey || '',
      pair: dualState?.pair || 'jp-us',
      unmergedId: dualState?.unmergedId || '',
      speed: dualSpeed,
    }),
    [leftRunId, rightRunId, query, sortBy, sortDir, poolOpen, dualState, dualSpeed],
  );

  // Keep URL synced with active options so browser Back and reloads restore them exactly.
  const onStateChangeRef = useRef(onStateChange);
  onStateChangeRef.current = onStateChange;
  useEffect(() => {
    onStateChangeRef.current?.(currentDeltaState);
  }, [currentDeltaState]);

  const handleOpenSolo = useCallback(
    (opts) => {
      saveDeltaScroll(window.scrollY);
      onOpenSolo({ ...opts, deltaState: currentDeltaState });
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
    if (speed != null) {
      setDualSpeed((prev) => (prev === speed ? prev : speed));
    }
  }, []);

  const handleSort = useCallback(
    (colKey) => {
      if (sortBy === colKey) {
        setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
      } else {
        setSortBy(colKey);
        setSortDir(DEFAULT_SORT_DIR[colKey] || 'asc');
      }
    },
    [sortBy],
  );

  const selectRunPair = useCallback((nextLeft, nextRight) => {
    const norm = normalizeRunPair(nextLeft, nextRight);
    setLeftRunId(norm.left);
    setRightRunId(norm.right);
    // Reset unmerged-only DualPlayer sub-modes when switching top-level runs
    setDualState((prev) => (prev ? { ...prev, pair: 'jp-us', unmergedId: null } : null));
  }, []);

  const handleLeftSelect = useCallback(
    (newLeft) => {
      if (newLeft === rightRunId) {
        selectRunPair(newLeft, leftRunId);
      } else {
        selectRunPair(newLeft, rightRunId);
      }
    },
    [leftRunId, rightRunId, selectRunPair],
  );

  const handleRightSelect = useCallback(
    (newRight) => {
      if (newRight === leftRunId) {
        selectRunPair(rightRunId, newRight);
      } else {
        selectRunPair(leftRunId, newRight);
      }
    },
    [leftRunId, rightRunId, selectRunPair],
  );

  const handleSwapRuns = useCallback(() => {
    selectRunPair(rightRunId, leftRunId);
  }, [leftRunId, rightRunId, selectRunPair]);

  // Load stored ROM versions without blocking the table behind RomGate.
  useEffect(() => {
    storedVersions().then(setStored, () => setStored([]));
  }, []);

  const addRomFile = useCallback(async (file) => {
    const version = await addRom(await file.arrayBuffer());
    setStored(await storedVersions());
    setRomRevision((r) => r + 1);
    return version;
  }, []);

  const romCtxValue = useMemo(() => ({ stored, add: addRomFile }), [stored, addRomFile]);

  // Fetch active pair JSON (with in-memory cache + lossless Left<->Right flip)
  useEffect(() => {
    let cancelled = false;
    const { file, swapped } = resolveDeltaDataset(leftRunId, rightRunId);

    const applyPayload = (rawJson) => {
      if (cancelled) return;
      const viewData = swapped ? flipDeltaPayload(rawJson) : rawJson;
      setData(viewData);
      setError(null);
      setLoadingPair(false);
      setDualState((prev) => {
        if (!prev?.starKey) return null;
        const resolved = resolveStarKeyParam(prev.starKey, viewData.stars);
        if (!resolved) return null;
        if (resolved === prev.starKey) return prev;
        return { ...prev, starKey: resolved };
      });
      if (!restoredScrollRef.current) {
        restoredScrollRef.current = true;
        const savedScroll = takeDeltaScroll();
        if (savedScroll != null) {
          requestAnimationFrame(() => window.scrollTo(0, savedScroll));
        }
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
  }, [leftRunId, rightRunId]);

  const leftRun = data?.left_run || data?.jp_master || null;
  const rightRun = data?.right_run || data?.us_ref || null;
  const leftShort = leftRun?.short || (leftRun?.version === 'jp' ? 'JP Master' : 'Left');
  const rightShort = rightRun?.short || (rightRun?.version === 'us' ? 'US 7310M' : 'Right');
  const isSameRom = Boolean(data?.same_rom || (leftRun && rightRun && leftRun.version === rightRun.version));

  // Only show the ROM version(s) actually required by the active pair!
  const requiredVersions = useMemo(() => {
    const leftMeta = DELTA_RUNS.find((r) => r.id === leftRunId);
    const rightMeta = DELTA_RUNS.find((r) => r.id === rightRunId);
    const set = new Set();
    if (leftMeta?.version) set.add(leftMeta.version);
    if (rightMeta?.version) set.add(rightMeta.version);
    return Array.from(set);
  }, [leftRunId, rightRunId]);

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
    setDualState({ starKey, pair, unmergedId });
    requestAnimationFrame(() => {
      dualAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, []);

  const filteredStars = useMemo(() => {
    if (!data?.stars) return [];
    const q = query.trim().toLowerCase();
    let list = data.stars;
    if (q) {
      list = list.filter((s) => {
        const hay = `${s.index} ${s.key} ${s.course} ${s.course_name} ${s.star_label} ${s.delta?.version_note || ''}`.toLowerCase();
        return hay.includes(q);
      });
    }

    const bestUnmSave = (s) => {
      const ids = s.unmerged_ids || [];
      if (!ids.length) return null;
      let best = Infinity;
      for (const id of ids) {
        const u = unmergedById[id];
        if (u && u.save_frames < best) best = u.save_frames;
      }
      return best === Infinity ? null : best;
    };

    const dir = sortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'index') {
        cmp = a.index - b.index;
      } else if (sortBy === 'course') {
        cmp = `${a.course} ${a.star_label}`.localeCompare(`${b.course} ${b.star_label}`);
      } else if (sortBy === 'jp') {
        cmp = (a.jp.star_frame ?? 0) - (b.jp.star_frame ?? 0);
      } else if (sortBy === 'us') {
        cmp = (a.us.star_frame ?? 0) - (b.us.star_frame ?? 0);
      } else if (sortBy === 'gp') {
        cmp = (a.delta.gp ?? 0) - (b.delta.gp ?? 0);
      } else if (sortBy === 'no_dialog') {
        cmp = (a.delta.no_dialog ?? a.delta.gp ?? 0) - (b.delta.no_dialog ?? b.delta.gp ?? 0);
      } else if (sortBy === 'version') {
        cmp = (a.delta.version ?? 0) - (b.delta.version ?? 0);
      } else if (sortBy === 'optimised') {
        cmp = (a.delta.optimised ?? a.delta.gp ?? 0) - (b.delta.optimised ?? b.delta.gp ?? 0);
      } else if (sortBy === 'peak') {
        cmp = (a.divergence?.max_pos_dist ?? 0) - (b.divergence?.max_pos_dist ?? 0);
      } else if (sortBy === 'unmerged') {
        const ua = bestUnmSave(a);
        const ub = bestUnmSave(b);
        if (ua == null && ub == null) return a.index - b.index;
        if (ua == null) return 1;
        if (ub == null) return -1;
        cmp = ua - ub;
      }
      if (cmp !== 0) return cmp * dir;
      return a.index - b.index;
    });
  }, [data, query, sortBy, sortDir, unmergedById]);

  const activeDualStar = dualState ? starByKey[dualState.starKey] : null;
  const featuredDivergingStar = useMemo(() => {
    if (!data?.stars?.length) return null;
    if (isSameRom) {
      return data.stars.find((s) => s.key === 'RR:0x01') || data.stars.find((s) => (s.delta?.gp ?? 0) !== 0) || data.stars[0];
    }
    return data.stars.find((s) => s.key === 'BBH:0x01') || data.stars[0];
  }, [data, isSameRom]);

  const hasUnmerged = Boolean(data?.unmerged?.length);

  return (
    <RomContext.Provider value={romCtxValue}>
      <div className="delta-page">
        <header className="delta-topbar">
          <button className="ghost" onClick={onBack}>
            ← Replays
          </button>
          <div className="delta-topbar-title">
            <h1>Live Star Frame Delta</h1>
            <span className="small muted">
              {leftRun && rightRun
                ? `${leftShort} vs ${rightShort} · ${isSameRom ? 'Same-ROM Side-by-Side' : 'Version vs Optimised · Side-by-Side'}`
                : 'Compare any 2 of New US WR, Old US 7310M, and JP Master'}
            </span>
          </div>
          <span className="spacer" />
          <div className="delta-rom-pills" data-testid="delta-rom-pills">
            {requiredVersions.map((v) =>
              stored.includes(v) ? (
                <span key={v} className={`rom-pill ok ver-${v}`} title={`${VERSION_NAME[v]} stored`}>
                  {VERSION_LABEL[v]} ✓
                </span>
              ) : (
                <button
                  key={v}
                  className="mini-btn"
                  onClick={() => setAskRom(v)}
                  title={`Add ${VERSION_NAME[v]} ROM`}
                >
                  + {VERSION_LABEL[v]} ROM
                </button>
              ),
            )}
          </div>
          {leftRun && rightRun && (
            <div className="delta-quick-solo">
              <button
                className="mini-btn"
                onClick={() =>
                  handleOpenSolo({
                    file: leftRun.file,
                    version: leftRun.version,
                    start: 0,
                    title: leftRun.title,
                  })
                }
                title={`Open ${leftRun.title} solo`}
              >
                ▶ {leftShort}
              </button>
              <button
                className="mini-btn"
                onClick={() =>
                  handleOpenSolo({
                    file: rightRun.file,
                    version: rightRun.version,
                    start: 0,
                    title: rightRun.title,
                  })
                }
                title={`Open ${rightRun.title} solo`}
              >
                ▶ {rightShort}
              </button>
            </div>
          )}
        </header>

        <main className="delta-main">
          {/* Compare Any 2 Runs Selector Bar */}
          <section className="compare-bar" aria-label="Compare runs" data-testid="compare-runs-bar">
            <div className="compare-presets" role="group" aria-label="Comparison presets">
              <span className="compare-label">Compare:</span>
              {DELTA_PRESETS.map((p) => {
                const active = leftRunId === p.left && rightRunId === p.right;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`preset-pill${active ? ' active' : ''}${p.highlight ? ' preset-wr' : ''}`}
                    onClick={() => selectRunPair(p.left, p.right)}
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
                <select
                  value={leftRunId}
                  onChange={(e) => handleLeftSelect(e.target.value)}
                  aria-label="Left comparison run"
                  data-testid="select-left-run"
                >
                  {DELTA_RUNS.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                className="mini-btn swap-btn"
                onClick={handleSwapRuns}
                title="Swap Left and Right runs"
                data-testid="swap-runs-btn"
              >
                ⇄ Swap
              </button>

              <label className="compare-select-wrap">
                <span className="small muted">Right</span>
                <select
                  value={rightRunId}
                  onChange={(e) => handleRightSelect(e.target.value)}
                  aria-label="Right comparison run"
                  data-testid="select-right-run"
                >
                  {DELTA_RUNS.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </section>

          {error && <div className="card error">{error}</div>}
          {(!data || loadingPair) && !error && (
            <div className="center-screen">
              <div className="spinner" />
              <p className="muted">Loading star frame delta telemetry…</p>
            </div>
          )}

          {data && leftRun && rightRun && (
            <>
              {/* Summary KPI Cards */}
              <section className="kpi-grid" aria-label="Run summary">
                <div className="kpi-card">
                  <div className="kpi-label">
                    Left · <span className={`ver-pill ver-${leftRun.version}`}>{VERSION_LABEL[leftRun.version]}</span>{' '}
                    {leftShort}
                  </div>
                  <div className="kpi-val mono">
                    {leftRun.frames.toLocaleString('en-US')}f
                    <span className="kpi-sub"> ({fmtTime(leftRun.frames)})</span>
                  </div>
                  <div className="small muted mono">
                    120★ @ f{leftRun.star_120_frame.toLocaleString('en-US')} · Grand @ f
                    {leftRun.grand_star_frame.toLocaleString('en-US')}
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-label">
                    Right · <span className={`ver-pill ver-${rightRun.version}`}>{VERSION_LABEL[rightRun.version]}</span>{' '}
                    {rightShort}
                  </div>
                  <div className="kpi-val mono">
                    {rightRun.frames.toLocaleString('en-US')}f
                    <span className="kpi-sub"> ({fmtTime(rightRun.frames)})</span>
                  </div>
                  <div className="small muted mono">
                    Total Δ ({leftShort} − {rightShort}):{' '}
                    <b className={deltaClass(data.summary.total_delta)} data-testid="kpi-total-delta">
                      {fmtSigned(data.summary.total_delta)} ({(data.summary.total_delta / 30).toFixed(2)}s)
                    </b>
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-label">Delta Breakdown (121 Stars)</div>
                  <div className="kpi-pills mono">
                    <span className={deltaClass(data.summary.no_dialog_delta)}>
                      No-Dlg {fmtSigned(data.summary.no_dialog_delta)}
                    </span>
                    <span className={deltaClass(data.summary.version_delta)}>
                      Ver {fmtSigned(data.summary.version_delta)}
                    </span>
                    <span className={deltaClass(data.summary.optimised_delta)}>
                      Opt {fmtSigned(data.summary.optimised_delta)}
                    </span>
                  </div>
                  <div className="small muted mono">
                    {isSameRom
                      ? `Same ROM (${VERSION_LABEL[leftRun.version]} vs ${VERSION_LABEL[rightRun.version]}) · Faster ${data.summary.stars_faster} · Tied ${data.summary.stars_tied} · Slower ${data.summary.stars_slower}`
                      : `GP ${fmtSigned(data.summary.gp_delta)} · Dialog ${fmtSigned(data.summary.dialog_delta)} · Sel ${fmtSigned(data.summary.sel_pad_total)} · Hub ${fmtSigned(data.summary.hub_delta)}`}
                  </div>
                </div>

                {hasUnmerged ? (
                  <div className="kpi-card kpi-unmerged">
                    <div className="kpi-label">Unmerged Verified Win Pool</div>
                    <div className="kpi-val mono pos-fast">
                      {data.summary.unmerged_raw_save}f
                      <span className="kpi-sub"> across {data.summary.unmerged_count} wins</span>
                    </div>
                    <div className="small muted mono">
                      Projected if banked: {data.summary.projected_after_unmerged.toLocaleString('en-US')}f (
                      {fmtSigned(data.summary.projected_after_unmerged - rightRun.frames)} vs {rightShort})
                    </div>
                    <div className="kpi-chips">
                      {data.unmerged.slice(0, 5).map((u) => (
                        <button
                          key={u.id}
                          className="unm-chip mono"
                          onClick={() => openDual(u.primary_key, 'unm-jp', u.id)}
                          title={`Compare ${u.label} side-by-side against ${leftShort}`}
                        >
                          ⚡ {u.label.split(' (')[0]} {u.save_frames}f
                        </button>
                      ))}
                    </div>
                  </div>
                ) : isSameRom ? (
                  <div className="kpi-card kpi-unmerged">
                    <div className="kpi-label">US 120★ WR Save · V89 RR:S1</div>
                    <div className={`kpi-val mono ${deltaClass(data.summary.total_delta)}`}>
                      {fmtSigned(data.summary.total_delta)}
                      <span className="kpi-sub"> pause-skip at f117,230</span>
                    </div>
                    <div className="small muted">
                      Skips the 4f pause-menu camera toggle (cf 0x0→0x4) in Rainbow Ride Star 1; US ROM only needed.
                    </div>
                    <div className="kpi-chips">
                      <button
                        className="unm-chip mono"
                        onClick={() => openDual('RR:0x01', 'jp-us', null)}
                        data-testid="watch-rr-s1-btn"
                      >
                        ◫ Watch RR:S1 (-4f Pause Skip)
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="kpi-card">
                    <div className="kpi-label">Star Win Split (121 Stars)</div>
                    <div className="kpi-pills mono">
                      <span className="pos-fast">Faster {data.summary.stars_faster}</span>
                      <span className="pos-tie">Tied {data.summary.stars_tied}</span>
                      <span className="pos-slow">Slower {data.summary.stars_slower}</span>
                    </div>
                    <div className="small muted mono">
                      120★ Δ {fmtSigned(data.summary.star_120_delta)} · Grand ★ Δ {fmtSigned(data.summary.grand_star_delta)}
                    </div>
                  </div>
                )}
              </section>

              {/* Side-by-Side Dual Player Slot */}
              <div ref={dualAnchorRef}>
                {activeDualStar ? (
                  <DualPlayer
                    data={data}
                    star={activeDualStar}
                    initialPair={dualState.pair}
                    initialUnmergedId={dualState.unmergedId}
                    initialSpeed={dualSpeed}
                    storedRoms={stored}
                    romRevision={romRevision}
                    onRequestAddRom={(v) => setAskRom(v)}
                    onOpenSolo={handleOpenSolo}
                    onOptionsChange={handleDualOptionsChange}
                    onClose={() => setDualState(null)}
                  />
                ) : (
                  <div className="dual-launcher-bar">
                    <div>
                      <b>Side-by-Side Dual WASM Player</b>
                      <span className="small muted">
                        {' '}
                        — Play {leftShort} and {rightShort} simultaneously with 0-frame lockstep &amp; divergence markers
                        {isSameRom ? ' (US ROM only).' : '.'}
                      </span>
                    </div>
                    <div className="row tight">
                      {featuredDivergingStar && (
                        <button
                          className="primary"
                          onClick={() => openDual(featuredDivergingStar.key, 'jp-us', null)}
                          data-testid="launch-dual-btn"
                        >
                          ◫ Launch Side-by-Side ({featuredDivergingStar.course} #{featuredDivergingStar.index})
                        </button>
                      )}
                      {data.unmerged[0] && (
                        <button
                          onClick={() => openDual(data.unmerged[0].primary_key, 'unm-jp', data.unmerged[0].id)}
                        >
                          ⚡ Watch {data.unmerged[0].label.split(' (')[0]} ({data.unmerged[0].save_frames}f) vs {leftShort}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Clean Search Bar (column headers handle sorting) */}
              <section className="delta-toolbar" aria-label="Search stars">
                <input
                  type="search"
                  className="delta-search"
                  placeholder="Filter course or star (e.g. RR, BBH, BoB, TTC)…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Filter course or star"
                />
                {(sortBy !== 'index' || sortDir !== 'asc') && (
                  <button
                    className="mini-btn"
                    onClick={() => {
                      setSortBy('index');
                      setSortDir('asc');
                    }}
                    title="Reset table sort back to run order (#1–#121)"
                  >
                    ↺ Reset sort
                  </button>
                )}
                <span className="spacer" />
                <span className="small muted">Click any column header to sort</span>
              </section>

              {/* Full 121-Star Delta Table */}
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
                        <SortTh label="#" colKey="index" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title="Sort by run order (#1–#121)" />
                        <SortTh label="Course & Star" colKey="course" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} title="Sort alphabetically by course and star" />
                        <SortTh label={`${leftShort} Frame`} colKey="jp" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title={`Sort by ${leftShort} star-grab frame`} />
                        <SortTh label={`${rightShort} Frame`} colKey="us" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title={`Sort by ${rightShort} star-grab frame`} />
                        <SortTh label="Visit Δ" colKey="gp" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title={`Total gameplay visit delta (${leftShort} − ${rightShort})`} />
                        <SortTh label="No-Dialog Δ" colKey="no_dialog" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title="Gameplay delta with all dialog / time-stop freeze frames removed" />
                        <SortTh label="Version Δ" colKey="version" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title="Version-based frame delta (0f for same-ROM comparisons)" />
                        <SortTh label="Optimised Δ" colKey="optimised" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title="Optimised movement / routing / tech delta (Visit Δ − Version Δ)" />
                        <SortTh label="Divergence" colKey="peak" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} title="Sort by peak 3D Mario separation" />
                        {hasUnmerged && (
                          <SortTh label="Unmerged" colKey="unmerged" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} title="Sort by verified unmerged frame savings" />
                        )}
                        <th>Watch</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredStars.map((s) => {
                        const divTags = summarizeDivergence(s.divergence);
                        const unmList = (s.unmerged_ids || []).map((id) => unmergedById[id]).filter(Boolean);
                        const primaryUnm = unmList[0] || null;
                        const isSelected = dualState?.starKey === s.key;
                        const noDlg = s.delta.no_dialog ?? s.delta.gp;
                        const verDelta = s.delta.version ?? 0;
                        const optDelta = s.delta.optimised ?? s.delta.gp;
                        const isHot = isSameRom ? optDelta !== 0 : optDelta > 20;
                        return (
                          <tr
                            key={s.key}
                            data-star-key={s.key}
                            className={[
                              isSelected && 'row-selected',
                              s.is_grand_star && 'row-grand',
                              isHot && 'row-hot',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                          >
                            <td className="num mono muted">
                              {s.is_grand_star ? '★121' : s.index}
                            </td>
                            <td>
                              <div className="star-cell-main">
                                <span className="course-tag mono">{s.course}</span>
                                <b>{s.star_label}</b>
                              </div>
                              <div className="small muted mono">
                                {s.key} · L{s.level}A{s.area}
                              </div>
                            </td>
                            <td className="num mono">
                              <div>{s.jp.star_frame.toLocaleString('en-US')}</div>
                              <div className="small muted">
                                gp {s.jp.gp ?? '—'}
                                {s.jp.sel ? ` · sel ${s.jp.sel}` : ''}
                              </div>
                            </td>
                            <td className="num mono">
                              <div>{s.us.star_frame.toLocaleString('en-US')}</div>
                              <div className="small muted">
                                gp {s.us.gp ?? '—'}
                                {s.us.sel ? ` · sel ${s.us.sel}` : ''}
                              </div>
                            </td>
                            <td className="num mono">
                              <span className={`delta-chip ${deltaClass(s.delta.gp)}`}>
                                {fmtSigned(s.delta.gp)}
                              </span>
                              {s.jp.sel_pad !== 0 && !isSameRom && (
                                <div className="small pos-warn">sel {fmtSigned(s.jp.sel_pad)}</div>
                              )}
                            </td>
                            <td className="num mono" title={`Visit ${fmtSigned(s.delta.gp)} minus Dialog ${fmtSigned(s.delta.dialog)}`}>
                              <span className={`delta-chip ${deltaClass(noDlg)}`}>
                                {fmtSigned(noDlg)}
                              </span>
                              {s.delta.dialog !== 0 && (
                                <div className="small muted">dlg {fmtSigned(s.delta.dialog)}</div>
                              )}
                            </td>
                            <td className="num mono" title={s.delta.version_note || 'No ROM-version delta'}>
                              <span className={`delta-chip ver-chip ${deltaClass(verDelta)}`}>
                                {fmtSigned(verDelta)}
                              </span>
                            </td>
                            <td className="num mono" title={`Movement / routing / tech delta (Visit ${fmtSigned(s.delta.gp)} − Version ${fmtSigned(verDelta)})`}>
                              <span className={`delta-chip ${deltaClass(optDelta)}`}>
                                {fmtSigned(optDelta)}
                              </span>
                            </td>
                            <td>
                              <div className="div-tags">
                                {divTags.length > 0 ? (
                                  divTags.map((t, i) => (
                                    <button
                                      key={i}
                                      className={`div-tag-btn kind-${t.kind}`}
                                      onClick={() => openDual(s.key, 'jp-us', null)}
                                      title={`${t.title} — click to inspect side-by-side`}
                                    >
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
                                  <button
                                    className="unm-chip mono"
                                    onClick={() => openDual(s.key, 'unm-jp', primaryUnm.id)}
                                    title={`${primaryUnm.label}: ${primaryUnm.note}`}
                                  >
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
                                <button
                                  className="mini-btn"
                                  onClick={() =>
                                    handleOpenSolo({
                                      file: leftRun.file,
                                      version: leftRun.version,
                                      start: s.jp.spawn_frame ?? Math.max(0, s.jp.star_frame - 300),
                                      land: s.jp.safe_land,
                                      title: `${leftShort}: ${s.course} ${s.star_label}`,
                                    })
                                  }
                                  title={`Open ${leftShort} individually at this star`}
                                  data-testid={`solo-jp-${s.key}`}
                                >
                                  ▶ L
                                </button>
                                <button
                                  className="mini-btn"
                                  onClick={() =>
                                    handleOpenSolo({
                                      file: rightRun.file,
                                      version: rightRun.version,
                                      start: s.us.spawn_frame ?? Math.max(0, s.us.star_frame - 300),
                                      land: s.us.safe_land,
                                      title: `${rightShort}: ${s.course} ${s.star_label}`,
                                    })
                                  }
                                  title={`Open ${rightShort} individually at this star`}
                                  data-testid={`solo-us-${s.key}`}
                                >
                                  ▶ R
                                </button>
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

              {/* Dedicated Unmerged Bankable Pool Table (underneath the normal 121-star table) */}
              {hasUnmerged && (
                <section className="unmerged-section" aria-label="Unmerged verified wins">
                  <div className="section-head">
                    <h2>
                      ⚡ Unmerged Verified Wins ({data.unmerged.length} Frame-0 verified ·{' '}
                      <span className="pos-fast mono">{data.summary.unmerged_raw_save}f</span> pool)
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
                                  {u.frames.toLocaleString('en-US')}f ({u.total_stars}★) · rng {u.end_rng}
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
                                  <button
                                    className="mini-btn primary-tint"
                                    onClick={() => openDual(u.primary_key, 'unm-jp', u.id)}
                                    title={`Watch Unmerged vs ${leftShort} side-by-side`}
                                  >
                                    ◫ vs JP
                                  </button>
                                  <button
                                    className="mini-btn"
                                    onClick={() => openDual(u.primary_key, 'unm-us', u.id)}
                                    title={`Watch Unmerged vs ${rightShort} side-by-side`}
                                  >
                                    ◫ vs US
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

        {askRom && (
          <RomDialog
            version={askRom}
            onCancel={() => setAskRom(null)}
            onDone={() => setAskRom(null)}
          />
        )}
      </div>
    </RomContext.Provider>
  );
}
