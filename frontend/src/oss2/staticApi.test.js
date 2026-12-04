// node --test src/oss2/*.test.js (npm run test:oss)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { emptyRunData, isLocalHost, liveCandidates, resolveStatic, staticReplayUrl } from './staticApi.js';

const INDEX = {
  static: true,
  runs: [
    { name: 'runA', zones: [[6, 1], [9, 1], [9, 2]], auto_zone: [9, 1], replays: [5, 42], max_stars: 3, max_keys: 0 },
  ],
  atlases: [
    { filename: 'star120_jp.json', featured: true },
    { filename: 'coin100_wf.json', featured: false },
  ],
};

test('local vs public hosts', () => {
  for (const h of ['localhost', '127.0.0.1', '192.168.1.20', '10.0.0.5', '172.20.1.1', '[::1]', 'box.local']) {
    assert.equal(isLocalHost(h), true, h);
  }
  for (const h of ['gumbo64.github.io', '8.8.8.8', '172.32.0.1', 'sm64-trees.pages.dev']) {
    assert.equal(isLocalHost(h), false, h);
  }
});

test('GitHub Pages never probes a live server; local dev does', () => {
  assert.deepEqual(liveCandidates({ hostname: 'gumbo64.github.io', protocol: 'https:' }), []);
  assert.deepEqual(liveCandidates({ hostname: 'localhost', protocol: 'http:' }), ['/oss2-api', 'http://localhost:8095']);
  // https page -> no http:8095 probe (mixed content), proxy only
  assert.deepEqual(liveCandidates({ hostname: '127.0.0.1', protocol: 'https:' }), ['/oss2-api']);
  assert.deepEqual(liveCandidates({ hostname: 'gumbo64.github.io', protocol: 'https:', dev: true }), ['/oss2-api']);
  assert.deepEqual(liveCandidates({ hostname: 'example.org', protocol: 'https:', search: '?oss2live=1' }), ['/oss2-api', 'http://example.org:8095']);
  assert.deepEqual(liveCandidates({ hostname: 'localhost', search: '?oss2=1&oss2live=0' }), []);
  assert.deepEqual(liveCandidates({ hostname: 'localhost', search: '?oss2static' }), []);
});

test('manifest endpoints answer from index.json', () => {
  assert.deepEqual(resolveStatic('/api/oss2/runs', INDEX).data.runs, INDEX.runs);
  assert.deepEqual(resolveStatic('/api/oss2/atlases', INDEX).data.atlases, INDEX.atlases);
  assert.equal(resolveStatic('/api/oss2/health', INDEX).data.static, true);
});

test('atlas paths: run, named atlas, unknown atlas falls back to the first', () => {
  assert.deepEqual(resolveStatic('/api/oss2/atlas?run=runA', INDEX), { file: 'runs/runA/atlas.json' });
  assert.deepEqual(resolveStatic('/api/oss2/atlas?atlas=coin100_wf.json', INDEX), { file: 'atlases/coin100_wf.json' });
  assert.deepEqual(resolveStatic('/api/oss2/atlas?atlas=star16.json', INDEX), { file: 'atlases/star120_jp.json' });
  assert.match(resolveStatic('/api/oss2/atlas?run=nope', INDEX).error, /not in static snapshot/);
  assert.match(resolveStatic('/api/oss2/atlas?atlas=x', { atlases: [] }).error, /No atlases/);
});

test('run_data: auto zone, level-only, kept and skipped zones', () => {
  assert.deepEqual(resolveStatic('/api/oss2/run_data?run=runA&max_cells=6000', INDEX), { file: 'runs/runA/run_data/9_1.json' });
  assert.deepEqual(resolveStatic('/api/oss2/run_data?run=runA&level=9&area=2', INDEX), { file: 'runs/runA/run_data/9_2.json' });
  assert.deepEqual(resolveStatic('/api/oss2/run_data?run=runA&level=6', INDEX), { file: 'runs/runA/run_data/6_1.json' });
  assert.deepEqual(resolveStatic('/api/oss2/run_data?run=runA&level=24&area=1', INDEX), { empty: { run: 'runA', level: 24, area: 1 } });
  assert.match(resolveStatic('/api/oss2/run_data?run=zzz', INDEX).error, /not in static snapshot/);
});

