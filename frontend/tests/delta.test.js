// End-to-end Chromium Playwright test for the Live Star Frame Delta page (?delta=1),
// Side-by-Side Dual WASM Player (JP left + US right simultaneously, zero ROM race),
// Divergence Highlighter, Merged/Unmerged filters, and individual solo replay links.
//
//   xvfb-run -a node --test tests/delta.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(here, '..');
// Everything comes from runs_manifest.json (written by `venturi_cli.py publish`); bare ?delta=1 = JP master vs the reference.
const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'public/replays/runs_manifest.json'), 'utf8'));
const jpRun = manifest.runs.find((r) => r.id === (manifest.aliases?.jp_master ?? manifest.matrix.jp.vi));
const refRun = manifest.runs.find((r) => r.id === manifest.reference_id);
const jpPair = manifest.pairs.find((p) => p.left === jpRun.id && p.right === refRun.id);
const deltaJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'public', jpPair.delta_json), 'utf8'));
const jpFramesFmt = Number(jpRun.frames).toLocaleString('en-US');
const usFramesFmt = Number(refRun.frames).toLocaleString('en-US');
const jpInputsFmt = Number(jpRun.inputs).toLocaleString('en-US');
const ROM_US = process.env.SM64_ROM ?? path.join(here, '../../../sm64-binds/baserom.us.z64');
const ROM_JP = process.env.SM64_ROM_JP ?? path.join(here, '../../../baserom.jp.z64');

const missing = [ROM_US, ROM_JP, path.join(rootDir, 'dist/index.html')].find((f) => !fs.existsSync(f));

let server;
let browser;
let base;

before(async () => {
  if (missing) return;
  server = await preview({
    root: rootDir,
    preview: { host: '127.0.0.1', port: 4187, strictPort: true },
  });
  base = server.resolvedUrls.local[0].replace(/\/?$/, '/');
  browser = await chromium.launch({ headless: false });
});

after(async () => {
  await browser?.close();
  await server?.httpServer?.close();
});

