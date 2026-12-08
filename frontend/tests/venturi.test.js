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
const ROM_US = process.env.SM64_ROM ?? path.join(here, '../../../sm64-binds/baserom.us.z64');
const distIndex = path.join(rootDir, 'dist/index.html');
const missingDist = !fs.existsSync(distIndex);
const hasJpRom = fs.existsSync(ROM_JP);
const hasUsRom = fs.existsSync(ROM_US);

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
  { skip: missingDist ? `missing ${distIndex}` : false, timeout: 180_000 },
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
      // 1. Open ?venturi=1 with 0 ROMs stored: must default to star120_jp.json + THI:100c (L13 A1) + Union All ON!
      console.log('[1] Opening', `${base}?venturi=1&oss2static=1`);
      await page.goto(`${base}?venturi=1&oss2static=1`, { waitUntil: 'networkidle' });
      await page.getByTestId('venturi-timeline').waitFor({ timeout: 20_000 });
      await page.waitForFunction(
        () =>
          window.__venturiState?.starId === 'THI:100c' &&
          window.__venturiMapDebug?.unionAll === true &&
          window.__venturiMapDebug?.unionRouteCount >= 4 &&
          new Set(window.__venturiMapDebug?.unionColors || []).size >= 4,
        undefined,
        { timeout: 20_000 },
      );

      const headerText = await page.locator('.oss2-topbar').innerText();
      assert.match(headerText, /Venturi/i, 'Topbar must display Venturi branding');
      assert.match(headerText, /Lenses/i, 'Topbar must use Lenses terminology');
      const geomBtnText = await page.locator('.oss2-hud-tools button', { hasText: /Geometry:/i }).innerText();
      assert.match(geomBtnText, /see-through/i, `Geometry mode must default to middle see-through (transparent), got: ${geomBtnText}`);

      // Verify No-ROM warning banner + "+ Add ROM" button appears when 0 ROMs are stored (and never overlaps HUD/scrubber)
      await page.getByTestId('venturi-rom-warning').waitFor({ timeout: 10_000 });
      await page.getByTestId('venturi-add-rom-btn').waitFor({ timeout: 5_000 });
      const desktopWarnLayout = await page.evaluate(() => {
        const hud = document.querySelector('.oss2-hud-top')?.getBoundingClientRect();
        const warn = document.querySelector('[data-testid="venturi-rom-warning"]')?.getBoundingClientRect();
        const tl = document.querySelector('[data-testid="venturi-timeline"]')?.getBoundingClientRect();
        return { hudBottom: hud?.bottom ?? 0, warnTop: warn?.top ?? 0, warnBottom: warn?.bottom ?? 0, tlTop: tl?.top ?? 9999 };
      });
      assert.ok(desktopWarnLayout.hudBottom <= desktopWarnLayout.warnTop + 1, 'Warning must sit cleanly below top HUD');
      assert.ok(desktopWarnLayout.warnBottom <= desktopWarnLayout.tlTop, 'Warning must not overlap timeline scrubber');
      console.log('[1] No-ROM warning banner + "+ Add ROM" + default Union All ON verified on desktop!');

      // Verify Union All legend is shown by default, then toggle Union All OFF -> single-star 2-seg time-gradient route!
      await page.getByTestId('venturi-union-legend').waitFor({ timeout: 5_000 });
      await page.getByTestId('toggle-union-all').click();
      await page.waitForFunction(
        () => window.__venturiMapDebug?.unionAll === false && window.__venturiMapDebug?.segmentCount === 2,
        undefined,
        { timeout: 10_000 },
      );

      const initState = await page.evaluate(() => ({
        v: window.__venturiState,
        m: window.__venturiMapDebug,
      }));
      assert.equal(initState.v.atlas, 'star120_jp.json', 'Default atlas must be star120_jp.json');
      assert.equal(initState.v.starId, 'THI:100c', 'Default star must be THI:100c');
      assert.equal(initState.v.level, 13);
      assert.equal(initState.v.area, 1);
      assert.equal(initState.m.segmentCount, 2, 'THI:100c L13A1 (single-star mode) must render 2 disjoint segments');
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

      // Navigate: jump to THIKoopaLooseCoin (f97466), then pick Stage Course_BoB (auto-filters stars & auto-skips to BOB:100c!),
      // then pick another star in Course_BoB, then switch tab to Atlas Graph
      await page.getByTestId('lens-jump-THIKoopaLooseCoin').click();
      await page.waitForFunction(() => window.__venturiState?.activeFrame === 97466, undefined, { timeout: 10_000 });

      // Verify THI stage star list is strictly filtered to THI stars only
      const thiStarOpts = await page.locator('[data-testid="venturi-star-select"] option').evaluateAll((opts) => opts.map((o) => o.value));
      assert.ok(thiStarOpts.length > 0 && thiStarOpts.every((id) => id.startsWith('THI:')), `Expected only THI stars under Course_THI_Huge, got ${thiStarOpts}`);

      // Pick Stage Course_BoB -> must strictly filter star list to BOB & auto-skip to L9 A1 BOB:100c!
      await page.getByTestId('venturi-stage-select').selectOption('Course_BoB');
      await page.waitForFunction(
        () =>
          window.__venturiState?.stageId === 'Course_BoB' &&
          window.__venturiState?.starId === 'BOB:100c' &&
          window.__venturiMapDebug?.level === 9 &&
          window.__venturiMapDebug?.segmentCount >= 1,
        undefined,
        { timeout: 10_000 },
      );
      const bobStarOpts = await page.locator('[data-testid="venturi-star-select"] option').evaluateAll((opts) => opts.map((o) => o.value));
      assert.ok(bobStarOpts.length >= 4 && bobStarOpts.every((id) => id.startsWith('BOB:')), `Expected only BOB stars under Course_BoB, got ${bobStarOpts}`);

      // Pick another star inside Course_BoB (e.g. BOB:0x01) -> updates route & frame cleanly
      const altBobStar = bobStarOpts.find((id) => id !== 'BOB:100c');
      assert.ok(altBobStar, 'Course_BoB must have another star alongside BOB:100c');
      await page.getByTestId('venturi-star-select').selectOption(altBobStar);
      await page.waitForFunction((want) => window.__venturiState?.starId === want, altBobStar, { timeout: 10_000 });

      // Go back to BOB:100c, then test Atlas Graph tab + goBack/goForward!
      await page.goBack();
      await page.waitForFunction(() => window.__venturiState?.starId === 'BOB:100c', undefined, { timeout: 10_000 });

      await page.getByRole('tab', { name: /Atlas Graph/i }).click();
      await page.waitForFunction(() => window.__venturiState?.page === 'explorer', undefined, { timeout: 10_000 });

      // Press browser Back -> must return to 3D view on BOB:100c with settings INTACT!
      await page.goBack();
      await page.waitForFunction(() => window.__venturiState?.page === 'live3d' && window.__venturiState?.starId === 'BOB:100c', undefined, {
        timeout: 10_000,
      });
      let sBack1 = await page.evaluate(() => window.__venturiState);
      assert.equal(sBack1.settings.timeColorRoute, false, 'goBack #1 must keep timeColorRoute=false');
      assert.equal(sBack1.settings.showLabels, false, 'goBack #1 must keep showLabels=false');

      // Press browser Back again -> must return to THI:100c @ THIKoopaLooseCoin f97466 with settings INTACT!
      await page.goBack();
      await page.waitForFunction(
        () => window.__venturiState?.starId === 'THI:100c' && window.__venturiState?.activeFrame === 97466,
        undefined,
        { timeout: 10_000 },
      );
      let sBack2 = await page.evaluate(() => window.__venturiState);
      assert.equal(sBack2.settings.timeColorRoute, false, 'goBack #2 must keep timeColorRoute=false');
      assert.equal(sBack2.settings.showLabels, false, 'goBack #2 must keep showLabels=false');

      // Press browser Forward -> must return to BOB:100c with settings INTACT!
      await page.goForward();
      await page.waitForFunction(() => window.__venturiState?.starId === 'BOB:100c', undefined, { timeout: 10_000 });
      const sFwd = await page.evaluate(() => window.__venturiState);
      assert.equal(sFwd.settings.timeColorRoute, false, 'goForward must keep timeColorRoute=false');
      assert.equal(sFwd.settings.showLabels, false, 'goForward must keep showLabels=false');

      // Flick Top-Bar Atlas selector to coin100_wf.json -> must auto-jump to WF (L24, WF:100c), never stranded on BoB!
      assert.equal(await page.locator('.oss2-topbar [data-testid="venturi-atlas-select"]').isVisible(), true, 'Top-bar Atlas selector must be visible');
      await page.locator('.oss2-topbar [data-testid="venturi-atlas-select"]').selectOption('coin100_wf.json');
      await page.waitForFunction(
        () => window.__venturiState?.atlas === 'coin100_wf.json' && window.__venturiState?.level === 24 && window.__venturiState?.starId === 'WF:100c',
        undefined,
        { timeout: 15_000 },
      );
      // Go back from coin100_wf.json -> restores star120_jp.json + Course_BoB + BOB:100c with settings intact!
      await page.goBack();
      await page.waitForFunction(
        () => window.__venturiState?.atlas === 'star120_jp.json' && window.__venturiState?.stageId === 'Course_BoB' && window.__venturiState?.starId === 'BOB:100c',
        undefined,
        { timeout: 15_000 },
      );
      assert.equal(await page.evaluate(() => window.__venturiState.settings.timeColorRoute), false, 'goBack across Atlas must keep settings intact');

      // Test "Union all routes & lenses" tickbox -> renders all BoB routes in distinct colors + unioned Lenses, and survives page.goBack()!
      await page.getByTestId('toggle-union-all').click();
      await page.waitForFunction(
        () =>
          window.__venturiMapDebug?.unionAll === true &&
          window.__venturiMapDebug?.unionRouteCount >= 4 &&
          new Set(window.__venturiMapDebug?.unionColors || []).size >= 4 &&
          window.__venturiMapDebug?.unionLensCount >= 4,
        undefined,
        { timeout: 10_000 },
      );
      await page.getByTestId('venturi-union-legend').waitFor({ timeout: 5_000 });
      // Navigate back to THI:100c while Union All is ON -> Union All tickbox MUST stay ON across goBack()!
      await page.goBack();
      await page.waitForFunction(
        () =>
          window.__venturiState?.starId === 'THI:100c' &&
          window.__venturiState?.settings?.unionAll === true &&
          window.__venturiMapDebug?.unionAll === true &&
          window.__venturiMapDebug?.unionRouteCount >= 4,
        undefined,
        { timeout: 10_000 },
      );
      // Turn Union All back OFF cleanly before remaining tests
      await page.getByTestId('toggle-union-all').click();
      await page.waitForFunction(() => window.__venturiMapDebug?.unionAll === false, undefined, { timeout: 5_000 });
      console.log('[3] Stage->Filtered Stars, Top-Bar Atlas Flick, Union All multi-colored routes, and Back/Forward settings preservation verified!');

      // 3b. Verify Hub / Castle / Bowser / No-Star Stages NEVER render blank (trajectories + Lenses + valid camera + pass dropdown!)
      console.log('[3b] Verifying Hub / Castle / Bowser stages + star120_us.json');
      await page.getByTestId('toggle-union-all').click();
      await page.waitForFunction(() => window.__venturiMapDebug?.unionAll === true, undefined, { timeout: 5_000 });

      const hubStagesToVerify = [
        { id: 'CastleGrounds', level: 16, area: 1 },
        { id: 'Lobby_0to33', level: 6, area: 1 },
        { id: 'Courtyard_0to33', level: 26, area: 1 },
        { id: 'Lobby_33to74', level: 6, area: 1 },
        { id: 'Upstairs_118to120', level: 6, area: 2 },
        { id: 'Bowser2', level: 33, area: 1 },
        { id: 'Bowser3', level: 34, area: 1 },
      ];
      for (const st of hubStagesToVerify) {
        await page.getByTestId('venturi-stage-select').selectOption(st.id);
        await page.waitForFunction(
          (exp) =>
            window.__venturiState?.stageId === exp.id &&
            window.__venturiMapDebug?.level === exp.level &&
            window.__venturiMapDebug?.area === exp.area &&
            window.__venturiMapDebug?.totalVertices > 0 &&
            window.__venturiMapDebug?.segmentCount > 0 &&
            (window.__venturiMapDebug?.unionLensCount > 0 || window.__venturiMapDebug?.volumeCount > 0),
          st,
          { timeout: 15_000 },
        );
        const snap = await page.evaluate(() => ({
          v: window.__venturiState,
          m: window.__venturiMapDebug,
          c: window.__venturiCamera,
          passOpts: document.querySelectorAll('[data-testid="venturi-star-select"] option').length,
        }));
        assert.ok(snap.passOpts > 0, `${st.id} must populate >= 1 pass/star in dropdown, got ${snap.passOpts}`);
        assert.ok(snap.m.totalVertices > 0, `${st.id} must render >0 trajectory vertices`);
        assert.ok(snap.m.unionLensCount > 0 || snap.m.volumeCount > 0, `${st.id} must render Lenses`);
        assert.ok(
          snap.c && snap.c.pos.every(Number.isFinite) && snap.c.target.every(Number.isFinite),
          `${st.id} must have valid finite camera framing`,
        );
        console.log(
          `  ✓ ${st.id} (L${st.level}A${st.area}): passes=${snap.passOpts} routes=${snap.m.unionRouteCount} segs=${snap.m.segmentCount} verts=${snap.m.totalVertices} lenses=${snap.m.unionLensCount} vols=${snap.m.volumeCount}`,
        );
      }

      // Also verify 0-pass stage (Bowser1, skipped in JP 120★) shows clean status note & never falls back to THI:100c
      await page.getByTestId('venturi-stage-select').selectOption('Bowser1');
      await page.waitForFunction(
        () => window.__venturiState?.stageId === 'Bowser1' && window.__venturiState?.starId === null && window.__venturiMapDebug?.level === 30,
        undefined,
        { timeout: 10_000 },
      );
      await page.getByTestId('venturi-empty-stage-note').waitFor({ timeout: 5_000 });
      console.log('  ✓ Bowser1 (0-pass stage): clean status note & no THI fallback!');

      // Verify star120_us.json is selectable in top-bar Atlas flicker cleanly
      await page.locator('.oss2-topbar [data-testid="venturi-atlas-select"]').selectOption('star120_us.json');
      await page.waitForFunction(
        () => window.__venturiState?.atlas === 'star120_us.json' && window.__venturiState?.stageCount >= 40,
        undefined,
        { timeout: 15_000 },
      );
      await page.locator('.oss2-topbar [data-testid="venturi-atlas-select"]').selectOption('star120_jp.json');
      await page.waitForFunction(
        () => window.__venturiState?.atlas === 'star120_jp.json' && window.__venturiState?.starId === 'THI:100c',
        undefined,
        { timeout: 15_000 },
      );
      console.log('[3b] All Hub/Castle/Bowser stages + Bowser1 + star120_us.json verified!');

      // 3c. Verify "Routes & Gates" tab directly under the 3D Route Viewer:
      // ALWAYS shows the WHOLE 106-visit list regardless of current 3D stage (even on CastleGrounds!),
      // collapsible invariant groups (default ON), US / JP / Compare switcher, 3D segment sync, & 3D Red/Amber/Green gate pins!
      console.log('[3c] Verifying Routes & Gates tab (full 106-visit list on CastleGrounds -> click jumps to WF & TTC!)');
      await page.getByTestId('venturi-stage-select').selectOption('CastleGrounds');
      await page.waitForFunction(() => window.__venturiState?.stageId === 'CastleGrounds' && window.__venturiMapDebug?.level === 16, undefined, { timeout: 10_000 });

      await page.getByTestId('dock-tab-gates').click();
      await page.getByTestId('venturi-gates-panel').waitFor({ timeout: 15_000 });
      await page.waitForFunction(
        () =>
          window.__venturiState?.bottomTab === 'gates' &&
          window.__venturiState?.routeGatesLoaded === true &&
          window.__venturiGatesDebug?.totalVisitsInRoute === 106 &&
          window.__venturiGatesDebug?.filteredCount === 106,
        undefined,
        { timeout: 15_000 },
      );

      // Collapse invariant stars must be ON by default with >= 5 collapsed groups, while full route (WF, SL, TTC) is in the list!
      const invGroupsCount = await page.getByTestId('gates-inv-group').count();
      assert.ok(invGroupsCount >= 5, `Expected >= 5 collapsed invariant groups by default, got ${invGroupsCount}`);
      assert.equal(await page.getByTestId('gate-visit-TTC:100c+TTC:S6').count(), 1, 'TTC:100c+TTC:S6 must be visible in full list even while on CastleGrounds');

      // Click WF:100c+WF:S4 row -> syncs 3D Route Viewer from CastleGrounds straight to L24 A1 WF:100c + renders 3D RNG/GT crit pins!
      await page.getByTestId('gate-visit-WF:100c+WF:S4').click();
      await page.waitForFunction(
        () =>
          window.__venturiMapDebug?.level === 24 &&
          window.__venturiMapDebug?.gateMarkerCounts?.rngCrits >= 1 &&
          window.__venturiMapDebug?.gateMarkerCounts?.gtCrits >= 1,
        undefined,
        { timeout: 15_000 },
      );
      // Click the Red RNG crit pin pill inside WF:100c -> seeks 3D cursor to f18659!
      await page.getByTestId('pin-rng-WF:100c+WF:S4').click();
      await page.waitForFunction(
        () => window.__venturiState?.activeFrame === 18659 && window.__venturiMapDebug?.level === 24,
        undefined,
        { timeout: 10_000 },
      );

      // Click far-away TTC:100c+TTC:S6 while viewing WF -> jumps 3D straight to L14 Course_TTC!
      await page.getByTestId('gate-visit-TTC:100c+TTC:S6').click();
      await page.waitForFunction(
        () => window.__venturiMapDebug?.level === 14 && window.__venturiState?.stageId === 'Course_TTC',
        undefined,
        { timeout: 15_000 },
      );

      // Switch to US 7310M mode & US vs JP Compare mode cleanly
      await page.getByTestId('gates-mode-us').click();
      await page.waitForFunction(() => window.__venturiState?.gatesRomMode === 'us' && window.__venturiGatesDebug?.filteredCount === 106, undefined, { timeout: 5_000 });
      await page.getByTestId('gates-mode-compare').click();
      await page.waitForFunction(() => window.__venturiState?.gatesRomMode === 'compare' && window.__venturiGatesDebug?.filteredCount === 121, undefined, { timeout: 5_000 });
      await page.getByTestId('gates-mode-jp').click();
      await page.getByTestId('dock-tab-3d').click();
      await page.waitForFunction(() => window.__venturiState?.bottomTab === 'closed', undefined, { timeout: 5_000 });
      console.log(`[3c] Routes & Gates tab verified: full 106v list on CastleGrounds, ${invGroupsCount} collapsed invariant groups, WF:100c f18659 + TTC L14 jumps, US/JP/Compare clean!`);

      // Restore settings back to default ON before alias & live WASM tests
      await page.getByTestId('toggle-time-color').click();
      await page.getByTestId('toggle-labels').click();

      // 4. Verify ?oss2=1 alias works identically!
      console.log('[4] Verifying ?oss2=1 alias');
      await page.goto(`${base}?oss2=1&oss2static=1`, { waitUntil: 'networkidle' });
      await page.waitForFunction(
        () => window.__venturiState?.starId === 'THI:100c' && window.__venturiState?.atlas === 'star120_jp.json',
        { timeout: 20_000 },
      );
      assert.ok(page.url().includes('oss2=1'), 'Alias ?oss2=1 should preserve oss2 query param');
      console.log('[4] ?oss2=1 alias verified!');

      // 5. Add US ROM via "+ Add ROM" button -> warning banner disappears & 3D level geometry loads cleanly!
      if (hasUsRom) {
        console.log('[5a] Clicking "+ Add ROM" and loading US ROM for 3D level geometry');
        await page.goto(`${base}?venturi=1&oss2static=1`, { waitUntil: 'networkidle' });
        await page.getByTestId('venturi-rom-warning').waitFor({ timeout: 10_000 });
        await page.getByTestId('venturi-add-rom-btn').click();
        await page.getByTestId('venturi-rom-modal').waitFor({ timeout: 5_000 });
        await page.locator('[data-testid="venturi-rom-modal"] input[type=file]').setInputFiles(ROM_US);
        await page.getByTestId('venturi-rom-warning').waitFor({ state: 'detached', timeout: 20_000 });
        await page.waitForFunction(() => window.__venturiMapDebug?.geomStatus === 'ready', undefined, { timeout: 20_000 });
        assert.equal(await page.evaluate(() => window.__venturiState?.starId), 'THI:100c', 'Adding ROM must preserve active star');
        console.log('[5a] US ROM loaded via "+ Add ROM": warning dismissed & 3D level geometry ready!');

        // 5a-2. Verify TTC (Course_TTC, L14 A1) X-Ray backface-culled walls + unrestricted negative-Y camera navigation!
        console.log('[5a-2] Verifying TTC X-Ray walls + unrestricted negative-Y camera (y < -5000)');
        await page.getByTestId('venturi-stage-select').selectOption('Course_TTC');
        await page.waitForFunction(
          () => window.__venturiState?.stageId === 'Course_TTC' && window.__venturiMapDebug?.level === 14 && window.__venturiMapDebug?.geomStatus === 'ready',
          undefined,
          { timeout: 15_000 },
        );
        const ttcMat = await page.evaluate(() => ({ m: window.__venturiMapDebug, c: window.__venturiCamera }));
        assert.equal(ttcMat.m.wallSide, 0, 'TTC walls must use THREE.FrontSide (0) backface culling');
        assert.ok(ttcMat.m.wallOpacity <= 0.25, `TTC walls must be <= 0.25 translucent, got ${ttcMat.m.wallOpacity}`);
        assert.ok(ttcMat.m.floorOpacity >= 0.15, `TTC floors must stay readable, got ${ttcMat.m.floorOpacity}`);
        assert.equal(ttcMat.c.screenSpacePanning, true, 'OrbitControls must keep screenSpacePanning=true for vertical towers');
        assert.ok(ttcMat.c.maxPolarAngle >= 3.0, `maxPolarAngle must allow looking up from below, got ${ttcMat.c.maxPolarAngle}`);
        assert.ok(ttcMat.c.minDistance <= 80, `minDistance must allow close zoom, got ${ttcMat.c.minDistance}`);
        assert.ok(ttcMat.c.far >= 80000, `camera.far must be >= 80000, got ${ttcMat.c.far}`);

        // Jump to deep negative-Y Lens TTCBLJLens (y = -4712) -> camera must follow cleanly below y = -3000!
        await page.getByTestId('lens-jump-TTCBLJLens').click();
        await page.waitForFunction(
          () => window.__venturiCamera?.target?.[1] < -4500 && window.__venturiCamera?.pos?.[1] < -3000,
          undefined,
          { timeout: 10_000 },
        );
        // Move camera even deeper below y = -5200 -> zero floor clamp!
        await page.evaluate(() => window.__venturiCamera.setPose([800, -5600, 1200], [800, -5200, 0]));
        await page.waitForTimeout(100);
        const deepCam = await page.evaluate(() => window.__venturiCamera);
        assert.ok(deepCam.pos[1] < -5000 && deepCam.target[1] < -5000, `Expected unrestricted negative-Y camera, got pos=${deepCam.pos} target=${deepCam.target}`);
        console.log(`[5a-2] TTC verified: wallSide=FrontSide wallOp=${ttcMat.m.wallOpacity} floorOp=${ttcMat.m.floorOpacity} deepCamY=${deepCam.pos[1]}!`);
      }

      // 5b. Live JP ROM Savestate Backward Seeking Test (if baserom.jp.z64 is present)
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
          { timeout: 110_000 },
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

