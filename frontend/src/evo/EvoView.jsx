import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import EvoMap3D from './EvoMap3D';
import { zoneName } from '../oss/zones';
import './evo.css';

const OSS_API = import.meta.env?.VITE_OSS_API ?? '/oss';

function Sparkline({ models, metricKey, dir, color }) {
  const vals = models.map((m) => m[metricKey]);
  const nums = vals.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (nums.length < 2) return null;
  const minV = Math.min(...nums);
  const maxV = Math.max(...nums);
  const span = Math.max(1e-6, maxV - minV);
  const W = 310;
  const H = 56;
  const padX = 16;
  const padY = 10;
  const pts = [];
  models.forEach((m, i) => {
    const v = m[metricKey];
    if (typeof v !== 'number' || !Number.isFinite(v)) return;
    const x = padX + (i / Math.max(1, models.length - 1)) * (W - 2 * padX);
    const norm = (v - minV) / span;
    const y = H - padY - norm * (H - 2 * padY);
    pts.push({ x, y, v, m });
  });
  const pathD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  return (
    <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', overflow: 'visible' }}>
      <path d={pathD} fill="none" stroke={color} strokeWidth="2" opacity="0.85" />
      {pts.map((p, i) => (
        <g key={i}>
          <circle cx={p.x} cy={p.y} r="3.6" fill={p.m.color} stroke="#0d1017" strokeWidth="1" />
          <text x={p.x} y={H - 1} textAnchor="middle" fill="#8f9bb5" fontSize="8.5">
            {p.m.short}
          </text>
          <text x={p.x} y={Math.max(9, p.y - 6)} textAnchor="middle" fill="#e3e6ee" fontSize="8.5">
            {metricKey === 'held_iqe' ? p.v.toFixed(2) : Math.round(p.v)}
          </text>
        </g>
      ))}
      <text x={W - 4} y={9} textAnchor="end" fill={dir === 'up' ? '#34d399' : '#f472b6'} fontSize="8.5" fontWeight="700">
        {dir === 'up' ? '↑ higher is better' : '↓ lower is better'}
      </text>
    </svg>
  );
}

