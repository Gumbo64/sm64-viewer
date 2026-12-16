import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { VERSION_LABEL, VERSION_NAME } from '../lib/roms';
import { buildViClock, frameAtVi } from './deltaState';

const BASE = import.meta.env.BASE_URL.replace(/\/?$/, '/');
const DUAL_SPEEDS = [0.25, 0.5, 1, 2, 4];
const FPS = 30;
const VI_PER_SEC = 60;

const EVENT_ICON = {
  selector_pad: '⏱',
  first_input_div: '🎮',
  first_pos_div: '📍',
  dialog_tax: '💬',
  peak_pos_div: '🔥',
  star_grab: '★',
  castle_actionable: '🏰',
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

/** SVG divergence sparkline + dialog heatmap + event pins + cached checkpoint line + live playhead. */
function DivergenceBar({ div, currentRel, cachedFrac, onSeekRel }) {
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
  const cacheW = Math.max(0, Math.min(W, (cachedFrac || 0) * W));

  const handleClick = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeekRel(Math.round(frac * visitLen));
  };

  return (
    <div
      className="div-spark-wrap"
      title="Divergence timeline (amber/red = 3D position gap, purple = dialog/time-stop mismatch, emerald bottom bar = cached 30f raw save states). Click anywhere to seek both replays in lockstep."
    >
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
        {/* Cached 30f save-state progress underline */}
        {cacheW > 0 && <rect x="0" y={H - 3} width={cacheW} height="3" fill="#4ade80" fillOpacity="0.75" />}
        {/* Live playhead */}
        <line x1={headX} y1="0" x2={headX} y2={H} stroke="#ffffff" strokeWidth="2.5" />
      </svg>
    </div>
  );
}

function AutoplayHud({ hud, liveDelta, viMode, finished, seeking, label }) {
  // The two iframe acknowledgements arrive separately. Keep the last paired
  // reading until both clocks represent the same master tick.
  const lastDelta = useRef(0);
  useEffect(() => {
    if (seeking) lastDelta.current = 0;
    else if (liveDelta != null) lastDelta.current = liveDelta;
  }, [seeking, liveDelta]);
  const delta = liveDelta ?? lastDelta.current;
  const unit = viMode ? ' VIs' : 'f';
  const live = `${delta >= 0 ? '+' : ''}${delta}${unit}`;
  const result = delta === 0
    ? 'Both finish together'
    : `${delta < 0 ? 'Left' : 'Right'} finishes ${Math.abs(delta)}${unit} ahead`;
  return (
    <div className="autoplay-hud" data-testid="autoplay-hud">
      <div className="autoplay-heading">
        <h2 aria-live="polite">
          <strong>Autoplay {hud.index} / {hud.total}</strong> · {hud.title}
        </h2>
        {!hud.isComplete && (
          <div className="autoplay-controls">
            <button onClick={hud.onPrev} disabled={hud.index === 1}>
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 2h2v12H2zM14 2v12L5 8z" /></svg>
              Prev
            </button>
            <button onClick={hud.onNext} disabled={hud.index === hud.total}>
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M12 2h2v12h-2zM2 2v12l9-6z" /></svg>
              Next
            </button>
            <button onClick={hud.onStop}>
              <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="1" /></svg>
              Stop Autoplay
            </button>
          </div>
        )}
      </div>
      <div className="autoplay-stats">
        <div className="autoplay-row">
          <b className={`delta-chip mono ${hud.deltaClass}`}>{hud.rowDeltaLabel}</b>
          <span className="small">{hud.breakdown}</span>
        </div>
        <div className="autoplay-live" data-testid="autoplay-live">
          <b className="mono">Live Δ: {seeking ? '—' : live}</b>
          <span className="small">{seeking ? 'Seeking both runs…' : finished ? result : `${label} · Left − Right`}</span>
        </div>
        <div className="autoplay-cumulative">
          <b>Cumulative: <span className="mono">{hud.cumBeforeLabel} → {hud.cumAfterLabel}</span></b>
          <span className="small">(Total {hud.totalLabel})</span>
        </div>
        {hud.countdownSec > 0 && (
          <button className="autoplay-countdown" onClick={hud.onToggleHold}>
            {hud.paused ? '▶ Resume countdown' : `❚❚ Next clip in ${hud.countdownSec}s…`}
          </button>
        )}
      </div>
      {hud.isComplete && (
        <div className="autoplay-complete" role="status">
          <b>Showcase Complete · Total {hud.summary}</b>
          <button className="primary" onClick={hud.onRestart}>↻ Replay All</button>
          <button onClick={hud.onStop}>Done</button>
        </div>
      )}
    </div>
  );
}

