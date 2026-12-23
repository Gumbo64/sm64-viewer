import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildAutoplayQueue,
  buildPresets,
  buildViClock,
  decodeLagMap,
  defaultComparison,
  deltaStateToQuery,
  effectiveMetric,
  effectiveSync,
  fetchRunsManifest,
  findPair,
  flipDeltaPayload,
  frameAtVi,
  normalizeRunPair,
  readDeltaState,
  readRunLink,
  resetManifestCache,
  resolveRunId,
  resolveStarKeyParam,
  resolveVisitParam,
  runForFile,
  sortVisits,
  validateManifest,
  viDelta,
  writeDeltaState,
} from './deltaState.js';

const here = path.dirname(fileURLToPath(import.meta.url));

// Shape written by `venturi_cli.py publish`: US frames == US VI file (one run, alias), JP likewise.
const MANIFEST = validateManifest({
  generated_at: '2026-12-10T00:55:00Z',
  reference_id: 'ref_a',
  matrix: { us: { frames: 'us_vi', vi: 'us_vi' }, jp: { frames: 'jp_vi', vi: 'jp_vi' } },
  aliases: { us_frames: 'us_vi', jp_frames: 'jp_vi', us_wr: 'us_vi', jp_master: 'jp_vi', ref: 'ref_a' },
  runs: [
    { id: 'jp_vi', rom: 'jp', short: 'JP Master', file: 'obrrt2/jp.m64', file_mupen64plus: 'obrrt2/jp-mupen64plus.m64', vi_json: 'delta/vi_jp_vi.json' },
    { id: 'us_vi', rom: 'us', short: 'US WR', file: 'obrrt2/us.m64', file_mupen64plus: 'obrrt2/us-mupen64plus.m64', vi_json: 'delta/vi_us_vi.json' },
    { id: 'ref_a', rom: 'us', short: 'US Ref', file: 'obrrt2/ref.m64', file_mupen64plus: null, vi_json: 'delta/vi_ref_a.json' },
  ],
  pairs: [
    { id: 'jp_vi-us_vi', left: 'jp_vi', right: 'us_vi', delta_json: 'delta/pair_jp_vi_vs_us_vi.json', default_star: 'BBH:0x01', default_vi_visit: 'V029' },
    { id: 'jp_vi-ref_a', left: 'jp_vi', right: 'ref_a', delta_json: 'delta/pair_jp_vi_vs_ref_a.json', default_star: 'BBH:0x01', default_vi_visit: 'V036' },
    { id: 'us_vi-ref_a', left: 'us_vi', right: 'ref_a', delta_json: 'delta/pair_us_vi_vs_ref_a.json', default_star: 'WMotR:0x01', default_vi_visit: 'V029' },
  ],
});

// Variant where the US Frames WR and US VI WR are different files.
const SPLIT = validateManifest({
  ...MANIFEST,
  matrix: { us: { frames: 'us_frames', vi: 'us_vi' }, jp: { frames: 'jp_vi', vi: 'jp_vi' } },
  aliases: { jp_frames: 'jp_vi', us_wr: 'us_frames', jp_master: 'jp_vi' },
  runs: [...MANIFEST.runs, { id: 'us_frames', rom: 'us', short: 'US Frames WR', file: 'obrrt2/usf.m64' }],
});

test('validateManifest rejects empty manifests and unknown reference ids', () => {
  assert.throws(() => validateManifest({ runs: [] }), /no runs/);
  assert.throws(() => validateManifest({ runs: [{ id: 'a' }], reference_id: 'zzz' }), /reference_id/);
});

