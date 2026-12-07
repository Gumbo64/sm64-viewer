import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RomDialog } from '../components/RomGate';
import { RomContext } from '../lib/romContext';
import { VERSIONS, VERSION_LABEL, VERSION_NAME, addRom, storedVersions } from '../lib/roms';
import DualPlayer from './DualPlayer';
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

/**
 * Live Star Frame Delta + Side-by-Side Dual Player + Divergence Highlighter (?delta=1).
 *
 * Shows all 120 stars + Grand Star (#1..#121) comparing the merged JP 120★ master
 * against US 7310M WR, integrates Frame-0 verified unmerged wins (with Merged /
 * Unmerged / Both filter), lets users open any replay individually, and runs
 * two real SM64 WASM replays side-by-side with divergence highlighting.
 */
export default function DeltaView({ initialStarKey = '', onOpenSolo, onBack }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [stored, setStored] = useState([]);
  const [romRevision, setRomRevision] = useState(0);
  const [askRom, setAskRom] = useState(null);

  // Filters & sorting
  const [viewMode, setViewMode] = useState('both'); // 'both' | 'merged' | 'unmerged'
  const [deltaFilter, setDeltaFilter] = useState('all'); // 'all' | 'diverging' | 'faster' | 'sel' | 'dialog'
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState('order'); // 'order' | 'loss' | 'gain' | 'peak'
  const [poolOpen, setPoolOpen] = useState(true);

  // Active Side-by-Side selection
  const [dualState, setDualState] = useState(null); // { starKey, pair, unmergedId } | null
  const dualAnchorRef = useRef(null);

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
        if (initialStarKey && json.stars?.some((s) => s.key === initialStarKey)) {
          setDualState({ starKey: initialStarKey, pair: 'jp-us', unmergedId: null });
        }
      })
      .catch((e) => setError(String(e?.message ?? e)));
  }, [initialStarKey]);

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
    let list = data.stars.filter((s) => {
      if (viewMode === 'unmerged' && (!s.unmerged_ids || s.unmerged_ids.length === 0)) return false;
      if (deltaFilter === 'diverging' && (s.delta.gp == null || s.delta.gp <= 0) && (s.delta.sel == null || s.delta.sel <= 0)) {
        return false;
      }
      if (deltaFilter === 'faster' && (s.delta.gp == null || s.delta.gp >= 0)) return false;
      if (deltaFilter === 'sel' && (!s.jp.sel_pad || s.jp.sel_pad === 0)) return false;
      if (deltaFilter === 'dialog' && !(s.divergence?.events || []).some((e) => e.kind === 'dialog_tax')) return false;
      if (q) {
        const hay = `${s.index} ${s.key} ${s.course} ${s.course_name} ${s.star_label}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sortBy === 'loss') {
      list = [...list].sort((a, b) => (b.delta.visit_total ?? 0) - (a.delta.visit_total ?? 0));
    } else if (sortBy === 'gain') {
      list = [...list].sort((a, b) => (a.delta.visit_total ?? 0) - (b.delta.visit_total ?? 0));
    } else if (sortBy === 'peak') {
      list = [...list].sort((a, b) => (b.divergence?.max_pos_dist ?? 0) - (a.divergence?.max_pos_dist ?? 0));
    }
    return list;
  }, [data, viewMode, deltaFilter, query, sortBy]);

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
            <span className="small muted">JP 120★ Master vs US 7310M WR · Merged &amp; Unmerged · Side-by-Side</span>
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
                  onOpenSolo({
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
                  onOpenSolo({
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
                    Delta vs WR:{' '}
                    <b className={deltaClass(data.summary.total_delta)}>
                      {fmtSigned(data.summary.total_delta)} ({(data.summary.total_delta / 30).toFixed(1)}s)
                    </b>
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-label">121-Star Phase Breakdown</div>
                  <div className="kpi-pills mono">
                    <span className="pos-fast">Faster: {data.summary.stars_faster}</span>
                    <span className="pos-tie">Tied: {data.summary.stars_tied}</span>
                    <span className="pos-slow">Slower: {data.summary.stars_slower}</span>
                  </div>
                  <div className="small muted mono">
                    GP {fmtSigned(data.summary.gp_delta)} · Sel pads {fmtSigned(data.summary.sel_pad_total)} · Hub{' '}
                    {fmtSigned(data.summary.hub_delta)} · Exit {fmtSigned(data.summary.exit_delta)}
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
                    storedRoms={stored}
                    romRevision={romRevision}
                    onRequestAddRom={(v) => setAskRom(v)}
                    onOpenSolo={onOpenSolo}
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

              {/* Filter Bar: Merged / Unmerged / Both + Delta Filters + Search + Sort */}
              <section className="delta-toolbar" aria-label="Filter and sort stars">
                <div className="seg-group" role="group" aria-label="Merged or unmerged view mode">
                  <button
                    className={`seg-btn${viewMode === 'both' ? ' active' : ''}`}
                    onClick={() => setViewMode('both')}
                    data-testid="filter-both"
                  >
                    Both (Merged + Unmerged)
                  </button>
                  <button
                    className={`seg-btn${viewMode === 'merged' ? ' active' : ''}`}
                    onClick={() => setViewMode('merged')}
                    data-testid="filter-merged"
                  >
                    Merged Only
                  </button>
                  <button
                    className={`seg-btn seg-unm${viewMode === 'unmerged' ? ' active' : ''}`}
                    onClick={() => setViewMode('unmerged')}
                    data-testid="filter-unmerged"
                  >
                    Unmerged Wins ({data.unmerged.length})
                  </button>
                </div>

                <div className="seg-group" role="group" aria-label="Delta filter">
                  <button
                    className={`seg-btn${deltaFilter === 'all' ? ' active' : ''}`}
                    onClick={() => setDeltaFilter('all')}
                  >
                    All ({data.stars.length})
                  </button>
                  <button
                    className={`seg-btn${deltaFilter === 'diverging' ? ' active' : ''}`}
                    onClick={() => setDeltaFilter('diverging')}
                  >
                    Slower / Diverging
                  </button>
                  <button
                    className={`seg-btn${deltaFilter === 'faster' ? ' active' : ''}`}
                    onClick={() => setDeltaFilter('faster')}
                  >
                    JP Faster
                  </button>
                  <button
                    className={`seg-btn${deltaFilter === 'sel' ? ' active' : ''}`}
                    onClick={() => setDeltaFilter('sel')}
                  >
                    Selector Pads
                  </button>
                  <button
                    className={`seg-btn${deltaFilter === 'dialog' ? ' active' : ''}`}
                    onClick={() => setDeltaFilter('dialog')}
                  >
                    Dialog Tax
                  </button>
                </div>

                <input
                  type="search"
                  className="delta-search"
                  placeholder="Filter course or star (e.g. BBH, BoB, CotMC)…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Filter course or star"
                />

                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value)}
                  aria-label="Sort stars"
                  className="small"
                >
                  <option value="order">Sort: Run order (#1–#121)</option>
                  <option value="loss">Sort: Biggest frame loss</option>
                  <option value="gain">Sort: Biggest JP gain</option>
                  <option value="peak">Sort: Peak 3D divergence</option>
                </select>
              </section>

              {/* Dedicated Unmerged Bankable Pool Table */}
              {viewMode !== 'merged' && data.unmerged.length > 0 && (
                <section className="unmerged-section" aria-label="Unmerged verified wins">
                  <div className="section-head">
                    <h2>
                      ⚡ Unmerged Verified Wins ({data.unmerged.length} Frame-0 verified ·{' '}
                      <span className="pos-fast mono">{data.summary.unmerged_raw_save}f</span> pool)
                    </h2>
                    {viewMode === 'both' && (
                      <button className="ghost small" onClick={() => setPoolOpen((o) => !o)}>
                        {poolOpen ? '▾ Hide pool table' : '▸ Show pool table'}
                      </button>
                    )}
                  </div>
                  {(viewMode === 'unmerged' || poolOpen) && (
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
                                      onOpenSolo({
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
                        <th className="num">#</th>
                        <th>Course &amp; Star</th>
                        <th className="num">JP Frame</th>
                        <th className="num">US Frame</th>
                        <th className="num">Visit Δ</th>
                        <th className="num">Cum Δ</th>
                        <th>Divergence Highlights</th>
                        {viewMode !== 'merged' && <th>Unmerged</th>}
                        <th>Watch</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredStars.map((s) => {
                        const divTags = summarizeDivergence(s.divergence);
                        const unmList = (s.unmerged_ids || []).map((id) => unmergedById[id]).filter(Boolean);
                        const primaryUnm = unmList[0] || null;
                        const isSelected = dualState?.starKey === s.key;
                        return (
                          <tr
                            key={s.key}
                            data-star-key={s.key}
                            className={[
                              isSelected && 'row-selected',
                              s.is_grand_star && 'row-grand',
                              s.delta.gp > 20 && 'row-hot',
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
                            <td className={`num mono ${deltaClass(s.delta.cumulative)}`}>
                              {fmtSigned(s.delta.cumulative)}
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
                            {viewMode !== 'merged' && (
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
                                  title="Play JP Master vs US 7310M side-by-side"
                                  data-testid={`dual-btn-${s.key}`}
                                >
                                  ◫ Dual
                                </button>
                                <button
                                  className="mini-btn"
                                  onClick={() =>
                                    onOpenSolo({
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
                                    onOpenSolo({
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
                                {viewMode !== 'merged' && primaryUnm && (
                                  <button
                                    className="mini-btn unm-tint"
                                    onClick={() =>
                                      onOpenSolo({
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
