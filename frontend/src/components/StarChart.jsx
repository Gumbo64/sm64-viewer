import { useEffect, useMemo, useRef, useState } from 'react';

const BASE = import.meta.env.BASE_URL.replace(/\/?$/, '/');
const POLL_MS = 5000;
const H = 240;
const PAD = { l: 40, r: 16, t: 34, b: 34 };

/** Fetches a campaign's progress file (tools/seg120/progress_json.py) and re-reads it every few seconds. */
function useProgress(file) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch(`${BASE}replays/${file}`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((d) => alive && (setData(d), setError(null)))
        .catch((e) => alive && setError(String(e.message ?? e)));
    load();
    const t = setInterval(load, POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [file]);
  return [data, error];
}

function useWidth() {
  const ref = useRef(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    if (!ref.current) return undefined;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.floor(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

const fmtTime = (iso) =>
  iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

function niceStep(span, target) {
  const raw = span / target;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? raw;
}

/**
 * Stars over samples (emulator frames searched) for a campaign, live: a step line, dashed vertical lines where a
 * Bowser key was taken or a cap switch pressed, and a crosshair whose tooltip gives the samples, stars, wall time
 * and campaign step at the cursor.
 */
export default function StarChart({ file, total = 120, onHover }) {
  const [data, error] = useProgress(file);
  const [ref, w] = useWidth();
  const [hover, setHover] = useState(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const pts = data?.points ?? [];
  const xMax = Math.max(1e-6, data?.samples ?? 0);
  const iw = w - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const x = (n) => PAD.l + (n / xMax) * iw;
  const y = (s) => PAD.t + ih - (s / total) * ih;

  const path = useMemo(() => {
    if (!pts.length) return '';
    let d = `M${x(pts[0][0])},${y(pts[0][1])}`;
    for (let i = 1; i < pts.length; i++) d += `H${x(pts[i][0])}V${y(pts[i][1])}`;
    return d;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pts, w, xMax, total]);

  const xs = niceStep(xMax, Math.max(3, Math.floor(iw / 90)));
  const xTicks = [];
  for (let v = 0; v <= xMax + 1e-9; v += xs) xTicks.push(v);
  const yTicks = [0, 20, 40, 60, 80, 100, 120].filter((v) => v <= total);

  // The point in force at sample count n: the last one at or before it.
  const at = (n) => {
    let p = pts[0];
    for (const q of pts) {
      if (q[0] <= n) p = q;
      else break;
    }
    return p;
  };
  const onMove = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    if (px < PAD.l || px > PAD.l + iw || !pts.length) {
      setHover(null);
      onHover?.(null);
      return;
    }
    const n = ((px - PAD.l) / iw) * xMax;
    const p = at(n);
    setHover({ n, p, px });
    onHover?.(p);
  };

  const age = data ? Math.max(0, Math.round(now / 1000 - data.state_mtime)) : null;
  const ageText = age == null ? '—' : age < 120 ? `${age}s ago` : age < 7200 ? `${Math.round(age / 60)} min ago` : `${Math.round(age / 3600)} h ago`;
  const events = data?.events ?? [];

  return (
    <div className="star-chart" ref={ref}>
      <div className="star-chart-head">
        <b>Stars by samples searched</b>
        <span className="live small">
          <span className={`dot${data?.live ? ' on' : ''}`} />
          {data ? `${data.live ? 'live' : 'not running'} · step ${data.step} · updated ${ageText}` : error ? `no data (${error})` : 'loading…'}
        </span>
      </div>
      {data && (
        <svg width={w} height={H} role="img" aria-label={`Stars collected against emulator frames searched: ${data.stars} stars after ${data.samples.toFixed(1)} B frames`} onMouseMove={onMove} onMouseLeave={() => (setHover(null), onHover?.(null))}>
          {yTicks.map((v) => (
            <g key={`y${v}`}>
              <line className="sc-grid" x1={PAD.l} x2={PAD.l + iw} y1={y(v)} y2={y(v)} />
              <text className="sc-tick" x={PAD.l - 6} y={y(v) + 4} textAnchor="end">
                {v}
              </text>
            </g>
          ))}
          {xTicks.map((v) => (
            <text key={`x${v}`} className="sc-tick" x={x(v)} y={PAD.t + ih + 16} textAnchor="middle">
              {+v.toFixed(2)}
            </text>
          ))}
          <text className="sc-tick" x={PAD.l + iw} y={H - 2} textAnchor="end">
            B emulator frames searched →
          </text>
          {events.map((e, i) => (
            <g key={`e${i}`} className={`sc-event ${e.kind}`}>
              <title>{`${e.label}: step ${e.step}, ${e.n.toFixed(2)} B frames, ${fmtTime(e.t)}`}</title>
              <line x1={x(e.n)} x2={x(e.n)} y1={PAD.t - 4} y2={PAD.t + ih} />
              <text x={x(e.n) + 3} y={PAD.t - 8 - (i % 2) * 11}>
                {e.label}
              </text>
            </g>
          ))}
          <path className="sc-line" d={path} />
          {hover && (
            <g className="sc-hover">
              <line x1={hover.px} x2={hover.px} y1={PAD.t} y2={PAD.t + ih} />
              <circle cx={hover.px} cy={y(hover.p[1])} r={4} />
            </g>
          )}
        </svg>
      )}
      {hover && (
        <div className="sc-tip small" style={{ left: Math.min(hover.px + 12, w - 190), top: PAD.t + 6 }}>
          <div>
            <b>{hover.p[1]}</b> stars
          </div>
          <div>{hover.n.toFixed(2)} B frames searched</div>
          <div>{fmtTime(hover.p[2])}</div>
          <div className="muted">since step {hover.p[3]}</div>
        </div>
      )}
      {data && (
        <p className="muted small tl-note">
          {data.stars} of {total} stars and {data.keys} keys after {data.samples.toFixed(1)} B emulator frames searched. Dashed lines: Bowser keys and cap switches.
          Hover the chart to see the board below as it was then.
          Re-read every {POLL_MS / 1000} s.
        </p>
      )}
    </div>
  );
}
