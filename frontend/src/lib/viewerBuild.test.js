import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { stagedViewerBuild } from '../../scripts/publishViewer.mjs';

test('a hot build keeps the live entry until publication and one prior set of chunks', t => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-build-'));
  t.after(() => fs.rmSync(dist, { recursive: true, force: true }));
  const read = name => fs.readFileSync(path.join(dist, name), 'utf8');
  const list = () => fs.readdirSync(path.join(dist, 'assets')).sort();
  function build(id, previous, fail = false) {
    const plugin = stagedViewerBuild(dist);
    const stage = plugin.config({}).build.outDir;
    fs.mkdirSync(path.join(stage, 'assets'));
    for (const rom of ['jp', 'us']) {
      fs.writeFileSync(path.join(stage, 'assets', `sm64.${rom}-${id}.js`), id);
    }
    if (previous) {
      assert.equal(read('index.html'), previous);
      assert.equal(read(`assets/sm64.jp-${previous}.js`), previous);
    }
    if (fail) {
      assert.throws(() => plugin.writeBundle(), /Missing viewer entry/);
    } else {
      fs.writeFileSync(path.join(stage, 'index.html'), id);
      plugin.writeBundle();
    }
    plugin.closeBundle();
    assert.equal(fs.existsSync(stage), false);
    assert.equal(read('index.html'), fail ? previous : id);
  }

  build('a');
  build('broken', 'a', true);
  build('b', 'a');
  build('b', 'b');
  assert.deepEqual(list(), ['sm64.jp-a.js', 'sm64.jp-b.js', 'sm64.us-a.js', 'sm64.us-b.js']);
  build('c', 'b');
  assert.deepEqual(list(), ['sm64.jp-b.js', 'sm64.jp-c.js', 'sm64.us-b.js', 'sm64.us-c.js']);
});

test('the pre-entry handler retries a stale import once per tile, preserving replay state', () => {
  const html = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  const [, bootstrap] = html.match(/<script>([\s\S]*?)<\/script>/);
  const link = 'http://localhost:8099/sm64-viewer/?embed=1&state=%2Fst%2Fdemo&start=32&mute=1#keep';
  const navigations = [];
  const dialog = { querySelector: () => ({}), showModal() { this.open = true; } };
  function load(href) {
    const window = new EventTarget();
    const location = { href, search: new URL(href).search, replace: url => navigations.push(url) };
    const document = { getElementById: () => dialog };
    vm.runInNewContext(bootstrap, { window, document, location, URL, URLSearchParams });
    return message => {
      const event = new Event('vite:preloadError', { cancelable: true });
      event.payload = new TypeError(message);
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
  }
  const fail = load(link);
  assert.equal(fail('Unrelated module evaluation failure'), false);
  assert.equal(fail('error loading dynamically imported module: /assets/sm64.jp-old.js'), true);
  fail('Failed to fetch dynamically imported module: /assets/sm64.jp-old.js');
  assert.equal(navigations.length, 1);
  const retry = new URL(navigations[0]);
  assert.ok(retry.searchParams.has('_viewerRetry'));
  retry.searchParams.delete('_viewerRetry');
  assert.equal(retry.href, link);
  load(navigations[0].href)('Importing a module script failed.');
  assert.equal(navigations.length, 1);
  assert.equal(dialog.open, true);
  load(link)('Failed to fetch dynamically imported module: /assets/sm64.us-old.js');
  assert.equal(navigations.length, 2);
});
