// US and Japanese ROMs in the viewer, end to end: the ROM gate takes either
// (and rejects anything else), both can be stored, a replay opens on the
// version its file names, and the player's US | JP switch reloads it on the
// other game at the same frame, where the game really is a different one
// (Mario ends up somewhere else).
//
//   npm run test:versions
//
// Needs both ROMs: SM64_ROM (US, default ../../sm64-binds/baserom.us.z64) and
// SM64_ROM_JP (default ../../baserom.jp.z64); the TAS file
// tasvideos-2016M-0star.m64 (SM64_TAS_DIR, default ../../sm64-binds/tas);
// WebGL, so it runs under xvfb-run like test:tas. SHOTS=<dir> saves a
// screenshot of each version there.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROM_US = process.env.SM64_ROM ?? path.join(here, '../../../sm64-binds/baserom.us.z64');
const ROM_JP = process.env.SM64_ROM_JP ?? path.join(here, '../../../baserom.jp.z64');
const TAS_DIR = process.env.SM64_TAS_DIR ?? path.join(here, '../../../sm64-binds/tas');
const RUN = path.join(TAS_DIR, 'tasvideos-2016M-0star.m64');
const FRAME = Number(process.env.FRAME ?? 3000); // in Bob-omb Battlefield in this run
const SHOTS = process.env.SHOTS;

const missing = [ROM_US, ROM_JP, RUN].find((f) => !fs.existsSync(f));

let server;
let browser;
let base;