test('fetchRunsManifest loads, validates and caches runs_manifest.json', async () => {
  resetManifestCache();
  let calls = 0;
  const fakeFetch = async (url) => {
    calls += 1;
    assert.equal(url, '/base/replays/runs_manifest.json');
    return { ok: true, json: async () => MANIFEST };
  };
  const a = await fetchRunsManifest('/base/', fakeFetch);
  const b = await fetchRunsManifest('/base/', fakeFetch);
  assert.equal(a.reference_id, 'ref_a');
  assert.equal(a, b);
  assert.equal(calls, 1);
  resetManifestCache();
  await assert.rejects(fetchRunsManifest('/base/', async () => ({ ok: false, status: 404 })), /HTTP 404/);
  resetManifestCache();
});

test('resolveRunId maps canonical, alias, legacy and ref ids', () => {
  assert.equal(resolveRunId(MANIFEST, 'us_vi'), 'us_vi');
  assert.equal(resolveRunId(MANIFEST, 'us_frames'), 'us_vi');
  assert.equal(resolveRunId(MANIFEST, 'us_wr'), 'us_vi');
  assert.equal(resolveRunId(MANIFEST, 'jp_master'), 'jp_vi');
  assert.equal(resolveRunId(MANIFEST, 'ref'), 'ref_a');
  assert.equal(resolveRunId(MANIFEST, 'nope'), null);
  // legacy ids fall back to the matrix even without manifest aliases
  assert.equal(resolveRunId({ ...SPLIT, aliases: {} }, 'us_wr'), 'us_frames');
  assert.equal(resolveRunId({ ...SPLIT, aliases: {} }, 'jp_master'), 'jp_vi');
});

test('buildPresets is derived from the 2D matrix, deduplicated, and adds VI-vs-Frames only when distinct', () => {
  const p = buildPresets(MANIFEST);
  assert.deepEqual(
    p.map((x) => [x.label, x.left, x.right, x.metric]),
    [
      ['US Frames vs Ref', 'us_vi', 'ref_a', 'frames'],
      ['US VI vs Ref', 'us_vi', 'ref_a', 'vi'],
      ['JP Frames vs Ref', 'jp_vi', 'ref_a', 'frames'],
      ['JP VI vs Ref', 'jp_vi', 'ref_a', 'vi'],
      ['JP vs US WR', 'jp_vi', 'us_vi', 'frames'],
    ],
  );
  assert.equal(p[0].highlight, true);
  const s = buildPresets(SPLIT);
  assert.ok(s.some((x) => x.label === 'US VI vs US Frames' && x.left === 'us_vi' && x.right === 'us_frames' && x.metric === 'vi'));
  assert.ok(s.some((x) => x.label === 'JP vs US WR' && x.right === 'us_frames'));
  assert.deepEqual(defaultComparison(MANIFEST), { left: 'us_vi', right: 'ref_a', metric: 'frames' });
});

test('normalizeRunPair resolves aliases, defaults, and identical sides', () => {
  assert.deepEqual(normalizeRunPair(MANIFEST, 'us_wr', 'us_7310m_unknown'), { left: 'us_vi', right: 'ref_a' });
  assert.deepEqual(normalizeRunPair(MANIFEST, '', ''), { left: 'us_vi', right: 'ref_a' });
  assert.deepEqual(normalizeRunPair(MANIFEST, 'us_vi', 'us_frames'), { left: 'us_vi', right: 'ref_a' });
  assert.deepEqual(normalizeRunPair(MANIFEST, 'ref_a', 'ref'), { left: 'ref_a', right: 'us_vi' });
  assert.deepEqual(normalizeRunPair(MANIFEST, 'jp_master', 'us_wr'), { left: 'jp_vi', right: 'us_vi' });
});

test('findPair returns the precomputed dataset and whether to flip', () => {
  assert.deepEqual(findPair(MANIFEST, 'us_vi', 'ref_a'), { pair: MANIFEST.pairs[2], file: 'delta/pair_us_vi_vs_ref_a.json', swapped: false });
  assert.equal(findPair(MANIFEST, 'ref_a', 'us_vi').swapped, true);
  assert.equal(findPair(MANIFEST, 'us_vi', 'us_frames'), null);
});

