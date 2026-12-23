import { useEffect, useRef, useState } from 'react';
import { Player, parseReplay } from 'sm64-binds-frontend/replay';
import { VERSION_LABEL, VERSION_NAME, activateVersion, storedVersions } from '../lib/roms';
import { enhancePlayer } from '../lib/safePlayer';
import { packedReplay, PACKED_FRAMES, parseStartFrame } from '../lib/replayFrames';
import { m64Version } from '../lib/version';
import './delta.css';

function postParent(msg) {
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(msg, window.location.origin);
    }
  } catch {
    // Standalone open or cross-origin parent.
  }
}

/**
 * Minimal, zero-clutter iframe replay player for side-by-side comparison.
 *
 * Boot handshake (prevents IndexedDB 'ROM' race between JP and US panes):
 *   1. Checks storedVersions() for the requested ?version= (jp|us).
 *   2. Calls activateVersion(version), mounts Player + visual WASM, AND
 *      awaits p.ensureHeadless() so the headless seek worker also loads its
 *      WASM into memory before the sibling iframe touches IndexedDB.
 *   3. Posts { type: 'sm64-embed-ready', slot, version, total } to parent.
 *   4. Uses fast Uint32Array raw-delta checkpoints every 30f across the active
 *      visit window (pre-warmed silently in the background when idle) and
 *      executes parent-driven `stepTo` commands for 0-frame L/R lockstep.
 */
