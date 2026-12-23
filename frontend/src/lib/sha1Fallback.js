// Pure-JS SHA-1 & SHA-256 fallback for non-HTTPS LAN origins where browsers
// omit `globalThis.crypto.subtle` (secure-context-only WebCrypto API).
// Zero external dependencies; matches FIPS 180-4 and WebCrypto subtle.digest().

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new TypeError('Expected ArrayBuffer or ArrayBufferView');
}

function toHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

/** Pure-JS FIPS 180-4 SHA-1 -> Uint8Array(20). */
export function sha1(input) {
  const bytes = toBytes(input);
  const len = bytes.length;
  const totalLen = ((len + 9 + 63) & ~63);
  const block = new Uint8Array(64);
  const w = new Int32Array(80);

  let h0 = 0x67452301 | 0;
  let h1 = 0xefcdab89 | 0;
  let h2 = 0x98badcfe | 0;
  let h3 = 0x10325476 | 0;
  let h4 = 0xc3d2e1f0 | 0;

  const compress = (buf, off) => {
    for (let i = 0; i < 16; i++) {
      const p = off + i * 4;
      w[i] = (buf[p] << 24) | (buf[p + 1] << 16) | (buf[p + 2] << 8) | buf[p + 3];
    }
    for (let i = 16; i < 80; i++) {
      const t = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (t << 1) | (t >>> 31);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i++) {
      let f, k;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc | 0;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6 | 0;
      }
      const temp = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0;
      e = d;
      d = c;
      c = (b << 30) | (b >>> 2);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
  };

  let offset = 0;
  while (offset + 64 <= len) {
    compress(bytes, offset);
    offset += 64;
  }

  // Final 1 or 2 padded blocks without copying the entire input buffer.
  const rem = len - offset;
  block.fill(0);
  if (rem > 0) block.set(bytes.subarray(offset, len), 0);
  block[rem] = 0x80;

  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;

  if (rem + 9 > 64) {
    compress(block, 0);
    block.fill(0);
  }
  const dv = new DataView(block.buffer);
  dv.setUint32(56, bitLenHi, false);
  dv.setUint32(60, bitLenLo, false);
  compress(block, 0);

  void totalLen;
  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  outView.setInt32(0, h0, false);
  outView.setInt32(4, h1, false);
  outView.setInt32(8, h2, false);
  outView.setInt32(12, h3, false);
  outView.setInt32(16, h4, false);
  return out;
}

export function sha1Hex(input) {
  return toHex(sha1(input));
}

const SHA256_K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Pure-JS FIPS 180-4 SHA-256 -> Uint8Array(32). */
export function sha256(input) {
  const bytes = toBytes(input);
  const len = bytes.length;
  const block = new Uint8Array(64);
  const w = new Int32Array(64);

  let h0 = 0x6a09e667 | 0;
  let h1 = 0xbb67ae85 | 0;
  let h2 = 0x3c6ef372 | 0;
  let h3 = 0xa54ff53a | 0;
  let h4 = 0x510e527f | 0;
  let h5 = 0x9b05688c | 0;
  let h6 = 0x1f83d9ab | 0;
  let h7 = 0x5be0cd19 | 0;

  const compress = (buf, off) => {
    for (let i = 0; i < 16; i++) {
      const p = off + i * 4;
      w[i] = (buf[p] << 24) | (buf[p + 1] << 16) | (buf[p + 2] << 8) | buf[p + 3];
    }
    for (let i = 16; i < 64; i++) {
      const v0 = w[i - 15];
      const s0 = ((v0 >>> 7) | (v0 << 25)) ^ ((v0 >>> 18) | (v0 << 14)) ^ (v0 >>> 3);
      const v1 = w[i - 2];
      const s1 = ((v1 >>> 17) | (v1 << 15)) ^ ((v1 >>> 19) | (v1 << 13)) ^ (v1 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + h) | 0;
  };

  let offset = 0;
  while (offset + 64 <= len) {
    compress(bytes, offset);
    offset += 64;
  }

  const rem = len - offset;
  block.fill(0);
  if (rem > 0) block.set(bytes.subarray(offset, len), 0);
  block[rem] = 0x80;

  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;

  if (rem + 9 > 64) {
    compress(block, 0);
    block.fill(0);
  }
  const dv = new DataView(block.buffer);
  dv.setUint32(56, bitLenHi, false);
  dv.setUint32(60, bitLenLo, false);
  compress(block, 0);

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setInt32(0, h0, false);
  outView.setInt32(4, h1, false);
  outView.setInt32(8, h2, false);
  outView.setInt32(12, h3, false);
  outView.setInt32(16, h4, false);
  outView.setInt32(20, h5, false);
  outView.setInt32(24, h6, false);
  outView.setInt32(28, h7, false);
  return out;
}

export function sha256Hex(input) {
  return toHex(sha256(input));
}

/** WebCrypto-compatible `subtle.digest(algorithm, data)` fallback for SHA-1 and SHA-256. */
export async function fallbackDigest(algorithm, data) {
  const name = (typeof algorithm === 'string' ? algorithm : algorithm?.name ?? '').toUpperCase();
  if (name === 'SHA-1' || name === 'SHA1') return sha1(data).buffer;
  if (name === 'SHA-256' || name === 'SHA256') return sha256(data).buffer;
  throw new DOMException(`Unsupported digest algorithm: ${name || String(algorithm)}`, 'NotSupportedError');
}

/**
 * Installs a `crypto.subtle.digest` fallback on `root` when WebCrypto subtle is
 * unavailable (e.g. plain HTTP over a LAN IP). No-op when `crypto.subtle.digest`
 * is already present.
 */
export function installSubtleDigestFallback(root = globalThis) {
  if (!root) return false;
  if (typeof root.crypto?.subtle?.digest === 'function') return false;

  const subtle = { digest: fallbackDigest };

  if (root.crypto) {
    try {
      Object.defineProperty(root.crypto, 'subtle', {
        value: subtle,
        configurable: true,
        writable: true,
      });
      if (typeof root.crypto.subtle?.digest === 'function') return true;
    } catch {
      // Fall through to defining a wrapper crypto object on root.
    }
    const orig = root.crypto;
    const wrapped = {
      subtle,
      getRandomValues: typeof orig.getRandomValues === 'function' ? orig.getRandomValues.bind(orig) : undefined,
    };
    Object.defineProperty(root, 'crypto', {
      value: wrapped,
      configurable: true,
      writable: true,
    });
    return true;
  }

  Object.defineProperty(root, 'crypto', {
    value: { subtle },
    configurable: true,
    writable: true,
  });
  return true;
}
