import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { VERSION_LABEL, VERSION_NAME } from '../lib/roms';

const BASE = import.meta.env.BASE_URL.replace(/\/?$/, '/');
const DUAL_SPEEDS = [0.25, 0.5, 1, 2, 4];

const EVENT_ICON = {
  selector_pad: '⏱',
  first_input_div: '🎮',
  first_pos_div: '📍',
  dialog_tax: '💬',
  peak_pos_div: '🔥',
  star_grab: '★',
};

function fmtSigned(n) {
  if (n == null) return '—';
  return n > 0 ? `+${n}f` : `${n}f`;
}

function posDistance(a, b) {
  if (!a || !b) return null;
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Sample precomputed divergence curve at relative frame `rel`. */
function sampleCurve(curve, rel) {
  if (!curve?.length) return null;
  let best = curve[0];
  for (let i = 0; i < curve.length; i++) {
    if (curve[i][0] <= rel) best = curve[i];
    else break;
  }
  return { rel: best[0], dist: best[1], tsA: !!best[2], tsB: !!best[3], inpDiff: !!best[4] };
}

/** SVG divergence sparkline + dialog heatmap + event pins + live playhead. */
function DivergenceBar({ div, currentRel, onSeekRel }) {
  const visitLen = Math.max(1, div?.visit_len || 1);
  const events = div?.events || [];
  const maxD = Math.max(100, Math.min(2000, div?.max_pos_dist || 100));

  const W = 1000;
  const H = 56;

  const { areaPath, linePath, tsSpans } = useMemo(() => {
    const curve = div?.curve || [];
    if (!curve.length) return { areaPath: '', linePath: '', tsSpans: [] };
    const pts = curve.map(([rel, dist]) => {
      const x = (rel / visitLen) * W;
      const norm = Math.min(1, Math.log1p(dist) / Math.log1p(maxD));
      const y = H - 4 - norm * (H - 12);
      return [x, y];
    });
    const line = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const area = `${line} L${pts[pts.length - 1][0].toFixed(1)},${H - 4} L${pts[0][0].toFixed(1)},${H - 4} Z`;

    const spans = [];
    for (let i = 0; i < curve.length; i++) {
      const [rel, , tsA, tsB] = curve[i];
      if (tsA !== tsB) {
        const nextRel = i + 1 < curve.length ? curve[i + 1][0] : visitLen;
        spans.push({
          x: (rel / visitLen) * W,
          w: Math.max(3, ((nextRel - rel) / visitLen) * W),
          side: tsA ? 'a' : 'b',
        });
      }
    }
    return { areaPath: area, linePath: line, tsSpans: spans };
  }, [div?.curve, visitLen, maxD]);

  const headX = Math.max(0, Math.min(W, (currentRel / visitLen) * W));

  const handleClick = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeekRel(Math.round(frac * visitLen));
  };

  return (
    <div className="div-spark-wrap" title="Divergence timeline (amber/red = 3D position gap, purple = dialog/time-stop mismatch). Click anywhere to seek both replays.">
      <svg
        className="div-spark-svg"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        onClick={handleClick}
        role="img"
        aria-label="Divergence timeline sparkline"
      >
        <defs>
          <linearGradient id="divGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#ef4444" stopOpacity="0.65" />
            <stop offset="65%" stopColor="#f59e0b" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.04" />
          </linearGradient>
        </defs>
        <rect x="0" y="0" width={W} height={H} fill="#0e121b" />
        {/* 20u threshold baseline */}
        <line
          x1="0"
          y1={H - 4 - (Math.log1p(20) / Math.log1p(maxD)) * (H - 12)}
          x2={W}
          y2={H - 4 - (Math.log1p(20) / Math.log1p(maxD)) * (H - 12)}
          stroke="#2a3142"
          strokeDasharray="4 4"
          strokeWidth="1"
        />
        {/* Dialog / time-stop mismatch spans */}
        {tsSpans.map((s, idx) => (
          <rect
            key={idx}
            x={s.x}
            y="2"
            width={s.w}
            height={H - 6}
            fill={s.side === 'a' ? 'rgba(192, 132, 252, 0.36)' : 'rgba(56, 189, 248, 0.32)'}
          />
        ))}
        {/* Position divergence curve */}
        {areaPath && <path d={areaPath} fill="url(#divGrad)" />}
        {linePath && <path d={linePath} fill="none" stroke="#f59e0b" strokeWidth="2" />}
        {/* Divergence event pins */}
        {events.map((ev, i) => {
          const x = Math.max(2, Math.min(W - 2, (ev.rel_frame / visitLen) * W));
          const col =
            ev.kind === 'dialog_tax'
              ? '#c084fc'
              : ev.kind === 'peak_pos_div'
                ? '#ef4444'
                : ev.kind === 'star_grab'
                  ? '#f7c948'
                  : ev.kind === 'selector_pad'
                    ? '#fb923c'
                    : '#38bdf8';
          return <line key={i} x1={x} y1="0" x2={x} y2={H} stroke={col} strokeWidth="2" strokeOpacity="0.85" />;
        })}
        {/* Live playhead */}
        <line x1={headX} y1="0" x2={headX} y2={H} stroke="#ffffff" strokeWidth="2.5" />
      </svg>
    </div>
  );
}

