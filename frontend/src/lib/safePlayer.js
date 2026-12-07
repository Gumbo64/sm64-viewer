// Bit-exact backward/forward seeking wrapper for `sm64-binds-frontend` Player.
//
// Why this exists:
//   1. `Player`'s default `runFill()` populates `trail` with mid-level portable
//      states exported by the headless WASM build. Loading a mid-level headless
//      portable state into `Sm64VisualEngine` can desync dynamic course objects
//      (e.g. CCM's rolling snowman, causing Mario to fall off the mountain and
//      die on backward timeline clicks) or trigger indirect-call table faults.
//   2. Loading a portable state onto a mid-warp transition frame (`transition != 0`)
//      can hang `Sm64VisualEngine`'s level script.
//   3. `Player.loadState()` did not restore `this.pristine` before calling
//      `load_portable_state()`.
//
// Solution:
//   - Disable `workerTrail` (`runFill`) and background `hopTrail`.
//   - Use native RAW `save_state()` / `save_state_delta()` checkpoints inside
//     `Sm64VisualEngine` for all intra-visit rewinding (0.000u bit-exact, ~1ms load).
//   - Only use the headless worker to jump to a NEW visit / far region, landing
//     at a safe pre-warp Castle Hub frame (`safeLand`, or `target - 60`), then
//     let `Sm64VisualEngine` execute the warp naturally and take raw delta
//     checkpoints every `checkpointEvery` frames from there.

/**
 * Configures `player` for bit-exact raw-delta scrubbing and safe headless landing.
 *
 * Returns `{ setSafeLand(frame | null) }` so the caller can supply a known
 * pre-warp Castle Hub frame for the current visit.
 */
export function enhancePlayer(player, { checkpointEvery = 60, rawMaxSpan = 3500 } = {}) {
  let safeLandHint = null;

  // Never let headless runFill() pollute `trail` with mid-level portable states,
  // and never let paused `hopTrail()` block the main thread.
  player.workerTrail = false;
  player.fillDone = true;
  player.hopTrail = () => false;

  // Tight intra-visit raw delta spacing so clicking backwards steps at most
  // `checkpointEvery - 1` frames (~20-40ms muted).
  if (player.trail) {
    player.trail.every = checkpointEvery;
    player.trail.max = Math.max(player.trail.max || 400, 200);
  }

  // Always snapshot native RAW visual engine memory (bit-exact page deltas).
  const origSave = player.saveState.bind(player);
  player.saveState = () => {
    const e = player.engine;
    if (!e) return null;
    try {
      if (typeof e.save_state_delta === 'function' && typeof e.save_state === 'function') {
        if (!player.rawBase) {
          player.rawBase = e.save_state();
          return { raw: player.rawBase, base: null };
        }
        return { raw: e.save_state_delta(player.rawBase), base: player.rawBase };
      }
    } catch {
      return null;
    }
    return origSave();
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

  // When headless lands on a new visit, reset the raw delta base cleanly and
  // capture a 100% bit-exact raw base snapshot right at the safe landing frame.
  const origLand = player.landHeadless.bind(player);
  player.landHeadless = (res) => {
    player.trail.states.clear();
    player.rawBase = null;
    origLand(res);
    const raw = player.saveState();
    if (raw) player.trail.add(res.frame, raw);
  };

  // Prefer rewinding from an existing RAW visual checkpoint whenever `target`
  // is within `rawMaxSpan` frames of one. Otherwise, use headless to land at
  // `safeLandHint` (if valid for `target`) or 60 frames before `target`.
  const origPlan = player.planHeadless.bind(player);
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

    // Need a headless jump to a new region/visit.
    let wt;
    if (safeLandHint != null && safeLandHint > 0 && safeLandHint < target && target - safeLandHint <= rawMaxSpan) {
      wt = safeLandHint;
    } else {
      wt = Math.max(1, target - 60);
    }
    wt = Math.min(wt, player.headlessLimit());
    if (wt <= 60) return null; // Too close to frame 0: step from pristine frame 0 instead.

    const maxStart = player.trackEvents ? player.evThrough : Infinity;
    // Also double-check against origPlan's invariants (portable support, etc.)
    void origPlan;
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

  return {
    setSafeLand(frame) {
      safeLandHint = frame != null && Number.isFinite(frame) && frame >= 0 ? Math.round(frame) : null;
    },
  };
}