/**
 * Side-by-side dual WASM player with:
 * - Sequential boot handshake (zero IndexedDB ROM race),
 * - Single parent-driven master lockstep clock (0-frame L/R drift at every speed!),
 * - Dense 30-frame raw-delta save-state pre-warming along the visit timeline,
 * - Live divergence highlighter & clickable jump-to-divergence pills.
 */
export default function DualPlayer({
  data,
  star,
  initialPair = 'jp-us',
  initialUnmergedId = null,
  initialSpeed = 1,
  autoStart = false,
  onSegmentFinished,
  customRange,
  autoplayHud,
  storedRoms,
  romRevision,
  leftLag = null,
  rightLag = null,
  syncMode = 'frames',
  onSyncModeChange,
  onRequestAddRom,
  onOpenSolo,
  onOptionsChange,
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

  const leftRun = data.left_run || data.jp_master;
  const rightRun = data.right_run || data.us_ref;
  const leftShort = leftRun.short || (leftRun.version === 'jp' ? 'Merged JP' : 'US Left');
  const rightShort = rightRun.short || (rightRun.version === 'us' ? 'US 7310M' : 'JP Right');

  const config = useMemo(() => {
    if (!star) return null;
    const leftFile = `${BASE}replays/${leftRun.file}`;
    const rightFile = `${BASE}replays/${rightRun.file}`;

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
          title: `${leftShort}: ${star.course} ${star.star_label}`,
          shortLabel: leftShort,
          fileRel: leftRun.file,
          url: leftFile,
          version: leftRun.version || 'jp',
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
          title: `${rightShort}: ${star.course} ${star.star_label}`,
          shortLabel: rightShort,
          fileRel: rightRun.file,
          url: rightFile,
          version: rightRun.version || 'us',
          alignFrame: div.align_b,
          safeLand: div.safe_land_b ?? Math.max(0, div.align_b - 60),
          starFrame: star.us.star_frame,
        },
      };
    }

    // Star divergence samples and pins use spawn-relative time and don't apply
    // to custom intervals. Both kinds of clip use the same lockstep transport.
    const div = customRange ? {
      align_a: customRange.startA,
      align_b: customRange.startB,
      safe_land_a: customRange.safeLandA,
      safe_land_b: customRange.safeLandB,
      len_a: customRange.endA - customRange.startA,
      len_b: customRange.endB - customRange.startB,
      visit_len: Math.max(customRange.endA - customRange.startA, customRange.endB - customRange.startB),
      events: [],
    } : star.divergence;
    return {
      pair: 'jp-us',
      div,
      left: {
        title: `${leftShort}: ${star.course} ${star.star_label}`,
        shortLabel: leftShort,
        fileRel: leftRun.file,
        url: leftFile,
        version: leftRun.version || 'jp',
        alignFrame: div.align_a,
        safeLand: div.safe_land_a ?? Math.max(0, div.align_a - 60),
        starFrame: star.jp.star_frame,
      },
      right: {
        title: `${rightShort}: ${star.course} ${star.star_label}`,
        shortLabel: rightShort,
        fileRel: rightRun.file,
        url: rightFile,
        version: rightRun.version || 'us',
        alignFrame: div.align_b,
        safeLand: div.safe_land_b ?? Math.max(0, div.align_b - 60),
        starFrame: star.us.star_frame,
      },
    };
  }, [star, pair, activeUnmerged, leftRun, rightRun, leftShort, rightShort, customRange]);

  const leftIframeRef = useRef(null);
  const rightIframeRef = useRef(null);

  const leftMountKey = config ? `${config.left.fileRel}::${config.left.version}::${romRevision}` : '';
  const rightMountKey = config ? `${config.right.fileRel}::${config.right.version}::${romRevision}` : '';

  const visitLen = Math.max(1, config?.div?.visit_len || 1);
  const leftLen = config?.div?.len_a ?? visitLen;
  const rightLen = config?.div?.len_b ?? visitLen;

  // Real-N64 VI clock: cum[r] = VIs elapsed from the aligned spawn frame to +r frames on each side.
  // In VI-paced mode the master clock counts VIs; each pane shows the frame it has reached after that
  // many real VIs, so the run with less lag visibly pulls ahead during lag clusters.
  const viClock = useMemo(() => {
    if (!config || config.pair !== 'jp-us' || !leftLag || !rightLag) return null;
    const cumL = buildViClock(leftLag, config.left.alignFrame, leftLen);
    const cumR = buildViClock(rightLag, config.right.alignFrame, rightLen);
    return { cumL, cumR, max: Math.max(cumL[leftLen], cumR[rightLen]) };
  }, [config, leftLag, rightLag, leftLen, rightLen]);
  const viMode = syncMode === 'vi' && Boolean(viClock);
  const posMax = viMode ? viClock.max : visitLen;
  // Master position <-> per-pane relative frames.
  const relsAt = useCallback(
    (pos) => {
      if (!viMode) {
        const r = Math.max(0, Math.min(visitLen, Math.round(pos)));
        return { l: Math.min(leftLen, r), r: Math.min(rightLen, r) };
      }
      return { l: frameAtVi(viClock.cumL, pos), r: frameAtVi(viClock.cumR, pos) };
    },
    [viMode, viClock, visitLen, leftLen, rightLen],
  );
  const posFromRel = useCallback(
    (rel) => {
      const r = Math.max(0, Math.min(visitLen, Math.round(rel)));
      if (!viMode) return r;
      if (r === visitLen) return viClock.max;
      return leftLen === visitLen ? viClock.cumL[r] : viClock.cumR[r];
    },
    [viMode, viClock, visitLen, leftLen],
  );

  const leftInitStartRef = useRef({ key: '', start: 0, land: 0, vend: 0 });
  if (config && leftInitStartRef.current.key !== leftMountKey) {
    leftInitStartRef.current = {
      key: leftMountKey,
      start: config.left.alignFrame,
      land: config.left.safeLand,
      vend: config.left.alignFrame + leftLen,
    };
  }
  const rightInitStartRef = useRef({ key: '', start: 0, land: 0, vend: 0 });
  if (config && rightInitStartRef.current.key !== rightMountKey) {
    rightInitStartRef.current = {
      key: rightMountKey,
      start: config.right.alignFrame,
      land: config.right.safeLand,
      vend: config.right.alignFrame + rightLen,
    };
  }

  const [leftStatus, setLeftStatus] = useState('booting');
  const [rightStatus, setRightStatus] = useState('waiting');
  const [leftState, setLeftState] = useState(null);
  const [rightState, setRightState] = useState(null);
  const [leftPrewarm, setLeftPrewarm] = useState(null);
  const [rightPrewarm, setRightPrewarm] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState(initialSpeed);
  const [audioSlot, setAudioSlot] = useState(null);

  const onOptionsChangeRef = useRef(onOptionsChange);
  onOptionsChangeRef.current = onOptionsChange;
  useEffect(() => {
    onOptionsChangeRef.current?.({ pair, unmergedId: unmId, speed });
  }, [pair, unmId, speed]);
  const [activeEventIdx, setActiveEventIdx] = useState(null);
  const [dragRel, setDragRel] = useState(null);
  const [barrierActive, setBarrierActive] = useState(false);
  // Switching between frame lockstep and VI pacing changes the master clock's units: pause first.
  useEffect(() => {
    setIsPlaying(false);
  }, [viMode]);

  // Refs for parent-driven lockstep clock & seek barrier
  const leftStateRef = useRef(null);
  const rightStateRef = useRef(null);
  const leftStatusRef = useRef('booting');
  const rightStatusRef = useRef('waiting');
  const configRef = useRef(config);
  const relsAtRef = useRef(relsAt);
  const clockRef = useRef({ viMode, posMax });
  const speedRef = useRef(speed);
  const audioSlotRef = useRef(audioSlot);
  const isPlayingRef = useRef(isPlaying);
  const wasPlayingBeforeDragRef = useRef(false);
  // Master clock position (input frames, or real VIs in VI-paced mode) during stepping / seeking
  const posRef = useRef(0);
  const barrierRef = useRef(null); // { pos, leftTarget, rightTarget, playAfter } | null
  const finishedRef = useRef(false);
  const onFinishedRef = useRef(onSegmentFinished);
  onFinishedRef.current = onSegmentFinished;

  leftStateRef.current = leftState;
  rightStateRef.current = rightState;
  leftStatusRef.current = leftStatus;
  rightStatusRef.current = rightStatus;
  configRef.current = config;
  relsAtRef.current = relsAt;
  clockRef.current = { viMode, posMax };
  speedRef.current = speed;
  audioSlotRef.current = audioSlot;
  isPlayingRef.current = isPlaying;

  const leftHasRom = config ? storedRoms.includes(config.left.version) : false;
  const rightHasRom = config ? storedRoms.includes(config.right.version) : false;

  useEffect(() => {
    setLeftState(null);
    setLeftPrewarm(null);
    setIsPlaying(false);
    setLeftStatus(leftHasRom ? 'booting' : 'missing-rom');
  }, [leftMountKey, leftHasRom]);

  const leftBootDone = leftStatus === 'ready' || leftStatus === 'missing-rom' || leftStatus === 'error';

  useEffect(() => {
    setRightState(null);
    setRightPrewarm(null);
    setIsPlaying(false);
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

  useEffect(() => {
    const onMessage = (e) => {
      if (e.origin !== window.location.origin) return;
      const m = e.data;
      if (!m || typeof m.type !== 'string' || !m.type.startsWith('sm64-embed-')) return;
      const source = m.slot === 'left' ? leftIframeRef : rightIframeRef;
      if (e.source !== source.current?.contentWindow) return;

      if (m.slot === 'left') {
        if (m.type === 'sm64-embed-ready') setLeftStatus('ready');
        else if (m.type === 'sm64-embed-missing-rom') setLeftStatus('missing-rom');
        else if (m.type === 'sm64-embed-error') setLeftStatus('error');
        else if (m.type === 'sm64-embed-state') setLeftState(m);
        else if (m.type === 'sm64-embed-prewarm') setLeftPrewarm(m);
      } else if (m.slot === 'right') {
        if (m.type === 'sm64-embed-ready') setRightStatus('ready');
        else if (m.type === 'sm64-embed-missing-rom') setRightStatus('missing-rom');
        else if (m.type === 'sm64-embed-error') setRightStatus('error');
        else if (m.type === 'sm64-embed-state') setRightState(m);
        else if (m.type === 'sm64-embed-prewarm') setRightPrewarm(m);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Lockstep seek-barrier: waits until BOTH mounted panes finish seeking and reach
  // their exact target frames before resuming parent-driven lockstep playback.
  useEffect(() => {
    const b = barrierRef.current;
    if (!b) return;
    if (autoStart && (leftStatus !== 'ready' || rightStatus !== 'ready')) return;
    const leftDone =
      leftStatus === 'missing-rom' ||
      leftStatus === 'error' ||
      (leftStatus === 'ready' && leftState && !leftState.seeking && leftState.frame === b.leftTarget);
    const rightDone =
      rightStatus === 'missing-rom' ||
      rightStatus === 'error' ||
      (rightStatus === 'ready' && rightState && !rightState.seeking && rightState.frame === b.rightTarget);
    if (leftDone && rightDone) {
      barrierRef.current = null;
      setBarrierActive(false);
      posRef.current = b.pos;
      if (b.playAfter) {
        setIsPlaying(true);
      }
    }
  }, [leftState, rightState, leftStatus, rightStatus, autoStart, barrierActive]);

  // Single Parent-Driven Master Clock: input-frame lockstep (0-frame L/R drift at every speed),
  // or VI-paced real-time sync (both panes advance by their own measured per-frame vi_delta).
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    let lastTime = null;
    let debt = 0;
    let inflight = null; // { pos, l, r } we already sent `stepTo` for
    let initialized = false;

    const tick = (time) => {
      if (!isPlayingRef.current) return;
      const cfg = configRef.current;
      if (!cfg) return;
      const { viMode: vm, posMax: pMax } = clockRef.current;
      const rels = relsAtRef.current;
      const lReady = leftStatusRef.current === 'ready';
      const rReady = rightStatusRef.current === 'ready';
      const lSt = leftStateRef.current;
      const rSt = rightStateRef.current;

      if (barrierRef.current || lSt?.seeking || rSt?.seeking) {
        lastTime = time;
        debt = 0;
        inflight = null;
        initialized = false;
        rafId = requestAnimationFrame(tick);
        return;
      }

      if (inflight !== null) {
        const lAck = !lReady || (lSt && lSt.frame === cfg.left.alignFrame + inflight.l);
        const rAck = !rReady || (rSt && rSt.frame === cfg.right.alignFrame + inflight.r);
        if (!lAck || !rAck) {
          lastTime = time;
          rafId = requestAnimationFrame(tick);
          return;
        }
        posRef.current = inflight.pos;
        inflight = null;
      } else if (!initialized) {
        initialized = true;
        posRef.current = Math.max(0, Math.min(pMax, posRef.current));
      }

      if (posRef.current >= pMax) {
        setIsPlaying(false);
        const end = rels(pMax);
        if (!finishedRef.current && lReady && rReady &&
            lSt?.frame === cfg.left.alignFrame + end.l && rSt?.frame === cfg.right.alignFrame + end.r) {
          finishedRef.current = true;
          onFinishedRef.current?.();
        }
        return;
      }

      if (lastTime !== null) {
        const dt = Math.min(0.1, (time - lastTime) / 1000);
        debt += dt * (vm ? VI_PER_SEC : FPS) * speedRef.current;
      }
      lastTime = time;

      const frameBatch = speedRef.current >= 4 ? 4 : speedRef.current >= 2 ? 2 : 1;
      const maxBatch = vm ? frameBatch * 2 + 1 : frameBatch;
      const steps = Math.min(maxBatch, Math.floor(debt));
      if (steps >= 1) {
        debt -= steps;
        const nextPos = Math.min(pMax, posRef.current + steps);
        const cur = { l: lSt ? lSt.frame - cfg.left.alignFrame : 0, r: rSt ? rSt.frame - cfg.right.alignFrame : 0 };
        const next = rels(nextPos);
        const lNeed = lReady && next.l > cur.l;
        const rNeed = rReady && next.r > cur.r;
        if (!lNeed && !rNeed) {
          // Pure lag VIs on both sides (or already there): advance the VI clock without stepping.
          posRef.current = nextPos;
        } else {
          inflight = { pos: nextPos, l: lNeed ? next.l : cur.l, r: rNeed ? next.r : cur.r };
          const allowAudio = speedRef.current === 1;
          if (lNeed) {
            sendCmd('left', {
              cmd: 'stepTo',
              frame: cfg.left.alignFrame + next.l,
              safeLand: cfg.left.safeLand,
              allowAudio: allowAudio && next.l - cur.l === 1 && audioSlotRef.current === 'left',
            });
          }
          if (rNeed) {
            sendCmd('right', {
              cmd: 'stepTo',
              frame: cfg.right.alignFrame + next.r,
              safeLand: cfg.right.safeLand,
              allowAudio: allowAudio && next.r - cur.r === 1 && audioSlotRef.current === 'right',
            });
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, sendCmd]);

  // When switching stars while the SAME two iframes stay mounted, seek them to the new visit!
  const lastStarSeekKeyRef = useRef('');
  const pendingSeekRef = useRef(new Set());
  const restartId = autoplayHud?.restartId;
  useEffect(() => {
    if (!config) return;
    const seekKey = [star.key, config.pair, activeUnmerged?.id, config.left.alignFrame,
      config.right.alignFrame, leftLen, rightLen, autoStart, restartId].join(':');
    if (lastStarSeekKeyRef.current !== seekKey) {
      // The first clip is already in the iframe URLs. If a skip happens while
      // booting, dispatch the newest targets as each pane becomes ready.
      if (lastStarSeekKeyRef.current) pendingSeekRef.current = new Set(['left', 'right']);
      lastStarSeekKeyRef.current = seekKey;
      finishedRef.current = false;
      setActiveEventIdx(null);
      setIsPlaying(false);
      setLeftPrewarm(null);
      setRightPrewarm(null);
      posRef.current = 0;
      barrierRef.current = {
        pos: 0,
        leftTarget: config.left.alignFrame,
        rightTarget: config.right.alignFrame,
        playAfter: autoStart,
      };
      setBarrierActive(true);
    }
    for (const [slot, status, len] of [['left', leftStatus, leftLen], ['right', rightStatus, rightLen]]) {
      if (status !== 'ready' || !pendingSeekRef.current.delete(slot)) continue;
      const side = config[slot];
      sendCmd(slot, {
        cmd: 'seek',
        frame: side.alignFrame,
        safeLand: side.safeLand,
        visitStart: side.alignFrame,
        visitEnd: side.alignFrame + len,
        playAfter: false,
      });
    }
  }, [star?.key, config, activeUnmerged?.id, leftLen, rightLen, leftStatus, rightStatus, sendCmd, autoStart, restartId]);

  if (!config) return null;

  const div = config.div;
  const leftRel = leftState ? leftState.frame - config.left.alignFrame : 0;
  const rightRel = rightState ? rightState.frame - config.right.alignFrame : 0;
  const currentRel = Math.max(0, Math.min(visitLen, Math.max(leftRel, rightRel)));
  // Master clock position shown on the scrubber (VIs in VI-paced mode).
  const leftPos = viMode ? viClock.cumL[Math.max(0, Math.min(leftLen, leftRel))] : leftRel;
  const rightPos = viMode ? viClock.cumR[Math.max(0, Math.min(rightLen, rightRel))] : rightRel;
  const currentPos = viMode ? Math.max(leftPos, rightPos) : currentRel;

  const anySeeking = Boolean(leftState?.seeking || rightState?.seeking || barrierActive);
  const anyReady = autoStart
    ? leftStatus === 'ready' && rightStatus === 'ready' && !barrierActive
    : leftStatus === 'ready' || rightStatus === 'ready';

  // Compute cached timeline save-state coverage across ready panes
  const leftCacheFrac =
    leftStatus !== 'ready'
      ? 1
      : leftPrewarm
        ? Math.max(0, Math.min(1, (leftPrewarm.cachedThrough - config.left.alignFrame) / leftLen))
        : 0;
  const rightCacheFrac =
    rightStatus !== 'ready'
      ? 1
      : rightPrewarm
        ? Math.max(0, Math.min(1, (rightPrewarm.cachedThrough - config.right.alignFrame) / rightLen))
        : 0;
  const cachedFrac = anyReady ? Math.min(leftCacheFrac, rightCacheFrac) : 0;
  const cachedStatesCount = Math.min(
    leftStatus === 'ready' ? (leftPrewarm?.trailSize ?? leftState?.trailSize ?? 0) : Infinity,
    rightStatus === 'ready' ? (rightPrewarm?.trailSize ?? rightState?.trailSize ?? 0) : Infinity,
  );

  const liveDist =
    leftState && rightState && !anySeeking ? posDistance(leftState.pos, rightState.pos) : null;
  const curvePt = sampleCurve(div.curve, currentRel);
  const displayDist = liveDist != null ? liveDist : (curvePt?.dist ?? 0);
  const isDialogDiverging = Boolean(curvePt && curvePt.tsA !== curvePt.tsB);
  const isDivergingNow = displayDist > 20 || isDialogDiverging;

  const seekBothPos = (pos, playAfter = false) => {
    if (finishedRef.current) {
      finishedRef.current = false;
      autoplayHud?.onSeek?.();
    }
    const clamped = Math.max(0, Math.min(posMax, Math.round(pos)));
    const rels = relsAt(clamped);
    const leftTarget = config.left.alignFrame + rels.l;
    const rightTarget = config.right.alignFrame + rels.r;
    setIsPlaying(false);
    posRef.current = clamped;
    barrierRef.current = { pos: clamped, leftTarget, rightTarget, playAfter: !!playAfter };
    setBarrierActive(true);
    if (leftStatus === 'ready') {
      sendCmd('left', { cmd: 'seek', frame: leftTarget, safeLand: config.left.safeLand, playAfter: false });
    }
    if (rightStatus === 'ready') {
      sendCmd('right', { cmd: 'seek', frame: rightTarget, safeLand: config.right.safeLand, playAfter: false });
    }
  };
  const seekBothRel = (rel, playAfter = false) => seekBothPos(posFromRel(rel), playAfter);

  // Are both panes exactly where the master clock says they should be?
  const inSync = (() => {
    const want = relsAt(currentPos);
    return (!leftState || leftRel === want.l) && (!rightState || rightRel === want.r);
  })();

  const togglePlay = () => {
    if (autoplayHud?.countdownSec) {
      autoplayHud.onToggleHold();
    } else if (isPlaying) {
      setIsPlaying(false);
      sendCmd('all', { cmd: 'pause' });
    } else if (autoplayHud && currentPos === posMax) {
      seekBothPos(0, true);
    } else if (leftStatus === 'ready' && rightStatus === 'ready' && !inSync) {
      // Snap both panes onto the master clock before starting.
      seekBothPos(viMode ? currentPos : Math.min(leftRel, rightRel), true);
    } else {
      posRef.current = currentPos;
      setIsPlaying(true);
    }
  };

  const stepBoth = (delta) => {
    setIsPlaying(false);
    const nextPos = Math.max(0, Math.min(posMax, currentPos + delta * (viMode ? 2 : 1)));
    const next = relsAt(nextPos);
    if (delta > 0 && !anySeeking && inSync && next.l >= leftRel && next.r >= rightRel) {
      posRef.current = nextPos;
      if (leftStatus === 'ready' && next.l > leftRel) {
        sendCmd('left', { cmd: 'stepTo', frame: config.left.alignFrame + next.l, allowAudio: false });
      }
      if (rightStatus === 'ready' && next.r > rightRel) {
        sendCmd('right', { cmd: 'stepTo', frame: config.right.alignFrame + next.r, allowAudio: false });
      }
    } else {
      seekBothPos(nextPos, false);
    }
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
    const leadRel = Math.max(0, ev.rel_frame - 30);
    seekBothRel(leadRel, false);
  };

  const startDrag = () => {
    wasPlayingBeforeDragRef.current = isPlaying;
    if (isPlaying) setIsPlaying(false);
    if (autoplayHud?.countdownSec && !autoplayHud.paused) autoplayHud.onToggleHold();
  };

  const endDrag = (e) => {
    const resume = wasPlayingBeforeDragRef.current;
    wasPlayingBeforeDragRef.current = false;
    setDragRel(null);
    seekBothPos(Number(e.currentTarget.value), resume);
  };

  const leftSrc = `${BASE}?embed=1&slot=left&m64=${encodeURIComponent(config.left.url)}&version=${config.left.version}&start=${leftInitStartRef.current.start}&land=${leftInitStartRef.current.land}&vstart=${leftInitStartRef.current.start}&vend=${leftInitStartRef.current.vend}&label=${encodeURIComponent(config.left.shortLabel)}`;
  const rightSrc = `${BASE}?embed=1&slot=right&m64=${encodeURIComponent(config.right.url)}&version=${config.right.version}&start=${rightInitStartRef.current.start}&land=${rightInitStartRef.current.land}&vstart=${rightInitStartRef.current.start}&vend=${rightInitStartRef.current.vend}&label=${encodeURIComponent(config.right.shortLabel)}`;

  const gpDelta = div.len_a - div.len_b;

  return (
    <section className={`dual-panel${isDivergingNow ? ' dual-diverging' : ''}`} aria-label="Side-by-side comparison player">
      {autoplayHud ? (
        <AutoplayHud
          hud={autoplayHud}
          liveDelta={inSync ? leftPos - rightPos : null}
          viMode={viMode}
          finished={leftRel === leftLen && rightRel === rightLen}
          seeking={anySeeking || !anyReady}
          label={customRange?.label || 'Visit'}
        />
      ) : (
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
                {' · '}{customRange?.label || `Peak separation ${div.max_pos_dist.toFixed(0)}u · Diverged ${div.diverged_frames}f / ${visitLen}f`}
              </div>
            </div>
          </div>

          <div className="dual-pair-controls">
            <div className="seg-group" role="group" aria-label="Comparison pair">
              <button
                className={`seg-btn${pair === 'jp-us' ? ' active' : ''}`}
                onClick={() => setPair('jp-us')}
              >
                {leftShort} vs {rightShort}
              </button>
              {activeUnmerged && (
                <>
                  <button
                    className={`seg-btn seg-unm${pair === 'unm-jp' ? ' active' : ''}`}
                    onClick={() => setPair('unm-jp')}
                  >
                    Unmerged ({activeUnmerged.save_frames}f) vs {leftShort}
                  </button>
                  <button
                    className={`seg-btn seg-unm${pair === 'unm-us' ? ' active' : ''}`}
                    onClick={() => setPair('unm-us')}
                  >
                    Unmerged vs {rightShort}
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
      )}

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
        {viMode && leftState && rightState && (
          <span className="mono small vi-clock-readout" data-testid="vi-clock-readout" title="VI-paced real-time sync: both panes show where each run is after the same number of real N64 VIs">
            ⏱ +{Math.round(currentPos).toLocaleString('en-US')} VIs ({(currentPos / 60).toFixed(2)}s) ·{' '}
            {leftRel === leftLen && rightRel === rightLen ? (
              'Both visits finished'
            ) : leftRel === leftLen || rightRel === rightLen ? (
              `${leftRel === leftLen ? config.left.shortLabel : config.right.shortLabel} finished`
            ) : leftRel === rightRel ? (
              'even'
            ) : (
              <b className={leftRel > rightRel ? 'pos-fast' : 'pos-slow'}>
                {leftRel > rightRel ? config.left.shortLabel : config.right.shortLabel} +{Math.abs(leftRel - rightRel)}f ahead
              </b>
            )}
          </span>
        )}
        <span className="mono small muted">
          {customRange?.label || 'Visit'} +{currentRel}f / {visitLen}f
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
        {!customRange && (
          <DivergenceBar
            div={div}
            currentRel={currentRel}
            cachedFrac={cachedFrac}
            onSeekRel={(r) => seekBothRel(r, isPlaying)}
          />
        )}
        <input
          type="range"
          className="dual-scrubber"
          min={0}
          max={posMax}
          value={dragRel ?? currentPos}
          disabled={!anyReady}
          onMouseDown={startDrag}
          onTouchStart={startDrag}
          onChange={(e) => setDragRel(Number(e.target.value))}
          onMouseUp={endDrag}
          onTouchEnd={endDrag}
          onKeyUp={(e) => {
            const v = Number(e.currentTarget.value);
            setDragRel(null);
            seekBothPos(v, false);
          }}
          aria-label={viMode ? 'VI-paced visit timeline scrubber (real-N64 VIs)' : 'Synced visit timeline scrubber'}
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
          {autoplayHud?.countdownSec
            ? autoplayHud.paused ? '▶ Resume Autoplay' : '❚❚ Pause Autoplay'
            : isPlaying ? '❚❚ Pause Both' : '▶ Play Both'}
        </button>
        <button onClick={() => stepBoth(-1)} disabled={!anyReady || anySeeking} title="Step both back 1 frame">
          −1f
        </button>
        <button onClick={() => stepBoth(1)} disabled={!anyReady || anySeeking} title="Step both forward 1 frame">
          +1f
        </button>
        <button onClick={() => seekBothRel(0, false)} disabled={!anyReady} title="Return to the start of this visit">
          ↺ Restart {autoplayHud ? 'Clip' : 'Visit'}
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
        {!autoplayHud && (
          <div className="seg-group" role="group" aria-label="Sync mode">
            <button
              className={`seg-btn${!viMode ? ' active' : ''}`}
              onClick={() => onSyncModeChange?.('frames')}
              title="Advance both panes together until each reaches its own visit end"
              data-testid="sync-frames-btn"
            >
              Frame lockstep
            </button>
            <button
              className={`seg-btn${viMode ? ' active' : ''}`}
              onClick={() => onSyncModeChange?.('vi')}
              disabled={!viClock}
              title={
                viClock
                  ? 'VI-paced real-time sync: each pane advances by its measured real-N64 vi_delta per frame (2, or 3+ on lag frames)'
                  : 'VI-paced sync needs deterministic vi_<id>.json lag maps for both runs (main pair only)'
              }
              data-testid="sync-vi-btn"
            >
              VI-paced
            </button>
          </div>
        )}
        <span className="spacer" />
        {anyReady && Number.isFinite(cachedStatesCount) && (
          <span className="small muted mono" title="Dense 30-frame raw-delta save states cached along this visit timeline for instant bit-exact scrubbing">
            ⚡ {cachedStatesCount} states ({Math.round(cachedFrac * 100)}%)
          </span>
        )}
        <span className="small muted mono">
          {leftStatus === 'ready' ? 'L✓' : `L:${leftStatus}`} · {rightStatus === 'ready' ? 'R✓' : `R:${rightStatus}`}
        </span>
      </div>

      {/* Clickable Jump-to-Divergence Moments */}
      {!customRange && (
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
      )}
    </section>
  );
}
