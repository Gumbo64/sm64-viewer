import assert from 'node:assert/strict';
import test from 'node:test';
import { dashboardClip, packedReplay, parseStartFrame } from './replayFrames.js';

test('deep links accept long integer starts through 200 million', () => {
  assert.equal(parseStartFrame(null), 0);
  for (const n of [0, 10_000_001, 23_346_635, 60_000_000, 100_000_000, 200_000_000]) {
    assert.equal(parseStartFrame(String(n)), n);
  }
  for (const n of [-1, 'no', 1.5, Infinity, 200_000_001, 2 ** 53]) {
    assert.throws(() => parseStartFrame(n), /Invalid start frame/);
  }
});

test('dashboard links keep state and suffix in sync without changing paired or external replays', () => {
  const clip = { state: '/api/st-for/test?frame=23346635', suffix: '/api/pads-for/test?frame=23346635' };
  assert.deepEqual(dashboardClip('/m64/test', 23_346_635, clip.state), clip);
  assert.deepEqual(dashboardClip('/m64/test', 23_346_635, '/api/st-for/test?frame=123'), clip);
  assert.deepEqual(dashboardClip('/m64/test', 23_346_635), clip);
  assert.deepEqual(dashboardClip('/m64/test', 0, '/st/paired'), { state: '/st/paired' });
  assert.deepEqual(dashboardClip('/m64/test', 3800, '/api/st-for/test?frame=3800'),
    { state: '/api/st-for/test?frame=3800', suffix: null });
  assert.deepEqual(dashboardClip('https://example.org/m64/test', 23_346_635), { state: undefined });
});

test('a raw suffix keeps absolute indexes without materializing its prefix', () => {
  const buffer = new ArrayBuffer(4 * 300);
  const bytes = new Uint8Array(buffer);
  bytes.set([0x4d, 0x36, 0x34, 0x1a]);
  bytes.set([0x80, 0x01, 0x80, 0x7f], bytes.length - 4);
  for (const first of [23_346_635, 100_000_000, 200_000_000]) {
    const { pads, header } = packedReplay(buffer, first);
    assert.equal(header, false);
    assert.equal(pads.length, first + 300);
    assert.equal(pads[first - 1], undefined);
    assert.deepEqual(pads[first], { button: 0x4d36, stick_x: 0x34, stick_y: 0x1a });
    assert.deepEqual(pads[first + 299], { button: 0x8001, stick_x: -128, stick_y: 127 });
    assert.equal(pads[pads.length], undefined);
  }
});

test('packed movies respect declared inputs, physical EOF, raw samples and timeline densities', () => {
  const buffer = new ArrayBuffer(0x400 + 14);
  const data = new DataView(buffer);
  data.setUint32(0, 0x4d36341a);
  data.setUint32(0x18, 2, true);
  new Uint8Array(buffer, 0x400).set([0xc0, 1, 3, 4, 0x60, 2, 0xff, 0xfe, 0xff, 0xff, 0xff, 0xff]);
  const { pads, header } = packedReplay(buffer);
  assert.equal(header, true);
  assert.equal(pads.length, 2);
  assert.equal(pads[2], undefined);
  assert.deepEqual(pads[1], { button: 0x6002, stick_x: -1, stick_y: -2 });
  assert.deepEqual(pads.timelineColumns(1), [{ stick: 5 / 128, lanes: [0.5, 1, 0.5] }]);
  assert.deepEqual(pads.timelineColumns(2)[1], { stick: Math.sqrt(5) / 128, lanes: [0, 1, 1] });
  data.setUint32(0x18, 200_000_000, true);
  assert.equal(packedReplay(buffer).pads.length, 3);
  assert.equal(packedReplay(buffer.slice(0x400)).pads.length, 3);
});
