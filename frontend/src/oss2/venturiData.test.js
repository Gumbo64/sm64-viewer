import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VENTURI_DEFAULT_ATLAS,
  VENTURI_DEFAULT_STAGE,
  VENTURI_DEFAULT_STAR,
  buildStageCatalog,
  buildVenturiQuery,
  colorForTime,
  getLensFirstEntry,
  getLensesForStar,
  getSegmentsForArea,
  getStarById,
  getUnionLensesForArea,
  getUnionRoutesForArea,
  hexForTime,
  pickDefaultStageForAtlas,
  readVenturiUrlState,
  sampleStarAtFrame,
} from './venturiData.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataPath = path.join(here, '../../public/venturi/best120_trajectory.json');
const venturiJson = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
const star120Atlas = JSON.parse(fs.readFileSync(path.join(here, '../../public/oss2/atlases/star120_jp.json'), 'utf8'));
const star120UsAtlas = JSON.parse(fs.readFileSync(path.join(here, '../../public/oss2/atlases/star120_us.json'), 'utf8'));
const bobAtlas = JSON.parse(fs.readFileSync(path.join(here, '../../public/oss2/atlases/coin100_bob_koopa_jp.json'), 'utf8'));

test('colorForTime produces valid perceptual gradient stops', () => {
  assert.equal(hexForTime(0), '#06b6d4');
  assert.equal(hexForTime(0.5), '#facc15');
  assert.equal(hexForTime(1), '#ec4899');
  const mid = colorForTime(0.35);
  assert.equal(mid.length, 3);
  for (const ch of mid) assert.ok(ch >= 0 && ch <= 1);
});

test('bundled best120_trajectory.json is compact, defaults to THI:100c, and has zero teleport spikes', () => {
  const bytes = fs.statSync(dataPath).size;
  assert.ok(bytes < 4 * 1024 * 1024, `Expected < 4 MB, got ${(bytes / 1e6).toFixed(2)} MB`);
  assert.equal(venturiJson.atlas, VENTURI_DEFAULT_ATLAS);
  assert.equal(venturiJson.default_star, VENTURI_DEFAULT_STAR);
  assert.equal(venturiJson.replay.stars, 120);
  assert.ok(venturiJson.stars.length >= 100, 'Expected >= 100 star visits');

  const thi = getStarById(venturiJson, 'THI:100c');
  assert.ok(thi, 'THI:100c visit must exist');
  assert.equal(thi.level, 13);
  assert.equal(thi.area, 1);

  const l13a1 = getSegmentsForArea(thi, 13, 1);
  const l13a3 = getSegmentsForArea(thi, 13, 3);
  assert.equal(l13a1.length, 2, 'THI:100c L13A1 must split into 2 disjoint segments around Wiggler Cave');
  assert.equal(l13a3.length, 1, 'THI:100c L13A3 (Wiggler Cave) must have 1 segment');
  assert.ok(l13a1[0].endFrame < l13a3[0].startFrame, 'L13A1 seg 0 precedes L13A3');
  assert.ok(l13a3[0].endFrame < l13a1[1].startFrame, 'L13A3 precedes L13A1 seg 1');

  // Verify ZERO >500u single-step teleport spikes inside any segment across ALL visits & hub passes
  assert.ok(bytes < 2.2 * 1024 * 1024, `Expected compact < 2.2 MB dataset, got ${(bytes / 1e6).toFixed(2)} MB`);
  assert.ok(Array.isArray(venturiJson.hub_passes) && venturiJson.hub_passes.length >= 100, 'Expected >= 100 hub/castle transit passes');
  let maxStepAll = 0;
  for (const s of [...venturiJson.stars, ...venturiJson.hub_passes]) {
    for (const seg of s.segments) {
      const pts = seg.pts;
      for (let i = 6; i + 5 < pts.length; i += 6) {
        const df = pts[i] - pts[i - 6];
        if (df === 1) {
          const dx = pts[i + 1] - pts[i - 5];
          const dy = pts[i + 2] - pts[i - 4];
          const dz = pts[i + 3] - pts[i - 3];
          const d = Math.hypot(dx, dy, dz);
          if (d > maxStepAll) maxStepAll = d;
        }
      }
    }
  }
  assert.ok(maxStepAll <= 500.5, `Found single-frame teleport spike of ${maxStepAll.toFixed(1)}u inside a segment`);
  assert.equal(getStarById(venturiJson, ''), null, 'Empty starId must return null, never fall back to THI:100c');
});