test(
  'Venturi Mobile Portrait (390x844), Landscape (844x390), and Live Rotation Canvas Sizing (hasTouch, DPR=2)',
  { skip: missingDist ? `missing ${distIndex}` : false, timeout: 90_000 },
  async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
    });

    const readCanvasMetrics = () =>
      page.evaluate(() => {
        const canvas = document.querySelector('.oss2-canvas-host canvas');
        const host = document.querySelector('.oss2-canvas-host');
        const topbar = document.querySelector('.oss2-topbar');
        const hudTop = document.querySelector('.oss2-hud-top-stack') || document.querySelector('.oss2-hud-top');
        const tl = document.querySelector('[data-testid="venturi-timeline"]');
        const scrub = document.querySelector('[data-testid="venturi-scrubber"]');
        const cr = canvas?.getBoundingClientRect();
        const hr = host?.getBoundingClientRect();
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        return {
          innerW: window.innerWidth,
          innerH: window.innerHeight,
          scrollW: document.documentElement.scrollWidth,
          clientW: document.documentElement.clientWidth,
          dpr,
          topbarH: topbar ? Math.round(topbar.getBoundingClientRect().height) : 0,
          hudBottom: hudTop ? Math.round(hudTop.getBoundingClientRect().bottom) : 0,
          tlTop: tl ? Math.round(tl.getBoundingClientRect().top) : 9999,
          scrubberH: scrub ? Math.round(scrub.getBoundingClientRect().height) : 0,
          canvasTouchAction: canvas ? getComputedStyle(canvas).touchAction : '',
          cssW: cr ? Math.round(cr.width) : 0,
          cssH: cr ? Math.round(cr.height) : 0,
          hostW: hr ? Math.round(hr.width) : 0,
          hostH: hr ? Math.round(hr.height) : 0,
          bufW: canvas?.width || 0,
          bufH: canvas?.height || 0,
          mode: window.__venturiState?.viewportMode,
          drawerOpen: window.__venturiState?.mobileDrawerOpen,
          activeFrame: window.__venturiState?.activeFrame,
        };
      });

    try {
      // 1. Mobile Portrait (390x844)
      console.log('[M1] Opening Mobile Portrait 390x844 (DPR=2, hasTouch)');
      await page.goto(`${base}?venturi=1&oss2static=1`, { waitUntil: 'networkidle' });
      await page.getByTestId('mobile-drawer').waitFor({ timeout: 20_000 });
      await page.waitForFunction(
        () => window.__venturiState?.starId === 'THI:100c' && window.__venturiState?.viewportMode === 'mobile-portrait',
        undefined,
        { timeout: 15_000 },
      );

      // Give ResizeObserver + async IndexedDB ROM check time to settle
      await page.getByTestId('venturi-rom-warning').waitFor({ timeout: 10_000 });
      await page.waitForTimeout(150);
      const p1 = await readCanvasMetrics();
      assert.ok(p1.scrollW <= p1.clientW, `Portrait horizontal overflow: scrollW=${p1.scrollW} > clientW=${p1.clientW}`);
      assert.ok(p1.cssW >= 340 && p1.cssH >= 240, `Portrait canvas too small: ${p1.cssW}x${p1.cssH}`);
      assert.ok(p1.scrubberH >= 40, `Portrait scrubber touch target should be >= 40px, got ${p1.scrubberH}px`);
      assert.equal(p1.canvasTouchAction, 'none', '3D canvas must have touch-action: none');
      assert.ok(Math.abs(p1.bufW - Math.round(p1.cssW * p1.dpr)) <= 2, `Portrait canvas bufW=${p1.bufW} != cssW*dpr=${Math.round(p1.cssW * p1.dpr)}`);
      assert.ok(Math.abs(p1.bufH - Math.round(p1.cssH * p1.dpr)) <= 2, `Portrait canvas bufH=${p1.bufH} != cssH*dpr=${Math.round(p1.cssH * p1.dpr)}`);
      assert.ok(p1.hudBottom <= p1.tlTop, `Portrait HUD/warning (${p1.hudBottom}) overlaps timeline (${p1.tlTop})`);
      assert.equal(await page.locator('.oss2-topbar [data-testid="venturi-atlas-select"]').isVisible(), true, 'Top-bar Atlas selector must be visible on mobile portrait');
      assert.equal(await page.getByTestId('venturi-rom-warning').isVisible(), true, 'No-ROM warning must be visible on mobile portrait');
      assert.equal(await page.getByTestId('venturi-add-rom-btn').isVisible(), true, '+ Add ROM button must be visible on mobile portrait');
      console.log(`[M1] Portrait verified: canvas=${p1.cssW}x${p1.cssH} (buf ${p1.bufW}x${p1.bufH}), scrubber=${p1.scrubberH}px, top-bar Atlas + No-ROM warning clean`);

      // Tap a Lens in the mobile drawer -> must jump activeFrame cleanly
      await page.getByTestId('lens-jump-THIKoopaLooseCoin').tap();
      await page.waitForFunction(() => window.__venturiState?.activeFrame === 97466, undefined, { timeout: 10_000 });

      // Tap Stages tab & verify Union All starts ON by default on mobile and toggles cleanly OFF/ON with zero overflow
      await page.getByTestId('mobile-tab-stars').tap();
      assert.equal(await page.evaluate(() => window.__venturiMapDebug?.unionAll), true, 'Union All must default to ON on mobile');
      await page.getByTestId('toggle-union-all').tap();
      await page.waitForFunction(() => window.__venturiMapDebug?.unionAll === false, undefined, { timeout: 10_000 });
      await page.getByTestId('toggle-union-all').tap();
      await page.waitForFunction(() => window.__venturiMapDebug?.unionAll === true && window.__venturiMapDebug?.unionRouteCount >= 4, undefined, { timeout: 10_000 });

      // Test Mobile Gates tab at narrow 375x812 width: zero horizontal overflow + full 106v list + tap jumps 3D stage!
      console.log('[M1b] Verifying Mobile Routes & Gates at 375x812 (zero overflow + full 106v list + tap-to-jump)');
      await page.setViewportSize({ width: 375, height: 812 });
      await page.getByTestId('mobile-tab-gates').tap();
      await page.getByTestId('venturi-gates-panel').waitFor({ timeout: 15_000 });
      await page.waitForFunction(
        () => window.__venturiGatesDebug?.totalVisitsInRoute === 106 && window.__venturiGatesDebug?.filteredCount === 106,
        undefined,
        { timeout: 15_000 },
      );
      for (const mode of ['jp', 'us', 'compare']) {
        await page.getByTestId(`gates-mode-${mode}`).tap();
        await page.waitForTimeout(80);
        const mobOv = await page.evaluate(() => {
          const panel = document.querySelector('[data-testid="venturi-gates-panel"]');
          const list = document.querySelector('.vg-table-scroll');
          return {
            docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            panelOverflow: panel ? panel.scrollWidth - panel.clientWidth : -1,
            listOverflow: list ? list.scrollWidth - list.clientWidth : -1,
          };
        });
        assert.ok(mobOv.docOverflow <= 0, `Mobile 375px (${mode}) doc overflow: ${mobOv.docOverflow}px`);
        assert.ok(mobOv.panelOverflow <= 0, `Mobile 375px (${mode}) gates panel overflow: ${mobOv.panelOverflow}px`);
        assert.ok(mobOv.listOverflow <= 0, `Mobile 375px (${mode}) gates list overflow: ${mobOv.listOverflow}px`);
      }
      await page.getByTestId('gates-mode-jp').tap();
      // Tap far-away SL:100c+SL:S5 from the full list while currently on THI -> jumps 3D map straight to L10!
      await page.getByTestId('gate-visit-SL:100c+SL:S5').scrollIntoViewIfNeeded();
      await page.getByTestId('gate-visit-SL:100c+SL:S5').tap();
      await page.waitForFunction(() => window.__venturiMapDebug?.level === 10, undefined, { timeout: 10_000 });
      console.log('[M1b] Mobile 375x812 Gates verified: 0px overflow in JP/US/Compare + full 106v list + SL:100c L10 jump!');

      // Restore 390x844 + THI:100c + Lenses tab before drawer collapse & rotation tests
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByTestId('gate-visit-THI:100c+THI:S3').scrollIntoViewIfNeeded();
      await page.getByTestId('gate-visit-THI:100c+THI:S3').tap();
      await page.waitForFunction(() => window.__venturiState?.starId === 'THI:100c', undefined, { timeout: 10_000 });
      await page.getByTestId('mobile-tab-lenses').tap();

      // Collapse & expand the mobile drawer -> canvas grows cleanly & backing buffer matches!
      await page.getByTestId('mobile-drawer-toggle').tap();
      await page.waitForFunction(() => window.__venturiState?.mobileDrawerOpen === false, undefined, { timeout: 5_000 });
      await page.waitForTimeout(150);
      const pCollapsed = await readCanvasMetrics();
      assert.ok(pCollapsed.cssH > p1.cssH + 150, `Collapsing portrait drawer should expand canvas: ${p1.cssH} -> ${pCollapsed.cssH}`);
      assert.ok(Math.abs(pCollapsed.bufH - Math.round(pCollapsed.cssH * pCollapsed.dpr)) <= 2, 'Collapsed canvas buffer must resize to match');

      await page.getByTestId('mobile-drawer-toggle').tap();
      await page.waitForFunction(() => window.__venturiState?.mobileDrawerOpen === true, undefined, { timeout: 5_000 });

      // 2. Rotate mid-session from Portrait (390x844) -> Landscape (844x390)!
      console.log('[M2] Rotating live session to Mobile Landscape 844x390');
      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForFunction(() => window.__venturiState?.viewportMode === 'mobile-landscape', undefined, { timeout: 10_000 });
      await page.waitForTimeout(200);

      const l1 = await readCanvasMetrics();
      assert.ok(l1.scrollW <= l1.clientW, `Landscape horizontal overflow: scrollW=${l1.scrollW} > clientW=${l1.clientW}`);
      assert.ok(l1.topbarH <= 42, `Landscape topbar must be <= 42px, got ${l1.topbarH}px`);
      assert.ok(l1.cssW >= 400 && l1.cssH >= 200, `Landscape canvas too small: ${l1.cssW}x${l1.cssH}`);
      assert.ok(Math.abs(l1.bufW - Math.round(l1.cssW * l1.dpr)) <= 2, `Rotated bufW=${l1.bufW} != cssW*dpr=${Math.round(l1.cssW * l1.dpr)}`);
      assert.ok(Math.abs(l1.bufH - Math.round(l1.cssH * l1.dpr)) <= 2, `Rotated bufH=${l1.bufH} != cssH*dpr=${Math.round(l1.cssH * l1.dpr)}`);
      assert.ok(l1.hudBottom <= l1.tlTop, `Landscape HUD/warning (${l1.hudBottom}) overlaps timeline (${l1.tlTop})`);
      assert.equal(await page.locator('.oss2-topbar [data-testid="venturi-atlas-select"]').isVisible(), true, 'Top-bar Atlas selector must be visible on mobile landscape');
      assert.equal(await page.getByTestId('venturi-rom-warning').isVisible(), true, 'No-ROM warning must be visible on mobile landscape');
      // Verify dismiss button cleanly hides the warning banner
      await page.getByTestId('venturi-rom-dismiss').tap();
      await page.getByTestId('venturi-rom-warning').waitFor({ state: 'detached', timeout: 5_000 });
      console.log(`[M2] Landscape verified: topbar=${l1.topbarH}px, canvas=${l1.cssW}x${l1.cssH} (buf ${l1.bufW}x${l1.bufH}), warning non-overlapping & dismissible`);

      // Tap earlier Lens in landscape right drawer -> backward jump to f96135!
      await page.getByTestId('lens-jump-THIBljSites').tap();
      await page.waitForFunction(() => window.__venturiState?.activeFrame === 96135, undefined, { timeout: 10_000 });

      // Hide landscape drawer -> canvas expands to full width & backing buffer resizes cleanly!
      await page.getByTestId('mobile-drawer-toggle').tap();
      await page.waitForFunction(() => window.__venturiState?.mobileDrawerOpen === false, undefined, { timeout: 5_000 });
      await page.waitForTimeout(150);
      const lFull = await readCanvasMetrics();
      assert.ok(lFull.cssW >= 800, `Hiding landscape drawer should give full-width canvas, got ${lFull.cssW}px`);
      assert.ok(Math.abs(lFull.bufW - Math.round(lFull.cssW * lFull.dpr)) <= 2, 'Full-width landscape canvas buffer must match');

      // Switch to Atlas Graph tab on mobile landscape -> zero horizontal overflow
      await page.getByRole('tab', { name: /Graph/i }).tap();
      await page.waitForFunction(() => window.__venturiState?.page === 'explorer', undefined, { timeout: 10_000 });
      const graphOverflow = await page.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
      }));
      assert.ok(graphOverflow.scrollW <= graphOverflow.clientW, `Mobile Atlas Graph overflow: ${graphOverflow.scrollW} > ${graphOverflow.clientW}`);

      assert.deepEqual(errors, [], `Expected zero mobile console/page errors, got: ${errors.join(' | ')}`);
      console.log('[M2] Mobile Portrait + Landscape + Live Rotation ALL PASSED with 0 errors!');
    } finally {
      await context.close();
    }
  },
);
