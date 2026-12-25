import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { buildMupenM64 } from './m64Export.js';
import { loadStateFile, resolveSnapshot, stateForMovie } from './stateFile.js';
import { packedReplay } from './replayFrames.js';
import { m64Version } from './version.js';

const pads = Uint8Array.of(0x80, 1, 0xff, 2, 0x40, 0, 3, 4);

test('raw pads produce a single-controller v3 movie for the selected ROM', () => {
  for (const [rom, crc, country] of [['us', 0x635a2bff, 0x45], ['jp', 0x4eaa3d0e, 0x4a]]) {
    const out = buildMupenM64(pads.buffer, { rom });
    const header = new DataView(out.buffer);
    assert.equal(out.length, 1032);
    assert.equal(header.getUint32(0), 0x4d36341a);
    assert.equal(header.getUint32(4, true), 3);
    assert.equal(header.getUint32(12, true), 4);
    assert.equal(out[0x14], 60);
    assert.equal(out[0x15], 1);
    assert.equal(header.getUint32(0x18, true), 2);
    assert.equal(header.getUint16(0x1c, true), 2);
    assert.equal(header.getUint32(0x20, true), 1);
    assert.equal(new TextDecoder().decode(out.subarray(0xc4, 0xd2)), 'SUPER MARIO 64');
    assert.equal(header.getUint32(0xe4, false), crc);
    assert.equal(header.getUint16(0xe8, true), country);
    assert.equal(m64Version(out), rom);
    assert.deepEqual(packedReplay(out.buffer).pads[0], { button: 0x8001, stick_x: -1, stick_y: 2 });
  }
});

test('slicing a padded, offset movie keeps only remaining declared inputs and requires a state', () => {
  const file = new Uint8Array(1040).fill(255);
  file.set(buildMupenM64(pads), 3);
  const source = file.subarray(3);
  const out = buildMupenM64(source, { fromFrame: 1, mupen64Plus: true });
  assert.equal(out.length, 1028);
  assert.deepEqual(out.subarray(1024), pads.subarray(4));
  assert.equal(out[0x18], 1);
  assert.equal(out[12], 2);
  const root = { frame: 0 };
  assert.equal(stateForMovie(out, root), root);
  assert.equal(buildMupenM64(source, { fromFrame: 2 }).length, 1024);
});

test('Plus adds one neutral input only to power-on movies', () => {
  const plus = buildMupenM64(pads, { mupen64Plus: true });
  assert.deepEqual(plus.subarray(1024), Uint8Array.of(0, 0, 0, 0, ...pads));
  assert.equal(plus[12], 6);
  assert.equal(plus[0x18], 3);
  assert.equal(plus[0x1c], 2);
  const state = buildMupenM64(pads, { startType: 1, mupen64Plus: true });
  assert.deepEqual(state.subarray(1024), pads);
  assert.equal(state[0x1c], 1);
});

test('native conversion retains the exact compressed file for frame-zero download', async () => {
  const original = gzipSync('85D61F5525AF708C9F1E84DCE6DC10E9');
  const portable = new Uint8Array(48);
  portable.set(new TextEncoder().encode('SM64PORT'));
  const bindings = {
    mupenInfo: () => ({ version: 'us', format: 'mupen64-rr' }),
    mupenToPortable: () => portable,
  };
  const snapshot = await loadStateFile(original, bindings, { deferNative: true });
  const root = await resolveSnapshot(snapshot, bindings);
  assert.equal(root.bytes, portable);
  assert.deepEqual(root.originalMupenBytes, original);
});
