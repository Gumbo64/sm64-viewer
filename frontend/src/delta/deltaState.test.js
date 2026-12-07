import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deltaStateToQuery, readDeltaState } from './deltaState.js';

test('readDeltaState returns clean defaults on bare ?delta=1', () => {
  const s = readDeltaState(new URLSearchParams('delta=1'));
  assert.deepEqual(s, {
    query: '',
    sortBy: 'index',
    sortDir: 'asc',
    poolOpen: true,
    starKey: '',
    pair: 'jp-us',
    unmergedId: '',
    speed: 1,
  });
  assert.deepEqual(deltaStateToQuery(s), { delta: '1' });
});

test('deltaStateToQuery and readDeltaState round-trip all custom options', () => {
  const original = {
    query: 'THI',
    sortBy: 'optimised',
    sortDir: 'desc',
    poolOpen: false,
    starKey: 'THI:0x04',
    pair: 'unm-jp',
    unmergedId: 'thi100c_s3_v50',
    speed: 2,
  };
  const qObj = deltaStateToQuery(original);
  assert.deepEqual(qObj, {
    delta: '1',
    q: 'THI',
    sort: 'optimised',
    dir: 'desc',
    pool: '0',
    star: 'THI:0x04',
    pair: 'unm-jp',
    unm: 'thi100c_s3_v50',
    spd: '2',
  });
  const params = new URLSearchParams(qObj);
  assert.deepEqual(readDeltaState(params), original);
});

test('readDeltaState sanitizes unknown enum values safely', () => {
  const s = readDeltaState(new URLSearchParams('delta=1&sort=bad&dir=sideways&pair=xxx&spd=99'));
  assert.equal(s.sortBy, 'index');
  assert.equal(s.sortDir, 'asc');
  assert.equal(s.pair, 'jp-us');
  assert.equal(s.speed, 1);
});
