import { useEffect, useMemo, useRef, useState } from 'react';
import { RomDialog } from '../components/RomGate';
import { RomContext } from '../lib/romContext';
import { addRom, storedVersions } from '../lib/roms';
import { formatClock, formatNum } from './api';

const BASE = import.meta.env.BASE_URL.replace(/\/?$/, '/');

/**
 * Collapsible docked Live SM64 WASM Replay Player for Venturi Atlas Explorer.
 *
 * Uses the proven `EmbedPlayer` (`?embed=1&slot=venturi`) with `safePlayer.js`
 * raw-delta 30f savestates + pre-warmed visit checkpoints so clicking backward
 * on the timeline or jumping to an earlier Lens restores the nearest savestate
 * `<= targetFrame` and steps deterministically to exact `targetFrame`.
 */
export default function VenturiLiveDock({
  replayFile,
  version = 'jp',
  star,
  activeFrame,
  seekSeq,
  playing,
  speed,
  muted,
  onSpeedChange,
  onMutedChange,
  onPlayToggle,
  onLiveState,
  onClose,
}) {
  const iframeRef = useRef(null);
  const [hasRom, setHasRom] = useState(null); // null=checking | true | false
  const [askRom, setAskRom] = useState(false);
  const [ready, setReady] = useState(false);
  const romCtxVal = useMemo(
    () => ({
      stored: hasRom ? [version] : [],
      add: async (file) => addRom(await file.arrayBuffer()),
    }),
    [hasRom, version],
  );
  const [liveInfo, setLiveInfo] = useState(null);
  const [prewarm, setPrewarm] = useState(null);
  const initialParamsRef = useRef(null);
  if (!initialParamsRef.current && replayFile) {
    initialParamsRef.current = {
      replayFile,
      version,
      start: Math.max(0, Math.round(activeFrame || star?.start_frame || 0)),
      land: star?.safe_land ?? 0,
      vstart: star?.start_frame ?? 0,
      vend: star?.end_frame ?? 0,
    };
  }

  useEffect(() => {
    let cancelled = false;
    storedVersions()
      .then((vs) => {
        if (!cancelled) setHasRom(vs.includes(version));
      })
      .catch(() => {
        if (!cancelled) setHasRom(false);
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  const postCmd = (payload) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage({ type: 'sm64-cmd', slot: 'venturi', ...payload }, window.location.origin);
    } catch {
      // Ignore transient unmount races.
    }
  };

  // Listen to EmbedPlayer messages
  useEffect(() => {
    const onMsg = (e) => {
      if (e.origin !== window.location.origin) return;
      const m = e.data;
      if (!m || m.slot !== 'venturi') return;
      if (m.type === 'sm64-embed-ready') {
        setReady(true);
      } else if (m.type === 'sm64-embed-missing-rom') {
        setHasRom(false);
      } else if (m.type === 'sm64-embed-prewarm') {
        setPrewarm(m);
      } else if (m.type === 'sm64-embed-state') {
        setLiveInfo(m);
        onLiveState?.(m);
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [onLiveState]);

  // Execute explicit seeks (including backward savestate seeks!) whenever seekSeq bumps
  const lastSeekSeqRef = useRef(0);
  useEffect(() => {
    if (!ready || !seekSeq || seekSeq === lastSeekSeqRef.current) return;
    lastSeekSeqRef.current = seekSeq;
    postCmd({
      cmd: 'seek',
      frame: Math.max(0, Math.round(activeFrame || 0)),
      safeLand: star?.safe_land,
      visitStart: star?.start_frame,
      visitEnd: star?.end_frame,
      playAfter: Boolean(playing),
    });
  }, [ready, seekSeq, activeFrame, star, playing]);

  // Sync play / pause
  const lastPlayRef = useRef(playing);
  useEffect(() => {
    if (!ready) return;
    if (lastPlayRef.current === playing) return;
    lastPlayRef.current = playing;
    postCmd({ cmd: playing ? 'play' : 'pause' });
  }, [ready, playing]);

  // Sync speed & audio
  useEffect(() => {
    if (!ready) return;
    postCmd({ cmd: 'speed', speed });
  }, [ready, speed]);

  useEffect(() => {
    if (!ready) return;
    postCmd({ cmd: 'audio', on: !muted });
  }, [ready, muted]);

  const init = initialParamsRef.current;
  const src = init
    ? `${BASE}?embed=1&slot=venturi&m64=${encodeURIComponent(`${BASE}${init.replayFile}`)}&version=${encodeURIComponent(init.version)}&start=${init.start}&land=${init.land}&vstart=${init.vstart}&vend=${init.vend}&label=${encodeURIComponent('Venturi JP 120★')}`
    : '';

  return (
    <div className="venturi-live-dock" data-testid="venturi-live-dock">
      <div className="venturi-live-head">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 11.5 }}>
          <span style={{ width: 7, height: 7, borderRadius: '50%', background: ready ? '#34d399' : '#f59e0b' }} />
          Live SM64 WASM ({version.toUpperCase()})
        </span>
        <span className="oss2-muted oss2-mono" style={{ fontSize: 10.5 }}>
          {liveInfo ? (
            <>
              f{formatNum(liveInfo.frame)}
              {liveInfo.seeking ? ' (seeking…)' : ''}
              {liveInfo.trailSize > 0 ? ` · ${liveInfo.trailSize} savestates` : ''}
            </>
          ) : hasRom === false ? (
            'ROM not stored'
          ) : (
            'Booting…'
          )}
        </span>
        <div style={{ display: 'flex', gap: 4 }}>
          {hasRom && (
            <>
              <button
                className="oss2-btn"
                style={{ padding: '1px 6px', fontSize: 10.5 }}
                onClick={onPlayToggle}
                title={playing ? 'Pause live WASM replay' : 'Play live WASM replay'}
              >
                {playing ? '⏸' : '▶'}
              </button>
              <button
                className="oss2-btn"
                style={{ padding: '1px 6px', fontSize: 10.5 }}
                onClick={() => onMutedChange?.(!muted)}
                title={muted ? 'Unmute audio' : 'Mute audio'}
              >
                {muted ? '🔇' : '🔊'}
              </button>
              <select
                className="oss2-select"
                style={{ padding: '1px 4px', fontSize: 10.5, maxWidth: 64 }}
                value={speed}
                onChange={(e) => onSpeedChange?.(Number(e.target.value))}
                title="Playback speed"
              >
                <option value={0.25}>0.25×</option>
                <option value={0.5}>0.5×</option>
                <option value={1}>1×</option>
                <option value={2}>2×</option>
              </select>
            </>
          )}
          <button
            className="oss2-btn"
            style={{ padding: '1px 6px', fontSize: 10.5 }}
            onClick={onClose}
            title="Hide live SM64 replay dock"
          >
            ✕
          </button>
        </div>
      </div>

      {hasRom === false ? (
        <div className="venturi-live-norom">
          <div style={{ fontWeight: 600, color: '#e2e8f0', marginBottom: 4 }}>
            JP SM64 ROM needed for live WASM playback
          </div>
          <div className="oss2-muted" style={{ fontSize: 11, lineHeight: 1.4, marginBottom: 8 }}>
            Add the JP ROM to watch live savestate-backed playback here. Trajectory preview &amp; backward Lens seeking still work offline!
          </div>
          <button
            className="oss2-btn primary"
            data-testid="venturi-add-jp-rom"
            onClick={() => setAskRom(true)}
          >
            + Add JP ROM
          </button>
          {askRom && (
            <RomContext.Provider value={romCtxVal}>
              <RomDialog
                version={version}
                onCancel={() => setAskRom(false)}
                onDone={() => {
                  setAskRom(false);
                  setHasRom(true);
                }}
              />
            </RomContext.Provider>
          )}
        </div>
      ) : hasRom === true ? (
        <div className="venturi-live-frame-wrap">
          <iframe
            ref={iframeRef}
            className="venturi-live-iframe"
            src={src}
            title="Venturi Live SM64 Replay"
            allow="autoplay"
          />
          {prewarm && prewarm.done < prewarm.total && (
            <div className="venturi-prewarm-bar" title="Pre-warming 30f raw savestates for instant backward seeking">
              Caching savestates {prewarm.done}/{prewarm.total}…
            </div>
          )}
          {liveInfo && (
            <div className="venturi-live-foot oss2-mono">
              <span>L{liveInfo.levelNum} A{liveInfo.areaIndex}</span>
              <span>★{liveInfo.stars} · 🪙{liveInfo.coins}</span>
              <span>{formatClock(liveInfo.frame)}</span>
            </div>
          )}
        </div>
      ) : (
        <div className="venturi-live-norom oss2-muted">Checking stored ROMs…</div>
      )}
    </div>
  );
}
