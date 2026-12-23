// Run with node --test tests/visual-controls.test.js (BROWSER=firefox for Firefox).
// Mount the actual toolbar and controller without a ROM or a WebGL context.
import { test } from 'node:test';
import { chromium, expect, firefox } from '@playwright/test';
import { build } from 'vite';
import { fileURLToPath } from 'node:url';

async function mountControls(page) {
  const entry = fileURLToPath(new URL('./toolbar.jsx', import.meta.url));
  const { output } = await build({
    configFile: false,
    logLevel: 'silent',
    esbuild: { jsx: 'automatic' },
    build: { write: false, rollupOptions: { input: entry } },
    plugins: [{
      name: 'toolbar-fixture',
      resolveId: id => id === entry ? id : null,
      load: id => id === entry ? `
        import { createRoot } from 'react-dom/client';
        import VisualControls from '../src/components/VisualControls.jsx';
        import { createVisualControls } from '../src/lib/freecam.js';
        const player = {
          frame: 0, state: { levelNum: 6, areaIndex: 1 },
          canvas: document.createElement('canvas'), capture() {},
          engine: {
            vis_set_options() {}, vis_set_freecam() {}, vis_rerender() {},
            vis_set_opacity: value => document.body.dataset.opacity = value,
            vis_get_lakitu_camera: () => [0, 0, 0, 0, 0, -600, 0],
          },
        };
        const controls = createVisualControls(player);
        const root = createRoot(document.getElementById('root'));
        function render() {
          root.render(<><button onClick={step}>Next frame</button><VisualControls controls={controls} /></>);
        }
        function step() { player.frame++; controls.syncZone(); render(); }
        render();
      ` : null,
    }],
  });
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: output[0].code });
}

test('range input reaches the controller before release and survives a replay redraw', async t => {
  const browser = await (process.env.BROWSER === 'firefox' ? firefox : chromium).launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await mountControls(page);
  const press = name => page.getByRole('button', { name, exact: true }).click();
  const infinite = page.getByRole('button', { name: 'Inf Draw' });
  await expect(infinite).toHaveAttribute('aria-pressed', 'true');
  await press('Collision');
  await press('Freecam');
  await infinite.click();
  await expect(infinite).toHaveAttribute('aria-pressed', 'false');
  await infinite.click();
  await expect(infinite).toHaveAttribute('aria-pressed', 'true');
  for (const [name, value, text] of [['Collision opacity', '61', '61%'], ['Freecam sensitivity', '1.7', '1.7×']]) {
    const slider = page.getByRole('slider', { name });
    // Using the tracked setter reproduces a change React can skip. Only
    // the input event carries the new value before the next toolbar paint.
    await slider.evaluate((el, value) => {
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    await expect(slider).toHaveAttribute('aria-valuetext', text);
    await press('Next frame');
    await press('Hitboxes');
    await expect(slider).toHaveValue(value);

    const { x, y, width, height } = await slider.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 4, y + height / 2, { steps: 5 });
    const held = await slider.inputValue();
    expect(held).not.toBe(value);
    await page.mouse.up();
    await press('Next frame');
    await press('Hitboxes');
    await expect(slider).toHaveValue(held);
    if (name === 'Collision opacity') {
      await expect(page.locator('body')).toHaveAttribute('data-opacity', String(Number(held) / 100));
    }
  }
});
