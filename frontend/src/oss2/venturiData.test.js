import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VENTURI_DEFAULT_ATLAS,
  VENTURI_DEFAULT_STAR,
  buildVenturiQuery,
  colorForTime,
  getLensFirstEntry,
  getLensesForStar,
  getSegmentsForArea,
  getStarById,
  hexForTime,
  readVenturiUrlState,
  sampleStarAtFrame,
} from './venturiData.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataPath = path.join(here, '../../public/venturi/best120_trajectory.json');
const venturiJson = JSON.parse(fs.readFileSync(dataPath, 'utf8'));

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

  // Verify ZERO >500u single-step teleport spikes inside any segment across ALL visits
  let maxStepAll = 0;
  for (const s of venturiJson.stars) {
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