test('sampleStarAtFrame supports forward and backward lookup cleanly across subareas', () => {
  const thi = getStarById(venturiJson, 'THI:100c');
  const sLate = sampleStarAtFrame(thi, 97466);
  const sCave = sampleStarAtFrame(thi, 96375);
  const sEarly = sampleStarAtFrame(thi, 96135);
  assert.equal(sLate.level, 13);
  assert.equal(sLate.area, 1);
  assert.equal(sCave.level, 13);
  assert.equal(sCave.area, 3);
  assert.equal(sEarly.level, 13);
  assert.equal(sEarly.area, 1);
  assert.ok(sEarly.t < sCave.t && sCave.t < sLate.t);
});

test('getLensFirstEntry and getLensesForStar return exact Frame-0 Lens entry frames for THI:100c', () => {
  const thiLenses = getLensesForStar(venturiJson, 'THI:100c');
  assert.ok(thiLenses.length >= 10, `Expected >= 10 THI Lenses, got ${thiLenses.length}`);
  const byName = new Map(thiLenses.map((l) => [l.name, l]));
  assert.ok(byName.has('THIBljSites'));
  assert.ok(byName.has('THIHyperWalk'));
  assert.ok(byName.has('THIKoopaLooseCoin'));
  assert.ok(byName.has('THIWiggler'));
  assert.ok(byName.has('THIHugeStar'));

  const loose = getLensFirstEntry(venturiJson, byName.get('THIKoopaLooseCoin').id, 'THI:100c');
  assert.equal(loose.inSelectedStar, true);
  assert.equal(loose.level, 13);
  assert.equal(loose.area, 1);
  assert.ok(loose.frame > 97000 && loose.frame < 98100);
});

test('URL state serialization preserves ?venturi=1 and ?oss2=1 aliases', () => {
  const stV = readVenturiUrlState('?venturi=1&star=THI:100c&lens=246&frame=97466&level=13&area=1');
  assert.equal(stV.rootKey, 'venturi');
  assert.equal(stV.star, 'THI:100c');
  assert.equal(stV.lens, 246);
  assert.equal(stV.frame, 97466);
  const qV = buildVenturiQuery(stV, 'venturi');
  assert.equal(qV.venturi, '1');
  assert.equal(qV.oss2, undefined);

  const stO = readVenturiUrlState('?oss2=1&star=BOB:100c&page=explorer');
  assert.equal(stO.rootKey, 'oss2');
  assert.equal(stO.star, 'BOB:100c');
  assert.equal(stO.page, 'explorer');
  const qO = buildVenturiQuery(stO, 'oss2');
  assert.equal(qO.oss2, '1');
  assert.equal(qO.venturi, undefined);
  assert.equal(qO.star, 'BOB:100c');

  // run='1' sentinel must still serialize star, frame, and atlas
  const q1 = buildVenturiQuery({ run: '1', star: 'THI:100c', frame: 97466, lens: 246 }, 'venturi');
  assert.equal(q1.venturi, '1');
  assert.equal(q1.star, 'THI:100c');
  assert.equal(q1.frame, '97466');
  assert.equal(q1.lens, '246');
});

