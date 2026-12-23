import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { sha1Hex, sha256Hex, fallbackDigest, installSubtleDigestFallback } from './sha1Fallback.js';

const enc = (s) => new TextEncoder().encode(s);

describe('pure-JS SHA-1 / SHA-256 fallback', () => {
  it('matches NIST FIPS 180-4 SHA-1 test vectors (empty, short, multi-block, 1M, subarray)', () => {
    assert.equal(sha1Hex(enc('')), 'da39a3ee5e6b4b0d3255bfef95601890afd80709');
    assert.equal(sha1Hex(enc('abc')), 'a9993e364706816aba3e25717850c26c9cd0d89d');
    assert.equal(
      sha1Hex(enc('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')),
      '84983e441c3bd26ebaae4aa1f95129e5e54670f1',
    );
    // Exact block-padding boundaries (55/56/63/64/65/128 bytes) vs Node native crypto
    for (const n of [55, 56, 63, 64, 65, 128]) {
      const buf = enc('a'.repeat(n));
      assert.equal(sha1Hex(buf), crypto.createHash('sha1').update(buf).digest('hex'));
      assert.equal(sha256Hex(buf), crypto.createHash('sha256').update(buf).digest('hex'));
    }
    assert.equal(
      sha1Hex(enc('a'.repeat(1_000_000))),
      '34aa973cd4c4daa4f61eeb2bdbad27316534016f',
    );
    // Subarray with non-zero byteOffset must hash only the slice, not the backing ArrayBuffer.
    const padded = enc('XXXabcYYY');
    assert.equal(sha1Hex(padded.subarray(3, 6)), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  });

  it('matches NIST FIPS 180-4 SHA-256 test vectors', () => {
    assert.equal(sha256Hex(enc('')), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    assert.equal(sha256Hex(enc('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    assert.equal(
      sha256Hex(enc('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')),
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
  });

  it('matches actual SM64 US and JP 1.0 ROM SHA-1 hashes when present on disk', () => {
    const romChecks = [
      ['/workspaces/sm64-combined/baserom.us.z64', '9bef1128717f958171a4afac3ed78ee2bb4e86ce'],
      ['/workspaces/sm64-combined/baserom.jp.z64', '8a20a5c83d6ceb0f0506cfc9fa20d8f438cafe51'],
    ];
    for (const [path, expected] of romChecks) {
      if (!fs.existsSync(path)) continue;
      const bytes = fs.readFileSync(path);
      assert.equal(sha1Hex(bytes), expected, `SHA-1 mismatch for ${path}`);
    }
  });

  it('installs subtle.digest onto an insecure-context crypto object with getter-only subtle=undefined', async () => {
    const fakeCrypto = {};
    Object.defineProperty(fakeCrypto, 'subtle', {
      get() {
        return undefined;
      },
      configurable: true,
    });
    const fakeGlobal = { crypto: fakeCrypto };
    assert.equal(installSubtleDigestFallback(fakeGlobal), true);
    assert.equal(typeof fakeGlobal.crypto.subtle.digest, 'function');

    const buf1 = await fakeGlobal.crypto.subtle.digest('SHA-1', enc('abc'));
    const hex1 = Array.from(new Uint8Array(buf1), (b) => b.toString(16).padStart(2, '0')).join('');
    assert.equal(hex1, 'a9993e364706816aba3e25717850c26c9cd0d89d');

    const buf2 = await fakeGlobal.crypto.subtle.digest({ name: 'sha-256' }, enc('abc'));
    const hex2 = Array.from(new Uint8Array(buf2), (b) => b.toString(16).padStart(2, '0')).join('');
    assert.equal(hex2, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');

    // Second call is a no-op once subtle.digest is available.
    assert.equal(installSubtleDigestFallback(fakeGlobal), false);
  });

  it('falls back cleanly when crypto is frozen/non-configurable', async () => {
    const frozenCrypto = Object.freeze({
      getRandomValues(arr) {
        return arr;
      },
    });
    const fakeGlobal = { crypto: frozenCrypto };
    assert.equal(installSubtleDigestFallback(fakeGlobal), true);
    const buf = await fakeGlobal.crypto.subtle.digest('SHA-1', enc('abc'));
    const hex = Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
    assert.equal(hex, 'a9993e364706816aba3e25717850c26c9cd0d89d');
    await assert.rejects(() => fallbackDigest('MD5', enc('abc')));
  });
});