before(async () => {
  if (missing) return;
  server = await createServer({ root: path.join(here, '..'), server: { host: '127.0.0.1', port: 5180 } });
  await server.listen();
  base = server.resolvedUrls.local[0].replace(/\/?$/, '/');
  browser = await chromium.launch({ headless: false });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

const hud = (page) => page.evaluate(() => document.querySelector('.hud')?.innerText ?? '');
const running = (page) => page.evaluate(() => window.sm64viewer?.player.current?.engine?.get_version?.() ?? null);

async function reach(page, frame) {
  await page.waitForFunction(
    (text) => document.querySelector('.hud')?.innerText.includes(text) || /Couldn't|rror/.test(document.body.innerText),
    `frame ${frame} /`,
    { timeout: 10 * 60 * 1000, polling: 500 },
  );
  const text = await hud(page);
  assert.ok(text.includes(`frame ${frame} /`), `didn't reach frame ${frame}: ${text}`);
  return text;
}

const pos = (text) => /pos ([^\n]+)/.exec(text)?.[1];
const frameOf = (text) => Number(/frame (\d+) \//.exec(text)?.[1] ?? -1);

// Opened replays seek to their start and play on: wait until past `min`, pause, read the HUD.
async function pauseAfter(page, min) {
  await page.waitForFunction(
    (m) => Number(/frame (\d+) \//.exec(document.querySelector('.hud')?.innerText ?? '')?.[1] ?? -1) >= m || /Couldn't|rror/.test(document.body.innerText),
    min,
    { timeout: 10 * 60 * 1000, polling: 200 },
  );
  await page.locator('button', { hasText: 'Pause' }).click();
  await page.locator('button', { hasText: '▶ Play' }).waitFor();
  await page.waitForTimeout(300);
  const text = await hud(page);
  assert.ok(frameOf(text) >= min, `not past frame ${min}: ${text}`);
  return text;
}

test('US and JP ROMs: detect, store both, switch a replay', { skip: missing ? `missing ${missing}` : false, timeout: 30 * 60 * 1000 }, async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', (e) => console.log('pageerror:', e.message));
  try {
    await page.route((url) => url.pathname.includes('/test-tas/'), (route) => route.fulfill({ body: fs.readFileSync(RUN) }));
    // The same movie with a JP header (country 'J'), for a JP movie while only the US ROM is stored.
    const jpMovie = Buffer.from(fs.readFileSync(RUN));
    jpMovie[0xe8] = 0x4a;
    await page.route((url) => url.pathname.includes('/test-tas-jp/'), (route) => route.fulfill({ body: jpMovie }));

    // The gate rejects a file that isn't either ROM, naming both hashes.
    await page.goto(base);
    const romInput = page.locator('input[type=file][accept=".z64"]');
    await romInput.waitFor({ state: 'attached', timeout: 120 * 1000 });
    const junk = path.join(os.tmpdir(), `not-a-rom-${process.pid}.z64`);
    fs.writeFileSync(junk, Buffer.alloc(1024, 7));
    await romInput.setInputFiles(junk);
    const err = page.locator('.error');
    await err.waitFor();
    const msg = await err.innerText();
    fs.rmSync(junk);
    assert.ok(msg.includes('9bef1128717f958171a4afac3ed78ee2bb4e86ce') && msg.includes('8a20a5c83d6ceb0f0506cfc9fa20d8f438cafe51'), msg);

    // The US ROM only, to start with.
    await romInput.setInputFiles(ROM_US);
    await page.getByText('Load a replay').waitFor({ timeout: 120 * 1000 });
    assert.match(await page.locator('.rom-status').innerText(), /US ✓/);
    assert.equal(await page.locator('.rom-status button', { hasText: 'JP' }).count(), 1);

    // A JP movie with no JP ROM: plays on US, says so, and the link keeps version=jp.
    const jpUrl = `${new URL(base).pathname}test-tas-jp/${path.basename(RUN)}`;
    await page.goto(`${base}?m64=${jpUrl}&start=${FRAME}`, { waitUntil: 'commit' });
    await pauseAfter(page, FRAME);
    assert.equal(await running(page), 'us');
    assert.match(await page.locator('.version-notice').innerText(), /Made for JP, playing on US/);
    assert.match(page.url(), /version=jp/);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'version-fallback.png') });
    // Its "Add the JP ROM" link takes the ROM and reloads on JP.
    await page.locator('.version-notice button').click();
    await page.locator('.rom-dialog input[type=file]').setInputFiles(ROM_JP);
    await page.locator('.version-switch [aria-pressed=true][data-version=jp]').waitFor({ timeout: 5 * 60 * 1000 });
    await page.waitForFunction(() => window.sm64viewer?.player.current?.get_version() === 'jp', null, { timeout: 5 * 60 * 1000 });
    assert.equal(await page.locator('.version-notice').count(), 0);

    // The run's .m64 header says US ('E'): it opens on US.
    const m64 = `${new URL(base).pathname}test-tas/${path.basename(RUN)}`;
    await page.goto(`${base}?m64=${m64}&start=${FRAME}`, { waitUntil: 'commit' });
    const us = await pauseAfter(page, FRAME);
    const at = frameOf(us);
    assert.equal(await running(page), 'us');
    assert.equal(await page.locator('.version-switch [aria-pressed=true]').innerText(), 'US');
    assert.match(page.url(), /version=us/);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'version-us.png') });

    // Switch to JP: the page reloads on the Japanese game, at the same frame (paused, as it was).
    await page.locator('.version-switch [data-version=jp]').click();
    await page.waitForURL(/version=jp/);
    const jp = await reach(page, at);
    assert.equal(await running(page), 'jp');
    assert.equal(await page.locator('.version-switch [aria-pressed=true]').innerText(), 'JP');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'version-jp.png') });
    console.log(`frame ${at}: US pos ${pos(us)}; JP pos ${pos(jp)}`);
    assert.notEqual(pos(jp), pos(us), 'the two games should diverge on a US TAS');

    // Play on from there on JP.
    await page.locator('button', { hasText: '▶ Play' }).click();
    await pauseAfter(page, at + 60);

    // A shared link with &version=jp opens on JP; with version=us, on US.
    for (const v of ['jp', 'us']) {
      await page.goto(`${base}?m64=${m64}&start=${FRAME}&version=${v}`, { waitUntil: 'commit' });
      await pauseAfter(page, FRAME);
      assert.equal(await running(page), v);
    }
  } finally {
    await page.close();
  }
});