test('buildStageCatalog couples Stages -> strictly filtered Stars and pickDefaultStageForAtlas avoids stale stages', () => {
  const cat120 = buildStageCatalog(star120Atlas.atlas, venturiJson);
  assert.ok(cat120.length >= 40, 'star120_jp should have >= 40 stages');

  const def120 = pickDefaultStageForAtlas(cat120, 'star120_jp.json');
  assert.equal(def120.id, VENTURI_DEFAULT_STAGE);
  assert.equal(def120.defaultStarId, VENTURI_DEFAULT_STAR);
  assert.ok(def120.stars.length >= 3 && def120.stars.length <= 10, `THI stage stars should be strictly filtered, got ${def120.stars.length}`);
  assert.ok(def120.stars.every((s) => s.course === 'THI'), 'Course_THI_Huge must only list THI stars');

  const bobStage = cat120.find((s) => s.id === 'Course_BoB');
  assert.ok(bobStage, 'Course_BoB stage must exist');
  assert.ok(bobStage.stars.length >= 4 && bobStage.stars.every((s) => s.course === 'BOB'), 'Course_BoB must only list BOB stars');
  assert.equal(bobStage.defaultStarId, 'BOB:100c');

  const catBob = buildStageCatalog(bobAtlas.atlas, venturiJson);
  const defBob = pickDefaultStageForAtlas(catBob, 'coin100_bob_koopa_jp.json');
  assert.equal(defBob.level, 9, 'Switching to coin100_bob_koopa_jp must auto-pick a L9 BoB stage');
  assert.equal(defBob.defaultStarId, 'BOB:100c');
});

test('getUnionRoutesForArea & getUnionLensesForArea union all map routes with distinct colors and all area lenses', () => {
  const routes = getUnionRoutesForArea(venturiJson, 13, 1);
  assert.ok(routes.length >= 4, `Expected >= 4 THI L13A1 routes, got ${routes.length}`);
  const distinctColors = new Set(routes.map((r) => r.color));
  assert.equal(distinctColors.size, routes.length, 'Each route in L13A1 must get a distinct color');
  assert.ok(routes.some((r) => r.starId === 'THI:100c'));

  const lenses = getUnionLensesForArea(venturiJson, 13, 1);
  assert.ok(lenses.length >= 8, `Expected >= 8 unioned L13A1 lenses, got ${lenses.length}`);
});

test('Hub, Castle, and Bowser stages populate real transit passes, star-windowed routes, and Lenses (never blank!)', () => {
  const cat120 = buildStageCatalog(star120Atlas.atlas, venturiJson);
  const mustHavePasses = [
    'CastleGrounds',
    'Lobby_0to33',
    'Courtyard_0to33',
    'VCutM_SBLJ',
    'Basement_33to74',
    'Lobby_33to74',
    'Bowser2',
    'Upstairs_74to118',
    'Upstairs_118to120',
    'Bowser3',
  ];
  for (const name of mustHavePasses) {
    const st = cat120.find((s) => s.id === name);
    assert.ok(st, `Stage ${name} must exist in star120_jp`);
    assert.ok(st.stars.length > 0, `Stage ${name} must have >= 1 matching pass/star, got 0`);
    assert.ok(st.defaultStarId, `Stage ${name} must have a defaultStarId`);
    const routes = getUnionRoutesForArea(venturiJson, st.level, st.area, st);
    assert.ok(routes.length > 0, `Stage ${name} must have >= 1 union route`);
    const ids = new Set(st.stars.map((s) => s.id));
    const lenses = getUnionLensesForArea(venturiJson, st.level, st.area, { allowedEntryIds: ids });
    assert.ok(lenses.length > 0, `Stage ${name} must have >= 1 hit Lens`);
  }

  // Verify star-window separation between Lobby_0to33 and Lobby_33to74 (no cross-contamination!)
  const lobEarly = cat120.find((s) => s.id === 'Lobby_0to33');
  const lobLate = cat120.find((s) => s.id === 'Lobby_33to74');
  assert.ok(lobEarly.stars.every((s) => s.min_stars <= 33));
  assert.ok(lobLate.stars.every((s) => s.max_stars >= 34));

  // Verify bundled star120_us.json parses cleanly and produces a valid stage catalog
  const catUs = buildStageCatalog(star120UsAtlas.atlas, venturiJson);
  assert.ok(catUs.length >= 40, `star120_us must have >= 40 stages, got ${catUs.length}`);
});