export default function EmbedPlayer() {
  const q = new URLSearchParams(window.location.search);
  const slot = q.get('slot') || 'left';
  const m64Url = q.get('m64') || '';
  const wantedVersion = q.get('version') === 'jp' ? 'jp' : 'us';
  const requestedStart = q.get('start');
  const startLand = q.get('land') != null ? Math.max(0, Number(q.get('land')) || 0) : null;
  const initVStart = q.get('vstart') != null ? Math.max(0, Number(q.get('vstart')) || 0) : null;
  const initVEnd = q.get('vend') != null ? Math.max(0, Number(q.get('vend')) || 0) : null;
  const label = q.get('label') || '';

  const containerRef = useRef(null);
  const playerRef = useRef(null);
  const safeCtrlRef = useRef(null);
  const resumeAfterSeekRef = useRef(false);
  const lastPostRef = useRef(0);
  const prevSeekingRef = useRef(false);
  const prevPlayingRef = useRef(false);
  const audioOnRef = useRef(false);

  const [status, setStatus] = useState('loading'); // 'loading' | 'missing-rom' | 'ready' | 'error'
  const [errorMsg, setErrorMsg] = useState('');
  const [view, setView] = useState(null);
  const [runningVersion, setRunningVersion] = useState(null);

  useEffect(() => {
    let cancelled = false;
    let player = null;

    function emitStateToParent(v, force = false) {
      if (!v) return;
      const now = performance.now();
      const stateTransition = v.seeking !== prevSeekingRef.current || v.playing !== prevPlayingRef.current;
      const justFinishedSeek = prevSeekingRef.current && !v.seeking;
      prevSeekingRef.current = v.seeking;
      prevPlayingRef.current = v.playing;
      if (force || stateTransition || justFinishedSeek || now - lastPostRef.current >= 25) {
        lastPostRef.current = now;
        postParent({
          type: 'sm64-embed-state',
          slot,
          frame: v.frame,
          total: v.total,
          playing: v.playing,
          seeking: v.seeking,
          seekTarget: v.seekTarget,
          speed: v.speed,
          version: player?.get_version?.() ?? wantedVersion,
          pos: v.state?.pos ?? null,
          stars: v.state?.numStars ?? 0,
          coins: v.state?.coins ?? 0,
          levelNum: v.state?.levelNum ?? 0,
          areaIndex: v.state?.areaIndex ?? 0,
          trailSize: player?.trail?.size ?? 0,
        });
      }
    }

    async function boot() {
      if (!m64Url) {
        setStatus('error');
        setErrorMsg('No ?m64= URL provided.');
        postParent({ type: 'sm64-embed-error', slot, message: 'No m64 URL' });
        return;
      }

      const stored = await storedVersions();
      if (cancelled) return;
      if (!stored.includes(wantedVersion)) {
        setStatus('missing-rom');
        postParent({ type: 'sm64-embed-missing-rom', slot, version: wantedVersion, stored });
        return;
      }

      try {
        const startFrame = parseStartFrame(requestedStart);
        const resp = await fetch(m64Url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status} loading ${m64Url}`);
        const buf = await resp.arrayBuffer();
        if (cancelled) return;
        const { pads } = buf.byteLength >= PACKED_FRAMES * 4 ? packedReplay(buf) : parseReplay(buf);
        if (!pads.length) throw new Error('Replay has 0 input frames.');
        if (startFrame > pads.length) throw new Error('Start frame is outside this replay.');

        await activateVersion(wantedVersion);
        if (cancelled) return;

        const onChange = (v) => {
          setView(v);
          if (v && !v.seeking && resumeAfterSeekRef.current) {
            resumeAfterSeekRef.current = false;
            playerRef.current?.play();
          }
          emitStateToParent(v, false);
        };

        player = new Player(pads, onChange);
        const safeCtrl = enhancePlayer(player, {
          movie: m64Version(buf) === wantedVersion ? m64Url : null,
          checkpointEvery: 120,
          rawMaxSpan: 3500,
          onPrewarm: (info) => {
            postParent({ type: 'sm64-embed-prewarm', slot, ...info });
          },
        });
        safeCtrl.setSafeLand(startLand);
        safeCtrlRef.current = safeCtrl;
        playerRef.current = player;
        await player.attach(containerRef.current);
        if (cancelled) {
          player.dispose();
          return;
        }

        const got = player.get_version() || wantedVersion;
        setRunningVersion(got);

        // Lock the headless Web Worker onto this ROM version in RAM BEFORE
        // signaling ready, so the sibling iframe can safely call activateVersion().
        if (!player.headlessFailed) {
          try {
            await player.ensureHeadless();
          } catch {
            // Headless unavailable; visual stepping still works.
          }
        }
        if (cancelled) {
          player.dispose();
          return;
        }

        window.__sm64Embed = { player, safeCtrl, slot, version: got };
        setStatus('ready');
        postParent({ type: 'sm64-embed-ready', slot, version: got, total: pads.length });

        if (startFrame > 0) {
          player.seek(startFrame);
        }
        if (initVStart != null && initVEnd != null && initVEnd > initVStart) {
          safeCtrl.setVisitWindow(initVStart, initVEnd);
        }
      } catch (e) {
        if (cancelled) return;
        const msg = String(e?.message ?? e);
        setStatus('error');
        setErrorMsg(msg);
        postParent({ type: 'sm64-embed-error', slot, message: msg });
      }
    }

    boot();

    return () => {
      cancelled = true;
      player?.dispose();
      playerRef.current = null;
      safeCtrlRef.current = null;
    };
  }, [m64Url, slot, requestedStart, startLand, initVStart, initVEnd, wantedVersion]);

  useEffect(() => {
    const onMessage = (e) => {
      if (e.origin !== window.location.origin) return;
      const m = e.data;
      if (!m || m.type !== 'sm64-cmd') return;
      if (m.slot && m.slot !== 'all' && m.slot !== slot) return;

      const p = playerRef.current;
      if (m.cmd === 'reload') {
        window.location.reload();
        return;
      }
      if (!p) return;

      switch (m.cmd) {
        case 'play':
          resumeAfterSeekRef.current = false;
          if (!p.seeking) p.play();
          else resumeAfterSeekRef.current = true;
          break;
        case 'pause':
          resumeAfterSeekRef.current = false;
          p.pause();
          p.setAudio(false);
          break;
        case 'step': {
          resumeAfterSeekRef.current = false;
          p.pause();
          const d = Number(m.delta) || 1;
          if (d === 1) p.step();
          else p.seek(Math.max(0, Math.min(p.pads.length, p.frame + d)));
          break;
        }
        case 'stepTo': {
          // Parent-driven lockstep frame advance: advances exact frames synchronously
          // and immediately acknowledges so both panes stay 0-frame locked!
          resumeAfterSeekRef.current = false;
          p.pause();
          const target = Math.max(0, Math.min(p.pads.length, Math.round(Number(m.frame) || 0)));
          const delta = target - p.frame;
          if (!p.seeking && delta > 0 && delta <= 8) {
            p.setAudio(Boolean(audioOnRef.current && m.allowAudio));
            for (let i = 0; i < delta; i++) {
              if (p.ended) break;
              p.advance();
            }
            if (p.frozen) p.frozen.hidden = true;
            p.capture();
            p.rendered = false;
            p.dirty = false;
            const snapshot = {
              frame: p.frame,
              total: p.pads.length,
              playing: false,
              speed: p.speed,
              seeking: false,
              seekTarget: null,
              state: p.state,
              pad: p.frame > 0 ? p.pads[p.frame - 1] : null,
              events: p.events.slice(),
            };
            setView(snapshot);
            postParent({
              type: 'sm64-embed-state',
              slot,
              frame: p.frame,
              total: p.pads.length,
              playing: false,
              seeking: false,
              seekTarget: null,
              speed: p.speed,
              version: p.get_version?.() ?? wantedVersion,
              pos: p.state?.pos ?? null,
              stars: p.state?.numStars ?? 0,
              coins: p.state?.coins ?? 0,
              levelNum: p.state?.levelNum ?? 0,
              areaIndex: p.state?.areaIndex ?? 0,
              trailSize: p.trail?.size ?? 0,
            });
          } else if (delta !== 0) {
            if (m.safeLand !== undefined) safeCtrlRef.current?.setSafeLand(m.safeLand);
            p.seek(target);
          }
          break;
        }
        case 'seek': {
          const target = Math.max(0, Math.min(p.pads.length, Math.round(Number(m.frame) || 0)));
          if (m.safeLand !== undefined) {
            safeCtrlRef.current?.setSafeLand(m.safeLand);
          }
          if (m.visitStart != null && m.visitEnd != null) {
            safeCtrlRef.current?.setVisitWindow(m.visitStart, m.visitEnd);
          }
          p.pause();
          p.setAudio(false);
          resumeAfterSeekRef.current = !!m.playAfter;
          if (target === p.frame && !p.seeking) {
            // Already at target: immediately notify parent so seek-barrier resolves cleanly.
            postParent({
              type: 'sm64-embed-state',
              slot,
              frame: p.frame,
              total: p.pads.length,
              playing: false,
              seeking: false,
              seekTarget: null,
              speed: p.speed,
              version: p.get_version?.() ?? wantedVersion,
              pos: p.state?.pos ?? null,
              stars: p.state?.numStars ?? 0,
              coins: p.state?.coins ?? 0,
              levelNum: p.state?.levelNum ?? 0,
              areaIndex: p.state?.areaIndex ?? 0,
              trailSize: p.trail?.size ?? 0,
            });
            break;
          }
          const ok = p.seek(target);
          if (ok && !p.seeking && resumeAfterSeekRef.current) {
            resumeAfterSeekRef.current = false;
            p.play();
          }
          break;
        }
        case 'speed': {
          const s = Number(m.speed);
          if (Number.isFinite(s) && s > 0) p.setSpeed(s);
          break;
        }
        case 'audio':
          audioOnRef.current = !!m.on;
          p.setAudio(!!m.on);
          break;
        default:
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [slot, wantedVersion]);

  const posText = view?.state?.pos
    ? `${Math.round(view.state.pos[0])}, ${Math.round(view.state.pos[1])}, ${Math.round(view.state.pos[2])}`
    : '';

  return (
    <div className="embed-root" data-slot={slot} data-version={runningVersion ?? wantedVersion}>
      <div className="embed-canvas-box" ref={containerRef} />

      {status === 'loading' && (
        <div className="embed-overlay">
          <div className="spinner" />
          <div className="small muted">Booting {VERSION_LABEL[wantedVersion]} WASM…</div>
        </div>
      )}

      {status === 'missing-rom' && (
        <div className="embed-overlay embed-missing">
          <div className="embed-missing-title">{VERSION_NAME[wantedVersion]} ROM required</div>
          <p className="small muted">
            Add the {VERSION_LABEL[wantedVersion]} .z64 ROM in the toolbar above to play this pane.
          </p>
        </div>
      )}

      {status === 'error' && (
        <div className="embed-overlay embed-missing">
          <div className="error">{errorMsg}</div>
        </div>
      )}

      {status === 'ready' && view && (
        <>
          <div className="embed-hud mono">
            <span className={`ver-pill ver-${runningVersion ?? wantedVersion}`}>
              {VERSION_LABEL[runningVersion ?? wantedVersion]}
            </span>
            {label && <span className="embed-hud-label">{label}</span>}
            <span>
              f{view.frame.toLocaleString('en-US')} / {view.total.toLocaleString('en-US')}
            </span>
            {view.state && (
              <>
                <span>★{view.state.numStars}</span>
                <span>🪙{view.state.coins}</span>
                {posText && <span className="embed-hud-pos">({posText})</span>}
              </>
            )}
          </div>
          {view.seeking && (
            <div className="embed-seek-banner mono">
              Seeking f{view.seekTarget?.toLocaleString('en-US')}…{' '}
              {Math.min(100, Math.floor((100 * view.frame) / Math.max(1, view.seekTarget || 1)))}%
            </div>
          )}
        </>
      )}
    </div>
  );
}