test('runForFile finds the manifest run for canonical and +1f twins', () => {
  assert.equal(runForFile(MANIFEST, '/sm64-viewer/replays/obrrt2/us.m64').id, 'us_vi');
  assert.equal(runForFile(MANIFEST, 'obrrt2/jp-mupen64plus.m64').id, 'jp_vi');
  assert.equal(runForFile(MANIFEST, '/replays/other.m64'), null);
});

test('readDeltaState: bare ?compare= gives clean defaults and round-trips', () => {
  const s = readDeltaState(new URLSearchParams('compare='));
  assert.deepEqual(s, {
    left: '',
    right: '',
    metric: '',
    autoplay: false,
    query: '',
    sortBy: 'index',
    sortDir: 'asc',
    viSortBy: 'abs',
    viSortDir: 'desc',
    changedOnly: false,
    poolOpen: true,
    starKey: '',
    visitKey: '',
    pair: 'jp-us',
    unmergedId: '',
    speed: 1,
    sync: '',
  });
  assert.equal(effectiveMetric(s), 'frames');
  assert.equal(effectiveSync(s), 'frames');
  assert.deepEqual(deltaStateToQuery(s), { compare: '' });
});

test('?compare=<l>,<r>&metric=vi&visit=&star= round-trips every option', () => {
  const original = {
    left: 'us_vi',
    right: 'ref_a',
    metric: 'vi',
    autoplay: false,
    query: 'DDD',
    sortBy: 'optimised',
    sortDir: 'desc',
    viSortBy: 'dlag',
    viSortDir: 'asc',
    changedOnly: true,
    poolOpen: false,
    starKey: 'DDD:0x40',
    visitKey: 'V029',
    pair: 'unm-jp',
    unmergedId: 'thi100c_s3_v50',
    speed: 2,
    sync: 'frames',
  };
  const qObj = deltaStateToQuery(original);
  assert.deepEqual(qObj, {
    compare: 'us_vi,ref_a',
    metric: 'vi',
    sync: 'frames',
    q: 'DDD',
    sort: 'optimised',
    dir: 'desc',
    vsort: 'dlag',
    vdir: 'asc',
    vch: '1',
    pool: '0',
    visit: 'V029',
    star: 'DDD:0x40',
    pair: 'unm-jp',
    unm: 'thi100c_s3_v50',
    spd: '2',
  });
  assert.deepEqual(readDeltaState(new URLSearchParams(qObj)), original);
  // metric=vi implies VI-paced sync by default; sync is only written when it differs.
  const vi = readDeltaState(new URLSearchParams('compare=us_vi,ref_a&metric=vi'));
  assert.equal(effectiveSync(vi), 'vi');
  assert.deepEqual(deltaStateToQuery(vi), { compare: 'us_vi,ref_a', metric: 'vi' });
});

test('autoplay is opt-in and round-trips with Compare state', () => {
  const query = { compare: 'us_vi,us_frames', metric: 'vi', autoplay: '1' };
  const state = readDeltaState(new URLSearchParams(query));
  assert.equal(state.autoplay, true);
  assert.deepEqual(writeDeltaState(state), query);
  assert.equal(readDeltaState(new URLSearchParams('autoplay=0')).autoplay, false);
  assert.equal(deltaStateToQuery({ ...state, autoplay: false }).autoplay, undefined);
});

const readPublished = (file) => JSON.parse(fs.readFileSync(path.join(here, '../../public', file), 'utf8'));

