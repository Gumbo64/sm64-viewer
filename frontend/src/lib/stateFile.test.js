import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { loadStateFile, playerState, resolveSnapshot, stateForMovie, stateFormat } from './stateFile.js';

const ascii = text => new TextEncoder().encode(text);
function portable(build) {
  const bytes = new Uint8Array(52);
  bytes.set(ascii('SM64PORT'));
  bytes[12] = build;
  return bytes;
}

test('portable states select the recorded ROM, with or without exported portableInfo', async () => {
  for (const build of [0, 1, 2, 3]) {
    const bytes = portable(build);
    const state = await loadStateFile(bytes.buffer, {});
    assert.equal(state.gameVersion, build < 2 ? 'us' : 'jp');
    assert.deepEqual(playerState(state.bytes), bytes);
  }
  const state = await loadStateFile(portable(0), { portableInfo: () => ({ gameVersion: 'jp' }) });
  assert.equal(state.gameVersion, 'jp');
  const visual = ascii('SM64VISU');
  assert.deepEqual(playerState((await loadStateFile(visual, {})).bytes), { raw: visual, base: null });
});

test('native hooks receive original rr and Plus file bytes and return a portable root', async () => {
  const rr = ascii('85D61F5525AF708C9F1E84DCE6DC10E9');
  const plus = ascii('M64+SAVE');
  const lz4 = Uint8Array.of(4, 0x22, 0x4d, 0x18);
  for (const [source, format] of [[rr, 'mupen64-rr'], [plus, 'mupen64plus'],
    [gzipSync(rr), 'mupen64-rr'], [gzipSync(plus), 'mupen64plus'], [lz4, 'lz4']]) {
    const result = await loadStateFile(source, {
      async mupenToPortable(bytes) {
        assert.equal(bytes, source);
        return portable(2);
      },
    });
    assert.equal(result.format, format);
    assert.equal(result.gameVersion, 'jp');
  }
  const other = await loadStateFile(rr, { loadMupenState: () => ({ bytes: portable(1) }) });
  assert.equal(other.gameVersion, 'us');
  await assert.rejects(loadStateFile(rr, {}), /Mupen64.*unavailable/);
  await assert.rejects(loadStateFile(rr, { mupenToPortable: () => rr }), /conversion/);
});

test('native inspection selects a ROM before conversion and rejects wrong-ROM output', async () => {
  let activeBuild = 0;
  let conversions = 0;
  const bindings = {
    mupenInfo: async () => ({ version: 'jp', format: 'mupen64-rr' }),
    mupenToPortable: async () => { conversions++; return portable(activeBuild); },
  };
  const snapshot = await loadStateFile(Uint8Array.of(4, 0x22, 0x4d, 0x18), bindings, { deferNative: true });
  assert.equal(snapshot.gameVersion, 'jp');
  assert.equal(conversions, 0);
  await assert.rejects(resolveSnapshot(snapshot, bindings), /wrong game version/);
  activeBuild = 2;
  const root = await resolveSnapshot(snapshot, bindings);
  assert.deepEqual(root.bytes, portable(2));
  assert.equal(await resolveSnapshot(root, bindings), root);
  assert.equal(conversions, 2);
});

test('bad states are rejected before installing a new timeline', async () => {
  assert.equal(stateFormat(ascii('M64\x1a')), null);
  await assert.rejects(loadStateFile(ascii('garbage'), {}), /Unrecognized/);
  await assert.rejects(loadStateFile(ascii('SM64PORT'), {}), /Truncated/);
});

test('only a savestate movie inherits the active frame-zero root', () => {
  const bytes = new Uint8Array(1028);
  const root = { bytes: portable(2), frame: 0 };
  bytes[0x1c] = 1;
  assert.equal(stateForMovie(bytes, root), null);
  bytes.set(ascii('M64\x1a'));
  assert.equal(stateForMovie(bytes.buffer, root), root);
  assert.equal(stateForMovie(bytes, { ...root, frame: 150 }), null);
  assert.equal(stateForMovie(bytes, null), null);
  bytes[0x1c] = 2;
  assert.equal(stateForMovie(bytes, root), null);
});
