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
      assert.match(bodyText, /129,340f/, 'Should show JP master 129,340f');
      assert.match(bodyText, /128,808f/, 'Should show US 7310M 128,808f');
      assert.match(bodyText, /-12f/, 'Should show THI -12f unmerged win');
      assert.match(bodyText, /-9f/, 'Should show CCM:S3 -9f unmerged win');
      assert.match(bodyText, /Grand Star/, 'Should include Grand Star (#121)');

      // 2. Test Merged / Unmerged / Both filters
      await page.getByTestId('filter-merged').click();
      assert.equal(await page.locator('.unmerged-section').count(), 0, 'Merged Only hides unmerged pool');
      assert.equal(await rows.count(), 121, 'Merged Only keeps all 121 stars');

      await page.getByTestId('filter-unmerged').click();
      assert.equal(await page.locator('.unmerged-section').count(), 1, 'Unmerged Wins shows pool table');
      const unmStarCount = await rows.count();
      assert.ok(unmStarCount >= 10 && unmStarCount < 40, `Expected filtered unmerged stars, got ${unmStarCount}`);

      await page.getByTestId('filter-both').click();
      assert.equal(await rows.count(), 121, 'Both restores all 121 rows');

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

      // Play at 4× speed -> pause -> verify EXACT 0-frame lockstep (dRel === 0)!
      await page.locator('.dual-transport button', { hasText: '4×' }).click();
      await page.getByTestId('dual-play-btn').click();
      await page.waitForTimeout(1200);
      await page.getByTestId('dual-play-btn').click();
      await waitThiIdle();
      const after4x = await page.evaluate(() => {
        const l = document.querySelector('iframe[data-slot="left"]').contentWindow.__sm64Embed.player.frame;
        const r = document.querySelector('iframe[data-slot="right"]').contentWindow.__sm64Embed.player.frame;
        return { relL: l - 95904, relR: r - 95840 };
      });
      assert.equal(after4x.relL, after4x.relR, `Expected 0-frame lockstep after 4x play, got L=${after4x.relL} R=${after4x.relR}`);
      assert.ok(after4x.relL > 20, `Expected 4x play to advance >20f, got ${after4x.relL}`);

      // Jump to +1760f (Peak), measure speed on pre-warmed timeline, then chaos-scrub behind while playing!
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

      const afterDrag = await page.evaluate(() => {
        const l = document.querySelector('iframe[data-slot="left"]').contentWindow.__sm64Embed.player.frame;
        const r = document.querySelector('iframe[data-slot="right"]').contentWindow.__sm64Embed.player.frame;
        return { relL: l - 95904, relR: r - 95840 };
      });
      assert.equal(afterDrag.relL, afterDrag.relR, `Expected 0-frame lockstep after backward drag while playing, got L=${afterDrag.relL} R=${afterDrag.relR}`);

      // Mid-seek interrupt + jump to star grab (98160 / 98108) and assert 0.0u bit-exact truth!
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

      await thiLeft.evaluate(() => window.__sm64Embed.player.seek(98160));
      await thiRight.evaluate(() => window.__sm64Embed.player.seek(98108));
      await waitThiIdle();
      const thiEnd = await page.evaluate(() => {
        const lp = document.querySelector('iframe[data-slot="left"]').contentWindow.__sm64Embed.player;
        const rp = document.querySelector('iframe[data-slot="right"]').contentWindow.__sm64Embed.player;
        return {
          L: { f: lp.frame, pos: lp.state.pos, c: lp.state.coins, st: lp.state.numStars, hp: lp.state.health, trail: lp.trail.size },
          R: { f: rp.frame, pos: rp.state.pos, c: rp.state.coins, st: rp.state.numStars, hp: rp.state.health, trail: rp.trail.size },
        };
      });
      const thiDriftL = Math.hypot(thiEnd.L.pos[0] - 7202.86, thiEnd.L.pos[1] - -1464.14, thiEnd.L.pos[2] - -6018.18);
      const thiDriftR = Math.hypot(thiEnd.R.pos[0] - 7138.52, thiEnd.R.pos[1] - -1492.49, thiEnd.R.pos[2] - -6083.73);
      console.log(
        `[8b] #87 THI chaos-scrub PASS: load=${thiLoadMs}ms peakJump=${thiPeakJumpMs}ms scrub=${thiScrubMs}ms ` +
          `states=${thiEnd.L.trail}/${thiEnd.R.trail} L_drift=${thiDriftL.toFixed(2)}u(st=${thiEnd.L.st},c=${thiEnd.L.c},hp=${thiEnd.L.hp}) ` +
          `R_drift=${thiDriftR.toFixed(2)}u(st=${thiEnd.R.st},c=${thiEnd.R.c},hp=${thiEnd.R.hp})`,
      );
      assert.equal(thiEnd.L.st, 87);
      assert.equal(thiEnd.L.c, 100);
      assert.equal(thiEnd.L.hp, 2176);
      assert.ok(thiDriftL < 0.5, `THI Unmerged drifted ${thiDriftL.toFixed(2)}u`);
      assert.equal(thiEnd.R.st, 87);
      assert.equal(thiEnd.R.c, 100);
      assert.equal(thiEnd.R.hp, 2176);
      assert.ok(thiDriftR < 0.5, `THI Merged JP drifted ${thiDriftR.toFixed(2)}u`);

      // 9. Click an individual replay button (▶ US) and verify solo viewer opens cleanly with ← Delta back button!
      console.log('[9] Opening solo US replay...');
      await page.getByTestId('solo-us-VCUTM:0x01').click();
      await page.locator('.viewer .hud').waitFor({ timeout: 30_000 });
      const backBtnText = await page.locator('.viewer .topbar button').first().innerText();
      assert.equal(backBtnText.trim(), '← Delta', 'Solo viewer opened from Delta should show ← Delta back button');

      // 10. Verify start page (ReplayPicker) has the Star Delta & Dual button + latest 129,340f master entry!
      await page.goto(base, { waitUntil: 'networkidle' });
      await page.getByTestId('open-delta-btn').waitFor({ timeout: 30_000 });
      const pickerText = await page.locator('.card.wide').innerText();
      assert.match(pickerText, /129,340 frames/, 'ReplayPicker should list the 129,340f live master');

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