export default function EvoView({ state, onState, onBack }) {
  const [indexData, setIndexData] = useState(null);
  const [taskData, setTaskData] = useState(null);
  const [selectedTaskId, setSelectedTaskId] = useState(state?.task || 'wf_fortress');
  const [customZone, setCustomZone] = useState(null); // { level, area, zone } when user picks any other course
  const [availableZones, setAvailableZones] = useState([]);
  const [startAnchors, setStartAnchors] = useState([]);

  // Model visibility & evolution scrubber
  const [activeModels, setActiveModels] = useState(['pink', 'v9_ei', 'v10']);
  const [evoStep, setEvoStep] = useState(5);
  const [autoEvo, setAutoEvo] = useState(false);

  // Interactive Start/Goal & live GPU anytime search (Scattershot Frontier OR Neural-Seeded RHEA!)
  const [pickMode, setPickMode] = useState('pickGoal'); // 'pickGoal' | 'pickStart' | 'orbit'
  const [goalYOffset, setGoalYOffset] = useState(120);
  const [autoSampleOnClick, setAutoSampleOnClick] = useState(true);
  const [searchAlgo, setSearchAlgo] = useState('scattershot'); // 'scattershot' | 'rhea'
  const [liveMode, setLiveMode] = useState('auto'); // 'auto' | 'direct' | 'subgoal' | 'beam'
  const [horizon, setHorizon] = useState(192);
  const [customStart, setCustomStart] = useState(null); // { id, pos:[x,y,z], chain_m64?, chain_frame? }
  const [customGoal, setCustomGoal] = useState(null);   // [x, y, z]
  const [liveResult, setLiveResult] = useState(null);
  const [sampling, setSampling] = useState(false);
  const [waveCount, setWaveCount] = useState(0);
  const [liveErr, setLiveErr] = useState(null);
  const runTokenRef = useRef(0);
  const abortRef = useRef(null);
  const initialSid = useRef(state?.sid || null);
  const sessionIdRef = useRef(initialSid.current);
  const restoredSidRef = useRef(false);

  // Pause polling in the browser WITHOUT deleting the live search session on the server
  // (so watching each model's SM64 replay and clicking `← Evolution` keeps the exact same search!).
  const pauseLiveSampling = useCallback(() => {
    runTokenRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setSampling(false);
  }, []);

  const stopLiveSampling = useCallback(() => {
    runTokenRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    const sid = sessionIdRef.current;
    sessionIdRef.current = null;
    if (sid) {
      fetch(`${OSS_API}/api/evo/search/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sid }),
      }).catch(() => {});
    }
    setSampling(false);
  }, []);

  useEffect(() => () => pauseLiveSampling(), [pauseLiveSampling]);

  // 24-arm animation scrubber (0..148 steps = 0..592f)
  const [stepIdx, setStepIdx] = useState(148);
  const [playingTime, setPlayingTime] = useState(false);
  const [showRef, setShowRef] = useState(true);
  const [fitKey, setFitKey] = useState(0);
  const [chartMetric, setChartMetric] = useState('avg_closed');

  // 1) Load master evolution index + available live zones
  useEffect(() => {
    fetch(`${OSS_API}/api/evo`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => {
        setIndexData(d);
        if (d.models?.length) {
          const ids = d.models.map((m) => m.id);
          const def = ['pink', 'v16', 'techforge'].filter((x) => ids.includes(x));
          if (!initialSid.current) setActiveModels(def.length ? def : [ids[ids.length - 1]]);
          setEvoStep(ids.length - 1);
        }
      })
      .catch((e) => setLiveErr(`Couldn't load /api/evo: ${e.message}`));

    fetch(`${OSS_API}/api/evo/zones`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.zones) setAvailableZones(d.zones);
      })
      .catch(() => {});
  }, []);

  // 1b) Restore paused search session immediately when returning via `← Evolution` (`?evo=...&sid=...`)!
  useEffect(() => {
    const sid = state?.sid;
    if (!sid || restoredSidRef.current) return;
    restoredSidRef.current = true;
    fetch(`${OSS_API}/api/evo/search/state?session_id=${encodeURIComponent(sid)}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => {
        if (!d?.ok) return;
        sessionIdRef.current = d.session_id || sid;
        if (d.algo) setSearchAlgo(d.algo);
        const mKeys = Object.keys(d.models || {});
        if (mKeys.length) setActiveModels(mKeys);
        const firstM = mKeys.length ? d.models[mKeys[0]] : null;
        if (d.level && d.area && d.zone) {
          // If session was on a custom course, ensure the right 3D level mesh loads!
          setCustomZone((prev) => prev);
        }
        setCustomStart({ id: d.start_id, pos: d.start });
        setCustomGoal(d.goal);
        setLiveResult(d);
        setWaveCount(firstM?.wave ?? firstM?.gen ?? 1);
        setFitKey((k) => k + 1);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 2) Load pre-exported benchmark task JSON when selectedTaskId changes
  const prevTaskRef = useRef(selectedTaskId);
  useEffect(() => {
    if (!selectedTaskId || customZone) return;
    const taskChanged = prevTaskRef.current !== selectedTaskId;
    prevTaskRef.current = selectedTaskId;
    if (taskChanged) {
      setLiveResult(null);
      setCustomStart(null);
      setCustomGoal(null);
      setLiveErr(null);
      sessionIdRef.current = null;
      onState?.({ task: selectedTaskId, sid: undefined });
    } else {
      onState?.({ task: selectedTaskId, sid: sessionIdRef.current || state?.sid });
    }
    fetch(`${OSS_API}/evo/tasks/${encodeURIComponent(selectedTaskId)}.json`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => {
        setTaskData(d);
        setFitKey((k) => k + 1);
        setStepIdx(148);
      })
      .catch((e) => setLiveErr(`Failed loading task: ${e.message}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTaskId, customZone]);

  const activeZone = customZone?.zone ?? liveResult?.zone ?? taskData?.task?.zone ?? null;
  const activeLevel = customZone?.level ?? liveResult?.level ?? taskData?.task?.level ?? 24;
  const activeArea = customZone?.area ?? liveResult?.area ?? taskData?.task?.area ?? 1;

  // 3) Fetch real power-on start anchors for the current SM64 level/area!
  useEffect(() => {
    if (!activeLevel) return;
    fetch(`${OSS_API}/api/evo/starts?level=${activeLevel}&area=${activeArea}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.starts) {
          setStartAnchors(d.starts);
          if (customZone && d.starts.length && !customStart) {
            setCustomStart({ id: d.starts[0].id, pos: d.starts[0].pos });
          }
        }
      })
      .catch(() => setStartAnchors([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeLevel, activeArea, customZone]);

  // 4) Auto-play evolution generations (Pink -> V8 -> V8.1 -> V9 -> V9-EI -> V10)
  useEffect(() => {
    if (!autoEvo || !indexData?.models?.length) return;
    const t = setInterval(() => {
      setEvoStep((prev) => {
        const next = (prev + 1) % indexData.models.length;
        setActiveModels([indexData.models[next].id]);
        return next;
      });
    }, 1700);
    return () => clearInterval(t);
  }, [autoEvo, indexData]);

  // 5) Animate 24 Mario dots across frames 0..horizon
  const maxStep = useMemo(() => {
    const src = liveResult?.models ?? taskData?.models ?? {};
    let mx = 148;
    for (const v of Object.values(src)) {
      const len = v?.arms?.[0]?.pts?.length;
      if (len) mx = Math.max(mx, len - 1);
    }
    return mx;
  }, [liveResult, taskData]);

  useEffect(() => {
    if (!playingTime) return;
    const t = setInterval(() => {
      setStepIdx((s) => (s >= maxStep ? 0 : s + 2));
    }, 45);
    return () => clearInterval(t);
  }, [playingTime, maxStep]);

  const curStartPos = customStart?.pos ?? liveResult?.start ?? taskData?.task?.start ?? null;
  const curGoalPos = customGoal ?? liveResult?.goal ?? taskData?.task?.goal ?? null;

  // 6) Proper Anytime Search loop: `/search/start` -> continuous `/search/step` until user clicks Stop!
  //    Supports BOTH Anytime Frontier Scattershot (`algo='scattershot'`) AND Neural-Seeded RHEA (`algo='rhea'`)!
  const startLiveSampling = useCallback(
    async (overrideStart = null, overrideGoal = null, overrideModels = null, overrideAlgo = null) => {
      const sObj = overrideStart ?? customStart;
      const gPos = overrideGoal ?? customGoal ?? taskData?.task?.goal;
      const mods = overrideModels ?? activeModels;
      const algo = overrideAlgo ?? searchAlgo;
      if ((!gPos && algo !== 'osrrtv2' && algo !== 'rrtstar') || !mods.length) return;

      // Cleanly cancel any previous anytime search session
      stopLiveSampling();
      runTokenRef.current += 1;
      const myToken = runTokenRef.current;
      const ac = new AbortController();
      abortRef.current = ac;

      setSampling(true);
      setWaveCount(0);
      setLiveErr(null);

      try {
        const startPayload = {
          algo,
          level: activeLevel,
          area: activeArea,
          goal_xyz: gPos,
          models: mods,
          mode: liveMode,
          step_horizon: algo === 'rhea' ? 256 : horizon,
        };
        if (sObj?.chain_m64) {
          startPayload.chain_m64 = sObj.chain_m64;
          startPayload.chain_frame = sObj.chain_frame;
        } else if (sObj?.id) {
          startPayload.start_id = sObj.id;
        } else if (sObj?.pos || curStartPos) {
          startPayload.start_xyz = sObj?.pos ?? curStartPos;
        }

        // Wave 1: initialize persistent savestate frontier / RHEA population on GPU!
        const r0 = await fetch(`${OSS_API}/api/evo/search/start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(startPayload),
          signal: ac.signal,
        });
        const d0 = await r0.json();
        if (runTokenRef.current !== myToken) return;
        if (!r0.ok || !d0.ok) throw new Error(d0.error || `HTTP ${r0.status}`);

        sessionIdRef.current = d0.session_id;
        onState?.({ task: selectedTaskId, sid: d0.session_id });
        setCustomStart({ id: d0.start_id, pos: d0.start });
        setCustomGoal(d0.goal);
        setLiveResult(d0);
        setWaveCount(1);

        // Waves 2..∞: keep expanding persistent frontier / evolving RHEA generations until Stop!
        let wave = 1;
        while (runTokenRef.current === myToken) {
          await new Promise((res) => setTimeout(res, 50));
          if (runTokenRef.current !== myToken) break;
          const r = await fetch(`${OSS_API}/api/evo/search/step`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              session_id: d0.session_id,
              step_horizon: algo === 'rhea' ? 256 : horizon,
            }),
            signal: ac.signal,
          });
          const d = await r.json();
          if (runTokenRef.current !== myToken) break;
          if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
          wave += 1;
          setLiveResult(d);
          setWaveCount(wave);
        }
      } catch (e) {
        if (e?.name !== 'AbortError' && runTokenRef.current === myToken) {
          setLiveErr(String(e.message ?? e));
        }
      } finally {
        if (runTokenRef.current === myToken) {
          setSampling(false);
        }
      }
    },
    [activeLevel, activeArea, activeModels, customStart, customGoal, curStartPos, taskData, liveMode, horizon, searchAlgo, stopLiveSampling, onState, selectedTaskId],
  );

  const handlePickGoal = useCallback(
    (gPos) => {
      setCustomGoal(gPos);
      if (autoSampleOnClick) startLiveSampling(null, gPos, null);
    },
    [autoSampleOnClick, startLiveSampling],
  );

  const handlePickStart = useCallback(
    (anchor) => {
      setCustomStart(anchor);
      if (autoSampleOnClick && (customGoal || taskData?.task?.goal)) {
        startLiveSampling(anchor, null, null);
      }
    },
    [autoSampleOnClick, customGoal, taskData, startLiveSampling],
  );

  const handleContinueFromModel = (mid, mData) => {
    if (!mData?.m64 || mData.base_frame == null) return;
    const bestArm = mData.arms?.[mData.best_k ?? 0];
    const bestPts = bestArm?.pts || [];
    const endPos = bestPts[bestPts.length - 1] || curStartPos;
    const chainStart = {
      id: `chain_${mid}`,
      pos: endPos,
      chain_m64: mData.m64,
      chain_frame: mData.base_frame + (bestArm?.best_f ?? horizon - 1),
    };
    setCustomStart(chainStart);
    startLiveSampling(chainStart, curGoalPos, activeModels);
  };

  const modelsMeta = useMemo(() => indexData?.models ?? [], [indexData]);
  const activeResultsMap = useMemo(() => liveResult?.models ?? taskData?.models ?? {}, [liveResult, taskData]);

  const visibleLayers = useMemo(() => {
    return modelsMeta
      .filter((m) => activeModels.includes(m.id) && activeResultsMap[m.id])
      .map((m) => ({
        id: m.id,
        label: m.label,
        color: m.color,
        ...activeResultsMap[m.id],
      }));
  }, [modelsMeta, activeModels, activeResultsMap]);

  const toggleModel = (mid) => {
    setAutoEvo(false);
    setActiveModels((prev) => (prev.includes(mid) ? prev.filter((x) => x !== mid) : [...prev, mid]));
  };

  const onScrubEvo = (idx) => {
    setAutoEvo(false);
    setEvoStep(idx);
    if (modelsMeta[idx]) setActiveModels([modelsMeta[idx].id]);
  };

  const metricInfo = (indexData?.metrics_guide ?? []).find((g) => g.key === chartMetric) ?? {
    key: 'avg_closed', label: '600f Closure %', dir: 'up',
  };

  return (
    <div className="evo-shell">
      {/* Top Bar */}
      <header className="evo-top">
        <button onClick={onBack}>← Replays</button>
        <h2>SM64 Model Evolution &amp; Live Scattershot</h2>

        <select
          value={customZone ? `z:${customZone.level}:${customZone.area}` : `t:${selectedTaskId}`}
          onChange={(e) => {
            stopLiveSampling();
            const v = e.target.value;
            if (v.startsWith('t:')) {
              setCustomZone(null);
              setSelectedTaskId(v.slice(2));
            } else {
              const [, lv, ar] = v.split(':');
              const zObj = { level: Number(lv), area: Number(ar), zone: Number(lv) * 256 + Number(ar) };
              setCustomZone(zObj);
              setTaskData(null);
              setLiveResult(null);
              setCustomStart(null);
              setCustomGoal(null);
              setFitKey((k) => k + 1);
            }
          }}
        >
          <optgroup label="Held-Out 70-Star 600f Benchmarks">
            {(indexData?.tasks ?? []).map((t) => (
              <option key={t.id} value={`t:${t.id}`}>
                {t.name} ({t.start_dist}u)
              </option>
            ))}
          </optgroup>
          {availableZones.length > 0 && (
            <optgroup label="Freeform Interactive SM64 Courses">
              {availableZones.map((z) => (
                <option key={z.zone} value={`z:${z.level}:${z.area}`}>
                  {zoneName(z.zone)} ({z.count} starts)
                </option>
              ))}
            </optgroup>
          )}
        </select>

        <div className="evo-pill-group">
          <button
            className={pickMode === 'pickGoal' ? 'evo-btn-goal' : ''}
            onClick={() => setPickMode('pickGoal')}
            title="Click anywhere on the 3D SM64 level to set Goal & sample toward it!"
          >
            🎯 Click Goal
          </button>
          <button
            className={pickMode === 'pickStart' ? 'evo-btn-start' : ''}
            onClick={() => setPickMode('pickStart')}
            title="Click anywhere on the 3D SM64 level (or cyan pins) to snap Start!"
          >
            🚩 Click Start
          </button>
          <button
            className={pickMode === 'orbit' ? 'evo-btn-active' : ''}
            onClick={() => setPickMode('orbit')}
          >
            🧭 Orbit
          </button>
        </div>

        <label className="evo-row" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }} title="Lift clicked goal point above the floor (for floating stars/ledges)">
          Goal +Y:
          <input
            type="range"
            min="0"
            max="1200"
            step="40"
            value={goalYOffset}
            onChange={(e) => setGoalYOffset(Number(e.target.value))}
            style={{ width: 64 }}
          />
          <span>+{goalYOffset}</span>
        </label>

        <div className="evo-pill-group">
          <button
            className={searchAlgo === 'osrrtv2' ? 'evo-btn-active' : ''}
            onClick={() => {
              setSearchAlgo('osrrtv2');
              setPickMode('orbit');
              if (sampling) startLiveSampling(null, null, null, 'osrrtv2');
            }}
            title="Pure unbiased OSRRTV2 cell-frontier exploration (NO goal, NO goal bias, NO subgoals)"
          >
            🌐 OSRRTV2
          </button>
          <button
            className={searchAlgo === 'scattershot' ? 'evo-btn-active' : ''}
            onClick={() => {
              setSearchAlgo('scattershot');
              if (sampling) startLiveSampling(null, null, null, 'scattershot');
            }}
            title="Persistent real-SM64 spatial-cell frontier scattershot search"
          >
            🌲 Scattershot
          </button>
          <button
            className={searchAlgo === 'rhea' ? 'evo-btn-active' : ''}
            onClick={() => {
              setSearchAlgo('rhea');
              if (sampling) startLiveSampling(null, null, null, 'rhea');
            }}
            title="Rolling Horizon Evolutionary Algorithm seeded & tail-mutated with Backbone CVAE candidates"
          >
            🧬 RHEA
          </button>
          <button
            className={searchAlgo === 'rrtstar' ? 'evo-btn-active' : ''}
            onClick={() => {
              setSearchAlgo('rrtstar');
              setPickMode('orbit');
              if (sampling) startLiveSampling(null, null, null, 'rrtstar');
            }}
            title="Genuine RRT* with Heavy Pink-Noise GA steering (Euclidean vs Parameter-Free RefGraph vs WorldCRL-V4/V5)"
          >
            🌟 RRT*
          </button>
          <button
            className={searchAlgo === 'informed_rrt' ? 'evo-btn-active' : ''}
            onClick={() => {
              setSearchAlgo('informed_rrt');
              if (sampling) startLiveSampling(null, null, null, 'informed_rrt');
            }}
            title="Goal-Directed Informed RRT* with shrinking ellipsoid pruning + Pink-Noise GA + exact game-confirmed frame counts"
          >
            🎯 Informed RRT*
          </button>
          <button
            className={searchAlgo === 'obrrt' ? 'evo-btn-active' : ''}
            onClick={() => {
              setSearchAlgo('obrrt');
              if (sampling) startLiveSampling(null, null, null, 'obrrt');
            }}
            title="Objective-RRT using the Backbone models as Voronoi goal-directed STEER samplers"
          >
            🎯 Obj-RRT
          </button>
        </div>

        {sampling ? (
          <button className="evo-btn-goal" onClick={pauseLiveSampling}>
            ⏸ Pause ({searchAlgo === 'rhea' ? `Gen ${waveCount}` : `Wave ${waveCount}`})
          </button>
        ) : (
          <>
            {sessionIdRef.current && liveResult && (
              <button
                className="evo-btn-run"
                onClick={async () => {
                  const sid = sessionIdRef.current;
                  if (!sid) return;
                  runTokenRef.current += 1;
                  const myToken = runTokenRef.current;
                  const ac = new AbortController();
                  abortRef.current = ac;
                  setSampling(true);
                  setLiveErr(null);
                  let wave = waveCount;
                  try {
                    while (runTokenRef.current === myToken) {
                      const r = await fetch(`${OSS_API}/api/evo/search/step`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          session_id: sid,
                          step_horizon: searchAlgo === 'rhea' ? 256 : horizon,
                        }),
                        signal: ac.signal,
                      });
                      const d = await r.json();
                      if (runTokenRef.current !== myToken) break;
                      if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
                      wave += 1;
                      setLiveResult(d);
                      setWaveCount(wave);
                      await new Promise((res) => setTimeout(res, 50));
                    }
                  } catch (e) {
                    if (e?.name !== 'AbortError' && runTokenRef.current === myToken) {
                      setLiveErr(String(e.message ?? e));
                    }
                  } finally {
                    if (runTokenRef.current === myToken) setSampling(false);
                  }
                }}
              >
                ▶ Resume ({waveCount}W)
              </button>
            )}
            <button
              className="evo-btn-run"
              disabled={(searchAlgo !== 'osrrtv2' && searchAlgo !== 'rrtstar' && !curGoalPos) || !activeModels.length}
              onClick={() => startLiveSampling()}
            >
              ⚡ {liveResult ? 'Restart' : 'Run'} {searchAlgo === 'osrrtv2' ? 'OSRRTV2' : searchAlgo === 'rrtstar' ? 'RRT*' : searchAlgo === 'informed_rrt' ? 'Informed RRT*' : searchAlgo === 'rhea' ? 'RHEA' : searchAlgo === 'obrrt' ? 'Obj-RRT' : 'Scattershot'}
            </button>
          </>
        )}

        {liveResult && (
          <button
            onClick={() => {
              stopLiveSampling();
              setLiveResult(null);
              setWaveCount(0);
              setCustomStart(null);
              setCustomGoal(null);
              onState?.({ task: selectedTaskId, sid: undefined });
            }}
          >
            Reset Preset
          </button>
        )}
      </header>

      {/* Left Sidebar */}
      <aside className="evo-side">
        {/* Interactive Live Controls */}
        <div className="evo-card">
          <div className="evo-card-title">
            <span>Interactive Sampler</span>
            <span className="evo-status-live">
              {sampling ? `LIVE · WAVE ${waveCount}` : liveResult ? `PAUSED · ${waveCount}W (${liveResult.total_secs}s/w)` : 'PRESET'}
            </span>
          </div>
          <div className="evo-row-wrap" style={{ marginBottom: 6 }}>
            <label className="evo-row">
              Mode:
              <select value={liveMode} onChange={(e) => setLiveMode(e.target.value)}>
                <option value="auto">Auto (best per model)</option>
                <option value="direct">Direct 600f CVAE</option>
                <option value="subgoal">Hierarchical Subgoal</option>
                <option value="beam">Max-Entropy Beam</option>
              </select>
            </label>
            <label className="evo-row">
              Step:
              <select value={horizon} onChange={(e) => setHorizon(Number(e.target.value))}>
                <option value={128}>128f/wave (fast)</option>
                <option value={192}>192f/wave (balanced)</option>
                <option value={256}>256f/wave (long)</option>
              </select>
            </label>
          </div>
          <div className="evo-row-wrap">
            <label className="evo-row" style={{ cursor: 'pointer' }}>
              <input type="checkbox" checked={autoSampleOnClick} onChange={(e) => setAutoSampleOnClick(e.target.checked)} />
              Auto-sample on click
            </label>
            <label className="evo-row" style={{ cursor: 'pointer' }}>
              <input type="checkbox" checked={showRef} onChange={(e) => setShowRef(e.target.checked)} />
              WR Ghost
            </label>
          </div>
          {curStartPos && curGoalPos && (
            <div className="evo-note" style={{ marginTop: 6 }}>
              Start: <b>({curStartPos.map(Math.round).join(', ')})</b> → Goal: <b>({curGoalPos.map(Math.round).join(', ')})</b>
              {' · '}Dist: <b>{Math.round(Math.hypot(curGoalPos[0] - curStartPos[0], curGoalPos[1] - curStartPos[1], curGoalPos[2] - curStartPos[2]))}u</b>
            </div>
          )}
          {liveErr && <div className="evo-status-err" style={{ marginTop: 5 }}>{liveErr}</div>}
        </div>

        {/* Evolution Timeline Scrubber */}
        <div className="evo-card">
          <div className="evo-card-title">
            <span>Generation Timeline</span>
            <button
              className={`evo-mini-btn ${autoEvo ? 'evo-btn-active' : ''}`}
              onClick={() => setAutoEvo((v) => !v)}
            >
              {autoEvo ? '⏸ Stop' : '▶ Auto-Play'}
            </button>
          </div>
          <input
            type="range"
            className="evo-slider"
            min={0}
            max={Math.max(0, modelsMeta.length - 1)}
            value={Math.min(evoStep, Math.max(0, modelsMeta.length - 1))}
            onChange={(e) => onScrubEvo(Number(e.target.value))}
          />
          <div className="evo-row" style={{ justifyContent: 'space-between', marginTop: 4 }}>
            <span style={{ fontWeight: 700, color: modelsMeta[evoStep]?.color }}>
              {modelsMeta[evoStep]?.label ?? 'Loading...'}
            </span>
            <button
              className="evo-mini-btn"
              onClick={() => {
                setAutoEvo(false);
                setActiveModels(['pink', 'v9_ei', 'v10'].filter((id) => modelsMeta.some((m) => m.id === id)));
              }}
            >
              Compare Top 3
            </button>
          </div>
          {modelsMeta[evoStep]?.note && (
            <div className="evo-note" style={{ marginTop: 4 }}>{modelsMeta[evoStep].note}</div>
          )}
        </div>

        {/* Model Checkboxes & Per-Task Results + Watch in SM64 */}
        <div className="evo-card">
          <div className="evo-card-title">
            <span>24-Arm Models (Overlay)</span>
            <span className="evo-badge-up">{searchAlgo === 'osrrtv2' || searchAlgo === 'rrtstar' ? 'Cells ↑' : 'Closure ↑'}</span>
          </div>
          <div className="evo-model-list">
            {modelsMeta.map((m) => {
              const checked = activeModels.includes(m.id);
              const res = activeResultsMap[m.id];
              const maxBkt = Math.max(1, ...Object.values(activeResultsMap).map((r) => r?.buckets || 0));
              const pct = res?.no_goal ? (100 * (res.buckets || 0)) / maxBkt : (res?.closed ?? 0);
              return (
                <div key={m.id} className={`evo-model-row ${checked ? 'is-active' : ''}`}>
                  <input type="checkbox" checked={checked} onChange={() => toggleModel(m.id)} />
                  <span className="evo-swatch" style={{ background: m.color }} />
                  <div>
                    <div className="evo-model-name">
                      {m.short}{' '}
                      <span style={{ color: res?.solved ? '#34d399' : m.color, fontWeight: 700 }}>
                        {res
                          ? res.no_goal
                            ? `${res.buckets} cells`
                            : res.solved
                              ? `SOLVED ${res.best_hit_frames}f!`
                              : `${res.closed.toFixed(1)}%`
                          : '—'}
                      </span>
                    </div>
                    <div className="evo-model-sub">
                      {res
                        ? res.no_goal
                          ? `spread ${res.max_spread ?? res.min_dist}u · dy +${res.max_dy ?? 0}u${res.rewires != null ? ` · ${res.rewires} rew (-${res.rewire_saved_f ?? 0}f)` : ''}${res.total_frames_sim ? ` · ${(res.total_frames_sim / 1000).toFixed(0)}k f` : ''}`
                          : `${res.min_dist}u left · ${res.buckets} cells${res.rewires != null ? ` · ${res.rewires} rew (-${res.rewire_saved_f ?? 0}f)` : ''}${res.total_frames_sim ? ` · ${(res.total_frames_sim / 1000).toFixed(0)}k f` : ''}${res.committed_f ? ` · R${res.roll_step}(${res.committed_f}f)` : ''}`
                        : `Data: ${(m.data_snaps / 1e6).toFixed(2)}M snaps`}
                    </div>
                    {res && (
                      <div className="evo-bar-wrap">
                        <div className="evo-bar-fill" style={{ width: `${Math.min(100, pct)}%`, background: m.color }} />
                      </div>
                    )}
                  </div>
                  <div className="evo-mini-actions">
                    {res?.m64 && (
                      <button
                        className="evo-mini-btn"
                        title="Play best arm in built-in SM64 WASM emulator!"
                        onClick={() => {
                          pauseLiveSampling();
                          // Open in a clean page load (freeing Three.js WebGL before SM64 WASM boots)
                          // while preserving `sid` so clicking `← Evolution` restores this EXACT search session!
                          const m64Url = `${OSS_API}/evo/${res.m64}`;
                          const dest = new URL(window.location.href);
                          dest.search = '';
                          dest.searchParams.set('m64', m64Url);
                          if (res.start_frame) dest.searchParams.set('start', String(res.start_frame));
                          dest.searchParams.set('back', 'evo');
                          dest.searchParams.set('evo', selectedTaskId || '');
                          const sid = sessionIdRef.current || liveResult?.session_id;
                          if (sid) dest.searchParams.set('sid', sid);
                          window.location.assign(dest.toString());
                        }}
                      >
                        ▶ SM64
                      </button>
                    )}
                    {res?.m64 && res?.base_frame != null && (
                      <button
                        className="evo-mini-btn"
                        title="Chain: set best arm's closest point as new Start & keep exploring!"
                        onClick={() => handleContinueFromModel(m.id, res)}
                      >
                        ↪
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Held-Out Metrics Progression Chart & Up/Down Guide */}
        <div className="evo-card">
          <div className="evo-card-title">
            <span>Progression Metrics</span>
            <select value={chartMetric} onChange={(e) => setChartMetric(e.target.value)} style={{ fontSize: 11 }}>
              <option value="avg_closed">600f Closure % (↑)</option>
              <option value="held_iqe">IQE Error (↓)</option>
              <option value="held_sub_u">Subgoal Error u (↓)</option>
              <option value="held_p1f_edge">1f Button Edge % (↑)</option>
            </select>
          </div>
          <Sparkline
            models={modelsMeta}
            metricKey={chartMetric}
            dir={metricInfo.dir}
            color={metricInfo.dir === 'up' ? '#34d399' : '#f472b6'}
          />
          <table className="evo-metrics-table" style={{ marginTop: 6 }}>
            <thead>
              <tr>
                <th>Model</th>
                <th>600f <span className="evo-badge-up">↑</span></th>
                <th>IQE <span className="evo-badge-down">↓</span></th>
                <th>Sub <span className="evo-badge-down">↓</span></th>
                <th>1f <span className="evo-badge-up">↑</span></th>
              </tr>
            </thead>
            <tbody>
              {modelsMeta.map((m) => (
                <tr key={m.id}>
                  <td style={{ color: m.color, fontWeight: 600 }}>{m.short}</td>
                  <td>{m.avg_closed != null ? `${m.avg_closed}%` : '—'}</td>
                  <td>{m.held_iqe != null ? m.held_iqe.toFixed(2) : '—'}</td>
                  <td>{m.held_sub_u != null ? `${m.held_sub_u}u` : '—'}</td>
                  <td>{m.held_p1f_edge != null ? `${m.held_p1f_edge}%` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </aside>

      {/* Main 3D SM64 Scattershot Viewport */}
      <main style={{ position: 'relative', width: '100%', height: '100%' }}>
        <EvoMap3D
          zone={activeZone}
          startPos={curStartPos}
          goalPos={searchAlgo === 'osrrtv2' || searchAlgo === 'rrtstar' || liveResult?.no_goal ? null : curGoalPos}
          refPts={taskData?.task?.ref_pts}
          showRef={searchAlgo !== 'osrrtv2' && searchAlgo !== 'rrtstar' && !liveResult?.no_goal && showRef && !customZone}
          layers={visibleLayers}
          stepIdx={stepIdx}
          pickMode={pickMode}
          goalYOffset={goalYOffset}
          startAnchors={startAnchors}
          onPickGoal={handlePickGoal}
          onPickStart={handlePickStart}
          fitKey={fitKey}
        />

        {/* Bottom 24-Arm Time Scrubber */}
        <div className="evo-map-bottom">
          <button
            className={playingTime ? 'evo-btn-active' : ''}
            onClick={() => {
              if (!playingTime && stepIdx >= maxStep) setStepIdx(0);
              setPlayingTime((p) => !p);
            }}
          >
            {playingTime ? '⏸ Pause' : '▶ Animate 24 Arms'}
          </button>
          <input
            type="range"
            className="evo-slider"
            min={0}
            max={maxStep}
            value={Math.min(stepIdx, maxStep)}
            onChange={(e) => {
              setPlayingTime(false);
              setStepIdx(Number(e.target.value));
            }}
          />
          <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', minWidth: 96, textAlign: 'right' }}>
            t = {stepIdx * 4}f / {maxStep * 4}f
          </span>
        </div>
      </main>
    </div>
  );
}
