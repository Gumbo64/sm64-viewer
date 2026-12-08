// End-to-end Chromium Playwright test for the Venturi Interactive Atlas Explorer
// (?venturi=1 and ?oss2=1 alias):
//   1. Default star120_jp.json atlas, Venturi/Lens branding, default THI 100c star
//   2. Strictly star-filtered disjoint time-colored 3D route segments (L13A1 2 segs, L13A3 1 seg)
//   3. Star switching (THI:100c -> BOB:100c)
//   4. Click Lens -> Skip to first-entry frame + backward seeking (earlier Lens & timeline click)
//   5. Browser Back / Forward (`history.pushState` / `popstate`) preserving ALL active settings
//   6. Live JP ROM savestate backward seeking via VenturiLiveDock (`EmbedPlayer` + `safePlayer.js`)
//
//   timeout 120 xvfb-run -a node --test --test-reporter=spec tests/venturi.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(here, '..');
const ROM_JP = process.env.SM64_ROM_JP ?? path.join(here, '../../../baserom.jp.z64');
const distIndex = path.join(rootDir, 'dist/index.html');
const missingDist = !fs.existsSync(distIndex);
const hasJpRom = fs.existsSync(ROM_JP);

let server;
let browser;
let base;

before(async () => {
  if (missingDist) return;
  server = await preview({
    root: rootDir,
    preview: { host: '127.0.0.1', port: 4189, strictPort: true },
  });
  base = server.resolvedUrls.local[0].replace(/\/?$/, '/');
  browser = await chromium.launch({ headless: false });
});

after(async () => {
  await browser?.close();
  await server?.httpServer?.close();
});

