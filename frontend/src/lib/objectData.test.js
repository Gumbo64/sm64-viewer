import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OBJECT_COUNT,
  OBJECT_SIZE,
  VISUAL_LAYOUT,
  readActiveObjects,
  readMarioPos,
  readObjectSlot,
  resolveObjQuery,
} from './objectData.js';

function makeMockEngine(version = 'jp') {
  const layout = VISUAL_LAYOUT[version];
  const size = layout.gObjectPool + OBJECT_COUNT * OBJECT_SIZE + 0x1000;
  const buf = new ArrayBuffer(size);
  const dv = new DataView(buf);
  return { memory: { buffer: buf }, dv, layout };
}

test('readObjectSlot reads Bully 27 3-check liveness and speed accurately (JP & US)', () => {
  for (const ver of ['jp', 'us']) {
    const engine = makeMockEngine(ver);
    const { dv, layout } = engine;
    // Pin the visual builds independently of the generated lookup table.
    const [pool, bully] = ver === 'jp' ? [0xd55cf0, 0xaaae80] : [0xdc2fb0, 0xaad600];
    // Place Mario at (-1945, -2918, -715)
    dv.setFloat32(layout.gMarioStates + 0x3c, -1945, true);
    dv.setFloat32(layout.gMarioStates + 0x40, -2918, true);
    dv.setFloat32(layout.gMarioStates + 0x44, -715, true);

    // Populate slot 27 as alive bhvSmallBully at (-1945, -3161, -715), fv=114.93
    const b27 = pool + 27 * 608;
    dv.setUint16(b27 + 0x74, 0x0101, true);
    dv.setUint32(b27 + 0x20c, bully, true);
    dv.setFloat32(b27 + 0xa0, -1945, true);
    dv.setFloat32(b27 + 0xa4, -3161, true);
    dv.setFloat32(b27 + 0xa8, -715, true);
    dv.setFloat32(b27 + 0xb8, 114.9276, true);
    dv.setInt32(b27 + 0x14c, 2, true);

    const { mario, objects } = readActiveObjects(engine, ver);
    assert.equal(objects.length, 1);
    assert.equal(resolveObjQuery('27', objects), 27);
    assert.equal(resolveObjQuery(' BuLLy ', objects), 27);
    assert.equal(objects[0].slot, 27);
    assert.equal(objects[0].behaviorName, 'bhvSmallBully');
    assert.equal(objects[0].bullyAlive, true);
    assert.ok(Math.abs(objects[0].forwardVel - 114.9276) < 1e-3);
    assert.ok(Math.abs(objects[0].dist - 243) < 1e-2);
    assert.equal(mario.y, -2918);

    // Dying in lava (act=100) marks bullyAlive false!
    dv.setInt32(b27 + 0x14c, 100, true);
    const dying = readObjectSlot(engine, 27, ver, mario);
    assert.equal(dying.active, true);
    assert.equal(dying.isBully, true);
    assert.equal(dying.bullyAlive, false);

    dv.setInt32(b27 + 0x14c, 2, true);
    dv.setUint16(b27 + 0x74, 0x100, true);
    assert.deepEqual(readActiveObjects(engine, ver).objects, []);
    assert.equal(readObjectSlot(engine, 27, ver).bullyAlive, false);

    dv.setUint16(b27 + 0x74, 1, true);
    dv.setUint32(b27 + 0x20c, 0x12345678, true);
    assert.equal(readObjectSlot(engine, 27, ver).bullyAlive, false);
  }
});

test('2.5.0 visual builds resolve all three relocated behavior ranges after memory growth', () => {
  for (const [version, codeId, mario, pool, pointers] of [
    ['jp', '7418493357e374e8379c7d1ab06d4a5c3c847c75', 0xab2e20, 0xab38a0, [0x2c50e0, 0x808350, 0x808b30]],
    ['us', '6dafbecabed0c428eb37276bca7c75edb2bd6599', 0xb1e0e0, 0xb20b60, [0x2c8240, 0x80aad0, 0x80b2b0]],
  ]) {
    const memory = new WebAssembly.Memory({ initial: 240 });
    const engine = { memory, codeId, get_version: () => version };
    assert.deepEqual(readActiveObjects(engine).objects, []);
    memory.grow(1);
    const view = new DataView(memory.buffer);
    view.setFloat32(mario + 0x3c, 5632, true);
    pointers.forEach((pointer, i) => {
      view.setUint16(pool + i * 608 + 0x74, 1, true);
      view.setUint32(pool + i * 608 + 0x20c, pointer, true);
    });
    const result = readActiveObjects(engine);
    assert.equal(result.mario.x, 5632);
    assert.deepEqual(result.objects.map(o => o.behaviorName), ['bhvSmallWaterWave398', 'bhvMario', 'bhvBigChillBully']);
    assert.equal(readObjectSlot(engine, 2).bullyAlive, true);
  }
});

test('resolveObjQuery accepts slot numbers, exact behavior names, and substrings', () => {
  const objs = [
    { slot: 27, behaviorName: 'bhvSmallBully' },
    { slot: 84, behaviorName: 'bhvBitfsTiltingInvertedPyramid' },
    { slot: 85, behaviorName: 'bhvPlatformOnTrack' },
  ];
  assert.equal(resolveObjQuery('27', objs), 27);
  assert.equal(resolveObjQuery('bully', objs), 27);
  assert.equal(resolveObjQuery('bhvSmallBully', objs), 27);
  assert.equal(resolveObjQuery('pyramid', objs), 84);
  assert.equal(resolveObjQuery('track', objs), 85);
  assert.equal(resolveObjQuery('nonexistent', objs), null);
});

test('URL selection handles slot zero, inactive slots, invalid input and exact matches', () => {
  const objects = [
    { slot: 5, behaviorName: 'bhvSmallBullyExtra' },
    { slot: 27, behaviorName: 'bhvSmallBully' },
  ];
  const query = (value) => resolveObjQuery(new URLSearchParams(value).get('obj'), objects);
  assert.equal(query('?start=42&obj=0'), 0);
  assert.equal(query('?obj=239'), 239);
  assert.equal(query('?obj=+bhvSMALLbully%20'), 27);
  for (const value of ['', '?obj=', '?obj=+%20', '?obj=-1', '?obj=240', '?obj=27.5', '?obj=27abc']) {
    assert.equal(query(value), null, value);
  }
  assert.equal(resolveObjQuery('bully', []), null);
  assert.equal(resolveObjQuery('27', []), 27);
});

test('object reads tolerate unready or truncated memory and reject non-slot indices', () => {
  assert.deepEqual(readActiveObjects(null), { mario: null, objects: [] });
  const short = { memory: { buffer: new ArrayBuffer(VISUAL_LAYOUT.jp.gMarioStates + 0x58) } };
  assert.equal(readMarioPos(short), null);
  assert.equal(readObjectSlot(short, 0), null);
  const engine = makeMockEngine();
  for (const slot of [null, NaN, 0.5, -1, OBJECT_COUNT]) assert.equal(readObjectSlot(engine, slot), null);
  assert.equal(readObjectSlot(engine, 27, 'unknown'), null);
});