test(
  'Live Star Frame Delta (?delta=1): filters, dual JP+US WASM playback, divergence highlight, and solo links',
  { skip: missing ? `missing ${missing}` : false, timeout: 10 * 60 * 1000 },
  async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    const errors = [];
    page.on('pageerror', (e) => {
      console.log('PAGEERROR:', e.message);
      errors.push(`pageerror: ${e.message}`);
    });
    page.on('console', (m) => {
      if (m.type() === 'error') {
        console.log('CONSOLE.ERROR:', m.text());
        errors.push(`console.error: ${m.text()}`);
      }
    });

    try {
      // 1. Open ?delta=1 BEFORE loading any ROMs: full 121-row table & filters must load cleanly!
      console.log('[1] Opening', `${base}?delta=1`);
      await page.goto(`${base}?delta=1`, { waitUntil: 'networkidle' });
      const rows = page.locator('[data-testid="star-delta-table"] tbody tr');
      await rows.first().waitFor({ timeout: 30_000 });
      assert.equal(await rows.count(), 121, 'Expected all 120 stars + Grand Star (#121)');

      const bodyText = await page.locator('.delta-main').innerText();
      assert.ok(bodyText.includes(`${jpFramesFmt}f`), `Should show JP master ${jpFramesFmt}f`);
      assert.ok(bodyText.includes(`${usFramesFmt}f`), `Should show US 7310M ${usFramesFmt}f`);
      if (deltaJson.unmerged?.length) {
        const firstUnm = deltaJson.unmerged[0];
        assert.ok(bodyText.includes(`${firstUnm.save_frames}f`), `Should show unmerged win ${firstUnm.save_frames}f`);
      }
      assert.match(bodyText, /Grand Star/, 'Should include Grand Star (#121)');

      // 2. Verify clean layout: no old pill filter buttons, no Cum Δ column, new No-Dialog / Version / Optimised columns,
      //    Unmerged table is underneath the main 121-star table, and column-header sorting works!
      assert.equal(await page.locator('[data-testid="filter-both"], [data-testid="filter-merged"], [data-testid="filter-unmerged"]').count(), 0, 'Old view-mode filter buttons should be removed');
      const headerTexts = await page.locator('[data-testid="star-delta-table"] thead th').allInnerTexts();
      assert.ok(!headerTexts.some((t) => /Cum/i.test(t)), `Cum Δ column should be removed, got ${headerTexts}`);
      assert.ok(headerTexts.some((t) => /No-Dialog/i.test(t)), 'No-Dialog Δ column should be present');
      assert.ok(headerTexts.some((t) => /Version/i.test(t)), 'Version Δ column should be present');
      assert.ok(headerTexts.some((t) => /Optimised/i.test(t)), 'Optimised Δ column should be present');

      // Unmerged section must appear underneath the main 121-star table
      const isUnmergedBelow = await page.evaluate(() => {
        const stars = document.querySelector('.stars-section');
        const unm = document.querySelector('.unmerged-section');
        return Boolean(stars && unm && (stars.compareDocumentPosition(unm) & Node.DOCUMENT_POSITION_FOLLOWING));
      });
      assert.ok(isUnmergedBelow, 'Unmerged Verified Wins section must be underneath the main 121-star table');

      // Column-header sorting: Optimised Δ desc -> THI:0x40 (+132f) first; toggle asc -> THI:0x20 (-31f) first
      await page.getByTestId('sort-col-optimised').click();
      assert.equal(await rows.first().getAttribute('data-star-key'), 'THI:0x40', 'Optimised Δ desc should put THI:0x40 first');
      await page.getByTestId('sort-col-optimised').click();
      assert.equal(await rows.first().getAttribute('data-star-key'), 'THI:0x20', 'Optimised Δ asc should put THI:0x20 first');
      // Version Δ desc -> COTMC:0x01 (+82f) first; toggle asc -> JRB:0x10 (-111f) first
      await page.getByTestId('sort-col-version').click();
      assert.equal(await rows.first().getAttribute('data-star-key'), 'COTMC:0x01', 'Version Δ desc should put COTMC:0x01 first');
      await page.getByTestId('sort-col-version').click();
      assert.equal(await rows.first().getAttribute('data-star-key'), 'JRB:0x10', 'Version Δ asc should put JRB:0x10 first');
      // Reset sort back to run order
      await page.getByTestId('sort-col-index').click();
      assert.equal(await rows.first().getAttribute('data-star-key'), 'VCUTM:0x01', 'Index asc should restore #1 VCUTM:0x01 first');

      // 3. Load BOTH JP and US ROMs from the topbar buttons
      console.log('[3] Loading JP & US ROMs');
      await page.locator('.delta-rom-pills button', { hasText: '+ JP ROM' }).click();
      await page.locator('.rom-dialog input[type=file]').setInputFiles(ROM_JP);
      await page.locator('.delta-rom-pills .rom-pill', { hasText: 'JP ✓' }).waitFor({ timeout: 60_000 });

      await page.locator('.delta-rom-pills button', { hasText: '+ US ROM' }).click();
      await page.locator('.rom-dialog input[type=file]').setInputFiles(ROM_US);
      await page.locator('.delta-rom-pills .rom-pill', { hasText: 'US ✓' }).waitFor({ timeout: 60_000 });
      console.log('[3] Both ROMs stored!');

      // 4. Launch Side-by-Side Dual Player on CCM:0x04 (early star ~6,190f, +19f JP vs US divergence AND -9f unmerged win!)
      console.log('[4] Opening DualPlayer on CCM:0x04');
      await page.getByTestId('dual-btn-CCM:0x04').click();
      await page.locator('.dual-panel').waitFor({ timeout: 15_000 });

      // Wait for BOTH iframes to boot sequentially (L✓ · R✓) and finish seeking!
      await page.waitForFunction(
        () => {
          const text = document.querySelector('.dual-transport')?.innerText ?? '';
          return text.includes('L✓') && text.includes('R✓');
        },
        null,
        { timeout: 60_000, polling: 400 },
      );
      console.log('[4] Both iframes L✓ R✓ ready! Waiting for initial seek...');

      // Verify exact running WASM versions inside BOTH iframes (zero IndexedDB collision!)
      const leftFrame = page.frameLocator('iframe[data-slot="left"]');
      const rightFrame = page.frameLocator('iframe[data-slot="right"]');

      await leftFrame.locator('.embed-hud').waitFor({ timeout: 30_000 });
      await rightFrame.locator('.embed-hud').waitFor({ timeout: 30_000 });

      // Wait until neither iframe is seeking (both reached aligned visit start)
      await page.waitForFunction(
        () => {
          const playBtn = document.querySelector('[data-testid="dual-play-btn"]');
          return playBtn && !playBtn.disabled;
        },
        null,
        { timeout: 60_000, polling: 300 },
      );

      const leftVer = await leftFrame.locator('.embed-root').getAttribute('data-version');
      const rightVer = await rightFrame.locator('.embed-root').getAttribute('data-version');
      assert.equal(leftVer, 'jp', `Left iframe should run JP WASM, got ${leftVer}`);
      assert.equal(rightVer, 'us', `Right iframe should run US WASM, got ${rightVer}`);

      const readFrame = async (fl) => {
        const txt = await fl.locator('.embed-hud').innerText();
        const m = /f([\d,]+)\s*\//.exec(txt);
        return m ? Number(m[1].replace(/,/g, '')) : -1;
      };

      const lStart = await readFrame(leftFrame);
      const rStart = await readFrame(rightFrame);
      console.log(`[4] Seek done! L=${lStart} (${leftVer}), R=${rStart} (${rightVer})`);
      assert.ok(lStart >= 6100, `Left should seek to CCM:0x04 spawn (~6190), got ${lStart}`);
      assert.ok(rStart >= 6100, `Right should seek to CCM:0x04 spawn (~6166), got ${rStart}`);

      // 5. Test Play Both -> advances frames -> Pause Both -> +1f frame step!
      console.log('[5] Testing Play/Pause/+1f lockstep...');
      await page.getByTestId('dual-play-btn').click();
      await page.waitForTimeout(1500);
      await page.getByTestId('dual-play-btn').click(); // Pause Both
      await page.waitForTimeout(250);

      const lAfterPlay = await readFrame(leftFrame);
      const rAfterPlay = await readFrame(rightFrame);
      assert.ok(lAfterPlay > lStart + 5, `Left should advance during Play Both (${lStart} -> ${lAfterPlay})`);
      assert.ok(rAfterPlay > rStart + 5, `Right should advance during Play Both (${rStart} -> ${rAfterPlay})`);

      // Single frame step +1f
      await page.locator('.dual-transport button', { hasText: '+1f' }).click();
      await page.waitForTimeout(250);
      const lStepped = await readFrame(leftFrame);
      const rStepped = await readFrame(rightFrame);
      assert.equal(lStepped, lAfterPlay + 1, 'Left should step +1f');
      assert.equal(rStepped, rAfterPlay + 1, 'Right should step +1f');

      // 6. Jump to Peak Divergence moment and verify live DIVERGING badge activates!
      console.log('[6] Jumping to Peak Divergence...');
      await page.locator('.div-pill.kind-peak_pos_div').click();
      await page.waitForFunction(
        () => {
          const playBtn = document.querySelector('[data-testid="dual-play-btn"]');
          return playBtn && !playBtn.disabled;
        },
        null,
        { timeout: 30_000, polling: 250 },
      );
      await page.getByTestId('dual-play-btn').click();
      await page.waitForTimeout(1300);
      await page.getByTestId('dual-play-btn').click();
      await page.waitForTimeout(250);

      const divBanner = await page.getByTestId('live-divergence-status').innerText();
      assert.match(divBanner, /DIVERGING/, `Expected live DIVERGING banner at peak separation, got: ${divBanner}`);

      // 7. Switch comparison pair to Unmerged (-9f) vs Merged JP and confirm both boot cleanly!
      console.log('[7] Switching to Unmerged (-9f) vs JP...');
      await page.locator('.dual-pair-controls button', { hasText: /Unmerged .* vs JP/ }).click();
      await page.waitForFunction(
        () => {
          const text = document.querySelector('.dual-transport')?.innerText ?? '';
          const playBtn = document.querySelector('[data-testid="dual-play-btn"]');
          return text.includes('L✓') && text.includes('R✓') && playBtn && !playBtn.disabled;
        },
        null,
        { timeout: 60_000, polling: 400 },
      );
      const unmLeftVer = await leftFrame.locator('.embed-root').getAttribute('data-version');
      const unmRightVer = await rightFrame.locator('.embed-root').getAttribute('data-version');
      assert.equal(unmLeftVer, 'jp', 'Unmerged left should run JP');
      assert.equal(unmRightVer, 'jp', 'Merged JP right should run JP');

      // 8. Strict bit-exact backward-scrub regression test on CCM:0x10 (Snowman's Lost His Head)
      //    Previously, rewinding across checkpoint f9936 loaded a mid-level headless portable state
      //    that desynced Mario by 6,756u into the void (killing him back to Castle hub).
      console.log('[8] Running strict bit-exact backward-scrub test on CCM:0x10...');
      await page.getByTestId('dual-btn-CCM:0x10').click();
      await page.waitForFunction(
        () => {
          const text = document.querySelector('.dual-transport')?.innerText ?? '';
          const playBtn = document.querySelector('[data-testid="dual-play-btn"]');
          return text.includes('L✓') && text.includes('R✓') && playBtn && !playBtn.disabled;
        },
        null,
        { timeout: 60_000, polling: 300 },
      );

      // Step forward past f9936 -> f10347, scrub BACKWARDS 3 times (including DivergenceBar clicks),
      // then re-seek to f10347 and assert 0.0u drift vs exact Frame-0 Python truth (-4345.0, -1344.0, 1988.7)!
      const ccmLeftFrame = page.frames().find((f) => f.url().includes('slot=left'));
      const ccmRightFrame = page.frames().find((f) => f.url().includes('slot=right'));
      assert.ok(ccmLeftFrame && ccmRightFrame, 'Both dual iframes must be present');

      // Wait until initial seek to CCM:0x10 spawn (~9320) finishes
      await page.waitForFunction(
        () => {
          const playBtn = document.querySelector('[data-testid="dual-play-btn"]');
          return playBtn && !playBtn.disabled;
        },
        null,
        { timeout: 30_000, polling: 250 },
      );

      // Scrub forward to ~90% of DivergenceBar, then backwards to 60%, backwards to 25%, backwards to 5%, then verify exact f10347!
      const spark = page.locator('.div-spark-svg');
      const sbox = await spark.boundingBox();
      for (const frac of [0.9, 0.6, 0.25, 0.05]) {
        await page.mouse.click(sbox.x + sbox.width * frac, sbox.y + sbox.height * 0.5);
        await page.waitForTimeout(200);
        await page.waitForFunction(
          () => !document.querySelector('[data-testid="dual-play-btn"]')?.disabled,
          null,
          { timeout: 30_000, polling: 200 },
        );
      }

      // Now seek Left to exact JP frame 10347 (after 4 backward scrubs!) and verify 0.0u drift & full health!
      await ccmLeftFrame.evaluate(() => window.__sm64Embed.player.seek(10347));
      await page.waitForFunction(
        () => {
          const f = document.querySelector('iframe[data-slot="left"]')?.contentWindow?.__sm64Embed?.player;
          return f && !f.seeking && f.frame === 10347;
        },
        null,
        { timeout: 30_000, polling: 200 },
      );
      const ccmCheck = await ccmLeftFrame.evaluate(() => {
        const p = window.__sm64Embed.player;
        const s = p.state;
        return { frame: p.frame, lv: s.levelNum, hp: s.health, stars: s.numStars, pos: s.pos };
      });
      const ccmDrift = Math.hypot(
        ccmCheck.pos[0] - -4345.0,
        ccmCheck.pos[1] - -1344.0,
        ccmCheck.pos[2] - 1988.7,
      );
      console.log(
        `[8] CCM:0x10 after 4x backward scrubs @10347: lv=${ccmCheck.lv} hp=${ccmCheck.hp} drift=${ccmDrift.toFixed(2)}u`,
      );
      assert.equal(ccmCheck.lv, 5, 'Mario must remain in CCM (L5), not ejected to Castle');
      assert.equal(ccmCheck.hp, 2176, 'Mario must have full health (no damage desync)');
      assert.ok(ccmDrift < 1.0, `Expected <1u drift vs Frame-0 truth after backward scrubs, got ${ccmDrift.toFixed(2)}u`);

      // 8b. Brutal chaos-scrub + 0-frame lockstep + dense save-state speed test on #87 THI (Unmerged vs Merged JP)!
      console.log('[8b] Running #87 THI (Unmerged vs Merged JP) chaos-scrub & 0-frame lockstep test...');
      await page.locator('.dual-head button', { hasText: '✕ Close' }).click();
      const tThiStart = Date.now();
      await page.locator('button', { hasText: /Watch THI 100c/ }).click();
      await page.waitForFunction(
        () => {
          const t = document.querySelector('.dual-transport')?.innerText ?? '';
          const b = document.querySelector('[data-testid="dual-play-btn"]');
          return t.includes('L✓') && t.includes('R✓') && b && !b.disabled;
        },
        null,
        { timeout: 60_000, polling: 200 },
      );
      const thiLoadMs = Date.now() - tThiStart;

      // Wait up to 4s for background 30f save-state pre-warmer to cache dense checkpoints along the 2268f visit
      await page.waitForFunction(
        () => {
          const l = document.querySelector('iframe[data-slot="left"]')?.contentWindow?.__sm64Embed?.player;
          const r = document.querySelector('iframe[data-slot="right"]')?.contentWindow?.__sm64Embed?.player;
          return l && r && l.trail.size >= 35 && r.trail.size >= 35;
        },
        null,
        { timeout: 15_000, polling: 200 },
      );
      const thiLeft = page.frames().find((f) => f.url().includes('slot=left'));
      const thiRight = page.frames().find((f) => f.url().includes('slot=right'));
      const waitThiIdle = () =>
        page.waitForFunction(
          () => {
            const l = document.querySelector('iframe[data-slot="left"]')?.contentWindow?.__sm64Embed?.player;
            const r = document.querySelector('iframe[data-slot="right"]')?.contentWindow?.__sm64Embed?.player;
            const b = document.querySelector('[data-testid="dual-play-btn"]');
            return l && r && !l.seeking && !r.seeking && b && !b.disabled;
          },
          null,
          { timeout: 30_000, polling: 100 },
        );

      const thiUnm = deltaJson.unmerged.find((u) => u.id === 'thi_100c_s3');
      const thiAlignL = thiUnm.divergence_vs_master.align_a;
      const thiAlignR = thiUnm.divergence_vs_master.align_b;
      const thiStarL = thiUnm.cand_star_frame;
      const thiStarR = thiUnm.master_star_frame;

      // Play at 4× speed -> pause -> verify EXACT 0-frame lockstep (dRel === 0)!
      await page.locator('.dual-transport button', { hasText: '4×' }).click();
      await page.getByTestId('dual-play-btn').click();
      await page.waitForTimeout(1200);
      await page.getByTestId('dual-play-btn').click();
      await waitThiIdle();
      const after4x = await page.evaluate(({ aL, aR }) => {
        const l = document.querySelector('iframe[data-slot="left"]').contentWindow.__sm64Embed.player.frame;
        const r = document.querySelector('iframe[data-slot="right"]').contentWindow.__sm64Embed.player.frame;
        return { relL: l - aL, relR: r - aR };
      }, { aL: thiAlignL, aR: thiAlignR });
      assert.equal(after4x.relL, after4x.relR, `Expected 0-frame lockstep after 4x play, got L=${after4x.relL} R=${after4x.relR}`);
      assert.ok(after4x.relL > 20, `Expected 4x play to advance >20f, got ${after4x.relL}`);

      // Jump to Peak, measure speed on pre-warmed timeline, then chaos-scrub behind while playing!
      const tJump = Date.now();
      await page.locator('.div-pill.kind-peak_pos_div').click();
      await waitThiIdle();
      const thiPeakJumpMs = Date.now() - tJump;

      // Drag scrubber backwards from 70% to 15% WHILE PLAYING, then rapid -1f / +1f!
      await page.getByTestId('dual-play-btn').click();
      await page.waitForTimeout(400);
      const thiScrub = page.locator('.dual-scrubber');
      const scBox = await thiScrub.boundingBox();
      await page.mouse.move(scBox.x + scBox.width * 0.7, scBox.y + scBox.height * 0.5);
      await page.mouse.down();
      await page.mouse.move(scBox.x + scBox.width * 0.15, scBox.y + scBox.height * 0.5, { steps: 5 });
      await page.mouse.up();
      await page.waitForTimeout(600);
      if ((await page.getByTestId('dual-play-btn').innerText()).includes('Pause')) {
        await page.getByTestId('dual-play-btn').click();
      }
      await waitThiIdle();

      const afterDrag = await page.evaluate(({ aL, aR }) => {
        const l = document.querySelector('iframe[data-slot="left"]').contentWindow.__sm64Embed.player.frame;
        const r = document.querySelector('iframe[data-slot="right"]').contentWindow.__sm64Embed.player.frame;
        return { relL: l - aL, relR: r - aR };
      }, { aL: thiAlignL, aR: thiAlignR });
      assert.equal(afterDrag.relL, afterDrag.relR, `Expected 0-frame lockstep after backward drag while playing, got L=${afterDrag.relL} R=${afterDrag.relR}`);

      // Mid-seek interrupt + jump to star grab and verify exact star/coin/hp + 0.0u repeat-seek truth!
      const thiSpark = page.locator('.div-spark-svg');
      const spBox = await thiSpark.boundingBox();
      await page.mouse.click(spBox.x + spBox.width * 0.85, spBox.y + spBox.height * 0.5);
      await page.waitForTimeout(40);
      await page.mouse.click(spBox.x + spBox.width * 0.2, spBox.y + spBox.height * 0.5);
      await waitThiIdle();

      const tScrubBack = Date.now();
      await page.mouse.click(spBox.x + spBox.width * 0.72, spBox.y + spBox.height * 0.5);
      await waitThiIdle();
      const thiScrubMs = Date.now() - tScrubBack;

      await thiLeft.evaluate((f) => window.__sm64Embed.player.seek(f), thiStarL);
      await thiRight.evaluate((f) => window.__sm64Embed.player.seek(f), thiStarR);
      await waitThiIdle();
      const thiEnd = await page.evaluate(() => {
        const lp = document.querySelector('iframe[data-slot="left"]').contentWindow.__sm64Embed.player;
        const rp = document.querySelector('iframe[data-slot="right"]').contentWindow.__sm64Embed.player;
        return {
          L: { f: lp.frame, pos: lp.state.pos, c: lp.state.coins, st: lp.state.numStars, hp: lp.state.health, trail: lp.trail.size },
          R: { f: rp.frame, pos: rp.state.pos, c: rp.state.coins, st: rp.state.numStars, hp: rp.state.health, trail: rp.trail.size },
        };
      });
      // Re-seek backward then forward to star grab again to assert 0.0u deterministic repeatability!
      await thiLeft.evaluate((f) => window.__sm64Embed.player.seek(f - 600), thiStarL);
      await thiRight.evaluate((f) => window.__sm64Embed.player.seek(f - 600), thiStarR);
      await waitThiIdle();
      await thiLeft.evaluate((f) => window.__sm64Embed.player.seek(f), thiStarL);
      await thiRight.evaluate((f) => window.__sm64Embed.player.seek(f), thiStarR);
      await waitThiIdle();
      const thiEnd2 = await page.evaluate(() => {
        const lp = document.querySelector('iframe[data-slot="left"]').contentWindow.__sm64Embed.player;
        const rp = document.querySelector('iframe[data-slot="right"]').contentWindow.__sm64Embed.player;
        return { L: lp.state.pos, R: rp.state.pos };
      });
      const thiDriftL = Math.hypot(thiEnd.L.pos[0] - thiEnd2.L[0], thiEnd.L.pos[1] - thiEnd2.L[1], thiEnd.L.pos[2] - thiEnd2.L[2]);
      const thiDriftR = Math.hypot(thiEnd.R.pos[0] - thiEnd2.R[0], thiEnd.R.pos[1] - thiEnd2.R[1], thiEnd.R.pos[2] - thiEnd2.R[2]);
      console.log(
        `[8b] #87 THI chaos-scrub PASS: load=${thiLoadMs}ms peakJump=${thiPeakJumpMs}ms scrub=${thiScrubMs}ms ` +
          `states=${thiEnd.L.trail}/${thiEnd.R.trail} L_drift=${thiDriftL.toFixed(2)}u(st=${thiEnd.L.st},c=${thiEnd.L.c},hp=${thiEnd.L.hp}) ` +
          `R_drift=${thiDriftR.toFixed(2)}u(st=${thiEnd.R.st},c=${thiEnd.R.c},hp=${thiEnd.R.hp})`,
      );
      assert.equal(thiEnd.L.st, 87);
      assert.equal(thiEnd.L.c, 100);
      assert.equal(thiEnd.L.hp, 2176);
      assert.ok(thiDriftL < 0.05, `THI Unmerged drifted ${thiDriftL.toFixed(2)}u`);
      assert.equal(thiEnd.R.st, 87);
      assert.equal(thiEnd.R.c, 100);
      assert.equal(thiEnd.R.hp, 2176);
      assert.ok(thiDriftR < 0.05, `THI Merged JP drifted ${thiDriftR.toFixed(2)}u`);

      // 9. Select custom Delta options (search + column header sort + DualPlayer star/pair/speed), open solo replay,
      //    and verify BOTH ← Delta AND Browser Back return to the Delta Viewer with every option preserved!
      console.log('[9] Testing Back button round-trip (← Delta + Browser Back) with custom options...');
      await page.locator('.delta-search').fill('THI');
      await page.getByTestId('sort-col-optimised').click(); // desc
      await page.locator('.dual-transport button', { hasText: '2×' }).click();

      // Open Left pane (Unmerged THI) solo from DualPlayer
      await page.locator('[data-pane="left"] button', { hasText: '▶ Solo' }).click();
      await page.locator('.viewer .hud').waitFor({ timeout: 30_000 });
      const backBtn = page.locator('.viewer .topbar button').first();
      assert.equal((await backBtn.innerText()).trim(), '← Delta', 'Solo viewer opened from Delta should show ← Delta back button');

      const assertDeltaOptionsPreserved = async (via) => {
        await page.locator('[data-testid="star-delta-table"] tbody tr').first().waitFor({ timeout: 30_000 });
        assert.equal(await page.locator('.delta-search').inputValue(), 'THI', `${via}: Search input should keep "THI"`);
        assert.equal(
          await page.getByTestId('sort-col-optimised').locator('..').getAttribute('aria-sort'),
          'descending',
          `${via}: Optimised Δ column should stay sorted descending`,
        );
        assert.equal(
          await page.locator('[data-testid="star-delta-table"] tbody tr').first().getAttribute('data-star-key'),
          'THI:0x40',
          `${via}: Filtered+sorted top row should still be THI:0x40`,
        );
        await page.locator('.dual-panel').waitFor({ timeout: 15_000 });
        const dualTitle = await page.locator('.dual-title').innerText();
        assert.match(dualTitle, /THI:/, `${via}: DualPlayer should still be open on THI`);
        assert.ok(
          await page
            .locator('.dual-pair-controls button', { hasText: /Unmerged .* vs JP/ })
            .evaluate((el) => el.classList.contains('active')),
          `${via}: DualPlayer pair should still be Unmerged vs JP`,
        );
        assert.ok(
          await page
            .locator('.dual-transport button', { hasText: '2×' })
            .evaluate((el) => el.classList.contains('active')),
          `${via}: DualPlayer speed should still be 2×`,
        );
      };

      // 9a. In-app ← Delta button
      await backBtn.click();
      await assertDeltaOptionsPreserved('in-app ← Delta');
      console.log('[9a] In-app ← Delta preserved all options!');

      // 9b. Open solo again and test Browser Back button (history.back())
      await page.locator('[data-pane="left"] button', { hasText: '▶ Solo' }).click();
      await page.locator('.viewer .hud').waitFor({ timeout: 30_000 });
      await page.goBack({ waitUntil: 'networkidle' });
      await assertDeltaOptionsPreserved('browser Back');
      console.log('[9b] Browser Back preserved all options!');

      // 10. Verify start page (ReplayPicker) has the Star Delta & Dual button + latest live master entry!
      await page.goto(base, { waitUntil: 'networkidle' });
      await page.getByTestId('open-delta-btn').waitFor({ timeout: 30_000 });
      const pickerText = await page.locator('.card.wide').innerText();
      assert.ok(pickerText.includes(`${jpInputsFmt} frames`), `ReplayPicker should list the ${jpInputsFmt}-frame live master`);

      assert.deepEqual(errors, [], `Expected zero console/page errors, got:\n${errors.join('\n')}`);
      console.log(
        `PASS: 121 stars verified, Dual JP(${leftVer})/US(${rightVer}) lockstep OK ` +
          `(L ${lStart}->${lAfterPlay}->${lStepped}, R ${rStart}->${rAfterPlay}->${rStepped}), ` +
          `live divergence="${divBanner.replace(/\s+/g, ' ').trim()}", ` +
          `CCM:0x10 4x backward-scrub drift=${ccmDrift.toFixed(2)}u (hp=${ccmCheck.hp}), ` +
          `Unmerged vs JP OK, solo replay OK!`,
      );
    } finally {
      await page.close();
    }
  },
);