test('frame autoplay conserves every visit, selector and hub change in run order', () => {
  const data = readPublished('delta/pair_us_frames_vs_us_7310m.json');
  const queue = buildAutoplayQueue(data, 'frames');
  assert.deepEqual(queue.map((q) => q.star.index), [20, 34, 48, 54, 55, 60, 61, 65, 100, 109, 119]);
  assert.deepEqual(queue.map((q) => q.rowDelta), [-10, -9, -5, -4, 4, -19, 7, -28, -5, -4, -21]);
  assert.equal(queue[1].breakdown, 'visit -4f · hub -5f = -9f');
  assert.equal(queue[5].breakdown, 'grab +120f · exit -139f = -19f');
  assert.deepEqual([queue[5].cumBefore, queue[5].cumAfter], [-24, -43]);
  assert.deepEqual(queue.filter((q) => q.mode === 'hub').map((q) => q.breakdown), ['hub +4f', 'hub +7f']);
  const hub = queue[6].customRange;
  for (const [side, suffix] of [['jp', 'A'], ['us', 'B']]) {
    const start = hub['start' + suffix];
    assert.equal(start, data.stars[59][side].actionable_frame);
    assert.equal(hub['end' + suffix], data.stars[60][side].load_frame);
    assert.equal(hub['safeLand' + suffix], start - 30);
  }
  assert.equal(queue.at(-1).cumAfter, -94);
  assert.equal(buildAutoplayQueue(flipDeltaPayload(data), 'frames').at(-1).cumAfter, 94);
});

test('VI autoplay uses full visit clocks, including lag-only and frame-only changes', () => {
  const split = readPublished('delta/pair_us_vi_vs_us_frames.json');
  const single = buildAutoplayQueue(split, 'vi');
  assert.equal(single.length, 1);
  const [wdw] = single;
  assert.deepEqual([wdw.visit.visit, wdw.rowDeltaVis, wdw.rowDeltaFrames, wdw.cumVisBefore, wdw.cumVisAfter], ['V083', -7, 1, 0, -7]);
  const data = readPublished('delta/pair_us_frames_vs_us_7310m.json');
  const queue = buildAutoplayQueue(data, 'vi');
  // Castle control returns after the SSL recovery. V053 now includes the
  // full second death exit, so V054 no longer contributes a separate clip.
  assert.equal(queue.length, 14);
  assert.deepEqual(queue.filter((q) => q.visit.course === 'SSL')
    .map((q) => [q.visit.visit, q.rowDeltaFrames, q.rowDeltaVis]),
    [['V049', -19, -35], ['V050', 7, 14], ['V053', -28, -54]]);
  assert.deepEqual(queue.slice(0, 2).map((q) => [q.visit.visit, q.rowDeltaVis, q.rowDeltaFrames]), [['V015', 1, 0], ['V017', -20, -10]]);
  assert.equal(queue.at(-1).cumVisAfter, -154);
  const frameOnly = { ...wdw.visit, d_vis: 0 };
  assert.equal(buildAutoplayQueue({ visits_vi: [frameOnly] }, 'vi').length, 1);
  for (const [pair, clips] of [[split, single], [data, queue]]) {
    const [left, right] = [pair.left_run, pair.right_run].map((run) => decodeLagMap(readPublished(`delta/vi_${run.id}.json`)));
    for (const { customRange: { startA, endA, startB, endB }, rowDeltaVis } of clips) {
      assert.equal(buildViClock(left, startA, endA - startA).at(-1) - buildViClock(right, startB, endB - startB).at(-1), rowDeltaVis);
    }
  }
});

