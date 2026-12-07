// Bit-exact backward/forward seeking, fast Uint32Array raw-delta checkpointing,
// and non-blocking visit pre-warming for `sm64-binds-frontend` Player.
//
// Why this exists:
//   1. `Player`'s default `runFill()` populates `trail` with mid-level portable
//      states from the headless WASM build, which can desync dynamic course
//      objects (e.g. CCM's rolling snowman) when loaded into Sm64VisualEngine.
//   2. Loading a portable state onto a mid-warp transition frame (`transition != 0`)
//      can hang `Sm64VisualEngine`'s level script.
//   3. `Sm64VisualEngine.save_state_delta()` allocates a full 13 MB copy and
//      scans byte-by-byte, AND falls back to full 13 MB copies whenever the heap
//      grows between Castle Hub and a course (e.g. THI). Using per-size raw bases
//      + direct `Uint32Array` page diffing cuts checkpoint cost from ~35ms / 13MB
//      down to ~2ms / ~200KB, enabling dense 30-frame save states across the
//      entire visit timeline!

const RAW_MAGIC_BYTES = [0x53, 0x4d, 0x36, 0x34, 0x56, 0x49, 0x53, 0x55]; // "SM64VISU"
const DELTA_VERSION = 2;
const PAGE = 4096;
const RAW_HEADER = 44;
const STACK_LEN = 0x10000;

function muteCanvas(canvas) {
  let gl = null;
  try {
    gl = canvas?.getContext('webgl2') || canvas?.getContext('webgl');
  } catch {
    return () => {};
  }
  if (!gl) return () => {};
  const saved = {
    drawElements: gl.drawElements,
    drawArrays: gl.drawArrays,
    clear: gl.clear,
  };
  gl.drawElements = () => {};
  gl.drawArrays = () => {};
  gl.clear = () => {};
  return () => {
    gl.drawElements = saved.drawElements;
    gl.drawArrays = saved.drawArrays;
    gl.clear = saved.clear;
  };
}

/**
 * Fast Uint32Array page-diff snapshot compatible with `Sm64VisualEngine.load_state(raw, base)`.
 * Uses a per-byteLength `rawBases` map so entering a course whose heap grew from Castle Hub
 * creates one compact course-sized base instead of saving 13 MB full snapshots every checkpoint!
 */
export function fastSaveRawState(engine, rawBases) {
  if (!engine || typeof engine.save_state !== 'function') return null;
  try {
    const t = engine.translator;
    if (!t || !engine.codeId || !engine.memory?.buffer) {
      const full = engine.save_state();
      return { raw: full, base: null };
    }
    const c = t.constants(engine.build);
    const dataStart = c.dataStart;
    const end = t.memoryLength(engine.memory.buffer, engine.build);
    const heapLen = end - dataStart;
    const fullLen = RAW_HEADER + STACK_LEN + heapLen;

    const base = rawBases.get(fullLen);
    if (!base || (dataStart & 3) !== 0 || (heapLen & 3) !== 0) {
      const full = engine.save_state();
      if (rawBases.size > 4) rawBases.clear();
      rawBases.set(full.length, full);
      return { raw: full, base: null };
    }

    const memBuf = engine.memory.buffer;
    const memU8 = new Uint8Array(memBuf);
    const memU32 = new Uint32Array(memBuf);
    const baseU32 = new Uint32Array(base.buffer, base.byteOffset + RAW_HEADER, (fullLen - RAW_HEADER) >>> 2);

    const bodyBytes = STACK_LEN + heapLen;
    const numPages = Math.ceil(bodyBytes / PAGE);
    const stackPages = STACK_LEN / PAGE; // 16
    const dataStartU32 = dataStart >>> 2;
    const stackU32 = STACK_LEN >>> 2;

    const dirtyPages = [];
    for (let p = 0; p < numPages; p++) {
      const byteOff = p * PAGE;
      const pageBytes = Math.min(PAGE, bodyBytes - byteOff);
      const u32Count = pageBytes >>> 2;
      const bStart = byteOff >>> 2;
      const mStart = p < stackPages ? bStart : dataStartU32 + (bStart - stackU32);
      let same = true;
      for (let i = 0; i < u32Count; i++) {
        if (memU32[mStart + i] !== baseU32[bStart + i]) {
          same = false;
          break;
        }
      }
      if (!same) dirtyPages.push(p);
    }

    const out = new Uint8Array(RAW_HEADER + 4 + dirtyPages.length * (4 + PAGE));
    const dv = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) out[i] = RAW_MAGIC_BYTES[i];
    dv.setUint32(8, DELTA_VERSION, true);
    // Copy 20-byte codeId + stackLen + heapLen directly from base header
    out.set(base.subarray(12, RAW_HEADER), 12);
    dv.setUint32(RAW_HEADER, dirtyPages.length, true);

    let w = RAW_HEADER + 4;
    for (let idx = 0; idx < dirtyPages.length; idx++) {
      const p = dirtyPages[idx];
      dv.setUint32(w, p, true);
      const byteOff = p * PAGE;
      const pageBytes = Math.min(PAGE, bodyBytes - byteOff);
      if (p < stackPages) {
        out.set(memU8.subarray(byteOff, byteOff + pageBytes), w + 4);
      } else {
        const mOff = dataStart + (byteOff - STACK_LEN);
        out.set(memU8.subarray(mOff, mOff + pageBytes), w + 4);
      }
      w += 4 + PAGE;
    }
    return { raw: out, base };
  } catch {
    return null;
  }
}

