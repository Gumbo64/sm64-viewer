import { useMemo, useState } from 'react';
import { formatClock, formatNum } from './api';

const DGT_LIST = ['-1', '-2', '-4', '-8', '-16', '-32', '-64'];

const FILTERS = [
  ['all', 'All'],
  ['gated', 'Gated Only'],
  ['rng', 'RNG Gates'],
  ['gt', 'GT Gates'],
  ['gt1', 'GT-1 Fragile'],
  ['special', 'Special (Cam/Warp/Slot)'],
  ['manip', '0f Manips'],
];

function rngBadgeTone(cls) {
  if (cls === 'Needle / Exact') return 'gate-needle';
  if (cls === 'Tight Basin') return 'gate-tight';
  if (cls === 'Wide Basin') return 'gate-wide';
  return 'gate-inv';
}

function gtBadgeTone(cls) {
  if (cls === 'GT-64 Locked') return 'gate-gt64';
  if (cls === 'GT-1 Fragile') return 'gate-gt1';
  if (cls && cls !== 'GT-Invariant') return 'gate-gt';
  return 'gate-inv';
}

function specialTagLabel(tag) {
  if (tag === 'CAM_FLIP') return 'CAM';
  if (tag === 'DELAYED_WARP') return 'WARP';
  if (tag === 'OBJ_SLOT') return 'SLOT';
  return tag;
}

function formatDelta(d) {
  if (d == null) return '—';
  if (d === 0) return '0f';
  return d > 0 ? `+${d}f` : `${d}f`;
}

function deltaToneClass(d) {
  if (d == null || d === 0) return 'oss2-muted';
  return d < 0 ? 'vg-delta-good' : 'vg-delta-bad';
}

/** Group consecutive invariant rows into collapsible blocks when `collapseInvariant` is ON. */
function groupCollapsibleRows(items, collapseInvariant) {
  if (!collapseInvariant) {
    return items.map((item) => ({ type: 'item', item }));
  }
  const out = [];
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    if (buf.length === 1) {
      out.push({ type: 'item', item: buf[0] });
    } else {
      const first = buf[0];
      const last = buf[buf.length - 1];
      const id = `grp:${first._key}:${last._key}`;
      out.push({ type: 'group', id, items: buf, first, last });
    }
    buf = [];
  };
  for (const item of items) {
    if (item.is_invariant) {
      buf.push(item);
    } else {
      flush();
      out.push({ type: 'item', item });
    }
  }
  flush();
  return out;
}

function DgtMiniMatrix({ dgt }) {
  if (!dgt) return <span className="oss2-muted">—</span>;
  return (
    <span className="vg-dgt-matrix" title="dgt offsets: -1, -2, -4, -8, -16, -32, -64 (green=pass, red=fail)">
      {DGT_LIST.map((k) => {
        const ok = dgt[k] !== false;
        return (
          <span
            key={k}
            className={`vg-dgt-cell ${ok ? 'pass' : 'fail'}`}
            title={`dgt=${k}: ${ok ? 'PASS' : 'FAIL'}`}
          >
            {k.slice(1)}
          </span>
        );
      })}
    </span>
  );
}

function GateBadges({ v, compact = false }) {
  if (!v) return <span className="oss2-muted">—</span>;
  const hasRng = v.rng_class && v.rng_class !== 'Invariant';
  const hasGt = v.gt_class && v.gt_class !== 'GT-Invariant';
  const tags = v.special_tags || [];
  if (!hasRng && !hasGt && !tags.length) {
    return <span className="vg-badge gate-inv">Invariant</span>;
  }
  return (
    <span className="vg-badge-row">
      {hasRng && (
        <span className={`vg-badge ${rngBadgeTone(v.rng_class)}`} title={`RNG: ${v.rng_class} (${v.rng_precision})`}>
          RNG {compact ? v.rng_class.split(' ')[0] : v.rng_precision}
        </span>
      )}
      {hasGt && (
        <span className={`vg-badge ${gtBadgeTone(v.gt_class)}`} title={`GT: ${v.gt_class} (${v.gt_precision})`}>
          {v.gt_class === 'GT-64 Locked' ? 'GT-64' : v.gt_class === 'GT-1 Fragile' ? `GT-1 · ${v.gt_precision}` : v.gt_class}
        </span>
      )}
      {tags.map((t) => (
        <span key={t} className="vg-badge gate-special" title={`Structural gate: ${t}`}>
          {specialTagLabel(t)}
        </span>
      ))}
    </span>
  );
}