test('US Fixed-Cam comparison preserves alignment costs and the reference visit clocks', (t) => {
  const published = validateManifest(readPublished('replays/runs_manifest.json'));
  const id = published.matrix.us.console;
  if (!id) return t.skip('No US Fixed-Cam movie in this manifest');
  const pair = published.pairs.find((p) => p.left === id && p.right === published.reference_id);
  const data = readPublished(pair.delta_json);
  const [movie, ref] = [pair.left, pair.right].map((run) => published.runs.find((r) => r.id === run));
  assert.equal(pair.frames_delta, movie.grand_star_frame - ref.grand_star_frame);
  assert.equal(pair.vis_delta, movie.vis - ref.vis);
  assert.equal(buildAutoplayQueue(data, 'frames').at(-1)?.cumAfter ?? 0, pair.frames_delta);
  const vi = buildAutoplayQueue(data, 'vi');
  assert.equal(vi.at(-1)?.cumVisAfter ?? 0, pair.vis_delta);
  const [left, right] = [movie, ref].map((run) => readPublished(run.vi_json));
  assert.equal(left.boundary_mode, 'castle_actionable');
  assert.equal(right.boundary_mode, left.boundary_mode);
  const [a, b] = [left, right].map(decodeLagMap);
  for (const { customRange: { startA, endA, startB, endB }, rowDeltaVis } of vi) {
    assert.equal(buildViClock(a, startA, endA - startA).at(-1) - buildViClock(b, startB, endB - startB).at(-1), rowDeltaVis);
  }
});

test('autoplay retains offsetting changes and skips unchanged or absent data', () => {
  const stars = [{ delta: {} }, { delta: { sel: 1, hub: -1 } }];
  const queue = buildAutoplayQueue({ stars }, 'frames');
  assert.deepEqual(queue.map((q) => [q.mode, q.rowDelta, q.breakdown]), [['visit', 0, 'selector +1f · hub -1f = 0f']]);
  assert.deepEqual(buildAutoplayQueue(null, 'frames'), []);
  assert.deepEqual(buildAutoplayQueue({}, 'vi'), []);
});

test('legacy ?delta=1&left=&right= and ?pair=a-b links map onto manifest runs', () => {
  const a = readDeltaState(new URLSearchParams('delta=1&left=us_wr&right=us_7310m&star=WMotR:0x01'));
  assert.equal(a.left, 'us_wr');
  assert.equal(a.starKey, 'WMotR:0x01');
  assert.deepEqual(normalizeRunPair(MANIFEST, a.left, a.right), { left: 'us_vi', right: 'ref_a' });
  const b = readDeltaState(new URLSearchParams('delta=1&pair=jp_master-us_wr&star=109'));
  assert.deepEqual([b.left, b.right, b.pair], ['jp_master', 'us_wr', 'jp-us']);
  assert.deepEqual(normalizeRunPair(MANIFEST, b.left, b.right), { left: 'jp_vi', right: 'us_vi' });
  // bare legacy ?delta=1 keeps its old meaning (JP master vs the US reference); bare ?compare= uses the manifest default
  const c = readDeltaState(new URLSearchParams('delta=1'));
  assert.deepEqual(normalizeRunPair(MANIFEST, c.left, c.right), { left: 'jp_vi', right: 'ref_a' });
  const c2 = readDeltaState(new URLSearchParams('compare='));
  assert.deepEqual(normalizeRunPair(MANIFEST, c2.left, c2.right), { left: 'us_vi', right: 'ref_a' });
  const bad = readDeltaState(new URLSearchParams('compare=a,b&metric=xxx&sort=bad&dir=sideways&pair=zz&spd=99&sync=nah&vsort=?'));
  assert.deepEqual([bad.metric, bad.sortBy, bad.sortDir, bad.pair, bad.speed, bad.sync, bad.viSortBy], ['', 'index', 'asc', 'jp-us', 1, '', 'abs']);
});

test('readRunLink parses ?run=<id>&start=<F>', () => {
  assert.deepEqual(readRunLink(new URLSearchParams('run=us_vi&start=41500')), { runId: 'us_vi', start: 41500 });
  assert.equal(readRunLink(new URLSearchParams('m64=x.m64')), null);
});