test('empty zone payload keeps the template shape with no cells', () => {
  const tpl = { run: 'runA', zones: [{ level: 9, area: 1 }], facets_map: { 0: {} }, cells: [{ id: 1 }], lineage: [{ id: 1 }], max_stars: 3 };
  const d = emptyRunData({ run: 'runA', level: 24, area: 1 }, INDEX.runs[0], tpl);
  assert.equal(d.zone, (24 << 8) | 1);
  assert.deepEqual([d.level, d.area, d.cells.length, d.lineage.length, d.total_in_zone], [24, 1, 0, 0, 0]);
  assert.deepEqual(d.zones, tpl.zones);
  assert.equal(d.live, false);
});

test('cell keys and unsupported endpoints', () => {
  assert.deepEqual(resolveStatic('/api/oss2/cell?run=runA&id=7', INDEX).data, { run: 'runA', id: 7, raw_key: [] });
  assert.match(resolveStatic('/api/oss2/replay.m64?run=runA&cell=5', INDEX).error, /Not available/);
});

test('only pre-built replays get a static URL', () => {
  assert.equal(staticReplayUrl('/sm64-viewer/oss2/', INDEX, 'runA', 42), '/sm64-viewer/oss2/runs/runA/replays/42.m64');
  assert.equal(staticReplayUrl('/sm64-viewer/oss2/', INDEX, 'runA', '5'), '/sm64-viewer/oss2/runs/runA/replays/5.m64');
  assert.equal(staticReplayUrl('/sm64-viewer/oss2/', INDEX, 'runA', 6), null);
  assert.equal(staticReplayUrl('/sm64-viewer/oss2/', null, 'runA', 42), null);
});

// The bundled snapshot itself: every file the manifest promises must exist and parse.
const ROOT = path.resolve(import.meta.dirname, '../../public/oss2');
test('bundled public/oss2 snapshot is complete', { skip: !fs.existsSync(path.join(ROOT, 'index.json')) }, () => {
  const index = JSON.parse(fs.readFileSync(path.join(ROOT, 'index.json'), 'utf8'));
  assert.equal(index.static, true);
  assert.ok(index.atlases.length >= 5, 'curated atlases');
  assert.ok(index.atlases.some((a) => a.filename === 'star120_jp.json' && a.featured));
  const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  for (const a of index.atlases) {
    const r = resolveStatic(`/api/oss2/atlas?atlas=${encodeURIComponent(a.filename)}`, index);
    const p = read(r.file);
    assert.equal(p.atlas.id, 0, a.filename);
    assert.equal(p.global_config.total_stages, a.stages_count, a.filename);
  }
  for (const run of index.runs) {
    assert.equal(run.live, false);
    const at = read(resolveStatic(`/api/oss2/atlas?run=${run.name}`, index).file);
    assert.equal(at.run, run.name);
    const auto = read(resolveStatic(`/api/oss2/run_data?run=${run.name}`, index).file);
    assert.ok(auto.cells.length > 0, `${run.name} auto zone has cells`);
    for (const [l, a] of run.zones) {
      const d = read(resolveStatic(`/api/oss2/run_data?run=${run.name}&level=${l}&area=${a}`, index).file);
      assert.deepEqual([d.level, d.area], [l, a]);
    }
    for (const id of run.replays) {
      const buf = fs.readFileSync(path.join(ROOT, 'runs', run.name, 'replays', `${id}.m64`));
      assert.equal(buf.subarray(0, 4).toString('latin1'), 'M64\x1a');
      assert.equal(buf.readUInt32LE(0x18), (buf.length - 0x400) / 4, `${run.name}/${id}.m64 frame count`);
    }
  }
});