test(
  'Venturi Interactive Atlas Explorer (?venturi=1 & ?oss2=1): THI 100c route, Lens first-entry jumps, backward seeking, and Back/Forward settings preservation',
  { skip: missingDist ? `missing ${distIndex}` : false, timeout: 120_000 },
  async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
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
      // 1. Open ?venturi=1 with 0 ROMs stored: must default to star120_jp.json + THI:100c (L13 A1)
      console.log('[1] Opening', `${base}?venturi=1&oss2static=1`);
      await page.goto(`${base}?venturi=1&oss2static=1`, { waitUntil: 'networkidle' });
      await page.getByTestId('venturi-timeline').waitFor({ timeout: 20_000 });
      await page.waitForFunction(() => window.__venturiState?.starId === 'THI:100c' && window.__venturiMapDebug?.segmentCount === 2, {
        timeout: 20_000,
      });

      const headerText = await page.locator('.oss2-topbar').innerText();
      assert.match(headerText, /Venturi/i, 'Topbar must display Venturi branding');
      assert.match(headerText, /Lenses/i, 'Topbar must use Lenses terminology');

      const initState = await page.evaluate(() => ({
        v: window.__venturiState,
        m: window.__venturiMapDebug,
      }));
      assert.equal(initState.v.atlas, 'star120_jp.json', 'Default atlas must be star120_jp.json');
      assert.equal(initState.v.starId, 'THI:100c', 'Default star must be THI:100c');
      assert.equal(initState.v.level, 13);
      assert.equal(initState.v.area, 1);
      assert.equal(initState.m.segmentCount, 2, 'THI:100c L13A1 must render 2 disjoint segments');
      assert.equal(initState.m.timeColorRoute, true, 'Time-based route colouring must be enabled by default');
      assert.ok(initState.m.totalVertices > 500, 'Expected full THI:100c L13A1 trajectory vertices');
      assert.ok(initState.m.maxSegmentStep <= 500, `Expected zero teleport spikes, got ${initState.m.maxSegmentStep}u`);

      // Switch to subarea L13 A3 (Wiggler Cave) and confirm 1 disjoint segment
      await page.getByTestId('subarea-13-3').click();
      await page.waitForFunction(() => window.__venturiMapDebug?.level === 13 && window.__venturiMapDebug?.area === 3 && window.__venturiMapDebug?.segmentCount === 1, {
        timeout: 10_000,
      });
      console.log('[1] THI:100c L13A1 (2 segs) + L13A3 (1 seg) verified!');

      // 2. Skip to First Entry of Lenses (Forward -> Backward earlier Lens -> Backward timeline click)
      console.log('[2] Testing Lens first-entry jumps & backward timeline seeking (ROM-less preview)');
      await page.getByTestId('lens-jump-THIHugeStar').click();
      await page.waitForFunction(() => window.__venturiState?.activeFrame === 97820 && window.__venturiState?.area === 1, {
        timeout: 10_000,
      });
      const afterLate = await page.evaluate(() => window.__venturiState.activeFrame);
      assert.equal(afterLate, 97820, 'Clicking THIHugeStar must jump to exact first entry f97820');

      // Jump BACKWARD to an earlier Lens (THIBljSites @ f96135)
      await page.getByTestId('lens-jump-THIBljSites').click();
      await page.waitForFunction(() => window.__venturiState?.activeFrame === 96135, { timeout: 10_000 });

      // Jump forward to THIKoopaLooseCoin @ f97466, then click BEFORE current on the scrubber!
      await page.getByTestId('lens-jump-THIKoopaLooseCoin').click();
      await page.waitForFunction(() => window.__venturiState?.activeFrame === 97466, { timeout: 10_000 });
      const scrubber = page.getByTestId('venturi-scrubber');
      const box = await scrubber.boundingBox();
      assert.ok(box, 'Scrubber track must be visible');
      // Click at 18% of timeline (~f96,227 — strictly BEFORE f97,466!)
      await page.mouse.click(box.x + box.width * 0.18, box.y + box.height * 0.5);
      await page.waitForFunction(() => window.__venturiState?.activeFrame < 96500 && window.__venturiState?.activeFrame > 95800, {
        timeout: 10_000,
      });
      const afterBackClick = await page.evaluate(() => ({
        f: window.__venturiState.activeFrame,
        cur: window.__venturiMapDebug.cursorPos,
      }));
      assert.ok(afterBackClick.f < 96500, `Backward scrubber click must move frame earlier, got ${afterBackClick.f}`);
      assert.ok(Array.isArray(afterBackClick.cur), '3D cursor must update cleanly on backward click');
      console.log(`[2] Backward Lens jump & scrubber click verified (97466 -> ${afterBackClick.f})!`);

      // 3. Browser Back / Forward preserving ALL active user settings!
      console.log('[3] Testing Browser Back / Forward (`popstate`) with active settings preserved');
      // Toggle Time Gradient OFF and 3D Labels OFF -> these user settings MUST survive page.goBack()!
      await page.getByTestId('toggle-time-color').click();
      await page.getByTestId('toggle-labels').click();
      await page.waitForFunction(
        () => window.__venturiState?.settings?.timeColorRoute === false && window.__venturiState?.settings?.showLabels === false,
        { timeout: 5_000 },
      );

      // Navigate: jump to THIKoopaLooseCoin (f97466), then switch star to BOB:100c, then switch tab to Atlas Graph
      await page.getByTestId('lens-jump-THIKoopaLooseCoin').click();
      await page.waitForFunction(() => window.__venturiState?.activeFrame === 97466, { timeout: 10_000 });

      await page.getByTestId('venturi-star-select').selectOption('BOB:100c');
      await page.waitForFunction(
        () => window.__venturiState?.starId === 'BOB:100c' && window.__venturiMapDebug?.level === 9 && window.__venturiMapDebug?.segmentCount >= 1,
        { timeout: 10_000 },
      );

      await page.getByRole('tab', { name: /Atlas Graph/i }).click();
      await page.waitForFunction(() => window.__venturiState?.page === 'explorer', { timeout: 10_000 });

      // Press browser Back -> must return to 3D view on BOB:100c with settings INTACT!
      await page.goBack();
      await page.waitForFunction(() => window.__venturiState?.page === 'live3d' && window.__venturiState?.starId === 'BOB:100c', {
        timeout: 10_000,
      });
      let sBack1 = await page.evaluate(() => window.__venturiState);
      assert.equal(sBack1.settings.timeColorRoute, false, 'goBack #1 must keep timeColorRoute=false');
      assert.equal(sBack1.settings.showLabels, false, 'goBack #1 must keep showLabels=false');

      // Press browser Back again -> must return to THI:100c @ THIKoopaLooseCoin f97466 with settings INTACT!
      await page.goBack();
      await page.waitForFunction(
        () => window.__venturiState?.starId === 'THI:100c' && window.__venturiState?.activeFrame === 97466,
        { timeout: 10_000 },
      );
      let sBack2 = await page.evaluate(() => window.__venturiState);
      assert.equal(sBack2.settings.timeColorRoute, false, 'goBack #2 must keep timeColorRoute=false');
      assert.equal(sBack2.settings.showLabels, false, 'goBack #2 must keep showLabels=false');

      // Press browser Forward -> must return to BOB:100c with settings INTACT!
      await page.goForward();
      await page.waitForFunction(() => window.__venturiState?.starId === 'BOB:100c', { timeout: 10_000 });
      const sFwd = await page.evaluate(() => window.__venturiState);
      assert.equal(sFwd.settings.timeColorRoute, false, 'goForward must keep timeColorRoute=false');
      assert.equal(sFwd.settings.showLabels, false, 'goForward must keep showLabels=false');

      // Restore settings back to default ON before alias & live WASM tests
      await page.getByTestId('toggle-time-color').click();
      await page.getByTestId('toggle-labels').click();
      console.log('[3] Browser Back / Forward settings preservation verified!');

      // 4. Verify ?oss2=1 alias works identically!
      console.log('[4] Verifying ?oss2=1 alias');
      await page.goto(`${base}?oss2=1&oss2static=1`, { waitUntil: 'networkidle' });
      await page.waitForFunction(
        () => window.__venturiState?.starId === 'THI:100c' && window.__venturiState?.atlas === 'star120_jp.json',
        { timeout: 20_000 },
      );
      assert.ok(page.url().includes('oss2=1'), 'Alias ?oss2=1 should preserve oss2 query param');
      console.log('[4] ?oss2=1 alias verified!');

      // 5. Live JP ROM Savestate Backward Seeking Test (if baserom.jp.z64 is present)
      if (hasJpRom) {
        console.log('[5] Testing Live JP SM64 WASM savestate backward seeking on THI:100c');
        await page.goto(`${base}?venturi=1&oss2static=1`, { waitUntil: 'networkidle' });
        await page.waitForFunction(() => window.__venturiState?.starId === 'THI:100c', { timeout: 20_000 });
        await page.getByTestId('venturi-live-toggle').click();
        await page.getByTestId('venturi-live-dock').waitFor({ timeout: 10_000 });

        // Wait for either "+ Add JP ROM" prompt or live iframe to appear
        await page.locator('[data-testid="venturi-add-jp-rom"], .venturi-live-iframe').first().waitFor({ timeout: 10_000 });
        const addBtn = page.getByTestId('venturi-add-jp-rom');
        if (await addBtn.isVisible().catch(() => false)) {
          await addBtn.click();
          await page.locator('.rom-dialog input[type=file]').setInputFiles(ROM_JP);
          await page.locator('.venturi-live-iframe').waitFor({ timeout: 30_000 });
        }

        // Wait for live EmbedPlayer iframe to finish initial seek to THI:100c start (f95799)
        await page.waitForFunction(
          () => window.__venturiState?.liveFrame === 95799 && window.__venturiState?.liveSeeking === false,
          undefined,
          { timeout: 60_000 },
        );
        console.log('[5] Live JP WASM landed on THI:100c f95799!');

        // Jump forward to THIKoopaLooseCoin (f97466)
        await page.getByTestId('lens-jump-THIKoopaLooseCoin').click();
        await page.waitForFunction(
          () => window.__venturiState?.liveFrame === 97466 && window.__venturiState?.liveSeeking === false,
          undefined,
          { timeout: 45_000 },
        );
        const midLive = await page.evaluate(() => window.__venturiState);
        assert.ok(midLive.liveTrailSize > 0, `Expected savestate checkpoints in trail, got ${midLive.liveTrailSize}`);

        // Jump BACKWARD to earlier Lens THIBljSites (f96135) -> must restore savestate <= 96135 & land on exact 96135!
        await page.getByTestId('lens-jump-THIBljSites').click();
        await page.waitForFunction(
          () => window.__venturiState?.liveFrame === 96135 && window.__venturiState?.liveSeeking === false,
          undefined,
          { timeout: 30_000 },
        );

        // Press browser Back -> must return to THIKoopaLooseCoin f97466 AND keep Live SM64 dock open & ROM loaded!
        await page.goBack();
        await page.waitForFunction(
          () =>
            window.__venturiState?.activeFrame === 97466 &&
            window.__venturiState?.liveFrame === 97466 &&
            window.__venturiState?.liveSeeking === false &&
            window.__venturiState?.settings?.showLivePlayer === true,
          undefined,
          { timeout: 30_000 },
        );
        console.log('[5] Live JP WASM savestate backward seek + Back button persistence verified!');
      }

      assert.deepEqual(errors, [], `Expected zero console/page errors, got: ${errors.join(' | ')}`);
    } finally {
      await page.close();
    }
  },
);
