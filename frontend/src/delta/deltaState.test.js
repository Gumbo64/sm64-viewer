import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deltaStateToQuery,
  flipDeltaPayload,
  normalizeRunPair,
  readDeltaState,
  resolveDeltaDataset,
  resolveStarKeyParam,
} from './deltaState.js';

test('readDeltaState returns clean defaults on bare ?delta=1', () => {
  const s = readDeltaState(new URLSearchParams('delta=1'));
  assert.deepEqual(s, {
    left: 'jp_master',
    right: 'us_7310m',
    query: '',
    sortBy: 'index',
    sortDir: 'asc',
    poolOpen: true,
    starKey: '',
    pair: 'jp-us',
    unmergedId: '',
    speed: 1,
  });
  assert.deepEqual(deltaStateToQuery(s), { delta: '1' });
});

test('deltaStateToQuery and readDeltaState round-trip all custom options including left/right runs', () => {
  const original = {
    left: 'us_wr',
    right: 'us_7310m',
    query: 'RR',
    sortBy: 'optimised',
    sortDir: 'desc',
    poolOpen: false,
    starKey: 'RR:0x01',
    pair: 'unm-jp',
    unmergedId: 'thi100c_s3_v50',
    speed: 2,
  };
  const qObj = deltaStateToQuery(original);
  assert.deepEqual(qObj, {
    delta: '1',
    left: 'us_wr',
    right: 'us_7310m',
    q: 'RR',
    sort: 'optimised',
    dir: 'desc',
    pool: '0',
    star: 'RR:0x01',
    pair: 'unm-jp',
    unm: 'thi100c_s3_v50',
    spd: '2',
  });
  const params = new URLSearchParams(qObj);
  assert.deepEqual(readDeltaState(params), original);
});

test('readDeltaState supports shorthand pair=us_wr-us_7310m and numeric star=109', () => {
  const s = readDeltaState(new URLSearchParams('delta=1&pair=us_wr-us_7310m&star=109'));
  assert.equal(s.left, 'us_wr');
  assert.equal(s.right, 'us_7310m');
  assert.equal(s.pair, 'jp-us');
  assert.equal(s.starKey, '109');

  const stars = [
    { index: 1, key: 'BOB:0x01' },
    { index: 109, key: 'RR:0x01' },
  ];
  assert.equal(resolveStarKeyParam('109', stars), 'RR:0x01');
  assert.equal(resolveStarKeyParam('RR:0x01', stars), 'RR:0x01');
  assert.equal(resolveStarKeyParam('999', stars), '');
});

test('readDeltaState sanitizes unknown enum values and identical left/right safely', () => {
  const s = readDeltaState(new URLSearchParams('delta=1&left=us_wr&right=us_wr&sort=bad&dir=sideways&pair=xxx&spd=99'));
  assert.equal(s.left, 'us_wr');
  assert.equal(s.right, 'us_7310m');
  assert.equal(s.sortBy, 'index');
  assert.equal(s.sortDir, 'asc');
  assert.equal(s.pair, 'jp-us');
  assert.equal(s.speed, 1);

  assert.deepEqual(normalizeRunPair('us_7310m', 'us_7310m'), { left: 'us_7310m', right: 'us_wr' });
});

test('resolveDeltaDataset maps all 6 ordered pairs cleanly and flipDeltaPayload is symmetric', () => {
  assert.deepEqual(resolveDeltaDataset('us_wr', 'us_7310m'), { file: 'delta/star_delta_us_wr_vs_7310m.json', swapped: false });
  assert.deepEqual(resolveDeltaDataset('us_7310m', 'us_wr'), { file: 'delta/star_delta_us_wr_vs_7310m.json', swapped: true });
  assert.deepEqual(resolveDeltaDataset('jp_master', 'us_7310m'), { file: 'delta/star_delta.json', swapped: false });
  assert.deepEqual(resolveDeltaDataset('us_7310m', 'jp_master'), { file: 'delta/star_delta.json', swapped: true });
  assert.deepEqual(resolveDeltaDataset('jp_master', 'us_wr'), { file: 'delta/star_delta_jp_vs_us_wr.json', swapped: false });
  assert.deepEqual(resolveDeltaDataset('us_wr', 'jp_master'), { file: 'delta/star_delta_jp_vs_us_wr.json', swapped: true });

  const sample = {
    left_run: { id: 'us_wr', short: 'New US WR', frames: 128804, version: 'us' },
    right_run: { id: 'us_7310m', short: 'Old US 7310M', frames: 128808, version: 'us' },
    summary: { total_delta: -4, gp_delta: -4, version_delta: 0, optimised_delta: -4, stars_faster: 1, stars_slower: 0 },
    stars: [
      {
        index: 109,
        key: 'RR:0x01',
        jp: { star_frame: 117500, gp: 496 },
        us: { star_frame: 117504, gp: 500 },
        delta: { cumulative: -4, gp: -4, dialog: -4, no_dialog: 0, version: 0, optimised: -4 },
        divergence: {
          align_a: 117004,
          align_b: 117004,
          safe_land_a: 116950,
          safe_land_b: 116950,
          len_a: 496,
          len_b: 500,
          time_stop_a: 0,
          time_stop_b: 4,
          events: [{ kind: 'dialog_tax', label: 'Pause menu (-4f)', a_frame: 117230, b_frame: 117230 }],
          curve: [[226, 0, 0, 1, 1]],
        },
      },
    ],
  };

  const flipped = flipDeltaPayload(sample);
  assert.equal(flipped.left_run.id, 'us_7310m');
  assert.equal(flipped.right_run.id, 'us_wr');
  assert.equal(flipped.summary.total_delta, 4);
  assert.equal(flipped.summary.stars_faster, 0);
  assert.equal(flipped.summary.stars_slower, 1);
  assert.equal(flipped.stars[0].delta.gp, 4);
  assert.equal(flipped.stars[0].divergence.time_stop_a, 4);
  assert.equal(flipped.stars[0].divergence.time_stop_b, 0);
  assert.equal(flipped.stars[0].divergence.events[0].label, 'Pause menu (+4f)');
  assert.deepEqual(flipped.stars[0].divergence.curve[0], [226, 0, 1, 0, 1]);
});