export default function RouteGatesPanel({
  data,
  loading,
  error,
  romMode = 'jp', // 'jp' | 'us' | 'compare'
  onRomModeChange,
  activeStarId,
  onSelectVisit, // ({ rom, visit, venturiStarId })
  onFocusPoint, // ({ rom, visit, frame, level, area, pos, label, kind })
  onWatchReplay, // ({ rom, visit })
  compact = false,
}) {
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [collapseInvariant, setCollapseInvariant] = useState(true);
  const [expandedGroups, setExpandedGroups] = useState(() => new Set());
  const [expandedKey, setExpandedKey] = useState(null);

  const toggleGroup = (gid) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(gid)) next.delete(gid);
      else next.add(gid);
      return next;
    });
  };

  const activeRoute = romMode === 'us' ? data?.us : data?.jp;
  const summary = activeRoute?.summary;

  // Filtered rows for JP / US single-ROM modes
  const filteredVisits = useMemo(() => {
    if (!activeRoute?.visits) return [];
    const q = search.trim().toLowerCase();
    return activeRoute.visits
      .filter((v) => {
        if (filter === 'gated' && v.is_invariant) return false;
        if (filter === 'rng' && v.rng_invariant) return false;
        if (filter === 'gt' && v.gt_invariant) return false;
        if (filter === 'gt1' && !v.gt1_fragile) return false;
        if (filter === 'special' && !(v.special_tags?.length > 0)) return false;
        if (filter === 'manip' && !(v.manip_spots?.length > 0 || v.rng_lenses?.length > 0)) return false;
        if (q) {
          const hay = [
            v.name,
            v.course,
            v.course_name,
            v.entry_rng,
            v.rng_class,
            v.gt_class,
            ...(v.special_tags || []),
            ...(v.stars || []).map((s) => `${s.star_num} ${s.course_star} ${s.name}`),
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .map((v) => ({ ...v, _key: `${romMode}:v${v.visit_idx}` }));
  }, [activeRoute, filter, search, romMode]);

  // Filtered rows for US vs JP Compare mode
  const filteredCompare = useMemo(() => {
    if (!data?.compare) return [];
    const q = search.trim().toLowerCase();
    return data.compare
      .filter((r) => {
        if (filter === 'gated' && r.is_invariant) return false;
        if (filter === 'rng' && r.us?.rng_class === 'Invariant' && r.jp?.rng_class === 'Invariant') return false;
        if (filter === 'gt' && r.us?.gt_class === 'GT-Invariant' && r.jp?.gt_class === 'GT-Invariant') return false;
        if (filter === 'gt1' && !r.us?.gt1_fragile && !r.jp?.gt1_fragile) return false;
        if (filter === 'special' && !(r.us?.special_tags?.length || r.jp?.special_tags?.length)) return false;
        if (filter === 'manip' && !(r.us?.manip_spots?.length || r.jp?.manip_spots?.length)) return false;
        if (q) {
          const hay = [
            r.course,
            r.course_name,
            r.course_star,
            r.star_name,
            r.us?.entry_rng,
            r.jp?.entry_rng,
            r.us?.rng_class,
            r.jp?.rng_class,
            r.us?.gt_class,
            r.jp?.gt_class,
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .map((r) => ({ ...r, _key: `cmp:${r.key}` }));
  }, [data, filter, search]);

  const groupedVisits = useMemo(
    () => groupCollapsibleRows(filteredVisits, collapseInvariant),
    [filteredVisits, collapseInvariant],
  );
  const groupedCompare = useMemo(
    () => groupCollapsibleRows(filteredCompare, collapseInvariant),
    [filteredCompare, collapseInvariant],
  );

  if (loading && !data) {
    return <div className="vg-empty">Loading US &amp; JP route gate measurements…</div>;
  }
  if (error) {
    return <div className="vg-empty vg-err">⚠ Could not load route gates: {error}</div>;
  }
  if (!data) {
    return <div className="vg-empty">No route gate dataset loaded.</div>;
  }

  const jumpToZeroGtTail = () => {
    const tail = summary?.zero_gt_tail;
    if (!tail || !activeRoute?.visits) return;
    const v = activeRoute.visits[tail.start_visit_idx];
    if (v) {
      setExpandedKey(`${romMode}:v${v.visit_idx}`);
      onSelectVisit?.({ rom: romMode === 'us' ? 'us' : 'jp', visit: v, venturiStarId: v.venturi_star_id });
    }
  };

  const renderVisitRow = (v) => {
    const isSel = expandedKey === v._key || (activeStarId && v.venturi_star_id === activeStarId);
    const isExpanded = expandedKey === v._key;
    const starRange =
      v.stars.length > 1
        ? `#${v.stars[0].star_num}–${v.stars[v.stars.length - 1].star_num}`
        : v.is_grand
          ? 'GRAND'
          : `#${v.stars[0]?.star_num ?? ''}`;
    const rawDelta = romMode === 'us' ? v.jp_delta : v.us_delta;
    const romKey = romMode === 'us' ? 'us' : 'jp';

    return (
      <div key={v._key} className={`vg-row-wrap${isSel ? ' active' : ''}${v.is_invariant ? ' is-inv' : ''}`}>
        <div
          className="vg-row"
          data-testid={`gate-visit-${v.name}`}
          onClick={() => {
            setExpandedKey(isExpanded ? null : v._key);
            onSelectVisit?.({ rom: romKey, visit: v, venturiStarId: v.venturi_star_id });
          }}
          title="Click to sync 3D Route Viewer to this segment & toggle gate details"
        >
          <div className="vg-col-visit">
            <span className="vg-caret">{isExpanded ? '▾' : '▸'}</span>
            <span className="vg-star-num oss2-mono">{starRange}</span>
            <b className="vg-visit-name">{v.name}</b>
            <span className="oss2-muted vg-level-tag">L{v.level}A{v.area}</span>
            {v.in_zero_gt_tail && (
              <span className="vg-badge gate-tail" title="Inside Zero-GT-Gate Endgame Tail (post-SL)">
                0-GT TAIL
              </span>
            )}
          </div>

          <div className="vg-col-gates">
            <GateBadges v={v} compact={compact} />
          </div>

          {!compact && (
            <div className="vg-col-dgt">
              <DgtMiniMatrix dgt={v.dgt_results} />
            </div>
          )}

          {!compact && (
            <div className="vg-col-entry oss2-mono">
              <span title="Entry gRandomSeed16">{v.entry_rng}</span>
              <span className="oss2-muted">gt{v.entry_gt_mod64}</span>
              <span className={v.cam_bit2_toggled ? 'vg-cf-flip' : 'oss2-muted'} title={`sSelectionFlags ${v.cf_entry} → ${v.cf_exit}`}>
                cf:{v.cf_entry}
              </span>
            </div>
          )}

          <div className="vg-col-pins" onClick={(e) => e.stopPropagation()}>
            {v.rng_crit && (
              <button
                className="vg-pin-btn pin-rng"
                data-testid={`pin-rng-${v.name}`}
                title={`Jump 3D camera to RNG critical divergence @ f${v.rng_crit.frame} (${v.rng_crit.reason})`}
                onClick={() =>
                  onFocusPoint?.({
                    rom: romKey,
                    visit: v,
                    frame: v.rng_crit.frame,
                    level: v.rng_crit.level,
                    area: v.rng_crit.area,
                    pos: v.rng_crit.pos,
                    label: `${v.name} RNG crit`,
                    kind: 'rng_crit',
                  })
                }
              >
                🔴 f{v.rng_crit.frame}
              </button>
            )}
            {v.gt_crit && (
              <button
                className="vg-pin-btn pin-gt"
                data-testid={`pin-gt-${v.name}`}
                title={`Jump 3D camera to GT(${v.gt_crit.dgt}) critical divergence @ f${v.gt_crit.frame} (${v.gt_crit.reason})`}
                onClick={() =>
                  onFocusPoint?.({
                    rom: romKey,
                    visit: v,
                    frame: v.gt_crit.frame,
                    level: v.gt_crit.level,
                    area: v.gt_crit.area,
                    pos: v.gt_crit.pos,
                    label: `${v.name} GT(${v.gt_crit.dgt}) crit`,
                    kind: 'gt_crit',
                  })
                }
              >
                🟠 f{v.gt_crit.frame}
              </button>
            )}
            {v.manip_spots?.length > 0 && (
              <button
                className="vg-pin-btn pin-manip"
                data-testid={`pin-manip-${v.name}`}
                title={`Jump to 0f manip spot (${v.manip_spots.length} mined in/before this visit)`}
                onClick={() => {
                  const m = v.manip_spots[0];
                  onFocusPoint?.({
                    rom: romKey,
                    visit: v,
                    frame: m.frame,
                    level: m.level,
                    area: m.area,
                    pos: m.pos,
                    label: `0f ${m.label}`,
                    kind: 'manip',
                  });
                }}
              >
                🟢 0f×{v.manip_spots.length}
              </button>
            )}
            {v.rng_lenses?.length > 0 && !v.manip_spots?.length && (
              <button
                className="vg-pin-btn pin-lens"
                title={`Jump to RngLens choke sphere ${v.rng_lenses[0].name}`}
                onClick={() => {
                  const rl = v.rng_lenses[0];
                  if (rl.center) {
                    onFocusPoint?.({
                      rom: romKey,
                      visit: v,
                      frame: v.spawn_f || v.entry_f,
                      level: rl.level,
                      area: rl.area,
                      pos: rl.center,
                      label: rl.name,
                      kind: 'rng_lens',
                    });
                  }
                }}
              >
                🩵 Lens×{v.rng_lenses.length}
              </button>
            )}
          </div>

          <div className="vg-col-dur oss2-mono">
            <span>{v.duration}f</span>
            <span className={deltaToneClass(rawDelta)} title={romMode === 'us' ? 'JP − US visit duration delta' : 'JP − US visit duration delta'}>
              {formatDelta(rawDelta)}
            </span>
          </div>
        </div>

        {isExpanded && (
          <div className="vg-detail" data-testid={`gate-detail-${v.name}`}>
            <div className="vg-detail-grid">
              <div>
                <div className="vg-detail-label">Stars in Visit</div>
                <div className="vg-detail-val">
                  {v.stars.map((s) => (
                    <div key={s.key}>
                      <b>#{s.star_num} {s.course_star}</b> — {s.name} <span className="oss2-muted oss2-mono">(hit f{formatNum(s.first_hit)})</span>
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <div className="vg-detail-label">Timing &amp; Entry State</div>
                <div className="vg-detail-val oss2-mono">
                  entry f{formatNum(v.entry_f)} ({formatClock(v.entry_f)}) → exit f{formatNum(v.exit_f)} · dur {v.duration}f<br />
                  hub transit {v.hub_transit}f · Act-Select pad {v.act_select_pad}f<br />
                  rng {v.entry_rng} → {v.exit_rng} · gt {v.entry_gt} (mod64={v.entry_gt_mod64}) · cf {v.cf_entry}→{v.cf_exit}
                </div>
              </div>
              <div>
                <div className="vg-detail-label">RNG &amp; GT Precision</div>
                <div className="vg-detail-val">
                  <div><b>RNG:</b> {v.rng_class} ({v.rng_precision})</div>
                  {v.gpu_basin && (
                    <div className="oss2-mono" style={{ color: '#67e8f9', fontSize: 11 }}>
                      GPU Basin: {v.gpu_basin.passing_seeds}/{v.gpu_basin.screened_seeds} ({v.gpu_basin.pass_rate_pct}%) @ f{v.gpu_basin.probe_frame}
                    </div>
                  )}
                  <div><b>GT:</b> {v.gt_class} ({v.gt_precision})</div>
                  <div className="vg-detail-dgt-pills">
                    {DGT_LIST.map((k) => {
                      const ok = v.dgt_results?.[k] !== false;
                      return (
                        <span key={k} className={`vg-dgt-pill ${ok ? 'pass' : 'fail'}`}>
                          dgt{k}: {ok ? '✓' : '✕'}
                        </span>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>

            {(v.rng_crit || v.gt_crit || v.rng_lenses?.length > 0 || v.manip_spots?.length > 0) && (
              <div className="vg-detail-spots">
                {v.rng_crit && (
                  <button
                    className="vg-spot-chip pin-rng"
                    onClick={() =>
                      onFocusPoint?.({
                        rom: romKey,
                        visit: v,
                        frame: v.rng_crit.frame,
                        level: v.rng_crit.level,
                        area: v.rng_crit.area,
                        pos: v.rng_crit.pos,
                        label: `${v.name} RNG crit`,
                        kind: 'rng_crit',
                      })
                    }
                  >
                    🔴 RNG Crit f{v.rng_crit.frame} (+{v.rng_crit.offset_from_entry}f) · L{v.rng_crit.level}A{v.rng_crit.area} · {v.rng_crit.reason}
                  </button>
                )}
                {v.gt_crit && (
                  <button
                    className="vg-spot-chip pin-gt"
                    onClick={() =>
                      onFocusPoint?.({
                        rom: romKey,
                        visit: v,
                        frame: v.gt_crit.frame,
                        level: v.gt_crit.level,
                        area: v.gt_crit.area,
                        pos: v.gt_crit.pos,
                        label: `${v.name} GT(${v.gt_crit.dgt}) crit`,
                        kind: 'gt_crit',
                      })
                    }
                  >
                    🟠 GT({v.gt_crit.dgt}) Crit f{v.gt_crit.frame} (+{v.gt_crit.offset_from_entry}f) · L{v.gt_crit.level}A{v.gt_crit.area} · {v.gt_crit.reason}
                  </button>
                )}
                {(v.rng_lenses || []).map((rl, idx) => (
                  <button
                    key={`${rl.name}-${idx}`}
                    className="vg-spot-chip pin-lens"
                    onClick={() =>
                      rl.center &&
                      onFocusPoint?.({
                        rom: romKey,
                        visit: v,
                        frame: v.spawn_f || v.entry_f,
                        level: rl.level,
                        area: rl.area,
                        pos: rl.center,
                        label: rl.name,
                        kind: 'rng_lens',
                      })
                    }
                  >
                    🩵 RngLens {rl.name} ({rl.scope}) · L{rl.level}A{rl.area} r={rl.radius}u
                    {rl.target_seeds?.length > 0 ? ` · seeds ${rl.target_seeds.slice(0, 3).join(',')}` : ''}
                  </button>
                ))}
                {(v.manip_spots || []).slice(0, 8).map((ms) => (
                  <button
                    key={ms.id}
                    className="vg-spot-chip pin-manip"
                    onClick={() =>
                      onFocusPoint?.({
                        rom: romKey,
                        visit: v,
                        frame: ms.frame,
                        level: ms.level,
                        area: ms.area,
                        pos: ms.pos,
                        label: `0f ${ms.label}`,
                        kind: 'manip',
                      })
                    }
                  >
                    🟢 0f {ms.label} @ f{ms.frame} · L{ms.level}A{ms.area}
                    {ms.delta_rng != null ? ` · Δrng=${ms.delta_rng}` : ''}
                  </button>
                ))}
              </div>
            )}

            {v.notes?.length > 0 && (
              <div className="vg-detail-notes">
                {v.notes.map((n, idx) => (
                  <span key={idx} className="oss2-pill dim">{n}</span>
                ))}
              </div>
            )}

            <div className="vg-detail-actions">
              <button
                className="oss2-btn"
                onClick={() => onSelectVisit?.({ rom: romKey, visit: v, venturiStarId: v.venturi_star_id })}
              >
                🌐 Focus Segment in 3D
              </button>
              {romKey === 'jp' && onWatchReplay && (
                <button
                  className="oss2-btn primary"
                  onClick={() => onWatchReplay({ rom: romKey, visit: v })}
                >
                  ▶ Watch in Replay Viewer (f{v.entry_f})
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderCompareRow = (r) => {
    const isExpanded = expandedKey === r._key;
    return (
      <div key={r._key} className={`vg-row-wrap${r.gate_changed ? ' gate-diff' : ''}${r.is_invariant ? ' is-inv' : ''}`}>
        <div
          className="vg-row vg-row-cmp"
          data-testid={`gate-cmp-${r.course_star}`}
          onClick={() => {
            setExpandedKey(isExpanded ? null : r._key);
            const targetV = r.jp ? data.jp.visits[r.jp.visit_idx] : r.us ? data.us.visits[r.us.visit_idx] : null;
            if (targetV) {
              onSelectVisit?.({ rom: r.jp ? 'jp' : 'us', visit: targetV, venturiStarId: r.venturi_star_id });
            }
          }}
        >
          <div className="vg-col-visit">
            <span className="vg-caret">{isExpanded ? '▾' : '▸'}</span>
            <span className="vg-star-num oss2-mono">#{r.jp?.star_num ?? r.us?.star_num}</span>
            <b className="vg-visit-name">{r.course_star}</b>
            {!compact && <span className="oss2-muted vg-star-sub">{r.star_name}</span>}
            {r.gate_changed && <span className="vg-badge gate-diff-pill">GATE Δ</span>}
          </div>
          <div className="vg-col-cmp-side">
            <span className="vg-rom-tag us">US</span>
            <GateBadges v={r.us} compact />
          </div>
          <div className="vg-col-cmp-side">
            <span className="vg-rom-tag jp">JP</span>
            <GateBadges v={r.jp} compact />
          </div>
          <div className="vg-col-dur oss2-mono">
            <span className={deltaToneClass(r.dur_delta)} title="JP − US visit duration">
              {formatDelta(r.dur_delta)}
            </span>
          </div>
        </div>
        {isExpanded && (
          <div className="vg-detail">
            <div className="vg-detail-grid">
              <div>
                <div className="vg-detail-label">US 7310M (#{r.us?.star_num ?? '—'})</div>
                <div className="vg-detail-val oss2-mono">
                  {r.us ? (
                    <>
                      {r.us.visit_name} · f{formatNum(r.us.entry_f)}–{formatNum(r.us.exit_f)} ({r.us.duration}f)<br />
                      rng {r.us.entry_rng} ({r.us.rng_precision}) · gt%64={r.us.entry_gt_mod64} ({r.us.gt_class})<br />
                      cf {r.us.cf_entry}→{r.us.cf_exit} · hub {r.us.hub_transit}f · actPad {r.us.act_select_pad}f
                    </>
                  ) : '—'}
                </div>
              </div>
              <div>
                <div className="vg-detail-label">JP Live Master (#{r.jp?.star_num ?? '—'})</div>
                <div className="vg-detail-val oss2-mono">
                  {r.jp ? (
                    <>
                      {r.jp.visit_name} · f{formatNum(r.jp.entry_f)}–{formatNum(r.jp.exit_f)} ({r.jp.duration}f)<br />
                      rng {r.jp.entry_rng} ({r.jp.rng_precision}) · gt%64={r.jp.entry_gt_mod64} ({r.jp.gt_class})<br />
                      cf {r.jp.cf_entry}→{r.jp.cf_exit} · hub {r.jp.hub_transit}f · actPad {r.jp.act_select_pad}f
                    </>
                  ) : '—'}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className={`vg-shell${compact ? ' is-compact' : ''}`} data-testid="venturi-gates-panel">
      {/* Top Toolbar: US / JP / Compare Switcher + Summary Strip */}
      <div className="vg-toolbar">
        <div className="vg-mode-switch" role="tablist" aria-label="Route version">
          {[
            ['jp', `JP 120★ (${formatNum(data.jp.frames)}f)`],
            ['us', `US 7310M (${formatNum(data.us.frames)}f)`],
            ['compare', 'US vs JP Compare'],
          ].map(([k, label]) => (
            <button
              key={k}
              role="tab"
              aria-selected={romMode === k}
              className={`oss2-tab${romMode === k ? ' active' : ''}`}
              data-testid={`gates-mode-${k}`}
              onClick={() => onRomModeChange?.(k)}
            >
              {label}
            </button>
          ))}
        </div>

        {summary && (
          <div className="vg-summary-cards">
            <span className="vg-stat-chip">
              <b>{summary.stars_total}★+G</b> <span className="oss2-muted">({summary.visits_total}v)</span>
            </span>
            <span className="vg-stat-chip tone-rng" title={`Needle: ${summary.rng_needle}, Tight: ${summary.rng_tight}, Wide: ${summary.rng_wide}`}>
              🔴 <b>{summary.rng_gates}</b> RNG <span className="oss2-muted">({summary.rng_needle} needle)</span>
            </span>
            <span className="vg-stat-chip tone-gt1">
              🟠 <b>{summary.gt1_fragile}</b> GT-1
            </span>
            <span className="vg-stat-chip tone-gt64">
              🟣 <b>{summary.gt64_locked}</b> GT-64
            </span>
            <span className="vg-stat-chip tone-inv">
              🟢 <b>{summary.invariant_visits}</b> Invariant <span className="oss2-muted">({summary.invariant_stars}★)</span>
            </span>
            {summary.zero_gt_tail && (
              <button
                className="vg-stat-chip tone-tail clickable"
                onClick={jumpToZeroGtTail}
                title={`Click to jump to Zero-GT-Gate Endgame Tail starting at ${summary.zero_gt_tail.start_visit_name} (f${formatNum(summary.zero_gt_tail.start_frame)} → f${formatNum(summary.zero_gt_tail.end_frame)})`}
              >
                ✨ Zero-GT Tail: after {summary.zero_gt_tail.after_visit_name} · {summary.zero_gt_tail.stars_count}★ ({formatNum(summary.zero_gt_tail.frames)}f)
              </button>
            )}
          </div>
        )}
      </div>

      {/* Filter Chips + Search + Collapsible Invariant Toggle */}
      <div className="vg-controls">
        <div className="vg-filter-chips">
          {FILTERS.map(([k, label]) => (
            <button
              key={k}
              className={`oss2-filter-chip${filter === k ? ' active' : ''}`}
              data-testid={`gates-filter-${k}`}
              onClick={() => setFilter(k)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="vg-controls-right">
          <label className="oss2-check vg-collapse-check">
            <input
              type="checkbox"
              checked={collapseInvariant}
              onChange={(e) => setCollapseInvariant(e.target.checked)}
              data-testid="gates-collapse-invariant"
            />
            Collapse invariant stars
          </label>
          <input
            className="oss2-input vg-search"
            type="search"
            placeholder="Filter course, star, 0xRNG…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            data-testid="gates-search"
          />
        </div>
      </div>

      {/* Scrollable Table Body */}
      <div className="vg-table-scroll">
        {romMode === 'compare' ? (
          groupedCompare.length === 0 ? (
            <div className="vg-empty">No stars match the current filter.</div>
          ) : (
            groupedCompare.map((entry) => {
              if (entry.type === 'item') return renderCompareRow(entry.item);
              const isOpen = expandedGroups.has(entry.id);
              const sumDelta = entry.items.reduce((acc, it) => acc + (it.dur_delta || 0), 0);
              return (
                <div key={entry.id} className="vg-inv-group">
                  <button
                    className="vg-inv-group-btn"
                    data-testid="gates-inv-group"
                    onClick={() => toggleGroup(entry.id)}
                  >
                    <span>
                      {isOpen ? '▾' : '▸'} <b>{entry.items.length} invariant stars</b> ({entry.first.course_star} → {entry.last.course_star}) · 0 RNG / 0 GT gates
                    </span>
                    <span className="oss2-mono">
                      <span className={deltaToneClass(sumDelta)}>{formatDelta(sumDelta)}</span> · {isOpen ? 'Collapse' : 'Expand'}
                    </span>
                  </button>
                  {isOpen && entry.items.map((it) => renderCompareRow(it))}
                </div>
              );
            })
          )
        ) : groupedVisits.length === 0 ? (
          <div className="vg-empty">No visits match the current filter.</div>
        ) : (
          groupedVisits.map((entry) => {
            if (entry.type === 'item') return renderVisitRow(entry.item);
            const isOpen = expandedGroups.has(entry.id);
            const starCnt = entry.items.reduce((acc, it) => acc + it.stars.length, 0);
            const sumDelta = entry.items.reduce((acc, it) => acc + ((romMode === 'us' ? it.jp_delta : it.us_delta) || 0), 0);
            return (
              <div key={entry.id} className="vg-inv-group">
                <button
                  className="vg-inv-group-btn"
                  data-testid="gates-inv-group"
                  onClick={() => toggleGroup(entry.id)}
                >
                  <span>
                    {isOpen ? '▾' : '▸'} <b>{starCnt} invariant stars</b> ({entry.first.name} → {entry.last.name}) · 0 RNG / 0 GT gates
                  </span>
                  <span className="oss2-mono">
                    <span className={deltaToneClass(sumDelta)}>{formatDelta(sumDelta)}</span> · {isOpen ? 'Collapse' : 'Expand'}
                  </span>
                </button>
                {isOpen && entry.items.map((it) => renderVisitRow(it))}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