test('resolveStarKeyParam and resolveVisitParam accept keys, indices and loose visit ids', () => {
  const stars = [
    { index: 1, key: 'BOB:0x01' },
    { index: 109, key: 'RR:0x01' },
  ];
  assert.equal(resolveStarKeyParam('109', stars), 'RR:0x01');
  assert.equal(resolveStarKeyParam('RR:0x01', stars), 'RR:0x01');
  assert.equal(resolveStarKeyParam('rr:0X01', stars), 'RR:0x01'); // legacy links used mixed-case course ids
  assert.equal(resolveStarKeyParam('999', stars), '');
  const visits = [{ idx: 0, visit: 'V000' }, { idx: 29, visit: 'V029' }];
  assert.equal(resolveVisitParam('V029', visits), 'V029');
  assert.equal(resolveVisitParam('v29', visits), 'V029');
  assert.equal(resolveVisitParam('29', visits), 'V029');
  assert.equal(resolveVisitParam('V031', visits), '');
});

test('sortVisits sorts by |ΔVIs| by default and filters changed-only / text', () => {
  const visits = [
    { idx: 0, visit: 'V000', course: 'VCutM', d_vis: 0, d_lag_vis: 0, star_keys: [] },
    { idx: 29, visit: 'V029', course: 'DDD', d_vis: -11, d_lag_vis: -11, star_keys: ['DDD:0x40'] },
    { idx: 98, visit: 'V098', course: 'WMotR', d_vis: -42, d_lag_vis: 0, star_keys: ['WMotR:0x01'] },
    { idx: 36, visit: 'V036', course: 'HMC', d_vis: 3, d_lag_vis: 3, star_keys: [] },
  ];
  assert.deepEqual(sortVisits(visits).map((v) => v.visit), ['V098', 'V029', 'V036', 'V000']);
  assert.deepEqual(sortVisits(visits, { changedOnly: true, sortBy: 'idx' }).map((v) => v.visit), ['V029', 'V036', 'V098']);
  assert.deepEqual(sortVisits(visits, { query: 'ddd' }).map((v) => v.visit), ['V029']);
  assert.deepEqual(sortVisits(visits, { sortBy: 'dvis' }).map((v) => v.visit), ['V098', 'V029', 'V000', 'V036']);
});

test('flipDeltaPayload is symmetric for frame stars AND per-visit VI rows', () => {
  const sample = {
    left_run: { id: 'us_vi', short: 'US WR', frames: 1000, version: 'us' },
    right_run: { id: 'ref_a', short: 'US Ref', frames: 1010, version: 'us' },
    summary: { total_delta: -10, gp_delta: -10, version_delta: 0, optimised_delta: -10, stars_faster: 1, stars_slower: 0 },
    stars: [
      {
        index: 7,
        key: 'X:0x01',
        jp: { star_frame: 500, gp: 90 },
        us: { star_frame: 510, gp: 100 },
        delta: { cumulative: -10, gp: -10, dialog: -2, no_dialog: -8, version: 0, optimised: -10 },
        divergence: {
          align_a: 400,
          align_b: 400,
          safe_land_a: 350,
          safe_land_b: 351,
          len_a: 90,
          len_b: 100,
          time_stop_a: 0,
          time_stop_b: 2,
          events: [{ kind: 'dialog_tax', label: 'Dialog (-2f)', a_frame: 450, b_frame: 452 }],
          curve: [[10, 0, 0, 1, 1]],
        },
      },
    ],
    visits_vi: [
      { idx: 3, visit: 'V003', course: 'A', course_right: 'B', left: { vis: 100 }, right: { vis: 110 }, d_vis: -10, d_lag_vis: -4, d_frames: -3, d_sec: -0.167 },
    ],
    vi_summary: { left_vis: 5000, right_vis: 5010, delta_vis: -10, left_lag_vis: 40, right_lag_vis: 44, delta_lag_vis: -4, delta_sec: -0.167, visits_faster: 1, visits_slower: 0 },
  };
  const flipped = flipDeltaPayload(sample);
  assert.equal(flipped.left_run.id, 'ref_a');
  assert.equal(flipped.summary.total_delta, 10);
  assert.equal(flipped.summary.stars_faster, 0);
  assert.equal(flipped.stars[0].delta.gp, 10);
  assert.equal(flipped.stars[0].divergence.time_stop_a, 2);
  assert.equal(flipped.stars[0].divergence.events[0].label, 'Dialog (+2f)');
  assert.deepEqual(flipped.stars[0].divergence.curve[0], [10, 0, 1, 0, 1]);
  const v = flipped.visits_vi[0];
  assert.deepEqual([v.left.vis, v.right.vis, v.d_vis, v.d_lag_vis, v.d_frames, v.course], [110, 100, 10, 4, 3, 'B']);
  assert.deepEqual([flipped.vi_summary.left_vis, flipped.vi_summary.delta_vis, flipped.vi_summary.visits_slower], [5010, 10, 1]);
  assert.deepEqual(flipDeltaPayload(flipped).visits_vi[0], sample.visits_vi[0]);
});

