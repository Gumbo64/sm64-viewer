const asBytes = value => value instanceof Uint8Array ? value : new Uint8Array(value);

export function stateFormat(buffer) {
  const bytes = asBytes(buffer);
  const tag = String.fromCharCode(...bytes.subarray(0, 8));
  if (tag === 'SM64PORT' || tag === 'SM64VISU') return tag;
  if (tag === 'M64+SAVE') return 'mupen64plus';
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return 'gzip';
  if (tag.startsWith('\x04\x22\x4d\x18')) return 'lz4';
  // Uncompressed rr has no magic: it starts with the ROM MD5 in ASCII.
  if (/^[\da-f]{32}$/i.test(String.fromCharCode(...bytes.subarray(0, 32)))) return 'mupen64-rr';
  return null;
}

export function stateForMovie(buffer, current) {
  const b = asBytes(buffer);
  return b.length >= 0x400 && b[0] === 0x4d && b[1] === 0x36 && b[2] === 0x34 &&
    b[3] === 0x1a && b[0x1c] === 1 && current?.frame === 0 ? current : null;
}

export function playerState(bytes) {
  return stateFormat(bytes) === 'SM64VISU' ? { raw: bytes, base: null } : bytes;
}

// Both emulators write gzip. Peek only at the header; the converter takes
// the original compressed file, including any trailing movie data.
async function gzipFormat(bytes) {
  if (typeof DecompressionStream === 'undefined') return 'gzip';
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  try {
    const header = new Uint8Array(32);
    let n = 0;
    while (n < header.length) {
      const { done, value } = await reader.read();
      if (done) break;
      header.set(value.subarray(0, header.length - n), n);
      n += value.length;
    }
    return stateFormat(header) ?? 'gzip';
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Inspect first so App can activate the right ROM before native conversion. */
export async function loadStateFile(buffer, bindings = {}, { deferNative = false } = {}) {
  const bytes = asBytes(buffer);
  let format = stateFormat(bytes);
  if (!format) throw new Error('Unrecognized savestate. Expected SM64PORT, SM64VISU or a Mupen64 .st file.');
  if (format === 'SM64VISU') return { bytes, gameVersion: null, format };
  if (format !== 'SM64PORT') {
    const info = await bindings.mupenInfo?.(bytes);
    if (info && !info.version) throw new Error(`Unsupported Mupen64 ROM: ${info.romMd5}.`);
    if (info) format = info.format;
    else if (format === 'gzip') format = await gzipFormat(bytes);
    const snapshot = { bytes, originalMupenBytes: bytes, format, gameVersion: info?.version, native: true };
    return deferNative && info ? snapshot : resolveSnapshot(snapshot, bindings);
  }
  return { bytes, gameVersion: portableVersion(bytes, bindings), format };
}

function portableVersion(bytes, bindings) {
  if (bytes.length < 48) throw new Error('Truncated SM64PORT header.');
  // The published 2.4 package does not re-export portableInfo. Build IDs
  // 0/1 are US headless/visual and 2/3 are JP headless/visual.
  const build = new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true);
  return bindings.portableInfo?.(bytes).gameVersion ?? (build >= 2 ? 'jp' : 'us');
}

// The headless engine instantiates a >8 MB WASM module synchronously. Chrome
// allows this in a worker but rejects it on the browser's main thread.
async function convertInWorker(bytes) {
  const { default: StateWorker } = import.meta.env.DEV
    ? await import('./stateFile.dev.worker.js?worker')
    : await import('./stateFile.worker.js?worker');
  const worker = new StateWorker();
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.result);
      worker.onerror = event => reject(new Error(event.message || 'Mupen64 import failed.'));
      worker.postMessage(bytes);
    });
  } finally {
    worker.terminate();
  }
}

export async function resolveSnapshot(snapshot, bindings) {
  if (!snapshot?.native) return snapshot;
  const convert = bindings.mupenToPortable ?? bindings.loadMupenState;
  if (typeof convert !== 'function') {
    throw new Error(`Native Mupen64 (${snapshot.format}) import is unavailable in this build. Load a portable SM64PORT .st instead.`);
  }
  const result = await (typeof Worker === 'undefined' ? convert : convertInWorker)(snapshot.bytes);
  const bytes = asBytes(result?.portable ?? result?.bytes ?? result);
  if (stateFormat(bytes) !== 'SM64PORT') throw new Error('Mupen64 conversion did not return a portable state.');
  const gameVersion = portableVersion(bytes, bindings);
  if (snapshot.gameVersion && gameVersion !== snapshot.gameVersion) throw new Error('Mupen64 conversion returned the wrong game version.');
  return { ...snapshot, bytes, gameVersion, native: false };
}
