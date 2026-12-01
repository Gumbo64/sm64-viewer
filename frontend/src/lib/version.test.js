import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chooseVersion, isSiteUrl, m64Version } from './version.js';

const HERE = 'https://gumbo64.github.io/sm64-viewer/?m64=x';

function m64({ country = 0, crc = [0, 0, 0, 0] } = {}) {
  const b = new Uint8Array(0x400 + 8);
  b.set([0x4d, 0x36, 0x34, 0x1a]);
  b.set(crc, 0xe4);
  b[0xe8] = country;
  return b.buffer;
}
const raw = new Uint8Array(8).buffer;
const both = ['us', 'jp'];

test('m64Version reads the country code, then the CRC', () => {
  assert.equal(m64Version(m64({ country: 0x45 })), 'us');
  assert.equal(m64Version(m64({ country: 0x4a })), 'jp');
  // CRC1 as TASVideos (Mupen) movies have it: the ROM header's bytes (tas/*.m64: 63 5A 2B FF).
  assert.equal(m64Version(m64({ crc: [0x63, 0x5a, 0x2b, 0xff] })), 'us');
  assert.equal(m64Version(m64({ crc: [0x4e, 0xaa, 0x3d, 0x0e] })), 'jp');
  // And as sm64-AI-binds writes it (oss2 archive.rs: 0x635A2BFFu32.to_le_bytes()).
  assert.equal(m64Version(m64({ crc: [0xff, 0x2b, 0x5a, 0x63] })), 'us');
  assert.equal(m64Version(m64({ crc: [0x0e, 0x3d, 0xaa, 0x4e] })), 'jp');
  assert.equal(m64Version(m64()), null);
  assert.equal(m64Version(raw), null);
});

test('isSiteUrl', () => {
  assert.equal(isSiteUrl('/sm64-viewer/replays/a.m64', HERE), true);
  assert.equal(isSiteUrl('https://gumbo64.github.io/x.m64', HERE), true);
  assert.equal(isSiteUrl('https://example.com/x.m64', HERE), false);
  assert.equal(isSiteUrl(null, HERE), false);
});

test('m64Version on the real TASVideos movies (US)', () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../../sm64-binds-jp/tas');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.m64')) : [];
  for (const f of files) {
    const b = new Uint8Array(fs.readFileSync(path.join(dir, f)));
    assert.equal(m64Version(b.buffer), 'us', f);
    b[0xe8] = 0; // without the country code, by the CRC alone
    assert.equal(m64Version(b.buffer), 'us', `${f} (CRC)`);
  }
});

const choose = (o) => chooseVersion(o).version;

test('chooseVersion', () => {
  // An explicit choice wins, when its ROM is there.
  assert.equal(choose({ asked: 'jp', buffer: m64({ country: 0x45 }), stored: both }), 'jp');
  assert.equal(choose({ asked: 'jp', buffer: raw, stored: ['us'] }), 'us');
  // The .m64 header's country.
  assert.equal(choose({ buffer: m64({ country: 0x4a }), source: null, stored: both, last: 'us' }), 'jp');
  assert.equal(choose({ buffer: m64({ country: 0x4a }), source: null, stored: ['us'], last: 'us' }), 'us');
  assert.equal(choose({ buffer: m64({ country: 0x45 }), source: null, stored: both, last: 'jp' }), 'us');
  // The site's own runs: US.
  assert.equal(choose({ buffer: m64(), source: '/sm64-viewer/replays/a.m64', here: HERE, stored: both, last: 'jp' }), 'us');
  // Raw files (and header-less ROM info) from elsewhere: the last version.
  assert.equal(choose({ buffer: raw, source: null, here: HERE, stored: both, last: 'jp' }), 'jp');
  assert.equal(choose({ buffer: raw, source: 'https://example.com/r.bin', here: HERE, stored: both, last: 'jp' }), 'jp');
  assert.equal(choose({ buffer: raw, source: null, stored: both, last: null }), 'us');
  // Only the JP ROM stored.
  assert.equal(choose({ buffer: m64({ country: 0x45 }), stored: ['jp'] }), 'jp');
});

test('chooseVersion reports the version the link or the file wants', () => {
  // A JP movie with only the US ROM: plays on US, wants JP.
  assert.deepEqual(chooseVersion({ buffer: m64({ country: 0x4a }), stored: ['us'] }), { version: 'us', wanted: 'jp' });
  assert.deepEqual(chooseVersion({ asked: 'jp', buffer: raw, stored: ['us'] }), { version: 'us', wanted: 'jp' });
  // Defaults (site runs, last used) aren't wants.
  assert.deepEqual(chooseVersion({ buffer: raw, stored: ['us'], last: 'jp' }), { version: 'us', wanted: null });
});