test('VI clock: sparse gap-encoded lag map -> cumulative VIs and frame-at-VI lookup', () => {
  // frames 3 and 4 cost 3 VIs, frame 10 costs 6 VIs (a lag spike); every other frame costs 2.
  const lag = decodeLagMap({ lag: { enc: 'gap', default: 2, f: [3, 1, 6], d: [3, 3, 6] } });
  assert.deepEqual([viDelta(lag, 2), viDelta(lag, 3), viDelta(lag, 4), viDelta(lag, 10)], [2, 3, 3, 6]);
  const cum = buildViClock(lag, 0, 12);
  assert.equal(cum[12], 12 * 2 + 1 + 1 + 4);
  assert.equal(frameAtVi(cum, 0), 0);
  assert.equal(frameAtVi(cum, 6), 3);
  assert.equal(frameAtVi(cum, 8), 3); // frame 3 costs 3 VIs: still frame 3 after 8 VIs
  assert.equal(frameAtVi(cum, 9), 4);
  assert.equal(frameAtVi(cum, 9999), 12);
  // a lag-free run pulls ahead of a laggy one at the same real-time VI
  const flat = buildViClock(decodeLagMap(null), 0, 12);
  assert.ok(frameAtVi(flat, 20) > frameAtVi(cum, 20));
  // offsets: a clock built at start=3 sees frame 3's lag first
  assert.equal(buildViClock(lag, 3, 1)[1], 3);
});

test('no hardcoded run frame counts, deltas or featured stars remain in src/delta/', () => {
  // Patterns are escaped (\x34 = '4', \x36 = '6') so this file itself never contains the banned literals.
  const banned = [/-\x34f/, /128,80\x34f/, /129,2\x36\x36f/, /12880\x34/, /1292\x36\x36/, /'RR:0x01'/, /'BBH:0x01'/, /us_wr'/, /jp_master'/];
  for (const name of fs.readdirSync(here)) {
    if (!/\.(jsx?|css)$/.test(name) || name.endsWith('.test.js')) continue;
    const text = fs.readFileSync(path.join(here, name), 'utf8');
    for (const re of banned) assert.ok(!re.test(text), `${name} still contains ${re}`);
  }
});

test('swapping runs keeps the star grab and castle landing distinct, including opposite signs', () => {
  const raw = {
    left_run: { id: 'a' },
    right_run: { id: 'b' },
    summary: { gp_star_delta: 120, exit_delta: -139, gp_delta: -19, sel_delta: 1 },
    stars: [{
      jp: { actionable_frame: 742 },
      us: { actionable_frame: 761 },
      delta: { gp_star: 120, exit: -139, gp: -19, sel: 1 },
      divergence: {
        len_a: 642,
        len_b: 661,
        events: [
          { kind: 'star_grab', label: 'Star grab (+120f)', a_frame: 610, b_frame: 490 },
          { kind: 'castle_actionable', label: 'Castle actionable (-19f)', a_frame: 742, b_frame: 761 },
        ],
      },
    }],
  };
  const { stars: [row], summary } = flipDeltaPayload(raw);
  assert.deepEqual([summary.gp_star_delta, summary.exit_delta, summary.gp_delta, summary.sel_delta], [-120, 139, 19, -1]);
  assert.deepEqual([row.delta.gp_star, row.delta.exit, row.delta.gp, row.delta.sel], [-120, 139, 19, -1]);
  assert.equal(row.jp.actionable_frame, 761);
  assert.deepEqual(row.divergence.events.map((e) => [e.label, e.a_frame, e.b_frame]), [
    ['Star grab (-120f)', 490, 610],
    ['Castle actionable (+19f)', 761, 742],
  ]);
});

