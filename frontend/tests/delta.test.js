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

      // 8. Click an individual replay button (▶ US) and verify solo viewer opens cleanly with ← Delta back button!
      console.log('[8] Opening solo US replay...');
      await page.getByTestId('solo-us-VCUTM:0x01').click();
      await page.locator('.viewer .hud').waitFor({ timeout: 30_000 });
      const backBtnText = await page.locator('.viewer .topbar button').first().innerText();
      assert.equal(backBtnText.trim(), '← Delta', 'Solo viewer opened from Delta should show ← Delta back button');

      // 9. Verify start page (ReplayPicker) has the Star Delta & Dual button + latest 129,340f master entry!
      await page.goto(base, { waitUntil: 'networkidle' });
      await page.getByTestId('open-delta-btn').waitFor({ timeout: 30_000 });
      const pickerText = await page.locator('.card.wide').innerText();
      assert.match(pickerText, /129,340 frames/, 'ReplayPicker should list the 129,340f live master');

      assert.deepEqual(errors, [], `Expected zero console/page errors, got:\n${errors.join('\n')}`);
      console.log(
        `PASS: 121 stars verified, Dual JP(${leftVer})/US(${rightVer}) lockstep OK ` +
          `(L ${lStart}->${lAfterPlay}->${lStepped}, R ${rStart}->${rAfterPlay}->${rStepped}), ` +
          `live divergence="${divBanner.replace(/\s+/g, ' ').trim()}", Unmerged vs JP OK, solo replay OK!`,
      );
    } finally {
      await page.close();
    }
  },
);
