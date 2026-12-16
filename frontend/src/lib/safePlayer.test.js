import test from 'node:test';
import assert from 'node:assert/strict';
import { isConstrainedDevice, resolveCheckpointPolicy, enhancePlayer } from './safePlayer.js';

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
