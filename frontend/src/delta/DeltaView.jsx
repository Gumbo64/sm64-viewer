import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RomDialog } from '../components/RomGate';
import { RomContext } from '../lib/romContext';
import { VERSIONS, VERSION_LABEL, VERSION_NAME, addRom, storedVersions } from '../lib/roms';
import DualPlayer from './DualPlayer';
import { DEFAULT_SORT_DIR, saveDeltaScroll, takeDeltaScroll } from './deltaState';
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
 * Live Star Frame Delta + Side-by-Side Dual Player + Divergence Highlighter (?delta=1).
 *
 * Shows all 120 stars + Grand Star (#1..#121) comparing the merged JP 120★ master
 * against US 7310M WR with Visit Δ, No-Dialog Δ, Version Δ, and Optimised Δ columns,
 * clickable column-header sorting, verified unmerged wins underneath, solo replay
 * viewing with full Back-button state preservation, and a 0-frame lockstep dual WASM player.
 */
export default function DeltaView({ initialState = {}, onStateChange, onOpenSolo, onBack }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [stored, setStored] = useState([]);
  const [romRevision, setRomRevision] = useState(0);
  const [askRom, setAskRom] = useState(null);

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
      query,
      sortBy,
      sortDir,
      poolOpen,
      starKey: dualState?.starKey || '',
      pair: dualState?.pair || 'jp-us',
      unmergedId: dualState?.unmergedId || '',
      speed: dualSpeed,
    }),
    [query, sortBy, sortDir, poolOpen, dualState, dualSpeed],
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

  // Fetch star_delta.json
  useEffect(() => {
    fetch(`${BASE}delta/star_delta.json`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status} loading delta/star_delta.json`);
        return r.json();
      })
      .then((json) => {
        setData(json);
        setDualState((prev) => {
          if (!prev?.starKey) return null;
          return json.stars?.some((s) => s.key === prev.starKey) ? prev : null;
        });
        const savedScroll = takeDeltaScroll();
        if (savedScroll != null) {
          requestAnimationFrame(() => window.scrollTo(0, savedScroll));
        }
      })
      .catch((e) => setError(String(e?.message ?? e)));
  }, []);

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
  const featuredDivergingKey = useMemo(() => {
    if (!data?.stars?.length) return null;
    const bbh = data.stars.find((s) => s.key === 'BBH:0x01');
    return bbh ? bbh.key : data.stars[0].key;
  }, [data]);

  return (
    <RomContext.Provider value={romCtxValue}>
      <div className="delta-page">
        <header className="delta-topbar">
          <button className="ghost" onClick={onBack}>
            ← Replays
          </button>
          <div className="delta-topbar-title">
            <h1>Live Star Frame Delta</h1>
            <span className="small muted">JP 120★ Master vs US 7310M WR · Version vs Optimised · Side-by-Side</span>
          </div>
          <span className="spacer" />
          <div className="delta-rom-pills">
            {VERSIONS.map((v) =>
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
          {data && (
            <div className="delta-quick-solo">
              <button
                className="mini-btn"
                onClick={() =>
                  handleOpenSolo({
                    file: data.jp_master.file,
                    version: 'jp',
                    start: 0,
                    title: data.jp_master.title,
                  })
                }
                title="Open the full Merged JP 120★ Master solo"
              >
                ▶ JP Master
              </button>
              <button
                className="mini-btn"
                onClick={() =>
                  handleOpenSolo({
                    file: data.us_ref.file,
                    version: 'us',
                    start: 0,
                    title: data.us_ref.title,
                  })
                }
                title="Open the full US 7310M WR solo"
              >
                ▶ US 7310M
              </button>
            </div>
          )}
        </header>

        <main className="delta-main">
          {error && <div className="card error">{error}</div>}
          {!data && !error && (
            <div className="center-screen">
              <div className="spinner" />
              <p className="muted">Loading star frame delta telemetry…</p>
            </div>
          )}

          {data && (
            <>
              {/* Summary KPI Cards */}
              <section className="kpi-grid" aria-label="Run summary">
                <div className="kpi-card">
                  <div className="kpi-label">Merged JP 120★ Master</div>
                  <div className="kpi-val mono">
                    {data.jp_master.frames.toLocaleString('en-US')}f
                    <span className="kpi-sub"> ({fmtTime(data.jp_master.frames)})</span>
                  </div>
                  <div className="small muted mono">
                    120★ @ f{data.jp_master.star_120_frame.toLocaleString('en-US')} · Grand @ f
                    {data.jp_master.grand_star_frame.toLocaleString('en-US')}
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-label">US 7310M WR Reference</div>
                  <div className="kpi-val mono">
                    {data.us_ref.frames.toLocaleString('en-US')}f
                    <span className="kpi-sub"> ({fmtTime(data.us_ref.frames)})</span>
                  </div>
                  <div className="small muted mono">
                    Total Δ:{' '}
                    <b className={deltaClass(data.summary.total_delta)}>
                      {fmtSigned(data.summary.total_delta)} ({(data.summary.total_delta / 30).toFixed(1)}s)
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
                    GP {fmtSigned(data.summary.gp_delta)} · Dialog {fmtSigned(data.summary.dialog_delta)} · Sel{' '}
                    {fmtSigned(data.summary.sel_pad_total)} · Hub {fmtSigned(data.summary.hub_delta)}
                  </div>
                </div>

                <div className="kpi-card kpi-unmerged">
                  <div className="kpi-label">Unmerged Verified Win Pool</div>
                  <div className="kpi-val mono pos-fast">
                    {data.summary.unmerged_raw_save}f
                    <span className="kpi-sub"> across {data.summary.unmerged_count} wins</span>
                  </div>
                  <div className="small muted mono">
                    Projected if banked: {data.summary.projected_after_unmerged.toLocaleString('en-US')}f (
                    {fmtSigned(data.summary.projected_after_unmerged - data.us_ref.frames)} vs WR)
                  </div>
                  <div className="kpi-chips">
                    {data.unmerged.slice(0, 5).map((u) => (
                      <button
                        key={u.id}
                        className="unm-chip mono"
                        onClick={() => openDual(u.primary_key, 'unm-jp', u.id)}
                        title={`Compare ${u.label} side-by-side against Merged JP`}
                      >
                        ⚡ {u.label.split(' (')[0]} {u.save_frames}f
                      </button>
                    ))}
                  </div>
                </div>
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
                        — Play JP Master, US 7310M, and Unmerged wins simultaneously with live divergence highlighting.
                      </span>
                    </div>
                    <div className="row tight">
                      {featuredDivergingKey && (
                        <button
                          className="primary"
                          onClick={() => openDual(featuredDivergingKey, 'jp-us', null)}
                          data-testid="launch-dual-btn"
                        >
                          ◫ Launch Side-by-Side (BBH:S1)
                        </button>
                      )}
                      {data.unmerged[0] && (
                        <button
                          onClick={() => openDual(data.unmerged[0].primary_key, 'unm-jp', data.unmerged[0].id)}
                        >
                          ⚡ Watch {data.unmerged[0].label.split(' (')[0]} ({data.unmerged[0].save_frames}f) vs JP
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
                  placeholder="Filter course or star (e.g. BBH, BoB, CotMC, THI)…"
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
                    All Stars ({filteredStars.length} of {data.stars.length}) — Merged JP vs US 7310M
                  </h2>
                  <span className="small muted mono">Generated {data.generated_at}</span>
                </div>
                <div className="delta-table-wrap">
                  <table className="delta-table" data-testid="star-delta-table">
                    <thead>
                      <tr>
                        <SortTh label="#" colKey="index" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title="Sort by run order (#1–#121)" />
                        <SortTh label="Course & Star" colKey="course" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} title="Sort alphabetically by course and star" />
                        <SortTh label="JP Frame" colKey="jp" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title="Sort by JP star-grab frame" />
                        <SortTh label="US Frame" colKey="us" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title="Sort by US star-grab frame" />
                        <SortTh label="Visit Δ" colKey="gp" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title="Total gameplay visit delta (JP − US)" />
                        <SortTh label="No-Dialog Δ" colKey="no_dialog" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title="Gameplay delta with all dialog / time-stop freeze frames removed" />
                        <SortTh label="Version Δ" colKey="version" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title="Version-based frame delta (dialogue lengths, JRB no-box, CotMC DIALOG_011, RR flipped wall list, etc.)" />
                        <SortTh label="Optimised Δ" colKey="optimised" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} num title="Optimised movement / routing / tech delta (Visit Δ − Version Δ)" />
                        <SortTh label="Divergence" colKey="peak" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} title="Sort by peak 3D Mario separation" />
                        <SortTh label="Unmerged" colKey="unmerged" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} title="Sort by verified unmerged frame savings" />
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
                        return (
                          <tr
                            key={s.key}
                            data-star-key={s.key}
                            className={[
                              isSelected && 'row-selected',
                              s.is_grand_star && 'row-grand',
                              optDelta > 20 && 'row-hot',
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
                              {s.jp.sel_pad !== 0 && (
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
                            <td className="num mono" title={s.delta.version_note || 'No JP/US ROM-version delta'}>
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
                            <td>
                              <div className="action-btns">
                                <button
                                  className="mini-btn primary-tint"
                                  onClick={() => openDual(s.key, 'jp-us', primaryUnm?.id ?? null)}
                                  title="Play JP Master vs US 7310M side-by-side"
                                  data-testid={`dual-btn-${s.key}`}
                                >
                                  ◫ Dual
                                </button>
                                <button
                                  className="mini-btn"
                                  onClick={() =>
                                    handleOpenSolo({
                                      file: data.jp_master.file,
                                      version: 'jp',
                                      start: s.jp.spawn_frame ?? Math.max(0, s.jp.star_frame - 300),
                                      land: s.jp.safe_land,
                                      title: `JP Master: ${s.course} ${s.star_label}`,
                                    })
                                  }
                                  title="Open Merged JP Master individually at this star"
                                  data-testid={`solo-jp-${s.key}`}
                                >
                                  ▶ JP
                                </button>
                                <button
                                  className="mini-btn"
                                  onClick={() =>
                                    handleOpenSolo({
                                      file: data.us_ref.file,
                                      version: 'us',
                                      start: s.us.spawn_frame ?? Math.max(0, s.us.star_frame - 300),
                                      land: s.us.safe_land,
                                      title: `US 7310M: ${s.course} ${s.star_label}`,
                                    })
                                  }
                                  title="Open US 7310M WR individually at this star"
                                  data-testid={`solo-us-${s.key}`}
                                >
                                  ▶ US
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
              {data.unmerged.length > 0 && (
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
                                    title="Watch Unmerged vs Merged JP side-by-side"
                                  >
                                    ◫ vs JP
                                  </button>
                                  <button
                                    className="mini-btn"
                                    onClick={() => openDual(u.primary_key, 'unm-us', u.id)}
                                    title="Watch Unmerged vs US 7310M side-by-side"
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
