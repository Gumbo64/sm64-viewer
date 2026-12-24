import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const fixture = name => resolve(import.meta.dirname, '../../..', name);
const rom = process.env.SM64_ROM_JP ?? fixture('baserom.jp.z64');
const movie = fixture('pss_24-53.m64');
const state = fixture('pss_24-53.viewer.st');
const missing = [rom, movie, state].find(path => !existsSync(path));

test('PSS portable state refreshes objects, collision and freecam', {
  skip: missing && `missing ${missing}`, timeout: 120000,
}, async t => {
  const server = await createServer({ server: { host: '127.0.0.1', port: 5187 }, logLevel: 'error' });
  t.after(() => server.close());
  await server.listen();
  const browser = await chromium.launch({ headless: false, args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1600, height: 960 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const base = server.resolvedUrls.local[0];
  await page.route('**/pss.m64', route => route.fulfill({ path: movie }));
  await page.route('**/pss.st', route => route.fulfill({ path: state }));
  await page.goto(base);
  await page.locator('input[accept=".z64"]').setInputFiles(rom);
  await page.locator('input[accept=".z64"]').waitFor({ state: 'detached' });
  await page.goto(`${base}?m64=/pss.m64&st=/pss.st&version=jp&obj=Mario`);
  await page.waitForFunction(() => window.sm64viewer?.player.current?.state?.levelNum === 27);
  await page.evaluate(() => {
    const p = window.sm64viewer.player.current;
    p.pause();
    p.seek(0);
  });
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Collision').click();
  await button('Freecam').click();

  async function checkScene() {
    const objects = page.getByTestId('object-viewer');
    await expect(objects).toContainText('Mario');
    await expect(objects).toContainText('BlueCoinSwitch');
    await expect(button('Collision')).toHaveAttribute('aria-pressed', 'true');
    await expect(button('Freecam')).toHaveAttribute('aria-pressed', 'true');
    const scene = await page.evaluate(() => {
      const p = window.sm64viewer.player.current;
      const { pose, zone } = p.visuals.snapshot();
      return { frame: p.frame, zone, pose, pos: p.state.pos, minY: p.engine.vis_get_min_y() };
    });
    assert.equal(scene.frame, 0);
    assert.equal(scene.zone, '27:1');
    assert.equal(scene.minY, -10034);
    const distance = offset => Math.hypot(...scene.pos.map((n, i) => scene.pose[i + offset] - n));
    assert.ok(distance(0) < 1500 && distance(3) < 500, JSON.stringify(scene));
    // Measure actual GL_TRIANGLES submitted by the paused renderer. Compare
    // the active overlay against a draw with only the Floors flag removed.
    const floors = await page.evaluate(() => {
      const { visuals, engine } = window.sm64viewer.player.current;
      const originals = new Map();
      let vertices = 0;
      try {
        for (const proto of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
          const original = proto.drawArrays;
          originals.set(proto, original);
          proto.drawArrays = function (mode, first, count) {
            if (mode === this.TRIANGLES) vertices += count;
            return original.call(this, mode, first, count);
          };
        }
        engine.vis_rerender();
        const full = vertices;
        vertices = 0;
        visuals.toggleFlag(1);
        const withoutFloors = vertices;
        visuals.toggleFlag(1);
        return (full - withoutFloors) / 3;
      } finally {
        for (const [proto, original] of originals) proto.drawArrays = original;
      }
    });
    assert.equal(floors, 467);
  }
  await checkScene();
  // Move away from Mario, then replace the origin while still at frame 0.
  await page.evaluate(() => {
    const p = window.sm64viewer.player.current;
    p.visuals.setScheme('orbit');
    p.canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 5000 }));
  });
  const eyeDistance = () => page.evaluate(() => {
    const p = window.sm64viewer.player.current;
    const { pose } = p.visuals.snapshot();
    return Math.hypot(...p.state.pos.map((n, i) => pose[i] - n));
  });
  assert.ok(await eyeDistance() > 1500);
  await page.locator('input[accept^=".st"]').setInputFiles(state);
  await expect.poll(eyeDistance).toBeLessThan(1500);
  await checkScene();
  assert.deepEqual(errors, []);
});