test('bundled route_gates.json has Frame-0 US & JP gate precision, 3D crit coords, RngLens spheres, and 0f manip spots', () => {
  const gatesPath = path.join(here, '../../public/venturi/route_gates.json');
  const gates = JSON.parse(fs.readFileSync(gatesPath, 'utf8'));

  assert.equal(gates.us.stars_total, 120);
  assert.equal(gates.jp.stars_total, 120);
  assert.equal(gates.us.frames, 128808);
  assert.equal(gates.jp.frames, 129270);
  assert.equal(gates.compare.length, 121, 'Compare table must cover all 120 stars + Grand Star');

  for (const rom of ['us', 'jp']) {
    const r = gates[rom];
    assert.ok(r.visits.length >= 100, `${rom} must have >= 100 visits`);
    assert.ok(r.summary.rng_gates >= 25, `${rom} must have >= 25 RNG gates`);
    assert.ok(r.summary.gt_gates >= 10, `${rom} must have >= 10 GT gates`);
    assert.ok(r.summary.invariant_visits >= 50, `${rom} must have >= 50 invariant visits`);
    assert.ok(r.summary.zero_gt_tail && r.summary.zero_gt_tail.stars_count >= 20, `${rom} must detect Zero-GT Tail`);
    assert.ok(r.rng_lenses.length >= 25, `${rom} must include RngLens choke spheres`);
    assert.ok(r.manip_spots.length >= 20, `${rom} must include mined 0f manip spots`);
    const rngCritCount = r.visits.filter((v) => v.rng_crit && v.rng_crit.pos?.length === 3).length;
    const gtCritCount = r.visits.filter((v) => v.gt_crit && v.gt_crit.pos?.length === 3).length;
    assert.equal(rngCritCount, r.summary.rng_gates, `Every ${rom} RNG gate must record a 3D rng_crit`);
    assert.equal(gtCritCount, r.summary.gt_gates, `Every ${rom} GT gate must record a 3D gt_crit`);
  }

  const jpWf100 = gates.jp.visits.find((v) => v.name === 'WF:100c+WF:S4');
  assert.ok(jpWf100 && jpWf100.gpu_basin, 'JP WF:100c must attach GPU basin pass-rate metadata');
  assert.ok(jpWf100.manip_spots.length >= 1, 'JP WF:100c must attach mined 0f manip spots');

  // Verify v78 RngLens upgrade: >= 45 JP / >= 49 US, exact AABB min/max boxes on TTC, and mid-level passing basins
  assert.ok(gates.jp.rng_lenses.length >= 45, `Expected >= 45 JP RngLens volumes (v78), got ${gates.jp.rng_lenses.length}`);
  assert.ok(gates.us.rng_lenses.length >= 49, `Expected >= 49 US RngLens volumes (v78), got ${gates.us.rng_lenses.length}`);
  const jpBoxes = gates.jp.rng_lenses.filter((r) => r.shape === 'box' && Array.isArray(r.min) && Array.isArray(r.max));
  const usBoxes = gates.us.rng_lenses.filter((r) => r.shape === 'box' && Array.isArray(r.min) && Array.isArray(r.max));
  assert.ok(jpBoxes.length >= 4, `Expected >= 4 JP AABB box RngLens volumes, got ${jpBoxes.length}`);
  assert.ok(usBoxes.length >= 4, `Expected >= 4 US AABB box RngLens volumes, got ${usBoxes.length}`);
  const jpMidCount = gates.jp.visits.filter((v) => v.mid_basin).length;
  const usMidCount = gates.us.visits.filter((v) => v.mid_basin).length;
  assert.ok(jpMidCount >= 5, `Expected >= 5 JP mid-level basins attached, got ${jpMidCount}`);
  assert.ok(usMidCount >= 5, `Expected >= 5 US mid-level basins attached, got ${usMidCount}`);
});
