import test from 'node:test';
import assert from 'node:assert/strict';
import { isConstrainedDevice, resolveCheckpointPolicy, enhancePlayer, fastForwardVisual } from './safePlayer.js';

test('a long dashboard scrub requests only the final landing state at its absolute frame', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url);
    return new Response(new Uint8Array([1, 2, 3]));
  });
  const player = {
    pads: { length: 100_000_000 },
    frame: 99_999_750,
    trail: { nearest: () => null },
    options: { headlessThreshold: 60 },
    engine: { portable_supported: true },
    headlessLimit: () => 100_000_000,
    saveState() {}, loadState() {}, landHeadless() {}, rewindTo() {}, dispose() {},
  };
  enhancePlayer(player, { movie: '/m64/long.m64' });
  const first = player.headless.run({ target: 51_000_000 });
  player.headless.stop();
  const { wt } = player.planHeadless(60_000_000);
  assert.equal(wt, 59_999_940);
  const last = player.headless.run({ target: wt });
  assert.deepEqual(await first, { cancelled: true });
  assert.deepEqual((await last).state, new Uint8Array([1, 2, 3]));
  assert.deepEqual(requests, ['/api/st-for/long.m64?frame=59999940']);
});

test('isConstrainedDevice detects mobile UA, coarse pointer, low memory and narrow viewport', () => {
  assert.equal(isConstrainedDevice({ navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)' } }), true);
  assert.equal(isConstrainedDevice({ navigator: { userAgent: 'Linux x86_64', deviceMemory: 4 } }), true);
  assert.equal(
    isConstrainedDevice({ navigator: { userAgent: 'Linux x86_64', deviceMemory: 16 }, matchMedia: () => ({ matches: true }) }),
    true,
  );
  assert.equal(isConstrainedDevice({ navigator: { userAgent: 'Linux x86_64', deviceMemory: 16 }, innerWidth: 390 }), true);
  assert.equal(
    isConstrainedDevice({
      navigator: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', deviceMemory: 16 },
      matchMedia: () => ({ matches: false }),
      innerWidth: 1440,
    }),
    false,
  );
});

test('resolveCheckpointPolicy disables eager prewarm and caps savestates tightly on mobile', () => {
  const mob = resolveCheckpointPolicy({ checkpointEvery: 120 }, true);
  assert.equal(mob.checkpointEvery, 240);
  assert.equal(mob.maxCheckpoints, 8);
  assert.equal(mob.maxRawBases, 1);
  assert.equal(mob.prewarmEnabled, false);

  const desk = resolveCheckpointPolicy({ checkpointEvery: 120 }, false);
  assert.equal(desk.checkpointEvery, 120);
  assert.equal(desk.maxCheckpoints, 24);
  assert.equal(desk.maxRawBases, 2);
  assert.equal(desk.prewarmEnabled, true);
});

test('enhancePlayer prunes stale visit checkpoints and skips background prewarm when disabled', () => {
  const states = new Map([
    [100, { raw: new Uint8Array(8) }],
    [220, { raw: new Uint8Array(8) }],
    [340, { raw: new Uint8Array(8) }],
    [900, { raw: new Uint8Array(8) }],
    [1020, { raw: new Uint8Array(8) }],
  ]);
  const trail = {
    states,
    every: 30,
    max: 400,
    get size() {
      return states.size;
    },
    has: (f) => states.has(f),
    add: (f, s) => states.set(f, s),
    nearest: (f) => {
      let best = -1;
      for (const k of states.keys()) if (k <= f && k > best) best = k;
      return best >= 0 ? { frame: best, state: states.get(best) } : null;
    },
  };
  let prewarmCalls = [];
  const fakePlayer = {
    trail,
    pads: new Array(2000),
    frame: 900,
    engine: { save_state: () => new Uint8Array(8), load_state: () => {} },
    options: { headlessThreshold: 60 },
    saveState: () => ({ raw: new Uint8Array(8) }),
    loadState: () => {},
    landHeadless: () => {},
    rewindTo: () => true,
    dispose: () => {},
  };

  const ctrl = enhancePlayer(fakePlayer, {
    checkpointEvery: 240,
    maxCheckpoints: 8,
    prewarm: false,
    onPrewarm: (info) => prewarmCalls.push(info),
  });

  assert.equal(trail.every, 240);
  assert.equal(trail.max, 8);

  ctrl.setVisitWindow(900, 1400);
  // Keeps in-window states (900, 1020) and evicts old visit states (100, 220, 340).
  assert.deepEqual([...states.keys()].sort((a, b) => a - b), [900, 1020]);
  assert.equal(prewarmCalls.length, 1);
  assert.equal(prewarmCalls[0].done, true);
  ctrl.stopPrewarm();
});

test('setInitialState at frame 0 replaces power-on snapshot and blocks headless-from-boot seeks', () => {
  const powerOn = { raw: new Uint8Array([1, 2, 3, 4]) };
  const initialSt = { raw: new Uint8Array([9, 9, 9, 9]) };
  const states = new Map([[0, powerOn]]);
  const trail = {
    states,
    every: 120,
    max: 24,
    get size() {
      return states.size;
    },
    has: (f) => states.has(f),
    add: (f, s) => states.set(f, s),
    nearest: (f) => {
      let best = -1;
      for (const k of states.keys()) if (k <= f && k > best) best = k;
      return best >= 0 ? { frame: best, state: states.get(best) } : null;
    },
  };
  const loaded = [];
  const fakePlayer = {
    trail,
    pads: new Array(600),
    frame: 120,
    pristine: powerOn.raw,
    headlessFailed: false,
    headlessLimit: () => 599,
    engine: { portable_supported: true, save_state: () => powerOn.raw, load_state: () => {} },
    options: { headlessThreshold: 60 },
    saveState: () => initialSt,
    loadState: (s, f) => loaded.push({ s, f }),
    landHeadless: () => {},
    rewindTo: (target) => {
      const c = trail.nearest(Math.max(0, target - 1));
      if (!c) return false;
      loaded.push({ s: c.state, f: c.frame });
      return true;
    },
    dispose: () => {},
  };

  const ctrl = enhancePlayer(fakePlayer, { prewarm: false });
  ctrl.setInitialState(initialSt, 0);

  // Frame 0 in trail must now be the initial savestate, NOT power-on.
  assert.equal(states.get(0), initialSt);
  assert.equal(fakePlayer.headlessFailed, true);
  assert.equal(fakePlayer.planHeadless(300), null);

  // Clicking frame 0 on the timeline restores initialSt, even if trail were cleared.
  assert.equal(fakePlayer.rewindTo(0), true);
  assert.equal(loaded.at(-1).s, initialSt);
  assert.equal(loaded.at(-1).f, 0);

  states.clear();
  assert.equal(fakePlayer.rewindTo(0), true);
  assert.equal(loaded.at(-1).s, initialSt);
  assert.equal(loaded.at(-1).f, 0);
  assert.equal(states.get(0), initialSt);
});

test('loading another .st cancels pending work and rebuilds the entire timeline from pad zero', async () => {
  let memory = 42;
  const states = new Map([[0, { raw: 1 }], [120, { raw: 2 }]]);
  const seen = [];
  const player = {
    frame: 144, playing: true, pads: { length: 2_000_000 },
    events: [{ frame: 0, kind: 'area' }, { frame: 130, kind: 'star' }], evThrough: 144,
    lastStepError: new Error('old run'), headlessBusy: true, headlessProgress: 1200,
    seekTarget: 4000, headlessToken: 7, debt: 4, trailSkipped: new Set([120]),
    trail: { states }, engine: { portable_supported: true, save_state: () => memory },
    pause() { this.playing = false; },
    saveState() {}, landHeadless() {}, dispose() {},
    loadState(s, frame) { memory = s.raw ?? s; this.frame = frame; },
    rewindTo(target) {
      if (!states.has(target)) return false;
      this.loadState(states.get(target), target);
      return true;
    },
    visuals: { onStateLoaded() { seen.push(['reset', player.frame]); } },
    emit() { seen.push(['view', this.headlessProgress ?? this.frame]); },
  };
  const safe = enhancePlayer(player, { movie: '/m64/old.m64', prewarm: false });
  safe.setVisitWindow(120, 500);
  const pending = player.headless.run({ target: 4000 });
  safe.loadInitialState(90);
  assert.deepEqual(await pending, { cancelled: true });
  assert.ok(player.headlessToken > 7);
  assert.equal(player.headlessBusy, false);
  assert.equal(player.workerTrail, false);
  assert.equal(player.seekTarget, null);
  assert.equal(player.lastStepError, null);
  assert.equal(player.playing, false);
  assert.equal(player.debt, 0);
  assert.equal(player.evThrough, 0);
  assert.deepEqual(player.events, []);
  assert.deepEqual(seen, [['reset', 0], ['view', 0]]);
  assert.equal(player.trailSkipped.size, 0);
  assert.equal(safe.getCachedThrough(), 0);
  assert.equal(player.planHeadless(50000), null);
  assert.deepEqual([...states], [[0, { raw: 90, base: null }]]);
  memory = 123;
  player.frame = 600;
  assert.ok(player.rewindTo(120));
  assert.equal(memory, 90);
  assert.equal(player.frame, 0);
  safe.loadInitialState(91);
  states.clear();
  memory = 123;
  assert.ok(player.rewindTo(0));
  assert.equal(memory, 91);
});

test('fastForwardVisual steps muted frames cleanly and honors stale cancellation', async () => {
  const stepped = [];
  const gl = {
    drawElements: () => { throw new Error('should be muted'); },
    drawArrays: () => { throw new Error('should be muted'); },
    clear: () => { throw new Error('should be muted'); },
  };
  const fakePlayer = {
    frame: 10,
    pads: Array.from({ length: 20 }, (_, i) => ({ button: i, stick_x: 0, stick_y: 0 })),
    canvas: { getContext: () => gl },
    audio: false,
    setAudio: () => {},
    engine: {
      step_game: (pad) => {
        stepped.push(pad.button);
        gl.clear();
      },
      get_game_state: () => ({ levelNum: 8, areaIndex: 1 }),
    },
  };
  const ok = await fastForwardVisual(fakePlayer, 15, { sliceMs: 100 });
  assert.equal(ok, true);
  assert.equal(fakePlayer.frame, 15);
  assert.deepEqual(stepped, [10, 11, 12, 13, 14]);
  assert.deepEqual(fakePlayer.state, { levelNum: 8, areaIndex: 1 });

  // Stale cancels immediately before stepping.
  const cancelled = await fastForwardVisual(fakePlayer, 18, { stale: () => true });
  assert.equal(cancelled, false);
  assert.equal(fakePlayer.frame, 15);
});

test('enhancePlayer guards WASM stepGame traps cleanly without throwing', () => {
  let paused = false;
  const errors = [];
  const fakePlayer = {
    pads: new Array(10),
    frame: 42,
    debt: 3,
    seekTarget: 50,
    get seeking() { return this.seekTarget !== null; },
    options: { headlessThreshold: 60 },
    engine: { portable_supported: true },
    pause: () => { paused = true; },
    stepGame: () => { throw new WebAssembly.RuntimeError('table index is out of bounds'); },
    saveState: () => null,
    loadState: () => {},
    landHeadless: () => {},
    rewindTo: () => false,
    dispose: () => {},
  };
  enhancePlayer(fakePlayer, { prewarm: false, onStepError: (err, f) => errors.push([f, err.message]) });
  fakePlayer.stepGame({ button: 0, stick_x: 0, stick_y: 0 });
  assert.equal(paused, true);
  assert.equal(fakePlayer.debt, 0);
  assert.equal(fakePlayer.seeking, false);
  assert.equal(fakePlayer.seekTarget, null);
  assert.deepEqual(errors, [[42, 'table index is out of bounds']]);
});