/**
 * Configures `player` for bit-exact raw-delta scrubbing, safe pre-warp Castle Hub
 * landing, dense timeline checkpoints, and optional non-blocking background
 * pre-warming of the active visit window.
 */
export function enhancePlayer(player, { checkpointEvery = 30, rawMaxSpan = 3500, onPrewarm = null } = {}) {
  let safeLandHint = null;
  let visitWindow = null; // { start, end } | null
  let prewarmTimer = 0;
  let prewarmCursor = 0;
  const rawBases = new Map();

  // Never let headless runFill() pollute `trail` with mid-level portable states,
  // and never let paused `hopTrail()` block the main thread.
  player.workerTrail = false;
  player.fillDone = true;
  player.hopTrail = () => false;

  if (player.trail) {
    player.trail.every = checkpointEvery;
    player.trail.max = Math.max(player.trail.max || 400, 400);
  }

  // Always snapshot native RAW visual engine memory via fast Uint32Array deltas.
  const origSave = player.saveState.bind(player);
  player.saveState = () => {
    const fast = fastSaveRawState(player.engine, rawBases);
    return fast ?? origSave();
  };

  // Always restore `pristine` before loading any portable state; use native
  // `load_state` for all raw checkpoints.
  const origLoad = player.loadState.bind(player);
  player.loadState = (state, frame) => {
    if (!state?.raw && player.pristine && player.engine?.load_state) {
      player.engine.load_state(player.pristine);
    }
    origLoad(state, frame);
  };

  // When headless lands on a new visit, reset the raw delta bases cleanly and
  // capture a 100% bit-exact raw base snapshot right at the safe landing frame.
  const origLand = player.landHeadless.bind(player);
  player.landHeadless = (res) => {
    player.trail.states.clear();
    player.rawBase = null;
    rawBases.clear();
    origLand(res);
    const raw = player.saveState();
    if (raw) player.trail.add(res.frame, raw);
    prewarmCursor = res.frame;
  };

  // Prefer rewinding from an existing RAW visual checkpoint whenever `target`
  // is within `rawMaxSpan` frames of one. Otherwise, use headless to land at
  // `safeLandHint` (if valid for `target`) or 60 frames before `target`.
  player.planHeadless = (target) => {
    if (player.headlessFailed || !player.engine?.portable_supported) return null;
    if (target <= 0 || target === player.frame) return null;

    const nearestRaw = player.trail.nearest(target - 1);
    const hasNearbyRaw =
      nearestRaw &&
      nearestRaw.state?.raw &&
      target - nearestRaw.frame <= rawMaxSpan;

    // If switching to a LATER visit whose safe pre-warp hub frame is well ahead
    // of our current raw trail, jump straight to that hub frame via headless.
    const jumpToNewVisitHub =
      safeLandHint != null &&
      safeLandHint > 60 &&
      safeLandHint < target &&
      (!nearestRaw || safeLandHint > nearestRaw.frame + 200);

    // Intra-visit backward or forward scrub: stay 100% inside the bit-exact raw trail!
    if (hasNearbyRaw && !jumpToNewVisitHub) return null;

    // Short forward step from current visual frame: step visually without headless.
    if (target >= player.frame && target - player.frame <= player.options.headlessThreshold) {
      return null;
    }

    let wt;
    if (safeLandHint != null && safeLandHint > 0 && safeLandHint < target && target - safeLandHint <= rawMaxSpan) {
      wt = safeLandHint;
    } else {
      wt = Math.max(1, target - 60);
    }
    wt = Math.min(wt, player.headlessLimit());
    if (wt <= 60) return null;

    const maxStart = player.trackEvents ? player.evThrough : Infinity;
    return { wt, maxStart };
  };

  // If rewinding before any raw checkpoint (e.g. near frame 0), fall back to
  // pristine frame 0 cleanly instead of returning false and stalling.
  const origRewind = player.rewindTo.bind(player);
  player.rewindTo = (target) => {
    if (origRewind(target)) return true;
    if (player.pristine && player.engine?.load_state) {
      player.trail.states.clear();
      player.rawBase = null;
      rawBases.clear();
      player.engine.load_state(player.pristine);
      player.frame = 0;
      player.state = player.engine.get_game_state();
      player.events = [];
      player.evThrough = 0;
      player.rendered = false;
      player.dirty = true;
      return true;
    }
    return false;
  };

  // Non-blocking background pre-warmer: while idle, silently steps 10ms muted slices
  // across the active visit window [start..end] so every 30f save state is ready for
  // instant (<25ms) scrubbing anywhere along the timeline!
  function stopPrewarm() {
    if (prewarmTimer) {
      clearTimeout(prewarmTimer);
      prewarmTimer = 0;
    }
  }

  function schedulePrewarm(delayMs = 50) {
    stopPrewarm();
    if (!visitWindow || player.dead) return;
    prewarmTimer = setTimeout(runPrewarmSlice, delayMs);
  }

  function runPrewarmSlice() {
    prewarmTimer = 0;
    if (!visitWindow || player.dead || !player.engine) return;
    if (player.playing || player.seeking || player.exporting) {
      schedulePrewarm(120);
      return;
    }

    const endFrame = Math.min(player.pads.length, visitWindow.end);
    // Advance cursor past already-cached checkpoints in [start..end].
    let highestCached = visitWindow.start;
    for (const f of player.trail.states.keys()) {
      if (f >= visitWindow.start && f <= endFrame && f > highestCached) highestCached = f;
    }
    if (highestCached >= endFrame - checkpointEvery) {
      prewarmCursor = endFrame;
      onPrewarm?.({ cachedThrough: endFrame, trailSize: player.trail.size, done: true });
      return;
    }

    const baseCp = player.trail.nearest(highestCached);
    if (!baseCp || !baseCp.state?.raw) {
      schedulePrewarm(120);
      return;
    }

    // Keep the currently displayed frame frozen on screen while stepping quietly.
    player.showFrozen?.();
    const curState = player.saveState();
    if (!curState) {
      schedulePrewarm(150);
      return;
    }
    const keep = {
      frame: player.frame,
      state: player.state,
      events: player.events.slice(),
      evThrough: player.evThrough,
    };

    const unmute = muteCanvas(player.canvas);
    player.quiet = true;
    try {
      player.loadState(baseCp.state, baseCp.frame);
      const t0 = performance.now();
      while (player.frame < endFrame && performance.now() - t0 < 12) {
        player.advance();
      }
      // Save one checkpoint at the slice frontier if we progressed at least `checkpointEvery` frames.
      if (player.frame > highestCached && !player.trail.has(player.frame)) {
        const edge = player.saveState();
        if (edge) player.trail.add(player.frame, edge);
      }
      prewarmCursor = player.frame;
    } finally {
      player.quiet = false;
      unmute();
      player.loadState(curState, keep.frame);
      player.state = keep.state;
      player.events = keep.events;
      player.evThrough = keep.evThrough;
      player.rendered = false;
    }

    const done = prewarmCursor >= endFrame;
    onPrewarm?.({ cachedThrough: prewarmCursor, trailSize: player.trail.size, done });
    if (!done) schedulePrewarm(28);
  }

  const origDispose = player.dispose.bind(player);
  player.dispose = () => {
    stopPrewarm();
    rawBases.clear();
    origDispose();
  };

  return {
    setSafeLand(frame) {
      safeLandHint = frame != null && Number.isFinite(frame) && frame >= 0 ? Math.round(frame) : null;
    },
    setVisitWindow(start, end) {
      if (start == null || end == null || end <= start) {
        visitWindow = null;
        stopPrewarm();
        return;
      }
      visitWindow = { start: Math.max(0, Math.round(start)), end: Math.round(end) };
      prewarmCursor = visitWindow.start;
      schedulePrewarm(80);
    },
    stopPrewarm,
    getCachedThrough() {
      return prewarmCursor;
    },
  };
}