test('published visits partition each movie through Grand Star and the player reaches both endpoints', () => {
  const manifest = readPublished('replays/runs_manifest.json');
  for (const pair of manifest.pairs) {
    const data = readPublished(pair.delta_json);
    const frames = buildAutoplayQueue(data, 'frames');
    const vi = buildAutoplayQueue(data, 'vi');
    assert.equal(frames.at(-1).cumAfter, data.summary.grand_star_delta);
    assert.equal(vi.at(-1).cumVisAfter, data.vi_summary.delta_vis);
    frames.forEach((item, i) => assert.equal(item.cumBefore, frames[i - 1]?.cumAfter ?? 0));
    vi.forEach((item, i) => assert.equal(item.cumVisBefore, vi[i - 1]?.cumVisAfter ?? 0));
    assert.equal(data.stars.length, 121);
    assert.equal(data.default_star, pair.default_star);
    for (const [key, run] of [['jp', data.left_run], ['us', data.right_run]]) {
      // Matched keys can occur in different orders on different ROMs.
      const sides = data.stars.map((star) => star[key]).sort((a, b) => a.star_frame - b.star_frame);
      let elapsed = 0;
      for (const side of sides) {
        assert.equal(side.hub, (side.load_frame ?? elapsed) - elapsed);
        assert.equal(side.sel, side.spawn_frame - (side.load_frame ?? elapsed));
        assert.equal(side.gp_star, side.star_frame - side.spawn_frame);
        assert.equal(side.exits_course, side.actionable_frame != null);
        assert.equal(side.exit, side.exits_course ? side.actionable_frame - side.star_frame : null);
        assert.equal(side.gp, side.gp_star + (side.exit ?? 0));
        elapsed += side.hub + side.sel + side.gp;
        assert.equal(elapsed, side.actionable_frame ?? side.star_frame);
      }
      assert.equal(elapsed, run.grand_star_frame);
    }

    let total = 0;
    for (const { jp, us, delta, divergence: div } of data.stars) {
      assert.equal(delta.gp, delta.gp_star + (delta.exit ?? 0));
      assert.equal(delta.gp, delta.dialog + delta.no_dialog);
      assert.equal(delta.gp, delta.version + delta.optimised);
      assert.equal(delta.dialog, div.time_stop_a - div.time_stop_b);
      assert.equal(delta.visit_total, delta.hub + delta.sel + delta.gp);
      total += delta.visit_total;
      assert.deepEqual([div.len_a, div.len_b, div.visit_len], [jp.gp, us.gp, Math.max(jp.gp, us.gp)]);
      const grab = div.events.find((e) => e.kind === 'star_grab');
      const land = div.events.find((e) => e.kind === 'castle_actionable');
      assert.deepEqual([grab.a_frame, grab.b_frame], [jp.star_frame, us.star_frame]);
      assert.equal(Boolean(land), jp.exits_course && us.exits_course);
      if (land) {
        assert.deepEqual([land.a_frame, land.b_frame], [jp.actionable_frame, us.actionable_frame]);
        assert.ok(land.rel_frame > grab.rel_frame);
      }
    }
    assert.equal(total, data.summary.grand_star_delta);
    assert.equal(total, data.summary.gp_delta + data.summary.sel_delta + data.summary.hub_delta);
    assert.equal(total, pair.frames_delta);
  }
});