/**
 * Side-by-side dual WASM player with sequential boot handshake (zero IndexedDB
 * ROM race), lockstep transport controls, live divergence highlighter, and
 * clickable jump-to-divergence pills.
 */
export default function DualPlayer({
  data,
  star,
  initialPair = 'jp-us',
  initialUnmergedId = null,
  storedRoms,
  romRevision,
  onRequestAddRom,
  onOpenSolo,
  onClose,
}) {
  const unmergedById = useMemo(() => {
    const m = {};
    for (const u of data.unmerged || []) m[u.id] = u;
    return m;
  }, [data.unmerged]);

  const starUnmerged = useMemo(
    () => (star?.unmerged_ids || []).map((id) => unmergedById[id]).filter(Boolean),
    [star, unmergedById],
  );

  const [pair, setPair] = useState(initialPair);
  const [unmId, setUnmId] = useState(initialUnmergedId || starUnmerged[0]?.id || null);

  // Keep pair & unmId valid when the user clicks a different star in the table.
  useEffect(() => {
    const nextUnm =
      initialUnmergedId && starUnmerged.some((u) => u.id === initialUnmergedId)
        ? initialUnmergedId
        : starUnmerged[0]?.id || null;
    setUnmId(nextUnm);
    if (initialPair && (initialPair === 'jp-us' || nextUnm)) {
      setPair(initialPair);
    } else if (!nextUnm) {
      setPair('jp-us');
    }
  }, [star?.key, initialPair, initialUnmergedId, starUnmerged]);

  const activeUnmerged = useMemo(
    () => starUnmerged.find((u) => u.id === unmId) || starUnmerged[0] || null,
    [starUnmerged, unmId],
  );

  // Resolve Left & Right replay specs + divergence object for the active pair.
  const config = useMemo(() => {
    if (!star) return null;
    const jpFile = `${BASE}replays/${data.jp_master.file}`;
    const usFile = `${BASE}replays/${data.us_ref.file}`;

    if (pair === 'unm-jp' && activeUnmerged) {
      const div = activeUnmerged.divergence_vs_master;
      return {
        pair: 'unm-jp',
        div,
        left: {
          title: `Unmerged: ${activeUnmerged.label}`,
          shortLabel: 'Unmerged',
          fileRel: activeUnmerged.file,
          url: `${BASE}replays/${activeUnmerged.file}`,
          version: 'jp',
          alignFrame: div.align_a,
          safeLand: div.safe_land_a ?? Math.max(0, div.align_a - 60),
          starFrame: activeUnmerged.cand_star_frame,
        },
        right: {
          title: `Merged JP: ${star.course} ${star.star_label}`,
          shortLabel: 'Merged JP',
          fileRel: data.jp_master.file,
          url: jpFile,
          version: 'jp',
          alignFrame: div.align_b,
          safeLand: div.safe_land_b ?? Math.max(0, div.align_b - 60),
          starFrame: activeUnmerged.master_star_frame,
        },
      };
    }

    if (pair === 'unm-us' && activeUnmerged) {
      const div = activeUnmerged.divergence_vs_us;
      return {
        pair: 'unm-us',
        div,
        left: {
          title: `Unmerged: ${activeUnmerged.label}`,
          shortLabel: 'Unmerged',
          fileRel: activeUnmerged.file,
          url: `${BASE}replays/${activeUnmerged.file}`,
          version: 'jp',
          alignFrame: div.align_a,
          safeLand: div.safe_land_a ?? Math.max(0, div.align_a - 60),
          starFrame: activeUnmerged.cand_star_frame,
        },
        right: {
          title: `US 7310M: ${star.course} ${star.star_label}`,
          shortLabel: 'US 7310M',
          fileRel: data.us_ref.file,
          url: usFile,
          version: 'us',
          alignFrame: div.align_b,
          safeLand: div.safe_land_b ?? Math.max(0, div.align_b - 60),
          starFrame: star.us.star_frame,
        },
      };
    }

    const div = star.divergence;
    return {
      pair: 'jp-us',
      div,
      left: {
        title: `Merged JP: ${star.course} ${star.star_label}`,
        shortLabel: 'Merged JP',
        fileRel: data.jp_master.file,
        url: jpFile,
        version: 'jp',
        alignFrame: div.align_a,
        safeLand: div.safe_land_a ?? Math.max(0, div.align_a - 60),
        starFrame: star.jp.star_frame,
      },
      right: {
        title: `US 7310M: ${star.course} ${star.star_label}`,
        shortLabel: 'US 7310M',
        fileRel: data.us_ref.file,
        url: usFile,
        version: 'us',
        alignFrame: div.align_b,
        safeLand: div.safe_land_b ?? Math.max(0, div.align_b - 60),
        starFrame: star.us.star_frame,
      },
    };
  }, [star, pair, activeUnmerged, data]);

  const leftIframeRef = useRef(null);
  const rightIframeRef = useRef(null);

  const leftMountKey = config ? `${config.left.fileRel}::${config.left.version}::${romRevision}` : '';
  const rightMountKey = config ? `${config.right.fileRel}::${config.right.version}::${romRevision}` : '';

  // Keep the initial start frame frozen per iframe mount so switching stars on
  // the SAME pair doesn't change the iframe `src` (we seek via postMessage instead!).
  const leftInitStartRef = useRef({ key: '', start: 0, land: 0 });
  if (config && leftInitStartRef.current.key !== leftMountKey) {
    leftInitStartRef.current = { key: leftMountKey, start: config.left.alignFrame, land: config.left.safeLand };
  }
  const rightInitStartRef = useRef({ key: '', start: 0, land: 0 });
  if (config && rightInitStartRef.current.key !== rightMountKey) {
    rightInitStartRef.current = { key: rightMountKey, start: config.right.alignFrame, land: config.right.safeLand };
  }

  const [leftStatus, setLeftStatus] = useState('booting'); // 'booting' | 'ready' | 'missing-rom' | 'error'
  const [rightStatus, setRightStatus] = useState('waiting'); // 'waiting' | 'booting' | 'ready' | 'missing-rom' | 'error'
  const [leftState, setLeftState] = useState(null);
  const [rightState, setRightState] = useState(null);
  const [speed, setSpeed] = useState(1);
  const [audioSlot, setAudioSlot] = useState(null); // null | 'left' | 'right'
  const [activeEventIdx, setActiveEventIdx] = useState(null);
  const [dragRel, setDragRel] = useState(null);
  const barrierRef = useRef(null); // { leftTarget, rightTarget, playAfter } | null

  const leftHasRom = config ? storedRoms.includes(config.left.version) : false;
  const rightHasRom = config ? storedRoms.includes(config.right.version) : false;

  // Reset Left status when Left's mount key changes.
  useEffect(() => {
    setLeftState(null);
    setLeftStatus(leftHasRom ? 'booting' : 'missing-rom');
  }, [leftMountKey, leftHasRom]);

  // Sequential boot: Right waits until Left finishes booting (ready / missing-rom / error).
  const leftBootDone = leftStatus === 'ready' || leftStatus === 'missing-rom' || leftStatus === 'error';

  useEffect(() => {
    setRightState(null);
    if (!rightHasRom) setRightStatus('missing-rom');
    else setRightStatus(leftBootDone ? 'booting' : 'waiting');
  }, [rightMountKey, rightHasRom]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (leftBootDone && rightHasRom && rightStatus === 'waiting') {
      setRightStatus('booting');
    }
  }, [leftBootDone, rightHasRom, rightStatus]);

  const sendCmd = useCallback((slot, payload) => {
    const msg = { type: 'sm64-cmd', slot, ...payload };
    if (slot === 'left' || slot === 'all') {
      leftIframeRef.current?.contentWindow?.postMessage(msg, window.location.origin);
    }
    if (slot === 'right' || slot === 'all') {
      rightIframeRef.current?.contentWindow?.postMessage(msg, window.location.origin);
    }
  }, []);

  // Listen to messages from both embed iframes.
  useEffect(() => {
    const onMessage = (e) => {
      if (e.origin !== window.location.origin) return;
      const m = e.data;
      if (!m || typeof m.type !== 'string' || !m.type.startsWith('sm64-embed-')) return;

      if (m.slot === 'left') {
        if (m.type === 'sm64-embed-ready') setLeftStatus('ready');
        else if (m.type === 'sm64-embed-missing-rom') setLeftStatus('missing-rom');
        else if (m.type === 'sm64-embed-error') setLeftStatus('error');
        else if (m.type === 'sm64-embed-state') setLeftState(m);
      } else if (m.slot === 'right') {
        if (m.type === 'sm64-embed-ready') setRightStatus('ready');
        else if (m.type === 'sm64-embed-missing-rom') setRightStatus('missing-rom');
        else if (m.type === 'sm64-embed-error') setRightStatus('error');
        else if (m.type === 'sm64-embed-state') setRightState(m);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Lockstep seek-barrier: when both panes are seeking to a new relative frame,
  // wait until BOTH finish seeking and land at their targets before resuming play.
  useEffect(() => {
    const b = barrierRef.current;
    if (!b) return;
    const leftOk = leftStatus !== 'ready' || (leftState && !leftState.seeking && leftState.frame === b.leftTarget);
    const rightOk = rightStatus !== 'ready' || (rightState && !rightState.seeking && rightState.frame === b.rightTarget);
    if (leftOk && rightOk) {
      barrierRef.current = null;
      if (b.playAfter) {
        sendCmd('all', { cmd: 'speed', speed });
        sendCmd('all', { cmd: 'play' });
      }
    }
  }, [leftState, rightState, leftStatus, rightStatus, sendCmd, speed]);

  // When the user picks a different star while the SAME two iframes are already
  // mounted & ready, seek them immediately to the new visit's aligned start!
  const lastStarSeekKeyRef = useRef('');
  useEffect(() => {
    if (!config) return;
    const seekKey = `${star.key}::${config.pair}::${activeUnmerged?.id || ''}`;
    if (lastStarSeekKeyRef.current === seekKey) return;
    lastStarSeekKeyRef.current = seekKey;
    setActiveEventIdx(null);
    barrierRef.current = null;
    if (leftStatus === 'ready') {
      sendCmd('left', { cmd: 'seek', frame: config.left.alignFrame, safeLand: config.left.safeLand, playAfter: false });
    }
    if (rightStatus === 'ready') {
      sendCmd('right', { cmd: 'seek', frame: config.right.alignFrame, safeLand: config.right.safeLand, playAfter: false });
    }
  }, [star?.key, config, activeUnmerged?.id, leftStatus, rightStatus, sendCmd]);

  if (!config) return null;

  const div = config.div;
  const visitLen = Math.max(1, div.visit_len || 1);
  const leftRel = leftState ? leftState.frame - config.left.alignFrame : 0;
  const rightRel = rightState ? rightState.frame - config.right.alignFrame : 0;
  const currentRel = Math.max(0, Math.min(visitLen, leftState ? leftRel : rightRel));

  const anySeeking = Boolean(leftState?.seeking || rightState?.seeking);
  const anyPlaying = Boolean(leftState?.playing || rightState?.playing);
  const anyReady = leftStatus === 'ready' || rightStatus === 'ready';

  const liveDist =
    leftState && rightState && !anySeeking ? posDistance(leftState.pos, rightState.pos) : null;
  const curvePt = sampleCurve(div.curve, currentRel);
  const displayDist = liveDist != null ? liveDist : (curvePt?.dist ?? 0);
  const isDialogDiverging = Boolean(curvePt && curvePt.tsA !== curvePt.tsB);
  const isDivergingNow = displayDist > 20 || isDialogDiverging;

  const seekBothRel = (rel, playAfter = false) => {
    const clamped = Math.max(0, Math.min(visitLen, Math.round(rel)));
    const leftTarget = config.left.alignFrame + clamped;
    const rightTarget = config.right.alignFrame + clamped;
    barrierRef.current = { leftTarget, rightTarget, playAfter: !!playAfter };
    sendCmd('left', { cmd: 'seek', frame: leftTarget, safeLand: config.left.safeLand, playAfter: false });
    sendCmd('right', { cmd: 'seek', frame: rightTarget, safeLand: config.right.safeLand, playAfter: false });
  };

  const togglePlay = () => {
    if (anyPlaying) sendCmd('all', { cmd: 'pause' });
    else {
      sendCmd('all', { cmd: 'speed', speed });
      sendCmd('all', { cmd: 'play' });
    }
  };

  const stepBoth = (delta) => {
    sendCmd('all', { cmd: 'step', delta });
  };

  const changeSpeed = (s) => {
    setSpeed(s);
    sendCmd('all', { cmd: 'speed', speed: s });
  };

  const toggleAudio = (slot) => {
    const next = audioSlot === slot ? null : slot;
    setAudioSlot(next);
    sendCmd('left', { cmd: 'audio', on: next === 'left' });
    sendCmd('right', { cmd: 'audio', on: next === 'right' });
  };

  const jumpToEvent = (ev, idx) => {
    setActiveEventIdx(idx);
    // Lead in by 30 frames (1 second) before the exact divergence moment so the user watches it happen!
    const leadRel = Math.max(0, ev.rel_frame - 30);
    seekBothRel(leadRel, false);
  };

  const leftSrc = `${BASE}?embed=1&slot=left&m64=${encodeURIComponent(config.left.url)}&version=${config.left.version}&start=${leftInitStartRef.current.start}&land=${leftInitStartRef.current.land}&label=${encodeURIComponent(config.left.shortLabel)}`;
  const rightSrc = `${BASE}?embed=1&slot=right&m64=${encodeURIComponent(config.right.url)}&version=${config.right.version}&start=${rightInitStartRef.current.start}&land=${rightInitStartRef.current.land}&label=${encodeURIComponent(config.right.shortLabel)}`;

  const gpDelta = div.len_a - div.len_b;

  return (
    <section className={`dual-panel${isDivergingNow ? ' dual-diverging' : ''}`} aria-label="Side-by-side comparison player">
      <div className="dual-head">
        <div className="dual-title-group">
          <span className="star-num-badge mono">
            {star.is_grand_star ? 'GRAND ★' : `#${star.index}`}
          </span>
          <div>
            <h2 className="dual-title">
              {star.course}: {star.star_label}
              <span className={`delta-chip mono ${gpDelta < 0 ? 'pos-fast' : gpDelta > 0 ? 'pos-slow' : 'pos-tie'}`}>
                {fmtSigned(gpDelta)} visit
              </span>
            </h2>
            <div className="small muted mono">
              {config.left.shortLabel} ({VERSION_LABEL[config.left.version]}) vs {config.right.shortLabel} ({VERSION_LABEL[config.right.version]})
              {' · '}Peak separation {div.max_pos_dist.toFixed(0)}u
              {' · '}Diverged {div.diverged_frames}f / {visitLen}f
            </div>
          </div>
        </div>

        <div className="dual-pair-controls">
          <div className="seg-group" role="group" aria-label="Comparison pair">
            <button
              className={`seg-btn${pair === 'jp-us' ? ' active' : ''}`}
              onClick={() => setPair('jp-us')}
            >
              Merged JP vs US
            </button>
            {activeUnmerged && (
              <>
                <button
                  className={`seg-btn seg-unm${pair === 'unm-jp' ? ' active' : ''}`}
                  onClick={() => setPair('unm-jp')}
                >
                  Unmerged ({activeUnmerged.save_frames}f) vs JP
                </button>
                <button
                  className={`seg-btn seg-unm${pair === 'unm-us' ? ' active' : ''}`}
                  onClick={() => setPair('unm-us')}
                >
                  Unmerged vs US
                </button>
              </>
            )}
          </div>
          {starUnmerged.length > 1 && pair !== 'jp-us' && (
            <select
              className="small"
              value={activeUnmerged?.id || ''}
              onChange={(e) => setUnmId(e.target.value)}
              aria-label="Choose unmerged candidate"
            >
              {starUnmerged.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.label} ({u.save_frames}f)
                </option>
              ))}
            </select>
          )}
          <button className="ghost" onClick={onClose} title="Close side-by-side player">
            ✕ Close
          </button>
        </div>
      </div>

      {/* Live Divergence Status Banner */}
      <div className={`live-div-banner${isDivergingNow ? ' active' : ''}`} data-testid="live-divergence-status">
        <span className="live-div-dot" aria-hidden="true" />
        {isDivergingNow ? (
          <>
            <b>DIVERGING</b>
            <span className="mono">Δpos = {displayDist.toFixed(0)}u</span>
            {isDialogDiverging && <span className="div-tag-dialog">Dialog / Time-stop active on one side</span>}
          </>
        ) : (
          <>
            <b>IN SYNC</b>
            <span className="mono">Δpos = {displayDist.toFixed(0)}u</span>
          </>
        )}
        <span className="spacer" />
        <span className="mono small muted">
          Visit +{currentRel}f / {visitLen}f
          {leftState && ` · L f${leftState.frame.toLocaleString('en-US')}`}
          {rightState && ` · R f${rightState.frame.toLocaleString('en-US')}`}
        </span>
      </div>

      {/* Side-by-Side Video Panes */}
      <div className="dual-grid">
        {/* LEFT PANE */}
        <div className={`dual-pane${isDivergingNow ? ' pane-diverging' : ''}`} data-pane="left">
          <div className="dual-pane-bar">
            <span className={`ver-pill ver-${config.left.version}`}>{VERSION_LABEL[config.left.version]}</span>
            <b className="dual-pane-name">{config.left.title}</b>
            <span className="spacer" />
            <button
              className="mini-btn"
              onClick={() => toggleAudio('left')}
              title="Toggle Left pane audio"
              disabled={leftStatus !== 'ready'}
            >
              {audioSlot === 'left' ? '🔊' : '🔇'}
            </button>
            <button
              className="mini-btn"
              onClick={() =>
                onOpenSolo({
                  file: config.left.fileRel,
                  version: config.left.version,
                  start: leftState?.frame ?? config.left.alignFrame,
                  land: config.left.safeLand,
                  title: config.left.title,
                })
              }
              title="Open this replay individually in the full single-screen viewer"
            >
              ▶ Solo
            </button>
          </div>
          <div className="dual-frame-box">
            {!leftHasRom ? (
              <div className="dual-rom-prompt">
                <p>
                  <b>{VERSION_NAME[config.left.version]}</b> ROM not loaded in browser.
                </p>
                <button className="primary" onClick={() => onRequestAddRom(config.left.version)}>
                  + Add {VERSION_LABEL[config.left.version]} ROM
                </button>
              </div>
            ) : (
              <iframe
                key={leftMountKey}
                ref={leftIframeRef}
                src={leftSrc}
                title={config.left.title}
                className="dual-iframe"
                data-slot="left"
              />
            )}
          </div>
        </div>

        {/* RIGHT PANE */}
        <div className={`dual-pane${isDivergingNow ? ' pane-diverging' : ''}`} data-pane="right">
          <div className="dual-pane-bar">
            <span className={`ver-pill ver-${config.right.version}`}>{VERSION_LABEL[config.right.version]}</span>
            <b className="dual-pane-name">{config.right.title}</b>
            <span className="spacer" />
            <button
              className="mini-btn"
              onClick={() => toggleAudio('right')}
              title="Toggle Right pane audio"
              disabled={rightStatus !== 'ready'}
            >
              {audioSlot === 'right' ? '🔊' : '🔇'}
            </button>
            <button
              className="mini-btn"
              onClick={() =>
                onOpenSolo({
                  file: config.right.fileRel,
                  version: config.right.version,
                  start: rightState?.frame ?? config.right.alignFrame,
                  land: config.right.safeLand,
                  title: config.right.title,
                })
              }
              title="Open this replay individually in the full single-screen viewer"
            >
              ▶ Solo
            </button>
          </div>
          <div className="dual-frame-box">
            {!rightHasRom ? (
              <div className="dual-rom-prompt">
                <p>
                  <b>{VERSION_NAME[config.right.version]}</b> ROM not loaded in browser.
                </p>
                <button className="primary" onClick={() => onRequestAddRom(config.right.version)}>
                  + Add {VERSION_LABEL[config.right.version]} ROM
                </button>
              </div>
            ) : !leftBootDone ? (
              <div className="dual-rom-prompt">
                <div className="spinner" />
                <p className="small muted">
                  Waiting for {VERSION_LABEL[config.left.version]} pane to finish booting (zero ROM collision)…
                </p>
              </div>
            ) : (
              <iframe
                key={rightMountKey}
                ref={rightIframeRef}
                src={rightSrc}
                title={config.right.title}
                className="dual-iframe"
                data-slot="right"
              />
            )}
          </div>
        </div>
      </div>

      {/* Divergence Sparkline + Synced Scrubber */}
      <div className="dual-timeline-block">
        <DivergenceBar div={div} currentRel={dragRel ?? currentRel} onSeekRel={(r) => seekBothRel(r, anyPlaying)} />
        <input
          type="range"
          className="dual-scrubber"
          min={0}
          max={visitLen}
          value={dragRel ?? currentRel}
          disabled={!anyReady}
          onChange={(e) => setDragRel(Number(e.target.value))}
          onMouseUp={(e) => {
            const v = Number(e.currentTarget.value);
            setDragRel(null);
            seekBothRel(v, anyPlaying);
          }}
          onTouchEnd={(e) => {
            const v = Number(e.currentTarget.value);
            setDragRel(null);
            seekBothRel(v, anyPlaying);
          }}
          onKeyUp={(e) => {
            const v = Number(e.currentTarget.value);
            setDragRel(null);
            seekBothRel(v, false);
          }}
          aria-label="Synced visit timeline scrubber"
        />
      </div>

      {/* Lockstep Transport Bar */}
      <div className="dual-transport">
        <button
          className="primary"
          onClick={togglePlay}
          disabled={!anyReady || anySeeking}
          data-testid="dual-play-btn"
        >
          {anyPlaying ? '❚❚ Pause Both' : '▶ Play Both'}
        </button>
        <button onClick={() => stepBoth(-1)} disabled={!anyReady || anySeeking} title="Step both back 1 frame">
          −1f
        </button>
        <button onClick={() => stepBoth(1)} disabled={!anyReady || anySeeking} title="Step both forward 1 frame">
          +1f
        </button>
        <button onClick={() => seekBothRel(0, false)} disabled={!anyReady} title="Restart this visit at spawn frame">
          ↺ Restart Visit
        </button>
        <div className="seg-group" role="group" aria-label="Playback speed">
          {DUAL_SPEEDS.map((s) => (
            <button
              key={s}
              className={`seg-btn mono${speed === s ? ' active' : ''}`}
              onClick={() => changeSpeed(s)}
              disabled={!anyReady}
            >
              {s}×
            </button>
          ))}
        </div>
        <span className="spacer" />
        <span className="small muted mono">
          {leftStatus === 'ready' ? 'L✓' : `L:${leftStatus}`} · {rightStatus === 'ready' ? 'R✓' : `R:${rightStatus}`}
        </span>
      </div>

      {/* Clickable Jump-to-Divergence Moments */}
      <div className="div-events-bar" aria-label="Divergence moments">
        <span className="small muted div-events-title">Jump to divergence (-30f lead-in):</span>
        <div className="div-event-pills">
          {div.events.map((ev, idx) => (
            <button
              key={`${ev.kind}-${ev.rel_frame}-${idx}`}
              className={`div-pill sev-${ev.severity} kind-${ev.kind}${activeEventIdx === idx ? ' active' : ''}`}
              onClick={() => jumpToEvent(ev, idx)}
              disabled={!anyReady}
              title={ev.detail}
            >
              <span aria-hidden="true">{EVENT_ICON[ev.kind] || '•'}</span> {ev.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
