import { useMemo, useState } from 'react';
import { fmtSec, fmtVis, viDelta } from './deltaState';

const viClass = (n) => (n == null || n === 0 ? 'pos-tie' : n < 0 ? 'pos-fast' : 'pos-slow');

/**
 * Diverging per-visit ΔVI bar chart (V000..V099): bars below the zero line = Left faster
 * (fewer real-N64 VIs), above = Left slower. Hover for the numbers, click to select a visit.
 */
export function ViVisitBar({ visits, selected, onSelect, leftShort, rightShort }) {
  const [hover, setHover] = useState(null);
  const W = 1000;
  const H = 120;
  const mid = H / 2;
  const maxAbs = Math.max(4, ...visits.map((v) => Math.abs(v.d_vis)));
  const slot = W / Math.max(1, visits.length);
  const bw = Math.max(2, slot - 2); // 2px surface gap between adjacent bars
  const scale = (mid - 8) / maxAbs;
  const hv = hover != null ? visits[hover] : null;
  return (
    <div className="vi-bar-wrap" data-testid="vi-visit-bar">
      <div className="vi-bar-head small muted">
        <span>
          ΔVIs per visit ({leftShort} − {rightShort}) · <span className="vi-swatch fast" aria-hidden="true" /> ▼ {leftShort} faster ·{' '}
          <span className="vi-swatch slow" aria-hidden="true" /> ▲ {leftShort} slower
        </span>
        <span className="mono">
          {hv
            ? `${hv.visit} ${hv.course}: ${fmtVis(hv.d_vis)} VIs (${fmtSec(hv.d_vis)}) · L ${hv.left.vis.toLocaleString('en-US')} / R ${hv.right.vis.toLocaleString('en-US')}`
            : `±${maxAbs} VIs scale · click a bar to select the visit`}
        </span>
      </div>
      <svg className="vi-bar-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Per-visit VI delta chart">
        <line x1="0" x2={W} y1={mid} y2={mid} className="vi-bar-axis" />
        {visits.map((v, i) => {
          const h = Math.max(v.d_vis === 0 ? 0 : 2, Math.abs(v.d_vis) * scale);
          const y = v.d_vis > 0 ? mid - h : mid;
          const isSel = v.visit === selected;
          return (
            <g key={v.visit}>
              <rect
                x={i * slot}
                y={0}
                width={slot}
                height={H}
                className={`vi-bar-hit${isSel ? ' selected' : ''}`}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
                onClick={() => onSelect(v)}
              >
                <title>{`${v.visit} ${v.course}: ${fmtVis(v.d_vis)} VIs (${fmtSec(v.d_vis)}), Δlag ${fmtVis(v.d_lag_vis)}, Δframes ${fmtVis(v.d_frames)}`}</title>
              </rect>
              {v.d_vis !== 0 && (
                <rect
                  x={i * slot + (slot - bw) / 2}
                  y={y}
                  width={bw}
                  height={h}
                  rx="2"
                  className={`vi-bar ${viClass(v.d_vis)}${isSel ? ' selected' : ''}`}
                  pointerEvents="none"
                />
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/**
 * Lag sparkline for one visit: extra VIs per frame bucket (vi_delta − 2) for Left (top) and Right (bottom),
 * so lag clusters on either side are visible at a glance.
 */
export function LagSparkline({ visit, leftLag, rightLag, leftShort, rightShort }) {
  const W = 1000;
  const ROW = 34;
  const cols = 250;
  const rows = useMemo(() => {
    if (!visit) return null;
    const bucket = (lag, side) => {
      const f0 = side.start_frame;
      const len = Math.max(1, side.end_frame - side.start_frame);
      const out = new Array(cols).fill(0);
      if (!lag) return { out, len };
      for (let r = 0; r < len; r++) {
        const extra = viDelta(lag, f0 + r) - 2;
        if (extra > 0) out[Math.min(cols - 1, Math.floor((r / len) * cols))] += extra;
      }
      return { out, len };
    };
    return { l: bucket(leftLag, visit.left), r: bucket(rightLag, visit.right) };
  }, [visit, leftLag, rightLag]);
  if (!rows) return null;
  const maxV = Math.max(1, ...rows.l.out, ...rows.r.out);
  const bar = (vals, y0, cls) =>
    vals.map((v, i) =>
      v > 0 ? (
        <rect key={i} x={(i / cols) * W} y={y0 + ROW - 2 - (v / maxV) * (ROW - 6)} width={Math.max(1.5, W / cols - 1)} height={(v / maxV) * (ROW - 6)} className={cls} />
      ) : null,
    );
  return (
    <div className="lag-spark" data-testid="lag-sparkline">
      <div className="lag-spark-labels small mono">
        <span title={`${leftShort}: ${visit.left.spikes} lag frames (vi_delta ≥ 3), max ${visit.left.max_vi_delta} VIs/frame`}>
          L {leftShort} · {visit.left.lag_vis} lag VIs · {visit.left.spikes} spikes
        </span>
        <span title={`${rightShort}: ${visit.right.spikes} lag frames (vi_delta ≥ 3), max ${visit.right.max_vi_delta} VIs/frame`}>
          R {rightShort} · {visit.right.lag_vis} lag VIs · {visit.right.spikes} spikes
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${ROW * 2 + 4}`} preserveAspectRatio="none" className="lag-spark-svg" role="img" aria-label="Per-frame lag VIs over the visit">
        <rect x="0" y="0" width={W} height={ROW} className="lag-row-bg" />
        <rect x="0" y={ROW + 4} width={W} height={ROW} className="lag-row-bg" />
        {bar(rows.l.out, 0, 'lag-bar-l')}
        {bar(rows.r.out, ROW + 4, 'lag-bar-r')}
      </svg>
    </div>
  );
}

function ViSortTh({ label, colKey, sortBy, sortDir, onSort, num = false, title }) {
  const active = sortBy === colKey;
  const arrow = active ? (sortDir === 'asc' ? '▲' : '▼') : '↕';
  return (
    <th className={`sortable${num ? ' num' : ''}`} aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className={`th-sort-btn${active ? ' active' : ''}`} onClick={() => onSort(colKey)} title={title || `Sort by ${label}`} data-testid={`vi-sort-${colKey}`}>
        <span>{label}</span>
        <span className="sort-arrow" aria-hidden="true">
          {arrow}
        </span>
      </button>
    </th>
  );
}

/** Per-visit deterministic VI comparison table. */
export function ViVisitTable({ rows, total, selected, nowPlaying, onSelect, onWatch, sortBy, sortDir, onSort, leftShort, rightShort }) {
  return (
    <div className="delta-table-wrap">
      <table className="delta-table vi-table" data-testid="vi-visit-table">
        <thead>
          <tr>
            <ViSortTh label="Visit" colKey="idx" sortBy={sortBy} sortDir={sortDir} onSort={onSort} title="Sort by run order (V000–V099)" />
            <ViSortTh label="Course" colKey="course" sortBy={sortBy} sortDir={sortDir} onSort={onSort} />
            <th className="num">{leftShort} VIs (lag)</th>
            <th className="num">{rightShort} VIs (lag)</th>
            <ViSortTh label="|ΔVIs|" colKey="abs" sortBy={sortBy} sortDir={sortDir} onSort={onSort} num title="Sort by absolute VI difference" />
            <ViSortTh label="ΔVIs" colKey="dvis" sortBy={sortBy} sortDir={sortDir} onSort={onSort} num title={`Signed VI delta (${leftShort} − ${rightShort})`} />
            <th className="num">Δsec</th>
            <th className="num">ΔFrames</th>
            <ViSortTh label="ΔLag" colKey="dlag" sortBy={sortBy} sortDir={sortDir} onSort={onSort} num title="Lag VIs delta (VIs beyond 2 per frame)" />
            <th>Watch</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((v) => (
            <tr
              key={v.visit}
              data-visit={v.visit}
              className={[v.visit === selected && 'row-selected', v.d_vis !== 0 && 'row-hot'].filter(Boolean).join(' ')}
              onClick={(e) => {
                if (!e.target.closest('button')) onSelect(v);
              }}
            >
              <td className="mono">
                <button className="link mono" onClick={() => onSelect(v)} title="Select this visit">
                  {v.visit}
                </button>
              </td>
              <td>
                <span className="course-tag mono">{v.course}</span>
                {nowPlaying && v.visit === selected && <span className="now-playing">NOW PLAYING</span>}
                {v.is_100c && <span className="small muted"> 100c</span>}
                {v.star_keys?.length > 0 && <div className="small muted mono">{v.star_keys.join(', ')}</div>}
              </td>
              <td className="num mono">
                {v.left.vis.toLocaleString('en-US')} <span className="small muted">({v.left.lag_vis})</span>
                {v.left.spikes > 0 && (
                  <div className="small">
                    <span className="lag-badge" title={`${v.left.spikes} lag frames (vi_delta ≥ 3), max ${v.left.max_vi_delta} VIs in one frame`}>
                      ⚠ {v.left.spikes} spikes · max {v.left.max_vi_delta}
                    </span>
                  </div>
                )}
              </td>
              <td className="num mono">
                {v.right.vis.toLocaleString('en-US')} <span className="small muted">({v.right.lag_vis})</span>
                {v.right.spikes > 0 && (
                  <div className="small">
                    <span className="lag-badge" title={`${v.right.spikes} lag frames (vi_delta ≥ 3), max ${v.right.max_vi_delta} VIs in one frame`}>
                      ⚠ {v.right.spikes} spikes · max {v.right.max_vi_delta}
                    </span>
                  </div>
                )}
              </td>
              <td className="num mono">{Math.abs(v.d_vis)}</td>
              <td className="num mono">
                <span className={`delta-chip ${viClass(v.d_vis)}`}>{fmtVis(v.d_vis)}</span>
              </td>
              <td className={`num mono ${viClass(v.d_vis)}`}>{fmtSec(v.d_vis)}</td>
              <td className={`num mono ${viClass(v.d_frames)}`}>{fmtVis(v.d_frames)}f</td>
              <td className={`num mono ${viClass(v.d_lag_vis)}`}>{fmtVis(v.d_lag_vis)}</td>
              <td>
                <button
                  className="mini-btn primary-tint"
                  disabled={!v.primary_star_key}
                  onClick={() => onWatch(v)}
                  title={v.primary_star_key ? `Play ${v.primary_star_key} side-by-side (VI-paced)` : 'No star in this visit'}
                  data-testid={`vi-dual-btn-${v.visit}`}
                >
                  ◫ Dual
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted">
        Showing {rows.length} of {total} visits · deterministic libmupen64plus (RandomizeInterrupt=False, HLE RSP + null GFX) · 60 VIs = 1 s.
      </p>
    </div>
  );
}
